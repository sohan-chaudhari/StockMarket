"""
Regression tests for the 2026-07-09 fix extending duplicate-position
protection to MANUAL orders, and reusing it for idempotency (see
test_idempotent_order_placement.py for the route-level behavior).

Before this: Gate 3 in paper_trading_engine.py only checked order_source =
'ALGO', so an ALGO signal could stack on top of an existing MANUAL position
at the same strike, and open_position()/place_manual_order() in
routes_paper_trading.py had no duplicate check at all. Now Gate 3 checks any
order_source, and both manual routes share _get_existing_open_position() —
the same check, extracted to avoid duplicating the SQL, made independently
testable without a full Flask app context, and returning the actual row (not
just a bool) so a retried request can be answered with the existing position
instead of a bare error.
"""

import os
import sys
from unittest.mock import MagicMock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from scripts.server.routes_paper_trading import _get_existing_open_position


class TestGetExistingOpenPosition:
    def test_returns_row_when_duplicate_exists(self):
        cur = MagicMock()
        row = {"id": 42, "symbol": "NIFTY"}
        cur.fetchone.return_value = row
        assert _get_existing_open_position(cur, "user_1", "NIFTY", 23500, "CE") is row

    def test_returns_none_when_no_duplicate(self):
        cur = MagicMock()
        cur.fetchone.return_value = None
        assert _get_existing_open_position(cur, "user_1", "NIFTY", 23500, "CE") is None

    def test_query_does_not_filter_by_order_source(self):
        """The whole point of this fix — no order_source filter in the WHERE
        clause, so it catches both ALGO and MANUAL positions at the same
        strike. (order_source IS selected as a column, for the response.)"""
        cur = MagicMock()
        cur.fetchone.return_value = None
        _get_existing_open_position(cur, "user_1", "NIFTY", 23500, "CE")
        sql = cur.execute.call_args[0][0]
        assert "AND order_source" not in sql
        assert "status IN ('open', 'open pending')" in sql
