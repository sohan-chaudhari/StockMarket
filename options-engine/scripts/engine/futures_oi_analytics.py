"""
Futures OI analytics — merges the short in-memory rolling window kept by
DataWorker._fetch_futures_oi (scripts/engine/data_worker.py, ~30min at ~120s
resolution, see DataCache.futures_oi_history / .futures_oi_pattern in
scripts/engine/data_cache.py) with the longer Postgres-persisted history
(futures_oi_history table, via db.load_futures_oi_history) into a single
deduplicated, time-sorted series suitable for a "Futures OI chart" /
"Futures OI Change chart" (Sensibull feature-parity, Section 2) and as an
institutional-positioning signal (Section 14, FII/DII-adjacent context).

Pure functions only — no I/O, no DB/cache access. Callers (Flask routes,
schedulers, tests) fetch the raw inputs and pass them in.
"""

from __future__ import annotations

import datetime as _dt

__all__ = ["build_futures_oi_snapshot", "detect_oi_shift"]


def _to_naive_utc_seconds(value) -> _dt.datetime | None:
    """Normalize either an epoch float/int (from cache_history's `ts`) or a
    datetime (from db_rows' `computed_at`) into a timezone-naive UTC
    datetime, rounded to the second, so cache and DB points can be
    compared/deduped on a common basis."""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        dt = _dt.datetime.utcfromtimestamp(value)
    elif isinstance(value, _dt.datetime):
        if value.tzinfo is not None:
            dt = value.astimezone(_dt.timezone.utc).replace(tzinfo=None)
        else:
            dt = value
    else:
        return None
    return dt.replace(microsecond=0)


def build_futures_oi_snapshot(
    symbol: str,
    cache_history: list[dict] | None,
    cache_pattern: str | None,
    db_rows: list[dict] | None,
) -> dict:
    """Merge in-memory rolling window + DB history into one series and
    compute summary stats. Never raises — empty/malformed inputs yield a
    zeroed-out result with an empty series.

    Args:
        symbol: display symbol, passed straight through into the result.
        cache_history: list of {"oi": int, "price": float, "ts": epoch_seconds}
            from DataCache.futures_oi_history[<lowercase symbol>].
        cache_pattern: current pattern string from
            DataCache.futures_oi_pattern[<lowercase symbol>] (pass-through).
        db_rows: list of {"symbol", "computed_at": datetime, "oi", "price",
            "pattern"} from db.load_futures_oi_history(...).

    Returns:
        {
            "symbol": symbol,
            "current_oi": int,
            "current_price": float,
            "current_pattern": cache_pattern,
            "oi_change_pct": float,
            "series": [ {"time": iso_string, "oi": int, "price": float,
                          "pattern": str|None}, ... ],  # ascending, deduped
        }
    """
    cache_history = cache_history or []
    db_rows = db_rows or []

    # merged[key] = point dict; key is the rounded-to-second timestamp used
    # for dedup. DB rows are considered the more authoritative/complete
    # record (they carry a real `pattern`), so they're applied second and
    # win ties against cache points at the same second.
    merged: dict[_dt.datetime, dict] = {}

    for point in cache_history:
        ts_key = _to_naive_utc_seconds(point.get("ts"))
        if ts_key is None:
            continue
        merged[ts_key] = {
            "time": ts_key,
            "oi": int(point.get("oi") or 0),
            "price": float(point.get("price") or 0.0),
            "pattern": None,
        }

    for row in db_rows:
        ts_key = _to_naive_utc_seconds(row.get("computed_at"))
        if ts_key is None:
            continue
        merged[ts_key] = {
            "time": ts_key,
            "oi": int(row.get("oi") or 0),
            "price": float(row.get("price") or 0.0),
            "pattern": row.get("pattern"),
        }

    sorted_points = sorted(merged.values(), key=lambda p: p["time"])

    if not sorted_points:
        return {
            "symbol": symbol,
            "current_oi": 0,
            "current_price": 0.0,
            "current_pattern": cache_pattern,
            "oi_change_pct": 0.0,
            "series": [],
        }

    # The freshest point in the merged series is the most recent snapshot
    # available from either source, so tag it with the live cache pattern
    # (the DB pattern for that same instant would agree anyway; cache-only
    # points otherwise carry pattern=None since per-point pattern history
    # isn't kept in memory).
    latest = sorted_points[-1]
    if latest.get("pattern") is None and cache_pattern is not None:
        latest["pattern"] = cache_pattern

    first_oi = sorted_points[0]["oi"]
    latest_oi = latest["oi"]
    if first_oi:
        oi_change_pct = ((latest_oi - first_oi) / abs(first_oi)) * 100.0
    else:
        oi_change_pct = 0.0

    series = [
        {
            "time": p["time"].isoformat(),
            "oi": p["oi"],
            "price": p["price"],
            "pattern": p["pattern"],
        }
        for p in sorted_points
    ]

    return {
        "symbol": symbol,
        "current_oi": latest_oi,
        "current_price": latest["price"],
        "current_pattern": cache_pattern,
        "oi_change_pct": round(oi_change_pct, 4),
        "series": series,
    }


def detect_oi_shift(
    series: list[dict] | None,
    threshold_pct: float = 5.0,
    lookback_minutes: float = 15.0,
) -> dict | None:
    """Detect a sudden, significant OI shift by comparing the latest point
    in `series` (as produced by build_futures_oi_snapshot) against the point
    closest to `lookback_minutes` ago. Returns None if there isn't enough
    history, or if the change doesn't clear `threshold_pct`.

    Args:
        series: ascending list of {"time": iso_string, "oi": int, ...} —
            the "series" field from build_futures_oi_snapshot's output.
        threshold_pct: minimum absolute percent change in OI to flag.
        lookback_minutes: how far back to compare against; the point whose
            timestamp is closest to (latest_time - lookback_minutes) is used.

    Returns:
        {"shift_detected": True, "direction": "UP"|"DOWN", "pct_change": float,
         "from_oi": int, "to_oi": int} or None.
    """
    if not series or len(series) < 2:
        return None

    def _parse(t):
        try:
            return _dt.datetime.fromisoformat(t)
        except (TypeError, ValueError):
            return None

    parsed = [(_parse(p.get("time")), p.get("oi")) for p in series]
    parsed = [(t, oi) for t, oi in parsed if t is not None and oi is not None]
    if len(parsed) < 2:
        return None

    parsed.sort(key=lambda x: x[0])
    latest_time, latest_oi = parsed[-1]
    target_time = latest_time - _dt.timedelta(minutes=lookback_minutes)

    # Find the point with timestamp closest to target_time, restricted to
    # points at or before latest_time (all of parsed qualifies) and
    # excluding the latest point itself so we always compare two distinct
    # samples.
    candidates = parsed[:-1]
    if not candidates:
        return None
    reference_time, reference_oi = min(
        candidates, key=lambda x: abs((x[0] - target_time).total_seconds())
    )

    if not reference_oi:
        return None

    pct_change = ((latest_oi - reference_oi) / abs(reference_oi)) * 100.0

    if abs(pct_change) < threshold_pct:
        return None

    return {
        "shift_detected": True,
        "direction": "UP" if pct_change > 0 else "DOWN",
        "pct_change": round(pct_change, 4),
        "from_oi": reference_oi,
        "to_oi": latest_oi,
    }
