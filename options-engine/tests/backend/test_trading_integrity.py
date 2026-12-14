"""Phase 4 — trading-path integrity.

Failure → fix mapping:
  * test_resolve_fill_price_*  — fills used the chain price with no cross-check (D1)
  * test_tp_exit_*             — 98% capture booked the full target (D3/D4)
  * test_get_fill_price_*      — the live cache wiring behind the gate
  * test_blind_*               — BLIND_CLOSE flattened a position at 0 P&L (D8)
  * test_dispatch_*            — no savepoint, one user's error dropped the rest (D9)
  * test_manual_*              — manual orders had no expiry/staleness gate (D5/D6)
"""

import inspect
import sys
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock

import pytz
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.data_cache import DataCache
from scripts.server import paper_trading_engine as eng


# ══════════════════════════════════════════════════════════════════════
# D1 — fill-price consensus
# ══════════════════════════════════════════════════════════════════════


class TestResolveFillPrice:
    def test_agreeing_sources_fill(self):
        out = eng._resolve_fill_price(131.10, 20, 131.50, 2)
        assert out["ok"] is True
        assert out["price"] == pytest.approx(131.50)  # freshest (WS) wins
        assert out["reason"] in ("consensus", "fresher_ws")

    def test_live_2026_11_02_case_now_uses_the_fresh_ws_price(self):
        """The exact numbers from 2026-11-02: a 30 s-old chain said ₹131.10,
        the 1 s-old WS tick said ₹160.53. Phase 4 fills at the WS price instead
        of the stale one (and instead of refusing, since the tick is the real
        market). Two equally-fresh sources that disagree are still refused."""
        out = eng._resolve_fill_price(131.10, 30, 160.53, 1)
        assert out["ok"] is True
        assert out["price"] == pytest.approx(160.53)
        assert out["reason"] == "fresher_ws"

    def test_equally_fresh_sources_that_disagree_are_refused(self):
        out = eng._resolve_fill_price(131.10, 3, 160.53, 1)
        assert out["ok"] is False
        assert out["reason"] == "source_disagreement"

    def test_implausible_fresh_tick_is_refused(self):
        out = eng._resolve_fill_price(131.10, 30, 5000.0, 1)
        assert out["ok"] is False
        assert out["reason"] == "implausible_ws"

    def test_single_fresh_chain_source_is_accepted(self):
        out = eng._resolve_fill_price(131.10, 30, None, None)
        assert out["ok"] is True and out["reason"] == "single_source"

    def test_single_stale_chain_source_is_blocked(self):
        out = eng._resolve_fill_price(131.10, 600, None, None)
        assert out["ok"] is False and out["reason"] == "stale_single_source"

    def test_single_stale_ws_source_is_blocked(self):
        out = eng._resolve_fill_price(None, None, 131.10, 300)
        assert out["ok"] is False and out["reason"] == "stale_single_source"

    def test_no_source_is_blocked(self):
        out = eng._resolve_fill_price(None, None, None, None)
        assert out["ok"] is False and out["reason"] == "no_price"

    def test_quote_is_used_when_there_is_no_ws_tick(self):
        out = eng._resolve_fill_price(None, None, None, None, quote_ltp=160.40)
        assert out["ok"] is True and out["price"] == pytest.approx(160.40)

    def test_quote_agreeing_with_chain_fills(self):
        out = eng._resolve_fill_price(131.10, 20, None, None, quote_ltp=131.00)
        assert out["ok"] is True

    def test_zero_and_negative_prices_are_ignored(self):
        out = eng._resolve_fill_price(131.10, 10, 0.0, 1)
        assert out["ok"] is True and out["price"] == pytest.approx(131.10)

    def test_sources_are_reported_for_the_log(self):
        out = eng._resolve_fill_price(100.0, 5, 120.0, 1)
        text = eng._format_sources(out["sources"])
        assert "chain=₹100.00" in text and "ws=₹120.00" in text


# ══════════════════════════════════════════════════════════════════════
# D3/D4 — honest TP exits
# ══════════════════════════════════════════════════════════════════════


class TestTpExit:
    def test_long_at_target_fills_at_limit(self):
        hit, price, reason = eng._tp_exit(False, 165.0, 160.0)
        assert hit and price == 160.0 and reason == "TARGET_HIT"

    def test_long_near_target_books_observed_price(self):
        hit, price, reason = eng._tp_exit(False, 158.0, 160.0)  # 98.75%
        assert hit and price == 158.0 and reason == "NEAR_TP_CAPTURE"

    def test_long_below_capture_window_does_not_fire(self):
        hit, price, reason = eng._tp_exit(False, 150.0, 160.0)  # 93.75%
        assert hit is False and price is None

    def test_short_at_target_fills_at_limit(self):
        hit, price, reason = eng._tp_exit(True, 95.0, 100.0)
        assert hit and price == 100.0 and reason == "TARGET_HIT"

    def test_short_near_target_books_observed_price(self):
        hit, price, reason = eng._tp_exit(True, 101.5, 100.0)  # within 2%
        assert hit and price == 101.5 and reason == "NEAR_TP_CAPTURE"

    def test_short_far_from_target_does_not_fire(self):
        hit, _, _ = eng._tp_exit(True, 110.0, 100.0)
        assert hit is False

    def test_zero_target_never_fires(self):
        assert eng._tp_exit(False, 100.0, 0.0)[0] is False


