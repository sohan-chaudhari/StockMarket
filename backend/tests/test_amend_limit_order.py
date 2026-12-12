"""Moving the target / stop-loss of a pending limit order (the chart drags them)."""
import unittest
from unittest.mock import patch

import schemas
from tests.test_limit_orders import LimitOrderTestCase, EndpointTests
from trade_service import TradingService


class AmendTests(LimitOrderTestCase):
    def test_levels_move_and_funds_stay_reserved(self):
        order = self._queue(side="LONG", qty=10, limit=95.0, tp=110.0, sl=90.0)
        before = self._balance()
        amended, msg = TradingService.amend_limit_order(self.db, self.user.user_id, order.id, take_profit=120.0, stop_loss=92.0)
        self.assertIsNotNone(amended, msg)
        self.assertEqual((amended.take_profit, amended.stop_loss), (120.0, 92.0))
        self.assertEqual(amended.trigger_price, 95.0)
        self.assertAlmostEqual(self._balance(), before, places=2)

    def test_one_level_can_move_alone(self):
        order = self._queue(side="LONG", limit=95.0, tp=110.0, sl=90.0)
        amended, msg = TradingService.amend_limit_order(self.db, self.user.user_id, order.id, take_profit=115.0)
        self.assertEqual((amended.take_profit, amended.stop_loss), (115.0, 90.0))

    def test_wrong_side_levels_are_refused_for_long_and_short(self):
        long_o = self._queue(side="LONG", limit=95.0, tp=110.0, sl=90.0)
        short_o = self._queue(side="SHORT", limit=105.0, market=100.0, tp=95.0, sl=110.0)
        cases = [(long_o, dict(take_profit=94.0)), (long_o, dict(stop_loss=96.0)),
                 (short_o, dict(take_profit=106.0)), (short_o, dict(stop_loss=104.0))]
        for o, kw in cases:
            with self.subTest(order=o.id, **kw):
                amended, msg = TradingService.amend_limit_order(self.db, self.user.user_id, o.id, **kw)
                self.assertIsNone(amended)
                self.assertIn("must be", msg)
        self.assertEqual(self._orders()[0].take_profit, 110.0)

    def test_refused_when_the_market_is_closed(self):
        order = self._queue(limit=95.0, tp=110.0, sl=90.0)
        with patch("exchange_calendar.nse_calendar.is_market_open", return_value=False):
            amended, msg = TradingService.amend_limit_order(self.db, self.user.user_id, order.id, take_profit=120.0)
        self.assertIsNone(amended)
        self.assertIn("Market is closed", msg)
        self.assertEqual(self._orders()[0].take_profit, 110.0)

    def test_filled_cancelled_foreign_or_unknown_orders_are_not_touched(self):
        other = self._mk_user("other@example.com")
        theirs = self._queue(limit=95.0, tp=110.0, sl=90.0, user=other)
        mine = self._queue(limit=95.0, tp=110.0, sl=90.0)
        TradingService.cancel_limit_order(self.db, self.user.user_id, mine.id)
        for uid, oid in ((self.user.user_id, mine.id), (self.user.user_id, theirs.id), (self.user.user_id, 999999)):
            with self.subTest(order=oid):
                amended, msg = TradingService.amend_limit_order(self.db, uid, oid, take_profit=120.0)
                self.assertIsNone(amended)
                self.assertIn("not found", msg.lower())
        self.assertEqual(self._orders()[1].take_profit, 110.0)

    def test_nothing_or_non_positive_levels_are_refused(self):
        order = self._queue(limit=95.0, tp=110.0, sl=90.0)
        for kw in (dict(), dict(take_profit=0.0), dict(stop_loss=-1.0)):
            with self.subTest(**kw):
                self.assertIsNone(TradingService.amend_limit_order(self.db, self.user.user_id, order.id, **kw)[0])

    def test_the_levels_carry_onto_the_position_when_it_fills(self):
        order = self._queue(side="LONG", limit=95.0, tp=110.0, sl=90.0)
        TradingService.amend_limit_order(self.db, self.user.user_id, order.id, take_profit=125.0, stop_loss=93.0)
        self._tick(95.0)
        pos = self._positions()[0]
        self.assertEqual((pos.take_profit, pos.stop_loss), (125.0, 93.0))


class AmendEndpointTests(EndpointTests):
    def test_endpoint_updates_and_reports_the_levels(self):
        order = self._queue(side="LONG", limit=95.0, tp=110.0, sl=90.0)
        r = self._call(self.main.amend_order, req=schemas.AmendOrderRequest(order_id=order.id, take_profit=120.0, stop_loss=91.0))
        self.assertEqual((r["order_id"], r["take_profit"], r["stop_loss"]), (order.id, 120.0, 91.0))

    def test_endpoint_status_codes(self):
        order = self._queue(side="LONG", limit=95.0, tp=110.0, sl=90.0)
        with self.assertRaises(self.main.HTTPException) as cm:                        # wrong side
            self._call(self.main.amend_order, req=schemas.AmendOrderRequest(order_id=order.id, take_profit=90.0))
        self.assertEqual(cm.exception.status_code, 400)
        with self.assertRaises(self.main.HTTPException) as cm:                        # unknown order
            self._call(self.main.amend_order, req=schemas.AmendOrderRequest(order_id=999999, take_profit=120.0))
        self.assertEqual(cm.exception.status_code, 404)

    def test_request_rejects_a_non_positive_id(self):
        with self.assertRaises(Exception):
            schemas.AmendOrderRequest(order_id=0, take_profit=1.0)


if __name__ == "__main__":
    unittest.main()
