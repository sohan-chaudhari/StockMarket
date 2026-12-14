"""
Short/written-option position execution model — added 2026-07-13 (Phase 2 of
the DIRECTIONAL/THETA normalization plan).

Before this, `paper_trading_engine.py` only ever modeled a bought (long)
option position: `create_order()` hardcoded `transactiontype='BUY'` as a
literal, `_close_order()`'s P&L formula only profited when price rose, and
every SL/TP comparison assumed "price up = winning". This file is the
regression harness built BEFORE touching any of those ~20+ call sites, per
this session's established test-first methodology for high-risk engine
changes (mirrors the trade_orchestrator.py redesign earlier this session).

Reuses this file's existing test conventions (`_make_cursor`/`_make_order`
style helpers) from `test_paper_trading_full.py` rather than inventing new
ones.
"""

import sys
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
import pytz

_ROOT = str(Path(__file__).parent.parent.parent)
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

IST = pytz.timezone("Asia/Kolkata")


def _make_cursor(fetchone_returns=None, fetchall_returns=None, rowcount=1):
    cur = MagicMock()
    cur.rowcount = rowcount
    if fetchone_returns is not None:
        if isinstance(fetchone_returns, list):
            cur.fetchone.side_effect = fetchone_returns
        else:
            cur.fetchone.return_value = fetchone_returns
    if fetchall_returns is not None:
        cur.fetchall.return_value = fetchall_returns
    return cur


def _make_cfg(**kwargs):
    defaults = {
        "breakeven_sl_trigger_pct": 5.0,
        "trailing_sl_enabled": True,
        "trailing_sl_trigger_pct": 20.0,
        "trailing_sl_distance_pct": 5.0,
    }
    defaults.update(kwargs)
    return defaults


def _make_order(**kwargs):
    defaults = {
        "id": 1, "user_id": "user_1", "symbol": "NIFTY",
        "strikeprice": 22000.0, "optiontype": "CE",
        "fill_price": 100.0, "averageprice": 100.0,
        "stoploss": 80.0, "original_sl": 80.0, "target_price": 120.0,
        "quantity": 65, "lots": 1, "lotsize": 65,
        "signal_direction": "BUY_CE", "order_source": "ALGO",
        "trailing_active": False, "expirydate": "24JUL2025",
        "status": "open", "pnl": None, "closed_at": None,
        "transactiontype": "BUY",
    }
    defaults.update(kwargs)
    return defaults


@pytest.fixture(scope="module", autouse=True)
def _patch_engine_deps():
    with patch.dict("sys.modules", {
        "smartapi": MagicMock(),
        "smartapi.smartConnect": MagicMock(),
    }):
        with patch("scripts.server.paper_trading_engine.auth") as mock_auth, \
             patch("scripts.server.paper_trading_engine._log_event") as mock_log:
            mock_auth.get_db.return_value.__enter__ = MagicMock(return_value=MagicMock())
            mock_auth.get_db.return_value.__exit__ = MagicMock(return_value=False)
            yield {"auth": mock_auth, "log_event": mock_log}


def _engine_module():
    import importlib
    return importlib.import_module("scripts.server.paper_trading_engine")


# ═══════════════════════════════════════════════════════════════════════════
# _is_short — the single source-of-truth derivation
# ═══════════════════════════════════════════════════════════════════════════

class TestIsShort:
    def test_buy_order_dict_is_not_short(self):
        eng = _engine_module()
        assert eng._is_short(_make_order(transactiontype="BUY")) is False

    def test_sell_order_dict_is_short(self):
        eng = _engine_module()
        assert eng._is_short(_make_order(transactiontype="SELL")) is True

    def test_missing_transactiontype_defaults_to_buy(self):
        """Backward compat: existing rows/fixtures with no transactiontype
        column populated must behave exactly as before (long)."""
        eng = _engine_module()
        order = _make_order()
        del order["transactiontype"]
        assert eng._is_short(order) is False

    def test_raw_string_input(self):
        eng = _engine_module()
        assert eng._is_short("SELL") is True
        assert eng._is_short("BUY") is False
        assert eng._is_short(None) is False
        assert eng._is_short("") is False

    def test_case_insensitive(self):
        eng = _engine_module()
        assert eng._is_short("sell") is True


# ═══════════════════════════════════════════════════════════════════════════
# _short_margin_required — reuses strategy_engine.NAKED_SHORT_MARGIN_PCT
# ═══════════════════════════════════════════════════════════════════════════

class TestShortMarginRequired:
    def test_matches_strategy_engine_constant(self):
        from scripts.engine.strategy_engine import NAKED_SHORT_MARGIN_PCT
        eng = _engine_module()
        margin = eng._short_margin_required(strike=24000, lot_size=75, lots=2)
        assert margin == pytest.approx(24000 * 75 * 2 * NAKED_SHORT_MARGIN_PCT, abs=0.01)

    def test_scales_linearly_with_lots(self):
        eng = _engine_module()
        one_lot = eng._short_margin_required(strike=24000, lot_size=75, lots=1)
        two_lots = eng._short_margin_required(strike=24000, lot_size=75, lots=2)
        assert two_lots == pytest.approx(one_lot * 2, abs=0.01)

    def test_deterministic_from_stored_columns_only(self):
        """Recomputing from the same (strike, lot_size, lots) at fill time and
        close time must reproduce the exact same value — no live-spot
        dependency, no drift risk across a server restart."""
        eng = _engine_module()
        a = eng._short_margin_required(strike=24000, lot_size=75, lots=1)
        b = eng._short_margin_required(strike=24000, lot_size=75, lots=1)
        assert a == b


