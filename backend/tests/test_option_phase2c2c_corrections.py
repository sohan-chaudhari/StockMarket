"""Phase 2C.2C -- corrections for the independent 2C.2B review.

Covers the three Medium findings and the safe low-priority ones:

    M1  live authorization state (no "Live" badge when unauthorized)
    M2  per-key single-flight in live_chain
    M3  WS disable unsubscribes; reconnect cannot revive a disabled feed
    L1  strike precision (no 54321.700000000004)
    L2  merge issue attribution happens before duplicate keying
    L3  status:false classified from the message, ambiguity stays ambiguous
    L4  unmatched quote token counting

All transports are fakes; no socket, no broker, no database.
"""

import json
import os
import threading
import time
import unittest
from datetime import date

import pytest

import angelone_service as asm
import option_chain_merge as merge
import option_chain_service as svc
import option_instruments as oi
import option_live_service as live
import option_provider as prov

AS_OF = date(2026, 11, 1)
EXPIRY = date(2026, 12, 29)
SESSION = prov.ProviderSession(jwt_token="synthetic.jwt", api_key="synthetic-key")
ENV_KEYS = ("OPTIONS_ENABLED", "OPTIONS_DATA_MODE", "OPTIONS_LIVE_AUTHORIZED",
            "OPTIONS_LIVE_VERIFIED", "OPTIONS_WS_ENABLED",
            live.LIVE_CACHE_TTL_ENV)


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

def _master_rows():
    rows = []
    for i, strike in enumerate((24000, 24100, 24200)):
        for j, opt in enumerate(("CE", "PE")):
            rows.append({"token": str(900001 + i * 10 + j),
                         "symbol": "NIFTY29DEC26%d%s" % (strike, opt),
                         "name": "NIFTY", "expiry": "29DEC2026",
                         "strike": "%d.000000" % (strike * 100), "lotsize": "50",
                         "instrumenttype": "OPTIDX", "exch_seg": "NFO",
                         "tick_size": "0.050000", "freeze_qty": "0"})
    return rows


@pytest.fixture()
def master_env(tmp_path, monkeypatch):
    path = tmp_path / "instruments_cache.json"
    path.write_text(json.dumps(_master_rows()), encoding="utf-8")
    monkeypatch.setenv(svc.MASTER_PATH_ENV, str(path))
    monkeypatch.setattr(svc, "now_ist_date", lambda: AS_OF)
    oi._reset_cache()
    yield
    oi._reset_cache()


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for key in ENV_KEYS:
        monkeypatch.delenv(key, raising=False)
    yield


class FakeResponse:
    def __init__(self, status=200, body=None, text=""):
        self.status_code = status
        self._body = body
        self.text = text

    def json(self):
        if isinstance(self._body, Exception):
            raise self._body
        return self._body


def greeks_body(rows=None):
    if rows is None:
        rows = [{"name": "NIFTY", "expiry": "29DEC2026", "strikePrice": "24000.000000",
                 "optionType": "CE", "delta": "0.52", "gamma": "0.0012",
                 "theta": "-3.1", "vega": "11.5", "impliedVolatility": "14.25",
                 "tradeVolume": "1200"}]
    return FakeResponse(200, {"status": True, "message": "SUCCESS", "data": rows})


def quote_body(tokens):
    return FakeResponse(200, {"status": True, "data": [
        {"symbolToken": t, "ltp": 120.5, "oi": 15000, "tradeVolume": 4000,
         "bidprice": 120.0, "askprice": 121.0} for t in tokens]})


