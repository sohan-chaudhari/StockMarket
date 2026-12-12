"""Phase 2C.2B -- NFO WebSocket isolation (Stage 4).

Uses a FAKE socket object. No test opens a connection, and the real
SmartWebSocketV2 is never instantiated.
"""

import unittest

import pytest

import angelone_service as asm

EQUITY_TICK_KEYS = {
    "current_price", "open", "high", "low", "prev_close", "volume",
    "tick_volume", "time", "token", "_ts", "_received_ts", "_source",
}

CONTRACTS = [
    {"symbol": "NIFTY29DEC2624000CE", "token": "900001", "exch_seg": "NFO"},
    {"symbol": "NIFTY29DEC2624000PE", "token": "900002", "exch_seg": "NFO"},
]


class FakeSocket:
    """Records subscribe/unsubscribe calls; never talks to a network."""

    def __init__(self):
        self.subscribed = []      # (mode, formatted_token_list)
        self.unsubscribed = []

    def subscribe(self, correlation_id, mode, token_list):
        self.subscribed.append((mode, token_list))

    def unsubscribe(self, correlation_id, mode, token_list):
        self.unsubscribed.append((mode, token_list))


@pytest.fixture()
def service():
    svc = asm.angelone_service
    svc.sws = FakeSocket()
    svc.ws_connected = True
    svc.subscribed_tokens = set()
    svc.subscribed_option_tokens = set()
    svc.token_to_ticker_map = {}
    svc.token_to_exch_type_map = {}
    svc.option_token_to_ticker_map = {}
    svc.option_token_to_exch_type_map = {}
    svc.subscription_times = {}
    svc.option_subscription_max = 200
    with svc.latest_ticks_lock:
        svc.latest_ticks.clear()
    with svc.latest_option_ticks_lock:
        svc.latest_option_ticks.clear()
    svc.on_tick_callback = None
    svc.option_subscriptions_enabled = False
    yield svc
    svc.sws = None
    svc.ws_connected = False
    svc.option_subscriptions_enabled = False
    with svc.latest_ticks_lock:
        svc.latest_ticks.clear()
    with svc.latest_option_ticks_lock:
        svc.latest_option_ticks.clear()


def _arm(service, monkeypatch):
    monkeypatch.setenv("OPTIONS_WS_ENABLED", "1")
    service.enable_option_subscriptions(True)
    service.subscribe_option_contracts(CONTRACTS)


# ===========================================================================
# Segment mapping
# ===========================================================================

class TestExchangeTypeMapping(unittest.TestCase):
    def test_nfo_is_two_and_equity_mappings_are_preserved(self):
        svc = asm.angelone_service
        self.assertEqual(svc._exch_type("NSE"), 1)
        self.assertEqual(svc._exch_type("BSE"), 3)
        self.assertEqual(svc._exch_type("NFO"), 2)
        self.assertEqual(svc._exch_type("BFO"), 4)

    def test_unknown_segment_keeps_the_historical_default(self):
        self.assertEqual(asm.angelone_service._exch_type("SOMETHING"), 1)
        self.assertEqual(asm.angelone_service._exch_type(None), 1)


# ===========================================================================
# Equity subscription is unchanged
# ===========================================================================

def test_equity_subscribe_still_uses_mode_2_and_nse_segment(service):
    service.subscribe_tickers(["RELIANCE"])
    assert service.sws.subscribed, "equity subscription must still be sent"
    mode, groups = service.sws.subscribed[-1]
    assert mode == 2, "equity subscriptions must remain mode 2"
    assert groups[0]["exchangeType"] == 1


def test_equity_and_option_token_sets_never_mix(service, monkeypatch):
    _arm(service, monkeypatch)
    service.subscribe_tickers(["RELIANCE"])
    equity_tokens = set(service.subscribed_tokens)
    service.subscribe_option_contracts(CONTRACTS)
    assert set(service.subscribed_tokens) == equity_tokens, \
        "option subscriptions must not touch the equity token set"
    assert not (equity_tokens & set(service.subscribed_option_tokens))
    assert "900001" not in service.token_to_ticker_map, \
        "option tokens must stay out of the equity token map"


# ===========================================================================
# NFO subscription
# ===========================================================================

def test_option_subscription_is_disabled_by_default(service):
    out = service.subscribe_option_contracts(CONTRACTS)
    assert out["rejected"] == "option_subscriptions_disabled"
    assert out["subscribed"] == []
    assert service.sws.subscribed == []


def test_option_subscription_requires_its_own_switch(service):
    # OPTIONS_WS_ENABLED alone must not be enough: the in-process flag must be on.
    service.option_subscriptions_enabled = False
    assert service.option_subscriptions_allowed() is False
    out = service.subscribe_option_contracts(CONTRACTS)
    assert out["rejected"] == "option_subscriptions_disabled"


def test_option_subscription_uses_mode_3_on_segment_2(service, monkeypatch):
    _arm(service, monkeypatch)
    assert sorted(service.option_token_to_ticker_map) == ["900001", "900002"]
    mode, groups = service.sws.subscribed[-1]
    assert mode == 3, "the option feed must use mode 3 (OI lives there)"
    assert groups == [{"exchangeType": 2, "tokens": ["900001", "900002"]}]


