"""LIMIT orders (resting entry orders) for paper trading.

A LIMIT order opens a position only at the user's price or better:
  LONG  (buy)  fills while the market price is <= the limit
  SHORT (sell) fills while the market price is >= the limit
Paper orders always execute at the SERVER's own market price, so:
  * a limit that is already marketable fills at once, at the server price;
  * otherwise the order WAITS with limit_price*qty reserved from the balance
    (Order.locked_amount + a LIMIT_RESERVE ledger row), and the engine fills it
    when the live price reaches the limit -- at the live price, refunding the
    difference to the reserve -- or it is cancelled / expires at 15:30 IST.

These tests lock in the money properties: funds are reserved exactly once and
returned exactly once, a fill happens once however often the engine ticks, a
failed fill leaves nothing half-done, and MARKET orders are untouched.
"""
import asyncio
import os
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone, time as dt_time
from unittest.mock import MagicMock, patch, AsyncMock

from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

import execution_engine
import models
import schemas
from database import Base
from trade_service import TradingService

IST_TZ = timezone(timedelta(hours=5, minutes=30))
TICKER = "INFY"


def _today_at(hour, minute=0, second=0):
    """Naive IST datetime on the current IST date -- the clock the services use."""
    return datetime.combine(datetime.now(IST_TZ).date(), dt_time(hour, minute, second))


def _reset_limit_schema():
    """TradingService remembers (process-wide) whether the database has orders.client_order_id.
    Every test brings its own database, so every test starts from 'not checked yet'."""
    TradingService._limit_schema.update(ok=False, checked=0.0)


class LimitOrderTestCase(unittest.TestCase):
    """In-memory SQLite, a fixed 11:00 IST clock and an always-open market."""

    START_BALANCE = 100000.0

    def setUp(self):
        _reset_limit_schema()
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.db = self.Session()
        self.user = self._mk_user("trader@example.com")
        self.now = _today_at(11, 0)
        self.sent = []          # (user_id, message) pushed over /ws/user

        async def _capture(message, user_id):
            self.sent.append((user_id, message))

        self._patches = [
            patch("exchange_calendar.nse_calendar.is_market_open", return_value=True),
            patch("trade_service.get_ist_now", side_effect=lambda: self.now),
            patch("database.get_ist_now", side_effect=lambda: self.now),
            patch("database.SessionLocal", self.Session),
            patch.object(execution_engine.user_ws_manager, "send_personal_message", side_effect=_capture),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self):
        for p in reversed(self._patches):
            p.stop()
        self.db.close()
        self.engine.dispose()

    # ---- helpers -------------------------------------------------------
    def _mk_user(self, email, balance=None):
        u = models.User(email=email, password_hash="x",
                        virtual_balance=self.START_BALANCE if balance is None else balance)
        self.db.add(u)
        self.db.commit()
        self.db.refresh(u)
        return u

    def _balance(self, user=None):
        self.db.expire_all()
        uid = (user or self.user).user_id
        return self.db.query(models.User).filter_by(user_id=uid).first().virtual_balance

    def _place(self, side="LONG", qty=10, limit=95.0, market=100.0, tp=None, sl=None, key=None, user=None):
        return TradingService.place_limit_order(
            db=self.db, user_id=(user or self.user).user_id, ticker=TICKER, position_type=side,
            quantity=qty, limit_price=limit, market_price=market, take_profit=tp, stop_loss=sl,
            stock_name="Infosys", client_order_id=key,
        )

    def _queue(self, **kw):
        position, msg, order = self._place(**kw)
        self.assertIsNone(position, msg)
        self.assertIsNotNone(order, msg)
        return order

    def _orders(self, order_type="LIMIT_ENTRY"):
        self.db.expire_all()
        return self.db.query(models.Order).filter_by(order_type=order_type).order_by(models.Order.id).all()

    def _positions(self):
        self.db.expire_all()
        return self.db.query(models.Position).order_by(models.Position.id).all()

    def _txns(self):
        self.db.expire_all()
        return self.db.query(models.Transaction).order_by(models.Transaction.id).all()

    def _tick(self, price):
        """One engine cycle (the real check_pending_orders) with the live price pinned to `price`."""
        pm = execution_engine.price_monitor

        async def go():
            with patch.object(pm, "get_current_prices",
                              new=AsyncMock(side_effect=lambda db, tickers: {t: price for t in tickers})), \
                 patch.object(pm, "_is_market_open", return_value=True), \
                 patch.object(pm, "_reconcile_execution_subscriptions"):
                await pm.check_pending_orders()

        self.db.commit()
        asyncio.run(go())
        self.db.expire_all()