class CountingTransport:
    """Counts provider calls per endpoint; optionally blocks or fails."""

    def __init__(self, greeks=None, quotes=None, delay=0.0):
        self.greeks_calls = 0
        self.quote_calls = 0
        self.delay = delay
        self.greeks = greeks if greeks is not None else greeks_body()
        self.quotes = quotes
        self.lock = threading.Lock()
        self.gate = None            # optional threading.Event the first call waits on

    def post(self, url, json=None, headers=None, timeout=None):
        with self.lock:
            if url.endswith(prov.OPTION_GREEK_PATH):
                self.greeks_calls += 1
                response = self.greeks
            else:
                self.quote_calls += 1
                tokens = (json or {}).get("exchangeTokens", {}).get("NFO", [])
                response = self.quotes or quote_body(tokens)
        if self.gate is not None:
            self.gate.wait(5)
        if self.delay:
            time.sleep(self.delay)
        if isinstance(response, Exception):
            raise response
        return response


def _live_env(monkeypatch, ttl="30"):
    monkeypatch.setenv(svc.OPTIONS_ENABLED_ENV, "1")
    monkeypatch.setenv(svc.OPTIONS_DATA_MODE_ENV, "live")
    monkeypatch.setenv(svc.OPTIONS_LIVE_AUTHORIZED_ENV, "1")
    monkeypatch.setenv(live.LIVE_CACHE_TTL_ENV, ttl)


@pytest.fixture()
def live_ready(master_env, monkeypatch):
    _live_env(monkeypatch)
    svc.reset_chain_cache()
    live.reset_live_cache()
    live.reset_inflight()
    live.reset_snapshots()
    yield
    svc.reset_chain_cache()
    live.reset_live_cache()
    live.reset_inflight()
    live.reset_snapshots()


# ===========================================================================
# M1 -- authorization state
# ===========================================================================

class TestM1ProviderState(unittest.TestCase):
    def setUp(self):
        for key in ENV_KEYS:
            os.environ.pop(key, None)

    tearDown = setUp

    def _state(self, **env):
        for key in ENV_KEYS:
            os.environ.pop(key, None)
        os.environ.update(env)
        return live.provider_state(), live.provider_status()

    def test_defaults_to_mock(self):
        state, _ = self._state()
        self.assertEqual(state, "mock")

    def test_mock_mode_is_mock(self):
        state, _ = self._state(OPTIONS_ENABLED="1")
        self.assertEqual(state, "mock")

    def test_live_without_authorization_is_not_authorized(self):
        state, status = self._state(OPTIONS_ENABLED="1", OPTIONS_DATA_MODE="live")
        self.assertEqual(state, "not_authorized")
        self.assertNotIn(state, ("live_verified", "live_unverified"))
        self.assertFalse(status["authorized"])
        self.assertEqual(status["mode"], "live")

    def test_live_with_authorization_is_unverified(self):
        state, status = self._state(OPTIONS_ENABLED="1", OPTIONS_DATA_MODE="live",
                                    OPTIONS_LIVE_AUTHORIZED="1")
        self.assertEqual(state, "live_unverified")
        self.assertTrue(status["authorized"])

    def test_live_verified_requires_the_extra_switch(self):
        state, _ = self._state(OPTIONS_ENABLED="1", OPTIONS_DATA_MODE="live",
                               OPTIONS_LIVE_AUTHORIZED="1", OPTIONS_LIVE_VERIFIED="1")
        self.assertEqual(state, "live_verified")

    def test_disabled_live_is_disabled_not_unauthorized(self):
        # PHASE 2C.2D: "feature off" and "authorization missing" need different
        # operator action, so they are now distinct states.
        state, status = self._state(OPTIONS_DATA_MODE="live", OPTIONS_LIVE_AUTHORIZED="1")
        self.assertEqual(state, "disabled")
        self.assertFalse(status["enabled"])

    def test_non_live_mode_is_mode_unsupported(self):
        state, status = self._state(OPTIONS_ENABLED="1", OPTIONS_DATA_MODE="cached")
        self.assertEqual(state, "mode_unsupported")
        self.assertNotIn(state, ("live_verified", "live_unverified"))
        self.assertEqual(status["mode"], "cached")

    def test_unknown_mode_never_reads_live(self):
        state, _ = self._state(OPTIONS_ENABLED="1", OPTIONS_DATA_MODE="prod-live",
                               OPTIONS_LIVE_AUTHORIZED="1")
        self.assertEqual(state, "mock")

    def test_status_exposes_the_flags_the_ui_needs(self):
        _, status = self._state(OPTIONS_ENABLED="1", OPTIONS_DATA_MODE="live")
        for key in ("provider_state", "enabled", "mode", "authorized",
                    "live_verified", "live_cache", "providers"):
            self.assertIn(key, status)
        self.assertNotIn("jwt", json.dumps(status).lower(),
                         "status must not leak credentials")