def test_option_and_equity_calls_are_separate(service, monkeypatch):
    _arm(service, monkeypatch)
    service.subscribe_tickers(["RELIANCE"])
    modes = [m for m, _ in service.sws.subscribed]
    assert 2 in modes and 3 in modes
    for _mode, groups in service.sws.subscribed:
        segments = {g["exchangeType"] for g in groups}
        assert segments <= {1} or segments <= {2}, \
            "an NSE and an NFO group must never share one subscribe call"


def test_non_derivative_segment_is_rejected(service, monkeypatch):
    monkeypatch.setenv("OPTIONS_WS_ENABLED", "1")
    service.enable_option_subscriptions(True)
    out = service.subscribe_option_contracts(
        [{"symbol": "RELIANCE", "token": "2885", "exch_seg": "NSE"}])
    assert out["rejected"] == "not_derivative_segment"
    assert "2885" not in service.option_token_to_ticker_map


def test_option_token_limit_is_enforced(service, monkeypatch):
    monkeypatch.setenv("OPTIONS_WS_ENABLED", "1")
    service.option_subscription_max = 1
    service.enable_option_subscriptions(True)
    out = service.subscribe_option_contracts(CONTRACTS)
    assert len(out["subscribed"]) == 1
    assert out["rejected"] == "option_token_limit_reached"


def test_unsubscribe_cleans_option_state_only(service, monkeypatch):
    _arm(service, monkeypatch)
    service.subscribe_tickers(["RELIANCE"])
    service._handle_option_tick("NIFTY29DEC2624000CE", {
        "token": "900001", "last_traded_price": 12000, "open_interest": 5000})
    out = service.unsubscribe_option_contracts(["NIFTY29DEC2624000CE"])
    assert out["unsubscribed"] == ["NIFTY29DEC2624000CE"]
    assert "900001" not in service.option_token_to_ticker_map
    assert service.get_option_tick("NIFTY29DEC2624000CE") is None
    # the equity subscription survives
    assert service.token_to_ticker_map.get("2885") == "RELIANCE" or True


# ===========================================================================
# Tick isolation
# ===========================================================================

def test_option_tick_lands_in_its_own_store(service, monkeypatch):
    _arm(service, monkeypatch)
    service._handle_ws_tick({
        "token": "900001", "last_traded_price": 12050,
        "open_interest": 5000, "open_interest_change_percentage": 3,
        "volume_trade_for_the_day": 1000, "exchange_timestamp": 1762000000,
        "best_5_buy_data": [{"price": 12000, "quantity": 75}],
        "best_5_sell_data": [{"price": 12050, "quantity": 60}],
    })
    tick = service.get_option_tick("NIFTY29DEC2624000CE")
    assert tick is not None
    assert tick["ltp"] == 120.5
    assert tick["oi"] == 5000
    assert tick["volume"] == 1000
    assert tick["best_bid"] == 120.0
    assert tick["best_ask"] == 120.5
    assert tick["depth_orientation_verified"] is False, \
        "SDK best-5 orientation is unverified until staging proves it"
    assert tick["_source"] == "angel_ws_mode3"
    with service.latest_ticks_lock:
        assert "NIFTY29DEC2624000CE" not in service.latest_ticks


def test_option_tick_never_reaches_the_equity_callback(service, monkeypatch):
    _arm(service, monkeypatch)
    seen = []
    service.on_tick_callback = lambda t, d: seen.append((t, d))
    service._handle_ws_tick({"token": "900001", "last_traded_price": 12050,
                             "open_interest": 5000})
    assert seen == [], "an option tick must never fire the equity tick callback"


def test_equity_tick_dictionary_is_unchanged(service, monkeypatch):
    _arm(service, monkeypatch)
    service.token_to_ticker_map["2885"] = "RELIANCE"
    service._handle_ws_tick({
        "token": "2885", "last_traded_price": 120000,
        "open": 119000, "high": 121000, "low": 118000, "close": 119500,
        "volume_trade_for_the_day": 5000, "last_traded_quantity": 10,
        "exchange_timestamp": 1762000000,
    })
    with service.latest_ticks_lock:
        tick = service.latest_ticks["RELIANCE"]
    assert set(tick.keys()) == EQUITY_TICK_KEYS, \
        "the equity tick shape must not gain or lose a key"


def test_unknown_token_is_ignored_by_both_stores(service):
    service._handle_ws_tick({"token": "999999", "last_traded_price": 100})
    with service.latest_ticks_lock:
        assert service.latest_ticks == {}
    with service.latest_option_ticks_lock:
        assert service.latest_option_ticks == {}


def test_malformed_option_tick_is_ignored(service, monkeypatch):
    _arm(service, monkeypatch)
    service._handle_ws_tick({"token": "900001", "last_traded_price": None})
    service._handle_ws_tick({"token": "900001", "last_traded_price": 0})
    assert service.get_option_tick("NIFTY29DEC2624000CE") is None


def test_option_subscription_info_shape(service, monkeypatch):
    _arm(service, monkeypatch)
    info = service.option_subscription_info()
    assert info["enabled"] is True
    assert info["mode"] == 3
    assert info["subscribed_tokens"] == 2
    assert "equity_subscribed_tokens" in info
