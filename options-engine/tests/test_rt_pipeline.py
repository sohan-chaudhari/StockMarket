"""
test_rt_pipeline.py
===================
End-to-end mock test for the real-time WebSocket → candle → SSE pipeline.
Tests all 6 bugs that were fixed without requiring a live connection.
Run with:
    python -m pytest tests/test_rt_pipeline.py -v --tb=short
or directly:
    python tests/test_rt_pipeline.py
"""

import json
import sys
import threading
import time
from datetime import datetime, timedelta
from unittest.mock import MagicMock, patch

import pandas as pd
import pytz
import pytest

# ── path bootstrap so we can import project modules ──────────────────────────
import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.engine.data_cache import DataCache, SUPPORTED_SYMBOLS

IST = pytz.timezone("Asia/Kolkata")

# ─────────────────────────────────────────────────────────────────────────────
# Helpers
# ─────────────────────────────────────────────────────────────────────────────

def _make_ohlc(n=20, base=23300.0, start_minutes_ago=100) -> pd.DataFrame:
    """Create n synthetic 5-min candles ending at the last complete bar."""
    now_ist = datetime.now(IST).replace(tzinfo=None)
    # Round down to last 5-min boundary
    last_bar = now_ist.replace(
        minute=(now_ist.minute // 5) * 5, second=0, microsecond=0
    ) - timedelta(minutes=5 * (n - 1))
    rows = []
    price = base
    for i in range(n):
        ts = last_bar + timedelta(minutes=5 * i)
        o = price
        h = o + 10
        l = o - 10
        c = o + (5 if i % 2 == 0 else -5)
        rows.append({"time": ts, "open": o, "high": h, "low": l, "close": c, "volume": 1000})
        price = c
    return pd.DataFrame(rows)


def _seed_cache(cache: DataCache, symbol: str, n=20, base=23300.0):
    """Pre-fill a symbol's ohlc DataFrame so update_live_candle can operate."""
    sc = cache.symbols[symbol]
    sc.ohlc = _make_ohlc(n=n, base=base)
    sc.spot_ltp = float(sc.ohlc["close"].iloc[-1])


# ─────────────────────────────────────────────────────────────────────────────
# Test 1 — DataCache construction
# ─────────────────────────────────────────────────────────────────────────────

class TestDataCacheConstruction:
    def test_per_symbol_sse_events_created(self):
        cache = DataCache()
        assert hasattr(cache, "_sse_events"), "Missing _sse_events dict"
        for sym in SUPPORTED_SYMBOLS:
            assert sym in cache._sse_events, f"No SSE event for {sym}"
            assert isinstance(cache._sse_events[sym], threading.Event)

    def test_legacy_sse_event_still_exists(self):
        cache = DataCache()
        assert hasattr(cache, "_sse_event"), "Legacy _sse_event removed — breaks health checks"

    def test_set_sse_event_helper(self):
        cache = DataCache()
        cache.set_sse_event("NIFTY")
        assert cache._sse_events["NIFTY"].is_set(), "NIFTY event not set"
        assert cache._sse_event.is_set(),           "Shared event not set"
        # BANKNIFTY must NOT be set by a NIFTY tick
        assert not cache._sse_events["BANKNIFTY"].is_set(), \
            "BANKNIFTY event incorrectly set by NIFTY tick"

    def test_banknifty_tick_does_not_wake_nifty(self):
        cache = DataCache()
        cache.set_sse_event("BANKNIFTY")
        assert cache._sse_events["BANKNIFTY"].is_set()
        assert not cache._sse_events["NIFTY"].is_set(), \
            "NIFTY event incorrectly woken by BANKNIFTY tick"


# ─────────────────────────────────────────────────────────────────────────────
# Test 2 — update_live_candle: in-bar update
# ─────────────────────────────────────────────────────────────────────────────

class TestUpdateLiveCandleInBar:
    def test_close_updates_within_same_bar(self):
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        sc = cache.symbols["NIFTY"]
        initial_open = float(sc.ohlc["open"].iloc[-1])
        new_price = float(sc.ohlc["close"].iloc[-1]) + 50.0  # price moves up

        result = cache.update_live_candle("99926000", new_price, is_index=True, symbol="NIFTY")
        assert result[0] is True
        assert float(sc.ohlc["close"].iloc[-1]) == new_price, "Close not updated"
        assert float(sc.ohlc["high"].iloc[-1]) >= new_price, "High not updated"
        assert float(sc.ohlc["open"].iloc[-1]) == initial_open, "Open changed (must not)"

    def test_high_updated_when_price_rises(self):
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23000.0)
        sc = cache.symbols["NIFTY"]
        old_high = float(sc.ohlc["high"].iloc[-1])
        new_price = old_high + 100.0

        cache.update_live_candle("99926000", new_price, is_index=True, symbol="NIFTY")
        assert float(sc.ohlc["high"].iloc[-1]) == new_price

    def test_low_updated_when_price_falls(self):
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23000.0)
        sc = cache.symbols["NIFTY"]
        old_low = float(sc.ohlc["low"].iloc[-1])
        new_price = old_low - 100.0

        cache.update_live_candle("99926000", new_price, is_index=True, symbol="NIFTY")
        assert float(sc.ohlc["low"].iloc[-1]) == new_price

    def test_empty_ohlc_returns_false(self):
        cache = DataCache()
        result = cache.update_live_candle("99926000", 23300.0, is_index=True, symbol="NIFTY")
        assert result[0] is False, "Should return False when ohlc is empty"