# ===========================================================================
# M2 -- single-flight
# ===========================================================================

def _run_concurrently(fn, count):
    """Fire `count` callers at once; return (results, errors)."""
    barrier = threading.Barrier(count)
    results, errors = [], []

    def worker(i):
        try:
            barrier.wait(5)
            results.append(fn(i))
        except BaseException as exc:               # noqa: BLE001 - collected
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(count)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(20)
    return results, errors


class TestM2SingleFlight:
    """Plain class: these tests use pytest fixtures (live_ready) directly."""
    def test_eight_concurrent_misses_share_one_provider_fetch(self, live_ready):
        transport = CountingTransport(delay=0.25)

        def call(_i):
            return live.live_chain("NIFTY", EXPIRY, session=SESSION,
                                   http_post=transport.post)

        results, errors = _run_concurrently(call, 8)
        assert not errors, errors
        assert len(results) == 8
        assert transport.greeks_calls == 1, \
            "8 concurrent misses must cause exactly ONE optionGreek fetch (was %d)" % transport.greeks_calls
        assert transport.quote_calls == 1, \
            "the quote fetch must be shared too (was %d)" % transport.quote_calls
        assert live.inflight_info()["in_flight"] == 0, "no call may leave a lock behind"
        assert all(r["strike_count"] == 3 for r in results)

    def test_waiters_get_independent_copies(self, live_ready):
        transport = CountingTransport(delay=0.2)

        def call(_i):
            return live.live_chain("NIFTY", EXPIRY, session=SESSION,
                                   http_post=transport.post)

        results, errors = _run_concurrently(call, 8)
        assert not errors
        for r in results:
            r["strikes"][0]["ce"]["ltp"] = 999999        # mutate one response
        assert live.cached_live("NIFTY", EXPIRY, 20)["strikes"][0]["ce"]["ltp"] != 999999

    def test_different_keys_do_not_block_each_other(self, live_ready):
        transport = CountingTransport()
        transport.gate = threading.Event()               # first fetch blocks
        results = {}

        def slow_call():
            results["wide"] = live.live_chain("NIFTY", EXPIRY, strike_window=20,
                                              session=SESSION, http_post=transport.post)

        t = threading.Thread(target=slow_call)
        t.start()
        time.sleep(0.15)                                 # let the wide call block

        # A different key must complete while the first one is still blocked.
        narrow = live.live_chain("NIFTY", EXPIRY, strike_window=1,
                                 session=SESSION, http_post=transport.post)
        assert narrow["strike_count"] == 3                # window 1 still yields 3 rows here
        assert narrow["cache"]["key"] != live._live_key("NIFTY", EXPIRY, 20)
        transport.gate.set()
        t.join(10)
        assert results.get("wide") is not None
        assert transport.greeks_calls == 2, "two distinct keys need two fetches"

    def test_provider_exception_reaches_every_waiter(self, live_ready):
        transport = CountingTransport(greeks=prov.ProviderThrottled("slow down"), delay=0.15)

        def call(_i):
            return live.live_chain("NIFTY", EXPIRY, session=SESSION,
                                   http_post=transport.post)

        results, errors = _run_concurrently(call, 8)
        assert results == []
        assert len(errors) == 8, errors
        assert all(isinstance(e, prov.ProviderThrottled) for e in errors), \
            [type(e).__name__ for e in errors]
        assert transport.greeks_calls == 1
        assert live.inflight_info()["in_flight"] == 0

    def test_failure_leaves_no_poisoned_cache_and_recovers(self, live_ready):
        broken = CountingTransport(greeks=prov.ProviderUnavailable("down"))
        with pytest.raises(prov.ProviderUnavailable):
            live.live_chain("NIFTY", EXPIRY, session=SESSION, http_post=broken.post)
        assert live.cached_live("NIFTY", EXPIRY, 20) is None, \
            "a failed fetch must never populate the cache"

        healthy = CountingTransport()
        payload = live.live_chain("NIFTY", EXPIRY, session=SESSION, http_post=healthy.post)
        assert payload["strike_count"] == 3
        assert healthy.greeks_calls == 1

    def test_single_flight_does_not_bypass_the_cache(self, live_ready):
        transport = CountingTransport()
        first = live.live_chain("NIFTY", EXPIRY, session=SESSION, http_post=transport.post)
        second = live.live_chain("NIFTY", EXPIRY, session=SESSION, http_post=transport.post)
        assert second["cache"]["hit"] is True
        assert transport.greeks_calls == 1
        assert first["cache"]["hit"] is False


