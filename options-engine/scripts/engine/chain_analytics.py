"""
Per-strike option chain enrichment: strike-level PCR, ITM/OTM/ATM
classification, intrinsic/time value split. Pure computation over the
already-fetched live chain — no new persistence or broker calls.

Distinct from oi_heatmap's per-strike call/put OI grid and gex_engine's
GEX profile: this is the "option chain table" feature set (matches
Sensibull's chain columns), not a dedicated exposure engine.
"""

ATM_BAND_PCT = 0.0025  # within ~0.25% of spot counts as ATM, not ITM/OTM


def _moneyness(strike: float, spot: float, option_type: str) -> str:
    if spot <= 0:
        return "--"
    band = spot * ATM_BAND_PCT
    if abs(strike - spot) <= band:
        return "ATM"
    if option_type == "CE":
        return "ITM" if strike < spot else "OTM"
    return "ITM" if strike > spot else "OTM"


def _intrinsic_value(strike: float, spot: float, option_type: str) -> float:
    if option_type == "CE":
        return max(spot - strike, 0.0)
    return max(strike - spot, 0.0)


def _pop_from_delta(delta) -> float | None:
    """Per-strike probability-of-finishing-ITM-at-expiry, approximated as
    |delta| — the standard trader heuristic (delta is N(d2)-adjacent under
    Black-Scholes and is what every retail options platform uses for this;
    Sensibull's own "per-strike POP" is not more rigorously defined). Not to
    be confused with strategy-level POP (probability of profit at a given
    breakeven), which strategy_engine.py already computes more precisely."""
    if delta is None:
        return None
    try:
        d = float(delta)
    except (TypeError, ValueError):
        return None
    return round(min(abs(d), 1.0) * 100, 2)


def compute_synthetic_futures_price(chain: list[dict], spot: float) -> dict | None:
    """Synthetic futures price via put-call parity at the ATM strike:
    F = K_atm + CE_ltp - PE_ltp. Sensibull calls this "Synth Fut Price" —
    useful when the real futures LTP lags or isn't subscribed, since it's
    derivable from the option chain alone."""
    if spot <= 0 or not chain:
        return None
    by_strike: dict[int, dict] = {}
    for opt in chain:
        strike = int(float(opt.get("strikePrice", 0) or 0))
        opt_type = opt.get("optionType", "")
        if strike <= 0 or opt_type not in ("CE", "PE"):
            continue
        by_strike.setdefault(strike, {})[opt_type] = float(opt.get("ltp", 0) or 0)

    if not by_strike:
        return None
    atm_strike = min(by_strike, key=lambda k: abs(k - spot))
    pair = by_strike[atm_strike]
    if "CE" not in pair or "PE" not in pair:
        return None
    synthetic_price = atm_strike + pair["CE"] - pair["PE"]
    return {
        "atm_strike": atm_strike,
        "ce_ltp": round(pair["CE"], 2),
        "pe_ltp": round(pair["PE"], 2),
        "synthetic_price": round(synthetic_price, 2),
        "premium_over_spot": round(synthetic_price - spot, 2),
    }


def compute_chain_analytics(chain: list[dict], spot: float) -> dict:
    by_strike: dict[int, dict] = {}
    rows = []

    for opt in chain:
        strike = int(float(opt.get("strikePrice", 0)))
        opt_type = opt.get("optionType", "")
        if strike <= 0 or opt_type not in ("CE", "PE"):
            continue

        ltp = float(opt.get("ltp", 0) or 0)
        oi = int(float(opt.get("oi", 0) or 0))
        intrinsic = round(_intrinsic_value(strike, spot, opt_type), 2)
        time_value = round(max(ltp - intrinsic, 0.0), 2)

        rows.append({
            "strike": strike, "option_type": opt_type,
            # 2026-11-03: the token lets the browser patch this row's premium
            # from the SSE chain delta instead of waiting for the 20 s poll.
            "token": str(opt.get("token") or ""),
            "ltp": round(ltp, 2), "oi": oi,
            "oi_change": int(float(opt.get("oi_change", 0) or 0)),
            "oi_buildup": opt.get("oi_buildup", "NEUTRAL"),
            "iv": round(float(opt.get("impliedVolatility", opt.get("iv", 0)) or 0), 2),
            "volume": int(float(opt.get("volume", opt.get("tradeVolume", 0)) or 0)),
            "bid": round(float(opt.get("bid", 0) or 0), 2),
            "ask": round(float(opt.get("ask", 0) or 0), 2),
            "moneyness": _moneyness(strike, spot, opt_type),
            "intrinsic_value": intrinsic,
            "time_value": time_value,
            "pop": _pop_from_delta(opt.get("delta")),
            # AngelOne's optionGreek feed returns these as decimal strings
            # (e.g. "0.492400") -- same cast pattern as every other
            # feed-sourced numeric field in this file. No "rho" field exists
            # in that feed (confirmed against docs/ANGELONE_API_COMPLETE_GUIDE.md),
            # so it's not included here.
            "delta": round(float(opt.get("delta", 0) or 0), 4),
            "gamma": round(float(opt.get("gamma", 0) or 0), 6),
            "theta": round(float(opt.get("theta", 0) or 0), 2),
            "vega": round(float(opt.get("vega", 0) or 0), 2),
        })

        side = by_strike.setdefault(strike, {"strike": strike, "call_oi": 0, "put_oi": 0})
        if opt_type == "CE":
            side["call_oi"] += oi
        else:
            side["put_oi"] += oi

    for s in by_strike.values():
        s["pcr"] = round(s["put_oi"] / s["call_oi"], 4) if s["call_oi"] > 0 else None

    strike_pcr = sorted(by_strike.values(), key=lambda r: r["strike"])
    rows.sort(key=lambda r: (r["strike"], r["option_type"]))

    return {
        "spot": round(spot, 2), "rows": rows, "strike_pcr": strike_pcr,
        "synthetic_futures": compute_synthetic_futures_price(chain, spot),
    }


