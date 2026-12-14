import datetime as dt
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.futures_oi_analytics import (
    build_futures_oi_snapshot,
    detect_oi_shift,
)


# ---------------------------------------------------------------------------
# Fixtures / helpers
# ---------------------------------------------------------------------------

def _epoch(minutes_ago: float, base: float) -> float:
    return base - minutes_ago * 60.0


def _dt_ago(minutes_ago: float, base: dt.datetime) -> dt.datetime:
    return base - dt.timedelta(minutes=minutes_ago)


# ---------------------------------------------------------------------------
# build_futures_oi_snapshot
# ---------------------------------------------------------------------------

def test_empty_inputs_return_zeroed_result():
    result = build_futures_oi_snapshot("NIFTY", [], "NEUTRAL", [])
    assert result["symbol"] == "NIFTY"
    assert result["current_oi"] == 0
    assert result["current_price"] == 0.0
    assert result["current_pattern"] == "NEUTRAL"
    assert result["oi_change_pct"] == 0.0
    assert result["series"] == []


def test_none_inputs_do_not_raise():
    result = build_futures_oi_snapshot("BANKNIFTY", None, None, None)
    assert result["series"] == []
    assert result["current_pattern"] is None


def test_cache_only_series_sorted_and_current_values():
    base = time.time()
    cache_history = [
        {"oi": 1000, "price": 100.0, "ts": _epoch(20, base)},
        {"oi": 1100, "price": 102.0, "ts": _epoch(10, base)},
        {"oi": 1200, "price": 105.0, "ts": _epoch(0, base)},
    ]
    result = build_futures_oi_snapshot("NIFTY", cache_history, "LONG_BUILDUP", [])
    assert [p["oi"] for p in result["series"]] == [1000, 1100, 1200]
    assert result["current_oi"] == 1200
    assert result["current_price"] == 105.0
    assert result["current_pattern"] == "LONG_BUILDUP"


def test_cache_history_out_of_order_gets_sorted():
    base = time.time()
    cache_history = [
        {"oi": 1200, "price": 105.0, "ts": _epoch(0, base)},
        {"oi": 1000, "price": 100.0, "ts": _epoch(20, base)},
        {"oi": 1100, "price": 102.0, "ts": _epoch(10, base)},
    ]
    result = build_futures_oi_snapshot("NIFTY", cache_history, "NEUTRAL", [])
    times = [p["time"] for p in result["series"]]
    assert times == sorted(times)
    assert [p["oi"] for p in result["series"]] == [1000, 1100, 1200]


def test_db_rows_only_series():
    now = dt.datetime(2026, 7, 3, 9, 0, 0)
    db_rows = [
        {"symbol": "NIFTY", "computed_at": _dt_ago(60, now), "oi": 5000, "price": 200.0, "pattern": "NEUTRAL"},
        {"symbol": "NIFTY", "computed_at": _dt_ago(30, now), "oi": 5500, "price": 205.0, "pattern": "LONG_BUILDUP"},
        {"symbol": "NIFTY", "computed_at": now, "oi": 6000, "price": 210.0, "pattern": "LONG_BUILDUP"},
    ]
    result = build_futures_oi_snapshot("NIFTY", [], "LONG_BUILDUP", db_rows)
    assert result["current_oi"] == 6000
    assert result["current_price"] == 210.0
    assert len(result["series"]) == 3
    # DB rows carry a real pattern per point
    assert result["series"][0]["pattern"] == "NEUTRAL"
    assert result["series"][-1]["pattern"] == "LONG_BUILDUP"


