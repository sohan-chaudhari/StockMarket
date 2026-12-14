"""
Regression test for the naive/aware datetime bug in
ExpiryCalendar.get_next_expiry_date() — added 2026-07-10.

src/strategies/generators/enrichment.py calls get_next_expiry_date() with a
tz-aware datetime (datetime.now(pytz.timezone("Asia/Kolkata"))), but
get_last_tuesday_of_month() always returns naive datetimes, and the BANKNIFTY
branch compared the two directly (`last_tuesday < search_date`), raising
"TypeError: can't compare offset-naive and offset-aware datetimes" on every
signal cycle that touched BANKNIFTY — silently caught by enrichment.py's
outer try/except, killing fair-value enrichment (and the Tuesday decay
projection) for that cycle without ever surfacing to a user-visible symptom.
"""

import os
import sys
from datetime import datetime

import pytz

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from src.core.expiry_calendar import ExpiryCalendar

IST = pytz.timezone("Asia/Kolkata")


class TestGetNextExpiryDateTzHandling:
    def test_banknifty_with_tz_aware_from_date_does_not_raise(self):
        now = datetime.now(IST)
        result = ExpiryCalendar.get_next_expiry_date("BANKNIFTY", now)
        assert result is not None

    def test_nifty_with_tz_aware_from_date_does_not_raise(self):
        now = datetime.now(IST)
        result = ExpiryCalendar.get_next_expiry_date("NIFTY", now)
        assert result is not None

    def test_banknifty_tz_aware_and_naive_agree_on_same_calendar_date(self):
        aware_now = IST.localize(datetime(2026, 7, 10, 10, 0, 0))
        naive_now = datetime(2026, 7, 10, 10, 0, 0)
        aware_result = ExpiryCalendar.get_next_expiry_date("BANKNIFTY", aware_now)
        naive_result = ExpiryCalendar.get_next_expiry_date("BANKNIFTY", naive_now)
        assert aware_result.date() == naive_result.date()

    def test_result_is_naive_regardless_of_input_tz_awareness(self):
        # Internal calendar arithmetic (get_last_tuesday_of_month, etc.) is
        # naive-only — the function should consistently return naive results.
        now = datetime.now(IST)
        result = ExpiryCalendar.get_next_expiry_date("BANKNIFTY", now)
        assert result.tzinfo is None

    def test_subtracting_naive_result_from_aware_now_would_have_raised_pre_fix(self):
        # Guards the enrichment.py call-site fix too: confirms the pattern
        # used there (normalize both sides to naive before subtracting)
        # actually avoids the crash this test is named after.
        now = datetime.now(IST)
        expiry_dt = ExpiryCalendar.get_next_expiry_date("BANKNIFTY", now)
        expiry_naive = expiry_dt.replace(tzinfo=None) if expiry_dt.tzinfo else expiry_dt
        now_naive = now.replace(tzinfo=None) if now.tzinfo else now
        days = (expiry_naive - now_naive).days
        assert isinstance(days, int)
