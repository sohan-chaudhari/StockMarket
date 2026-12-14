"""Benchmarks for SignalEngine._process_cycle latency at various chain sizes."""

from __future__ import annotations

import sys
import threading
from datetime import datetime
from pathlib import Path
from unittest.mock import MagicMock, patch

import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from tests.soak.generators import gen_candles, gen_fii_data, gen_greeks_chain, gen_vix


def _make_engine(num_strikes: int, seed: int = 42):
    spot = 23000.0

    with (
        patch("scripts.engine.signal_engine.SignalEngine._startup_backfill", lambda *a, **kw: None),
        patch("scripts.engine.signal_engine.SignalEngine._compute_or_load_global_smc", lambda *a, **kw: None),
        patch("scripts.engine.signal_engine.get_db_manager", lambda *a, **kw: MagicMock()),
        patch("src.api.angelone_client.get_angel_client", lambda *a, **kw: MagicMock()),
        patch("src.data.nse_fetcher.get_nse_fetcher", lambda *a, **kw: MagicMock()),
        patch("src.utils.telegram_notifier.TelegramNotifier", lambda *a, **kw: MagicMock()),
    ):
        from scripts.engine.signal_engine import SignalEngine

        engine = SignalEngine()

    engine.scheduler = None
    engine.scheduler_enabled = False
    engine._global_smc_ready = True
    engine.global_smc = {"major_obs": []}

    candles = gen_candles(250, seed, spot, "neutral")
    greeks = gen_greeks_chain(num_strikes, spot, seed)
    vix_df = gen_vix(50, seed)

    with engine.cache.lock:
        engine.cache.nifty_ohlc = candles.copy()
        engine.cache.nifty_15m = pd.DataFrame()
        engine.cache.nifty_1h = pd.DataFrame()
        engine.cache.vix_ohlc = vix_df.copy()
        engine.cache.greeks_chain = greeks
        engine.cache.nifty_spot_ltp = spot
        engine.cache.nifty_daily_high = float(candles["high"].max())
        engine.cache.nifty_daily_low = float(candles["low"].min())
        engine.cache.nifty_daily_date = candles["time"].iloc[0].date()
        engine.cache.thesis_option_ltp = 0.0
        engine.cache.fii_data = gen_fii_data(seed)
        engine.cache.oi_microstructure = {}
        engine.cache.greeks_status = "READY"
        engine.cache._sse_event = threading.Event()
        engine.cache.last_fetch_time = {
            "nifty_5m": candles["time"].iloc[-1],
            "vix": datetime.now(),
            "greeks": datetime.now(),
            "options": datetime.now(),
        }

    engine.current_regime = "UNKNOWN"
    engine._consecutive_no_signal = 0
    return engine


@pytest.mark.benchmark(min_rounds=5, warmup=True)
@pytest.mark.parametrize("num_strikes", [20, 100, 300])
def test_process_cycle_latency(benchmark, num_strikes):
    engine = _make_engine(num_strikes)
    benchmark(engine._process_cycle)
    engine.worker.stop()
