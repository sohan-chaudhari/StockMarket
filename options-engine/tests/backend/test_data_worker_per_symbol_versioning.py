"""
Regression tests for the per-symbol version-gating bug fixed 2026-07-10 in
DataWorker._compute_microstructure / _compute_eife.

Both methods are called once per symbol via *_all() loops
(_compute_microstructure_all / _compute_eife_all), but were gated by a single
SHARED instance-level "last processed version" int compared against the one
shared self._greeks_chain_version counter. Since both symbols are processed
in the same pass with no version change in between, whichever symbol runs
first (always NIFTY, per SUPPORTED_SYMBOLS = ["NIFTY", "BANKNIFTY"]) claims
the shared flag and every symbol processed after it (BANKNIFTY) is silently
skipped on every single cycle, forever. Diagnosed by observing
Target-Tiers-are-always-ATR_EXT on live trades — traced to
trade_orchestrator.py's OI_WALL source never getting BANKNIFTY microstructure
walls to work with. Fixed by tracking last-processed-version per symbol.
"""

import os
import sys
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from scripts.engine.data_worker import DataWorker


def _make_worker():
    engine = MagicMock()
    cache = MagicMock()
    cache.lock.__enter__ = MagicMock(return_value=None)
    cache.lock.__exit__ = MagicMock(return_value=False)
    worker = DataWorker(engine, cache)
    return worker


def _make_symbol_cache(chain=None, spot=100.0):
    sc = MagicMock()
    sc.greeks_chain = chain if chain is not None else [{"oi": 100, "strikePrice": 100, "optionType": "CE"}]
    sc.spot_ltp = spot
    return sc


class TestMicrostructureVersioningPerSymbol:
    def test_last_microstructure_version_is_a_dict_not_shared_int(self):
        worker = _make_worker()
        assert isinstance(worker._last_microstructure_version, dict)
        assert worker._last_microstructure_version == {}

    def test_both_symbols_compute_in_same_pass_without_starving_second(self):
        worker = _make_worker()
        worker._greeks_chain_version = 5
        worker.engine.oi_microstructure_engine.analyze.return_value = {
            "call_walls": [{"strike": 100, "oi": 1}], "put_walls": [],
        }
        sc_nifty = _make_symbol_cache()
        sc_bank = _make_symbol_cache()
        worker.cache.symbols = {"NIFTY": sc_nifty, "BANKNIFTY": sc_bank}

        # Both symbols processed in the same pass, same shared version — the
        # bug made the second symbol (BANKNIFTY) skip because the first
        # (NIFTY) had already claimed the single shared "last version" flag.
        worker._compute_microstructure(symbol="NIFTY")
        worker._compute_microstructure(symbol="BANKNIFTY")

        assert worker.engine.oi_microstructure_engine.analyze.call_count == 2
        assert sc_nifty.oi_microstructure != {}
        assert sc_bank.oi_microstructure != {}

    def test_second_call_same_symbol_same_version_is_skipped(self):
        # The intended behavior of the gate — no wasted recompute — must
        # still hold per-symbol.
        worker = _make_worker()
        worker._greeks_chain_version = 5
        worker.engine.oi_microstructure_engine.analyze.return_value = {
            "call_walls": [], "put_walls": [],
        }
        sc = _make_symbol_cache()
        worker.cache.symbols = {"NIFTY": sc}

        worker._compute_microstructure(symbol="NIFTY")
        worker._compute_microstructure(symbol="NIFTY")

        assert worker.engine.oi_microstructure_engine.analyze.call_count == 1

    def test_new_version_triggers_recompute_for_same_symbol(self):
        worker = _make_worker()
        worker.engine.oi_microstructure_engine.analyze.return_value = {
            "call_walls": [], "put_walls": [],
        }
        sc = _make_symbol_cache()
        worker.cache.symbols = {"NIFTY": sc}

        worker._greeks_chain_version = 1
        worker._compute_microstructure(symbol="NIFTY")
        worker._greeks_chain_version = 2
        worker._compute_microstructure(symbol="NIFTY")

        assert worker.engine.oi_microstructure_engine.analyze.call_count == 2


