"""Option-candle window sizing: never ask a weekly contract for a year.

A contract exists only from its listing to its expiry. Requesting 90 (or 365)
days of history for a weekly that expires in five days is almost entirely empty
range, and it spends the account-wide provider quota for nothing.
"""

from datetime import date

import option_candles as oc

TODAY = date(2026, 11, 4)


def test_a_weekly_contract_is_not_asked_for_90_days():
    # expires in 5 days -> life + 45, not the 90 the client asked for
    assert oc.bounded_window_days(90, date(2026, 11, 9), TODAY) == 50


def test_a_monthly_contract_gets_its_own_life_plus_lead():
    assert oc.bounded_window_days(90, date(2026, 12, 4), TODAY) == 75


def test_a_far_dated_contract_can_still_use_the_full_year():
    assert oc.bounded_window_days(365, date(2027, 12, 9), TODAY) == 365


def test_an_expiry_today_keeps_the_requested_window():
    assert oc.bounded_window_days(5, date(2026, 11, 4), TODAY) == 5


def test_an_already_expired_contract_never_asks_for_less_than_one_day():
    assert oc.bounded_window_days(90, date(2026, 10, 1), TODAY) >= 1


def test_the_stored_window_is_never_shorter_than_a_day():
    assert oc.bounded_window_days(1, date(2026, 11, 4), TODAY) == 1
