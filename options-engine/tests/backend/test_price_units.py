"""Phase 2 — one explicit price unit.

Failure → fix mapping:
  * test_ws_tick_*            — sub-₹5 premiums were left un-scaled (450 → ₹450) (B2)
  * test_deep_itm_*           — the 0.30 × spot heuristic corrupted real premiums (B4)
  * test_ltp_field_*          — `lastPrice` was preferred over the live `ltp` (B5)
  * test_lot_size_*           — 65/75/25 disagreed across modules (B6)
  * test_index_tick_*         — index conversion must keep working (regression)
"""

import sys
from datetime import datetime
from pathlib import Path
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.data_cache import DataCache
from src.utils.lot_sizes import DEFAULT_LOT_SIZE, LOT_SIZES, get_lot_size
from src.utils.price_formatter import normalise_ws_tick, paise_to_rupees


class TestWsUnitNormalisation:
    def test_cheap_option_with_reference_is_converted(self):
        # 450 paise = ₹4.50, below the legacy 500 threshold.
        assert normalise_ws_tick(450, reference=4.5) == pytest.approx(4.5)

    def test_cheap_option_without_reference_keeps_legacy_behaviour(self):
        # Documented limitation of the reference-less fallback; the reference
        # path above is what production uses (chain carries the last rupee LTP).
        assert normalise_ws_tick(450) == 450

    def test_index_tick_without_reference_divides(self):
        assert normalise_ws_tick(2_400_050) == pytest.approx(24_000.50)

    def test_rupee_feed_is_detected_via_reference(self):
        # If a feed ever delivers rupees, the reference keeps us correct.
        assert normalise_ws_tick(450, reference=450) == 450

    def test_paise_to_rupees_is_unconditional(self):
        assert paise_to_rupees(450) == pytest.approx(4.5)
        assert paise_to_rupees(2_400_000) == pytest.approx(24_000)


class TestDeepItmOptionLookup:
    def test_deep_itm_premium_is_not_divided(self):
        from src.strategies.utils.option_lookup import lookup_option_data

        # NIFTY 15000 CE at spot 24000 → ₹9,000 intrinsic (37.5% of spot).
        chain = [{"strikePrice": 15000, "optionType": "CE", "ltp": 9000.0,
                  "bidprice": 8990, "askPrice": 9010, "oi": 1000}]
        out = lookup_option_data(15000, "CE", chain, current_vix=12, spot_price=24000)
        assert out["ltp"] == pytest.approx(9000.0)
        assert out["bid"] == pytest.approx(8990.0)

    def test_ltp_field_wins_over_lastprice(self):
        from src.strategies.utils.option_lookup import lookup_option_data

        chain = [{"strikePrice": 23000, "optionType": "CE", "ltp": 131.1,
                  "lastPrice": 99.0, "oi": 10}]
        out = lookup_option_data(23000, "CE", chain, current_vix=12, spot_price=23400)
        assert out["ltp"] == pytest.approx(131.1)


class TestSingleLotSize:
    def test_nifty_is_65(self):
        assert LOT_SIZES["NIFTY"] == 65
        assert get_lot_size("NIFTY") == 65
        assert get_lot_size("nifty") == 65

    def test_unknown_symbol_falls_back_to_default(self):
        assert get_lot_size("NOPE") == DEFAULT_LOT_SIZE == 65

    def test_paper_engine_uses_shared_map(self):
        from scripts.server import paper_trading_engine as eng

        assert eng.LOT_SIZES is LOT_SIZES or eng.LOT_SIZES == LOT_SIZES

    def test_gex_engine_uses_shared_map(self):
        from scripts.engine import gex_engine

        assert gex_engine.get_lot_size("NIFTY") == 65
        assert gex_engine.calc_per_strike_gex(
            {"gamma": 0.002, "oi": 1000, "strikePrice": 23000, "optionType": "CE"}
        )["lot_size"] == 65


# ── _on_tick integration: the unit decision happens on real ticks ─────


def _make_worker_with_cache():
    from scripts.engine.data_worker import DataWorker

    cache = DataCache()
    engine = MagicMock()
    engine.vix_token = "99926017"
    engine.get_gift_nifty_token.return_value = None
    engine.supported_indices = {"NIFTY": "99926000"}
    engine.volume_proxies = {}
    engine.db = MagicMock()
    engine.db.load_greeks_cache.return_value = None
    engine.db.load_eife_rolling_state.return_value = None
    worker = DataWorker(engine, cache)
    return worker, cache


class TestTickUnitIntegration:
    def test_index_tick_converts_paise(self):
        worker, cache = _make_worker_with_cache()
        sc = cache.symbols["NIFTY"]
        sc.spot_ltp = 23440.0
        worker._on_tick({"token": "99926000", "last_traded_price": 2_400_050})
        assert sc.spot_ltp == pytest.approx(24_000.50)

    def test_cheap_option_tick_uses_chain_reference(self):
        worker, cache = _make_worker_with_cache()
        sc = cache.symbols["NIFTY"]
        sc.spot_ltp = 23440.0
        sc.greeks_chain = [{"strikePrice": 24000, "optionType": "CE",
                            "token": "T1", "ltp": 4.5}]
        worker._token_to_symbol["T1"] = "NIFTY"
        worker._token_to_chain_idx["NIFTY"] = {"T1": 0}
        worker._on_tick({"token": "T1", "last_traded_price": 460})
        assert sc.greeks_chain[0]["ltp"] == pytest.approx(4.60)