# ═══════════════════════════════════════════════════════════════════════════
# _entry_balance_delta — fill-time balance impact, both directions
# ═══════════════════════════════════════════════════════════════════════════

class TestEntryBalanceDelta:
    def test_long_debits_full_premium(self):
        eng = _engine_module()
        delta = eng._entry_balance_delta(
            is_short=False, fill_price=100.0, quantity=65,
            strike=22000, lot_size=65, lots=1,
        )
        assert delta == pytest.approx(-6500.0, abs=0.01)

    def test_short_credits_premium_minus_margin(self):
        eng = _engine_module()
        from scripts.engine.strategy_engine import NAKED_SHORT_MARGIN_PCT
        delta = eng._entry_balance_delta(
            is_short=True, fill_price=100.0, quantity=65,
            strike=22000, lot_size=65, lots=1,
        )
        expected_margin = 22000 * 65 * 1 * NAKED_SHORT_MARGIN_PCT
        expected = 100.0 * 65 - expected_margin
        assert delta == pytest.approx(expected, abs=0.01)

    def test_short_margin_can_exceed_premium_net_debit(self):
        """High margin relative to a cheap premium collected -> net debit,
        not a credit. Formula must handle this sign correctly, not clamp it."""
        eng = _engine_module()
        delta = eng._entry_balance_delta(
            is_short=True, fill_price=5.0, quantity=65,
            strike=24000, lot_size=65, lots=1,
        )
        assert delta < 0  # margin required dwarfs the tiny premium collected


# ═══════════════════════════════════════════════════════════════════════════
# _fill_order — balance impact at fill, both directions
# ═══════════════════════════════════════════════════════════════════════════

class TestFillOrderShort:
    def _fill(self, transactiontype, fill_price=100.0, strike=22000.0, lots=1, lot_size=65, qty=65):
        eng = _engine_module()
        cur = _make_cursor(rowcount=1)
        order = _make_order(
            transactiontype=transactiontype, strikeprice=strike,
            lots=lots, lotsize=lot_size, quantity=qty, status="open pending",
        )
        with patch("scripts.server.paper_trading_engine._log_event"), \
             patch("scripts.server.paper_trading_engine._now_str", return_value="2026-07-13T10:00:00"):
            eng._fill_order(cur, order, fill_price)
        return cur

    def test_long_fill_debits_premium_unchanged(self):
        """Existing long behavior must be byte-identical to before this change."""
        cur = self._fill("BUY", fill_price=100.0, qty=65)
        balance_update_args = cur.execute.call_args_list[1][0][1]
        assert balance_update_args[0] == pytest.approx(-6500.0, abs=0.01)

    def test_short_fill_credits_premium_minus_margin(self):
        from scripts.engine.strategy_engine import NAKED_SHORT_MARGIN_PCT
        cur = self._fill("SELL", fill_price=100.0, strike=22000.0, lots=1, lot_size=65, qty=65)
        balance_update_args = cur.execute.call_args_list[1][0][1]
        expected_margin = 22000.0 * 65 * 1 * NAKED_SHORT_MARGIN_PCT
        expected_delta = 100.0 * 65 - expected_margin
        assert balance_update_args[0] == pytest.approx(expected_delta, abs=0.01)


# ═══════════════════════════════════════════════════════════════════════════
# _close_order — P&L formula + margin release, both directions
# ═══════════════════════════════════════════════════════════════════════════

class TestCloseOrderShort:
    def _close(self, transactiontype, exit_price, fill_price=100.0, strike=22000.0,
               lots=1, lot_size=65, qty=65, rowcount=1):
        eng = _engine_module()
        cur = _make_cursor(rowcount=rowcount)
        order = _make_order(
            transactiontype=transactiontype, fill_price=fill_price,
            strikeprice=strike, lots=lots, lotsize=lot_size, quantity=qty,
        )
        with patch("scripts.server.paper_trading_engine._log_event"), \
             patch("scripts.server.paper_trading_engine._now_str", return_value="2026-07-13T10:00:00"):
            eng._close_order(cur, order, exit_price, "TARGET_HIT")
        return cur

    def test_long_pnl_unchanged_profit(self):
        """Existing long P&L formula must be byte-identical to before this change."""
        cur = self._close("BUY", exit_price=120.0, fill_price=100.0, qty=65)
        pnl_value = cur.execute.call_args_list[0][0][1][2]
        assert pnl_value == pytest.approx(1300.0, abs=0.01)

    def test_long_pnl_unchanged_loss(self):
        cur = self._close("BUY", exit_price=80.0, fill_price=100.0, qty=65)
        pnl_value = cur.execute.call_args_list[0][0][1][2]
        assert pnl_value == pytest.approx(-1300.0, abs=0.01)

    def test_short_pnl_profits_on_decay(self):
        """Premium decays from 100 to 60 -> short seller profits by the decay,
        the exact inverse of the long formula."""
        cur = self._close("SELL", exit_price=60.0, fill_price=100.0, qty=65)
        pnl_value = cur.execute.call_args_list[0][0][1][2]
        assert pnl_value == pytest.approx(2600.0, abs=0.01)  # (100-60)*65

    def test_short_pnl_loses_on_rise(self):
        """Premium rises from 100 to 140 -> short seller loses, the exact
        inverse of the long formula."""
        cur = self._close("SELL", exit_price=140.0, fill_price=100.0, qty=65)
        pnl_value = cur.execute.call_args_list[0][0][1][2]
        assert pnl_value == pytest.approx(-2600.0, abs=0.01)  # (100-140)*65

    def test_margin_round_trip_identity_long(self):
        """fill-delta + close-delta must always equal exactly the realized
        pnl — the core correctness property motivating this design (no
        drift, no dependency on live spot at close time)."""
        eng = _engine_module()
        fill_price, exit_price, qty = 100.0, 120.0, 65
        entry_delta = eng._entry_balance_delta(
            is_short=False, fill_price=fill_price, quantity=qty,
            strike=22000, lot_size=65, lots=1,
        )
        cur = self._close("BUY", exit_price=exit_price, fill_price=fill_price, qty=qty)
        close_delta = cur.execute.call_args_list[1][0][1][0]
        pnl = cur.execute.call_args_list[0][0][1][2]
        assert entry_delta + close_delta == pytest.approx(pnl, abs=0.01)

    def test_margin_round_trip_identity_short(self):
        eng = _engine_module()
        fill_price, exit_price, qty, strike, lot_size, lots = 100.0, 60.0, 65, 22000.0, 65, 1
        entry_delta = eng._entry_balance_delta(
            is_short=True, fill_price=fill_price, quantity=qty,
            strike=strike, lot_size=lot_size, lots=lots,
        )
        cur = self._close("SELL", exit_price=exit_price, fill_price=fill_price,
                           strike=strike, lot_size=lot_size, lots=lots, qty=qty)
        close_delta = cur.execute.call_args_list[1][0][1][0]
        pnl = cur.execute.call_args_list[0][0][1][2]
        assert entry_delta + close_delta == pytest.approx(pnl, abs=0.01)

    def test_concurrent_guard_still_skips_on_rowcount_zero(self):
        cur = self._close("SELL", exit_price=60.0, rowcount=0)
        assert cur.execute.call_count == 1


