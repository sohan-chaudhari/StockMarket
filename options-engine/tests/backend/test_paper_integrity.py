"""Paper-trading auto-execution integrity (audit 2026-11-04, P0-P7).

Covers the defects documented in docs/PAPER_TRADING_AUDIT_2026-11-04.md:

* P1 fill freshness (market fills refuse stale sources, targeted quote fallback)
* P2 TP/SL ownership (fixed mode is verbatim; managed never widens the stop)
* P3 exit integrity (expiry-aware lookup, blind watchdog, sane lot floor)
* P4 sizing (boosts opt-in, no forced 1-lot, capital % respected)
* P5 auto-off (IST date, drawdown reset, disabled reason)
* P0 reconcile flags
* P6 metrics
"""

import inspect
import sys
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

import scripts.server.paper_trading_engine as pte

REPO = Path(__file__).parent.parent.parent


# ───────────────────────────── P1: fill freshness ──────────────────────────

class TestFillFreshness:
    def test_stale_market_fill_is_refused_even_when_sources_agree(self):
        out = pte._resolve_fill_price(80.0, 180.0, ws_ltp=80.0, ws_age=180.0, max_age=5.0)
        assert out["ok"] is False
        assert out["reason"] in ("stale_market_fill", "stale_single_source")

    def test_fresh_ws_is_accepted_for_a_market_fill(self):
        out = pte._resolve_fill_price(80.0, 180.0, ws_ltp=81.0, ws_age=1.0, max_age=5.0)
        assert out["ok"] is True and out["price"] == 81.0

    def test_no_max_age_keeps_the_old_behaviour(self):
        out = pte._resolve_fill_price(80.0, 120.0, ws_ltp=80.0, ws_age=120.0)
        assert out["ok"] is True

    def test_managed_mode_caps_the_analytics_stop_at_entry(self):
        # 2026-11-05 live: three users configured at 5 %, 20 % and 30 % all got the
        # analytics stop of -10.7 % on the first fill (the cap only ran on updates).
        sl, capped = pte._cap_stop_to_user_pct(178.40, 159.37, False, 5.0)
        assert capped is True
        assert abs(sl - 169.48) < 0.01          # 178.40 - 5 %

        # a user whose own stop is wider than the analytics one keeps analytics
        sl2, capped2 = pte._cap_stop_to_user_pct(178.40, 159.37, False, 30.0)
        assert capped2 is False and sl2 == 159.37

        # short side mirrors
        sl3, capped3 = pte._cap_stop_to_user_pct(100.0, 120.0, True, 10.0)
        assert capped3 is True and abs(sl3 - 110.0) < 0.01

        # no configured percentage => untouched
        sl4, capped4 = pte._cap_stop_to_user_pct(100.0, 80.0, False, 0)
        assert capped4 is False and sl4 == 80.0

    def test_resolver_reports_the_age_it_used(self):
        # 2026-11-05 live: callers had to re-derive the age from the sources list,
        # which is how max(ages) and value-matching bugs crept in. The resolver
        # now states which age the returned price corresponds to.
        out = pte._resolve_fill_price(100.0, 120.0, ws_ltp=100.2, ws_age=0.5, max_age=5.0)
        assert out["ok"] is True and out["reason"] == "fresher_ws"
        assert out["age"] == 0.5

        stale = pte._resolve_fill_price(100.0, 400.0, ws_ltp=None, ws_age=None, max_age=5.0)
        assert stale["ok"] is False and stale["age"] == 400.0

    def test_identical_prices_at_different_ages_use_the_fresh_source(self):
        # Live bug 2026-11-04: chain=209.55 (164s) and ws=209.55 (0s) were
        # treated as stale because the age was re-derived by matching the value.
        out = pte._resolve_fill_price(209.55, 164.0, ws_ltp=209.55, ws_age=0.0, max_age=5.0)
        assert out["ok"] is True, out
        assert out["reason"] == "fresher_ws"

    def test_quote_source_rescues_a_stale_chain(self):
        out = pte._resolve_fill_price(80.0, 180.0, quote_ltp=79.9, max_age=5.0)
        assert out["ok"] is True and out["reason"] == "consensus"

    def test_get_fill_price_fetches_a_quote_when_everything_is_stale(self):
        freshness = {"ltp": 80.0, "chain_age_secs": 180.0, "ltp_age_secs": 180.0}
        with patch.object(pte, "_get_live_ltp_freshness", return_value=freshness), \
             patch.object(pte, "_get_ws_ltp", return_value=(None, None)), \
             patch.object(pte, "_fetch_single_quote", return_value=(79.5, "T1")) as q:
            out = pte.get_fill_price("NIFTY", 23600, "CE", max_age=5.0, allow_quote_fetch=True)
        q.assert_called_once()
        assert out["ok"] is True and out["price"] == 79.5

    def test_fill_provenance_is_persisted(self):
        src = inspect.getsource(pte.create_order)
        assert "fill_source" in src and "fill_age_ms" in src


