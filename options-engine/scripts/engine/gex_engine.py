import math
from datetime import datetime, timedelta
from typing import Any

import pytz

# One lot-size definition for the whole platform (NIFTY = 65).
from src.utils.lot_sizes import LOT_SIZES, DEFAULT_LOT_SIZE, get_lot_size

LOT_SIZE_MAP = LOT_SIZES  # backwards-compatible alias (strategy_engine imports it)

def calc_days_to_expiry(expiry_date: str) -> dict:
    ist = pytz.timezone("Asia/Kolkata")
    now = datetime.now(ist)
    if not expiry_date:
        return {"dte": 999, "trading_dte": 999}
    import logging
    _log = logging.getLogger(__name__)
    exp = None
    for fmt in ["%Y-%m-%d", "%d%b%Y", "%d-%b-%Y", "%d-%m-%Y", "%d/%m/%Y"]:
        try:
            exp = datetime.strptime(str(expiry_date).upper().strip(), fmt)
            break
        except ValueError:
            continue
    if exp is None:
        _log.warning(f"[GEX] Unparseable expiry: {expiry_date!r}")
        return {"dte": 999, "trading_dte": 999}
    exp = ist.localize(exp)
    delta = (exp.date() - now.date()).days
    trading = sum(1 for d in range(max(0, delta)) if (now + timedelta(days=d+1)).weekday() < 5)
    return {"dte": max(0, delta), "trading_dte": max(1, trading)}

def calc_per_strike_gex(option: dict, lot_size: int = DEFAULT_LOT_SIZE) -> dict:
    gamma = float(option.get("gamma", 0) or 0)
    oi = int(float(option.get("oi", 0) or 0))
    strike = int(float(option.get("strikePrice", 0)))
    opt_type = option.get("optionType", "")
    gex = abs(gamma) * oi * lot_size
    return {"strike": strike, "option_type": opt_type, "gex": round(gex, 2), "gamma": gamma, "oi": oi, "lot_size": lot_size}

def calc_agg_gex(chain: list[dict], lot_size: int = DEFAULT_LOT_SIZE) -> dict:
    per_strike = [calc_per_strike_gex(opt, lot_size) for opt in chain]
    call_gex = sum(g["gex"] for g in per_strike if g["option_type"] == "CE")
    put_gex = sum(g["gex"] for g in per_strike if g["option_type"] == "PE")
    net_gex = put_gex - call_gex
    return {"net_gex": round(net_gex, 2), "call_gex": round(call_gex, 2), "put_gex": round(put_gex, 2), "gex_ratio": round(call_gex / max(put_gex, 1), 4), "total_gex": round(call_gex + put_gex, 2), "per_strike": per_strike}

def calc_max_pain(chain: list[dict]) -> dict:
    strikes = {}
    for opt in chain:
        strike = int(float(opt.get("strikePrice", 0)))
        if strike <= 0: continue
        if strike not in strikes: strikes[strike] = {"call_oi": 0, "put_oi": 0}
        oi = int(float(opt.get("oi", 0) or 0))
        if opt.get("optionType") == "CE": strikes[strike]["call_oi"] += oi
        else: strikes[strike]["put_oi"] += oi
    if not strikes: return {"max_pain_strike": None, "max_pain_value": 0.0, "strike_pains": []}
    sorted_s = sorted(strikes.keys())
    min_pain = float("inf"); mp_strike = None; pains = []
    for spot in sorted_s:
        total = 0.0
        for k, v in strikes.items():
            total += (k - spot) * v["call_oi"] if k >= spot else 0.0
            total += (spot - k) * v["put_oi"] if k <= spot else 0.0
        pains.append({"strike": spot, "pain": round(total, 2)})
        if total < min_pain: min_pain = total; mp_strike = spot
    return {"max_pain_strike": mp_strike, "max_pain_value": round(min_pain, 2), "strike_pains": pains}

def find_pin_strike(chain: list[dict], spot: float, dte: int) -> dict:
    if dte > 2 or spot <= 0: return {"pin_strike": None, "pin_strength": 0.0}
    best_s = None; best_g = 0.0
    for opt in chain:
        s = int(float(opt.get("strikePrice", 0)))
        if s <= 0 or abs(s - spot) / max(spot, 1) > 0.02: continue
        g = abs(float(opt.get("gamma", 0) or 0)) * int(float(opt.get("oi", 0) or 0))
        if g > best_g: best_g = g; best_s = s
    return {"pin_strike": best_s, "pin_strength": min(1.0, best_g / 1e7)}

