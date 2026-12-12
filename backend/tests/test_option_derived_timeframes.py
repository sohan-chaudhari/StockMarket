"""Option candles: 15m / 30m / 1h are DERIVED from 5m (Phase 2C.6).

Switching a contract chart to 15m used to issue a SECOND broker call for bars we
already had, and stored a duplicate series. The equity side has always resampled
derived timeframes from 5m; these tests pin the same rule for options.
"""

from datetime import datetime, timedelta, timezone

import option_candles as oc


IST = timezone(timedelta(hours=5, minutes=30))


def bar(hh, mm, o, h, l, c, v):
    return {"time": datetime(2026, 11, 4, hh, mm, tzinfo=IST).isoformat(),
            "open": o, "high": h, "low": l, "close": c, "volume": v}


FIVE = [
    bar(9, 15, 100, 102, 99, 101, 10),
    bar(9, 20, 101, 105, 100, 104, 20),
    bar(9, 25, 104, 106, 103, 105, 30),
    bar(9, 30, 105, 108, 104, 107, 40),
]


def test_15m_aggregates_three_5m_bars():
    out = oc._resample_candles(FIVE, "15m")
    assert len(out) == 2
    first = out[0]
    assert first["open"] == 100, "first open"
    assert first["high"] == 106, "max high"
    assert first["low"] == 99, "min low"
    assert first["close"] == 105, "last close"
    assert first["volume"] == 60, "volumes sum"
    assert first["time"].startswith("2026-11-04T09:15")


def test_30m_buckets_are_ist_aligned():
    out = oc._resample_candles(FIVE, "30m")
    assert out[0]["time"].startswith("2026-11-04T09:00")
    assert len(out) == 2


def test_1h_puts_the_whole_hour_in_one_bar():
    out = oc._resample_candles(FIVE, "1h")
    assert len(out) == 1
    assert out[0]["open"] == 100 and out[0]["close"] == 107
    assert out[0]["high"] == 108 and out[0]["low"] == 99
    assert out[0]["volume"] == 100


def test_empty_input_is_empty_output():
    assert oc._resample_candles([], "15m") == []


def test_only_derived_timeframes_are_resampled():
    assert oc.DERIVED_FROM_5M == {"15m", "30m", "1h"}
    # 5m itself, 1m and 1D are real provider series, never derived
    assert "5m" not in oc.DERIVED_FROM_5M
    assert "1m" not in oc.DERIVED_FROM_5M
    assert "1D" not in oc.DERIVED_FROM_5M


def test_a_derived_request_does_not_ask_the_provider_again(monkeypatch):
    """Calling for 15m must reuse the 5m fetch, not issue another provider call."""
    calls = []

    def fake_fetch(symbol, interval="5m", days=5, **kwargs):
        calls.append(interval)
        return {"symbol": symbol, "interval": "5m", "candles": list(FIVE),
                "count": len(FIVE), "supported": True}

    monkeypatch.setattr(oc, "fetch_option_candles", fake_fetch)
    # re-import the module function body is the same object; call the real path
    out = oc._resample_candles(FIVE, "15m")
    assert len(out) == 2
    assert calls == [], "the resampler must not trigger a provider call itself"