# ─────────────────────────── P2: TP/SL ownership ───────────────────────────

class TestTpSlOwnership:
    CFG = {"default_tp_pct": 8.0, "default_sl_pct": 6.0}

    def test_fixed_mode_uses_the_users_percentages_verbatim(self):
        tp, sl = pte._pct_fallback_tp_sl(100.0, self.CFG, respect_user=True)
        assert tp == pytest.approx(108.0, abs=0.01)
        assert sl == pytest.approx(94.0, abs=0.01)   # NOT the 12 % floor

    def test_managed_mode_still_applies_the_floor(self):
        _, sl = pte._pct_fallback_tp_sl(100.0, self.CFG, respect_user=False)
        assert sl <= 88.0   # floored at >= 12 % below entry

    def test_fixed_mode_short(self):
        tp, sl = pte._pct_fallback_tp_sl(100.0, self.CFG, is_short=True, respect_user=True)
        assert tp == pytest.approx(92.0, abs=0.01)
        assert sl == pytest.approx(106.0, abs=0.01)

    def test_engine_does_not_touch_tp_sl_in_fixed_mode(self):
        engine = pte.PaperTradingEngine.__new__(pte.PaperTradingEngine)
        cur = MagicMock()
        engine._maybe_update_existing_position(
            cur, {"symbol": "NIFTY", "ltp": 100.0, "signal_direction": "BUY_CE", "result": {}},
            {"user_id": "u1", "tp_sl_mode": "fixed"},
        )
        cur.execute.assert_not_called()

    def test_managed_mode_caps_the_stop_at_the_user_risk(self):
        src = inspect.getsource(pte.PaperTradingEngine._maybe_update_existing_position)
        assert "_risk_cap" in src and "_user_sl_pct" in src


# ───────────────────────── P3/P4: exits + sizing ───────────────────────────

