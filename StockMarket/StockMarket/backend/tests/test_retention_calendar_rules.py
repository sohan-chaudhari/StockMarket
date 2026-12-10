"""Calendar retention steps with an existing target: keep_existing and rebuild_lower_if_complete (1D->1W, 1W->1M).

Real scratch Postgres (ON CONFLICT DO NOTHING is Postgres-only); skipped when no server is reachable.

1D->1W seed, three old weeks (Mon 2024-03-04 / 03-11 / 03-18), daily volume 100 on every weekday:
    week A  existing weekly volume 300 (LOWER than 500), all 5 days present  -> rebuilt from the dailies (volume 500)
    week B  existing weekly volume 300 (lower),          only 3 days present -> kept as it is (incomplete week)
    week C  existing weekly volume 900 (HIGHER),         all 5 days present  -> kept as it is
    week D  no existing weekly candle                                        -> created from the dailies (normal path)
The dailies of every old week are deleted afterwards; a week newer than the cutoff is never touched.
"""
import os
import unittest
from datetime import datetime, timedelta

import psycopg2
from dotenv import load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

load_dotenv()
DB_USER = os.getenv("DB_USER", "postgres")
DB_PASSWORD = os.getenv("DB_PASSWORD", "")
DB_HOST = os.getenv("DB_HOST", "localhost")
DB_PORT = os.getenv("DB_PORT", "5432")
SCRATCH = "stock_data_retention_cal_test"


def _admin():
    return psycopg2.connect(dbname="postgres", user=DB_USER, password=DB_PASSWORD, host=DB_HOST, port=DB_PORT)


def _pg_ok():
    try:
        _admin().close()
        return True
    except Exception:
        return False