# ===========================================================================
# M3 -- WS disable / reconnect / re-enable
# ===========================================================================

class FakeSocket:
    def __init__(self):
        self.subscribed = []
        self.unsubscribed = []

    def subscribe(self, correlation_id, mode, token_list):
        self.subscribed.append((mode, token_list))

    def unsubscribe(self, correlation_id, mode, token_list):
        self.unsubscribed.append((mode, token_list))


CONTRACTS = [
    {"symbol": "NIFTY29DEC2624000CE", "token": "900001", "exch_seg": "NFO"},
    {"symbol": "NIFTY29DEC2624000PE", "token": "900002", "exch_seg": "NFO"},
]


@pytest.fixture()
def ws_service(monkeypatch):
    service = asm.angelone_service
    service.sws = FakeSocket()
    service.ws_connected = True
    service.subscribed_tokens = set()
    service.subscribed_option_tokens = set()
    service.token_to_ticker_map = {}
    service.token_to_exch_type_map = {}
    service.option_token_to_ticker_map = {}
    service.option_token_to_exch_type_map = {}
    service.subscription_times = {}
    service.option_subscription_max = 200
    service.option_subscriptions_enabled = False
    with service.latest_ticks_lock:
        service.latest_ticks.clear()
    with service.latest_option_ticks_lock:
        service.latest_option_ticks.clear()
    service.on_tick_callback = None
    monkeypatch.setenv("OPTIONS_WS_ENABLED", "1")
    yield service
    service.sws = None
    service.ws_connected = False
    service.option_subscriptions_enabled = False
    with service.latest_ticks_lock:
        service.latest_ticks.clear()
    with service.latest_option_ticks_lock:
        service.latest_option_ticks.clear()


def test_m3_disable_unsubscribes_option_tokens(ws_service):
    service = ws_service
    service.enable_option_subscriptions(True)
    service.subscribe_tickers(["RELIANCE"])
    equity_tokens = set(service.subscribed_tokens)
    service.subscribe_option_contracts(CONTRACTS)
    service._handle_option_tick("NIFTY29DEC2624000CE",
                                {"token": "900001", "last_traded_price": 12000,
                                 "open_interest": 5000})
    assert service.option_token_to_ticker_map

    service.enable_option_subscriptions(False)

    assert service.subscribed_option_tokens == set()
    assert service.option_token_to_ticker_map == {}
    assert service.get_option_tick("NIFTY29DEC2624000CE") is None
    assert service.sws.unsubscribed, "disabling must tell the broker to unsubscribe"
    # equity untouched
    assert set(service.subscribed_tokens) == equity_tokens
    assert "2885" not in service.option_token_to_ticker_map