# ============================================================ placement
class PlacementTests(LimitOrderTestCase):
    def test_resting_buy_limit_reserves_funds_and_waits(self):
        order = self._queue(side="LONG", qty=10, limit=95.0, market=100.0)
        self.assertEqual(order.order_type, "LIMIT_ENTRY")
        self.assertEqual(order.status, "PENDING")
        self.assertEqual(order.position_type, "LONG")
        self.assertEqual(order.quantity, 10)
        self.assertEqual(order.trigger_price, 95.0)
        self.assertEqual(order.locked_amount, 950.0)
        self.assertIsNone(order.position_id)
        self.assertEqual(self._positions(), [], "a waiting order must not open a position")
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 950.0, places=2)
        txns = self._txns()
        self.assertEqual([t.transaction_type for t in txns], ["LIMIT_RESERVE"])
        self.assertEqual(txns[0].amount, -950.0)
        self.assertAlmostEqual(txns[0].balance_after, self.START_BALANCE - 950.0, places=2)

    def test_resting_sell_limit_reserves_funds_too(self):
        order = self._queue(side="SHORT", qty=4, limit=105.0, market=100.0)
        self.assertEqual(order.position_type, "SHORT")
        self.assertEqual(order.locked_amount, 420.0)
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 420.0, places=2)

    def test_limit_price_and_reserve_are_rounded_to_two_decimals(self):
        order = self._queue(qty=3, limit=94.999, market=100.0)
        self.assertEqual(order.trigger_price, 95.0)
        self.assertEqual(order.locked_amount, 285.0)
        order2 = self._queue(qty=3, limit=33.337, market=100.0)
        self.assertEqual(order2.trigger_price, 33.34)
        self.assertEqual(order2.locked_amount, 100.02)
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 285.0 - 100.02, places=2)

    def test_marketable_buy_limit_fills_at_once_at_the_server_price_not_the_limit(self):
        position, msg, order = self._place(side="LONG", qty=10, limit=105.0, market=100.0, tp=110.0, sl=95.0)
        self.assertIsNone(order)
        self.assertIsNotNone(position, msg)
        self.assertEqual(position.entry_price, 100.0, "executes at the market price, not the limit")
        self.assertEqual(position.total_investment, 1000.0)
        self.assertEqual(position.status, "OPEN")
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 1000.0, places=2)
        self.assertEqual(self._orders("LIMIT_ENTRY"), [], "nothing is left waiting")
        self.assertEqual(sorted(o.order_type for o in self._orders("TP") + self._orders("SL")), ["SL", "TP"])

    def test_marketable_sell_limit_fills_at_once(self):
        position, msg, order = self._place(side="SHORT", qty=5, limit=95.0, market=100.0)
        self.assertIsNone(order)
        self.assertIsNotNone(position, msg)
        self.assertEqual(position.position_type, "SHORT")
        self.assertEqual(position.entry_price, 100.0)

    def test_limit_equal_to_market_is_marketable(self):
        position, _, order = self._place(side="LONG", limit=100.0, market=100.0)
        self.assertIsNotNone(position)
        self.assertIsNone(order)

    def test_rejected_when_market_closed(self):
        with patch("exchange_calendar.nse_calendar.is_market_open", return_value=False):
            position, msg, order = self._place()
        self.assertIsNone(position)
        self.assertIsNone(order)
        self.assertIn("Market is closed", msg)
        self.assertEqual(self._orders(), [])
        self.assertEqual(self._txns(), [])
        self.assertEqual(self._balance(), self.START_BALANCE)

    def test_balance_too_low_rejects_and_reserves_nothing(self):
        poor = self._mk_user("poor@example.com", balance=500.0)
        position, msg, order = self._place(qty=10, limit=95.0, user=poor)   # needs 950
        self.assertIsNone(position)
        self.assertIsNone(order)
        self.assertIn("Insufficient balance", msg)
        self.assertEqual(self._orders(), [])
        self.assertEqual(self._txns(), [])
        self.assertEqual(self._balance(poor), 500.0)

    def test_balance_exactly_equal_to_the_reserve_is_enough(self):
        exact = self._mk_user("exact@example.com", balance=950.0)
        self._queue(qty=10, limit=95.0, user=exact)
        self.assertEqual(self._balance(exact), 0.0)

    def test_wrong_side_tp_sl_is_rejected_against_the_limit_price(self):
        cases = [
            ("LONG", 95.0, dict(tp=94.0), "Take Profit must be above"),
            ("LONG", 95.0, dict(sl=96.0), "Stop Loss must be below"),     # below the market (100) but ABOVE the limit
            ("SHORT", 105.0, dict(tp=106.0), "Take Profit must be below"),
            ("SHORT", 105.0, dict(sl=104.0), "Stop Loss must be above"),
        ]
        for side, limit, levels, expected in cases:
            with self.subTest(side=side, levels=levels):
                position, msg, order = self._place(side=side, limit=limit, market=100.0, **levels)
                self.assertIsNone(position)
                self.assertIsNone(order)
                self.assertIn(expected, msg)
        self.assertEqual(self._orders(), [])
        self.assertEqual(self._balance(), self.START_BALANCE, "a rejected order reserves nothing")

    def test_tp_sl_are_judged_against_the_limit_not_the_market(self):
        # LONG limit 95 while the market is 100: a target of 99 is BELOW the market but above the entry.
        order = self._queue(side="LONG", limit=95.0, market=100.0, tp=99.0, sl=90.0)
        self.assertEqual((order.take_profit, order.stop_loss), (99.0, 90.0))

    def test_marketable_limit_with_stop_between_market_and_limit_is_rejected(self):
        # Fills now at 100; a stop at 102 would be above the entry for a buy -> must not open a position that stops out instantly.
        position, msg, order = self._place(side="LONG", limit=105.0, market=100.0, sl=102.0)
        self.assertIsNone(position)
        self.assertIsNone(order)
        self.assertIn("Stop Loss must be below", msg)
        self.assertEqual(self._balance(), self.START_BALANCE)

    def test_non_positive_and_non_finite_prices_are_rejected(self):
        for kw in (dict(limit=0.0), dict(limit=-5.0), dict(limit=float("nan")), dict(limit=float("inf")),
                   dict(limit=95.0, tp=float("nan")), dict(limit=95.0, sl=-1.0), dict(limit=95.0, tp=0.0)):
            with self.subTest(kw=kw):
                position, msg, order = self._place(**kw)
                self.assertIsNone(position)
                self.assertIsNone(order)
        self.assertEqual(self._orders(), [])
        self.assertEqual(self._balance(), self.START_BALANCE)

    def test_invalid_side_and_quantity_are_rejected(self):
        self.assertIsNone(self._place(side="HOLD")[2])
        self.assertIsNone(self._place(qty=0)[2])
        self.assertIsNone(self._place(qty=-3)[2])
        self.assertEqual(self._balance(), self.START_BALANCE)

    def test_pending_order_cap_is_enforced(self):
        cap = TradingService.MAX_PENDING_LIMIT_ORDERS
        self.assertEqual(cap, 20)
        for _ in range(cap):
            self._queue(qty=1, limit=10.0)
        position, msg, order = self._place(qty=1, limit=10.0)
        self.assertIsNone(position)
        self.assertIsNone(order)
        self.assertIn("at most 20", msg)
        self.assertEqual(len(self._orders()), cap)
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 10.0 * cap, places=2)
        # one cancel makes room again
        TradingService.cancel_limit_order(self.db, self.user.user_id, self._orders()[0].id)
        self._queue(qty=1, limit=10.0)

    def test_cap_is_per_user(self):
        other = self._mk_user("other@example.com")
        for _ in range(TradingService.MAX_PENDING_LIMIT_ORDERS):
            self._queue(qty=1, limit=10.0)
        self._queue(qty=1, limit=10.0, user=other)    # a different user is not affected


# ============================================================ duplicate submit
class DuplicateSubmitTests(LimitOrderTestCase):
    def test_replayed_key_does_not_queue_or_reserve_twice(self):
        first = self._queue(limit=95.0, key="K-1")
        bal = self._balance()
        position, msg, order = self._place(limit=95.0, key="K-1")
        self.assertIsNone(position)
        self.assertIsNone(order)
        self.assertIn("Duplicate", msg)
        self.assertEqual(len(self._orders()), 1)
        self.assertEqual(self._orders()[0].id, first.id)
        self.assertEqual(self._balance(), bal, "a replay must not reserve funds again")
        self.assertEqual(len(self._txns()), 1)

    def test_different_keys_queue_separate_orders(self):
        self._queue(limit=95.0, key="A")
        self._queue(limit=95.0, key="B")
        self.assertEqual(len(self._orders()), 2)

    def test_no_key_is_always_a_new_order(self):
        self._queue(limit=95.0)
        self._queue(limit=95.0)
        self.assertEqual(len(self._orders()), 2)

    def test_same_key_for_different_users_is_independent(self):
        other = self._mk_user("other@example.com")
        self._queue(limit=95.0, key="SHARED")
        self._queue(limit=95.0, key="SHARED", user=other)
        self.assertEqual(len(self._orders()), 2)

    def test_database_unique_constraint_is_the_last_arbiter(self):
        self._queue(limit=95.0, key="DB-1")
        second = models.Order(user_id=self.user.user_id, ticker=TICKER, order_type="LIMIT_ENTRY",
                              position_type="LONG", quantity=1, trigger_price=90.0,
                              locked_amount=90.0, status="PENDING")
        self.db.add(second)
        self.db.flush()
        with self.assertRaises(IntegrityError):                         # the key is written with Core: the ORM class does not map the column
            self.db.execute(models.Order.__table__.update().where(models.Order.__table__.c.id == second.id)
                            .values(client_order_id="DB-1"))
        self.db.rollback()

    def test_many_null_keys_are_allowed(self):
        for _ in range(3):
            self.db.add(models.Order(user_id=self.user.user_id, ticker=TICKER, order_type="TP",
                                     trigger_price=1.0, status="PENDING"))
        self.db.commit()

    def test_replayed_key_after_the_order_filled_still_collapses(self):
        self._queue(limit=95.0, key="K-FILL")
        self._tick(95.0)
        self.assertEqual(len(self._positions()), 1)
        position, msg, order = self._place(limit=95.0, key="K-FILL")
        self.assertIsNone(position)
        self.assertIsNone(order)
        self.assertEqual(len(self._positions()), 1)
        self.assertEqual(len(self._orders()), 1)

    def test_marketable_replay_is_collapsed_by_the_position_key(self):
        p1, _, _ = self._place(limit=105.0, market=100.0, key="K-NOW")
        self.assertIsNotNone(p1)
        p2, _, o2 = self._place(limit=105.0, market=100.0, key="K-NOW")
        self.assertIsNone(p2)
        self.assertIsNone(o2)
        self.assertEqual(len(self._positions()), 1)


class DuplicateSubmitConcurrencyTests(unittest.TestCase):
    """Two simultaneous identical submissions: exactly one order, reserved once.
    File-backed SQLite (one connection per thread); the UNIQUE constraint arbitrates."""

    def setUp(self):
        _reset_limit_schema()
        fd, self.path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        self.engine = create_engine("sqlite:///" + self.path.replace("\\", "/"),
                                    connect_args={"check_same_thread": False, "timeout": 30})
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        s = self.Session()
        u = models.User(email="conc@example.com", password_hash="x", virtual_balance=100000.0)
        s.add(u)
        s.commit()
        self.user_id = u.user_id
        s.close()

    def tearDown(self):
        self.engine.dispose()
        try:
            os.unlink(self.path)
        except OSError:
            pass

    def test_concurrent_identical_submissions_queue_one_order(self):
        barrier = threading.Barrier(2)

        def worker():
            db = self.Session()
            try:
                barrier.wait(timeout=10)
                with patch("exchange_calendar.nse_calendar.is_market_open", return_value=True):
                    TradingService.place_limit_order(
                        db=db, user_id=self.user_id, ticker=TICKER, position_type="LONG", quantity=10,
                        limit_price=95.0, market_price=100.0, stock_name="Infosys", client_order_id="K-CONC")
            except Exception:
                pass
            finally:
                try:
                    db.rollback()
                except Exception:
                    pass
                db.close()

        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda _: worker(), range(2)))

        check = self.Session()
        try:
            self.assertEqual(check.query(models.Order).filter_by(order_type="LIMIT_ENTRY").count(), 1)
            self.assertAlmostEqual(check.query(models.User).first().virtual_balance, 100000.0 - 950.0, places=2)
        finally:
            check.close()


