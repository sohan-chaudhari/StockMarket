"""
Strategy Builder — payoff curve, Greeks, margin estimate, and probability of
profit for a multi-leg options position.

Leg shape: {"side": "BUY"|"SELL", "option_type": "CE"|"PE",
            "strike": float, "quantity": int (lots), "premium": float, "iv": float (%, optional)}

Margin and POP are approximations, not exchange-accurate SPAN figures —
labeled as such in the response. There's no SPAN margin API integrated in
this codebase; a defined-risk strategy's margin is well-approximated by its
max loss, but naked/uncovered legs need a real broker margin call to price
correctly, which is out of scope here.
"""

import math

import numpy as np
from scipy.stats import norm

from scripts.engine.gex_engine import LOT_SIZE_MAP
from src.core.black_scholes import BlackScholesCalculator

PRICE_RANGE_PCT = 0.15
CURVE_POINTS = 121
NAKED_SHORT_MARGIN_PCT = 0.15  # rough SPAN-like approximation for uncovered legs


def _leg_payoff_at_price(leg: dict, price: float) -> float:
    side = leg["side"]
    opt_type = leg["option_type"]
    strike = float(leg["strike"])
    premium = float(leg["premium"])
    intrinsic = max(price - strike, 0.0) if opt_type == "CE" else max(strike - price, 0.0)
    return (intrinsic - premium) if side == "BUY" else (premium - intrinsic)


def compute_payoff_curve(legs: list[dict], spot: float, lot_size: int) -> list[dict]:
    lo = spot * (1 - PRICE_RANGE_PCT)
    hi = spot * (1 + PRICE_RANGE_PCT)
    # Widen the window to cover every leg's strike (+5% margin) so a strategy
    # whose protective wings sit further than +-15% from spot doesn't get its
    # payoff scanned only over the un-hedged middle section — that would
    # make a genuinely capped-risk position look unlimited, since the curve
    # would still be sloping at the scan boundary rather than flat.
    strikes = [float(leg["strike"]) for leg in legs if float(leg.get("strike", 0)) > 0]
    if strikes:
        lo = min(lo, min(strikes) * 0.95)
        hi = max(hi, max(strikes) * 1.05)
    curve = []
    for p in np.linspace(lo, hi, CURVE_POINTS):
        total = sum(_leg_payoff_at_price(leg, p) * lot_size * int(leg.get("quantity", 1)) for leg in legs)
        curve.append({"price": round(float(p), 2), "pnl": round(total, 2)})
    return curve


def compute_theoretical_price_curve(
    legs: list[dict], spot: float, lot_size: int, dte_remaining: float,
    iv_shock_pct: float = 0.0, default_iv: float = 15.0, r: float = 0.065,
) -> list[dict]:
    """"What-if" payoff curve BEFORE expiry — reprices every leg with
    Black-Scholes at `dte_remaining` days left (not zero) and each leg's IV
    shifted by `iv_shock_pct` percentage points, instead of the intrinsic-
    value-only curve compute_payoff_curve() produces (which is only correct
    exactly AT expiry, where time value is zero by definition). This is the
    "NIFTY Target slider" / "Date to Expiry slider" / "IV offset" feature —
    P&L on a target date, not just at expiry, so it moves with time decay
    and vol shocks the way a real open position would.

    dte_remaining <= 0 is treated as expiry — BlackScholesCalculator returns
    pure intrinsic value in that case, so the curve matches
    compute_payoff_curve()'s shape exactly at dte_remaining=0.
    """
    bs = BlackScholesCalculator()
    lo = spot * (1 - PRICE_RANGE_PCT)
    hi = spot * (1 + PRICE_RANGE_PCT)
    strikes = [float(leg["strike"]) for leg in legs if float(leg.get("strike", 0)) > 0]
    if strikes:
        lo = min(lo, min(strikes) * 0.95)
        hi = max(hi, max(strikes) * 1.05)

    T = max(dte_remaining, 0) / 365

    curve = []
    for p in np.linspace(lo, hi, CURVE_POINTS):
        total = 0.0
        for leg in legs:
            strike = float(leg["strike"])
            opt_type = leg["option_type"]
            entry_premium = float(leg["premium"])
            iv = float(leg.get("iv") or default_iv) + iv_shock_pct
            sigma = max(iv, 0.5) / 100  # floor to avoid a non-positive-sigma BS error from an extreme negative shock
            qty = int(leg.get("quantity", 1)) * lot_size
            sign = 1 if leg["side"] == "BUY" else -1
            try:
                theo = bs.calculate_option_price(S=float(p), K=strike, T=T, r=r, sigma=sigma, option_type=opt_type)
                theo_price = theo["price"]
            except Exception:
                theo_price = max(float(p) - strike, 0.0) if opt_type == "CE" else max(strike - float(p), 0.0)
            total += sign * (theo_price - entry_premium) * qty
        curve.append({"price": round(float(p), 2), "pnl": round(total, 2)})
    return curve


