"""Live-market fixes — 2026-11-03 (see docs/LIVE_MARKET_ISSUES_2026-11-03.md).

Regression tests for the issues found on the live box during the 09:15 IST
open: a signal generated from the overnight chain, carry-forward treating an
unknown age as fresh, missing source labels, a shared NO_SIGNAL counter, and
two metric/archive timestamp defects.
"""

import inspect
import sys
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine import chain_state
from scripts.engine.data_cache import DataCache
from scripts.engine.data_worker import DataWorker

REPO = Path(__file__).parent.parent.parent


def _sc(age_secs, chain=None, expiry="30JUN2027"):
    sc = DataCache().symbols["NIFTY"]
    sc.greeks_chain = chain if chain is not None else [
        {"strikePrice": 23300, "optionType": "CE", "ltp": 98.0}
    ]
    sc.chain_expiry = expiry
    if age_secs is not None:
        sc.chain_fetched_at = datetime.now() - timedelta(seconds=age_secs)
    return sc


class TestSignalChainGuard:
    """I1: no actionable signal from a stale/overnight chain."""

    def test_fresh_chain_is_allowed(self):
        blocked, why = chain_state.blocks_signal_generation(_sc(20), True)
        assert blocked is False and why == "ok"

    def test_unknown_age_is_blocked(self):
        sc = _sc(None)
        sc.chain_fetched_at = None
        blocked, why = chain_state.blocks_signal_generation(sc, True)
        assert blocked is True and why == "unknown_age"

    def test_overnight_chain_is_blocked(self):
        blocked, why = chain_state.blocks_signal_generation(_sc(18 * 3600), True)
        assert blocked is True

    def test_chain_just_over_the_limit_is_blocked(self):
        blocked, _ = chain_state.blocks_signal_generation(_sc(301), True)
        assert blocked is True

    def test_expired_chain_is_blocked(self):
        blocked, why = chain_state.blocks_signal_generation(_sc(10, expiry="01JAN2020"), True)
        assert blocked is True and why == "EXPIRED"

    def test_outside_market_hours_never_blocks(self):
        blocked, why = chain_state.blocks_signal_generation(_sc(18 * 3600), False)
        assert blocked is False and why == "market_closed"

    def test_signal_engine_uses_the_guard(self):
        import scripts.engine.signal_engine as se

        src = inspect.getsource(se.SignalEngine._process_cycle_for_symbol)
        assert "blocks_signal_generation" in src
        assert "CHAIN-GUARD" in src


class TestCarryForwardAge:
    """I3: an unknown age must never be treated as fresh."""

    def _worker(self, prev_chain, chain, fetched_at=None):
        cache = DataCache()
        engine = MagicMock()
        engine.api_client = MagicMock()
        engine.api_client.get_token_for_option.return_value = None
        engine.api_client.get_batch_market_data.return_value = {}
        engine.get_option_greeks.return_value = chain
        engine.last_greeks_reason = "ok"
        engine.db = MagicMock()
        engine.db.load_greeks_cache.return_value = None
        engine.supported_indices = {"NIFTY": "99926000"}
        engine.ticker_map = {"NIFTY": 1}
        engine.volume_proxies = {}
        with patch("scripts.engine.data_worker._is_market_hours", return_value=False):
            worker = DataWorker(engine, cache)
        sc = cache.symbols["NIFTY"]
        sc.spot_ltp = 23400.0
        sc.greeks_chain = prev_chain
        sc.chain_fetched_at = fetched_at
        return worker, sc

    def test_unknown_age_prev_item_is_not_carried(self):
        prev = [{"strikePrice": 23300, "optionType": "CE", "ltp": 98.0}]  # no ts
        chain = [{"strikePrice": 23300, "optionType": "CE", "expiry": "30JUN2027"}]
        worker, sc = self._worker(prev, chain, fetched_at=datetime.now() - timedelta(hours=18))
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        item = sc.greeks_chain[0]
        assert item.get("ltp") is None
        assert item["ltp_source"] == "MISSING"

    def test_recent_prev_item_is_carried(self):
        prev = [{"strikePrice": 23300, "optionType": "CE", "ltp": 210.0,
                 "batch_ts": datetime.now()}]
        chain = [{"strikePrice": 23300, "optionType": "CE", "expiry": "30JUN2027"}]
        worker, sc = self._worker(prev, chain, fetched_at=datetime.now())
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        item = sc.greeks_chain[0]
        assert item["ltp"] == 210.0
        assert item["ltp_source"] == "CARRY_FORWARD"


class TestRestoredChainStamped:
    """I4: a DB-restored chain must carry its provenance and age."""

    def test_restored_entries_are_stamped_db_with_age(self):
        cache = DataCache()
        engine = MagicMock()
        engine.db = MagicMock()
        engine.db.load_greeks_cache.return_value = {
            "chain_data": [{"strikePrice": 23300, "optionType": "CE", "ltp": 98.0,
                            "expiry": "30JUN2027"}],
            "last_close": 23400.0,
            "cached_at": datetime.now() - timedelta(hours=18),
        }
        engine.db.load_eife_rolling_state.return_value = None
        engine.supported_indices = {"NIFTY": "99926000"}
        engine.ticker_map = {"NIFTY": 1}
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            DataWorker(engine, cache)
        item = cache.symbols["NIFTY"].greeks_chain[0]
        assert item["ltp_source"] == "DB"
        assert item["ltp_age_secs"] > 3600
        assert "batch_ts" in item