def test_merge_cache_and_db_deduplicates_overlap():
    # Use time.time() (real epoch-UTC, matching production DataCache.ts
    # values) as the anchor, and derive the equivalent naive-UTC datetime
    # from it for computed_at, so both sources agree on the same instants.
    now_epoch = time.time()
    now = dt.datetime.utcfromtimestamp(now_epoch).replace(microsecond=0)

    # DB has an older tail, cache has the fresher ~30 min window that
    # OVERLAPS the DB's most recent row at the same second.
    db_rows = [
        {"symbol": "NIFTY", "computed_at": now - dt.timedelta(minutes=60), "oi": 4000, "price": 190.0, "pattern": "NEUTRAL"},
        {"symbol": "NIFTY", "computed_at": now - dt.timedelta(minutes=30), "oi": 4500, "price": 195.0, "pattern": "SHORT_COVERING"},
    ]
    cache_history = [
        {"oi": 4500, "price": 195.0, "ts": now_epoch - 30 * 60},  # duplicate instant of DB's 2nd row
        {"oi": 4800, "price": 198.0, "ts": now_epoch - 15 * 60},
        {"oi": 5000, "price": 202.0, "ts": now_epoch},
    ]
    result = build_futures_oi_snapshot("NIFTY", cache_history, "LONG_BUILDUP", db_rows)

    # 2 DB rows + 3 cache rows, minus 1 duplicate instant = 4 unique points
    assert len(result["series"]) == 4
    ois = [p["oi"] for p in result["series"]]
    assert ois == [4000, 4500, 4800, 5000]
    # the duplicated instant should carry the DB's pattern (DB applied after cache, wins ties)
    dup_point = result["series"][1]
    assert dup_point["oi"] == 4500
    assert dup_point["pattern"] == "SHORT_COVERING"


def test_oi_change_pct_positive():
    base = time.time()
    cache_history = [
        {"oi": 1000, "price": 100.0, "ts": _epoch(20, base)},
        {"oi": 1100, "price": 102.0, "ts": _epoch(0, base)},
    ]
    result = build_futures_oi_snapshot("NIFTY", cache_history, "LONG_BUILDUP", [])
    assert result["oi_change_pct"] == 10.0


def test_oi_change_pct_negative():
    base = time.time()
    cache_history = [
        {"oi": 2000, "price": 100.0, "ts": _epoch(20, base)},
        {"oi": 1600, "price": 95.0, "ts": _epoch(0, base)},
    ]
    result = build_futures_oi_snapshot("NIFTY", cache_history, "LONG_UNWINDING", [])
    assert result["oi_change_pct"] == -20.0


def test_oi_change_pct_zero_first_oi_does_not_divide_by_zero():
    base = time.time()
    cache_history = [
        {"oi": 0, "price": 100.0, "ts": _epoch(20, base)},
        {"oi": 500, "price": 102.0, "ts": _epoch(0, base)},
    ]
    result = build_futures_oi_snapshot("NIFTY", cache_history, "LONG_BUILDUP", [])
    assert result["oi_change_pct"] == 0.0


def test_single_point_series_current_values_and_zero_change():
    base = time.time()
    cache_history = [{"oi": 777, "price": 55.5, "ts": base}]
    result = build_futures_oi_snapshot("BANKNIFTY", cache_history, "NEUTRAL", [])
    assert result["current_oi"] == 777
    assert result["current_price"] == 55.5
    assert result["oi_change_pct"] == 0.0
    assert len(result["series"]) == 1


def test_malformed_points_are_skipped_not_raised():
    cache_history = [
        {"oi": 1000, "price": 100.0, "ts": None},  # bad ts -> skipped
        {"oi": 1100, "price": 102.0, "ts": time.time()},
    ]
    result = build_futures_oi_snapshot("NIFTY", cache_history, "NEUTRAL", [])
    assert len(result["series"]) == 1
    assert result["current_oi"] == 1100


# ---------------------------------------------------------------------------
# detect_oi_shift
# ---------------------------------------------------------------------------

def _series_from_points(now: dt.datetime, points: list[tuple[float, int]]) -> list[dict]:
    """points: list of (minutes_ago, oi)."""
    return [
        {"time": (now - dt.timedelta(minutes=m)).isoformat(), "oi": oi, "price": 0.0, "pattern": None}
        for m, oi in points
    ]


def test_detect_oi_shift_triggers_on_genuine_spike():
    now = dt.datetime.utcnow()
    # 15 min ago: 10000 -> now: 11000 => +10% spike, threshold 5%
    series = _series_from_points(now, [(30, 9800), (15, 10000), (0, 11000)])
    shift = detect_oi_shift(series, threshold_pct=5.0)
    assert shift is not None
    assert shift["shift_detected"] is True
    assert shift["direction"] == "UP"
    assert shift["from_oi"] == 10000
    assert shift["to_oi"] == 11000
    assert shift["pct_change"] == 10.0


