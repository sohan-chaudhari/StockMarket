"""
Regression tests for the 2026-07-09 fix pushing paper-order-close events over
SSE (scripts/server/paper_trading_engine.py's close-event queue + _close_order
wiring, and scripts/server/providers.py's price_stream() drain).

Before this, the frontend only learned a position closed on its next poll —
up to 5s stale. _close_order() is the single choke point every exit path
(TP/SL/trailing/HOLD/flip/EOD/manual) already goes through, so publishing
there covers all of them. providers.py's existing SSE loop (already ticking
at least once/sec) drains the per-user queue and pushes immediately.
"""

import importlib
import os
import sys
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))


def _engine_module():
    return importlib.import_module("scripts.server.paper_trading_engine")


def _make_order(**overrides):
    order = {
        "id": 7, "user_id": "user_1", "symbol": "NIFTY",
        "strikeprice": 23500.0, "optiontype": "CE",
        "fill_price": 100.0, "averageprice": 100.0,
        "quantity": 65,
    }
    order.update(overrides)
    return order


class TestCloseEventQueue:
    def setup_method(self):
        # Queue is module-level global state — start each test clean.
        eng = _engine_module()
        eng._pending_close_events.clear()

    def test_publish_then_drain_returns_and_clears(self):
        eng = _engine_module()
        eng._publish_close_event("user_1", {"type": "paper_order_closed", "order_id": 1})
        eng._publish_close_event("user_1", {"type": "paper_order_closed", "order_id": 2})

        events = eng.drain_close_events("user_1")
        assert [e["order_id"] for e in events] == [1, 2]
        # Draining clears the queue.
        assert eng.drain_close_events("user_1") == []

    def test_drain_is_scoped_per_user(self):
        eng = _engine_module()
        eng._publish_close_event("user_1", {"order_id": 1})
        eng._publish_close_event("user_2", {"order_id": 2})

        assert [e["order_id"] for e in eng.drain_close_events("user_1")] == [1]
        assert [e["order_id"] for e in eng.drain_close_events("user_2")] == [2]

    def test_queue_caps_at_max_size(self):
        eng = _engine_module()
        for i in range(eng._MAX_QUEUED_CLOSE_EVENTS + 10):
            eng._publish_close_event("user_1", {"order_id": i})
        events = eng.drain_close_events("user_1")
        assert len(events) == eng._MAX_QUEUED_CLOSE_EVENTS
        # Keeps the most recent ones, not the oldest.
        assert events[-1]["order_id"] == eng._MAX_QUEUED_CLOSE_EVENTS + 9

    def test_drain_of_unknown_user_returns_empty(self):
        eng = _engine_module()
        assert eng.drain_close_events("no_such_user") == []


class TestCloseOrderPublishesEvent:
    def setup_method(self):
        eng = _engine_module()
        eng._pending_close_events.clear()

    def test_successful_close_publishes_event(self):
        eng = _engine_module()
        cur = MagicMock()
        cur.rowcount = 1
        order = _make_order()

        with patch("scripts.server.paper_trading_engine._log_event"), \
             patch("scripts.server.paper_trading_engine._now_str", return_value="2025-07-24T10:00:00"):
            eng._close_order(cur, order, 120.0, "TARGET_HIT")

        events = eng.drain_close_events("user_1")
        assert len(events) == 1
        evt = events[0]
        assert evt["type"] == "paper_order_closed"
        assert evt["order_id"] == 7
        assert evt["symbol"] == "NIFTY"
        assert evt["strike"] == 23500
        assert evt["option_type"] == "CE"
        assert evt["exit_reason"] == "TARGET_HIT"
        assert evt["pnl"] == 1300.0  # (120-100)*65

    def test_concurrent_already_closed_does_not_publish(self):
        """rowcount=0 means a concurrent path already closed this order —
        must not double-publish (or double-credit balance)."""
        eng = _engine_module()
        cur = MagicMock()
        cur.rowcount = 0
        order = _make_order()

        with patch("scripts.server.paper_trading_engine._log_event"), \
             patch("scripts.server.paper_trading_engine._now_str", return_value="2025-07-24T10:00:00"):
            eng._close_order(cur, order, 120.0, "TARGET_HIT")

        assert eng.drain_close_events("user_1") == []
