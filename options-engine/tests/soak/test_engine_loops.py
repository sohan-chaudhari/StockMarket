"""Soak tests: property-based invariant checks over N engine cycles.

Each test runs N cycles feeding synthetic WS ticks + greeks refreshes,
calling _process_cycle() each time, and checking all 17 invariants.
"""

from __future__ import annotations

import copy
import logging
import sys
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from tests.soak.generators import (
    gen_candles,
    gen_fii_data,
    gen_greeks_chain,
    gen_vix,
)
from tests.soak.invariants import check_all

logger = logging.getLogger(__name__)

# ── Helpers ───────────────────────────────────────────────────────────


def _make_mock_client():
    c = MagicMock()
    c.is_connected = True
    c.auth_token = "test_token"
    c.smart_api = MagicMock()
    c.login.return_value = True
    c.get_token_for_option.return_value = "42424242"
    c.get_batch_market_data.return_value = {}
    c.get_ltp.return_value = 100.0
    c.subscribe_tokens = MagicMock()
    c.init_websocket = MagicMock()
    c.ws_connected = False
    c.active_subscriptions = set()
    c.logout = MagicMock()
    return c


def _make_mock_db():
    d = MagicMock()
    d.insert_signal_archive.return_value = None
    d.ensure_smc_zones_table.return_value = None
    d.upsert_smc_zone.return_value = None
    d.clear_mitigated_zones.return_value = None
    d.get_optimized_ohlc.return_value = pd.DataFrame()
    d.check_optimized_gaps.return_value = []
    d.insert_optimized_candles.return_value = None
    return d


def _mock_greeks_fetcher(api_client, auth_token, config, active_symbol, cache):
    """Return synthetic greeks chain instead of making real HTTP calls."""
    return gen_greeks_chain(20, 23000.0, hash((datetime.now().second, id(cache))) % 100000)


def _mock_gift_token_resolver(api_client):
    """Fake GIFT NIFTY token — no ScripMaster dependency."""
    return "42420042"


def _seed_cache(engine, candles, greeks, vix_df, spot, fii_data):
    """Populate engine cache with initial synthetic data (per-symbol caches)."""
    for sym in engine.cache.symbols:
        sc = engine.cache.symbols[sym]
        sym_seed = 42 if sym == "NIFTY" else 99
        sym_spot = spot if sym == "NIFTY" else spot * 5
        sym_candles = candles if sym == "NIFTY" else gen_candles(250, sym_seed, sym_spot, "neutral")
        sym_greeks = greeks if sym == "NIFTY" else gen_greeks_chain(20, sym_spot, sym_seed)
        sym_fii = fii_data if sym == "NIFTY" else gen_fii_data(sym_seed)
        with engine.cache.lock:
            sc.ohlc = sym_candles.copy()
            sc.ohlc_15m = pd.DataFrame()
            sc.ohlc_1h = pd.DataFrame()
            sc.greeks_chain = copy.deepcopy(sym_greeks)
            sc.spot_ltp = sym_spot
            sc.daily_high = float(sym_candles["high"].max())
            sc.daily_low = float(sym_candles["low"].min())
            sc.daily_date = sym_candles["time"].iloc[0].date()
            sc.thesis_option_ltp = 0.0
            sc.fii_data = sym_fii
            sc.oi_microstructure = {}
            sc.greeks_status = "READY"
    with engine.cache.lock:
        engine.cache.vix_ohlc = vix_df.copy()
        engine.cache._sse_event.clear()
    engine.current_regime = "UNKNOWN"
    engine._consecutive_no_signal = 0


def _feed_one_cycle(engine, tick, ctx, cycle_num):
    """Process one cycle: optional greeks refresh, process, check.

    Note: ticks are fed by the caller (_run_cycles) before this is called.
    Returns list of (invariant_name, [violations]) for failures.
    """
    # 1. Call _fetch_greeks every 10 cycles to exercise merge logic
    if cycle_num % 10 == 0:
        engine.worker._fetch_greeks()

    # 2. Record whether SSE event WAS set (before consumer clears it)
    ctx["_sse_was_set"] = engine.cache._sse_event.is_set()

    # 3. Clear SSE event (simulating consumer)
    engine.cache._sse_event.clear()

    # 4. Run the main analysis cycle with error capture for invariant #13
    ctx["_logged_errors"] = []
    original_error = logger.error

    def _capture_error(msg, *a, **kw):
        ctx["_logged_errors"].append(str(msg))
        return original_error(msg, *a, **kw)

    with unittest.mock.patch.object(logger, "error", _capture_error):
        engine._process_cycle()

    # 5. Capture DB call keys for dedup invariant (#14)
    ctx["_db_calls"] = {"log_signal": [], "insert_signal_archive": []}
    engine.db.log_signal.call_args_list  # noqa: B018
    for args, _ in engine.db.log_signal.call_args_list:
        if args:
            d = args[0] if isinstance(args[0], dict) else args
            ctx["_db_calls"]["log_signal"].append(
                f"{d.get('signal_id','')}|{d.get('timestamp','')}"
            )
    for args, _ in engine.db.insert_signal_archive.call_args_list:
        if args:
            d = args[0] if isinstance(args[0], dict) else args
            ctx["_db_calls"]["insert_signal_archive"].append(
                f"{d.get('signal_direction','')}|{d.get('target_strike','')}"
            )

    # 6. Check all invariants
    results = check_all(engine.cache, ctx)
    return [(name, errs) for name, errs in results if errs]