def test_m3_reconnect_while_disabled_does_not_resubscribe(ws_service):
    service = ws_service
    service.enable_option_subscriptions(True)
    service.subscribe_option_contracts(CONTRACTS)
    service.enable_option_subscriptions(False)
    before = len(service.sws.subscribed)

    tokens, mapping = service._option_resubscribe_snapshot()
    assert tokens == [] and mapping == {}, \
        "a reconnect must not revive a disabled option feed"
    if tokens:
        service._send_subscription(tokens, mode=3, exch_type_map=mapping)
    assert len(service.sws.subscribed) == before


def test_m3_reconnect_while_enabled_does_resubscribe(ws_service):
    service = ws_service
    service.enable_option_subscriptions(True)
    service.subscribe_option_contracts(CONTRACTS)
    tokens, mapping = service._option_resubscribe_snapshot()
    assert sorted(tokens) == ["900001", "900002"]
    assert set(mapping.values()) == {2}, "option tokens stay on exchangeType 2"


def test_m3_re_enable_subscribes_again(ws_service):
    service = ws_service
    service.enable_option_subscriptions(True)
    service.subscribe_option_contracts(CONTRACTS)
    service.enable_option_subscriptions(False)
    assert not service.subscribed_option_tokens

    service.enable_option_subscriptions(True)
    out = service.subscribe_option_contracts(CONTRACTS)
    assert sorted(out["subscribed"]) == ["NIFTY29DEC2624000CE", "NIFTY29DEC2624000PE"]
    mode, groups = service.sws.subscribed[-1]
    assert mode == 3 and groups == [{"exchangeType": 2, "tokens": ["900001", "900002"]}]


def test_m3_disable_keeps_equity_subscription_behaviour(ws_service):
    service = ws_service
    service.enable_option_subscriptions(True)
    service.subscribe_tickers(["RELIANCE"])
    equity_mode = [m for m, _ in service.sws.subscribed][-1]
    service.subscribe_option_contracts(CONTRACTS)
    service.enable_option_subscriptions(False)
    assert service.token_to_ticker_map.get("2885") == "RELIANCE"
    assert equity_mode == 2


# ===========================================================================
# L1 / L2 / L4 -- merge quality
# ===========================================================================

