"""Fetch-performance programme — Phase 0 (instrumentation) and Phase 1 (compute debt).

Phase 0 adds counters only; they must never change behaviour.
Phase 1 removes work from the hot path without changing results:
  * O(1) token lookup (was a pandas full-frame scan per contract)
  * O(1) contract lookup (was a linear chain scan per LTP read)
  * shallow chain copy per signal cycle (was a deepcopy every 10 s)
"""

import inspect
import sys
import time
from pathlib import Path
from unittest.mock import MagicMock

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.fetch_metrics import FetchMetrics, fetch_metrics


class TestFetchMetrics:
    def test_snapshot_shape(self):
        m = FetchMetrics()
        snap = m.snapshot()
        for key in ("uptime_secs", "ticks", "ticks_per_sec", "queue_depth",
                    "queue_max", "queue_drops", "rest_calls", "rest_calls_per_min",
                    "greeks_fetch_ms", "fill_refusals", "fill_ltp_age_p99"):
            assert key in snap, key

    def test_tick_counters(self):
        m = FetchMetrics()
        m.observe_tick_batch(10, 5.0, index=2, option=7, other=1)
        m.observe_tick_batch(4, 2.0, index=1, option=3)
        snap = m.snapshot()
        assert snap["ticks"] == 14
        assert snap["index_ticks"] == 3
        assert snap["option_ticks"] == 10
        assert snap["tick_batches"] == 2

    def test_queue_high_water_mark(self):
        m = FetchMetrics()
        m.observe_queue(50)
        m.observe_queue(10, dropped=5)
        snap = m.snapshot()
        assert snap["queue_max"] == 50
        assert snap["queue_depth"] == 10
        assert snap["queue_drops"] == 5

    def test_rest_counters_ignore_unknown_keys(self):
        m = FetchMetrics()
        m.incr_rest("greeks")
        m.incr_rest("batch", tokens=170)
        m.incr_rest("nonsense")
        snap = m.snapshot()
        assert snap["rest_calls"]["greeks"] == 1
        assert snap["rest_calls"]["batch"] == 1
        assert snap["batch_tokens_last"] == 170
        assert "nonsense" not in snap["rest_calls"]

    def test_fill_refusals_and_age(self):
        m = FetchMetrics()
        m.incr_fill_refusal("source_disagreement")
        m.incr_fill_refusal("source_disagreement")
        m.incr_fill_refusal("no_price")
        m.observe_fill(2.0)
        m.observe_fill(4.0)
        snap = m.snapshot()
        assert snap["fill_refusals"] == {"source_disagreement": 2, "no_price": 1}
        assert snap["fill_prices"] == 2
        assert snap["fill_ltp_age_p50"] == 2.0

    def test_greeks_fetch_duration_tracks_max(self):
        m = FetchMetrics()
        m.set_greeks_fetch_ms(1000)
        m.set_greeks_fetch_ms(2500)
        m.set_greeks_fetch_ms(1500)
        snap = m.snapshot()
        assert snap["greeks_fetch_ms"] == 1500
        assert snap["greeks_fetch_max_ms"] == 2500

    def test_health_exposes_metrics(self):
        import scripts.server.routes_health as rh

        src = inspect.getsource(rh.register_routes)
        assert "fetch_metrics" in src


class TestTokenIndex:
    def _master(self, rows):
        import pandas as pd
        from src.utils import scrip_master as sm

        master = object.__new__(sm.ScripMaster)
        master._load_lock = __import__("threading").RLock()
        master._token_index = {}
        master._expiry_index = {}
        master.df = pd.DataFrame(rows)
        master._build_indexes(master.df)
        return master

    def _rows(self):
        return [
            {"token": "111", "symbol": "NIFTY03NOV202623000CE", "name": "NIFTY",
             "expiry": "03NOV2026", "strike": 23000.0, "lotsize": "65",
             "instrumenttype": "OPTIDX"},
            {"token": "222", "symbol": "NIFTY03NOV202623000PE", "name": "NIFTY",
             "expiry": "03NOV2026", "strike": 23000.0, "lotsize": "65",
             "instrumenttype": "OPTIDX"},
            {"token": "333", "symbol": "NIFTY10NOV202623000CE", "name": "NIFTY",
             "expiry": "10NOV2026", "strike": 23000.0, "lotsize": "65",
             "instrumenttype": "OPTIDX"},
        ]

    def test_ce_and_pe_resolve_distinctly(self):
        m = self._master(self._rows())
        assert m.get_token("NIFTY", "03NOV2026", 23000, "CE") == "111"
        assert m.get_token("NIFTY", "03NOV2026", 23000, "PE") == "222"

    def test_expiry_is_part_of_the_key(self):
        m = self._master(self._rows())
        assert m.get_token("NIFTY", "10NOV2026", 23000, "CE") == "333"

    def test_short_expiry_format_falls_back(self):
        m = self._master(self._rows())
        # index stores 03NOV2026; the caller may pass either form
        assert m.get_token("NIFTY", "03NOV26", 23000, "CE") == "111"
        assert m.get_token("NIFTY", "03NOV2026", 23000, "CE") == "111"

    def test_missing_contract_returns_none(self):
        m = self._master(self._rows())
        assert m.get_token("NIFTY", "03NOV2026", 24500, "CE") is None

    def test_expiry_index_is_used(self):
        m = self._master(self._rows())
        assert m._expiry_index["NIFTY"] == ["03NOV2026", "10NOV2026"]