# ============================================================ engine fills
class FillTests(LimitOrderTestCase):
    def test_buy_limit_waits_while_the_price_is_above_it(self):
        self._queue(side="LONG", limit=95.0)
        self._tick(96.0)
        self._tick(100.0)
        self.assertEqual(self._positions(), [])
        self.assertEqual(self._orders()[0].status, "PENDING")
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 950.0, places=2)
        self.assertEqual(self.sent, [])

    def test_buy_limit_fills_when_the_price_touches_it(self):
        self._queue(side="LONG", qty=10, limit=95.0, tp=100.0, sl=90.0)
        self._tick(95.0)
        order = self._orders()[0]
        positions = self._positions()
        self.assertEqual(len(positions), 1)
        p = positions[0]
        self.assertEqual((p.ticker, p.position_type, p.quantity, p.entry_price, p.total_investment, p.status),
                         (TICKER, "LONG", 10, 95.0, 950.0, "OPEN"))
        self.assertEqual((p.take_profit, p.stop_loss), (100.0, 90.0))
        self.assertEqual(order.status, "EXECUTED")
        self.assertEqual(order.execution_price, 95.0)
        self.assertEqual(order.position_id, p.id, "the order points at the position it opened")
        self.assertIsNotNone(order.executed_at)
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 950.0, places=2)
        # TP / SL orders exist for the new position and are armed
        legs = {o.order_type: o for o in self._orders("TP") + self._orders("SL")}
        self.assertEqual(set(legs), {"TP", "SL"})
        self.assertEqual((legs["TP"].position_id, legs["TP"].trigger_price, legs["TP"].status), (p.id, 100.0, "PENDING"))
        self.assertEqual((legs["SL"].position_id, legs["SL"].trigger_price, legs["SL"].status), (p.id, 90.0, "PENDING"))

    def test_buy_limit_fills_at_the_better_market_price_and_refunds_the_difference(self):
        self._queue(side="LONG", qty=10, limit=95.0)               # reserves 950
        self._tick(90.0)                                           # gaps down through the limit
        p = self._positions()[0]
        self.assertEqual(p.entry_price, 90.0, "filled at the live price, not at the limit")
        self.assertEqual(p.total_investment, 900.0)
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 900.0, places=2,
                               msg="the 50 of the reserve that was not needed is refunded")
        types = [t.transaction_type for t in self._txns()]
        self.assertEqual(types, ["LIMIT_RESERVE", "LIMIT_RELEASE", "OPEN"])
        reserve, release, opened = self._txns()
        self.assertEqual((reserve.amount, release.amount, opened.amount), (-950.0, 950.0, -900.0))
        self.assertAlmostEqual(reserve.balance_after, self.START_BALANCE - 950.0, places=2)
        self.assertAlmostEqual(release.balance_after, self.START_BALANCE, places=2)
        self.assertAlmostEqual(opened.balance_after, self.START_BALANCE - 900.0, places=2)
        self.assertEqual(release.position_id, p.id)
        self.assertEqual(opened.position_id, p.id)
        self.assertAlmostEqual(sum(t.amount for t in self._txns()), -900.0, places=2,
                               msg="the ledger nets to exactly what the position cost")

    def test_fill_pushes_order_filled_over_the_user_socket(self):
        self._queue(side="LONG", qty=10, limit=95.0)
        self._tick(94.0)
        self.assertEqual(len(self.sent), 1)
        user_id, msg = self.sent[0]
        self.assertEqual(user_id, self.user.user_id)
        self.assertEqual(msg["type"], "order_filled")
        d = msg["data"]
        self.assertEqual(d["order_type"], "LIMIT_ENTRY")
        self.assertEqual((d["ticker"], d["position_type"], d["quantity"]), (TICKER, "LONG", 10))
        self.assertEqual((d["limit_price"], d["execution_price"]), (95.0, 94.0))
        self.assertAlmostEqual(d["new_balance"], self.START_BALANCE - 940.0, places=2)
        self.assertEqual(d["position_id"], self._positions()[0].id)

    def test_a_failing_log_line_cannot_stop_the_fill_notification(self):
        """A redirected Windows stdout (cp1252) cannot print the rupee sign and print() then raises. The fill is already
        committed at that point, so the user's push must not depend on any logging succeeding."""
        self._queue(side="LONG", qty=10, limit=95.0)
        boom = UnicodeEncodeError("charmap", "\u20b9", 0, 1, "character maps to <undefined>")
        with patch("builtins.print", side_effect=boom):
            self._tick(94.0)
        self.assertEqual(len(self._positions()), 1)
        self.assertEqual([m["type"] for _, m in self.sent], ["order_filled"])

    def test_sell_limit_waits_below_and_fills_at_or_above_its_limit(self):
        self._queue(side="SHORT", qty=10, limit=105.0)             # reserves 1050
        self._tick(104.99)
        self.assertEqual(self._positions(), [])
        self._tick(105.0)
        p = self._positions()[0]
        self.assertEqual((p.position_type, p.entry_price, p.total_investment), ("SHORT", 105.0, 1050.0))
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 1050.0, places=2)

    def test_sell_limit_gapping_above_its_limit_pays_the_extra_cost(self):
        self._queue(side="SHORT", qty=10, limit=105.0)             # reserves 1050
        self._tick(107.0)                                          # fills at 107 -> costs 1070
        p = self._positions()[0]
        self.assertEqual((p.entry_price, p.total_investment), (107.0, 1070.0))
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 1070.0, places=2)
        self.assertAlmostEqual(sum(t.amount for t in self._txns()), -1070.0, places=2)

    def test_sell_limit_waits_when_the_gap_up_cost_is_not_affordable(self):
        broke = self._mk_user("broke@example.com", balance=1050.0)
        TradingService.place_limit_order(
            db=self.db, user_id=broke.user_id, ticker=TICKER, position_type="SHORT", quantity=10,
            limit_price=105.0, market_price=100.0, stock_name="Infosys")        # balance 0, reserve 1050
        self.assertEqual(self._balance(broke), 0.0)
        self._tick(120.0)                                          # would cost 1200: 150 more than there is
        self.assertEqual(self._positions(), [])
        order = self._orders()[0]
        self.assertEqual(order.status, "PENDING", "it keeps waiting; nothing was half done")
        self.assertEqual(self._balance(broke), 0.0)
        self.assertEqual([t.transaction_type for t in self._txns()], ["LIMIT_RESERVE"])
        self._tick(105.0)                                          # back at the limit: affordable again
        self.assertEqual(len(self._positions()), 1)
        self.assertEqual(self._orders()[0].status, "EXECUTED")
        self.assertEqual(self._balance(broke), 0.0)

    def test_engine_ticking_twice_never_fills_twice(self):
        self._queue(side="LONG", qty=10, limit=95.0)
        self._tick(95.0)
        bal = self._balance()
        self._tick(95.0)
        self._tick(90.0)
        self.assertEqual(len(self._positions()), 1)
        self.assertEqual(self._balance(), bal)
        self.assertEqual(len(self._txns()), 3)
        self.assertEqual(len(self.sent), 1, "one fill, one notification")

    def test_filling_the_same_order_twice_in_one_cycle_is_a_no_op(self):
        order = self._queue(side="LONG", qty=10, limit=95.0)
        self.db.commit()
        pm = execution_engine.price_monitor
        asyncio.run(pm.execute_limit_entry(self.db, order, 95.0))
        bal = self._balance()
        # the same stale ORM object again (what a repeated tick over an old list would do)
        asyncio.run(pm.execute_limit_entry(self.db, order, 95.0))
        self.assertEqual(len(self._positions()), 1)
        self.assertEqual(self._balance(), bal)
        self.assertEqual(len(self.sent), 1)
        # and straight through the service
        again = TradingService.fill_limit_order(self.db, order.id, 95.0)
        self.assertIsNone(again.position)
        self.assertTrue(again.benign)
        self.assertEqual(len(self._positions()), 1)

    def test_execute_order_routes_a_limit_entry_to_the_limit_fill(self):
        order = self._queue(side="LONG", qty=10, limit=95.0)
        self.db.commit()
        asyncio.run(execution_engine.price_monitor.execute_order(self.db, order, 94.0))
        self.assertEqual(len(self._positions()), 1)

    def test_fill_is_refused_while_the_market_is_closed(self):
        order = self._queue(side="LONG", limit=95.0)
        with patch("exchange_calendar.nse_calendar.is_market_open", return_value=False):
            result = TradingService.fill_limit_order(self.db, order.id, 90.0)
        self.assertIsNone(result.position)
        self.assertEqual(self._positions(), [])
        self.assertEqual(self._orders()[0].status, "PENDING")

    def test_a_limit_order_on_one_ticker_is_not_filled_by_another_tickers_price(self):
        self._queue(side="LONG", limit=95.0)
        self.db.commit()
        pm = execution_engine.price_monitor

        async def go():
            with patch.object(pm, "get_current_prices", new=AsyncMock(return_value={"TCS": 1.0})), \
                 patch.object(pm, "_is_market_open", return_value=True), \
                 patch.object(pm, "_reconcile_execution_subscriptions"):
                await pm.check_pending_orders()

        asyncio.run(go())
        self.assertEqual(self._positions(), [])

    def test_no_price_means_no_fill(self):
        self._queue(side="LONG", limit=95.0)
        self.db.commit()
        pm = execution_engine.price_monitor

        async def go():
            with patch.object(pm, "get_current_prices", new=AsyncMock(return_value={})), \
                 patch.object(pm, "_is_market_open", return_value=True), \
                 patch.object(pm, "_reconcile_execution_subscriptions"):
                await pm.check_pending_orders()

        asyncio.run(go())
        self.assertEqual(self._positions(), [])
        self.assertEqual(self._orders()[0].status, "PENDING")

    def test_a_failed_fill_rolls_everything_back(self):
        order = self._queue(side="LONG", qty=10, limit=95.0)
        order_id = order.id
        bal = self._balance()
        txns = len(self._txns())
        with patch.object(self.db, "commit", side_effect=RuntimeError("boom")):
            result = TradingService.fill_limit_order(self.db, order_id, 90.0)
        self.assertIsNone(result.position)
        self.assertIn("boom", result.message)
        self.assertEqual(self._positions(), [], "no position survives a failed fill")
        self.assertEqual(self._orders("TP") + self._orders("SL"), [])
        self.assertEqual(self._orders()[0].status, "PENDING")
        self.assertAlmostEqual(self._balance(), bal, places=2)
        self.assertEqual(len(self._txns()), txns)
        # and the order is still fillable afterwards
        ok = TradingService.fill_limit_order(self.db, order_id, 90.0)
        self.assertIsNotNone(ok.position)

    def test_filled_position_is_managed_by_the_normal_tp_engine(self):
        self._queue(side="LONG", qty=10, limit=95.0, tp=100.0, sl=90.0)
        self._tick(95.0)
        position = self._positions()[0]
        self._tick(100.0)                                          # the TP leg fires like any other TP
        self.db.expire_all()
        self.assertEqual(self.db.query(models.Position).first().status, "CLOSED")
        self.assertEqual(self.db.query(models.Position).first().exit_reason, "TP_HIT")
        self.assertAlmostEqual(self._balance(), self.START_BALANCE + 50.0, places=2)
        self.assertEqual(position.id, self.db.query(models.Position).first().id)

    def test_other_users_orders_are_filled_independently(self):
        other = self._mk_user("other@example.com")
        self._queue(side="LONG", qty=10, limit=95.0)
        self._queue(side="LONG", qty=2, limit=94.0, user=other)
        self._tick(94.5)                                           # only the first reaches its limit
        self.assertEqual([p.user_id for p in self._positions()], [self.user.user_id])
        self._tick(94.0)
        self.assertEqual(len(self._positions()), 2)
        self.assertAlmostEqual(self._balance(other), self.START_BALANCE - 188.0, places=2)


