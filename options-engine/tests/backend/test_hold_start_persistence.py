"""
Regression tests for the 2026-07-09 hold_start persistence fix
(scripts/server/paper_trading_engine.py + alembic/versions/016_paper_hold_state.py).

Before this, hold_start was purely in-memory and, on restart, was
approximated from the oldest open order's filled_at — conflating "position
opened" with "HOLD signal started." Now it's mirrored to a paper_hold_state
table (_persist_hold_start) and restored from there first
(_maybe_exit_on_hold), falling back to the filled_at approximation only if
no row exists yet.
"""

import os
import sys
from datetime import datetime, timedelta
from unittest.mock import MagicMock, patch

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

import importlib

pytz = importlib.import_module("pytz")
IST = pytz.timezone("Asia/Kolkata")


def _engine_module():
    return importlib.import_module("scripts.server.paper_trading_engine")


def _make_order(**overrides):
    order = {
        "id": 1, "user_id": "user_1", "symbol": "NIFTY",
        "strikeprice": 23500, "optiontype": "CE",
        "fill_price": 100.0, "stoploss": 80.0, "target_price": 120.0,
        "quantity": 65, "lots": 1, "lotsize": 65, "filled_at": None,
        "hold_exit_profit_pct": 70.0, "hold_exit_minutes": 60,
        "auto_execute_enabled": True,
    }
    order.update(overrides)
    return order


class TestPersistHoldStart:
    def test_set_upserts_row(self):
        eng = _engine_module().PaperTradingEngine()
        cur = MagicMock()
        conn = MagicMock()
        conn.cursor.return_value = cur
        conn.__enter__ = MagicMock(return_value=conn)
        conn.__exit__ = MagicMock(return_value=False)

        now_ist = IST.localize(datetime(2026, 7, 9, 11, 0, 0))
        with patch("scripts.server.paper_trading_engine.auth") as mock_auth:
            mock_auth.get_db.return_value = conn
            eng._persist_hold_start("NIFTY", now_ist)

        sql = cur.execute.call_args[0][0]
        assert "INSERT INTO paper_hold_state" in sql
        assert "ON CONFLICT" in sql
        assert cur.execute.call_args[0][1] == ("NIFTY", now_ist)
        conn.commit.assert_called_once()

    def test_clear_deletes_row(self):
        eng = _engine_module().PaperTradingEngine()
        cur = MagicMock()
        conn = MagicMock()
        conn.cursor.return_value = cur
        conn.__enter__ = MagicMock(return_value=conn)
        conn.__exit__ = MagicMock(return_value=False)

        with patch("scripts.server.paper_trading_engine.auth") as mock_auth:
            mock_auth.get_db.return_value = conn
            eng._persist_hold_start("NIFTY", None)

        sql = cur.execute.call_args[0][0]
        assert "DELETE FROM paper_hold_state" in sql
        conn.commit.assert_called_once()


class TestRestoreFromHoldState:
    def _run_hold_with_db_state(self, db_hold_start_row, hold_minutes_expected_source):
        """Run _maybe_exit_on_hold with NO in-memory hold_start, and a mocked
        paper_hold_state row, to prove restore-from-DB takes priority over
        the filled_at approximation."""
        eng = _engine_module().PaperTradingEngine()
        now_ist = IST.localize(datetime(2026, 7, 9, 11, 30, 0))
        # Deliberately leave eng._hold_start empty — simulates a fresh restart.

        order = _make_order(filled_at=now_ist - timedelta(minutes=5))  # would suggest 5min if using filled_at

        cur = MagicMock()
        cur.fetchone.return_value = db_hold_start_row
        cur.fetchall.return_value = [order]

        conn = MagicMock()
        conn.cursor.return_value = cur
        conn.__enter__ = MagicMock(return_value=conn)
        conn.__exit__ = MagicMock(return_value=False)

        closed_reasons = []

        def fake_close(cur, order, price, reason):
            closed_reasons.append(reason)

        with patch("scripts.server.paper_trading_engine.auth") as mock_auth, \
             patch("scripts.server.paper_trading_engine._get_live_ltp", return_value=105.0), \
             patch("scripts.server.paper_trading_engine._normalize_ltp", side_effect=lambda v, s: v), \
             patch("scripts.server.paper_trading_engine._close_order", side_effect=fake_close), \
             patch("scripts.server.paper_trading_engine._log_event"):
            mock_auth.get_db.return_value = conn
            eng._maybe_exit_on_hold("NIFTY", now_ist, {})

        return eng._hold_start.get("NIFTY"), closed_reasons

    def test_restores_hold_start_from_db_row_not_filled_at(self):
        # DB says HOLD started 90 minutes ago (> 60min hold_exit_minutes) — should
        # time out. filled_at (5min ago) would NOT time out if wrongly used instead.
        db_row = {"hold_start_ts": datetime(2026, 7, 9, 10, 0, 0)}  # 90 min before now_ist (naive)
        hold_start, reasons = self._run_hold_with_db_state(db_row, "db")
        assert "HOLD_TIMEOUT" in reasons, (
            "Expected DB-restored hold_start (90min ago) to trigger timeout — "
            "if this fails, filled_at (5min ago) was used instead"
        )
        assert hold_start is not None

    def test_falls_back_to_filled_at_when_no_db_row(self):
        # No paper_hold_state row at all (symbol never persisted, or pre-migration
        # data) — must fall back to the existing filled_at approximation.
        hold_start, reasons = self._run_hold_with_db_state(None, "filled_at")
        # filled_at was 5min ago, hold_exit_minutes=60 — should NOT time out.
        assert "HOLD_TIMEOUT" not in reasons
        assert hold_start is not None
