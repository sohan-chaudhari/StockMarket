"""Candle gap detection (2026-11-03 fix).

The old `check_optimized_gaps()` built its expected series from NOW() directly,
so every generated slot carried NOW()'s seconds/microseconds (09:15:37.412)
while stored bars are aligned to :00/:05. The equality join never matched, so
every slot was reported as a gap → a full 30-day refetch on every startup →
the historical-data circuit breaker kept opening.
"""

import sys
from pathlib import Path
from unittest.mock import MagicMock

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from src.database.db_manager import DatabaseManager


def _db_with(sql_rows=None):
    db = object.__new__(DatabaseManager)
    db.execute_query = MagicMock(return_value=sql_rows or [])
    return db


class TestGapQueryAlignment:
    def test_expected_series_is_anchored_to_a_five_minute_boundary(self):
        db = _db_with()
        db.check_optimized_gaps(ticker_id=1, days=30)
        sql = db.execute_query.call_args[0][0]
        assert "date_trunc('hour'" in sql, "series must start on a clock boundary"
        assert "interval '5 minutes'" in sql
        assert "generate_series" in sql

    def test_current_in_progress_bar_is_not_a_gap(self):
        db = _db_with()
        db.check_optimized_gaps(ticker_id=1, days=30)
        sql = db.execute_query.call_args[0][0]
        assert "NOW() - interval '5 minutes'" in sql

    def test_session_filter_uses_ist(self):
        db = _db_with()
        db.check_optimized_gaps(ticker_id=1, days=30)
        sql = db.execute_query.call_args[0][0]
        assert sql.count("AT TIME ZONE 'Asia/Kolkata'") >= 2

    def test_session_ends_at_1525_not_1530(self):
        """The 15:30 slot is not a valid bar start (session ends at 15:30), so
        treating it as expected produced one false gap every single day."""
        db = _db_with()
        db.check_optimized_gaps(ticker_id=1, days=30)
        sql = db.execute_query.call_args[0][0]
        assert "BETWEEN '09:15:00' AND '15:25:00'" in sql

    def test_params_are_days_then_ticker(self):
        db = _db_with()
        db.check_optimized_gaps(ticker_id=2, days=7)
        params = db.execute_query.call_args[0][1]
        assert params == (7, 2)

    def test_no_rows_means_no_gaps(self):
        db = _db_with(sql_rows=[])
        assert db.check_optimized_gaps(1, 30) == []

    def test_rows_are_returned_as_datetimes(self):
        from datetime import datetime

        ts = datetime(2026, 11, 3, 10, 0)
        db = _db_with(sql_rows=[{"ts": ts}])
        assert db.check_optimized_gaps(1, 30) == [ts]