class FillConcurrencyTests(unittest.TestCase):
    """Two engines racing to fill the same order: one position, one settlement.
    The conditional-UPDATE claim makes this hold on a database with no row locks."""

    def setUp(self):
        _reset_limit_schema()
        fd, self.path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        self.engine = create_engine("sqlite:///" + self.path.replace("\\", "/"),
                                    connect_args={"check_same_thread": False, "timeout": 30})
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        s = self.Session()
        u = models.User(email="race@example.com", password_hash="x", virtual_balance=100000.0)
        s.add(u)
        s.commit()
        self.user_id = u.user_id
        with patch("exchange_calendar.nse_calendar.is_market_open", return_value=True):
            _, _, order = TradingService.place_limit_order(
                db=s, user_id=self.user_id, ticker=TICKER, position_type="LONG", quantity=10,
                limit_price=95.0, market_price=100.0, stock_name="Infosys")
        self.order_id = order.id
        s.close()

    def tearDown(self):
        self.engine.dispose()
        try:
            os.unlink(self.path)
        except OSError:
            pass

    def test_two_engines_fill_one_order_once(self):
        barrier = threading.Barrier(2)

        def worker():
            db = self.Session()
            try:
                barrier.wait(timeout=10)
                with patch("exchange_calendar.nse_calendar.is_market_open", return_value=True):
                    TradingService.fill_limit_order(db, self.order_id, 94.0)
            except Exception:
                pass
            finally:
                try:
                    db.rollback()
                except Exception:
                    pass
                db.close()

        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda _: worker(), range(2)))

        check = self.Session()
        try:
            self.assertEqual(check.query(models.Position).count(), 1)
            self.assertEqual(check.query(models.Order).filter_by(order_type="LIMIT_ENTRY").one().status, "EXECUTED")
            self.assertAlmostEqual(check.query(models.User).first().virtual_balance, 100000.0 - 940.0, places=2)
            self.assertEqual(check.query(models.Transaction).filter_by(transaction_type="OPEN").count(), 1)
        finally:
            check.close()


