"""
Per-contract OI buildup classification — the standard 2x2 convention used
across options platforms (LTP direction x OI direction for THIS contract),
distinct from oi_microstructure.py's _compute_buildup_interpretation, which
classifies the whole chain using the underlying SPOT's direction against
aggregate OI change. That coarser signal answers "is the market as a whole
building bullish or bearish exposure"; this one answers "is this specific
strike/side seeing fresh buying, fresh selling, or exits" — the per-row
classification shown on institutional option chains (Sensibull's OI
Build-up column and equivalents).
"""

LONG_BUILDUP = "LONG_BUILDUP"
SHORT_BUILDUP = "SHORT_BUILDUP"
SHORT_COVERING = "SHORT_COVERING"
LONG_UNWINDING = "LONG_UNWINDING"
NEUTRAL = "NEUTRAL"


def classify_buildup(oi_change: float, ltp_change: float) -> str:
    if oi_change > 0 and ltp_change > 0:
        return LONG_BUILDUP
    if oi_change > 0 and ltp_change < 0:
        return SHORT_BUILDUP
    if oi_change < 0 and ltp_change > 0:
        return SHORT_COVERING
    if oi_change < 0 and ltp_change < 0:
        return LONG_UNWINDING
    return NEUTRAL


def annotate_chain_with_buildup(chain: list[dict], prev_chain: list[dict]) -> None:
    """Mutates each contract in `chain` in place, adding oi_change, ltp_change,
    and oi_buildup — keyed against `prev_chain` by broker token."""
    prev_oi_map = {c.get("token"): int(float(c.get("oi", 0) or 0)) for c in prev_chain}
    prev_ltp_map = {c.get("token"): float(c.get("ltp", 0) or 0) for c in prev_chain}
    for c in chain:
        token = c.get("token")
        oi_change = int(float(c.get("oi", 0) or 0)) - prev_oi_map.get(token, 0)
        prev_ltp = prev_ltp_map.get(token, 0)
        curr_ltp = float(c.get("ltp", 0) or 0)
        ltp_change = round(curr_ltp - prev_ltp, 2) if prev_ltp else 0.0
        c["oi_change"] = oi_change
        c["ltp_change"] = ltp_change
        c["oi_buildup"] = classify_buildup(oi_change, ltp_change)
