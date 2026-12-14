"""
Multi Straddle/Strangle Comparison — combined CE+PE premium series for up to
6 user-picked strike combos, plotted on one timeline (Sensibull's "Multi
Straddle-Strangle" feature). A combo is a (ce_strike, pe_strike) pair: equal
values = straddle (CE+PE at the same strike), different values = strangle
(CE+PE at different strikes). This module is pure — no DB access. It only
parses the combo query-string spec and merges/aggregates already-fetched
strike_oi_history rows (see db_manager.load_strike_oi_history) into combined
premium points. The route (routes_analytics.py) owns the DB query and hands
rows in here.

computed_at timestamps for two different strikes' rows from "the same" ~180s
persistence cycle will not match exactly (they're written a few hundred ms
apart), so merge_combo_premium_series buckets timestamps to a resolution
(default 60s) before pairing CE and PE rows rather than requiring exact
equality.
"""

from decimal import Decimal

MAX_COMBOS = 6


def parse_combo_string(raw: str) -> list[tuple[int, int]]:
    """Parse a query-string-friendly combo spec like "24000:24000,24100:23900"
    into [(24000, 24000), (24100, 23900)]. Each pair is (ce_strike, pe_strike);
    equal values = straddle, different = strangle. Silently skips any segment
    that doesn't parse as two colon-separated integers. Caps the result at
    MAX_COMBOS (truncates, doesn't error, if more are given)."""
    if not raw:
        return []

    combos: list[tuple[int, int]] = []
    for segment in raw.split(","):
        segment = segment.strip()
        if not segment:
            continue
        parts = segment.split(":")
        if len(parts) != 2:
            continue
        try:
            ce_strike = int(parts[0].strip())
            pe_strike = int(parts[1].strip())
        except ValueError:
            continue
        combos.append((ce_strike, pe_strike))
        if len(combos) >= MAX_COMBOS:
            break

    return combos


def _bucket_timestamp(dt, bucket_seconds: int):
    """Floor a datetime to the nearest bucket_seconds resolution, returning an
    epoch-seconds int usable as a dict key."""
    epoch = dt.timestamp()
    return int(epoch // bucket_seconds) * bucket_seconds


def merge_combo_premium_series(ce_rows: list[dict], pe_rows: list[dict], bucket_seconds: int = 60) -> list[dict]:
    """
    ce_rows and pe_rows are lists of row-dicts (already filtered to a single
    strike each by the caller): {"strike", "option_type", "computed_at",
    "oi", "oi_change", "ltp"}. This function merges the two LTP time series
    into a combined premium series.

    Each row's computed_at is bucketed to the nearest bucket_seconds (default
    60s). For each bucket present in BOTH sides, ltp is summed -> combined
    premium. Buckets with only one leg present are skipped (can't compute a
    combined premium without both legs).

    Returns a list of {"time": "<ISO string>", "premium": float}, sorted by
    time ascending. Decimal ltp is converted to float for JSON-serializability.
    """
    if not ce_rows or not pe_rows:
        return []

    ce_by_bucket: dict[int, dict] = {}
    for row in ce_rows:
        bucket = _bucket_timestamp(row["computed_at"], bucket_seconds)
        # Keep the latest row within a bucket if there are duplicates.
        ce_by_bucket[bucket] = row

    pe_by_bucket: dict[int, dict] = {}
    for row in pe_rows:
        bucket = _bucket_timestamp(row["computed_at"], bucket_seconds)
        pe_by_bucket[bucket] = row

    common_buckets = set(ce_by_bucket.keys()) & set(pe_by_bucket.keys())

    points = []
    for bucket in common_buckets:
        ce_row = ce_by_bucket[bucket]
        pe_row = pe_by_bucket[bucket]
        ce_ltp = float(ce_row["ltp"]) if isinstance(ce_row["ltp"], Decimal) else float(ce_row["ltp"] or 0)
        pe_ltp = float(pe_row["ltp"]) if isinstance(pe_row["ltp"], Decimal) else float(pe_row["ltp"] or 0)
        premium = ce_ltp + pe_ltp
        # Use the CE row's timestamp (bucketed side is equivalent either way)
        # for display purposes — prefer whichever timestamp is later between
        # the two rows so the label reflects when both legs were observed.
        display_time = max(ce_row["computed_at"], pe_row["computed_at"])
        points.append({"time": str(display_time), "_bucket": bucket, "premium": round(premium, 2)})

    points.sort(key=lambda p: p["_bucket"])
    for p in points:
        del p["_bucket"]

    return points


def build_multi_combo_series(combos: list[tuple[int, int]], rows_by_strike_type: dict) -> dict:
    """
    rows_by_strike_type is a dict keyed by (strike, option_type) -> list of
    row-dicts, one query's worth of results organized by the route so the
    same strike+type is never re-fetched twice across combos.

    For each (ce_strike, pe_strike) in combos, looks up the CE rows and PE
    rows, merges them via merge_combo_premium_series, and keys the result by
    a label: f"{ce_strike}" if ce_strike == pe_strike (straddle) else
    f"{ce_strike}/{pe_strike}" (strangle).

    Returns {"24000": [...], "24100/23900": [...]} — combos whose merged
    series ends up empty are skipped (not included in the result).
    """
    result: dict[str, list] = {}

    for ce_strike, pe_strike in combos:
        ce_rows = rows_by_strike_type.get((ce_strike, "CE"), [])
        pe_rows = rows_by_strike_type.get((pe_strike, "PE"), [])
        series = merge_combo_premium_series(ce_rows, pe_rows)
        if not series:
            continue
        label = f"{ce_strike}" if ce_strike == pe_strike else f"{ce_strike}/{pe_strike}"
        result[label] = series

    return result
