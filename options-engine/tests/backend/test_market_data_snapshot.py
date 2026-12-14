"""
Regression tests for the 2026-07-09 fix persisting raw spot-price ticks into
market_data (src/database/db_manager.py's save_market_data_snapshot,
wired into scripts/engine/data_worker.py's _compute_eife cycle).

Before this: market_data and option_chain both had zero rows despite existing
in the base schema — gex_history/flow_history/eife_history already persisted
rich DERIVED analytics every cycle, but the raw underlying price series
itself was never captured, so no entry/exit timing hypothesis could be
backtested against real price action. This adds a lightweight tick snapshot
(open=high=low=close=price) at the same cadence as the existing, already-
proven gex/flow/eife snapshot calls.

Uses DatabaseManager.__new__ to bypass __init__'s live connection-pool setup
— these tests only verify the SQL/params passed to execute_query, not real
DB I/O (that's covered by the migration having already been applied and
the live insertion smoke-tested manually against options_trading_live).
"""

import os
import sys
from datetime import datetime
from unittest.mock import MagicMock

import pytz

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from src.database.db_manager import DatabaseManager


def _make_manager():
    mgr = DatabaseManager.__new__(DatabaseManager)
    mgr.execute_query = MagicMock()
    mgr.connection_pool = None  # satisfies __del__'s close_all_connections() check
    return mgr


class TestSaveMarketDataSnapshot:
    def test_inserts_tick_as_ohlc_with_zero_volume(self):
        mgr = _make_manager()
        ts = datetime(2026, 7, 9, 11, 30, 0, tzinfo=pytz.timezone("Asia/Kolkata"))
        mgr.save_market_data_snapshot("NIFTY", 23456.75, ts=ts)

        args, kwargs = mgr.execute_query.call_args
        sql, params = args[0], args[1]
        assert "INSERT INTO market_data" in sql
        assert "ON CONFLICT (symbol, timestamp) DO NOTHING" in sql
        assert params == ("NIFTY", ts, 23456.75, 23456.75, 23456.75, 23456.75)
        assert kwargs.get("fetch") is False

    def test_defaults_timestamp_to_now_ist_when_not_given(self):
        mgr = _make_manager()
        before = datetime.now(pytz.timezone("Asia/Kolkata"))
        mgr.save_market_data_snapshot("NIFTY", 100.0)
        after = datetime.now(pytz.timezone("Asia/Kolkata"))

        args, _ = mgr.execute_query.call_args
        params = args[1]
        used_ts = params[1]
        assert before <= used_ts <= after

    def test_different_symbols_pass_through_independently(self):
        mgr = _make_manager()
        mgr.save_market_data_snapshot("BANKNIFTY", 57000.5)
        args, _ = mgr.execute_query.call_args
        assert args[1][0] == "BANKNIFTY"
        assert args[1][2] == 57000.5