class TestTickLabels:
    """I5: a websocket tick must mark the price as live."""

    def test_tick_sets_ws_source_and_zero_age(self):
        cache = DataCache()
        engine = MagicMock()
        engine.db = MagicMock()
        engine.db.load_greeks_cache.return_value = None
        engine.db.load_eife_rolling_state.return_value = None
        engine.supported_indices = {"NIFTY": "99926000"}
        engine.ticker_map = {"NIFTY": 1}
        engine.volume_proxies = {}
        engine.vix_token = "99926017"
        engine.get_gift_nifty_token.return_value = None
        with patch("scripts.engine.data_worker._is_market_hours", return_value=False):
            worker = DataWorker(engine, cache)
        sc = cache.symbols["NIFTY"]
        sc.spot_ltp = 23400.0
        sc.greeks_chain = [{"strikePrice": 23300, "optionType": "CE",
                            "token": "T1", "ltp": 98.0, "ltp_source": "BATCH",
                            "ltp_age_secs": 120}]
        worker._token_to_symbol["T1"] = "NIFTY"
        worker._token_to_chain_idx["NIFTY"] = {"T1": 0}
        worker._on_tick({"token": "T1", "last_traded_price": 21050})
        entry = sc.greeks_chain[0]
        assert entry["ltp"] == pytest.approx(210.5)
        assert entry["ltp_source"] == "WS"
        assert entry["ltp_age_secs"] == 0


class TestStalePremiumRanking:
    """I3/I4: disk / unknown premiums cannot rank."""

    def test_generator_checks_source_and_age(self):
        from src.strategies.signal_generator import SignalGenerator

        src = inspect.getsource(SignalGenerator._analyze_market_impl)
        assert '_ltp_src in ("DB", "MISSING")' in src
        assert "> 300" in src


class TestNoSignalCounterPerSymbol:
    def test_counter_is_a_dict(self):
        import scripts.engine.signal_engine as se

        src = inspect.getsource(se.SignalEngine._process_cycle_for_symbol)
        assert "self._consecutive_no_signal.get(symbol, 0)" in src
        assert "self._consecutive_no_signal[symbol] = _no_sig" in src


class TestMetricsPercentiles:
    def test_p99_is_not_below_p50(self):
        from scripts.engine.fetch_metrics import FetchMetrics

        m = FetchMetrics()
        for ms in (10.0, 0.5, 3.0, 0.1, 50.0, 2.0, 0.05, 20.0):
            m.observe_tick_batch(1, ms)
        snap = m.snapshot()
        assert snap["tick_ms_per_tick_p99"] >= snap["tick_ms_per_tick_p50"]


class TestArchiveTimestamp:
    def test_archive_uses_an_aware_ist_timestamp(self):
        import scripts.engine.signal_engine as se

        src = inspect.getsource(se)
        assert 'pd.Timestamp.now(tz="Asia/Kolkata")' in src


class TestEngineLogsReachTheLogFile:
    """I11: the stdout engine filter must not be installed on file handlers.

    Production had zero `signal_engine` records in logs/trading.log because
    FileHandler subclasses StreamHandler and the filter was applied to both.
    """

    def test_file_handler_is_not_filtered(self, tmp_path):
        import logging

        from scripts.server.app_factory import _NoEngineFilter, _apply_engine_log_filter

        fh = logging.FileHandler(tmp_path / "t.log", encoding="utf-8")
        sh = logging.StreamHandler()
        try:
            _apply_engine_log_filter([fh, sh])
            assert not any(isinstance(f, _NoEngineFilter) for f in fh.filters)
            assert any(isinstance(f, _NoEngineFilter) for f in sh.filters)
        finally:
            fh.close()
            sh.close()

    def test_engine_record_is_written_to_the_file(self, tmp_path):
        import logging

        from scripts.server.app_factory import _apply_engine_log_filter

        log_path = tmp_path / "engine.log"
        fh = logging.FileHandler(log_path, encoding="utf-8")
        fh.setLevel(logging.DEBUG)
        fh.setFormatter(logging.Formatter("%(name)s:%(message)s"))
        sh = logging.StreamHandler()
        _apply_engine_log_filter([fh, sh])

        root = logging.getLogger()
        saved = root.handlers[:]
        saved_level = root.level
        for h in saved:
            root.removeHandler(h)
        root.addHandler(fh)
        root.addHandler(sh)
        root.setLevel(logging.DEBUG)
        try:
            logging.getLogger("signal_engine").warning("chain-guard-visible")
            fh.flush()
            assert "chain-guard-visible" in log_path.read_text(encoding="utf-8")
        finally:
            for h in (fh, sh):
                root.removeHandler(h)
                h.close()
            for h in saved:
                root.addHandler(h)
            root.setLevel(saved_level)