# ============================================================ cancel
class CancelTests(LimitOrderTestCase):
    def test_cancel_returns_the_reserve(self):
        order = self._queue(side="LONG", qty=10, limit=95.0)
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 950.0, places=2)
        cancelled, refunded, new_balance, msg = TradingService.cancel_limit_order(self.db, self.user.user_id, order.id)
        self.assertIsNotNone(cancelled, msg)
        self.assertEqual(cancelled.status, "CANCELLED")
        self.assertEqual(refunded, 950.0)
        self.assertAlmostEqual(new_balance, self.START_BALANCE, places=2)
        self.assertAlmostEqual(self._balance(), self.START_BALANCE, places=2)
        txns = self._txns()
        self.assertEqual([t.transaction_type for t in txns], ["LIMIT_RESERVE", "LIMIT_RELEASE"])
        self.assertEqual(txns[1].amount, 950.0)
        self.assertAlmostEqual(txns[1].balance_after, self.START_BALANCE, places=2)
        self.assertEqual(sum(t.amount for t in txns), 0.0)

    def test_cancelling_twice_refunds_once(self):
        order = self._queue(limit=95.0)
        TradingService.cancel_limit_order(self.db, self.user.user_id, order.id)
        again, refunded, _, msg = TradingService.cancel_limit_order(self.db, self.user.user_id, order.id)
        self.assertIsNone(again)
        self.assertEqual(refunded, 0.0)
        self.assertIn("no longer pending", msg)
        self.assertAlmostEqual(self._balance(), self.START_BALANCE, places=2)
        self.assertEqual(len(self._txns()), 2)

    def test_a_cancelled_order_is_never_filled(self):
        order = self._queue(limit=95.0)
        TradingService.cancel_limit_order(self.db, self.user.user_id, order.id)
        self._tick(90.0)
        self.assertEqual(self._positions(), [])
        self.assertAlmostEqual(self._balance(), self.START_BALANCE, places=2)

    def test_a_filled_order_cannot_be_cancelled(self):
        order = self._queue(limit=95.0)
        order_id = order.id
        self._tick(95.0)
        bal = self._balance()
        cancelled, refunded, _, msg = TradingService.cancel_limit_order(self.db, self.user.user_id, order_id)
        self.assertIsNone(cancelled)
        self.assertEqual(refunded, 0.0)
        self.assertEqual(self._balance(), bal)
        self.assertEqual(self._orders()[0].status, "EXECUTED")

    def test_cannot_cancel_someone_elses_order(self):
        other = self._mk_user("other@example.com")
        order = self._queue(limit=95.0)
        cancelled, refunded, _, msg = TradingService.cancel_limit_order(self.db, other.user_id, order.id)
        self.assertIsNone(cancelled)
        self.assertEqual(self._orders()[0].status, "PENDING")
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 950.0, places=2)
        self.assertEqual(self._balance(other), self.START_BALANCE)

    def test_cancel_works_after_the_close_before_the_engine_expires_it(self):
        order = self._queue(limit=95.0)
        with patch("exchange_calendar.nse_calendar.is_market_open", return_value=False):
            cancelled, refunded, _, _ = TradingService.cancel_limit_order(self.db, self.user.user_id, order.id)
        self.assertIsNotNone(cancelled)
        self.assertEqual(refunded, 950.0)

    def test_cancel_does_not_touch_tp_sl_orders(self):
        self._place(side="LONG", limit=105.0, market=100.0, tp=110.0, sl=95.0)          # a filled position with TP/SL
        order = self._queue(limit=90.0)
        TradingService.cancel_limit_order(self.db, self.user.user_id, order.id)
        self.assertEqual({o.order_type: o.status for o in self._orders("TP") + self._orders("SL")},
                         {"TP": "PENDING", "SL": "PENDING"})

    def test_a_non_limit_order_id_is_not_cancellable_through_the_limit_cancel(self):
        self._place(side="LONG", limit=105.0, market=100.0, tp=110.0, sl=95.0)
        tp = self._orders("TP")[0]
        cancelled, _, _, _ = TradingService.cancel_limit_order(self.db, self.user.user_id, tp.id)
        self.assertIsNone(cancelled)
        self.assertEqual(self._orders("TP")[0].status, "PENDING")


# ============================================================ expiry
class ExpiryTests(LimitOrderTestCase):
    def test_expires_at_is_the_session_close_of_the_day_it_was_placed(self):
        order = self._queue(limit=95.0)
        self.assertEqual(TradingService.limit_order_expires_at(order), _today_at(15, 30))
        self.assertFalse(TradingService.limit_order_expired(order, _today_at(15, 29, 59)))
        self.assertTrue(TradingService.limit_order_expired(order, _today_at(15, 30, 0)))

    def test_registered_special_session_close_is_respected(self):
        from exchange_calendar import nse_calendar
        order = self._queue(limit=95.0)
        d = order.created_at.date()
        with patch.object(nse_calendar, "special_sessions_as_bounds",
                          return_value={d: (18 * 3600, 19 * 3600 + 15 * 60, 19 * 3600 + 30 * 60)}):
            self.assertEqual(TradingService.limit_order_expires_at(order), datetime.combine(d, dt_time(19, 15)))

    def test_unfilled_order_expires_at_the_close_and_is_refunded(self):
        order = self._queue(side="LONG", qty=10, limit=95.0)
        order_id = order.id
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 950.0, places=2)
        self.now = _today_at(15, 30, 1)
        with patch("exchange_calendar.nse_calendar.is_market_open", return_value=False):
            pm = execution_engine.price_monitor
            with patch.object(pm, "_reconcile_execution_subscriptions"):
                asyncio.run(pm.check_pending_orders())          # the market-closed guard must not stop expiry
        self.db.expire_all()
        o = self.db.get(models.Order, order_id)
        self.assertEqual(o.status, "EXPIRED")
        self.assertAlmostEqual(self._balance(), self.START_BALANCE, places=2)
        txns = self._txns()
        self.assertEqual([t.transaction_type for t in txns], ["LIMIT_RESERVE", "LIMIT_RELEASE"])
        self.assertEqual(sum(t.amount for t in txns), 0.0)
        self.assertEqual(self._positions(), [])
        types = [m["type"] for _, m in self.sent]
        self.assertEqual(types, ["order_expired"])
        data = self.sent[0][1]["data"]
        self.assertEqual((data["order_id"], data["ticker"], data["refunded"]), (order_id, TICKER, 950.0))
        self.assertAlmostEqual(data["new_balance"], self.START_BALANCE, places=2)

    def test_a_failing_log_line_cannot_stop_the_expiry_notification(self):
        order = self._queue(side="LONG", qty=10, limit=95.0)
        order_id = order.id
        self.now = _today_at(15, 31)
        boom = UnicodeEncodeError("charmap", "\u20b9", 0, 1, "character maps to <undefined>")
        with patch("exchange_calendar.nse_calendar.is_market_open", return_value=False), \
             patch("builtins.print", side_effect=boom):
            pm = execution_engine.price_monitor
            with patch.object(pm, "_reconcile_execution_subscriptions"):
                asyncio.run(pm.check_pending_orders())
        self.db.expire_all()
        self.assertEqual(self.db.get(models.Order, order_id).status, "EXPIRED")
        self.assertEqual([m["type"] for _, m in self.sent], ["order_expired"])

    def test_order_is_still_alive_one_second_before_the_close(self):
        order = self._queue(limit=95.0)
        self.now = _today_at(15, 29, 59)
        self._tick(100.0)
        self.assertEqual(self._orders()[0].status, "PENDING")
        self.assertEqual(self.sent, [])

    def test_an_order_left_over_from_yesterday_expires_on_the_first_cycle(self):
        order = self._queue(side="LONG", qty=10, limit=95.0)
        order.created_at = _today_at(10, 0) - timedelta(days=1)       # e.g. the server was down at 15:30
        self.db.commit()
        self.now = _today_at(9, 0)                                     # before today's open, market closed
        with patch("exchange_calendar.nse_calendar.is_market_open", return_value=False):
            pm = execution_engine.price_monitor
            with patch.object(pm, "_reconcile_execution_subscriptions"):
                asyncio.run(pm.check_pending_orders())
        self.assertEqual(self._orders()[0].status, "EXPIRED")
        self.assertAlmostEqual(self._balance(), self.START_BALANCE, places=2)

    def test_expiry_runs_before_any_fill_so_a_stale_order_cannot_fill_next_morning(self):
        order = self._queue(side="LONG", qty=10, limit=95.0)
        order.created_at = _today_at(10, 0) - timedelta(days=1)
        self.db.commit()
        self.now = _today_at(9, 16)                                    # market open again
        self._tick(90.0)                                               # price is far below the limit
        self.assertEqual(self._orders()[0].status, "EXPIRED")
        self.assertEqual(self._positions(), [])
        self.assertAlmostEqual(self._balance(), self.START_BALANCE, places=2)

    def test_fill_service_refuses_an_expired_order_even_when_called_directly(self):
        order = self._queue(side="LONG", limit=95.0)
        self.now = _today_at(15, 30, 0)
        result = TradingService.fill_limit_order(self.db, order.id, 90.0)
        self.assertIsNone(result.position)
        self.assertEqual(self._positions(), [])

    def test_expiring_twice_refunds_once(self):
        order = self._queue(limit=95.0)
        first = TradingService.expire_limit_order(self.db, order.id)
        second = TradingService.expire_limit_order(self.db, order.id)
        self.assertIsNotNone(first[0])
        self.assertIsNone(second[0])
        self.assertAlmostEqual(self._balance(), self.START_BALANCE, places=2)

    def test_a_filled_order_does_not_expire(self):
        self._queue(limit=95.0)
        self._tick(95.0)
        self.now = _today_at(15, 31)
        with patch("exchange_calendar.nse_calendar.is_market_open", return_value=False):
            pm = execution_engine.price_monitor
            with patch.object(pm, "_reconcile_execution_subscriptions"):
                asyncio.run(pm.check_pending_orders())
        self.assertEqual(self._orders()[0].status, "EXECUTED")
        self.assertEqual(len(self._positions()), 1)

    def test_expiry_only_touches_limit_entry_orders(self):
        self._place(side="LONG", limit=105.0, market=100.0, tp=110.0, sl=95.0)       # TP/SL legs from a filled order
        self.now = _today_at(15, 31)
        with patch("exchange_calendar.nse_calendar.is_market_open", return_value=False):
            pm = execution_engine.price_monitor
            with patch.object(pm, "_reconcile_execution_subscriptions"):
                asyncio.run(pm.check_pending_orders())
        self.assertEqual({o.order_type: o.status for o in self._orders("TP") + self._orders("SL")},
                         {"TP": "PENDING", "SL": "PENDING"})


