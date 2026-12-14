import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.expiry_calendar_analytics import (
    get_upcoming_expiries, get_holiday_calendar, DEFAULT_SYMBOLS, MAX_COUNT,
)
from src.core.expiry_calendar import ExpiryCalendar

# Friday, 2026-07-03, 10:00 — a fixed, deterministic reference date.
REF_DATE = datetime(2026, 7, 3, 10, 0)


def test_get_upcoming_expiries_returns_requested_count():
    expiries = get_upcoming_expiries(["NIFTY"], count=6, from_date=REF_DATE)
    assert len(expiries["NIFTY"]) == 6


def test_get_upcoming_expiries_dates_strictly_increasing():
    expiries = get_upcoming_expiries(["NIFTY"], count=6, from_date=REF_DATE)
    dates = [datetime.strptime(e["date"], "%Y-%m-%d") for e in expiries["NIFTY"]]
    for i in range(1, len(dates)):
        assert dates[i] > dates[i - 1]


def test_get_upcoming_expiries_land_on_tuesday_unless_holiday_shift():
    expiries = get_upcoming_expiries(["NIFTY"], count=6, from_date=REF_DATE)
    for e in expiries["NIFTY"]:
        d = datetime.strptime(e["date"], "%Y-%m-%d")
        if d.weekday() == 1:
            continue  # landed on Tuesday, as expected in the common case

        # Not a Tuesday: only acceptable if a holiday pushed it forward.
        # The landing day itself must be a valid (non-holiday) trading day,
        # and walking backward from it to the preceding Tuesday must cross
        # at least one NSE holiday that explains the shift.
        assert not ExpiryCalendar.is_nse_holiday(d)

        back = d
        while back.weekday() != 1:
            back = datetime.fromordinal(back.toordinal() - 1)

        holiday_in_range = any(
            ExpiryCalendar.is_nse_holiday(datetime.fromordinal(o))
            for o in range(back.toordinal(), d.toordinal() + 1)
        )
        assert holiday_in_range


def test_get_upcoming_expiries_days_to_expiry_non_negative_and_increasing():
    expiries = get_upcoming_expiries(["NIFTY"], count=6, from_date=REF_DATE)
    dtes = [e["days_to_expiry"] for e in expiries["NIFTY"]]
    for v in dtes:
        assert v >= 0
    # Later expiries in the list are further in the future, so DTE increases.
    for i in range(1, len(dtes)):
        assert dtes[i] > dtes[i - 1]


def test_get_upcoming_expiries_defaults_to_all_three_indices():
    expiries = get_upcoming_expiries(from_date=REF_DATE)
    assert set(expiries.keys()) == set(DEFAULT_SYMBOLS)
    assert set(expiries.keys()) == {"NIFTY", "BANKNIFTY", "FINNIFTY"}


def test_get_upcoming_expiries_count_cap_does_not_crash():
    expiries = get_upcoming_expiries(["NIFTY"], count=999, from_date=REF_DATE)
    assert len(expiries["NIFTY"]) == MAX_COUNT


def test_get_upcoming_expiries_is_today_flag():
    # REF_DATE is Friday 2026-07-03; the next Tuesday expiry (2026-07-07)
    # should NOT be "today" relative to REF_DATE.
    expiries = get_upcoming_expiries(["NIFTY"], count=1, from_date=REF_DATE)
    assert expiries["NIFTY"][0]["is_today"] is False

    # Use an actual expiry Tuesday as the reference date instead.
    tuesday_ref = ExpiryCalendar.get_next_expiry_date("NIFTY", REF_DATE)
    expiries_today = get_upcoming_expiries(["NIFTY"], count=1, from_date=tuesday_ref)
    assert expiries_today["NIFTY"][0]["is_today"] is True


def test_get_holiday_calendar_sorted_and_non_empty():
    holidays = get_holiday_calendar(2026)
    assert len(holidays) > 0
    dates = [h["date"] for h in holidays]
    assert dates == sorted(dates)


def test_get_holiday_calendar_entries_match_month_day():
    holidays = get_holiday_calendar(2026)
    for h in holidays:
        assert h["date"] == f"2026-{h['month']:02d}-{h['day']:02d}"
        assert (h["month"], h["day"]) in ExpiryCalendar.NSE_HOLIDAYS_2026


def test_get_holiday_calendar_unsupported_year_falls_back_to_2026():
    holidays_2026 = get_holiday_calendar(2026)
    holidays_other = get_holiday_calendar(2099)
    assert holidays_other == holidays_2026