def detect_gamma_flip(chain: list[dict], spot: float) -> dict:
    levels = {}
    for opt in chain:
        s = int(float(opt.get("strikePrice", 0)))
        if s <= 0: continue
        levels.setdefault(s, 0)
        g = abs(float(opt.get("gamma", 0) or 0)) * int(float(opt.get("oi", 0) or 0))
        if opt.get("optionType") == "CE": levels[s] -= g
        else: levels[s] += g
    sorted_s = sorted(levels.keys())
    cum = 0; flip_a = None; flip_b = None
    for s in sorted_s:
        prev = cum; cum += levels[s]
        if prev * cum < 0:
            if s > spot and flip_a is None: flip_a = s
            if s < spot: flip_b = s
    zone = "NEUTRAL"
    if flip_a is not None and flip_b is not None: zone = "BETWEEN_FLIPS"
    elif flip_a is not None: zone = "BELOW_FLIP"
    elif flip_b is not None: zone = "ABOVE_FLIP"
    return {"flip_levels": [s for s in sorted_s if levels.get(s, 0) != 0], "nearest_flip_above": flip_a, "nearest_flip_below": flip_b, "current_zone": zone}

def classify_gamma_regime(agg_gex: dict, dte: int) -> str:
    if dte > 30: return "NEUTRAL_GAMMA"
    threshold = 50_000_000 * (1 - dte / 30)
    net = agg_gex.get("net_gex", 0)
    if net < -threshold: return "LONG_GAMMA"
    elif net > threshold: return "SHORT_GAMMA"
    return "NEUTRAL_GAMMA"

def _get_gex_profile(chain: list[dict], spot: float, lot_size: int,
                     count: int | None = None) -> list[dict]:
    """Per-strike call/put GEX.

    2026-11-02: `count` used to default to 15, so the profile — and therefore
    the Call Wall / Put Wall derived from it on the frontend — could only ever
    report a strike within ±7 of spot. Real walls routinely sit 200-600 points
    away, which is why walls appeared to be "missing strikes". The profile is
    now the full chain by default; `count` remains available for callers that
    explicitly want a truncated view.
    """
    per = {}
    for opt in chain:
        s = int(float(opt.get("strikePrice", 0)))
        if s <= 0: continue
        if s not in per: per[s] = {"strike": s, "call_gex": 0, "put_gex": 0}
        g = abs(float(opt.get("gamma", 0) or 0)) * int(float(opt.get("oi", 0) or 0)) * lot_size
        if opt.get("optionType") == "CE": per[s]["call_gex"] += round(g, 2)
        else: per[s]["put_gex"] += round(g, 2)
    rows = sorted(per.values(), key=lambda x: x["strike"])
    if count is None:
        return rows
    near = sorted(rows, key=lambda x: abs(x["strike"] - spot))[:count]
    return sorted(near, key=lambda x: x["strike"])


