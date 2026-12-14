"""
F&O Expiry Calendar analytics — upcoming weekly expiries for NIFTY,
BANKNIFTY, FINNIFTY with days-to-expiry countdowns, plus the NSE holiday
list for display. Pure computation over src/core/expiry_calendar.py's
ExpiryCalendar (no DB, no network, no Flask) — matches Sensibull's "F&O
expiry calendar" feature.
"""

from datetime import datetime, timedelta

from src.core.expiry_calendar import ExpiryCalendar

DEFAULT_SYMBOLS = ["NIFTY", "BANKNIFTY", "FINNIFTY"]
MAX_COUNT = 12

WEEKDAY_NAMES = [
    "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
]


def get_upcoming_expiries(symbols: list[str] = None, count: int = 6, from_date: datetime = None) -> dict:
    """For each symbol (default NIFTY/BANKNIFTY/FINNIFTY), compute the next
    `count` weekly expiry dates by repeatedly calling
    ExpiryCalendar.get_next_expiry_date, advancing from_date past each found
    expiry so the same date isn't returned twice.

    Returns:
        {
          "NIFTY": [{"date": "2026-07-07", "weekday": "Tuesday",
                      "days_to_expiry": 4.2, "is_today": False}, ...],
          "BANKNIFTY": [...],
          "FINNIFTY": [...],
        }
    """
    if not symbols:
        symbols = DEFAULT_SYMBOLS
    if from_date is None:
        from_date = datetime.now()

    count = max(1, min(count, MAX_COUNT))

    result = {}
    for symbol in symbols:
        expiries = []
        search_from = from_date
        for _ in range(count):
            next_exp = ExpiryCalendar.get_next_expiry_date(symbol, search_from)
            # Countdown is always measured from the caller's reference time
            # (from_date) to this specific expiry — ExpiryCalendar.days_to_expiry
            # only computes the *next* expiry from its current_date arg, which
            # isn't what we want for the 2nd..Nth entries, so compute inline.
            remaining_seconds = (next_exp - from_date).total_seconds()
            dte = max(remaining_seconds / 86400, 0.0)

            expiries.append({
                "date": next_exp.strftime("%Y-%m-%d"),
                "weekday": WEEKDAY_NAMES[next_exp.weekday()],
                "days_to_expiry": round(dte, 2),
                "is_today": next_exp.date() == from_date.date(),
            })

            # Advance past this expiry before computing the next one, or
            # get_next_expiry_date will keep returning the same date.
            search_from = next_exp + timedelta(days=1)

        result[symbol] = expiries

    return result


def get_holiday_calendar(year: int = 2026) -> list[dict]:
    """Return ExpiryCalendar.NSE_HOLIDAYS_2026 as a sorted list of
    [{"date": "2026-08-15", "month": 8, "day": 15}, ...] for display.

    Only 2026 holiday data exists in the underlying ExpiryCalendar today;
    a different `year` still returns the 2026 set rather than crashing,
    since that's the only data available.
    """
    holidays = sorted(ExpiryCalendar.NSE_HOLIDAYS_2026)
    return [
        {"date": f"2026-{month:02d}-{day:02d}", "month": month, "day": day}
        for month, day in holidays
    ]