class TestLogVolume:
    """I12/I13: no duplicate file writes, and per-tick traces are opt-in."""

    def test_a_record_is_written_to_the_file_once(self, tmp_path):
        import logging
        from pathlib import Path as _Path

        from src.utils import logger as lg

        log_path = tmp_path / "dup.log"
        root = logging.getLogger()
        saved = root.handlers[:]
        for h in saved:
            root.removeHandler(h)
        try:
            lg.setup_logger("dup_test_logger", log_file=str(log_path),
                            level="INFO", json=False)
            logging.getLogger("dup_test_logger").info("once-only-line")
            for h in root.handlers:
                h.flush()
            text = log_path.read_text(encoding="utf-8")
            assert text.count("once-only-line") == 1
        finally:
            for h in root.handlers[:]:
                if h not in saved:
                    root.removeHandler(h)
                    h.close()
            for h in saved:
                root.addHandler(h)
            lg._INSTALLED_FILE_HANDLERS.pop(str(_Path(log_path).resolve()), None)
            logging.getLogger("dup_test_logger").handlers.clear()

    def test_per_tick_trace_logs_are_gated(self):
        import scripts.engine.data_worker as dw

        src = inspect.getsource(dw)
        assert "_WS_TRACE = os.environ.get" in src
        assert src.count("_WS_TRACE") >= 5