class TestMergeQuality(unittest.TestCase):
    def test_l1_strike_precision(self):
        for value in (54321.7, 24000, 24100.5, 13250.35, 0.05, 78000.55):
            key = merge._strike_key(value, "CE")[0]
            self.assertEqual(key, value, "%r must round-trip exactly" % value)

    def test_l1_no_float_artefact_in_the_payload(self):
        class C:
            def __init__(self, strike):
                self.strike = strike
                self.option_type = "CE"
                self.token = "t1"
                self.symbol = "X"
                self.exch_seg = "NFO"
                self.underlying = "NIFTY"
                self.expiry = EXPIRY
        contracts = {merge._strike_key(54321.7, "CE"): C(54321.7)}
        out = merge.merge_chain(underlying="NIFTY", expiry=EXPIRY,
                                contracts=contracts, as_of=AS_OF)
        self.assertEqual(json.dumps(out["rows"][0]["strike"]), "54321.7")

    def _row(self, strike, opt, und="NIFTY", exp="29DEC2026", iv=14.0):
        return {"strike": strike, "option_type": opt, "iv": iv, "delta": 0.5,
                "gamma": 0.001, "theta": -3.0, "vega": 11.0, "volume": 100,
                "expiry_raw": exp, "underlying_raw": und, "token": None,
                "timestamp": None, "source": "optionGreek", "issues": []}

    def test_l2_expiry_mismatch_is_attributed_correctly(self):
        class C:
            def __init__(self):
                self.strike = 24000; self.option_type = "CE"; self.token = "t"
                self.symbol = "X"; self.exch_seg = "NFO"; self.underlying = "NIFTY"
                self.expiry = EXPIRY
        contracts = {merge._strike_key(24000, "CE"): C()}
        out = merge.merge_chain(
            underlying="NIFTY", expiry=EXPIRY, contracts=contracts,
            greeks_rows=[self._row(24000, "CE", und="BANKNIFTY"),
                         self._row(24000, "CE", exp="31DEC2026")],
            as_of=AS_OF)
        self.assertEqual(out["issues"].get("greeks_underlying_mismatch"), 1)
        self.assertEqual(out["issues"].get("greeks_expiry_mismatch"), 1)
        self.assertNotIn("greeks_duplicate_contract", out["issues"],
                         "a wrong-expiry row must not be billed as a duplicate")

    def test_l2_valid_row_still_wins_over_a_bad_one(self):
        class C:
            def __init__(self):
                self.strike = 24000; self.option_type = "CE"; self.token = "t"
                self.symbol = "X"; self.exch_seg = "NFO"; self.underlying = "NIFTY"
                self.expiry = EXPIRY
        contracts = {merge._strike_key(24000, "CE"): C()}
        out = merge.merge_chain(
            underlying="NIFTY", expiry=EXPIRY, contracts=contracts,
            greeks_rows=[self._row(24000, "CE", exp="31DEC2026"),
                         self._row(24000, "CE", iv=13.5)],
            as_of=AS_OF)
        self.assertAlmostEqual(out["rows"][0]["ce"]["iv"], 13.5)

    def test_l4_unmatched_count_uses_tokens_not_rows(self):
        class C:
            def __init__(self, token):
                self.strike = 24000; self.option_type = "CE"; self.token = token
                self.symbol = "X" + token; self.exch_seg = "NFO"
                self.underlying = "NIFTY"; self.expiry = EXPIRY
        contracts = {merge._strike_key(24000, "CE"): C("known")}
        out = merge.merge_chain(
            underlying="NIFTY", expiry=EXPIRY, contracts=contracts,
            quote_rows=[{"token": "known", "ltp": 1.0},
                        {"token": "stranger", "ltp": 2.0},
                        {"token": "stranger", "ltp": 3.0}],
            as_of=AS_OF)
        self.assertTrue(out["issues"].get("quote_duplicate_token") == 1)
        self.assertEqual(out["stats"]["unmatched_quote_tokens"], 1,
                         "duplicates must not inflate the unmatched count")


# ===========================================================================
# L3 -- status:false classification
# ===========================================================================

class TestL3Classification(unittest.TestCase):
    CASES = [
        ("Invalid Token", "auth"),
        ("Session expired, please login again", "auth"),
        ("Access denied because of exceeding access rate", "rate_limited"),
        ("Too many requests", "rate_limited"),
        ("Something unexpected happened", None),
        ("Access denied", None),                      # ambiguous on its own
        ("", None),
        (None, None),
    ]

    def test_classifier(self):
        for message, expected in self.CASES:
            self.assertEqual(prov.classify_provider_message(message), expected,
                             "message %r" % (message,))

    def _call(self, body):
        def post(*a, **k):
            return FakeResponse(200, body)
        return prov.fetch_option_greek(SESSION, "NIFTY", EXPIRY, http_post=post)

    def test_status_false_auth_maps_to_not_authorized(self):
        with self.assertRaises(prov.ProviderNotAuthorized):
            self._call({"status": False, "message": "Invalid Token"})

    def test_status_false_throttle_maps_to_throttled(self):
        with self.assertRaises(prov.ProviderThrottled):
            self._call({"status": False,
                        "message": "Access denied because of exceeding access rate"})

    def test_status_false_ambiguous_stays_malformed(self):
        with self.assertRaises(prov.ProviderMalformed) as ctx:
            self._call({"status": False, "message": "Access denied"})
        self.assertNotIsInstance(ctx.exception, prov.ProviderNotAuthorized)

    def test_quote_adapter_uses_the_same_classification(self):
        def post(*a, **k):
            return FakeResponse(200, {"status": False, "message": "Invalid Token"})
        with self.assertRaises(prov.ProviderNotAuthorized):
            prov.fetch_quote_full(SESSION, ["900001"], http_post=post)