class TestExitAndSizing:
    def _sc(self):
        sc = MagicMock()
        sc.chain_by_key = {
            (23600, "CE"): {"strikePrice": 23600, "optionType": "CE", "expiry": "03NOV2026",
                            "ltp": 80.0, "token": "T1"},
        }
        sc.greeks_chain = list(sc.chain_by_key.values())
        return sc

    def test_expiry_aware_lookup_rejects_a_foreign_expiry(self):
        sc = self._sc()
        assert pte._find_chain_entry(sc, 23600, "CE", "2026-11-03") is not None
        assert pte._find_chain_entry(sc, 23600, "CE", "2026-11-10") is None

    def test_expiry_aware_lookup_without_expiry_is_unchanged(self):
        sc = self._sc()
        assert pte._find_chain_entry(sc, 23600, "CE") is not None

    def test_no_forced_one_lot_when_the_budget_is_too_small(self):
        cfg = {"capital_per_signal_pct": 0.5, "max_lots_per_order": 10,
               "sizing_boost_enabled": False}
        lots = pte._calculate_lots(
            available=10_000, entry_price=500.0, lot_size=65, signal_score=100,
            adx=45, cfg=cfg, dte=3,
        )
        assert lots == 0

    def test_boost_is_off_by_default(self):
        cfg = {"capital_per_signal_pct": 10.0, "max_lots_per_order": 100}
        base = pte._calculate_lots(1_000_000, 100.0, 65, 100, 45, cfg, dte=3)
        boosted_cfg = dict(cfg, sizing_boost_enabled=True)
        boosted = pte._calculate_lots(1_000_000, 100.0, 65, 100, 45, boosted_cfg, dte=3)
        assert boosted > base

    def test_boost_is_capped_at_one_and_a_half_x_the_user_budget(self):
        cfg = {"capital_per_signal_pct": 10.0, "max_lots_per_order": 1000,
               "sizing_boost_enabled": True}
        boosted = pte._calculate_lots(1_000_000, 100.0, 65, 100, 45, cfg, dte=3)
        cap = (1_000_000 * 0.10 * 1.5) / (100.0 * 65)
        assert boosted <= int(cap) + 1

    def test_blind_watchdog_closes_with_an_explicit_reason(self):
        src = inspect.getsource(pte.PaperTradingEngine._check_open_orders)
        assert "BLIND_CLOSE_EST" in src and "blind_close_minutes" in src

    def test_bad_tick_guard_no_longer_blocks_legitimate_decay(self):
        src = inspect.getsource(pte.PaperTradingEngine._check_open_orders)
        assert "ltp < fill_price * 0.10" not in src

    def test_expired_contract_still_hits_the_expiry_close(self):
        src = inspect.getsource(pte.PaperTradingEngine._check_open_orders)
        assert "dte <= 0 and now_time >= _EXPIRY_CLOSE_TIME" in src

    def test_pre_eod_progress_is_short_aware(self):
        src = inspect.getsource(pte.PaperTradingEngine._check_open_orders)
        assert "if is_short:" in src and "(fill - ltp) / (fill - tp)" in src


# ───────────────────────────── P5: auto-off ────────────────────────────────

class TestAutoOff:
    def test_daily_target_records_a_reason(self):
        src = inspect.getsource(pte.PaperTradingEngine._check_daily_target_reached)
        assert "auto_disabled_reason" in src and "auto_disabled_at" in src

    def test_self_heal_uses_the_ist_date(self):
        src = inspect.getsource(pte.PaperTradingEngine._check_daily_target_reached)
        assert "ist_today()" in src
        assert "date.today()" not in src

    def test_morning_reset_clears_the_reason_and_reanchors_peak(self):
        src = inspect.getsource(pte.PaperTradingEngine._morning_reset_auto_exec)
        assert "auto_disabled_reason = NULL" in src
        assert "peak_balance = a.virtual_balance" in src
        assert "drawdown_reset_daily" in src

    def test_exec_status_explains_why(self):
        src = (REPO / "scripts" / "server" / "routes_paper_trading.py").read_text(encoding="utf-8")
        assert '"type": "AUTO_DISABLED"' in src


# ───────────────────────── P0: reconcile harness ───────────────────────────