@unittest.skipUnless(_pg_ok(), "no local Postgres server reachable")
class CalendarRuleTests(unittest.TestCase):
    A, B, C, D = datetime(2024, 3, 4), datetime(2024, 3, 11), datetime(2024, 3, 18), datetime(2024, 3, 25)
    NEWER = datetime(2024, 4, 8)
    CUTOFF = datetime(2024, 4, 1)

    def setUp(self):
        import models
        from resampler import CandleResampler
        from retention_service import RetentionService, RetentionRule
        self.models, self.Rule = models, RetentionRule
        conn = _admin(); conn.autocommit = True; cur = conn.cursor()
        cur.execute(f'DROP DATABASE IF EXISTS "{SCRATCH}"'); cur.execute(f'CREATE DATABASE "{SCRATCH}"')
        cur.close(); conn.close()
        self.engine = create_engine(f"postgresql+psycopg2://{DB_USER}:{DB_PASSWORD}@{DB_HOST}:{DB_PORT}/{SCRATCH}")
        models.Candle.__table__.create(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.svc = RetentionService(db_session_factory=self.Session, resample_svc=CandleResampler)
        self.db = self.Session()

    def tearDown(self):
        self.db.close(); self.engine.dispose()
        conn = _admin(); conn.autocommit = True; cur = conn.cursor()
        cur.execute(f'DROP DATABASE IF EXISTS "{SCRATCH}"'); cur.close(); conn.close()

    def _c(self, tf, ts, vol, price=100.0, src="YFINANCE"):
        return self.models.Candle(ticker="TST", timeframe=tf, timestamp=ts, open=price, high=price + 1, low=price - 1, close=price,
                                  volume=vol, is_completed=True, data_source=src)

    def _days(self, monday, n=5):
        return [self._c("1D", monday + timedelta(days=i), 100, 110.0) for i in range(n)]

    def _rule(self, **kw):
        return self.Rule(source_tf="1D", target_tf="1W", after_days=730, batch_size=100, **kw)

    def _weekly(self, monday):
        self.db.expire_all()
        return self.db.query(self.models.Candle).filter_by(ticker="TST", timeframe="1W", timestamp=monday).first()

    def _n(self, tf, lo, hi):
        return self.db.query(self.models.Candle).filter(self.models.Candle.ticker == "TST", self.models.Candle.timeframe == tf,
                                                        self.models.Candle.timestamp >= lo, self.models.Candle.timestamp < hi).count()

    def _seed_weeks(self):
        self.db.add_all(self._days(self.A) + self._days(self.B, 3) + self._days(self.C) + self._days(self.D) + self._days(self.NEWER))
        self.db.add_all([self._c("1W", self.A, 300, 90.0, "SD_AGG"), self._c("1W", self.B, 300, 90.0, "SD_AGG"),
                         self._c("1W", self.C, 900, 90.0, "SD_AGG")])
        self.db.commit()

    def test_default_rule_still_refuses_a_mismatching_existing_weekly_candle(self):
        self._seed_weeks()
        with self.assertRaisesRegex(ValueError, "Partial target detected"):
            self.svc._process_ticker(self.db, self._rule(), self.CUTOFF, "TST")
        self.db.rollback()
        self.assertEqual(self._n("1D", self.A, self.A + timedelta(days=7)), 5, "nothing deleted when the guard fires")

    def test_keep_existing_and_rebuild_lower_if_complete(self):
        self._seed_weeks()
        self.svc._process_ticker(self.db, self._rule(keep_existing=True, rebuild_lower_if_complete=True), self.CUTOFF, "TST")
        a, b, c, d = (self._weekly(w) for w in (self.A, self.B, self.C, self.D))
        self.assertEqual((a.volume, a.open, a.data_source), (500, 110.0, "RETENTION"), "complete week + lower existing -> rebuilt")
        self.assertEqual((b.volume, b.open, b.data_source), (300, 90.0, "SD_AGG"), "incomplete week -> existing kept")
        self.assertEqual((c.volume, c.open, c.data_source), (900, 90.0, "SD_AGG"), "higher existing -> kept")
        self.assertEqual(d.volume, 500, "no existing weekly -> created from the dailies")
        self.assertEqual(self.svc._rebuilt, {"TST": 1})
        for w in (self.A, self.B, self.C, self.D):
            self.assertEqual(self._n("1D", w, w + timedelta(days=7)), 0, "dailies of old weeks are compressed away")
        self.assertEqual(self._n("1D", self.NEWER, self.NEWER + timedelta(days=7)), 5, "week newer than the cutoff untouched")

    def test_keep_existing_alone_never_rewrites_a_candle(self):
        self._seed_weeks()
        self.svc._process_ticker(self.db, self._rule(keep_existing=True), self.CUTOFF, "TST")
        self.assertEqual(self._weekly(self.A).volume, 300)
        self.assertEqual(self.svc._rebuilt, {})
        self.assertEqual(self._n("1D", self.A, self.A + timedelta(days=7)), 0)

    def test_weekly_to_monthly_keeps_the_existing_monthly_candle(self):
        march = datetime(2021, 3, 1)
        self.db.add_all([self._c("1W", datetime(2021, 3, 29), 50, 100.0, "SD_AGG"),            # the one weekly row left in the month
                         self._c("1M", march, 2000, 95.0, "SD_AGG")])
        self.db.commit()
        rule = self.Rule(source_tf="1W", target_tf="1M", after_days=1825, batch_size=100, keep_existing=True)
        self.svc._process_ticker(self.db, rule, datetime(2021, 5, 1), "TST")
        self.db.expire_all()
        m = self.db.query(self.models.Candle).filter_by(ticker="TST", timeframe="1M", timestamp=march).one()
        self.assertEqual((m.volume, m.open), (2000, 95.0))
        self.assertEqual(self._n("1W", datetime(2021, 3, 1), datetime(2021, 4, 5)), 0)

    def test_policy_flags(self):
        r = {(x.source_tf, x.target_tf): x for x in self.svc.load_policy()}
        self.assertTrue(r[("1D", "1W")].keep_existing and r[("1D", "1W")].rebuild_lower_if_complete)
        self.assertTrue(r[("1W", "1M")].keep_existing and not r[("1W", "1M")].rebuild_lower_if_complete)
        for k in (("5m", "15m"), ("15m", "30m"), ("30m", "1h"), ("1h", "4h")):
            self.assertFalse(r[k].keep_existing, k)

    def test_week_completeness_helper(self):
        rows = [type("R", (), {"timestamp": self.A + timedelta(days=i)})() for i in range(5)]
        self.assertTrue(self.svc._week_is_complete(self.A, rows))
        self.assertFalse(self.svc._week_is_complete(self.A, rows[:4]))


if __name__ == "__main__":
    unittest.main()