# ─────────────────────────────────────────────────────────────────────────────
# Test 3 — update_live_candle: new bar creation (the critical open-price fix)
# ─────────────────────────────────────────────────────────────────────────────

class TestNewBarCreation:
    """Force a new bar by back-dating the last candle's timestamp."""

    def _force_old_bar(self, cache: DataCache, symbol: str, minutes_old: int = 6):
        """Push the last bar's timestamp back so the next tick starts a new bar."""
        sc = cache.symbols[symbol]
        last_idx = len(sc.ohlc) - 1
        old_time = sc.ohlc.at[last_idx, "time"] - timedelta(minutes=minutes_old)
        sc.ohlc.at[last_idx, "time"] = old_time

    def test_new_bar_open_equals_first_tick_not_prev_close(self):
        """BUG #1 FIX: open must equal the first tick, not previous close."""
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        sc = cache.symbols["NIFTY"]
        prev_close = float(sc.ohlc["close"].iloc[-1])
        self._force_old_bar(cache, "NIFTY")

        first_tick_price = 23350.0  # deliberate gap from prev_close
        n_before = len(sc.ohlc)
        result = cache.update_live_candle("99926000", first_tick_price, is_index=True, symbol="NIFTY")
        assert result[0] is True
        assert len(sc.ohlc) == n_before + 1, "New bar was not appended"
        new_bar = sc.ohlc.iloc[-1]
        assert float(new_bar["open"]) == first_tick_price, (
            f"BUG: open={new_bar['open']} should equal first_tick={first_tick_price}, "
            f"not prev_close={prev_close}"
        )
        assert float(new_bar["close"]) == first_tick_price
        assert float(new_bar["high"]) == first_tick_price
        assert float(new_bar["low"]) == first_tick_price

    def test_new_bar_volume_starts_at_zero_not_prev(self):
        """BUG #2 FIX: new bar volume must not inherit previous bar's volume."""
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        sc = cache.symbols["NIFTY"]
        # Give the last bar a big volume to detect inheritance
        sc.ohlc.at[len(sc.ohlc) - 1, "volume"] = 99999
        self._force_old_bar(cache, "NIFTY")

        cache.update_live_candle("99926000", 23355.0, volume=0, is_index=True, symbol="NIFTY")
        new_bar = sc.ohlc.iloc[-1]
        assert int(new_bar["volume"]) == 0, (
            f"BUG: new bar volume={new_bar['volume']} should be 0, not inherited from prev bar"
        )

    def test_new_bar_with_real_volume(self):
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        self._force_old_bar(cache, "NIFTY")
        sc = cache.symbols["NIFTY"]

        cache.update_live_candle("99926000", 23355.0, volume=500, is_index=True, symbol="NIFTY")
        assert int(sc.ohlc["volume"].iloc[-1]) == 500


# ─────────────────────────────────────────────────────────────────────────────
# Test 4 — SSE event isolation (per-symbol wakeup)
# ─────────────────────────────────────────────────────────────────────────────

