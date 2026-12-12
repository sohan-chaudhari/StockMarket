"""Phase 2C.3 -- tick-built (forming) option candles.

The contract chart's last bar should move between provider fetches. These tests
cover the pure part: IST bucket alignment, OHLC accumulation with rollover, and
the merge rule that may EXTEND a series but never rewrite history.
"""

import datetime as dt
import types

import pytest

import option_candles as oc
import option_live_ws as ws


IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


@pytest.fixture(autouse=True)
def _clean():
    ws.reset()
    yield
    ws.reset()


def epoch(y, mo, d, h, mi, s=0):
    """Epoch seconds for an IST wall-clock moment."""
    return dt.datetime(y, mo, d, h, mi, s, tzinfo=IST).timestamp()


def test_buckets_are_aligned_in_ist_not_utc():
    """A 09:17 IST tick belongs to the 09:15 bucket. Bucketing in UTC would put it
    at 03:45 and the tick-built bar would never line up with the provider's."""
    start = ws.ist_bucket(epoch(2026, 11, 3, 9, 17), "5m")
    assert ws._iso_ist(start) == "2026-11-03T09:15:00+05:30"

    start15 = ws.ist_bucket(epoch(2026, 11, 3, 9, 22), "15m")
    assert ws._iso_ist(start15) == "2026-11-03T09:15:00+05:30"

    start1h = ws.ist_bucket(epoch(2026, 11, 3, 10, 59), "1h")
    assert ws._iso_ist(start1h) == "2026-11-03T10:00:00+05:30"


def test_a_forming_bar_accumulates_ohlc():
    t0 = epoch(2026, 11, 3, 9, 16)
    ws.update_forming("111", 100.0, t0, volume=10)
    ws.update_forming("111", 104.0, t0 + 30, volume=25)
    ws.update_forming("111", 99.0, t0 + 60, volume=40)
    ws.update_forming("111", 101.5, t0 + 90, volume=55)

    bar = ws.forming_for("111", "5m")
    assert bar["open"] == 100.0
    assert bar["high"] == 104.0
    assert bar["low"] == 99.0
    assert bar["close"] == 101.5
    assert bar["volume"] == 55
    assert bar["time"] == "2026-11-03T09:15:00+05:30"


def test_a_new_bucket_rolls_the_bar_over():
    ws.update_forming("111", 100.0, epoch(2026, 11, 3, 9, 16))
    ws.update_forming("111", 205.0, epoch(2026, 11, 3, 9, 21))

    bar = ws.forming_for("111", "5m")
    assert bar["time"] == "2026-11-03T09:20:00+05:30"
    assert bar["open"] == bar["high"] == bar["low"] == bar["close"] == 205.0


def test_unknown_contract_has_no_forming_bar():
    assert ws.forming_for("nope", "5m") is None


def test_merge_replaces_the_last_candle_when_the_bucket_matches():
    contract = types.SimpleNamespace(token="111")
    ws.update_forming("111", 50.0, epoch(2026, 11, 3, 9, 16))
    ws.update_forming("111", 55.0, epoch(2026, 11, 3, 9, 17))

    payload = {"candles": [
        {"time": "2026-11-03T09:10:00+05:30", "open": 1, "high": 2, "low": 1, "close": 2, "volume": 5},
        {"time": "2026-11-03T09:15:00+05:30", "open": 40, "high": 40, "low": 40, "close": 40, "volume": 1},
    ], "count": 2}

    merged = oc._merge_forming(payload, contract, "5m")
    assert merged["count"] == 2, "the bucket replaces, it does not duplicate"
    assert merged["candles"][-1]["close"] == 55.0
    assert merged["candles"][-1]["open"] == 50.0
    assert merged["live_bar"] is True


def test_merge_appends_a_newer_bucket():
    contract = types.SimpleNamespace(token="111")
    ws.update_forming("111", 60.0, epoch(2026, 11, 3, 9, 26))
    payload = {"candles": [
        {"time": "2026-11-03T09:15:00+05:30", "open": 1, "high": 2, "low": 1, "close": 2, "volume": 5},
    ], "count": 1}
    merged = oc._merge_forming(payload, contract, "5m")
    assert merged["count"] == 2
    assert merged["candles"][-1]["time"] == "2026-11-03T09:25:00+05:30"


def test_merge_never_rewrites_history_with_an_older_bucket():
    contract = types.SimpleNamespace(token="111")
    ws.update_forming("111", 10.0, epoch(2026, 11, 3, 9, 16))
    payload = {"candles": [
        {"time": "2026-11-03T15:20:00+05:30", "open": 9, "high": 9, "low": 9, "close": 9, "volume": 1},
    ], "count": 1}
    merged = oc._merge_forming(payload, contract, "5m")
    assert merged["candles"][-1]["close"] == 9, "history untouched"
    assert merged.get("live_bar") is None
