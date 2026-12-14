"""
NSE Expiry Calendar — Options Expiry Tracker

Handles:
1. Weekly expiry dates for NIFTY, FINNIFTY
2. Monthly expiry dates for BANKNIFTY (last Tuesday of the month)
3. NSE holiday adjustments
4. Expiry-today detection per index
5. Next expiry date calculation

Expiry schedule (post SEBI one-weekly-expiry-per-exchange rule):
- NIFTY: Every Tuesday (weekly)
- BANKNIFTY: Last Tuesday of the month (monthly)
- FINNIFTY: Every Tuesday (weekly)
"""

import logging
from datetime import datetime, timedelta

logger = logging.getLogger(__name__)


class ExpiryCalendar:
    """
    Determines expiry dates for NSE indices.
    Handles holidays and adjusts to next trading day if needed.
    """

    # NSE holidays (2026) - add more as needed
    NSE_HOLIDAYS_2026 = {
        # Format: (month, day)
        (3, 29),  # Holi holiday (Sunday) - sometimes Monday is off
        (4, 10),  # Good Friday
        (4, 17),  # Ram Navami
        (8, 15),  # Independence Day
        (8, 19),  # Janmashtami
        (9, 28),  # Dussehra
        (10, 2),  # Gandhi Jayanti
        (10, 24),  # Diwali
        (10, 25),  # Diwali (Monday)
        (11, 1),  # Diwali week
        (11, 11),  # Diwali week
        (12, 25),  # Christmas
    }

    @staticmethod
    def is_nse_holiday(date: datetime) -> bool:
        """Check if date is NSE holiday or weekend"""
        # Weekends (Saturday=5, Sunday=6)
        if date.weekday() >= 5:
            return True

        # NSE holidays
        if (date.month, date.day) in ExpiryCalendar.NSE_HOLIDAYS_2026:
            return True

        return False

    @staticmethod
    def get_next_trading_day(date: datetime) -> datetime:
        """Get next trading day (skip holidays and weekends)"""
        next_day = date + timedelta(days=1)
        while ExpiryCalendar.is_nse_holiday(next_day):
            next_day += timedelta(days=1)
        return next_day

    @staticmethod
    def get_last_tuesday_of_month(year: int, month: int) -> datetime:
        """Get the last Tuesday of a given month."""
        if month == 12:
            last_day = datetime(year, 12, 31)
        else:
            last_day = datetime(year, month + 1, 1) - timedelta(days=1)
        days_back = (last_day.weekday() - 1) % 7
        return last_day - timedelta(days=days_back)

    @staticmethod
    def get_next_expiry_date(index_name: str, from_date: datetime = None) -> datetime:
        """
        Get the next expiry date for the given index.

        Args:
            index_name: 'NIFTY', 'BANKNIFTY', or 'FINNIFTY'
            from_date: Calculate from this date (default: today)

        Returns:
            Next expiry datetime (15:30 IST)
        """
        if from_date is None:
            from_date = datetime.now()
        elif from_date.tzinfo is not None:
            # get_last_tuesday_of_month() below always returns naive datetimes,
            # so a tz-aware from_date (e.g. datetime.now(IST) from callers that
            # track real-world instants) would crash comparing naive vs aware
            # a few lines down. Every caller only cares about the NSE-local
            # calendar date/time here, not a real tz-aware instant, so normalize.
            from_date = from_date.replace(tzinfo=None)

        # Normalize to start of day
        search_date = from_date.replace(hour=0, minute=0, second=0, microsecond=0)

        # Monthly expiry for BANKNIFTY (last Tuesday of the month)
        if index_name == "BANKNIFTY":
            last_tuesday = ExpiryCalendar.get_last_tuesday_of_month(
                search_date.year, search_date.month
            )
            # If last Tuesday already passed (or is today but past expiry time),
            # move to next month
            if last_tuesday < search_date or (
                last_tuesday == search_date
                and from_date.hour > 15
            ):
                if search_date.month == 12:
                    last_tuesday = ExpiryCalendar.get_last_tuesday_of_month(
                        search_date.year + 1, 1
                    )
                else:
                    last_tuesday = ExpiryCalendar.get_last_tuesday_of_month(
                        search_date.year, search_date.month + 1
                    )
            # Handle holidays
            while ExpiryCalendar.is_nse_holiday(last_tuesday):
                last_tuesday -= timedelta(days=1)
                while ExpiryCalendar.is_nse_holiday(last_tuesday):
                    last_tuesday -= timedelta(days=1)
            return last_tuesday.replace(hour=15, minute=30, second=0)

        # Weekly expiry for NIFTY, FINNIFTY: Every Tuesday
        current_weekday = search_date.weekday()  # 0=Monday, 1=Tuesday, 6=Sunday

        if current_weekday == 1:  # Today is Tuesday
            if not ExpiryCalendar.is_nse_holiday(search_date):
                return search_date.replace(hour=15, minute=30, second=0)
            else:
                days_ahead = 7
        else:
            days_ahead = (1 - current_weekday) % 7
            if days_ahead == 0:
                days_ahead = 7

        expiry_candidate = search_date + timedelta(days=days_ahead)
        while ExpiryCalendar.is_nse_holiday(expiry_candidate):
            expiry_candidate += timedelta(days=1)

        return expiry_candidate.replace(hour=15, minute=30, second=0)

    @staticmethod
    def is_expiry_today(index_name: str, current_date: datetime = None) -> bool:
        """
        Check if today is expiry day for the given index.

        Args:
            index_name: 'NIFTY', 'BANKNIFTY', or 'FINNIFTY'
            current_date: Check for this date (default: today)

        Returns:
            True if today is expiry, False otherwise
        """
        if current_date is None:
            current_date = datetime.now()

        # Normalize to start of day
        today = current_date.replace(hour=0, minute=0, second=0, microsecond=0)

        if index_name == "BANKNIFTY":
            # Check if today is the last Tuesday of the month
            last_tue = ExpiryCalendar.get_last_tuesday_of_month(today.year, today.month)
            if today == last_tue and not ExpiryCalendar.is_nse_holiday(today):
                logger.info(f"✅ {index_name} expiry today: {today.strftime('%A, %B %d, %Y')}")
                return True
        else:
            # Weekly expiry: every Tuesday
            if today.weekday() == 1 and not ExpiryCalendar.is_nse_holiday(today):
                logger.info(f"✅ {index_name} expiry today: {today.strftime('%A, %B %d, %Y')}")
                return True

        logger.debug(f"❌ Not {index_name} expiry today: {today.strftime('%A, %B %d, %Y')}")
        return False

    @staticmethod
    def days_to_expiry(index_name: str, current_date: datetime = None) -> float:
        """
        Calculate days remaining until next expiry.

        Args:
            index_name: 'NIFTY', 'BANKNIFTY', or 'FINNIFTY'
            current_date: Calculate from this time (default: now)

        Returns:
            Days as float (can be fractional)
        """
        if current_date is None:
            current_date = datetime.now()

        next_exp = ExpiryCalendar.get_next_expiry_date(index_name, current_date)
        remaining_seconds = (next_exp - current_date).total_seconds()

        if remaining_seconds <= 0:
            return 0.0

        return remaining_seconds / 86400  # Convert seconds to days

    @staticmethod
    def get_expiry_status_message(index_name: str, current_date: datetime = None) -> str:
        """
        Get user-friendly expiry status message.

        Returns:
            Message like: "ACTIVE - Expiry Today" or "Available on Monday, Mar 31"
        """
        if current_date is None:
            current_date = datetime.now()

        if ExpiryCalendar.is_expiry_today(index_name, current_date):
            return "🟢 ACTIVE — Expiry Today"

        next_exp = ExpiryCalendar.get_next_expiry_date(index_name, current_date)
        exp_date_str = next_exp.strftime("%A, %b %d")
        return f"⭕ Available on {exp_date_str}"


# Quick test
if __name__ == "__main__":
    logging.basicConfig(level=logging.DEBUG)

    # Test: Mar 31, 2026 is Tuesday (expiry day)
    test_date = datetime(2026, 3, 31, 10, 34)

    print(f"\n{'=' * 60}")
    print(f"Test Date: {test_date.strftime('%A, %B %d, %Y at %H:%M IST')}")
    print(f"{'=' * 60}")

    for index in ["NIFTY", "BANKNIFTY", "FINNIFTY"]:
        is_today = ExpiryCalendar.is_expiry_today(index, test_date)
        dte = ExpiryCalendar.days_to_expiry(index, test_date)
        next_exp = ExpiryCalendar.get_next_expiry_date(index, test_date)
        status = ExpiryCalendar.get_expiry_status_message(index, test_date)

        print(f"\n{index}:")
        print(f"  Is expiry today? {is_today}")
        print(f"  Days to expiry: {dte:.2f}")
        print(f"  Next expiry: {next_exp.strftime('%A, %B %d, %Y at %H:%M')}")
        print(f"  Status: {status}")