# ============================================================ recovery + subscriptions
class RecoveryAndSubscriptionTests(LimitOrderTestCase):
    def test_a_limit_order_stuck_in_executing_is_put_back_in_the_queue(self):
        order = self._queue(limit=95.0)
        order.status = "EXECUTING"
        self.db.commit()
        pm = execution_engine.price_monitor
        with patch.object(pm, "_reconcile_execution_subscriptions"):
            asyncio.run(pm.recover_stuck_orders())
        self.assertEqual(self._orders()[0].status, "PENDING")
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 950.0, places=2, msg="funds stay reserved")
        self._tick(95.0)                                                # and it still fills normally
        self.assertEqual(len(self._positions()), 1)

    def test_a_stuck_limit_order_that_did_open_a_position_is_reconciled(self):
        order = self._queue(limit=95.0)
        self._tick(95.0)
        o = self._orders()[0]
        o.status = "EXECUTING"                                          # simulate: status write lost, position exists
        self.db.commit()
        pm = execution_engine.price_monitor
        with patch.object(pm, "_reconcile_execution_subscriptions"):
            asyncio.run(pm.recover_stuck_orders())
        self.assertEqual(self._orders()[0].status, "EXECUTED")
        self.assertEqual(len(self._positions()), 1)

    def test_a_ticker_with_only_a_pending_limit_order_stays_subscribed(self):
        import main
        self._queue(limit=95.0)                                        # INFY: no position, no TP/SL, no viewer
        self._queue(limit=90.0)
        mgr = MagicMock()
        with patch.object(main, "viewed_ticker_mgr", mgr, create=True):
            execution_engine.price_monitor._reconcile_execution_subscriptions(self.db)
        mgr.set_execution_ref_counts.assert_called_once_with({TICKER: 2})

    def test_a_finished_limit_order_releases_its_pin(self):
        import main
        order = self._queue(limit=95.0)
        TradingService.cancel_limit_order(self.db, self.user.user_id, order.id)
        mgr = MagicMock()
        with patch.object(main, "viewed_ticker_mgr", mgr, create=True):
            execution_engine.price_monitor._reconcile_execution_subscriptions(self.db)
        mgr.set_execution_ref_counts.assert_called_once_with({})

    def test_engine_never_opens_a_position_for_tp_or_sl(self):
        """A TP/SL order only ever closes; only a user's LIMIT_ENTRY opens one (via TradingService)."""
        import inspect
        src = inspect.getsource(execution_engine.PriceMonitorService.execute_order)
        self.assertNotIn("Position(", src)
        self.assertNotIn("fill_limit_order", src)


