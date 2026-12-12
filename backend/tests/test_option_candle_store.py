"""Persistence of option-contract candles (Phase 2C.4).

The store exists to stop paying the broker's account-wide historical quota for
bars that never change again. These tests cover the parts that decide whether a
provider call is still needed -- getting that wrong either wastes the quota (too
eager) or serves stale data as complete (too lax).
"""

from datetime import datetime, timedelta

import pytest

import option_candle_store as store


NOW = datetime(2026, 11, 4, 11, 30, 0)


@pytest.fixture()
def latest(monkeypatch):
    state = {"value": None}
    monkeypatch.setattr(store, "newest", lambda *a, **k: state["value"])
    return state


def test_nothing_stored_is_never_covered(latest):
    covered, seen = store.is_covered("111", "5m", NOW - timedelta(days=5), NOW,
                                     market_open=True, interval_seconds=300)
    assert covered is False and seen is None


def test_open_market_needs_a_bar_from_the_last_two_intervals(latest):
    end = NOW
    latest["value"] = end - timedelta(seconds=300)      # one bar behind: fine
    covered, _ = store.is_covered("111", "5m", end - timedelta(days=5), end,
                                  market_open=True, interval_seconds=300)
    assert covered is True

    latest["value"] = end - timedelta(minutes=40)       # badly behind: must fetch
    covered, _ = store.is_covered("111", "5m", end - timedelta(days=5), end,
                                  market_open=True, interval_seconds=300)
    assert covered is False


def test_closed_market_accepts_the_last_session(latest, monkeypatch):
    """Closed: the series must reach the MARKET's own last bar, not merely be
    "recent" -- a contract stopping at 11:25 used to count as complete."""
    monkeypatch.setattr(store, "market_last_bar", lambda *a, **k: NOW - timedelta(minutes=5))
    latest["value"] = NOW - timedelta(minutes=5)        # matches the market
    covered, _ = store.is_covered("111", "5m", NOW - timedelta(days=5), NOW,
                                  market_open=False, interval_seconds=300)
    assert covered is True


def test_closed_market_rejects_a_series_that_stops_mid_session(latest, monkeypatch):
    """The reported bug: data stopped at 11:25 while the market ran to 15:25."""
    monkeypatch.setattr(store, "market_last_bar",
                        lambda *a, **k: NOW.replace(hour=15, minute=25))
    latest["value"] = NOW.replace(hour=11, minute=25)   # died at 11:25 today
    covered, _ = store.is_covered("111", "5m", NOW - timedelta(days=5), NOW,
                                  market_open=False, interval_seconds=300)
    assert covered is False


def test_closed_market_still_rejects_ancient_data(latest):
    latest["value"] = NOW - timedelta(days=30)
    covered, _ = store.is_covered("111", "5m", NOW - timedelta(days=5), NOW,
                                  market_open=False, interval_seconds=300)
    assert covered is False


def test_data_older_than_the_window_is_not_coverage(latest):
    """A contract whose rows stop before the window starts must be re-fetched."""
    start = NOW - timedelta(days=5)
    latest["value"] = start - timedelta(days=1)
    covered, _ = store.is_covered("111", "5m", start, NOW,
                                  market_open=False, interval_seconds=300)
    assert covered is False


def test_interval_seconds_cover_every_supported_timeframe():
    import option_candles as oc
    for name in ("1m", "5m", "15m", "30m", "1h", "1D"):
        assert oc._INTERVAL_SECONDS[name] > 0


def test_write_is_a_no_op_for_an_empty_list():
    assert store.write(object(), "5m", []) == 0
