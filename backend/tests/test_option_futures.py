"""Near-month index futures contract selection."""
from datetime import date

from option_futures import near_month_contract

ROWS = [
    {"symbol": "NIFTY30DEC26FUT", "token": "2", "exch_seg": "NFO"},
    {"symbol": "NIFTY29DEC26FUT", "token": "1", "exch_seg": "NFO"},   # nearer
    {"symbol": "NIFTY27JAN27FUT", "token": "3", "exch_seg": "NFO"},
    {"symbol": "NIFTY24NOV26FUT", "token": "0", "exch_seg": "NFO"},   # expired
    {"symbol": "NIFTYNXT5029DEC26FUT", "token": "9", "exch_seg": "NFO"},  # other index
    {"symbol": "NIFTY29DEC2626000CE", "token": "8", "exch_seg": "NFO"},  # option
    {"symbol": "NIFTY29DEC26FUT", "token": "7", "exch_seg": "BFO"},
]


def test_picks_nearest_unexpired_nifty_future():
    c = near_month_contract("NIFTY", ROWS, date(2026, 12, 14))
    assert c["token"] == "1" and c["expiry"] == date(2026, 12, 29)


def test_expiry_day_still_counts_and_next_after():
    assert near_month_contract("NIFTY", ROWS, date(2026, 12, 29))["token"] == "1"
    assert near_month_contract("NIFTY", ROWS, date(2026, 12, 31))["token"] == "3"


def test_other_index_not_matched():
    assert near_month_contract("BANKNIFTY", ROWS, date(2026, 12, 14)) is None
