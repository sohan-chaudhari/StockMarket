"""Broken daily ATM-IV readings are dropped; normal ones kept."""
from datetime import date, timedelta

from src.strategies.iv_clean import clean_iv_rows


def _rows(vals, start=date(2026, 12, 1)):
    out, d = [], start
    for v in vals:
        while d.weekday() >= 5:
            d += timedelta(days=1)
        out.append({"trade_date": d, "atm_iv": v})
        d += timedelta(days=1)
    return out


def test_drops_spikes_down_and_up_keeps_normal():
    rows = _rows([15.2, 7.78, 19.88, 13.6, 14.4, 2.19, 16.7, 12.9, 13.4])
    kept = [r["atm_iv"] for r in clean_iv_rows(rows)]
    assert 2.19 not in kept and 7.78 not in kept
    assert kept == [15.2, 19.88, 13.6, 14.4, 16.7, 12.9, 13.4]


def test_weekend_rows_dropped_and_order_oldest_first():
    rows = [{"trade_date": date(2026, 12, 12), "atm_iv": 12.6},   # Saturday copy
            {"trade_date": date(2026, 12, 11), "atm_iv": 12.6},
            {"trade_date": date(2026, 12, 10), "atm_iv": 13.4}]
    kept = clean_iv_rows(rows)
    assert [str(r["trade_date"]) for r in kept] == ["2026-12-10", "2026-12-11"]


def test_none_and_zero_ignored():
    assert clean_iv_rows([{"trade_date": "2026-12-10", "atm_iv": None},
                          {"trade_date": "2026-12-10", "atm_iv": 0}]) == []