# ═══════════════════════════════════════════════════════════════════════════
# Shared SL/TP comparison helpers — every boundary, both directions
# ═══════════════════════════════════════════════════════════════════════════

class TestTpHit:
    def test_long_hits_on_rise(self):
        eng = _engine_module()
        # Exact hit
        assert eng._is_tp_hit(False, ltp=120, tp=120) is True
        # Within 2% capture window (119/120 = 99.2%) — now counts as a hit
        assert eng._is_tp_hit(False, ltp=119, tp=120) is True
        # Just outside capture (117.5/120 = 97.9%) — not a hit
        assert eng._is_tp_hit(False, ltp=117, tp=120) is False

    def test_short_hits_on_decay(self):
        eng = _engine_module()
        # Exact hit
        assert eng._is_tp_hit(True, ltp=60, tp=60) is True
        # Within 2% capture window (61/60 = 101.7%, threshold 60*1.02=61.2) — counts as a hit
        assert eng._is_tp_hit(True, ltp=61, tp=60) is True
        # Just outside capture (62/60 = 103.3%) — not a hit
        assert eng._is_tp_hit(True, ltp=62, tp=60) is False

    def test_zero_tp_never_hits(self):
        eng = _engine_module()
        assert eng._is_tp_hit(False, ltp=1000, tp=0) is False
        assert eng._is_tp_hit(True, ltp=0, tp=0) is False


class TestSlHit:
    def test_long_hits_on_fall(self):
        eng = _engine_module()
        assert eng._is_sl_hit(False, ltp=80, sl=80) is True
        assert eng._is_sl_hit(False, ltp=81, sl=80) is False

    def test_short_hits_on_rise(self):
        eng = _engine_module()
        assert eng._is_sl_hit(True, ltp=120, sl=120) is True
        assert eng._is_sl_hit(True, ltp=119, sl=120) is False


class TestBreakevenLocked:
    def test_long_locked_when_sl_at_or_above_fill(self):
        eng = _engine_module()
        assert eng._is_breakeven_locked(False, sl=100, fill=100) is True
        assert eng._is_breakeven_locked(False, sl=99, fill=100) is False

    def test_short_locked_when_sl_at_or_below_fill(self):
        eng = _engine_module()
        assert eng._is_breakeven_locked(True, sl=100, fill=100) is True
        assert eng._is_breakeven_locked(True, sl=101, fill=100) is False


class TestSlAnchor:
    def test_long_floors_at_fill(self):
        eng = _engine_module()
        assert eng._sl_anchor(False, fill=100, candidate=90) == 100
        assert eng._sl_anchor(False, fill=100, candidate=110) == 110

    def test_short_ceilings_at_fill(self):
        """The mirror-image ceiling-at-entry invariant for shorts: trailing
        can never move the SL above entry, only ratchet down as decay continues."""
        eng = _engine_module()
        assert eng._sl_anchor(True, fill=100, candidate=110) == 100
        assert eng._sl_anchor(True, fill=100, candidate=90) == 90


class TestSlImproves:
    def test_long_improvement_is_higher(self):
        eng = _engine_module()
        assert eng._sl_improves(False, new_sl=105, current_sl=100) is True
        assert eng._sl_improves(False, new_sl=95, current_sl=100) is False

    def test_short_improvement_is_lower(self):
        eng = _engine_module()
        assert eng._sl_improves(True, new_sl=95, current_sl=100) is True
        assert eng._sl_improves(True, new_sl=105, current_sl=100) is False


class TestTrailingCandidate:
    def test_long_candidate_when_price_above_both(self):
        eng = _engine_module()
        assert eng._is_trailing_candidate(False, price=110, fill=100, sl=90) is True
        assert eng._is_trailing_candidate(False, price=95, fill=100, sl=90) is False

    def test_short_candidate_when_price_below_both(self):
        eng = _engine_module()
        assert eng._is_trailing_candidate(True, price=85, fill=100, sl=110) is True
        assert eng._is_trailing_candidate(True, price=105, fill=100, sl=110) is False


# ═══════════════════════════════════════════════════════════════════════════
# _calculate_lots — margin-based sizing for shorts
# ═══════════════════════════════════════════════════════════════════════════