def find_breakevens(curve: list[dict]) -> list[float]:
    breakevens = []
    for i in range(len(curve) - 1):
        p1, pl1 = curve[i]["price"], curve[i]["pnl"]
        p2, pl2 = curve[i + 1]["price"], curve[i + 1]["pnl"]
        if pl1 == 0:
            breakevens.append(p1)
        elif pl1 * pl2 < 0:
            frac = -pl1 / (pl2 - pl1)
            breakevens.append(round(p1 + frac * (p2 - p1), 2))
    return breakevens


def compute_max_profit_loss(curve: list[dict]) -> dict:
    pnls = [c["pnl"] for c in curve]
    max_profit = max(pnls)
    max_loss = min(pnls)
    # Slope-at-boundary heuristic: if PnL is still moving at the edge of the
    # scanned range, the true max/min is unbounded rather than the finite
    # boundary value shown by a fixed-width scan.
    left_slope = curve[1]["pnl"] - curve[0]["pnl"]
    right_slope = curve[-1]["pnl"] - curve[-2]["pnl"]
    # bool(...): numpy comparisons yield numpy.bool_, which is not a subclass
    # of Python's bool (unlike numpy.float64/float) and fails `is True`/JSON
    # identity checks — same class of bug fixed in iv_rank.py this session.
    unlimited_profit = bool(right_slope > 1.0 or left_slope < -1.0)
    unlimited_loss = bool(right_slope < -1.0 or left_slope > 1.0)
    return {
        "max_profit": None if unlimited_profit else round(max_profit, 2),
        "max_profit_unlimited": unlimited_profit,
        "max_loss": None if unlimited_loss else round(max_loss, 2),
        "max_loss_unlimited": unlimited_loss,
    }


def estimate_margin(legs: list[dict], max_loss_info: dict, spot: float, lot_size: int) -> float:
    if not max_loss_info["max_loss_unlimited"]:
        return abs(max_loss_info["max_loss"] or 0.0)
    naked_short_qty = sum(
        int(leg.get("quantity", 1)) for leg in legs if leg["side"] == "SELL"
    )
    return round(spot * lot_size * naked_short_qty * NAKED_SHORT_MARGIN_PCT, 2)


def compute_portfolio_greeks(legs: list[dict], spot: float, dte: int, lot_size: int, r: float = 0.065, default_iv: float = 15.0) -> dict:
    bs = BlackScholesCalculator()
    totals = {"delta": 0.0, "gamma": 0.0, "theta": 0.0, "vega": 0.0}
    T = max(dte, 1) / 365
    for leg in legs:
        strike = float(leg["strike"])
        opt_type = leg["option_type"]
        iv = float(leg.get("iv") or default_iv)
        sigma = iv / 100 if iv > 1 else iv
        if strike <= 0 or spot <= 0 or sigma <= 0:
            continue
        qty = int(leg.get("quantity", 1)) * lot_size
        sign = 1 if leg["side"] == "BUY" else -1
        try:
            g = bs.calculate_option_price(S=spot, K=strike, T=T, r=r, sigma=sigma, option_type=opt_type)
        except Exception:
            continue
        for key in totals:
            totals[key] += sign * qty * g.get(key, 0.0)
    return {k: round(v, 2) for k, v in totals.items()}


