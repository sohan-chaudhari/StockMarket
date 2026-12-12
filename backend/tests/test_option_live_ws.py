"""Phase 2C.3 -- live option premium push (delta frames).

These are pure-logic tests: the broker socket is replaced by a fake service that
only exposes the shapes ``option_live_ws`` reads (``latest_option_ticks``, its
lock, and the subscribe/unsubscribe calls). No network, no database.

The properties under test are the ones that decide whether the chain looks live
or dead:

  * first frame bootstraps every contract, later frames carry only changes;
  * a throttled cycle must NOT lose a change (the reference's own bug class);
  * a frozen quote outside market hours must never read as live;
  * the broker's ~200-token cap is respected.
"""

import threading
import time

import pytest

import option_live_ws as ws


class FakeService:
    def __init__(self):
        self.latest_option_ticks = {}
        self.latest_option_ticks_lock = threading.RLock()
        self.subscribed = []
        self.unsubscribed = []

    def subscribe_option_contracts(self, contracts):
        self.subscribed.extend(contracts)
        return {"subscribed": [c["symbol"] for c in contracts], "skipped": [], "rejected": None}

    def unsubscribe_option_contracts(self, symbols):
        self.unsubscribed.extend(symbols)
        return {"unsubscribed": list(symbols)}


@pytest.fixture()
def svc(monkeypatch):
    fake = FakeService()
    monkeypatch.setattr(ws, "_service", lambda: fake)
    ws.reset()
    yield fake
    ws.reset()


def tick(ltp, oi, age=0.0):
    now = time.time()
    return {"ltp": ltp, "oi": oi, "_received_ts": now - age}


def put(fake, token_symbol_pairs):
    with fake.latest_option_ticks_lock:
        for symbol, value in token_symbol_pairs.items():
            fake.latest_option_ticks[symbol] = value


def watch_tokens(token_to_symbol):
    """Bypass the master lookup: set the watch set directly."""
    with ws._LOCK:
        ws._watched.clear()
        ws._watched.update(token_to_symbol)


# ---------------------------------------------------------------------------


def test_publish_is_silent_when_nothing_is_watched(svc):
    assert ws.publish(now=time.time()) is None


def test_first_frame_bootstraps_then_only_changes_are_sent(svc):
    watch_tokens({"111": "NIFTY09NOV2623700CE", "222": "NIFTY09NOV2623700PE"})
    put(svc, {"NIFTY09NOV2623700CE": tick(30.5, 1000),
              "NIFTY09NOV2623700PE": tick(25.0, 2000)})

    first = ws.publish(now=time.time())
    assert sorted(row[0] for row in first) == ["111", "222"], "bootstrap sends the whole window"

    # Nothing moved: no frame at all (and no wasted bytes).
    assert ws.publish(now=time.time() + 1.0) is None

    put(svc, {"NIFTY09NOV2623700PE": tick(26.5, 2000)})
    frame = ws.publish(now=time.time() + 2.0)
    assert frame == [["222", 26.5, 2000]], "only the contract that moved is sent"


def test_a_throttled_cycle_never_loses_a_change(svc):
    """The signature may only advance when a frame is actually built."""
    watch_tokens({"111": "NIFTY09NOV2623700CE"})
    put(svc, {"NIFTY09NOV2623700CE": tick(30.0, 1000)})
    ws.publish(now=time.time())                       # bootstrap, arms the throttle

    put(svc, {"NIFTY09NOV2623700CE": tick(31.0, 1000)})
    base = time.time() + 10.0
    assert ws.publish(now=base) == [["111", 31.0, 1000]]

    # A change that lands INSIDE the throttle window must still be delivered on
    # the next allowed frame -- not dropped because an earlier cycle was skipped.
    put(svc, {"NIFTY09NOV2623700CE": tick(32.0, 1200)})
    assert ws.publish(now=base + 0.05) is None, "throttled"
    assert ws.publish(now=base + 0.5) == [["111", 32.0, 1200]], "carried, not swallowed"


def test_oi_change_alone_is_a_frame(svc):
    watch_tokens({"111": "NIFTY09NOV2623700CE"})
    put(svc, {"NIFTY09NOV2623700CE": tick(30.0, 1000)})
    ws.publish(now=time.time())
    put(svc, {"NIFTY09NOV2623700CE": tick(30.0, 1500)})
    assert ws.publish(now=time.time() + 1.0) == [["111", 30.0, 1500]]


def test_a_frozen_quote_is_never_published_as_live(svc):
    watch_tokens({"111": "NIFTY09NOV2623700CE"})
    put(svc, {"NIFTY09NOV2623700CE": tick(30.0, 1000, age=ws._MAX_TICK_AGE + 5)})
    assert ws.publish(now=time.time()) is None


def test_zero_or_missing_ltp_is_skipped(svc):
    watch_tokens({"111": "A", "222": "B", "333": "C"})
    put(svc, {"A": tick(0, 10), "B": {"oi": 5}, "C": tick(12.5, 30)})
    frame = ws.publish(now=time.time())
    assert frame == [["333", 12.5, 30]]


def test_the_token_budget_leaves_room_for_the_equity_feed():
    """The ~200-token cap is PER CONNECTION and equities share the socket, so the
    chain must claim only part of it rather than starving the equity feed."""
    assert 0 < ws.MAX_TOKENS < 200
    assert ws.MAX_TOKENS == 120


def test_stats_reports_the_bounds(svc):
    info = ws.stats()
    assert info["watching"] == 0
    assert info["max_tokens"] == ws.MAX_TOKENS
    assert info["min_interval_sec"] == 0.4
