"""
IV expansion/crush regime detection — a flagged signal, distinct from the
plain IV(ATM) intraday chart already built. Operates on the same atm_iv
series already persisted every EIFE cycle in flow_history (see
db_manager.load_flow_history), so no new data source is needed.

Pure function — no I/O. Callers fetch flow_history rows and pass them in.
"""

EXPANSION = "IV_EXPANSION"
CRUSH = "IV_CRUSH"
STABLE = "STABLE"


def detect_iv_regime(history: list[dict], window: int = 5, threshold_pct: float = 15.0) -> dict:
    """history: flow_history rows ordered DESCENDING by computed_at (the
    order load_flow_history returns), each with an 'atm_iv' field (may be
    None/Decimal/float). window: how many of the most recent snapshots to
    compare the current IV against (compares latest vs. the point `window`
    snapshots back). threshold_pct: minimum absolute % change in IV to
    flag a regime (below this, classified STABLE).

    Returns:
        {"regime": "IV_EXPANSION"|"IV_CRUSH"|"STABLE", "current_iv": float|None,
         "reference_iv": float|None, "pct_change": float, "window": int}
    or, if there's not enough data to compare:
        {"regime": "STABLE", "current_iv": float|None, "reference_iv": None,
         "pct_change": 0.0, "window": window}
    """
    ivs = []
    for row in history:
        v = row.get("atm_iv")
        if v is None:
            continue
        try:
            ivs.append(float(v))
        except (TypeError, ValueError):
            continue

    if not ivs:
        return {"regime": STABLE, "current_iv": None, "reference_iv": None, "pct_change": 0.0, "window": window}

    current_iv = ivs[0]  # history is DESC by time, so index 0 is most recent

    if len(ivs) <= window:
        return {"regime": STABLE, "current_iv": round(current_iv, 2), "reference_iv": None, "pct_change": 0.0, "window": window}

    reference_iv = ivs[window]
    if reference_iv <= 0:
        return {"regime": STABLE, "current_iv": round(current_iv, 2), "reference_iv": round(reference_iv, 2), "pct_change": 0.0, "window": window}

    pct_change = ((current_iv - reference_iv) / reference_iv) * 100.0

    if pct_change >= threshold_pct:
        regime = EXPANSION
    elif pct_change <= -threshold_pct:
        regime = CRUSH
    else:
        regime = STABLE

    return {
        "regime": regime,
        "current_iv": round(current_iv, 2),
        "reference_iv": round(reference_iv, 2),
        "pct_change": round(pct_change, 2),
        "window": window,
    }
