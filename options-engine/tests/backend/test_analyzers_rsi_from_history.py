"""
Tests for src/strategies/analyzers/rsi_from_history.py — added 2026-07-10.

The unit tests below use a fake db_manager (no live DB needed, run anywhere).
A separate live smoke test (skipped unless RUN_LIVE_DB_TESTS=1 is set) checks
the real intraday_candles_5m table end-to-end.
"""

import os
import sys
from datetime import datetime, timedelta
from unittest.mock import MagicMock

import pandas as pd
import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from src.strategies.analyzers.rsi_from_history import (
    compute_daily_rsi,
    compute_intraday_rsi,
    TICKER_ID_BY_SYMBOL,
)


def _fake_db(rows):
    db = MagicMock()
    db.execute_query.return_value = rows
    return db


def _rising_price_rows(n, start=100.0, step=1.0, days=1):
    base = datetime(2026, 1, 1, 9, 15)
    rows = []
    for i in range(n):
        rows.append({"time": base + timedelta(minutes=5 * i), "close": start + i * step})
    return rows


class TestTickerIdMapping:
    def test_nifty_is_1_banknifty_is_2(self):
        assert TICKER_ID_BY_SYMBOL["NIFTY"] == 1
        assert TICKER_ID_BY_SYMBOL["BANKNIFTY"] == 2


class TestIntradayRsi:
    def test_strongly_rising_series_gives_high_rsi(self):
        # execute_query returns DESC order (newest first) per the real query —
        # rows list must be reversed relative to chronological rise.
        rows = list(reversed(_rising_price_rows(60)))
        db = _fake_db(rows)
        rsi = compute_intraday_rsi(db, "NIFTY")
        assert rsi > 70  # all gains, no losses -> RSI approaches 100

    def test_unknown_symbol_returns_neutral(self):
        db = _fake_db([])
        assert compute_intraday_rsi(db, "FINNIFTY") == 50.0

    def test_no_rows_returns_neutral(self):
        db = _fake_db([])
        assert compute_intraday_rsi(db, "NIFTY") == 50.0

    def test_db_none_returns_neutral(self):
        assert compute_intraday_rsi(None, "NIFTY") == 50.0

    def test_query_exception_returns_neutral_not_raise(self):
        db = MagicMock()
        db.execute_query.side_effect = RuntimeError("db down")
        assert compute_intraday_rsi(db, "NIFTY") == 50.0


class TestDailyRsi:
    def test_resamples_to_daily_and_computes_rsi(self):
        # 5 days of steadily rising 5-min bars -> daily closes should also rise
        rows = []
        base_date = datetime(2026, 1, 1, 9, 15)
        price = 100.0
        for day in range(20):
            day_start = base_date + timedelta(days=day)
            for bar in range(20):
                rows.append({"time": day_start + timedelta(minutes=5 * bar), "close": price})
                price += 0.5
        db = _fake_db(list(reversed(rows)))
        rsi = compute_daily_rsi(db, "NIFTY", lookback_days=20)
        assert rsi > 70

    def test_insufficient_daily_bars_returns_neutral(self):
        rows = list(reversed(_rising_price_rows(10)))  # < period+1 days worth
        db = _fake_db(rows)
        assert compute_daily_rsi(db, "NIFTY", period=14) == 50.0


@pytest.mark.skipif(
    os.environ.get("RUN_LIVE_DB_TESTS") != "1",
    reason="live DB smoke test — set RUN_LIVE_DB_TESTS=1 to run",
)
class TestLiveDatabaseSmoke:
    def test_real_intraday_and_daily_rsi_are_sane(self):
        from src.database.db_manager import DatabaseManager
        db = DatabaseManager()
        for symbol in ("NIFTY", "BANKNIFTY"):
            rsi = compute_intraday_rsi(db, symbol)
            daily = compute_daily_rsi(db, symbol)
            assert 0 <= rsi <= 100
            assert 0 <= daily <= 100