class TestCandlePipelineRecovery:
    """I14: the historical breaker loop that starved the candle pipeline."""

    def test_index_historical_breaker_has_a_long_reset(self):
        from scripts.engine import circuit_breaker as cb

        assert cb.index_historical_data_cb.reset_timeout >= 60

    def test_breaker_is_defined_once(self):
        src = (REPO / "scripts" / "engine" / "circuit_breaker.py").read_text(encoding="utf-8")
        assert src.count("name=\"index_historical_data\"") == 1

    def test_rate_limit_cooldown_outlasts_the_broker_window(self):
        src = (REPO / "scripts" / "engine" / "historical_fetcher.py").read_text(encoding="utf-8")
        assert 'cache.set_cooldown("historical", 120)' in src

    def test_index_fetch_respects_the_cooldown(self):
        src = (REPO / "scripts" / "engine" / "data_worker.py").read_text(encoding="utf-8")
        assert "skip_cooldown=first_fetch" in src

    def test_live_candle_persist_job_is_registered(self):
        from scripts.engine.job_registry import JOBS_DEF

        assert ("persist_live_candles", "worker._persist_live_candles", 60, True, None) in JOBS_DEF

    def test_persist_live_candles_upserts_only_closed_bars(self):
        import pandas as pd
        import pytz

        from scripts.engine.data_cache import DataCache
        from scripts.engine.data_worker import DataWorker

        now = datetime.now(pytz.timezone("Asia/Kolkata")).replace(tzinfo=None)
        cur = now.replace(minute=(now.minute // 5) * 5, second=0, microsecond=0)
        df = pd.DataFrame([
            {"time": cur - timedelta(minutes=10), "open": 1, "high": 2, "low": 1, "close": 2, "volume": 5},
            {"time": cur - timedelta(minutes=5), "open": 2, "high": 3, "low": 2, "close": 3, "volume": 6},
            {"time": cur, "open": 3, "high": 4, "low": 3, "close": 4, "volume": 7},
        ])
        cache = DataCache()
        cache.symbols["NIFTY"].ohlc = df
        worker = DataWorker.__new__(DataWorker)
        worker.cache = cache
        worker.engine = MagicMock()
        worker.engine.ticker_map = {"NIFTY": 1, "BANKNIFTY": 2}
        worker.engine.db = MagicMock()
        worker.engine.db.insert_optimized_candles = MagicMock()

        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._persist_live_candles()

        assert worker.engine.db.insert_optimized_candles.called
        args = worker.engine.db.insert_optimized_candles.call_args[0]
        assert args[0] == 1
        assert len(args[1]) == 2  # current (open) bar excluded


class TestChartRefit:
    def test_chart_refits_when_history_arrives(self):
        src = (REPO / "frontend" / "src" / "features" / "chart-engine" / "OptionsChart.jsx").read_text(encoding="utf-8")
        assert "CHART-REFIT" in src
        assert "hasFittedRef.current = false" in src


class TestChartWallLabelColours:
    """The PW label fell back to lightweight-charts' default light blue because
    'var(--color-accent)' is not a valid canvas colour."""

    def test_no_css_variable_reaches_a_canvas_price_line(self):
        src = (REPO / "frontend" / "src" / "features" / "chart-engine" / "OptionsChart.jsx").read_text(encoding="utf-8")
        # Only the OI-wall price-line block matters: DOM styles may use var().
        wall_block = src.split("const addOiLine =", 1)[1].split("}, [oiWallData]);", 1)[0]
        code = "\n".join(
            ln for ln in wall_block.splitlines() if not ln.strip().startswith("//")
        )
        assert "'var(" not in code and '"var(' not in code
        assert "PUT_WALL_LINE" in wall_block and "PUT_WALL_LABEL" in wall_block
        # every labelled wall must pin an explicit, high-contrast label colour
        assert src.count("axisLabelTextColor") >= 6

    def test_put_wall_label_uses_a_dark_background(self):
        src = (REPO / "frontend" / "src" / "features" / "chart-engine" / "OptionsChart.jsx").read_text(encoding="utf-8")
        assert "const PUT_WALL_LABEL = '#1D4ED8'" in src
        assert "const CALL_WALL_LABEL = '#C2410C'" in src


class TestChainSsePush:
    """2026-11-03: whole-chain premium deltas over SSE (no more 3s REST poll)."""

    def test_first_push_sends_the_whole_chain(self):
        from scripts.server.providers import build_chain_delta

        chain = [
            {"token": "111", "ltp": 10.5, "oi": 100},
            {"token": "222", "ltp": 20.0, "oi": 200},
        ]
        updates, sig = build_chain_delta(chain, {})
        assert updates == [["111", 10.5, 100], ["222", 20.0, 200]]
        assert sig == {"111": (10.5, 100), "222": (20.0, 200)}

    def test_unchanged_chain_produces_no_payload(self):
        from scripts.server.providers import build_chain_delta

        chain = [{"token": "111", "ltp": 10.5, "oi": 100}]
        _, sig = build_chain_delta(chain, {})
        updates, sig2 = build_chain_delta(chain, sig)
        assert updates == []
        assert sig2 == sig

    def test_only_the_changed_contract_is_sent(self):
        from scripts.server.providers import build_chain_delta

        chain = [
            {"token": "111", "ltp": 10.5, "oi": 100},
            {"token": "222", "ltp": 20.0, "oi": 200},
        ]
        _, sig = build_chain_delta(chain, {})
        chain[1]["ltp"] = 21.25
        updates, _ = build_chain_delta(chain, sig)
        assert updates == [["222", 21.25, 200]]

    def test_oi_change_alone_is_pushed(self):
        from scripts.server.providers import build_chain_delta

        chain = [{"token": "111", "ltp": 10.5, "oi": 100}]
        _, sig = build_chain_delta(chain, {})
        chain[0]["oi"] = 175
        updates, _ = build_chain_delta(chain, sig)
        assert updates == [["111", 10.5, 175]]

    def test_contracts_without_price_or_token_are_skipped(self):
        from scripts.server.providers import build_chain_delta

        chain = [
            {"token": "111", "ltp": 0, "oi": 100},      # no price yet
            {"token": None, "ltp": 5, "oi": 100},        # no token
            {"token": "333", "ltp": "12.5", "oi": "250"},  # decimal strings
        ]
        updates, sig = build_chain_delta(chain, {})
        assert updates == [["333", 12.5, 250]]
        assert list(sig) == ["333"]

    def test_dropped_contract_leaves_the_signature(self):
        from scripts.server.providers import build_chain_delta

        chain = [
            {"token": "111", "ltp": 10.5, "oi": 100},
            {"token": "222", "ltp": 20.0, "oi": 200},
        ]
        _, sig = build_chain_delta(chain, {})
        updates, sig2 = build_chain_delta(chain[:1], sig)
        assert updates == []
        assert list(sig2) == ["111"]

    def test_max_items_caps_the_first_push(self):
        from scripts.server.providers import build_chain_delta

        chain = [{"token": str(i), "ltp": i + 1.0, "oi": 1} for i in range(10)]
        updates, _ = build_chain_delta(chain, {}, max_items=4)
        assert len(updates) == 4

    def test_sse_payload_attaches_the_chain_delta(self):
        src = (REPO / "scripts" / "server" / "providers.py").read_text(encoding="utf-8")
        assert 'payload["chain"] = _chain_updates' in src
        # the diff must only advance when the payload is actually sent
        assert "_chain_pending_sig" in src


class TestIndexTickGuardAndCandleIntegrity:
    """2026-11-03: a bogus index tick (option premium 844.65 on BANKNIFTY) and a
    previous-session REST frame both corrupted today's 5m candles."""

    def _worker(self):
        from scripts.engine.data_cache import DataCache
        from scripts.engine.data_worker import DataWorker

        cache = DataCache()
        engine = MagicMock()
        engine.db = MagicMock()
        engine.db.load_greeks_cache.return_value = None
        engine.db.load_eife_rolling_state.return_value = None
        engine.supported_indices = {"NIFTY": "99926000", "BANKNIFTY": "99926009"}
        engine.ticker_map = {"NIFTY": 1, "BANKNIFTY": 2}
        engine.volume_proxies = {}
        engine.vix_token = "99926017"
        engine.get_gift_nifty_token.return_value = None
        with patch("scripts.engine.data_worker._is_market_hours", return_value=False):
            worker = DataWorker(engine, cache)
        return worker, cache

    def test_option_premium_tick_cannot_become_an_index_price(self):
        worker, cache = self._worker()
        sc = cache.symbols["BANKNIFTY"]
        sc.spot_ltp = 55500.0
        sc.last_close = 55500.0
        sc.greeks_chain = []
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._on_tick({"token": "99926009", "last_traded_price": 84465})
        assert sc.spot_ltp == 55500.0

    def test_a_normal_index_tick_is_accepted(self):
        worker, cache = self._worker()
        sc = cache.symbols["NIFTY"]
        sc.spot_ltp = 23600.0
        sc.last_close = 23600.0
        sc.greeks_chain = []
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._on_tick({"token": "99926000", "last_traded_price": 23612})
        assert sc.spot_ltp == 23612.0

    def test_metrics_count_rejected_ticks(self):
        from scripts.engine.fetch_metrics import FetchMetrics

        m = FetchMetrics()
        m.incr_rejected_tick("index_jump")
        assert m.snapshot()["rejected_ticks"] == {"index_jump": 1}

    def test_rest_merge_rejects_a_previous_session(self):
        src = (REPO / "scripts" / "engine" / "data_worker.py").read_text(encoding="utf-8")
        assert "rest_df[\"time\"].dt.date == _today_ist" in src
        assert "disagreed >0.5%% with the live tick bars" in src

    def test_live_candles_reassert_the_whole_session(self):
        src = (REPO / "scripts" / "engine" / "data_worker.py").read_text(encoding="utf-8")
        assert "df.tail(100)" in src
        assert "recent[\"time\"] >= now_ist.replace(hour=9, minute=15" in src


class TestFullHistoryPayload:
    def test_history_defaults_to_recent_sessions(self):
        src = (REPO / "scripts" / "server" / "routes_signals.py").read_text(encoding="utf-8")
        assert 'int(request.args.get("days") or 20)' in src
        assert "timedelta(days=_days)" in src


class TestChainFill:
    """I18: broker-omitted strikes are backfilled from the scrip master."""

    def test_missing_near_atm_contracts_are_added(self):
        from scripts.engine.data_cache import DataCache
        from scripts.engine.data_worker import DataWorker

        cache = DataCache()
        engine = MagicMock()
        engine.get_token_for_option = None
        api = MagicMock()
        api.get_token_for_option.side_effect = lambda sym, exp, k, t: f"T{k}{t}"
        engine.api_client = api
        worker = DataWorker.__new__(DataWorker)
        worker.engine = engine
        worker.cache = cache
        sc = cache.symbols["NIFTY"]
        sc.spot_ltp = 23600.0

        chain = []
        for k in range(23300, 24001, 50):
            for t in ("CE", "PE"):
                if (k, t) in {(23550, "CE"), (23600, "PE"), (23650, "CE")}:
                    continue  # broker omitted these (the real-world bug)
                chain.append({"strikePrice": float(k), "optionType": t,
                              "expiry": "03NOV2026", "token": f"T{k}{t}"})
        added = worker._backfill_missing_contracts("NIFTY", sc, chain, band=1)
        # band=1 → 23550/23600/23650 × CE/PE minus the 3 that already exist
        assert added == 3
        assert any(c["optionType"] == "CE" and c["strikePrice"] == 23550.0 for c in chain)
        added_rows = [c for c in chain if c.get("ltp_source") == "MISSING"]
        assert len(added_rows) == 3
        assert all(c.get("token") for c in added_rows)

    def test_backfill_is_a_noop_without_a_spot_price(self):
        from scripts.engine.data_cache import DataCache
        from scripts.engine.data_worker import DataWorker

        cache = DataCache()
        engine = MagicMock()
        engine.api_client = MagicMock()
        worker = DataWorker.__new__(DataWorker)
        worker.engine = engine
        worker.cache = cache
        sc = cache.symbols["NIFTY"]
        sc.spot_ltp = 0.0
        sc.last_close = 0.0
        chain = [{"strikePrice": 23600.0, "optionType": "CE", "expiry": "03NOV2026"}]
        assert worker._backfill_missing_contracts("NIFTY", sc, chain) == 0
        assert len(chain) == 1


class TestChainTableLivePatch:
    """The analytics Option Chain polled every 20 s while the server was
    tick-live; rows now carry a token so SSE deltas can patch them."""

    def test_rows_carry_a_token(self):
        from scripts.engine.chain_analytics import compute_chain_analytics

        chain = [
            {"strikePrice": 23600, "optionType": "CE", "ltp": 80.0, "oi": 100, "token": "111"},
            {"strikePrice": 23600, "optionType": "PE", "ltp": 40.0, "oi": 200, "token": "222"},
        ]
        out = compute_chain_analytics(chain, 23610.0)
        tokens = {r["option_type"]: r["token"] for r in out["rows"]}
        assert tokens == {"CE": "111", "PE": "222"}

    def test_missing_token_is_an_empty_string(self):
        from scripts.engine.chain_analytics import compute_chain_analytics

        out = compute_chain_analytics(
            [{"strikePrice": 23600, "optionType": "CE", "ltp": 80.0, "oi": 1}], 23610.0
        )
        assert out["rows"][0]["token"] == ""


class TestSubscriptionBookkeepingPerSymbol:
    """I23: the token/mode bookkeeping was global, so the second symbol's sync
    unsubscribed every first-symbol token (NIFTY starved to 6/167 ticking)."""

    def _worker(self):
        from scripts.engine.data_cache import DataCache
        from scripts.engine.data_worker import DataWorker

        cache = DataCache()
        engine = MagicMock()
        engine.api_client = MagicMock()
        worker = DataWorker.__new__(DataWorker)
        worker.cache = cache
        worker.engine = engine
        worker._option_tokens = {}
        worker._option_modes = {}
        return worker, engine

    def test_second_symbol_does_not_drop_the_first(self):
        worker, engine = self._worker()
        sc_n = worker.cache.symbols["NIFTY"]
        sc_n.spot_ltp = 23600.0
        sc_b = worker.cache.symbols["BANKNIFTY"]
        sc_b.spot_ltp = 55400.0
        chain_n = [{"strikePrice": 23600.0 + i * 50, "optionType": t,
                    "token": f"N{23600 + i * 50}{t}"}
                   for i in range(3) for t in ("CE", "PE")]
        chain_b = [{"strikePrice": 55400.0 + i * 100, "optionType": t,
                    "token": f"B{55400 + i * 100}{t}"}
                   for i in range(3) for t in ("CE", "PE")]

        worker._sync_option_subscriptions("NIFTY", sc_n, chain_n)
        nifty_tokens = set(worker._option_tokens["NIFTY"])
        assert len(nifty_tokens) == 6

        worker._sync_option_subscriptions("BANKNIFTY", sc_b, chain_b)

        assert set(worker._option_tokens["NIFTY"]) == nifty_tokens
        assert len(worker._option_tokens["BANKNIFTY"]) == 6
        # nothing of NIFTY's was unsubscribed by the BANKNIFTY pass
        unsub = [c.args[0] for c in engine.api_client.unsubscribe_tokens.call_args_list]
        for tokens in unsub:
            assert not (set(tokens) & nifty_tokens)

    def test_mode_budget_is_per_symbol_and_near_atm(self):
        worker, _ = self._worker()
        sc = worker.cache.symbols["NIFTY"]
        sc.spot_ltp = 23600.0
        chain = [{"strikePrice": float(23600 + i * 50), "optionType": t,
                  "token": f"{23600 + i * 50}{t}"}
                 for i in range(-40, 41) for t in ("CE", "PE")]
        worker._sync_option_subscriptions("NIFTY", sc, chain)
        modes = worker._option_modes["NIFTY"]
        # 85-token budget (default) → 23600 must be SnapQuote, the far edges not
        assert modes["23600CE"] == 3
        assert modes["21600CE"] == 2
        assert sum(1 for m in modes.values() if m == 3) <= 85


class TestDecaySelectionStability:
    """I25: the decay table must not re-rank on every tick."""

    def test_projection_carries_a_generation_stamp(self):
        src = (REPO / "src" / "strategies" / "generators" / "enrichment.py").read_text(encoding="utf-8")
        assert '"generated_at": datetime.now(' in src

    def test_frontend_ranks_by_a_stable_score(self):
        src = (REPO / "frontend" / "src" / "features" / "opportunity-map" / "decaySelection.js").read_text(encoding="utf-8")
        assert "selling_score" in src
        # never sort on the field the websocket patches
        assert "b.decay_pct - a.decay_pct" not in src

    def test_panel_keeps_the_selection_across_renders(self):
        src = (REPO / "frontend" / "src" / "features" / "opportunity-map" / "TuesdayDecayProjector.jsx").read_text(encoding="utf-8")
        assert "selectDecayRows" in src
        assert "selectionRef" in src


class TestSmcFetchBudget:
    """P1/P3: SMC must not refetch/recompute or re-send when nothing changed."""

    def _worker(self):
        from scripts.engine.data_cache import DataCache
        from scripts.engine.data_worker import DataWorker

        cache = DataCache()
        engine = MagicMock()
        worker = DataWorker.__new__(DataWorker)
        worker.cache = cache
        worker.engine = engine
        worker.target_tokens = set()
        return worker, cache

    def test_focused_is_not_refetched_within_one_bar(self):
        worker, cache = self._worker()
        sc = cache.symbols["NIFTY"]
        sc.focused_token = "T1"
        worker.target_tokens = {"T1"}
        sc.last_fetch_time["opt_T1"] = datetime.now() - timedelta(seconds=90)
        calls = []
        worker._sync_single_option = lambda *a, **k: calls.append(a[0])

        worker._fetch_options_data(MagicMock(), "NIFTY")
        assert calls == []

    def test_focused_is_refetched_after_one_bar(self):
        worker, cache = self._worker()
        sc = cache.symbols["NIFTY"]
        sc.focused_token = "T1"
        worker.target_tokens = {"T1"}
        sc.last_fetch_time["opt_T1"] = datetime.now() - timedelta(seconds=301)
        calls = []
        worker._sync_single_option = lambda *a, **k: calls.append(a[0])

        worker._fetch_options_data(MagicMock(), "NIFTY")
        assert calls == ["T1"]

    def test_extraction_is_skipped_when_the_last_bar_is_unchanged(self):
        import pandas as pd

        worker, cache = self._worker()
        sc = cache.symbols["NIFTY"]
        bar_time = pd.Timestamp("2026-11-03 12:15:00")
        df = pd.DataFrame([{"time": bar_time, "open": 1, "high": 2, "low": 1, "close": 2, "volume": 5}])
        worker.engine.get_historical_data.return_value = df
        sc.options_ohlc["T1"] = df.copy()
        sc.options_smc["T1"] = {"fvgs": []}
        # marker written after a previous successful extraction
        sc.last_fetch_time["smcbar_T1"] = str(bar_time)
        smc_engine = MagicMock()

        worker._sync_single_option("T1", "FIVE_MINUTE", smc_engine, "NIFTY")

        smc_engine.extract_all.assert_not_called()
        assert sc.last_fetch_time.get("opt_T1") is not None

    def test_extraction_runs_when_a_new_bar_arrives(self):
        import pandas as pd

        worker, cache = self._worker()
        sc = cache.symbols["NIFTY"]
        old = pd.DataFrame([{"time": pd.Timestamp("2026-11-03 12:10:00"), "open": 1, "high": 2, "low": 1, "close": 2, "volume": 5}])
        new = pd.DataFrame([{"time": pd.Timestamp("2026-11-03 12:15:00"), "open": 1, "high": 2, "low": 1, "close": 2, "volume": 5}])
        worker.engine.get_historical_data.return_value = new
        sc.options_ohlc["T1"] = old
        sc.options_smc["T1"] = {"fvgs": []}
        smc_engine = MagicMock()
        smc_engine.extract_all.return_value = {"fvgs": ["new"]}

        worker._sync_single_option("T1", "FIVE_MINUTE", smc_engine, "NIFTY")

        smc_engine.extract_all.assert_called_once()
        assert sc.options_smc["T1"] == {"fvgs": ["new"]}

    def test_first_fetch_pulls_full_history_then_only_recent(self):
        import pandas as pd

        worker, cache = self._worker()
        sc = cache.symbols["NIFTY"]
        df = pd.DataFrame([{"time": pd.Timestamp("2026-11-03 12:15:00"), "open": 1, "high": 2, "low": 1, "close": 2, "volume": 5}])
        worker.engine.get_historical_data.return_value = df
        smc = MagicMock()
        smc.extract_all.return_value = {"fvgs": []}

        worker._sync_single_option("T1", "FIVE_MINUTE", smc, "NIFTY")
        assert worker.engine.get_historical_data.call_args[0][2] == 30  # cold: full history

        df2 = df.copy()
        df2.loc[0, "time"] = pd.Timestamp("2026-11-03 12:20:00")
        worker.engine.get_historical_data.return_value = df2
        worker._sync_single_option("T1", "FIVE_MINUTE", smc, "NIFTY")
        assert worker.engine.get_historical_data.call_args[0][2] == 5   # refresh: recent only

    def test_smc_metrics_are_recorded(self):
        from scripts.engine.fetch_metrics import FetchMetrics

        m = FetchMetrics()
        m.observe_smc_compute(120.0)
        m.incr_smc_cache_hit()
        snap = m.snapshot()
        assert snap["smc_computes"] == 1
        assert snap["smc_cache_hits"] == 1
        assert snap["smc_cache_hit_pct"] == 50.0
        assert snap["smc_compute_ms_avg"] == 120.0
        assert snap["rest_calls"]["smc"] == 0

    def test_signals_payload_drops_the_duplicated_smc_and_decay(self):
        src = (REPO / "scripts" / "server" / "routes_signals.py").read_text(encoding="utf-8")
        assert 'data["latest"].pop("index_smc", None)' in src
        assert 'data["latest"].pop("tuesday_decay_projection", None)' in src
        assert 'data["smc_etag"] = _smc_etag' in src
        assert 'request.args.get("smc_etag") == _smc_etag' in src

    def test_client_echoes_the_smc_etag(self):
        api = (REPO / "frontend" / "src" / "services" / "signalApi.js").read_text(encoding="utf-8")
        app = (REPO / "frontend" / "src" / "App.jsx").read_text(encoding="utf-8")
        assert "smc_etag=" in api
        assert "smcEtag" in app


class TestSmcLocalFallback:
    """P5: when the historical REST is rate-limited, SMC must keep working from
    the tick-built candles we already receive."""

    def _worker(self):
        from scripts.engine.data_cache import DataCache
        from scripts.engine.data_worker import DataWorker

        cache = DataCache()
        engine = MagicMock()
        worker = DataWorker.__new__(DataWorker)
        worker.cache = cache
        worker.engine = engine
        worker.target_tokens = set()
        return worker, cache

    def test_first_option_tick_bootstraps_a_candle_series(self):
        from datetime import datetime as _dt
        import pytz as _pytz

        worker, cache = self._worker()
        sc = cache.symbols["NIFTY"]
        # Pin an in-session timestamp: this used the wall clock, so it only passed
        # while the market was open (16:5x IST -> outside 09:15-15:30 -> no bar).
        now = _dt(2026, 11, 4, 10, 30, 0, tzinfo=_pytz.timezone("Asia/Kolkata"))
        with patch("scripts.engine.data_cache.datetime") as _mock_dt:
            _mock_dt.now.return_value = now
            updated, new_bar = cache.update_live_candle(
                "T999", 42.5, volume=0, is_index=False, symbol="NIFTY", tick_time=now
            )
        assert updated is True and new_bar is True
        df = sc.options_ohlc.get("T999")
        assert df is not None and len(df) == 1
        assert float(df.iloc[0]["close"]) == 42.5

    def test_smc_uses_local_bars_when_rest_returns_empty(self):
        import pandas as pd

        worker, cache = self._worker()
        sc = cache.symbols["NIFTY"]
        base = pd.Timestamp("2026-11-03 09:15:00")
        local = pd.DataFrame([
            {"time": base + pd.Timedelta(minutes=5 * i), "open": 10, "high": 11,
             "low": 9, "close": 10 + i * 0.1, "volume": 5, "trace_id": None}
            for i in range(25)
        ])
        sc.options_ohlc["T1"] = local
        worker.engine.get_historical_data.return_value = pd.DataFrame()  # rate-limited
        smc = MagicMock()
        smc.extract_all.return_value = {"fvgs": ["local"]}

        worker._sync_single_option("T1", "FIVE_MINUTE", smc, "NIFTY")

        smc.extract_all.assert_called_once()
        assert sc.options_smc["T1"] == {"fvgs": ["local"]}
        assert sc.last_fetch_time.get("smcbar_T1") is not None

    def test_smc_does_nothing_with_too_few_local_bars(self):
        import pandas as pd

        worker, cache = self._worker()
        sc = cache.symbols["NIFTY"]
        sc.options_ohlc["T1"] = pd.DataFrame([
            {"time": pd.Timestamp("2026-11-03 12:15:00"), "open": 1, "high": 2,
             "low": 1, "close": 2, "volume": 5, "trace_id": None}
        ])
        worker.engine.get_historical_data.return_value = pd.DataFrame()
        smc = MagicMock()

        worker._sync_single_option("T1", "FIVE_MINUTE", smc, "NIFTY")

        smc.extract_all.assert_not_called()
        assert "T1" not in sc.options_smc


    def test_model_state_hides_thesis_and_premium_without_a_signal(self):
        src = (REPO / "frontend" / "src" / "features" / "model-state" / "ModelStatePanel.jsx").read_text(encoding="utf-8")
        assert "const currentPremium = isActiveSignal && es.entry_price > 0" in src
        assert "const targets = isActiveSignal ? (es.targets || []) : []" in src
        assert "(!isActiveSignal || es.status === 'NO_TRADE')" in src
        assert "{isActiveSignal && es.entry_price > 0 ? es.entry_price.toFixed(1) : '--'}" in src


    def test_chart_resyncs_after_an_sse_reconnect(self):
        app = (REPO / "frontend" / "src" / "App.jsx").read_text(encoding="utf-8")
        chart = (REPO / "frontend" / "src" / "features" / "chart-engine" / "OptionsChart.jsx").read_text(encoding="utf-8")
        micro = (REPO / "frontend" / "src" / "features" / "microstructure" / "StructureEnginePanel.jsx").read_text(encoding="utf-8")
        # a new SSE session (server restart) re-bootstraps history + resets the chart
        assert "setChartResetKey" in app
        assert "historyLoaderRef" in app
        assert "resetKey={chartResetKey}" in micro
        assert "CHART-RESET" in chart and "lastResetKeyRef" in chart

    def test_merge_treats_a_much_larger_payload_as_bootstrap(self):
        src = (REPO / "frontend" / "src" / "stores" / "signalStore.js").read_text(encoding="utf-8")
        assert "const isBootstrap = incoming.length > existing.length * 1.5" in src
        assert "if (!isBootstrap && existing.length >= 100" in src


    def test_history_window_is_timezone_aware(self):
        """A naive datetime.now() truncated the window by 5h30m (session TZ is IST),
        which is what made candles vanish after a restart."""
        src = (REPO / "scripts" / "server" / "routes_signals.py").read_text(encoding="utf-8")
        assert "from src.utils.clock import now_ist as _now_ist_fn" in src
        assert "_now_ist - timedelta(days=_days)" in src
        # the naive form must not come back
        assert "datetime.now() - timedelta(days=_days)" not in src


class TestSignalsApiExposesFreshness:
    def test_signal_age_and_chain_state_are_returned(self):
        import scripts.server.routes_signals as rs

        src = inspect.getsource(rs.register_routes)
        assert "signal_age_secs" in src
        assert "chain_state" in src
        assert "chain_age_secs" in src

    def test_model_state_panel_warns_on_preserved_signal(self):
        fe = REPO / "frontend" / "src" / "features" / "model-state" / "ModelStatePanel.jsx"
        src = fe.read_text(encoding="utf-8")
        assert "signal_age_secs" in src
        assert "prices below may be stale" in src