def strike_band(rows: list[dict], spot: float, width: int = 7) -> dict:
    """Describe the display window around the *current* spot.

    Returns {spot, atm_strike, strike_step, width, strikes, lower, upper} where
    `strikes` is the exact list of `width` strikes on each side of the ATM
    strike (15 strikes total by default). The UI renders exactly this window
    and follows it as spot moves — previously the chart was pinned to a
    reference level (max pain) that could sit hundreds of points away, and the
    profile itself was truncated to "15 nearest spot" without telling anyone
    which strikes those were.
    """
    strikes = sorted({int(r.get("strike", 0)) for r in rows or [] if r.get("strike")})
    strikes = [s for s in strikes if s > 0]
    if not strikes or not spot or spot <= 0:
        return {"spot": spot, "atm_strike": None, "strike_step": 50,
                "width": width, "strikes": [], "lower": None, "upper": None}

    step = 50
    if len(strikes) > 1:
        diffs = sorted(b - a for a, b in zip(strikes, strikes[1:]) if b > a)
        if diffs:
            step = diffs[len(diffs) // 2]

    atm_idx = min(range(len(strikes)), key=lambda i: abs(strikes[i] - spot))
    lo = max(0, atm_idx - width)
    hi = min(len(strikes), atm_idx + width + 1)
    window = strikes[lo:hi]
    return {
        "spot": round(float(spot), 2),
        "atm_strike": strikes[atm_idx],
        "strike_step": step,
        "width": width,
        "strikes": window,
        "lower": window[0],
        "upper": window[-1],
    }


def compute_all_gex(chain: list[dict], spot: float, symbol: str = "NIFTY") -> dict:
    lot_size = get_lot_size(symbol)
    exp = chain[0].get("expiry", "") if chain else ""
    dte = calc_days_to_expiry(exp)["dte"]
    aggregate = calc_agg_gex(chain, lot_size)
    max_pain = calc_max_pain(chain)
    if max_pain["max_pain_strike"] is not None and spot > 0:
        max_pain["spot_deviation"] = spot - max_pain["max_pain_strike"]
        max_pain["spot_above_pain"] = max_pain["spot_deviation"] > 0
        max_pain["deviation_pct"] = round(max_pain["spot_deviation"] / max(spot, 1) * 100, 2)
    pin = find_pin_strike(chain, spot, dte)
    flip = detect_gamma_flip(chain, spot)
    gamma_regime = classify_gamma_regime(aggregate, dte)

    # Full-chain per-strike map: walls MUST be found on the whole chain, not
    # only inside the display window.
    full_profile = _get_gex_profile(chain, spot, lot_size)
    call_wall = put_wall = None
    if full_profile:
        _call = max(full_profile, key=lambda r: r.get("call_gex", 0) or 0)
        _put = max(full_profile, key=lambda r: r.get("put_gex", 0) or 0)
        call_wall = _call["strike"] if (_call.get("call_gex") or 0) > 0 else None
        put_wall = _put["strike"] if (_put.get("put_gex") or 0) > 0 else None

    # Display window: exactly ±7 strikes around the ATM, re-anchored every cycle.
    band = strike_band(full_profile, spot)
    window = set(band.get("strikes") or [])
    display_profile = [r for r in full_profile if r["strike"] in window] if window else full_profile

    return {
        "aggregate": aggregate, "max_pain": max_pain, "pin_strike": pin,
        "gamma_flip": flip, "gamma_regime": gamma_regime, "days_to_expiry": dte,
        "symbol": symbol,
        "gex_profile": display_profile,
        "call_wall": call_wall,
        "put_wall": put_wall,
        "band": band,
    }

def calc_per_strike_dex(option: dict, lot_size: int = DEFAULT_LOT_SIZE) -> dict:
    # Delta is broker-reported and already signed (CE positive, PE negative),
    # so unlike gamma no call/put split trick is needed — just sum directly.
    delta = float(option.get("delta", 0) or 0)
    oi = int(float(option.get("oi", 0) or 0))
    strike = int(float(option.get("strikePrice", 0)))
    opt_type = option.get("optionType", "")
    dex = delta * oi * lot_size
    return {"strike": strike, "option_type": opt_type, "dex": round(dex, 2), "delta": delta, "oi": oi}

def calc_agg_dex(chain: list[dict], lot_size: int = DEFAULT_LOT_SIZE) -> dict:
    per_strike = [calc_per_strike_dex(opt, lot_size) for opt in chain]
    call_dex = sum(d["dex"] for d in per_strike if d["option_type"] == "CE")
    put_dex = sum(d["dex"] for d in per_strike if d["option_type"] == "PE")
    return {"net_dex": round(call_dex + put_dex, 2), "call_dex": round(call_dex, 2), "put_dex": round(put_dex, 2), "profile": per_strike}

def calc_agg_theta_vega(chain: list[dict], lot_size: int = DEFAULT_LOT_SIZE) -> dict:
    """Net theta/vega dollar exposure -- same direct-sum pattern as
    calc_agg_dex above (both are broker-reported directly by AngelOne's
    optionGreek feed, so no Black-Scholes derivation is needed here, unlike
    vanna/charm below which the feed doesn't provide). Added 2026-07-15 for
    the Dealer Positioning Greeks summary card -- GEX/DEX/VEX/Charm already
    existed as dedicated engines/pages; theta/vega aggregates did not."""
    call_theta = put_theta = call_vega = put_vega = 0.0
    for opt in chain:
        oi = int(float(opt.get("oi", 0) or 0))
        theta = float(opt.get("theta", 0) or 0) * oi * lot_size
        vega = float(opt.get("vega", 0) or 0) * oi * lot_size
        if opt.get("optionType") == "CE":
            call_theta += theta
            call_vega += vega
        else:
            put_theta += theta
            put_vega += vega
    return {
        "net_theta": round(call_theta + put_theta, 2), "call_theta": round(call_theta, 2), "put_theta": round(put_theta, 2),
        "net_vega": round(call_vega + put_vega, 2), "call_vega": round(call_vega, 2), "put_vega": round(put_vega, 2),
    }

def _vanna_charm_for_option(option: dict, spot: float, dte: int, r: float = 0.065) -> tuple[float, float]:
    # BlackScholesCalculator is designed for futures price as S; a live futures
    # feed isn't wired into the cache, so spot is used as a disclosed approximation
    # (basis is small for near-dated NIFTY/BANKNIFTY and immaterial for exposure aggregation).
    from src.core.black_scholes import BlackScholesCalculator
    strike = float(option.get("strikePrice", 0))
    opt_type = option.get("optionType", "CE")
    # AngelOne's optionGreek response uses "impliedVolatility"; "iv" is not
    # a key it actually returns (see src/strategies/utils/option_lookup.py).
    iv = float(option.get("impliedVolatility", option.get("iv", 0)) or 0)
    sigma = iv / 100 if iv > 1 else iv
    if strike <= 0 or spot <= 0 or sigma <= 0 or opt_type not in ("CE", "PE"):
        return 0.0, 0.0
    T = max(dte, 1) / 365
    try:
        greeks = BlackScholesCalculator().calculate_option_price(S=spot, K=strike, T=T, r=r, sigma=sigma, option_type=opt_type)
        return float(greeks.get("vanna", 0.0)), float(greeks.get("charm", 0.0))
    except Exception:
        return 0.0, 0.0

def calc_agg_vex_charm(chain: list[dict], spot: float, dte: int, lot_size: int = DEFAULT_LOT_SIZE) -> dict:
    call_vex = put_vex = call_charm = put_charm = 0.0
    vex_profile = []
    charm_profile = []
    for opt in chain:
        strike = int(float(opt.get("strikePrice", 0)))
        if strike <= 0:
            continue
        opt_type = opt.get("optionType", "")
        oi = int(float(opt.get("oi", 0) or 0))
        vanna, charm = _vanna_charm_for_option(opt, spot, dte)
        vex = vanna * oi * lot_size
        chx = charm * oi * lot_size
        vex_profile.append({"strike": strike, "option_type": opt_type, "vex": round(vex, 2), "oi": oi})
        charm_profile.append({"strike": strike, "option_type": opt_type, "charm": round(chx, 2), "oi": oi})
        if opt_type == "CE":
            call_vex += vex
            call_charm += chx
        else:
            put_vex += vex
            put_charm += chx
    return {
        "vex": {"net_vex": round(put_vex - call_vex, 2), "call_vex": round(call_vex, 2), "put_vex": round(put_vex, 2), "profile": vex_profile},
        "charm": {"net_charm": round(put_charm - call_charm, 2), "call_charm": round(call_charm, 2), "put_charm": round(put_charm, 2), "profile": charm_profile},
    }

def compute_all_vex_dex(chain: list[dict], spot: float, symbol: str = "NIFTY") -> dict:
    lot_size = get_lot_size(symbol)
    exp = chain[0].get("expiry", "") if chain else ""
    dte = calc_days_to_expiry(exp)["dte"]
    dex = calc_agg_dex(chain, lot_size)
    vc = calc_agg_vex_charm(chain, spot, dte, lot_size)
    theta_vega = calc_agg_theta_vega(chain, lot_size)
    return {"dex": dex, "vex": vc["vex"], "charm": vc["charm"], "theta_vega": theta_vega, "days_to_expiry": dte, "symbol": symbol}
