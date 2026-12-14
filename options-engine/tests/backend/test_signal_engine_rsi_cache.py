"""
Tests for SignalEngine._get_rsi_cached — added 2026-07-10 alongside the
trade_orchestrator RSI-confirmation modifiers. Throttles DB-sourced RSI
computation to at most once per _RSI_CACHE_TTL_SECS per symbol, since the
underlying 5-min-candle RSI barely moves within a single ~10s cycle and a
DB query every cycle would be wasteful.
"""

import os
import sys
import time
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))


def _make_engine_with_mocked_init():
    """SignalEngine.__init__ does a lot of live setup (API client, DB pool,
    background threads) — we only need the RSI-cache-related attributes, so
    construct a bare instance and set exactly what _get_rsi_cached touches."""
    import scripts.engine.signal_engine as se_module
    engine = se_module.SignalEngine.__new__(se_module.SignalEngine)
    engine.db = MagicMock()
    engine._rsi_cache = {}
    engine._RSI_CACHE_TTL_SECS = 60
    return engine, se_module


class TestRsiCache:
    def test_computes_fresh_on_first_call(self):
        engine, se_module = _make_engine_with_mocked_init()
        with patch.object(se_module, "compute_intraday_rsi", return_value=65.0) as m_intra, \
             patch.object(se_module, "compute_daily_rsi", return_value=55.0) as m_daily:
            rsi, daily_rsi = engine._get_rsi_cached("NIFTY")
        assert rsi == 65.0
        assert daily_rsi == 55.0
        m_intra.assert_called_once()
        m_daily.assert_called_once()

    def test_reuses_cache_within_ttl(self):
        engine, se_module = _make_engine_with_mocked_init()
        with patch.object(se_module, "compute_intraday_rsi", return_value=65.0), \
             patch.object(se_module, "compute_daily_rsi", return_value=55.0):
            engine._get_rsi_cached("NIFTY")

        with patch.object(se_module, "compute_intraday_rsi") as m_intra, \
             patch.object(se_module, "compute_daily_rsi") as m_daily:
            rsi, daily_rsi = engine._get_rsi_cached("NIFTY")
        # Must NOT recompute — same cached values, DB functions not called again.
        assert rsi == 65.0
        assert daily_rsi == 55.0
        m_intra.assert_not_called()
        m_daily.assert_not_called()

    def test_recomputes_after_ttl_expires(self):
        engine, se_module = _make_engine_with_mocked_init()
        engine._RSI_CACHE_TTL_SECS = 0.05
        with patch.object(se_module, "compute_intraday_rsi", return_value=65.0), \
             patch.object(se_module, "compute_daily_rsi", return_value=55.0):
            engine._get_rsi_cached("NIFTY")
        time.sleep(0.1)
        with patch.object(se_module, "compute_intraday_rsi", return_value=70.0) as m_intra, \
             patch.object(se_module, "compute_daily_rsi", return_value=60.0) as m_daily:
            rsi, daily_rsi = engine._get_rsi_cached("NIFTY")
        assert rsi == 70.0
        assert daily_rsi == 60.0
        m_intra.assert_called_once()
        m_daily.assert_called_once()

    def test_cache_is_independent_per_symbol(self):
        engine, se_module = _make_engine_with_mocked_init()
        with patch.object(se_module, "compute_intraday_rsi", side_effect=[65.0, 40.0]), \
             patch.object(se_module, "compute_daily_rsi", side_effect=[55.0, 45.0]):
            nifty_rsi, _ = engine._get_rsi_cached("NIFTY")
            bank_rsi, _ = engine._get_rsi_cached("BANKNIFTY")
        assert nifty_rsi == 65.0
        assert bank_rsi == 40.0

    def test_falls_back_to_stale_cache_on_error_rather_than_neutral(self):
        engine, se_module = _make_engine_with_mocked_init()
        with patch.object(se_module, "compute_intraday_rsi", return_value=65.0), \
             patch.object(se_module, "compute_daily_rsi", return_value=55.0):
            engine._get_rsi_cached("NIFTY")
        engine._RSI_CACHE_TTL_SECS = 0.05
        time.sleep(0.1)
        with patch.object(se_module, "compute_intraday_rsi", side_effect=RuntimeError("db down")):
            rsi, daily_rsi = engine._get_rsi_cached("NIFTY")
        # Falls back to the last known-good value instead of resetting to neutral 50.
        assert rsi == 65.0
        assert daily_rsi == 55.0

    def test_no_prior_cache_and_error_returns_neutral(self):
        engine, se_module = _make_engine_with_mocked_init()
        with patch.object(se_module, "compute_intraday_rsi", side_effect=RuntimeError("db down")):
            rsi, daily_rsi = engine._get_rsi_cached("NIFTY")
        assert rsi == 50.0
        assert daily_rsi == 50.0