def compute_probability_of_profit(curve: list[dict], spot: float, dte: int, iv_pct: float, r: float = 0.065) -> float:
    """Risk-neutral lognormal P(payoff > 0), same d2-style approach used
    elsewhere in this codebase (tuesday_decay_projector._prob_itm)."""
    if spot <= 0 or iv_pct <= 0 or not curve:
        return 50.0
    sigma = iv_pct / 100 if iv_pct > 1 else iv_pct
    T = max(dte, 1) / 365
    mu = math.log(spot) + (r - 0.5 * sigma**2) * T
    sd = sigma * math.sqrt(T)
    if sd <= 0:
        return 50.0

    prices = [c["price"] for c in curve]
    weights = []
    for i, p in enumerate(prices):
        lo = (prices[i - 1] + p) / 2 if i > 0 else p * (1 - PRICE_RANGE_PCT / CURVE_POINTS)
        hi = (prices[i + 1] + p) / 2 if i < len(prices) - 1 else p * (1 + PRICE_RANGE_PCT / CURVE_POINTS)
        cdf_hi = norm.cdf((math.log(max(hi, 1e-6)) - mu) / sd)
        cdf_lo = norm.cdf((math.log(max(lo, 1e-6)) - mu) / sd)
        weights.append(max(0.0, cdf_hi - cdf_lo))

    total_weight = sum(weights) or 1.0
    profit_weight = sum(w for w, c in zip(weights, curve) if c["pnl"] > 0)
    return round(profit_weight / total_weight * 100, 2)


def materialize_template(template_legs: list[dict], chain: list[dict], spot: float) -> list[dict]:
    """Resolve strike_offset_steps against the live chain's strike grid and
    fill in real strikes + LTP premiums, so a template becomes tradeable legs."""
    strikes = sorted({int(float(o.get("strikePrice", 0))) for o in chain if float(o.get("strikePrice", 0)) > 0})
    if not strikes or spot <= 0:
        return []
    atm_idx = min(range(len(strikes)), key=lambda i: abs(strikes[i] - spot))

    legs = []
    for tleg in template_legs:
        offset = int(tleg["strike_offset_steps"])
        opt_type = tleg["option_type"]
        # strike_offset_steps indexes the sorted strike list directly for
        # both CE and PE: positive = higher strike, negative = lower strike.
        # (Matches strategy_templates_seed.py, e.g. Iron Condor's put legs
        # use negative offsets to reach OTM strikes below spot.)
        idx = atm_idx + offset
        idx = max(0, min(len(strikes) - 1, idx))
        strike = strikes[idx]
        premium = 0.0
        for opt in chain:
            if int(float(opt.get("strikePrice", 0))) == strike and opt.get("optionType") == opt_type:
                premium = float(opt.get("ltp", 0) or 0)
                break
        legs.append({
            "side": tleg["side"], "option_type": opt_type, "strike": strike,
            "quantity": int(tleg.get("quantity_ratio", 1)), "premium": premium,
        })
    return legs


def analyze_strategy(legs: list[dict], spot: float, dte: int, symbol: str = "NIFTY", avg_iv: float = 15.0) -> dict:
    lot_size = LOT_SIZE_MAP.get(symbol, 75)
    curve = compute_payoff_curve(legs, spot, lot_size)
    breakevens = find_breakevens(curve)
    max_pl = compute_max_profit_loss(curve)
    margin = estimate_margin(legs, max_pl, spot, lot_size)
    greeks = compute_portfolio_greeks(legs, spot, dte, lot_size, default_iv=avg_iv)
    pop = compute_probability_of_profit(curve, spot, dte, avg_iv)
    net_premium = sum(
        (float(leg["premium"]) * (1 if leg["side"] == "SELL" else -1)) * lot_size * int(leg.get("quantity", 1))
        for leg in legs
    )
    return {
        "symbol": symbol, "spot": round(spot, 2), "days_to_expiry": dte, "lot_size": lot_size,
        "legs": legs, "payoff_curve": curve, "breakevens": breakevens,
        "net_premium": round(net_premium, 2),
        "greeks": greeks, "probability_of_profit": pop,
        "margin_required_estimate": margin,
        **max_pl,
    }