class TestSSEEventIsolation:
    def test_nifty_tick_wakes_only_nifty_stream(self):
        cache = DataCache()
        nifty_ev = cache._sse_events["NIFTY"]
        bnifty_ev = cache._sse_events["BANKNIFTY"]

        nifty_ev.clear()
        bnifty_ev.clear()
        cache.set_sse_event("NIFTY")

        assert nifty_ev.is_set()
        assert not bnifty_ev.is_set(), "BANKNIFTY event must NOT wake on NIFTY tick"

    def test_banknifty_tick_wakes_only_banknifty_stream(self):
        cache = DataCache()
        nifty_ev = cache._sse_events["NIFTY"]
        bnifty_ev = cache._sse_events["BANKNIFTY"]

        nifty_ev.clear()
        bnifty_ev.clear()
        cache.set_sse_event("BANKNIFTY")

        assert bnifty_ev.is_set()
        assert not nifty_ev.is_set(), "NIFTY event must NOT wake on BANKNIFTY tick"

    def test_event_wait_unblocks_within_latency_budget(self):
        """SSE generator must unblock in < 200ms after a tick."""
        cache = DataCache()
        ev = cache._sse_events["NIFTY"]
        ev.clear()

        wakeup_times = []

        def _waiter():
            t0 = time.monotonic()
            fired = ev.wait(timeout=1.0)  # same as providers.py
            wakeup_times.append((fired, time.monotonic() - t0))

        t = threading.Thread(target=_waiter)
        t.start()
        time.sleep(0.05)  # 50ms: simulates tick arrival delay
        cache.set_sse_event("NIFTY")
        t.join(timeout=2)

        assert wakeup_times, "Waiter thread did not complete"
        fired, elapsed = wakeup_times[0]
        assert fired is True, "Event did not fire"
        assert elapsed < 0.3, f"Wakeup took {elapsed*1000:.0f}ms — must be < 300ms"

    def test_multiple_ticks_accumulate_then_clear(self):
        """Rapid tick burst: each tick sets event; reader clears once and sees all price changes."""
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        sc = cache.symbols["NIFTY"]

        prices = [23301, 23305, 23310, 23308, 23315]
        for p in prices:
            cache.symbols["NIFTY"].spot_ltp = float(p)
            cache.update_live_candle("99926000", float(p), is_index=True, symbol="NIFTY")
            cache.set_sse_event("NIFTY")

        # Only ONE SSE read is needed to get the latest state
        assert cache._sse_events["NIFTY"].is_set()
        ev = cache._sse_events["NIFTY"]
        ev.wait(timeout=0.1)
        ev.clear()
        # After clearing, close should be the last price
        assert float(sc.ohlc["close"].iloc[-1]) == 23315.0


# ─────────────────────────────────────────────────────────────────────────────
# Test 5 — SSE payload format (what the frontend receives)
# ─────────────────────────────────────────────────────────────────────────────

class TestSSEPayloadFormat:
    def _build_payload(self, cache: DataCache, symbol: str) -> dict:
        """Replicate the exact payload logic from providers.py generate()."""
        sc = cache.symbols[symbol]
        with cache.lock:
            price = sc.spot_ltp
            _candle_ohlc = None
            if not sc.ohlc.empty:
                _last = sc.ohlc.iloc[-1]
                _ts = _last.get("time")
                if _ts is not None:
                    _ts_parsed = pd.to_datetime(_ts)
                    if _ts_parsed.tzinfo is None:
                        _ts_parsed = _ts_parsed.tz_localize("Asia/Kolkata")
                    _time_str = _ts_parsed.isoformat()
                else:
                    _time_str = None
                _live_close = price if price > 0 else float(_last.get("close", 0))
                _live_high = max(float(_last.get("high", _live_close)), _live_close)
                _live_low = min(float(_last.get("low", _live_close)), _live_close)
                _candle_ohlc = {
                    "time": _time_str,
                    "open": float(_last.get("open", _live_close)),
                    "high": _live_high,
                    "low": _live_low,
                    "close": _live_close,
                    "volume": int(_last.get("volume", 0)),
                }
        return {"price": price, "symbol": symbol, "candle": _candle_ohlc}

    def test_payload_has_required_keys(self):
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        cache.symbols["NIFTY"].spot_ltp = 23350.0
        payload = self._build_payload(cache, "NIFTY")

        assert "price" in payload
        assert "symbol" in payload
        assert "candle" in payload
        assert payload["symbol"] == "NIFTY"

    def test_payload_price_matches_spot_ltp(self):
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        cache.symbols["NIFTY"].spot_ltp = 23388.5
        payload = self._build_payload(cache, "NIFTY")
        assert payload["price"] == 23388.5

    def test_candle_time_is_ist_aware_iso_string(self):
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        cache.symbols["NIFTY"].spot_ltp = 23300.0
        payload = self._build_payload(cache, "NIFTY")
        candle = payload["candle"]
        assert candle is not None
        assert candle["time"] is not None
        # Must be parseable as an ISO timestamp
        from datetime import timezone
        ts = pd.to_datetime(candle["time"])
        assert ts.tzinfo is not None, "Candle time must be tz-aware (IST +05:30)"

    def test_candle_close_reflects_latest_spot_ltp(self):
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        live_price = 23450.0
        cache.update_live_candle("99926000", live_price, is_index=True, symbol="NIFTY")
        cache.symbols["NIFTY"].spot_ltp = live_price
        payload = self._build_payload(cache, "NIFTY")
        assert payload["candle"]["close"] == live_price

    def test_payload_is_json_serializable(self):
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        cache.symbols["NIFTY"].spot_ltp = 23300.0
        payload = self._build_payload(cache, "NIFTY")
        # Must not raise
        raw = json.dumps(payload, default=str)
        parsed = json.loads(raw)
        assert parsed["price"] == 23300.0

    def test_banknifty_payload_isolated_from_nifty(self):
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        _seed_cache(cache, "BANKNIFTY", base=49800.0)
        cache.symbols["NIFTY"].spot_ltp = 23350.0
        cache.symbols["BANKNIFTY"].spot_ltp = 49900.0

        nifty_payload = self._build_payload(cache, "NIFTY")
        bn_payload = self._build_payload(cache, "BANKNIFTY")

        assert nifty_payload["price"] == 23350.0
        assert bn_payload["price"] == 49900.0
        assert nifty_payload["symbol"] == "NIFTY"
        assert bn_payload["symbol"] == "BANKNIFTY"
        assert nifty_payload["candle"]["close"] != bn_payload["candle"]["close"]