class TestMaybeMoveToBreakevenShort:
    """Short mirror of TestBreakevenTrailSL (test_paper_trading_full.py).
    entry=100, TP=80 (target below entry), trigger=5% -> trigger_distance=5,
    trigger_price=95 (short must decay TO/BELOW 95 to trigger, not rise)."""

    def _engine(self):
        return _engine_module().PaperTradingEngine()

    def _run(self, ltp, current_sl, trigger_pct=5.0, entry=100.0, tp=80.0):
        eng = self._engine()
        cur = _make_cursor()
        order = _make_order(
            fill_price=entry, averageprice=entry,
            target_price=tp, stoploss=current_sl,
            transactiontype="SELL",
        )
        cfg = _make_cfg(breakeven_sl_trigger_pct=trigger_pct)
        with patch("scripts.server.paper_trading_engine._log_event"):
            eng._maybe_move_to_breakeven(cur, order, ltp, entry, current_sl, cfg)
        return cur, order

    def test_above_trigger_no_update(self):
        # trigger_price=95; ltp=96 > 95 -> not yet decayed enough -> no update
        cur, order = self._run(ltp=96.0, current_sl=120.0)
        cur.execute.assert_not_called()
        assert order["stoploss"] == 120.0

    def test_exactly_at_trigger_fires(self):
        # ltp=95 -> candidate=95+5=100 -> anchor min(100,100)=100 (breakeven)
        cur, order = self._run(ltp=95.0, current_sl=120.0)
        cur.execute.assert_called_once()
        assert order["stoploss"] == 100.0

    def test_further_decay_trails_down(self):
        # ltp=90 -> candidate=90+5=95 -> anchor min(100,95)=95
        cur, order = self._run(ltp=90.0, current_sl=120.0)
        assert order["stoploss"] == 95.0

    def test_downward_only_no_regression(self):
        # ltp=90 -> new_sl=95; current_sl=94 already better (lower) -> no update
        cur, order = self._run(ltp=90.0, current_sl=94.0)
        cur.execute.assert_not_called()
        assert order["stoploss"] == 94.0

    def test_tp_above_entry_skipped(self):
        """For a short, TP must be below entry — a TP above entry (long-style)
        is invalid and must skip, mirroring the long-side tp_below_entry check."""
        eng = self._engine()
        cur = _make_cursor()
        order = _make_order(fill_price=100.0, target_price=110.0, transactiontype="SELL")
        with patch("scripts.server.paper_trading_engine._log_event"):
            eng._maybe_move_to_breakeven(cur, order, 90.0, 100.0, 120.0, _make_cfg())
        cur.execute.assert_not_called()


class TestMaybeTrailSlShort:
    """Short mirror of TestTrailSl. entry=100, trigger_pct=20%, distance_pct=5%
    -> must decay to <=80 to trigger, new SL trails above the decaying LTP,
    ceilinged at entry (never above 100)."""

    def _engine(self):
        return _engine_module().PaperTradingEngine()

    def _run(self, ltp, current_sl, trigger_pct=20.0, distance_pct=5.0, entry=100.0):
        eng = self._engine()
        cur = _make_cursor()
        order = _make_order(fill_price=entry, transactiontype="SELL")
        cfg = _make_cfg(trailing_sl_trigger_pct=trigger_pct, trailing_sl_distance_pct=distance_pct)
        with patch("scripts.server.paper_trading_engine._log_event"):
            eng._maybe_trail_sl(cur, order, ltp, entry, current_sl, cfg)
        return cur

    def test_below_trigger_no_update(self):
        cur = self._run(ltp=85.0, current_sl=120.0)  # only 15% decay, needs 20%
        cur.execute.assert_not_called()

    def test_at_trigger_trails(self):
        # ltp=80 (20% decay), distance_pct=5 → min floor 12 applies
        # candidate = 80 + (100 * 0.12) = 92 → anchor min(100, 92) = 92
        cur = self._run(ltp=80.0, current_sl=120.0)
        cur.execute.assert_called_once()
        new_sl = cur.execute.call_args_list[0].args[1][0]
        assert new_sl == pytest.approx(92.0, abs=0.01)

    def test_ceiling_at_entry_when_distance_exceeds_trigger(self):
        # trigger=20%(decay to 80), distance=30% -> candidate=80+30=110, ceilinged at fill=100
        cur = self._run(ltp=80.0, current_sl=120.0, trigger_pct=20.0, distance_pct=30.0)
        new_sl = cur.execute.call_args_list[0].args[1][0]
        assert new_sl == pytest.approx(100.0, abs=0.01)


