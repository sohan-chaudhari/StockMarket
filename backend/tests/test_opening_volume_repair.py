"""opening_volume_repair: fill a 09:15 5m bar stored with volume 0 from the
exchange's daily volume minus the day's other bars.

The SQL is PostgreSQL-only (FILTER, = ANY(array)), so the database tests SKIP
unless TEST_DATABASE_URL is set. They run in a throwaway schema that is dropped
afterwards; nothing outside it is touched.
"""
import os
import uuid
from datetime import date, datetime, timedelta

import pytest

import opening_volume_repair as ovr

D = date(2026, 12, 10)


def test_recent_session_dates_excludes_today_until_close():
    today = date(2026, 12, 14)
    assert ovr.recent_session_dates(today, include_today=False, days_back=3) == [
        date(2026, 12, 13), date(2026, 12, 12), date(2026, 12, 11)]
    assert ovr.recent_session_dates(today, include_today=True, days_back=2) == [
        date(2026, 12, 14), date(2026, 12, 13)]


def _url():
    return os.environ.get("TEST_DATABASE_URL") or ""


@pytest.mark.skipif(not _url(), reason="TEST_DATABASE_URL not set")
class TestRepairOnPostgres:
    @pytest.fixture(autouse=True)
    def _schema(self):
        from sqlalchemy import create_engine, event, text
        from sqlalchemy.orm import sessionmaker

        self.schema = "test_ovr_" + uuid.uuid4().hex[:10]
        self.engine = create_engine(_url())

        @event.listens_for(self.engine, "connect")
        def _search_path(dbapi_conn, _rec):
            cur = dbapi_conn.cursor()
            cur.execute(f"SET search_path TO {self.schema}")
            cur.close()

        with self.engine.begin() as c:
            c.execute(text(f"CREATE SCHEMA {self.schema}"))
            c.execute(text(f"""
                CREATE TABLE {self.schema}.candles (
                    id serial PRIMARY KEY, ticker varchar NOT NULL, timeframe varchar(5) NOT NULL,
                    timestamp timestamp NOT NULL, volume bigint, data_source varchar(10))"""))
        self.factory = sessionmaker(bind=self.engine)
        yield
        with self.engine.begin() as c:
            c.execute(text(f"DROP SCHEMA {self.schema} CASCADE"))
        self.engine.dispose()

    def _day(self, ticker, open_vol=0, other_vol=100, bars=75, daily=8000, daily_src="NSE_BHAV"):
        from sqlalchemy import text
        start = datetime.combine(D, datetime.min.time()).replace(hour=9, minute=15)
        rows = [{"t": ticker, "tf": "5m", "ts": start + timedelta(minutes=5 * i),
                 "v": open_vol if i == 0 else other_vol, "s": "YFINANCE"} for i in range(bars)]
        if daily is not None:
            rows.append({"t": ticker, "tf": "1D", "ts": datetime.combine(D, datetime.min.time()),
                         "v": daily, "s": daily_src})
        with self.engine.begin() as c:
            c.execute(text("INSERT INTO candles (ticker, timeframe, timestamp, volume, data_source) "
                           "VALUES (:t, :tf, :ts, :v, :s)"), rows)

    def _open_vol(self, ticker):
        from sqlalchemy import text
        with self.engine.connect() as c:
            return c.execute(text("SELECT volume FROM candles WHERE ticker=:t AND timeframe='5m' "
                                  "AND timestamp::time='09:15'"), {"t": ticker}).scalar()

    def test_fills_zero_opening_bar_from_exchange_daily(self):
        self._day("A")                                   # 74 x 100 = 7400 in the other bars
        r = ovr.repair_dates([D], session_factory=self.factory)
        assert r["ok"] and r["bars"] == 1 and r["volume"] == 600
        assert self._open_vol("A") == 600

    def test_angelone_daily_is_trusted_too(self):
        self._day("B", daily_src="ANGELONE")
        ovr.repair_dates([D], session_factory=self.factory)
        assert self._open_vol("B") == 600

    @pytest.mark.parametrize("src", ["5M_AGG", "BACKFILL", "YFINANCE"])
    def test_derived_daily_is_never_used(self, src):
        self._day("C", daily_src=src)
        assert ovr.repair_dates([D], session_factory=self.factory)["bars"] == 0
        assert self._open_vol("C") == 0

    def test_nonzero_opening_bar_is_never_overwritten(self):
        self._day("D", open_vol=250)
        assert ovr.repair_dates([D], session_factory=self.factory)["bars"] == 0
        assert self._open_vol("D") == 250

    def test_thin_day_is_skipped(self):
        self._day("E", bars=59, daily=6000)              # 58 x 100 = 5800 -> would be 200
        assert ovr.repair_dates([D], session_factory=self.factory)["bars"] == 0
        assert self._open_vol("E") == 0

    def test_sixty_bars_is_enough(self):
        self._day("F", bars=60, daily=6000)              # 59 x 100 = 5900 -> 100
        ovr.repair_dates([D], session_factory=self.factory)
        assert self._open_vol("F") == 100

    @pytest.mark.parametrize("daily", [7400, 7000])     # difference 0 / negative
    def test_no_positive_difference_is_skipped(self, daily):
        self._day("G", daily=daily)
        assert ovr.repair_dates([D], session_factory=self.factory)["bars"] == 0

    def test_implausibly_large_difference_is_skipped(self):
        self._day("H", daily=20_000)                     # 12,600 of 20,000 = 63% > 50%
        assert ovr.repair_dates([D], session_factory=self.factory)["bars"] == 0
        assert self._open_vol("H") == 0

    def test_no_daily_row_is_skipped(self):
        self._day("I", daily=None)
        assert ovr.repair_dates([D], session_factory=self.factory)["bars"] == 0

    def test_second_run_changes_nothing(self):
        self._day("J")
        assert ovr.repair_dates([D], session_factory=self.factory)["bars"] == 1
        assert ovr.repair_dates([D], session_factory=self.factory)["bars"] == 0
        assert self._open_vol("J") == 600

    def test_dry_run_rolls_back(self):
        self._day("K")
        r = ovr.repair_dates([D], session_factory=self.factory, dry_run=True)
        assert r["bars"] == 1 and r["dry_run"]
        assert self._open_vol("K") == 0

    def test_other_dates_are_untouched(self):
        self._day("L")
        assert ovr.repair_dates([D + timedelta(days=1)], session_factory=self.factory)["bars"] == 0
        assert self._open_vol("L") == 0