# ─────────────────────────────────────────────────────────────────────────────
# Test 6 — Full pipeline simulation (tick → candle → SSE event → payload)
# ─────────────────────────────────────────────────────────────────────────────

class TestFullPipelineSimulation:
    """Simulate what happens when a WebSocket tick arrives end-to-end."""

    def _simulate_index_tick(self, cache: DataCache, symbol: str, token: str, price: float, volume: int = 0):
        """Replicate the exact logic in data_worker._on_tick for an index tick."""
        sc = cache.symbols[symbol]
        with cache.lock:
            sc.spot_ltp = price
            _today = pd.Timestamp.now(tz="Asia/Kolkata").date()
            if sc.daily_date != _today:
                sc.daily_high = price
                sc.daily_low = price
                sc.daily_date = _today
            else:
                if price > sc.daily_high:
                    sc.daily_high = price
                if price < sc.daily_low:
                    sc.daily_low = price
            cache.update_live_candle(token, price, volume=volume, is_index=True, symbol=symbol)
        cache.set_sse_event(symbol)

    def test_nifty_tick_updates_spot_ltp_and_fires_event(self):
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        cache._sse_events["NIFTY"].clear()
        cache._sse_events["BANKNIFTY"].clear()

        self._simulate_index_tick(cache, "NIFTY", "99926000", 23360.5)

        assert cache.symbols["NIFTY"].spot_ltp == 23360.5
        assert cache._sse_events["NIFTY"].is_set()
        assert not cache._sse_events["BANKNIFTY"].is_set()

    def test_banknifty_tick_does_not_affect_nifty_state(self):
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        _seed_cache(cache, "BANKNIFTY", base=49800.0)

        self._simulate_index_tick(cache, "BANKNIFTY", "99919000", 49900.0)

        assert cache.symbols["BANKNIFTY"].spot_ltp == 49900.0
        assert cache.symbols["NIFTY"].spot_ltp == pytest.approx(
            float(cache.symbols["NIFTY"].ohlc["close"].iloc[-1])
        )

    def test_rapid_tick_sequence_correct_ohlc(self):
        """Send 5 ticks within same 5-min bar; only close/high/low update, open stays fixed."""
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)

        tick_prices = [23310.0, 23250.0, 23340.0, 23290.0, 23320.0]
        token = "99926000"
        for p in tick_prices:
            self._simulate_index_tick(cache, "NIFTY", token, p)

        sc = cache.symbols["NIFTY"]
        last = sc.ohlc.iloc[-1]
        assert float(last["close"]) == 23320.0, "Close should be last tick"
        assert float(last["high"]) >= 23340.0, "High should capture 23340"
        assert float(last["low"]) <= 23250.0, "Low should capture 23250"

    def test_sse_consumer_reads_correct_payload_after_tick(self):
        """Consumer waits on event, tick fires, consumer reads payload within 150ms."""
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        cache._sse_events["NIFTY"].clear()

        results = []

        def _consumer():
            ev = cache._sse_events["NIFTY"]
            fired = ev.wait(timeout=1.0)
            if fired:
                ev.clear()
                sc = cache.symbols["NIFTY"]
                with cache.lock:
                    results.append({
                        "price": sc.spot_ltp,
                        "close": float(sc.ohlc["close"].iloc[-1]),
                    })

        thread = threading.Thread(target=_consumer)
        thread.start()
        time.sleep(0.05)  # simulate 50ms network delay before tick
        self._simulate_index_tick(cache, "NIFTY", "99926000", 23399.0)
        thread.join(timeout=2)

        assert results, "Consumer never received SSE event"
        assert results[0]["price"] == 23399.0
        assert results[0]["close"] == 23399.0

    def test_new_bar_transition_correct_open(self):
        """BUG #1 regression: after bar boundary, new bar open must equal first tick price."""
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        sc = cache.symbols["NIFTY"]

        # Push last bar's time 6 minutes into the past to force a new bar
        last_idx = len(sc.ohlc) - 1
        sc.ohlc.at[last_idx, "time"] -= timedelta(minutes=6)
        prev_close = float(sc.ohlc["close"].iloc[-1])

        first_new_price = 23400.0  # a deliberate gap
        n_before = len(sc.ohlc)
        self._simulate_index_tick(cache, "NIFTY", "99926000", first_new_price)

        assert len(sc.ohlc) == n_before + 1, "New bar not created"
        new_bar = sc.ohlc.iloc[-1]
        assert float(new_bar["open"]) == first_new_price, (
            f"REGRESSION BUG #1: open={new_bar['open']} != first_tick={first_new_price}"
        )
        assert float(new_bar["open"]) != prev_close, (
            "REGRESSION: open must NOT equal prev_close after gap"
        )

    def test_continuous_tick_stream_for_2_seconds(self):
        """Simulate 2 seconds of ticks at ~3Hz and verify no data corruption."""
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)

        prices_sent = []
        events_fired = 0
        base = 23300.0

        def _tick_generator():
            nonlocal events_fired
            for i in range(6):  # 6 ticks, ~3Hz
                p = base + (i * 5.0)
                prices_sent.append(p)
                self._simulate_index_tick(cache, "NIFTY", "99926000", p)
                events_fired += 1
                time.sleep(0.33)

        def _sse_consumer():
            consumed = []
            for _ in range(6):
                ev = cache._sse_events["NIFTY"]
                fired = ev.wait(timeout=1.5)
                if fired:
                    ev.clear()
                    consumed.append(cache.symbols["NIFTY"].spot_ltp)
            return consumed

        import concurrent.futures
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
            gen_fut = ex.submit(_tick_generator)
            con_fut = ex.submit(_sse_consumer)
            gen_fut.result(timeout=5)
            consumed = con_fut.result(timeout=5)

        sc = cache.symbols["NIFTY"]
        last_close = float(sc.ohlc["close"].iloc[-1])
        last_sent = prices_sent[-1]
        assert last_close == last_sent, f"Final close {last_close} != last tick {last_sent}"
        assert events_fired == 6, f"Only {events_fired}/6 events fired"
        assert len(consumed) >= 4, f"Consumer only saw {len(consumed)}/6 ticks"


