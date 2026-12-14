"""
Regression test for the 2026-07-10 fix wiring SMCExtractor.get_nearest_zones()
into the live pipeline (src/strategies/signal_generator.py's
_analyze_market_impl). Before this, get_nearest_zones() was computed and
available on SMCExtractor but never called from anywhere, so
smc_data["nearest_zones"] was always absent/{} in production — silently
disabling the SMC_OB/SMC_FVG candidate sources in trade_orchestrator.py's
SL/TP selection. This proves the call now actually happens and populates a
well-formed nearest_zones dict.
"""

import os
import sys

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from src.strategies.signal_generator import SignalGenerator


class MockRegimeDetector:
    trend_switch_count = 0

    def detect_regime(self, *args, **kwargs):
        # Real MarketRegimeDetector.detect_regime() returns a dict (verified
        # against src/strategies/market_regime.py) — a bare string here (as
        # test_signal_integration.py's older mock does) makes analyze_market's
        # internal regime_data.get(...) calls raise, silently producing an
        # {"signal": "ERROR", ...} result since analyze_market catches all
        # exceptions. That older test only asserts `result is not None`, so it
        # doesn't catch this; this test checks result["signal"] != "ERROR", so
        # it needs a properly-shaped mock.
        return {
            "regime": "TRENDING_BULLISH",
            "trend_strength": "MODERATE",
            "adx_15m": 28.0,
            "adx_5m": 22.0,
            "is_confirmed": True,
            "atr_value": 50.0,
            "chop_count": 0,
        }


class MockIVService:
    def get_iv(self, *args, **kwargs):
        return 20.0

    def calculate_rank(self, *args, **kwargs):
        return {"iv_rank": 50.0, "iv_percentile": 50.0}


@pytest.fixture
def signal_gen():
    return SignalGenerator(regime_detector=MockRegimeDetector(), iv_service=MockIVService())


@pytest.fixture
def mock_data():
    np.random.seed(42)
    dates = pd.date_range("2026-03-25 09:15", periods=100, freq="1min")
    close = 23300 + np.cumsum(np.random.normal(0, 1, 100))
    ohlc = pd.DataFrame(
        {
            "open": close + np.random.normal(0, 0.5, 100),
            "high": close + 5,
            "low": close - 5,
            "close": close,
            "volume": np.random.randint(1000, 10000, 100),
        },
        index=dates,
    )
    vix_data = pd.DataFrame({"close": np.random.uniform(15, 25, 100)})
    option_chain = [
        {"strike": 23300, "expiry": "2026-03-31", "pe_oi": 200000, "ce_oi": 150000},
        {"strike": 23200, "expiry": "2026-03-31", "pe_oi": 150000, "ce_oi": 200000},
        {"strike": 23400, "expiry": "2026-03-31", "pe_oi": 180000, "ce_oi": 170000},
    ]
    return ohlc, vix_data, option_chain


def test_nearest_zones_gets_populated(signal_gen, mock_data):
    ohlc, vix_data, option_chain = mock_data
    result = signal_gen.analyze_market(
        ohlc_df=ohlc,
        current_vix=20.0,
        vix_history=vix_data,
        option_chain=option_chain,
        active_symbol="NIFTY",
    )
    smc = result.get("index_smc") or {}
    assert "nearest_zones" in smc
    nz = smc["nearest_zones"]
    assert isinstance(nz, dict)
    assert "above" in nz and "below" in nz
    assert isinstance(nz["above"], list)
    assert isinstance(nz["below"], list)


def test_get_nearest_zones_failure_does_not_break_analyze_market(signal_gen, mock_data, monkeypatch):
    """If get_nearest_zones() ever raises, analyze_market must not crash —
    the fix is wrapped in a try/except by design."""
    ohlc, vix_data, option_chain = mock_data

    def _boom(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(signal_gen.smc_extractor, "get_nearest_zones", _boom)
    result = signal_gen.analyze_market(
        ohlc_df=ohlc,
        current_vix=20.0,
        vix_history=vix_data,
        option_chain=option_chain,
        active_symbol="NIFTY",
    )
    assert result is not None
    assert result.get("signal") != "ERROR"