# ============================================================ HTTP layer
class EndpointTests(LimitOrderTestCase):
    @classmethod
    def setUpClass(cls):
        import main                                   # heavy import, shared across the class
        cls.main = main

    def _req(self, **kw):
        base = dict(ticker=TICKER, position_type="LONG", quantity=10, entry_price=100.0,
                    order_type="LIMIT", limit_price=95.0)
        base.update(kw)
        return schemas.PlaceOrderRequest(**base)

    def _place_ep(self, market=100.0, **kw):
        with patch("execution_engine.price_monitor.resolve_execution_price", return_value=market):
            return self.main.place_order(order=self._req(**kw), current_user=self.user, db=self.db)

    def _call(self, fn, **kw):
        return getattr(fn, "__wrapped__", fn)(request=None, current_user=self.user, db=self.db, **kw)

    # -- placement
    def test_queued_limit_response(self):
        r = self._place_ep(limit_price=95.0, quantity=10)
        self.assertTrue(r["is_pending"])
        self.assertFalse(r["filled"])
        self.assertEqual(r["status"], "PENDING")
        self.assertIsNone(r["position_id"])
        self.assertIsNotNone(r["order_id"])
        self.assertEqual(r["limit_price"], 95.0)
        self.assertEqual(r["reserved"], 950.0)
        self.assertAlmostEqual(r["balance"], self.START_BALANCE - 950.0, places=2)
        self.assertFalse(r["is_duplicate"])
        self.assertEqual(r["order_type"], "LIMIT")

    def test_marketable_limit_response(self):
        r = self._place_ep(limit_price=105.0, quantity=10)
        self.assertTrue(r["filled"])
        self.assertFalse(r["is_pending"])
        self.assertEqual(r["status"], "FILLED")
        self.assertIsNotNone(r["position_id"])
        self.assertIsNone(r["order_id"])
        self.assertEqual(r["execution_price"], 100.0)
        self.assertAlmostEqual(r["balance"], self.START_BALANCE - 1000.0, places=2)

    def test_the_client_entry_price_never_decides_a_limit_fill(self):
        r = self._place_ep(limit_price=105.0, quantity=1, entry_price=1.0)          # claims it is 1.0
        self.assertEqual(r["execution_price"], 100.0)

    def test_limit_price_is_required_for_a_limit_order(self):
        with self.assertRaises(self.main.HTTPException) as cm:
            self._place_ep(limit_price=None)
        self.assertEqual(cm.exception.status_code, 400)

    def test_unknown_order_type_is_rejected(self):
        with self.assertRaises(self.main.HTTPException) as cm:
            self._place_ep(order_type="STOP")
        self.assertEqual(cm.exception.status_code, 400)

    def test_order_type_is_case_insensitive(self):
        r = self._place_ep(order_type="limit", limit_price=95.0)
        self.assertTrue(r["is_pending"])

    def test_closed_market_is_said_plainly(self):
        with patch("exchange_calendar.nse_calendar.is_market_open", return_value=False):
            with self.assertRaises(self.main.HTTPException) as cm:
                self._place_ep()
        self.assertEqual(cm.exception.status_code, 400)
        self.assertIn("Market is closed", cm.exception.detail)
        self.assertEqual(self._orders(), [])

    def test_no_fresh_market_price_is_a_409(self):
        with patch("execution_engine.price_monitor.resolve_execution_price", return_value=None):
            with self.assertRaises(self.main.HTTPException) as cm:
                self.main.place_order(order=self._req(), current_user=self.user, db=self.db)
        self.assertEqual(cm.exception.status_code, 409)
        self.assertEqual(self._orders(), [])

    def test_service_rejection_becomes_a_400_with_its_reason(self):
        with self.assertRaises(self.main.HTTPException) as cm:
            self._place_ep(take_profit=94.0)
        self.assertEqual(cm.exception.status_code, 400)
        self.assertIn("Take Profit must be above", cm.exception.detail)

    def test_balance_too_low_is_a_400(self):
        with self.assertRaises(self.main.HTTPException) as cm:
            self._place_ep(quantity=10_000_000)
        self.assertEqual(cm.exception.status_code, 400)
        self.assertIn("Insufficient balance", cm.exception.detail)

    def test_negative_limit_price_fails_schema_validation(self):
        with self.assertRaises(Exception):
            self._req(limit_price=-1.0)
        with self.assertRaises(Exception):
            self._req(limit_price=0)

    def test_duplicate_submit_returns_the_original_order(self):
        r1 = self._place_ep(client_order_id="EP-1")
        bal = r1["balance"]
        r2 = self._place_ep(client_order_id="EP-1")
        self.assertTrue(r2["is_duplicate"])
        self.assertEqual(r2["order_id"], r1["order_id"])
        self.assertEqual(r2["balance"], bal)
        self.assertEqual(len(self._orders()), 1)

    def test_duplicate_submit_after_the_fill_returns_the_position(self):
        r1 = self._place_ep(client_order_id="EP-2")
        self._tick(94.0)
        r2 = self._place_ep(client_order_id="EP-2")
        self.assertTrue(r2["is_duplicate"])
        self.assertTrue(r2["filled"])
        self.assertEqual(r2["position_id"], self._positions()[0].id)
        self.assertEqual(len(self._positions()), 1)
        self.assertEqual(len(self._orders()), 1)

    def test_duplicate_marketable_limit_returns_the_original_position(self):
        r1 = self._place_ep(limit_price=105.0, client_order_id="EP-3")
        r2 = self._place_ep(limit_price=105.0, client_order_id="EP-3")
        self.assertTrue(r2["is_duplicate"])
        self.assertEqual(r2["position_id"], r1["position_id"])
        self.assertEqual(len(self._positions()), 1)

    # -- MARKET is untouched
    def test_market_orders_behave_exactly_as_before(self):
        with patch("execution_engine.price_monitor.resolve_execution_price", return_value=100.0):
            r = self.main.place_order(
                order=schemas.PlaceOrderRequest(ticker=TICKER, position_type="LONG", quantity=10, entry_price=1.0,
                                                take_profit=110.0, stop_loss=90.0, client_order_id="M-1"),
                current_user=self.user, db=self.db)
        self.assertEqual(set(r), {"message", "is_amo", "position_id", "order_id", "balance", "is_duplicate"},
                         "the market response keeps its original shape")
        self.assertIsNotNone(r["position_id"])
        self.assertFalse(r["is_duplicate"])
        p = self._positions()[0]
        self.assertEqual((p.entry_price, p.total_investment), (100.0, 1000.0))
        self.assertAlmostEqual(self._balance(), self.START_BALANCE - 1000.0, places=2)
        self.assertEqual(self._orders(), [], "a market order queues nothing")

    def test_a_stray_limit_price_on_a_market_order_is_ignored(self):
        with patch("execution_engine.price_monitor.resolve_execution_price", return_value=100.0):
            r = self.main.place_order(
                order=schemas.PlaceOrderRequest(ticker=TICKER, position_type="LONG", quantity=1, entry_price=1.0,
                                                order_type="MARKET", limit_price=50.0),
                current_user=self.user, db=self.db)
        self.assertIsNotNone(r["position_id"])
        self.assertEqual(self._positions()[0].entry_price, 100.0)

    def test_the_market_path_still_works_when_the_market_is_closed_check_fails(self):
        with patch("exchange_calendar.nse_calendar.is_market_open", return_value=False), \
             patch("execution_engine.price_monitor.resolve_execution_price", return_value=100.0):
            with self.assertRaises(self.main.HTTPException) as cm:
                self.main.place_order(
                    order=schemas.PlaceOrderRequest(ticker=TICKER, position_type="LONG", quantity=1, entry_price=1.0),
                    current_user=self.user, db=self.db)
        self.assertEqual(cm.exception.status_code, 400)
        self.assertIn("Market is closed", cm.exception.detail)

    def test_the_legacy_open_route_will_not_turn_a_limit_into_a_market_fill(self):
        import routers.trade_router as tr
        fn = getattr(tr.open_position, "__wrapped__", tr.open_position)
        with patch("execution_engine.price_monitor.resolve_execution_price", return_value=100.0):
            with self.assertRaises(self.main.HTTPException) as cm:
                fn(request=None, req=self._req(), db=self.db, current_user=self.user)
        self.assertEqual(cm.exception.status_code, 400)
        self.assertEqual(self._positions(), [])
        self.assertEqual(self._balance(), self.START_BALANCE)

    # -- pending list
    def test_pending_orders_lists_only_the_users_waiting_limit_orders(self):
        other = self._mk_user("other@example.com")
        a = self._queue(side="LONG", qty=10, limit=95.0, tp=99.0, sl=90.0)
        b = self._queue(side="SHORT", qty=2, limit=110.0)
        self._queue(limit=80.0, user=other)
        done = self._queue(limit=70.0)
        TradingService.cancel_limit_order(self.db, self.user.user_id, done.id)
        self._place(side="LONG", limit=105.0, market=100.0, tp=110.0, sl=95.0)       # TP/SL rows are not "pending orders"
        r = self._call(self.main.get_pending_orders)
        self.assertEqual({o["id"] for o in r["orders"]}, {a.id, b.id})
        self.assertEqual(r["count"], 2)
        self.assertEqual(r["max_pending"], 20)
        self.assertEqual(r["reserved"], 950.0 + 220.0)
        row = next(o for o in r["orders"] if o["id"] == a.id)
        self.assertEqual((row["ticker"], row["position_type"], row["quantity"], row["limit_price"],
                          row["take_profit"], row["stop_loss"], row["reserved"], row["status"]),
                         (TICKER, "LONG", 10, 95.0, 99.0, 90.0, 950.0, "PENDING"))
        self.assertEqual(row["expires_at"], _today_at(15, 30).isoformat())
        self.assertTrue(row["created_at"])
        self.assertEqual(row["stock_name"], "Infosys")

    def test_pending_orders_empty(self):
        r = self._call(self.main.get_pending_orders)
        self.assertEqual((r["orders"], r["count"], r["reserved"]), ([], 0, 0))

    def test_a_filled_order_leaves_the_pending_list(self):
        self._queue(limit=95.0)
        self._tick(95.0)
        self.assertEqual(self._call(self.main.get_pending_orders)["count"], 0)

    # -- cancel
    def test_cancel_endpoint_refunds_and_reports_the_balance(self):
        order = self._queue(side="LONG", qty=10, limit=95.0)
        r = self._call(self.main.cancel_order, req=schemas.CancelOrderRequest(order_id=order.id))
        self.assertEqual((r["order_id"], r["status"], r["refunded"]), (order.id, "CANCELLED", 950.0))
        self.assertAlmostEqual(r["balance"], self.START_BALANCE, places=2)
        self.assertEqual(r["virtual_balance"], r["balance"])

    def test_cancel_endpoint_is_a_404_for_unknown_filled_or_foreign_orders(self):
        other = self._mk_user("other@example.com")
        mine = self._queue(limit=95.0)
        theirs = self._queue(limit=95.0, user=other)
        for oid in (999999, theirs.id):
            with self.subTest(order_id=oid):
                with self.assertRaises(self.main.HTTPException) as cm:
                    self._call(self.main.cancel_order, req=schemas.CancelOrderRequest(order_id=oid))
                self.assertEqual(cm.exception.status_code, 404)
        self._call(self.main.cancel_order, req=schemas.CancelOrderRequest(order_id=mine.id))
        with self.assertRaises(self.main.HTTPException) as cm:                          # already cancelled
            self._call(self.main.cancel_order, req=schemas.CancelOrderRequest(order_id=mine.id))
        self.assertEqual(cm.exception.status_code, 404)
        self.assertEqual(self._orders()[1].status, "PENDING", "the other user's order was never touched")

    def test_cancel_request_rejects_a_non_positive_id(self):
        with self.assertRaises(Exception):
            schemas.CancelOrderRequest(order_id=0)

    # -- routing / CSRF
    def test_new_routes_exist_with_the_right_protection(self):
        routes = {(r.path, m): r for r in self.main.app.routes if hasattr(r, "methods") for m in r.methods}
        cancel = routes[("/api/trade/cancel-order", "POST")]
        pending = routes[("/api/trade/pending-orders", "GET")]
        self.assertIn(self.main.validate_csrf, [d.dependency for d in cancel.dependencies],
                      "cancel-order is CSRF protected like place-order")
        self.assertIn(self.main.validate_csrf,
                      [d.dependency for d in routes[("/api/trade/place-order", "POST")].dependencies])
        # both need a signed-in user
        for route in (cancel, pending):
            deps = {c.call for c in route.dependant.dependencies}
            self.assertIn(self.main.auth.get_current_user, deps)

    def test_cancel_without_a_csrf_token_is_rejected_before_anything_happens(self):
        from fastapi.testclient import TestClient
        order = self._queue(limit=95.0)
        client = TestClient(self.main.app)               # no `with`: startup tasks are not run
        resp = client.post("/api/trade/cancel-order", json={"order_id": order.id})
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(self._orders()[0].status, "PENDING")