def near_atm_oi_snapshot_rows(chain: list[dict], spot: float, symbol: str, strike_band: int = 10) -> list[tuple]:
    """Rows for strike_oi_history: (symbol, strike, option_type, oi, oi_change, ltp),
    limited to the `strike_band` strikes nearest spot on each side so the
    history table doesn't grow unbounded with far-OTM strikes nobody
    compares (Multi-Strike OI is a near-the-money tool in practice)."""
    if spot <= 0 or not chain:
        return []
    strikes = sorted({int(float(o.get("strikePrice", 0))) for o in chain if float(o.get("strikePrice", 0)) > 0})
    if not strikes:
        return []
    atm_idx = min(range(len(strikes)), key=lambda i: abs(strikes[i] - spot))
    lo, hi = max(0, atm_idx - strike_band), min(len(strikes), atm_idx + strike_band + 1)
    keep = set(strikes[lo:hi])

    rows = []
    for opt in chain:
        strike = int(float(opt.get("strikePrice", 0)))
        opt_type = opt.get("optionType", "")
        if strike not in keep or opt_type not in ("CE", "PE"):
            continue
        rows.append((
            symbol, strike, opt_type,
            int(float(opt.get("oi", 0) or 0)), int(float(opt.get("oi_change", 0) or 0)),
            float(opt.get("ltp", 0) or 0),
        ))
    return rows


SORTABLE_FIELDS = {"oi", "oi_change", "iv", "volume", "time_value", "intrinsic_value", "ltp"}


def _add_iv_percentile(rows: list[dict]) -> None:
    """In-chain IV percentile (rank of this row's IV among all rows in the
    *current* chain snapshot) — not a historical IVP, but the closest
    same-chain analog usable without a rolling IV history per strike."""
    ivs = sorted(r["iv"] for r in rows)
    n = len(ivs)
    if n == 0:
        return
    for r in rows:
        rank = sum(1 for v in ivs if v <= r["iv"])
        r["iv_percentile_in_chain"] = round(rank / n * 100, 2)


def screen_chain(
    chain: list[dict], spot: float,
    option_type: str | None = None, buildup: str | None = None,
    min_iv: float | None = None, max_iv: float | None = None,
    min_oi_change: float | None = None, moneyness: str | None = None,
    sort_by: str = "oi_change", descending: bool = True, limit: int = 25,
    min_iv_percentile: float | None = None,
    max_pain_strike: float | None = None, max_pain_deviation_pct: float | None = None,
    min_volume_ratio: float | None = None,
) -> list[dict]:
    """Filter + rank chain rows by trader-facing criteria — the strike-level
    equivalent of Sensibull's IV/OI/PCR/buildup screener filters (this repo
    has no individual-stock F&O chain to scan across symbols, so the
    screener operates within the current index's chain instead).

    min_iv_percentile: keep rows whose IV rank within *this* chain snapshot
        is >= the given percentile (0-100).
    max_pain_strike + max_pain_deviation_pct: keep rows within
        max_pain_deviation_pct of spot-relative distance from max pain
        (e.g. max_pain_deviation_pct=2 keeps strikes within 2% of spot from
        the max pain strike — a "cluster near max pain" filter).
    min_volume_ratio: keep rows whose volume is >= min_volume_ratio times
        the mean volume across the (already option_type/moneyness-filtered)
        chain — a volume-breakout filter.
    """
    rows = compute_chain_analytics(chain, spot)["rows"]
    _add_iv_percentile(rows)

    if option_type in ("CE", "PE"):
        rows = [r for r in rows if r["option_type"] == option_type]
    if buildup:
        rows = [r for r in rows if r["oi_buildup"] == buildup]
    if moneyness:
        rows = [r for r in rows if r["moneyness"] == moneyness]
    if min_iv is not None:
        rows = [r for r in rows if r["iv"] >= min_iv]
    if max_iv is not None:
        rows = [r for r in rows if r["iv"] <= max_iv]
    if min_oi_change is not None:
        rows = [r for r in rows if r["oi_change"] >= min_oi_change]
    if min_iv_percentile is not None:
        rows = [r for r in rows if r["iv_percentile_in_chain"] >= min_iv_percentile]
    if max_pain_strike is not None and max_pain_deviation_pct is not None and spot > 0:
        rows = [
            r for r in rows
            if abs(r["strike"] - max_pain_strike) / spot * 100 <= max_pain_deviation_pct
        ]
    if min_volume_ratio is not None and rows:
        mean_vol = sum(r["volume"] for r in rows) / len(rows)
        if mean_vol > 0:
            rows = [r for r in rows if r["volume"] >= min_volume_ratio * mean_vol]

    sort_key = sort_by if sort_by in SORTABLE_FIELDS else "oi_change"
    rows.sort(key=lambda r: r.get(sort_key) or 0, reverse=descending)
    return rows[:max(1, min(limit, 100))]
