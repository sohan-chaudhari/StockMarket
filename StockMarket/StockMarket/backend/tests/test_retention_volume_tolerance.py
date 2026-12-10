"""RetentionService volume tolerance (RetentionRule.volume_tolerance), exercised against a REAL scratch Postgres database
(the delete path is what matters, and it uses Postgres-only INSERT ... ON CONFLICT). Skipped when no server is reachable.

Setup: one ticker, 5m candles for two sessions OLDER than the cutoff and one session NEWER than it (the sessions that must stay).
Existing 15m ("target") candles are planted per bucket in each situation:
    09:15 no target            -> inserted, its 5m rows deleted
    09:30 target identical     -> kept, its 5m rows deleted
    09:45 target within 1%     -> kept untouched, its 5m rows deleted          (tolerance only)
    10:00 target 5% off        -> kept untouched, its 5m rows KEPT for review  (tolerance only)
Without a tolerance the original exact guard must still raise and delete nothing.
"""
import os
import unittest
from datetime import datetime, timedelta

import psycopg2
from dotenv import load_dotenv
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

load_dotenv()

DB_USER = os.getenv("DB_USER", "postgres")
DB_PASSWORD = os.getenv("DB_PASSWORD", "")
DB_HOST = os.getenv("DB_HOST", "localhost")
DB_PORT = os.getenv("DB_PORT", "5432")
SCRATCH = "stock_data_retention_tol_test"


def _admin():
    return psycopg2.connect(dbname="postgres", user=DB_USER, password=DB_PASSWORD, host=DB_HOST, port=DB_PORT)


def _pg_ok():
    try:
        _admin().close()
        return True
    except Exception:
        return False