class TestFastTrailSlShort:
    """Short mirror of TestFastTrailSl."""

    def _entry(self, fill=100.0, trail_trig_pct=20.0, trail_dist_pct=30.0, trail_enabled=True):
        return {
            "id": 1, "fill_price": fill, "is_short": True,
            "be_trig_pct": 1000.0,  # unreachable, isolates step 2
            "trail_enabled": trail_enabled,
            "trail_trig_pct": trail_trig_pct,
            "trail_dist_pct": trail_dist_pct,
        }

    def test_new_sl_ceilinged_at_entry_when_distance_exceeds_trigger(self):
        eng = _engine_module().PaperTradingEngine
        entry = self._entry(fill=100.0, trail_trig_pct=20.0, trail_dist_pct=30.0)
        # ltp=80 (20% decay); unclamped candidate = 80+30=110 (above entry)
        result = eng._fast_trail_sl(entry, ltp=80.0, fill=100.0, current_sl=120.0)
        assert result == pytest.approx(100.0, abs=0.01)

    def test_new_sl_below_entry_unaffected_by_ceiling(self):
        # dist=10 → min floor 12 applies; candidate = 50+(100*0.12)=62, still below fill=100
        eng = _engine_module().PaperTradingEngine
        entry = self._entry(fill=100.0, trail_trig_pct=20.0, trail_dist_pct=10.0)
        result = eng._fast_trail_sl(entry, ltp=50.0, fill=100.0, current_sl=120.0)
        assert result == pytest.approx(62.0, abs=0.01)  # 50 + (100*0.12)

    def test_above_trigger_returns_none(self):
        eng = _engine_module().PaperTradingEngine
        entry = self._entry(fill=100.0, trail_trig_pct=20.0)
        result = eng._fast_trail_sl(entry, ltp=90.0, fill=100.0, current_sl=120.0)
        assert result is None

    def test_breakeven_step_ceilings_at_entry_for_short(self):
        eng = _engine_module().PaperTradingEngine
        entry = {"id": 1, "fill_price": 100.0, "is_short": True, "be_trig_pct": 5.0, "trail_enabled": False}
        # ltp=90 <= fill(100) - be_dist(5) = 95 -> candidate=90+5=95 -> ceiling min(100,95)=95
        result = eng._fast_trail_sl(entry, ltp=90.0, fill=100.0, current_sl=120.0)
        assert result == pytest.approx(95.0, abs=0.01)


class TestExhaustionTightenShort:
    """Short mirror of TestExhaustionTightenSl — profit check and tighten
    formula must invert; trigger conditions (ADX/futures-OI) reused as-is."""

    def _engine(self):
        return _engine_module().PaperTradingEngine()

    def test_losing_short_position_not_tightened(self):
        # ltp above fill for a short = losing (premium rose) -> must not tighten
        eng = self._engine()
        cur = _make_cursor()
        order = _make_order(fill_price=100.0, transactiontype="SELL")
        eng._last_result = {"NIFTY": {"exhaustion": {"status": "EXHAUSTION"}}}
        with patch("scripts.server.paper_trading_engine._log_event"):
            eng._maybe_tighten_on_exhaustion(cur, order, ltp=105.0, fill=100.0, current_sl=130.0, symbol="NIFTY")
        cur.execute.assert_not_called()

    def test_profitable_short_tightens_with_ceiling_at_entry(self):
        # ltp=99 (barely profitable, +1%) -> unclamped tight_sl = 99*1.05=103.95
        # (above entry) -> ceilinged at fill=100.
        eng = self._engine()
        cur = _make_cursor()
        order = _make_order(fill_price=100.0, transactiontype="SELL")
        eng._last_result = {"NIFTY": {"exhaustion": {"status": "EXHAUSTION"}}}
        with patch("scripts.server.paper_trading_engine._log_event"):
            eng._maybe_tighten_on_exhaustion(cur, order, ltp=99.0, fill=100.0, current_sl=130.0, symbol="NIFTY")
        cur.execute.assert_called_once()
        new_sl = cur.execute.call_args_list[0].args[1][0]
        assert new_sl == pytest.approx(100.0, abs=0.01)


class TestExitOnOiExhaustionShort:
    def test_short_position_always_no_ops(self):
        """No validated short-side OI interpretation exists yet — must no-op
        rather than misapplying long-side BUY_CE/BUY_PE logic to a short."""
        eng = _engine_module().PaperTradingEngine()
        cur = _make_cursor()
        order = _make_order(fill_price=100.0, transactiontype="SELL", signal_direction="THETA_CE")
        with patch("scripts.server.paper_trading_engine._log_event"):
            eng._maybe_exit_on_oi_exhaustion(cur, order, ltp=120.0, fill=100.0, symbol="NIFTY")
        cur.execute.assert_not_called()


class TestProcessSignalForUserThetaE2E:
    """End-to-end: a THETA_CE signal flowing through _process_signal_for_user
    (Phase 3, 2026-07-13) must reach create_order with transactiontype='SELL'
    and margin-based (not premium-based) lot sizing — proving the dispatch
    wiring actually works, not just the underlying helpers in isolation."""

    def _payload(self, **kwargs):
        defaults = {
            "symbol": "NIFTY", "strike": 24000, "option_type": "CE",
            "expiry": "24JUL2025", "ltp": 45.0, "signal_score": 45.0,
            "signal_direction": "THETA_CE", "signal_id": "sig_theta_001",
            "adx": 18.0, "result": {}, "transactiontype": "SELL",
        }
        defaults.update(kwargs)
        return defaults

    def _cfg(self, **kwargs):
        defaults = {
            "user_id": "user_1", "capital_per_signal_pct": 10.0,
            "max_lots_per_order": 10, "min_rr_ratio": 0.0,
            "use_analytics_tp_sl": False, "default_tp_pct": 30.0, "default_sl_pct": 20.0,
            "max_single_trade_loss_pct": 50.0, "win_streak_boost_enabled": False,
        }
        defaults.update(kwargs)
        return defaults

    def _run(self, payload=None, cfg=None, balance=1_000_000.0):
        eng = _engine_module().PaperTradingEngine()
        payload = payload or self._payload()
        cfg = cfg or self._cfg()
        cur = _make_cursor()
        with patch.object(eng, "_safety_check", return_value=(True, "ok")), \
             patch("scripts.server.paper_trading_engine.get_fill_price",
                   side_effect=lambda *a, **k: {"ok": True, "price": payload["ltp"],
                                                "reason": "consensus", "sources": []}), \
             patch("scripts.server.paper_trading_engine._get_or_create_account",
                   return_value={"id": 1, "virtual_balance": balance, "peak_balance": balance}), \
             patch("scripts.server.paper_trading_engine._get_consecutive_wins", return_value=0), \
             patch("scripts.server.paper_trading_engine.create_order") as mock_create, \
             patch("scripts.server.paper_trading_engine.time.sleep"), \
             patch("scripts.server.paper_trading_engine.random.randint", return_value=100):
            eng._process_signal_for_user(cur, payload, cfg)
        return mock_create

    def test_theta_order_places_with_sell_transactiontype(self):
        mock_create = self._run()
        mock_create.assert_called_once()
        assert mock_create.call_args[1]["transactiontype"] == "SELL"

    def test_theta_tp_below_entry_sl_above_entry(self):
        # entry=45, default_tp_pct=30 -> tp=45*(1-0.30)=31.5; default_sl_pct=20 -> sl=45*1.20=54
        mock_create = self._run()
        kwargs = mock_create.call_args[1]
        assert kwargs["target_price"] < 45.0 < kwargs["stoploss"]

    def test_theta_signal_direction_persisted(self):
        mock_create = self._run()
        assert mock_create.call_args[1]["signal_direction"] == "THETA_CE"

    def test_directional_buy_still_unaffected(self):
        """Control: a BUY_CE payload through the same pipeline must still
        get transactiontype='BUY' and long-side TP/SL ordering — proves
        Phase 3's changes are additive, not a regression to DIRECTIONAL."""
        payload = self._payload(signal_direction="BUY_CE", transactiontype="BUY", ltp=100.0)
        mock_create = self._run(payload=payload)
        kwargs = mock_create.call_args[1]
        assert kwargs["transactiontype"] == "BUY"
        assert kwargs["stoploss"] < 100.0 < kwargs["target_price"]