def test_detect_oi_shift_triggers_on_downward_spike():
    now = dt.datetime.utcnow()
    series = _series_from_points(now, [(30, 10200), (15, 10000), (0, 9000)])
    shift = detect_oi_shift(series, threshold_pct=5.0)
    assert shift is not None
    assert shift["direction"] == "DOWN"
    assert shift["pct_change"] == -10.0


def test_detect_oi_shift_does_not_trigger_on_gradual_change():
    now = dt.datetime.utcnow()
    # Only ~2% change over the lookback window -- below default 5% threshold
    series = _series_from_points(now, [(30, 9900), (15, 10000), (0, 10200)])
    shift = detect_oi_shift(series, threshold_pct=5.0)
    assert shift is None


def test_detect_oi_shift_does_not_trigger_on_flat_data():
    now = dt.datetime.utcnow()
    series = _series_from_points(now, [(30, 10000), (15, 10000), (0, 10000)])
    shift = detect_oi_shift(series, threshold_pct=5.0)
    assert shift is None


def test_detect_oi_shift_empty_series_returns_none():
    assert detect_oi_shift([], threshold_pct=5.0) is None
    assert detect_oi_shift(None, threshold_pct=5.0) is None


def test_detect_oi_shift_single_point_returns_none():
    now = dt.datetime.utcnow()
    series = _series_from_points(now, [(0, 10000)])
    assert detect_oi_shift(series, threshold_pct=5.0) is None


def test_detect_oi_shift_picks_closest_point_to_lookback():
    now = dt.datetime.utcnow()
    # Points at 40, 16, 2 minutes ago; lookback=15 should pick the 16-min-ago point
    # (closest to 15) over the 40-min-ago point.
    series = _series_from_points(now, [(40, 5000), (16, 10000), (2, 10600)])
    shift = detect_oi_shift(series, threshold_pct=5.0, lookback_minutes=15.0)
    assert shift is not None
    assert shift["from_oi"] == 10000
    assert shift["to_oi"] == 10600


def test_detect_oi_shift_respects_custom_threshold():
    now = dt.datetime.utcnow()
    series = _series_from_points(now, [(15, 10000), (0, 10300)])  # +3%
    assert detect_oi_shift(series, threshold_pct=5.0) is None
    shift = detect_oi_shift(series, threshold_pct=2.0)
    assert shift is not None
    assert shift["direction"] == "UP"


def test_detect_oi_shift_zero_reference_oi_does_not_raise():
    now = dt.datetime.utcnow()
    series = _series_from_points(now, [(15, 0), (0, 500)])
    assert detect_oi_shift(series, threshold_pct=5.0) is None


def test_detect_oi_shift_malformed_time_strings_are_skipped():
    now = dt.datetime.utcnow()
    series = [
        {"time": "not-a-timestamp", "oi": 9999, "price": 0.0, "pattern": None},
        {"time": (now - dt.timedelta(minutes=15)).isoformat(), "oi": 10000, "price": 0.0, "pattern": None},
        {"time": now.isoformat(), "oi": 11000, "price": 0.0, "pattern": None},
    ]
    shift = detect_oi_shift(series, threshold_pct=5.0)
    assert shift is not None
    assert shift["from_oi"] == 10000
    assert shift["to_oi"] == 11000


# ---------------------------------------------------------------------------
# Integration: build_futures_oi_snapshot -> detect_oi_shift
# ---------------------------------------------------------------------------

def test_end_to_end_snapshot_feeds_shift_detection():
    now_epoch = time.time()
    now = dt.datetime.utcfromtimestamp(now_epoch)
    db_rows = [
        {"symbol": "NIFTY", "computed_at": now - dt.timedelta(minutes=16), "oi": 20000, "price": 300.0, "pattern": "NEUTRAL"},
    ]
    cache_history = [
        {"oi": 20200, "price": 301.0, "ts": now_epoch - 8 * 60},
        {"oi": 23000, "price": 310.0, "ts": now_epoch},
    ]
    snapshot = build_futures_oi_snapshot("NIFTY", cache_history, "LONG_BUILDUP", db_rows)
    assert snapshot["current_oi"] == 23000
    shift = detect_oi_shift(snapshot["series"], threshold_pct=5.0)
    assert shift is not None
    assert shift["direction"] == "UP"