class TestEifePrevChainPerSymbol:
    """
    2026-07-10 fix: self._prev_eife_chain / self._prev_eife_spot were single
    shared attributes, but _compute_eife() runs once per symbol per pass with
    no chain refresh in between — so by the time each symbol's turn came,
    these held the OTHER symbol's chain/spot, not this symbol's own previous
    cycle. annotate_chain_with_buildup() keys by broker token (never overlaps
    across symbols), so this silently forced oi_change to the raw absolute OI
    and ltp_change to 0.0 — guaranteeing oi_buildup always classified as
    NEUTRAL, for every strike, both symbols, permanently. Confirmed real
    consumers: chain_analytics.py and routes_analytics.py both surface
    oi_buildup to the Chain Analytics dashboard.
    """

    def _make_worker_for_eife(self):
        worker = _make_worker()
        worker.engine.db = MagicMock()
        worker.engine.get_multi_expiry_greeks = MagicMock(return_value={})
        worker.cache.vix_ohlc = MagicMock()
        worker.cache.vix_ohlc.empty = True
        worker.eife_engine = MagicMock()
        worker.eife_engine.compute_all_eife.return_value = {
            "ifs": 0, "signal": "NEUTRAL", "confidence": 0,
            "computed_at": None, "rolling_stats": {},
        }
        return worker

    def _run_compute_eife(self, worker, symbol, chain, spot):
        sc = _make_symbol_cache(chain=chain, spot=spot)
        sc.oi_microstructure = {}
        sc.latest_signal = {}
        sc.last_close = spot
        worker.cache.symbols[symbol] = sc
        with patch("scripts.engine.oi_buildup.annotate_chain_with_buildup") as mock_annotate, \
             patch("scripts.engine.gex_engine.compute_all_gex", return_value={}), \
             patch("scripts.engine.gex_engine.compute_all_vex_dex", return_value={}), \
             patch("scripts.engine.flow_engine.compute_all_flow", return_value={}), \
             patch("scripts.engine.expected_move_engine.compute_expected_move", return_value={}), \
             patch("scripts.engine.liquidity_engine.compute_liquidity_heatmap", return_value={}), \
             patch("scripts.engine.chain_analytics.near_atm_oi_snapshot_rows", return_value=[]):
            worker._greeks_chain_version += 1
            worker._compute_eife(symbol=symbol)
        return mock_annotate

    def test_prev_chain_is_dict_not_shared_list(self):
        worker = _make_worker()
        assert isinstance(worker._prev_eife_chain, dict)
        assert isinstance(worker._prev_eife_spot, dict)

    def test_second_symbol_does_not_receive_first_symbols_chain_as_prev(self):
        worker = self._make_worker_for_eife()
        worker.cache.symbols = {}
        nifty_chain = [{"token": "NIFTY_TOKEN_1", "oi": 100, "ltp": 50}]
        bank_chain = [{"token": "BANK_TOKEN_1", "oi": 200, "ltp": 500}]

        # First pass: no prior data for either symbol yet — annotate not called.
        m1 = self._run_compute_eife(worker, "NIFTY", nifty_chain, 24000)
        m1.assert_not_called()
        m2 = self._run_compute_eife(worker, "BANKNIFTY", bank_chain, 58000)
        m2.assert_not_called()

        # Second pass: NIFTY's prev_chain must be NIFTY's own first-pass chain,
        # never BANKNIFTY's (the bug would have made this cross over).
        m3 = self._run_compute_eife(worker, "NIFTY", nifty_chain, 24010)
        m3.assert_called_once()
        prev_chain_arg = m3.call_args.args[1]
        assert prev_chain_arg == nifty_chain
        assert prev_chain_arg != bank_chain

    def test_prev_chain_isolated_per_symbol_across_alternating_calls(self):
        worker = self._make_worker_for_eife()
        worker.cache.symbols = {}
        nifty_chain = [{"token": "NIFTY_TOKEN_1", "oi": 100, "ltp": 50}]
        bank_chain = [{"token": "BANK_TOKEN_1", "oi": 200, "ltp": 500}]

        self._run_compute_eife(worker, "NIFTY", nifty_chain, 24000)
        self._run_compute_eife(worker, "BANKNIFTY", bank_chain, 58000)

        assert worker._prev_eife_chain["NIFTY"] == nifty_chain
        assert worker._prev_eife_chain["BANKNIFTY"] == bank_chain
        assert worker._prev_eife_spot["NIFTY"] == 24000
        assert worker._prev_eife_spot["BANKNIFTY"] == 58000