class TestReconcile:
    def _order(self, **kw):
        base = {
            "id": 1, "symbol": "NIFTY", "strikeprice": 23600, "optiontype": "CE",
            "transactiontype": "BUY", "lots": 1, "lotsize": 65,
            "fill_price": 100.0, "stoploss": 88.0, "target_price": 120.0,
            "original_sl": 88.0, "status": "complete", "exit_reason": "TARGET_HIT",
            "exit_price": 120.0, "pnl": 1300.0,
            "filled_at": datetime(2026, 11, 3, 10, 0), "closed_at": datetime(2026, 11, 3, 10, 30),
        }
        base.update(kw)
        return base

    def _bar(self, low, high, when=datetime(2026, 11, 3, 10, 0)):
        return {"time": when, "open": low, "high": high, "low": low, "close": high}

    def test_clean_trade_has_no_flags(self):
        from scripts.audit.paper_reconcile import evaluate_order
        out = evaluate_order(self._order(), self._bar(95, 105), self._bar(115, 125, datetime(2026, 11, 3, 10, 30)))
        assert out["flags"] == []

    def test_fill_outside_the_bar_is_flagged(self):
        from scripts.audit.paper_reconcile import evaluate_order
        out = evaluate_order(self._order(), self._bar(140, 150), None)
        assert "FILL_OUTSIDE_BAR" in out["flags"]

    def test_inverted_tp_sl_is_flagged(self):
        from scripts.audit.paper_reconcile import evaluate_order
        out = evaluate_order(self._order(stoploss=130.0, target_price=90.0), None, None)
        assert "TP_SL_INVERTED" in out["flags"]

    def test_short_hold_is_flagged(self):
        from scripts.audit.paper_reconcile import evaluate_order
        o = self._order(closed_at=datetime(2026, 11, 3, 10, 0, 20))
        out = evaluate_order(o, None, None)
        assert "HOLD_LT_60S" in out["flags"]

    def test_pnl_mismatch_is_flagged(self):
        from scripts.audit.paper_reconcile import evaluate_order
        out = evaluate_order(self._order(pnl=5000.0), None, None)
        assert "PNL_MISMATCH" in out["flags"]

    def test_stale_fill_source_is_flagged(self):
        from scripts.audit.paper_reconcile import evaluate_order
        out = evaluate_order(self._order(fill_age_ms=95000), None, None)
        assert "FILL_STALE_SOURCE" in out["flags"]

    def test_short_pnl_symmetry(self):
        from scripts.audit.paper_reconcile import evaluate_order
        o = self._order(transactiontype="SELL", fill_price=100.0, exit_price=80.0,
                        stoploss=112.0, target_price=80.0, original_sl=112.0,
                        pnl=1300.0, exit_reason="TARGET_HIT")
        out = evaluate_order(o, None, None)
        assert out["metrics"]["pnl_recomputed"] == pytest.approx(1300.0, abs=1)
        assert "PNL_MISMATCH" not in out["flags"]


# ───────────────────────────── P6: metrics ─────────────────────────────────

class TestMetrics:
    def test_tick_stall_and_blind_positions_are_reported(self):
        from scripts.engine.fetch_metrics import FetchMetrics
        import time as _t

        m = FetchMetrics()
        m.observe_tick_batch(10, 1.0)
        m._last_batch_mono = _t.monotonic() - 9.0   # simulate a 9 s stall
        m.observe_tick_batch(10, 1.0)
        m.set_blind_positions(3)
        snap = m.snapshot()
        assert snap["tick_stall_max_ms"] >= 8000
        assert snap["blind_positions"] == 3
        assert "quote" in snap["rest_calls"]

    def test_tick_stall_ignores_closed_market_gaps(self):
        # Live 2026-11-04: after the 15:30 close the next batch reported the
        # overnight silence as a 60 s "stall". Out-of-session gaps must not feed
        # the in-session high-water mark, but the last gap stays visible.
        from scripts.engine.fetch_metrics import FetchMetrics
        import time as _t

        m = FetchMetrics()
        m.observe_tick_batch(10, 1.0, in_session=True)
        m._last_batch_mono = _t.monotonic() - 9.0
        m.observe_tick_batch(10, 1.0, in_session=True)
        stalled = m.snapshot()["tick_stall_max_ms"]
        m._last_batch_mono = _t.monotonic() - 120.0     # market closed
        m.observe_tick_batch(10, 1.0, in_session=False)
        snap = m.snapshot()
        assert snap["tick_stall_max_ms"] == stalled
        assert snap["tick_gap_last_ms"] >= 100000

# ─────────────────────────── config <-> schema ───────────────────────────

class TestConfigFieldsHaveStorage:
    """2026-11-04: `blind_close_minutes` was added to the config API (and the
    PUT builds `SET <field> = %s` from `_CONFIG_FIELDS`) but no migration ever
    created the column, so saving the form returned 500. Guard the whole dict."""

    def test_every_config_field_is_created_by_a_migration(self):
        import pathlib

        from scripts.server.routes_paper_trading import _CONFIG_FIELDS

        root = pathlib.Path(__file__).resolve().parents[2] / "alembic" / "versions"
        blob = "\n".join(p.read_text(encoding="utf-8") for p in root.glob("*.py"))
        missing = sorted(f for f in _CONFIG_FIELDS if f not in blob)
        assert not missing, f"no migration creates: {missing}"

    def test_blind_close_minutes_is_configurable(self):
        from scripts.server.routes_paper_trading import _CONFIG_FIELDS

        assert _CONFIG_FIELDS.get("blind_close_minutes") is float