class TestCalculateLotsShort:
    def _cfg(self, **kwargs):
        defaults = {"capital_per_signal_pct": 10.0, "max_lots_per_order": 10}
        defaults.update(kwargs)
        return defaults

    def test_long_sizing_unchanged(self):
        eng = _engine_module()
        lots = eng._calculate_lots(
            available=1_000_000, entry_price=100.0, lot_size=65,
            signal_score=70, adx=20, cfg=self._cfg(),
        )
        # base_capital=100000, cost_per_lot=6500 -> 15 lots, capped at 10
        assert lots == 10

    def test_short_sizing_uses_margin_not_premium(self):
        from scripts.engine.strategy_engine import NAKED_SHORT_MARGIN_PCT
        eng = _engine_module()
        lots = eng._calculate_lots(
            available=1_000_000, entry_price=5.0, lot_size=65,
            signal_score=70, adx=20, cfg=self._cfg(),
            strike=24000, transactiontype="SELL",
        )
        # 2026-11-04 (P4): score/ADX multipliers are opt-in (default off), and
        # there is no forced 1-lot floor.
        risk_capital = 1_000_000 * 0.10
        margin_per_lot = 24000 * 65 * NAKED_SHORT_MARGIN_PCT
        expected = min(10, int(risk_capital / margin_per_lot))
        if expected < 1:
            # 2026-11-04 (P4): margin is collateral, not risk - one lot is
            # allowed when the account can post it (theta would otherwise never
            # trade for a small capital_per_signal_pct).
            expected = 1
        assert lots == expected
        # Sanity: margin-based sizing must differ from (and be far smaller
        # than) premium-based sizing for this deep-OTM-style cheap premium —
        # proves the short branch is actually being exercised, not silently
        # falling through to the long formula.
        premium_based = max(1, min(10, int(risk_capital / (5.0 * 65))))
        assert lots < premium_based

    def test_short_zero_strike_returns_zero_lots(self):
        eng = _engine_module()
        lots = eng._calculate_lots(
            available=1_000_000, entry_price=5.0, lot_size=65,
            signal_score=70, adx=20, cfg=self._cfg(),
            strike=0, transactiontype="SELL",
        )
        assert lots == 0