def _run_cycles(engine, n_cycles, spot=23000.0, seed=42):
    """Run N cycles, return dict of cycle -> [(invariant_name, [errors])]."""
    rng = np.random.default_rng(seed)
    ctx = {}
    current_spot = spot
    failures_by_cycle = {}
    tokens = list(engine.supported_indices.values())

    for cycle in range(n_cycles):
        current_spot += rng.normal(0, 3)
        current_spot = max(spot - 300, min(spot + 300, current_spot))

        for tick_token in tokens:
            tick = {
                "token": tick_token,
                "ltp": round(float(current_spot), 2),
                "volume": int(rng.integers(100, 1000)),
            }
            engine.worker._on_tick(tick)

        failures = _feed_one_cycle(engine, tick, ctx, cycle)
        if failures:
            failures_by_cycle[cycle] = failures

    return failures_by_cycle


# ── Fixtures ──────────────────────────────────────────────────────────


@pytest.fixture
def mock_client():
    return _make_mock_client()


@pytest.fixture
def mock_db():
    return _make_mock_db()


@pytest.fixture(autouse=True)
def _mock_external_deps(monkeypatch, mock_client, mock_db):
    """Mock ALL external dependencies."""
    monkeypatch.setattr(
        "src.api.angelone_client.get_angel_client",
        lambda *a, **kw: mock_client,
    )
    monkeypatch.setattr(
        "scripts.engine.signal_engine.get_db_manager",
        lambda *a, **kw: mock_db,
    )
    monkeypatch.setattr(
        "src.data.nse_fetcher.get_nse_fetcher",
        lambda *a, **kw: MagicMock(),
    )
    monkeypatch.setattr(
        "src.utils.telegram_notifier.TelegramNotifier",
        lambda *a, **kw: MagicMock(),
    )
    # Prevent real HTTP from greeks_fetcher
    monkeypatch.setattr(
        "scripts.engine.greeks_fetcher.fetch_option_greeks",
        _mock_greeks_fetcher,
    )
    # Prevent ScripMaster calls from on_tick
    monkeypatch.setattr(
        "scripts.engine.token_utils.resolve_gift_nifty_token",
        _mock_gift_token_resolver,
    )


@pytest.fixture
def engine_harness(request, mock_client, mock_db):
    """Create a fully-mocked, seeded SignalEngine."""
    trend = getattr(request, "param", {}).get("trend", "neutral")
    spot = 23000.0
    seed = 42

    from scripts.engine.signal_engine import SignalEngine

    with (
        unittest.mock.patch.object(
            SignalEngine, "_startup_backfill", lambda *a, **kw: None,
        ),
        unittest.mock.patch.object(
            SignalEngine, "_compute_or_load_global_smc", lambda *a, **kw: None,
        ),
    ):
        engine = SignalEngine()

    engine.scheduler = None
    engine.scheduler_enabled = False
    engine._global_smc_ready = True
    engine.global_smc = {"major_obs": []}

    candles = gen_candles(250, seed, spot, trend)
    greeks = gen_greeks_chain(20, spot, seed)
    vix_df = gen_vix(50, seed)
    _seed_cache(engine, candles, greeks, vix_df, spot, gen_fii_data(seed))

    mock_db.reset_mock()
    mock_client.reset_mock()

    yield engine

    engine.worker.stop()


# ── Soak Tests ────────────────────────────────────────────────────────


def _format_failures(failures):
    """Format failures dict for readable assertion message."""
    lines = []
    for cycle, violist in sorted(failures.items())[:10]:
        for inv_name, errs in violist[:3]:
            lines.append(f"  Cycle {cycle}: {inv_name} -> {errs[0][:100]}")
    return "\n".join(lines)


@pytest.mark.parametrize("engine_harness", [{"trend": "bearish"}], indirect=True)
class TestSoakBearishRegime:
    """1000 cycles with bearish-trend candles."""

    @pytest.mark.slow
    def test_1000_cycle_bearish(self, engine_harness):
        failures = _run_cycles(engine_harness, 1000, seed=42)
        assert not failures, (
            f"Bearish soak: {len(failures)} cycle(s) with failures:\n"
            + _format_failures(failures)
        )


@pytest.mark.parametrize("engine_harness", [{"trend": "bullish"}], indirect=True)
class TestSoakBullishRegime:
    """1000 cycles with bullish-trend candles."""

    @pytest.mark.slow
    def test_1000_cycle_bullish(self, engine_harness):
        failures = _run_cycles(engine_harness, 1000, seed=99)
        assert not failures, (
            f"Bullish soak: {len(failures)} cycle(s) with failures:\n"
            + _format_failures(failures)
        )


@pytest.mark.parametrize("engine_harness", [{"trend": "neutral"}], indirect=True)
class TestSoakMultiSymbol:
    """500 cycles feeding both NIFTY and BANKNIFTY ticks simultaneously."""

    @pytest.mark.slow
    def test_500_cycle_multi_symbol(self, engine_harness):
        failures = _run_cycles(engine_harness, 500, seed=42)
        assert not failures, (
            f"Multi-symbol soak: {len(failures)} cycle(s) with failures:\n"
            + _format_failures(failures)
        )