class TestChainIndex:
    def test_find_chain_entry_uses_index(self):
        from scripts.engine.data_cache import DataCache
        from scripts.server.paper_trading_engine import _find_chain_entry

        sc = DataCache().symbols["NIFTY"]
        entry = {"strikePrice": 23000, "optionType": "CE", "token": "T1", "ltp": 100}
        sc.greeks_chain = [entry]
        sc.chain_by_key = {(23000, "CE"): entry}

        assert _find_chain_entry(sc, 23000, "CE") is entry
        assert _find_chain_entry(sc, 23000, "PE") is None

    def test_find_chain_entry_falls_back_to_scan(self):
        from scripts.engine.data_cache import DataCache
        from scripts.server.paper_trading_engine import _find_chain_entry

        sc = DataCache().symbols["NIFTY"]
        sc.greeks_chain = [{"strikePrice": 23100, "optionType": "PE", "ltp": 50}]
        sc.chain_by_key = {}  # e.g. a cold-cache / test fixture

        assert _find_chain_entry(sc, 23100, "PE")["ltp"] == 50


class TestSignalCycleCopy:
    def test_signal_cycle_does_not_deepcopy_the_chain(self):
        import scripts.engine.signal_engine as se

        src = inspect.getsource(se.SignalEngine._process_cycle_for_symbol)
        assert "copy.deepcopy(greeks_ref)" not in src
        assert "[dict(o) for o in greeks_ref]" in src


class TestRateLimiter:
    def test_burst_is_allowed_immediately(self):
        from scripts.engine.rate_limiter import RateLimiter

        rl = RateLimiter(rate_per_sec=100, burst=3)
        t0 = time.monotonic()
        for _ in range(3):
            assert rl.acquire() is True
        assert (time.monotonic() - t0) < 0.05

    def test_waits_when_bucket_is_empty(self):
        from scripts.engine.rate_limiter import RateLimiter

        rl = RateLimiter(rate_per_sec=20, burst=1)
        assert rl.acquire() is True
        t0 = time.monotonic()
        assert rl.acquire(timeout=2.0) is True
        elapsed = time.monotonic() - t0
        assert 0.02 <= elapsed <= 0.5, elapsed

    def test_timeout_returns_false(self):
        from scripts.engine.rate_limiter import RateLimiter

        rl = RateLimiter(rate_per_sec=1, burst=1)
        assert rl.acquire() is True
        assert rl.acquire(timeout=0.05) is False

    def test_tokens_refill_over_time(self):
        from scripts.engine.rate_limiter import RateLimiter

        rl = RateLimiter(rate_per_sec=200, burst=1)
        assert rl.acquire() is True
        time.sleep(0.05)  # ~10 tokens worth
        assert rl.acquire(timeout=0.5) is True

    def test_shared_limiter_is_broker_paced(self):
        from scripts.engine.rate_limiter import angelone_limiter

        assert 1.0 <= angelone_limiter.rate <= 5.0


class TestRestDiscipline:
    def test_batch_has_no_fixed_sleep(self):
        import inspect

        from src.api.angelone_client import AngelOneClient

        src = inspect.getsource(AngelOneClient.get_batch_market_data)
        assert "time.sleep(0.5)" not in src
        assert "angelone_limiter" in src

    def test_batch_is_a_300s_reconciliation(self):
        import scripts.engine.data_worker as dw

        src = inspect.getsource(dw.DataWorker._fetch_greeks)
        assert "300.0" in src
        assert "_last_batch_ts" in src

    def test_candle_rest_merge_is_5_minutes(self):
        import scripts.engine.data_worker as dw

        src = inspect.getsource(dw.DataWorker._fetch_index_data)
        assert ">= 300" in src

    def test_vol_surface_uses_the_limiter_not_sleep2(self):
        import inspect

        import scripts.engine.vol_surface_fetcher as vsf

        src = inspect.getsource(vsf.fetch_multi_expiry_greeks)
        assert "angelone_limiter" in src
        assert "time.sleep(2.0)" not in src


class TestClientSpotPoll:
    def test_spot_endpoint_exists(self):
        import inspect

        import scripts.server.routes_analytics as ra

        src = inspect.getsource(ra.get_spot)
        assert "chain_state" in src and "spot" in src

    def test_shared_spot_uses_the_light_endpoint(self):
        from pathlib import Path

        fe = Path(__file__).parent.parent.parent / "frontend" / "src"
        hook = (fe / "features" / "analytics" / "useSharedSpot.js").read_text(encoding="utf-8")
        assert "fetchSpot" in hook
        assert "fetchOiHeatmap(" not in hook
        assert "15000" in hook
        assert "pollWhileVisible" in hook

        api = (fe / "services" / "analyticsApi.js").read_text(encoding="utf-8")
        assert "fetchSpot" in api


class TestWorkerMetricsWiring:
    def test_on_tick_records_a_batch(self):
        import scripts.engine.data_worker as dw

        src = inspect.getsource(dw.DataWorker._on_tick)
        assert "observe_tick_batch" in src
        assert "perf_counter" in src

    def test_worker_loop_records_queue_depth(self):
        import scripts.engine.data_worker as dw

        src = inspect.getsource(dw.DataWorker._worker_loop)
        assert "observe_queue" in src
        assert "20000" in src

    def test_fetch_metrics_is_a_singleton(self):
        assert fetch_metrics is not None
        assert isinstance(fetch_metrics.snapshot()["ticks"], int)