class TestSignalFlipSkipsShortPositions:
    """2026-07-13 Phase 3 gate re-verification finding: _handle_signal_flip
    closed ALL open ALGO orders for a symbol on a BUY_CE<->BUY_PE flip, with
    no strike/direction filter — harmless while THETA_CE/THETA_PE never
    actually executed, but a real bug once Phase 3 lets them.

    2026-07-15 (user-confirmed design): a pure BUY_CE<->BUY_PE flip is
    unrelated to an open THETA position's own thesis and must not touch it
    -- but THETA_CE (short call, bearish-leaning) IS a literal opposite bet
    from a new BUY_CE (long call, bullish-leaning) on the SAME option side,
    and must close. Symmetrically THETA_PE vs BUY_PE. A THETA position on
    the OPPOSITE option side from the new signal (e.g. THETA_PE vs new
    BUY_CE) shares the same directional lean and is meant to coexist, not
    close. See _conflicts_with_new_signal() in paper_trading_engine.py."""

    def _run_flip(self, new_score, orders, new_direction, ltp=105.0):
        eng = _engine_module().PaperTradingEngine()
        cur = MagicMock()
        cur.rowcount = 1
        conn = MagicMock()
        conn.cursor.return_value = cur
        conn.__enter__ = MagicMock(return_value=conn)
        conn.__exit__  = MagicMock(return_value=False)
        joined_orders = [
            {**o, "flip_score_threshold": 95.0, "auto_execute_enabled": True}
            for o in orders
        ]
        cur.fetchall.return_value = joined_orders
        cur.fetchone.return_value = None

        with patch("scripts.server.paper_trading_engine.auth") as mock_auth, \
             patch("scripts.server.paper_trading_engine._get_live_ltp", return_value=ltp), \
             patch("scripts.server.paper_trading_engine._normalize_ltp", side_effect=lambda v, s: v), \
             patch("scripts.server.paper_trading_engine._close_order") as mock_close, \
             patch("scripts.server.paper_trading_engine._log_event"), \
             patch("scripts.server.paper_trading_engine._now_str", return_value="2026-07-13T11:00:00"):
            mock_auth.get_db.return_value = conn
            eng._handle_signal_flip("NIFTY", new_score, new_direction)
        return mock_close.call_count

    def test_unrelated_directional_flip_does_not_close_theta(self):
        # A CE-side THETA_CE position is unrelated to a PE-side BUY_PE flip.
        order = _make_order(status="open", optiontype="CE", transactiontype="SELL", signal_direction="THETA_CE")
        count = self._run_flip(new_score=99.0, orders=[order], new_direction="BUY_PE")
        assert count == 0

    def test_long_directional_position_still_flip_closes(self):
        """Control: a genuine BUY_CE/BUY_PE position must still flip-close —
        proves the conflict logic is additive, not a regression to
        DIRECTIONAL's existing pure flip behavior."""
        order = _make_order(status="open", optiontype="CE", transactiontype="BUY", signal_direction="BUY_CE")
        count = self._run_flip(new_score=99.0, orders=[order], new_direction="BUY_PE")
        assert count == 1

    def test_theta_ce_closes_on_conflicting_buy_ce(self):
        # THETA_CE (short call, bearish) is the literal opposite bet from a
        # new BUY_CE (long call, bullish) on the same option side.
        order = _make_order(status="open", optiontype="CE", transactiontype="SELL", signal_direction="THETA_CE")
        count = self._run_flip(new_score=99.0, orders=[order], new_direction="BUY_CE")
        assert count == 1

    def test_theta_pe_closes_on_conflicting_buy_pe(self):
        order = _make_order(status="open", optiontype="PE", transactiontype="SELL", signal_direction="THETA_PE")
        count = self._run_flip(new_score=99.0, orders=[order], new_direction="BUY_PE")
        assert count == 1

    def test_theta_pe_not_closed_by_buy_ce_same_lean(self):
        # THETA_PE (short put, bullish-leaning) and a new BUY_CE (long call,
        # also bullish-leaning) are the same side -- meant to coexist.
        order = _make_order(status="open", optiontype="PE", transactiontype="SELL", signal_direction="THETA_PE")
        count = self._run_flip(new_score=99.0, orders=[order], new_direction="BUY_CE")
        assert count == 0

    def test_theta_ce_not_closed_by_buy_pe_same_lean(self):
        order = _make_order(status="open", optiontype="CE", transactiontype="SELL", signal_direction="THETA_CE")
        count = self._run_flip(new_score=99.0, orders=[order], new_direction="BUY_PE")
        assert count == 0

    def test_mixed_orders_only_conflicting_one_closes(self):
        theta_order = _make_order(id=1, status="open", optiontype="PE", transactiontype="SELL", signal_direction="THETA_PE")
        buy_order = _make_order(id=2, status="open", optiontype="CE", transactiontype="BUY", signal_direction="BUY_CE")
        count = self._run_flip(new_score=99.0, orders=[theta_order, buy_order], new_direction="BUY_PE")
        # BUY_PE conflicts with the long BUY_CE (opposite pure directional)
        # AND with the short THETA_PE (opposite bet on the same put side) --
        # both close.
        assert count == 2


class TestFlipPairsMembership:
    """2026-07-15: _FLIP_PAIRS is the outer gate in on_signal_received that
    decides whether _handle_signal_flip runs at all -- verified directly so
    a future edit can't silently add/remove a pair without a test noticing."""

    def test_pure_directional_pairs_present(self):
        pairs = _engine_module()._FLIP_PAIRS
        assert ("BUY_CE", "BUY_PE") in pairs
        assert ("BUY_PE", "BUY_CE") in pairs

    def test_theta_directional_cross_pairs_present(self):
        pairs = _engine_module()._FLIP_PAIRS
        assert ("THETA_CE", "BUY_CE") in pairs
        assert ("BUY_CE", "THETA_CE") in pairs
        assert ("THETA_PE", "BUY_PE") in pairs
        assert ("BUY_PE", "THETA_PE") in pairs

    def test_theta_to_theta_never_a_flip_pair(self):
        # User-confirmed 2026-07-15: THETA_CE and THETA_PE are "almost the
        # same thing" (both theta-decay trades) -- a pure signal drift
        # between them must never call _handle_signal_flip at all.
        pairs = _engine_module()._FLIP_PAIRS
        assert ("THETA_CE", "THETA_PE") not in pairs
        assert ("THETA_PE", "THETA_CE") not in pairs

    def test_same_lean_cross_pairs_never_flip_pairs(self):
        # BUY_PE + THETA_CE are both bearish-leaning and meant to coexist --
        # must never even reach the conflict-check function.
        pairs = _engine_module()._FLIP_PAIRS
        assert ("BUY_PE", "THETA_CE") not in pairs
        assert ("THETA_CE", "BUY_PE") not in pairs
        assert ("BUY_CE", "THETA_PE") not in pairs
        assert ("THETA_PE", "BUY_CE") not in pairs

    def test_exactly_six_pairs_total(self):
        assert len(_engine_module()._FLIP_PAIRS) == 6


