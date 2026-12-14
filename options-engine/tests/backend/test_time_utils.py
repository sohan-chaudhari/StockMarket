from datetime import datetime, timedelta
from unittest.mock import patch

import pytz

from src.utils.time_utils import last_complete_trading_day_cutoff

IST = pytz.timezone("Asia/Kolkata")


def _make_ist(year, month, day, hour, minute):
    """Create an IST-localized datetime."""
    return IST.localize(datetime(year, month, day, hour, minute))


class TestLastCompleteTradingDayCutoff:
    def _run(self, year, month, day, hour, minute):
        """Call last_complete_trading_day_cutoff with a fixed 'now'."""
        fake_now = _make_ist(year, month, day, hour, minute)
        with patch("src.utils.time_utils.datetime") as mock_dt:
            mock_dt.now.return_value = fake_now
            mock_dt.timedelta = timedelta
            mock_dt.datetime = datetime
            return last_complete_trading_day_cutoff()

    def test_tuesday_after_345pm_returns_tuesday(self):
        result = self._run(2026, 5, 26, 15, 50)
        assert result.hour == 15
        assert result.minute == 30
        assert result.day == 26
        assert result.month == 5
        assert result.year == 2026

    def test_tuesday_before_345pm_returns_monday(self):
        result = self._run(2026, 5, 26, 14, 30)
        assert result.day == 25
        assert result.month == 5
        assert result.weekday() == 0

    def test_monday_before_345pm_skips_weekend_to_friday(self):
        result = self._run(2026, 5, 25, 10, 0)
        assert result.day == 22
        assert result.weekday() == 4

    def test_monday_after_345pm_returns_monday(self):
        result = self._run(2026, 5, 25, 15, 50)
        assert result.day == 25
        assert result.weekday() == 0

    def test_saturday_returns_friday(self):
        result = self._run(2026, 5, 30, 12, 0)
        assert result.day == 29
        assert result.weekday() == 4

    def test_sunday_returns_friday(self):
        result = self._run(2026, 5, 31, 12, 0)
        assert result.day == 29
        assert result.weekday() == 4

    def test_exactly_at_345pm_is_after_cutoff(self):
        result = self._run(2026, 5, 26, 15, 45)
        assert result.day == 26

    def test_one_minute_before_345pm_is_before_cutoff(self):
        result = self._run(2026, 5, 26, 15, 44)
        assert result.day == 25

    def test_return_hour_is_always_1530_ist(self):
        result = self._run(2026, 5, 26, 15, 50)
        assert result.hour == 15
        assert result.minute == 30
        assert result.second == 0