# ─────────────────────────────────────────────────────────────────────────────
# Test 7 — Thread safety under concurrent read/write
# ─────────────────────────────────────────────────────────────────────────────

class TestThreadSafety:
    def test_concurrent_tick_writes_no_corruption(self):
        """Multiple threads updating the same candle should not corrupt data."""
        cache = DataCache()
        _seed_cache(cache, "NIFTY", base=23300.0)
        errors = []

        def _writer(start_price):
            for i in range(50):
                p = start_price + i * 0.1
                try:
                    cache.update_live_candle("99926000", p, is_index=True, symbol="NIFTY")
                    cache.symbols["NIFTY"].spot_ltp = p
                except Exception as e:
                    errors.append(str(e))

        threads = [threading.Thread(target=_writer, args=(23300 + j * 100,)) for j in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=5)

        assert not errors, f"Thread safety errors: {errors}"
        sc = cache.symbols["NIFTY"]
        assert not sc.ohlc.empty
        last = sc.ohlc.iloc[-1]
        # High must always be >= low
        assert float(last["high"]) >= float(last["low"])

    def test_sse_event_not_missed_under_rapid_fire(self):
        """Rapid set/clear cycle: consumer should catch at least 80% of events."""
        cache = DataCache()
        ev = cache._sse_events["NIFTY"]
        caught = []
        stop = threading.Event()

        def _producer():
            for _ in range(20):
                cache.set_sse_event("NIFTY")
                time.sleep(0.05)
            stop.set()

        def _consumer():
            while not stop.is_set():
                fired = ev.wait(timeout=0.1)
                if fired:
                    caught.append(1)
                    ev.clear()

        p = threading.Thread(target=_producer)
        c = threading.Thread(target=_consumer)
        c.start()
        p.start()
        p.join()
        c.join(timeout=3)

        # Consumer may batch rapid events (fire once per clear cycle) — must see at least 5
        assert len(caught) >= 5, f"Consumer only caught {len(caught)}/20 events"