class TestConflictsWithNewSignal:
    """Direct unit tests for _conflicts_with_new_signal, the per-order
    conflict check inside _handle_signal_flip -- exhaustive over the option
    combinations reachable via _FLIP_PAIRS's six pairs."""

    def _fn(self):
        return _engine_module()._conflicts_with_new_signal

    def test_new_buy_ce_conflicts_with_open_buy_pe(self):
        order = _make_order(optiontype="PE", transactiontype="BUY")
        assert self._fn()(order, "BUY_CE") is True

    def test_new_buy_ce_conflicts_with_open_theta_ce(self):
        order = _make_order(optiontype="CE", transactiontype="SELL")
        assert self._fn()(order, "BUY_CE") is True

    def test_new_buy_ce_does_not_conflict_with_open_theta_pe(self):
        order = _make_order(optiontype="PE", transactiontype="SELL")
        assert self._fn()(order, "BUY_CE") is False

    def test_new_buy_ce_does_not_conflict_with_open_buy_ce(self):
        # Same direction, same side -- Gate 3 (duplicate strike) is what
        # would prevent a literal duplicate; this function only cares about
        # opposite-side conflicts.
        order = _make_order(optiontype="CE", transactiontype="BUY")
        assert self._fn()(order, "BUY_CE") is False

    def test_new_buy_pe_conflicts_with_open_buy_ce(self):
        order = _make_order(optiontype="CE", transactiontype="BUY")
        assert self._fn()(order, "BUY_PE") is True

    def test_new_buy_pe_conflicts_with_open_theta_pe(self):
        order = _make_order(optiontype="PE", transactiontype="SELL")
        assert self._fn()(order, "BUY_PE") is True

    def test_new_buy_pe_does_not_conflict_with_open_theta_ce(self):
        order = _make_order(optiontype="CE", transactiontype="SELL")
        assert self._fn()(order, "BUY_PE") is False

    def test_new_theta_ce_conflicts_with_open_buy_ce(self):
        order = _make_order(optiontype="CE", transactiontype="BUY")
        assert self._fn()(order, "THETA_CE") is True

    def test_new_theta_ce_does_not_conflict_with_open_theta_pe(self):
        order = _make_order(optiontype="PE", transactiontype="SELL")
        assert self._fn()(order, "THETA_CE") is False

    def test_new_theta_ce_does_not_conflict_with_open_buy_pe(self):
        order = _make_order(optiontype="PE", transactiontype="BUY")
        assert self._fn()(order, "THETA_CE") is False

    def test_new_theta_pe_conflicts_with_open_buy_pe(self):
        order = _make_order(optiontype="PE", transactiontype="BUY")
        assert self._fn()(order, "THETA_PE") is True

    def test_new_theta_pe_does_not_conflict_with_open_theta_ce(self):
        order = _make_order(optiontype="CE", transactiontype="SELL")
        assert self._fn()(order, "THETA_PE") is False

    def test_unknown_new_direction_never_conflicts(self):
        order = _make_order(optiontype="CE", transactiontype="BUY")
        assert self._fn()(order, "NO_SIGNAL") is False


class TestHoldProfitExitShort:
    """2026-07-13 Phase 3: _maybe_exit_on_hold's HOLD_PROFIT_EXIT progress
    calculation must invert for a short (TP below fill, progress measured as
    premium decay toward TP, not rise)."""

    def _run_hold(self, orders, hold_minutes, ltp=110.0):
        eng = _engine_module().PaperTradingEngine()
        now_ist = IST.localize(datetime(2026, 7, 13, 11, 30, 0))
        hold_start = now_ist - timedelta(minutes=hold_minutes)
        with eng._state_lock:
            eng._hold_start["NIFTY"] = hold_start

        cur = MagicMock()
        cur.rowcount = 1
        conn = MagicMock()
        conn.cursor.return_value = cur
        conn.__enter__ = MagicMock(return_value=conn)
        conn.__exit__  = MagicMock(return_value=False)
        cur.fetchall.return_value = orders

        closed_reasons = []

        def fake_close(cur, order, price, reason):
            closed_reasons.append(reason)

        with patch("scripts.server.paper_trading_engine.auth") as mock_auth, \
             patch("scripts.server.paper_trading_engine._get_live_ltp", return_value=ltp), \
             patch("scripts.server.paper_trading_engine._normalize_ltp", side_effect=lambda v, s: v), \
             patch("scripts.server.paper_trading_engine._close_order", side_effect=fake_close), \
             patch("scripts.server.paper_trading_engine._log_event"):
            mock_auth.get_db.return_value = conn
            eng._maybe_exit_on_hold("NIFTY", now_ist, {})
        return closed_reasons

    def test_short_hold_profit_exit_at_threshold(self):
        # fill=100, tp=80, ltp=85 -> progress=(100-85)/(100-80)=75% >= 70%
        order = _make_order(
            fill_price=100.0, target_price=80.0, transactiontype="SELL",
            hold_exit_minutes=60, hold_exit_profit_pct=70.0,
            auto_execute_enabled=True,
        )
        reasons = self._run_hold([order], hold_minutes=5, ltp=85.0)
        assert "HOLD_PROFIT_EXIT" in reasons

    def test_short_below_profit_threshold_no_exit(self):
        # fill=100, tp=80, ltp=92 -> progress=(100-92)/(100-80)=40% < 70%
        order = _make_order(
            fill_price=100.0, target_price=80.0, transactiontype="SELL",
            hold_exit_minutes=60, hold_exit_profit_pct=70.0,
            auto_execute_enabled=True,
        )
        reasons = self._run_hold([order], hold_minutes=5, ltp=92.0)
        assert "HOLD_PROFIT_EXIT" not in reasons

    def test_short_losing_position_no_profit_exit(self):
        # ltp above fill for a short = losing, not a valid TP direction at all
        order = _make_order(
            fill_price=100.0, target_price=80.0, transactiontype="SELL",
            hold_exit_minutes=60, hold_exit_profit_pct=70.0,
            auto_execute_enabled=True,
        )
        reasons = self._run_hold([order], hold_minutes=5, ltp=110.0)
        assert "HOLD_PROFIT_EXIT" not in reasons