# ══════════════════════════════════════════════════════════════════════
# get_fill_price wiring
# ══════════════════════════════════════════════════════════════════════


class TestGetFillPriceWiring:
    def _install(self, monkeypatch, chain_ltp, chain_age, ws_ltp=None, ws_age=None):
        cache = __import__("threading").RLock()
        sc = DataCache().symbols["NIFTY"]
        sc.greeks_chain = [{"strikePrice": 23000, "optionType": "CE",
                            "token": "T1", "ltp": chain_ltp}]
        sc.last_fetch_time["greeks"] = datetime.now() - timedelta(seconds=chain_age)
        if ws_ltp is not None:
            sc.live_prices["T1"] = {
                "ltp": ws_ltp,
                "ts": datetime.now(pytz.timezone("Asia/Kolkata")) - timedelta(seconds=ws_age or 0),
            }
        fake_cache = MagicMock()
        fake_cache.symbols = {"NIFTY": sc}
        fake_cache.lock = cache
        monkeypatch.setattr(eng.engine_state, "cache", fake_cache, raising=False)
        return sc

    def test_uses_ws_tick_when_it_agrees(self, monkeypatch):
        self._install(monkeypatch, 131.10, 20, ws_ltp=131.60, ws_age=1)
        out = eng.get_fill_price("NIFTY", 23000, "CE")
        assert out["ok"] is True
        assert out["price"] == pytest.approx(131.60)

    def test_blocks_on_disagreement_when_both_are_fresh(self, monkeypatch):
        self._install(monkeypatch, 131.10, 2, ws_ltp=160.53, ws_age=1)
        out = eng.get_fill_price("NIFTY", 23000, "CE")
        assert out["ok"] is False and out["reason"] == "source_disagreement"

    def test_fresh_tick_wins_over_an_older_chain(self, monkeypatch):
        self._install(monkeypatch, 131.10, 60, ws_ltp=160.53, ws_age=1)
        out = eng.get_fill_price("NIFTY", 23000, "CE")
        assert out["ok"] is True and out["price"] == pytest.approx(160.53)
        assert out["reason"] == "fresher_ws"

    def test_missing_ws_falls_back_to_fresh_chain(self, monkeypatch):
        self._install(monkeypatch, 131.10, 20)
        out = eng.get_fill_price("NIFTY", 23000, "CE")
        assert out["ok"] is True and out["price"] == pytest.approx(131.10)


# ══════════════════════════════════════════════════════════════════════
# D8/D9/D5 structural guarantees
# ══════════════════════════════════════════════════════════════════════


class TestStructuralGuarantees:
    def test_blind_positions_are_flagged_not_flattened(self):
        src = inspect.getsource(eng.PaperTradingEngine._check_open_orders)
        # 2026-11-04 (P3): a position that has had no price for
        # `blind_close_minutes` is closed explicitly as an ESTIMATE
        # (BLIND_CLOSE_EST) so it can never be carried forever; before that it
        # is flagged loudly and not flattened.
        assert "POSITION UNMONITORED" in src
        assert "BLIND_CLOSE_EST" in src
        assert "blind_close_minutes" in src
        assert "self._blind_ticks.pop" in src

    def test_dispatch_uses_savepoints(self):
        src = inspect.getsource(eng.PaperTradingEngine._dispatch_to_all_users)
        assert "SAVEPOINT dispatch_user" in src
        assert "ROLLBACK TO SAVEPOINT dispatch_user" in src

    def test_manual_market_order_uses_the_consensus_gate(self):
        from scripts.server import routes_paper_trading as rpt

        src = inspect.getsource(rpt.open_position)
        assert "get_fill_price" in src
        assert "expiry" in src and "_exp_date" in src

    def test_manual_limit_order_rejects_past_expiry(self):
        from scripts.server import routes_paper_trading as rpt

        src = inspect.getsource(rpt.place_manual_order)
        assert "_manual_exp" in src

    def test_live_ltp_has_no_previous_close_fallback(self):
        src = inspect.getsource(eng._get_live_ltp)
        assert 'entry.get("close")' not in src
        assert 'entry.get("lastPrice")' not in src