@unittest.skipUnless(_pg_ok(), "no local Postgres server reachable")
class RetentionToleranceTests(unittest.TestCase):
    OLD1 = datetime(2026, 9, 8)      # older than the cutoff
    OLD2 = datetime(2026, 9, 9)
    NEW = datetime(2026, 9, 10)      # the cutoff day itself and later must stay untouched
    CUTOFF = datetime(2026, 9, 10)

    def setUp(self):
        import models
        from resampler import CandleResampler
        from retention_service import RetentionService, RetentionRule
        self.models, self.Rule = models, RetentionRule
        conn = _admin()
        conn.autocommit = True
        cur = conn.cursor()
        cur.execute(f'DROP DATABASE IF EXISTS "{SCRATCH}"')
        cur.execute(f'CREATE DATABASE "{SCRATCH}"')
        cur.close()
        conn.close()
        self.engine = create_engine(f"postgresql+psycopg2://{DB_USER}:{DB_PASSWORD}@{DB_HOST}:{DB_PORT}/{SCRATCH}")
        models.Candle.__table__.create(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.svc = RetentionService(db_session_factory=self.Session, resample_svc=CandleResampler)
        self.db = self.Session()
        self._seed()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()
        conn = _admin()
        conn.autocommit = True
        cur = conn.cursor()
        cur.execute(f'DROP DATABASE IF EXISTS "{SCRATCH}"')
        cur.close()
        conn.close()

    # ---------------------------------------------------------------- helpers
    def _five(self, day, minutes_from_open, vol):
        ts = day.replace(hour=9, minute=15) + timedelta(minutes=minutes_from_open)
        return self.models.Candle(ticker="TST", timeframe="5m", timestamp=ts, open=100, high=101, low=99, close=100,
                                  volume=vol, is_completed=True, data_source="YFINANCE")

    def _seed(self):
        """Two OLD sessions of 5m bars (09:15..10:10, 12 bars of volume 100 each = 4 fifteen-minute buckets) and one NEW session."""
        for day in (self.OLD1, self.OLD2, self.NEW):
            for i in range(12):
                self.db.add(self._five(day, i * 5, 100))
        # planted 15m targets on OLD1 only (OLD2 has none, so it is converted fresh)
        t = self.OLD1.replace(hour=9, minute=15)
        def tgt(minute_offset, vol):
            return self.models.Candle(ticker="TST", timeframe="15m", timestamp=t + timedelta(minutes=minute_offset), open=100, high=101,
                                      low=99, close=100, volume=vol, is_completed=True, data_source="ANGELONE")
        # bucket 09:15 -> none ; 09:30 identical (300) ; 09:45 within 1% (303) ; 10:00 5% off (315)
        self.db.add_all([tgt(15, 300), tgt(30, 303), tgt(45, 315)])
        self.db.commit()

    def _rule(self, tol):
        return self.Rule(source_tf="5m", target_tf="15m", after_trading_sessions=60, batch_size=100, volume_tolerance=tol)

    def _count5(self, day):
        nxt = day + timedelta(days=1)
        return self.db.query(self.models.Candle).filter(
            self.models.Candle.ticker == "TST", self.models.Candle.timeframe == "5m",
            self.models.Candle.timestamp >= day, self.models.Candle.timestamp < nxt).count()

    def _target(self, ts):
        self.db.expire_all()
        return self.db.query(self.models.Candle).filter(
            self.models.Candle.ticker == "TST", self.models.Candle.timeframe == "15m", self.models.Candle.timestamp == ts).first()

    # ------------------------------------------------------------------ tests
    def test_exact_guard_is_unchanged_without_a_tolerance(self):
        with self.assertRaisesRegex(ValueError, "Partial target detected"):
            self.svc._process_ticker(self.db, self._rule(0.0), self.CUTOFF, "TST")
        self.db.rollback()
        self.assertEqual(self._count5(self.OLD1), 12, "nothing may be deleted when the exact guard fires")
        self.assertEqual(self._target(self.OLD1.replace(hour=9, minute=45)).volume, 303, "existing target untouched")

    def test_tolerance_keeps_good_targets_converts_the_rest_and_keeps_out_of_tolerance_sources(self):
        src, tgt = self.svc._process_ticker(self.db, self._rule(0.02), self.CUTOFF, "TST")
        self.db.expire_all()
        base = self.OLD1.replace(hour=9, minute=15)
        # 09:15 new target created from the three 5m bars (volume 300)
        self.assertEqual(self._target(base).volume, 300)
        self.assertEqual(self._target(base).data_source, "RETENTION")
        # 09:30 identical, 09:45 within 1%: existing candle kept as it was
        self.assertEqual(self._target(base + timedelta(minutes=15)).volume, 300)
        self.assertEqual(self._target(base + timedelta(minutes=30)).volume, 303)
        self.assertEqual(self._target(base + timedelta(minutes=30)).data_source, "ANGELONE")
        # 10:00 (5% off): existing target NOT overwritten, its three 5m source rows stay
        self.assertEqual(self._target(base + timedelta(minutes=45)).volume, 315)
        remaining = self.db.query(self.models.Candle).filter(
            self.models.Candle.ticker == "TST", self.models.Candle.timeframe == "5m",
            self.models.Candle.timestamp >= self.OLD1, self.models.Candle.timestamp < self.OLD1 + timedelta(days=1)).order_by(
            self.models.Candle.timestamp).all()
        self.assertEqual([r.timestamp.strftime("%H:%M") for r in remaining], ["10:00", "10:05", "10:10"])
        self.assertEqual(self.svc._kept_for_review, {"TST": 1})
        # the second old session had no targets at all: fully converted, all sources gone
        self.assertEqual(self._count5(self.OLD2), 0)
        self.assertEqual(src, 12 - 3 + 12)        # rows actually deleted = 9 + 12

    def test_the_newest_sessions_are_never_touched(self):
        """The cutoff day and everything after it (the 60 sessions that must stay as 5m) are left exactly as they were."""
        self.svc._process_ticker(self.db, self._rule(0.02), self.CUTOFF, "TST")
        self.assertEqual(self._count5(self.NEW), 12)
        self.db.expire_all()
        self.assertIsNone(self._target(self.NEW.replace(hour=9, minute=15)), "no 15m is stored for the kept window")

    def test_rerun_is_idempotent_and_keeps_flagging_the_review_bucket(self):
        self.svc._process_ticker(self.db, self._rule(0.02), self.CUTOFF, "TST")
        self.svc._kept_for_review = {}
        src, tgt = self.svc._process_ticker(self.db, self._rule(0.02), self.CUTOFF, "TST")
        self.assertEqual(src, 0)                  # nothing more to delete
        self.assertEqual(self.svc._kept_for_review, {"TST": 1})
        self.assertEqual(self._count5(self.OLD1), 3)

    def _rule_high(self, tol=0.02):
        return self.Rule(source_tf="5m", target_tf="15m", after_trading_sessions=60, batch_size=100, volume_tolerance=tol,
                         keep_higher_existing=True)

    def test_keep_higher_existing_accepts_a_higher_target_and_deletes_its_sources(self):
        """The planted 10:00 target (315) is 5% ABOVE the 300 summed from the 5m rows: with keep_higher_existing it is authoritative."""
        self.svc._process_ticker(self.db, self._rule_high(), self.CUTOFF, "TST")
        self.db.expire_all()
        base = self.OLD1.replace(hour=9, minute=15)
        self.assertEqual(self._target(base + timedelta(minutes=45)).volume, 315, "existing candle never overwritten")
        self.assertEqual(self._count5(self.OLD1), 0, "all five-minute rows of the old session are gone")
        self.assertEqual(self.svc._kept_for_review, {})
        self.assertEqual(self._count5(self.NEW), 12, "the newest session is untouched")

    def test_keep_higher_existing_still_sends_a_clearly_lower_target_to_review(self):
        """An existing target 33% BELOW the sources is possibly partial: never overwritten, its 5m rows stay for review."""
        self.db.execute(text("UPDATE candles SET volume=200 WHERE ticker='TST' AND timeframe='15m' AND volume=315"))
        self.db.commit()
        self.svc._process_ticker(self.db, self._rule_high(), self.CUTOFF, "TST")
        self.db.expire_all()
        base = self.OLD1.replace(hour=9, minute=15)
        self.assertEqual(self._target(base + timedelta(minutes=45)).volume, 200)
        self.assertEqual(self._count5(self.OLD1), 3)
        self.assertEqual(self.svc._kept_for_review, {"TST": 1})

    def test_keep_higher_existing_is_off_by_default(self):
        self.assertFalse(self.Rule(source_tf="5m", target_tf="15m").keep_higher_existing)
        self.svc._process_ticker(self.db, self._rule(0.02), self.CUTOFF, "TST")   # tolerance only: 315 stays flagged
        self.assertEqual(self.svc._kept_for_review, {"TST": 1})

    def test_policy_enables_keep_higher_only_for_the_30m_and_15m_steps(self):
        rules = {(r.source_tf, r.target_tf): r for r in self.svc.load_policy()}
        self.assertTrue(rules[("15m", "30m")].keep_higher_existing and rules[("30m", "1h")].keep_higher_existing)
        self.assertEqual(rules[("30m", "1h")].volume_tolerance, 0.02)
        for k in (("5m", "15m"), ("1h", "4h"), ("1D", "1W"), ("1W", "1M")):
            self.assertFalse(rules[k].keep_higher_existing, k)

    def test_within_tolerance_helper(self):
        w = self.svc._within_tolerance
        self.assertTrue(w(1000, 1010, 0.02))
        self.assertFalse(w(1000, 1100, 0.02))
        self.assertFalse(w(1000, 1001, 0.0))       # tolerance 0 = exact only (handled by the equality check)
        self.assertTrue(w(0, 0, 0.02))
        self.assertFalse(w(0, 100, 0.02))


if __name__ == "__main__":
    unittest.main()