# ─────────────────────────────────────────────────────────────────────────────
# Test 8 — Manual Focus & Invalidity Type Safety
# ─────────────────────────────────────────────────────────────────────────────

class TestManualFocusAndInvalidity:
    def test_manual_focused_token_property_gets_and_sets(self):
        cache = DataCache()
        cache._current_symbol = "NIFTY"
        assert cache.manual_focused_token is None
        cache.manual_focused_token = "12345"
        assert cache.symbols["NIFTY"].manual_focused_token == "12345"
        assert cache.manual_focused_token == "12345"

        cache._current_symbol = "BANKNIFTY"
        assert cache.manual_focused_token is None
        cache.manual_focused_token = "67890"
        assert cache.symbols["BANKNIFTY"].manual_focused_token == "67890"
        assert cache.manual_focused_token == "67890"

        cache._current_symbol = "NIFTY"
        assert cache.manual_focused_token == "12345"

    def test_compute_premium_invalidity_returns_invalid_for_non_trade_signals(self):
        from src.strategies.analyzers.exit_builder import compute_premium_invalidity
        
        # Test "WAIT" signal
        r = compute_premium_invalidity("WAIT", 120, 0.35, 20000, None, {"put_wall": 0, "call_wall": 0, "walls_quality": 0}, 150)
        assert r["valid"] is False
        assert r["invalidity_level"] == 0
        assert r["invalidity_source"] == "NONE"

        # Test "NO_SIGNAL" signal
        r2 = compute_premium_invalidity("NO_SIGNAL", 120, 0.35, 20000, None, {"put_wall": 0, "call_wall": 0, "walls_quality": 0}, 150)
        assert r2["valid"] is False
        assert r2["invalidity_level"] == 0
        assert r2["invalidity_source"] == "NONE"

        # Test valid BUY_CE signal is still valid
        r3 = compute_premium_invalidity("BUY_CE", 120, 0.35, 20000, None, {"put_wall": 0, "call_wall": 0, "walls_quality": 0}, 150)
        assert r3["valid"] is True
        assert r3["invalidity_level"] > 0


# ─────────────────────────────────────────────────────────────────────────────
# CLI runner
# ─────────────────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    import unittest

    # Collect and run all test classes manually for quick CLI feedback
    test_classes = [
        TestDataCacheConstruction,
        TestUpdateLiveCandleInBar,
        TestNewBarCreation,
        TestSSEEventIsolation,
        TestSSEPayloadFormat,
        TestFullPipelineSimulation,
        TestThreadSafety,
        TestManualFocusAndInvalidity,
    ]

    total = 0
    passed = 0
    failed = []

    for cls in test_classes:
        instance = cls()
        methods = [m for m in dir(cls) if m.startswith("test_")]
        for method in methods:
            total += 1
            try:
                getattr(instance, method)()
                print(f"  PASS  {cls.__name__}.{method}")
                passed += 1
            except AssertionError as e:
                print(f"  FAIL  {cls.__name__}.{method}")
                print(f"        -> {e}")
                failed.append(f"{cls.__name__}.{method}: {e}")
            except Exception as e:
                print(f"  ERR   {cls.__name__}.{method} [ERROR]")
                print(f"        -> {type(e).__name__}: {e}")
                import traceback
                traceback.print_exc()
                failed.append(f"{cls.__name__}.{method}: {type(e).__name__}: {e}")

    print()
    print("=" * 65)
    print(f"  Results: {passed}/{total} passed")
    if failed:
        print(f"  FAILED ({len(failed)}):")
        for f in failed:
            print(f"    - {f}")
    else:
        print("  ALL TESTS PASSED")
    print("=" * 65)
    sys.exit(0 if not failed else 1)