# ============================================================ database not migrated yet
LEGACY_ORDERS_DDL = """
CREATE TABLE orders (
    id INTEGER PRIMARY KEY, position_id INTEGER, user_id INTEGER NOT NULL, ticker VARCHAR(50) NOT NULL,
    stock_name VARCHAR(255), order_type VARCHAR(20) NOT NULL, position_type VARCHAR(10), quantity INTEGER,
    trigger_price FLOAT NOT NULL, execution_price FLOAT, take_profit FLOAT, stop_loss FLOAT, locked_amount FLOAT,
    status VARCHAR(20), created_at DATETIME, executed_at DATETIME
)"""


class UnmigratedDatabaseTests(unittest.TestCase):
    """The incident this guards: the code was restarted BEFORE Alembic e7c3a9d1b5f2 had added
    orders.client_order_id. A plain mapped column is part of every `SELECT ... FROM orders`, so TP/SL
    execution, place-order and open-positions all died with "column orders.client_order_id does not
    exist". The column is deferred and the limit feature checks the schema, so on such a database
    everything that existed before keeps working and ONLY limit orders report themselves unavailable."""

    def setUp(self):
        _reset_limit_schema()
        self.engine = create_engine("sqlite:///:memory:")
        with self.engine.begin() as c:
            c.exec_driver_sql(LEGACY_ORDERS_DDL)                    # an `orders` table exactly as it was before the migration
        Base.metadata.create_all(self.engine)                       # every other table; `orders` already exists, so it is left alone
        self.Session = sessionmaker(bind=self.engine)
        self.db = self.Session()
        self.user = models.User(email="legacy@example.com", password_hash="x", virtual_balance=100000.0)
        self.db.add(self.user)
        self.db.commit()
        self.db.refresh(self.user)
        self.now = _today_at(11, 0)
        self.sql = []
        from sqlalchemy import event
        event.listen(self.engine, "before_cursor_execute", lambda conn, cur, stmt, params, ctx, many: self.sql.append(stmt))
        self._patches = [
            patch("exchange_calendar.nse_calendar.is_market_open", return_value=True),
            patch("trade_service.get_ist_now", side_effect=lambda: self.now),
            patch("database.get_ist_now", side_effect=lambda: self.now),
            patch("database.SessionLocal", self.Session),
            patch.object(execution_engine.user_ws_manager, "send_personal_message", new=AsyncMock()),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self):
        for p in reversed(self._patches):
            p.stop()
        self.db.close()
        self.engine.dispose()
        _reset_limit_schema()                                       # the next test class brings a migrated database

    def _mentions_the_column(self):
        import re
        return [s for s in self.sql if "client_order_id" in s and re.search(r"\borders\b", s)]

    def test_market_order_with_tp_sl_and_the_position_lists_work(self):
        position, msg, _ = TradingService.open_position(
            db=self.db, user_id=self.user.user_id, ticker=TICKER, position_type="LONG", quantity=10,
            entry_price=100.0, take_profit=110.0, stop_loss=90.0, stock_name="Infosys")
        self.assertIsNotNone(position, msg)
        legs = TradingService.get_orders_for_positions(self.db, [position.id])[position.id]
        self.assertEqual((legs["TP"].trigger_price, legs["SL"].trigger_price), (110.0, 90.0))
        self.assertEqual(self._mentions_the_column(), [], "no orders query may name the new column")

    def test_the_tp_engine_runs_a_full_cycle_without_errors(self):
        import contextlib, io
        position, _, _ = TradingService.open_position(
            db=self.db, user_id=self.user.user_id, ticker=TICKER, position_type="LONG", quantity=10,
            entry_price=100.0, take_profit=110.0, stop_loss=90.0, stock_name="Infosys")
        pm = execution_engine.price_monitor
        out = io.StringIO()

        async def go():
            with patch.object(pm, "get_current_prices", new=AsyncMock(return_value={TICKER: 111.0})), \
                 patch.object(pm, "_is_market_open", return_value=True), \
                 patch.object(pm, "_reconcile_execution_subscriptions"):
                await pm.check_pending_orders()

        with contextlib.redirect_stdout(out):
            asyncio.run(go())
        self.db.expire_all()
        self.assertEqual(self.db.query(models.Position).first().status, "CLOSED", out.getvalue())
        self.assertNotIn("Error", out.getvalue(), "the engine (incl. limit-order expiry) must not log errors")
        self.assertEqual(self._mentions_the_column(), [])

    def test_limit_orders_are_unavailable_not_a_server_error(self):
        self.assertFalse(TradingService.limit_orders_ready(self.db))
        position, msg, order = TradingService.place_limit_order(
            db=self.db, user_id=self.user.user_id, ticker=TICKER, position_type="LONG", quantity=1,
            limit_price=95.0, market_price=100.0, client_order_id="K")
        self.assertEqual((position, order), (None, None))
        self.assertEqual(msg, TradingService.LIMIT_UNAVAILABLE_MESSAGE)
        self.assertEqual(self.db.query(models.User).first().virtual_balance, 100000.0)

    def test_the_limit_endpoints_answer_503_until_the_migration_is_applied(self):
        import main
        req = schemas.PlaceOrderRequest(ticker=TICKER, position_type="LONG", quantity=1, entry_price=100.0,
                                        order_type="LIMIT", limit_price=95.0, client_order_id="K")
        with patch("execution_engine.price_monitor.resolve_execution_price", return_value=100.0):
            with self.assertRaises(main.HTTPException) as cm:
                main.place_order(order=req, current_user=self.user, db=self.db)
        self.assertEqual(cm.exception.status_code, 503)
        pending = getattr(main.get_pending_orders, "__wrapped__", main.get_pending_orders)
        with self.assertRaises(main.HTTPException) as cm:
            pending(request=None, current_user=self.user, db=self.db)
        self.assertEqual(cm.exception.status_code, 503)

    def test_market_orders_through_the_endpoint_still_work(self):
        import main
        req = schemas.PlaceOrderRequest(ticker=TICKER, position_type="LONG", quantity=1, entry_price=100.0,
                                        take_profit=110.0, stop_loss=90.0, client_order_id="M-1")
        with patch("execution_engine.price_monitor.resolve_execution_price", return_value=100.0):
            r = main.place_order(order=req, current_user=self.user, db=self.db)
        self.assertIsNotNone(r["position_id"])

    def test_the_feature_switches_itself_on_once_the_column_exists(self):
        self.assertFalse(TradingService.limit_orders_ready(self.db))
        with self.engine.begin() as c:                              # what `alembic upgrade head` does
            c.exec_driver_sql("ALTER TABLE orders ADD COLUMN client_order_id VARCHAR(64)")
        self.assertFalse(TradingService.limit_orders_ready(self.db), "re-checked only every few seconds")
        TradingService._limit_schema["checked"] -= TradingService.LIMIT_SCHEMA_RECHECK_SECONDS + 1
        self.assertTrue(TradingService.limit_orders_ready(self.db))
        position, msg, order = TradingService.place_limit_order(
            db=self.db, user_id=self.user.user_id, ticker=TICKER, position_type="LONG", quantity=10,
            limit_price=95.0, market_price=100.0, stock_name="Infosys", client_order_id="K-NOW")
        self.assertIsNotNone(order, msg)
        self.assertEqual(order.locked_amount, 950.0)

    def test_the_orders_column_is_on_the_table_but_not_mapped_on_the_orm_class(self):
        """A mapped column is named by every SELECT and INSERT on orders (even a deferred one is listed in the
        INSERT), which is what broke an unmigrated database. It stays on the TABLE for DDL and the unique key."""
        from sqlalchemy import inspect as sa_inspect, UniqueConstraint
        self.assertNotIn("client_order_id", sa_inspect(models.Order).attrs)
        self.assertFalse(hasattr(models.Order, "client_order_id"))
        self.assertIn("client_order_id", models.Order.__table__.c)
        self.assertIs(models.ORDER_CLIENT_ORDER_ID, models.Order.__table__.c.client_order_id)
        uniques = {c.name: [col.name for col in c.columns] for c in models.Order.__table__.constraints if isinstance(c, UniqueConstraint)}
        self.assertEqual(uniques, {"uix_orders_user_client_order": ["user_id", "client_order_id"]})


if __name__ == "__main__":
    unittest.main()
