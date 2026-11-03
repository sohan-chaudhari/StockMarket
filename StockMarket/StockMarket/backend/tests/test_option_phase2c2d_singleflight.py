"""Phase 2C.2D -- single-flight wait budget derived from the leader's real cost.

The old implementation waited a FIXED 45 s and then started its own provider
fetch if the leader was slower. 45 s is shorter than the leader's worst case
(1 optionGreek call + one FULL-quote call per 50-token batch, each up to the
configured timeout, max 30 s), so a slow leader could produce a duplicate
provider request -- exactly what single-flight exists to prevent.

These tests pin the new behaviour:

  * the budget is DERIVED (plan_wait_budget) from the call count and the same
    clamped timeout the adapters use;
  * a follower waits for the LEADER's published budget, not its own;
  * when that budget expires the follower raises SingleFlightTimeout and makes
    NO provider call;
  * leaders always publish an outcome, and the registry is always cleaned.

Every transport is a deterministic fake. No socket, no broker, no database.
"""

import json
import os
import threading
import time
from datetime import date

import pytest

import option_chain_service as svc
import option_instruments as oi
import option_live_service as live
import option_provider as prov

AS_OF = date(2026, 11, 1)
EXPIRY = date(2026, 12, 29)
SESSION = prov.ProviderSession(jwt_token="synthetic.jwt", api_key="synthetic-key")
ENV_KEYS = ("OPTIONS_ENABLED", "OPTIONS_DATA_MODE", "OPTIONS_LIVE_AUTHORIZED",
            "OPTIONS_LIVE_VERIFIED", live.LIVE_CACHE_TTL_ENV)


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

def _master_rows(n_strikes=3):
    rows = []
    token = 900000
    for strike in range(24000, 24000 + n_strikes * 100, 100):
        for opt in ("CE", "PE"):
            token += 1
            rows.append({"token": str(token),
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


@pytest.fixture()
def live_ready(master_env, monkeypatch):
    monkeypatch.setenv(svc.OPTIONS_ENABLED_ENV, "1")
    monkeypatch.setenv(svc.OPTIONS_DATA_MODE_ENV, "live")
    monkeypatch.setenv(svc.OPTIONS_LIVE_AUTHORIZED_ENV, "1")
    monkeypatch.setenv(live.LIVE_CACHE_TTL_ENV, "30")
    svc.reset_chain_cache()
    live.reset_live_cache()
    live.reset_inflight()
    live.reset_snapshots()
    yield
    svc.reset_chain_cache()
    live.reset_live_cache()
    live.reset_inflight()
    live.reset_snapshots()


class FakeResponse:
    def __init__(self, status=200, body=None, text=""):
        self.status_code = status
        self._body = body
        self.text = text

    def json(self):
        if isinstance(self._body, Exception):
            raise self._body
        return self._body


class Transport:
    """Deterministic fake provider: counts calls, optional delay/gate/error."""

    def __init__(self, delay=0.0, greeks_error=None):
        self.delay = delay
        self.greeks_error = greeks_error
        self.greeks_calls = 0
        self.quote_calls = 0
        self.quote_batches = []
        self.gate = None                    # threading.Event the call waits on
        self._lock = threading.Lock()

    def post(self, url, json=None, headers=None, timeout=None):
        with self._lock:
            if url.endswith(prov.OPTION_GREEK_PATH):
                self.greeks_calls += 1
            else:
                self.quote_calls += 1
                self.quote_batches.append(
                    (json or {}).get("exchangeTokens", {}).get("NFO", []))
        if self.gate is not None:
            self.gate.wait(10)
        if self.delay:
            time.sleep(self.delay)
        if url.endswith(prov.OPTION_GREEK_PATH):
            if self.greeks_error is not None:
                raise self.greeks_error
            return FakeResponse(200, {"status": True, "data": [
                {"name": "NIFTY", "expiry": "29DEC2026",
                 "strikePrice": "24000.000000", "optionType": "CE",
                 "delta": "0.5", "gamma": "0.001", "theta": "-3", "vega": "11",
                 "impliedVolatility": "14", "tradeVolume": "100"}]})
        tokens = (json or {}).get("exchangeTokens", {}).get("NFO", [])
        return FakeResponse(200, {"status": True, "data": [
            {"symbolToken": t, "ltp": 100.0, "oi": 1000, "tradeVolume": 10}
            for t in tokens]})


def _call(transport, timeout=None, window=20):
    return live.live_chain("NIFTY", EXPIRY, strike_window=window, session=SESSION,
                           http_post=transport.post, timeout=timeout)


def _concurrent(fn, n):
    barrier = threading.Barrier(n)
    results, errors = [], []

    def worker():
        try:
            barrier.wait(5)
            results.append(fn())
        except BaseException as exc:               # noqa: BLE001 - collected
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(20)
    return results, errors


# ===========================================================================
# 1. Budget derivation
# ===========================================================================

def test_budget_covers_every_call_and_uses_the_clamped_timeout():
    # default timeout (10 s) x (1 greeks + 2 quote batches) + slack
    assert live.plan_wait_budget(None, 3) == 10.0 * 3 + live._INFLIGHT_SLACK_SEC
    # explicit max timeout is respected and exceeds the old fixed 45 s bound
    assert live.plan_wait_budget(30, 6) == 30.0 * 6 + live._INFLIGHT_SLACK_SEC
    assert live.plan_wait_budget(30, 6) > 45.0, "the old fixed bound was too small"
    # an absurd timeout is clamped to MAX_TIMEOUT_SEC, never trusted
    assert live.plan_wait_budget(9999, 2) == prov.MAX_TIMEOUT_SEC * 2 + live._INFLIGHT_SLACK_SEC
    # a single call still gets a sane floor
    assert live.plan_wait_budget(1, 0) == 1.0 + live._INFLIGHT_SLACK_SEC


def test_budget_is_capped_so_a_wait_cannot_pin_a_thread():
    huge = live.plan_wait_budget(30, 50)
    assert huge == live._INFLIGHT_HARD_CAP_SEC


def test_budget_accounts_for_multiple_quote_batches(live_ready, monkeypatch):
    # 120 contracts -> 3 quote batches at 50/call -> 4 provider calls in total
    monkeypatch.setattr(svc, "_master", svc._master)          # no-op, keeps intent
    rows = _master_rows(n_strikes=60)                          # 120 contracts
    import tempfile
    path = os.path.join(tempfile.mkdtemp(prefix="oc2d_"), "m.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(rows, fh)
    monkeypatch.setenv(svc.MASTER_PATH_ENV, path)
    oi._reset_cache()

    transport = Transport()
    live.live_chain("NIFTY", EXPIRY, strike_window=50, session=SESSION,
                    http_post=transport.post, timeout=5)
    assert transport.quote_calls == 3, transport.quote_calls
    assert live.plan_wait_budget(5, 1 + 3) == 5.0 * 4 + live._INFLIGHT_SLACK_SEC


# ===========================================================================
# 2. Normal concurrency
# ===========================================================================

def test_normal_concurrent_leader_is_shared(live_ready):
    transport = Transport(delay=0.2)
    results, errors = _concurrent(lambda: _call(transport), 8)
    assert not errors, errors
    assert len(results) == 8
    assert transport.greeks_calls == 1
    assert transport.quote_calls == 1
    assert live.inflight_info()["in_flight"] == 0
    assert all(r["strike_count"] == 3 for r in results)


def test_followers_receive_independent_copies(live_ready):
    transport = Transport(delay=0.2)
    results, errors = _concurrent(lambda: _call(transport), 8)
    assert not errors
    for r in results:
        r["strikes"][0]["ce"]["ltp"] = 999999
    assert live.cached_live("NIFTY", EXPIRY, 20)["strikes"][0]["ce"]["ltp"] != 999999


# ===========================================================================
# 3. Waiter timeout must never duplicate the provider fetch (the M2 defect)
# ===========================================================================

def test_waiter_timeout_never_duplicates_the_fetch(live_ready, monkeypatch):
    """A leader that outlives its budget must NOT trigger a second fetch.

    The budget is scaled down (slack 0.05 s, timeout 0.1 s -> ~0.25 s) so the
    test runs instantly; the shape is identical to a leader exceeding the old
    fixed 45 s bound.
    """
    monkeypatch.setattr(live, "_INFLIGHT_SLACK_SEC", 0.05)
    budget = live.plan_wait_budget(0.1, 2)
    assert budget < 1.0

    transport = Transport(delay=0.6)
    out = {}

    def leader():
        out["payload"] = _call(transport, timeout=0.1)

    thread = threading.Thread(target=leader)
    thread.start()
    time.sleep(0.1)                                  # leader is inside the fetch

    with pytest.raises(prov.SingleFlightTimeout) as ctx:
        _call(transport, timeout=0.1)
    thread.join(10)

    assert ctx.value.code == "single_flight_timeout"
    assert ctx.value.retryable is True
    assert transport.greeks_calls == 1, \
        "a timed-out waiter must never issue its own provider request"
    assert out.get("payload") is not None, "the leader still completes normally"
    assert live.inflight_info()["in_flight"] == 0


def test_follower_uses_the_leaders_budget_not_its_own(live_ready, monkeypatch):
    """A follower asking for a 30 s timeout still honours the leader's budget."""
    monkeypatch.setattr(live, "_INFLIGHT_SLACK_SEC", 0.05)
    transport = Transport(delay=0.6)
    thread = threading.Thread(target=lambda: _call(transport, timeout=0.1))
    thread.start()
    time.sleep(0.1)

    started = time.time()
    with pytest.raises(prov.SingleFlightTimeout):
        _call(transport, timeout=30)                 # caller's own budget is ~65 s
    elapsed = time.time() - started
    thread.join(10)

    assert elapsed < 2.0, "the follower must not wait for its own larger budget"
    assert transport.greeks_calls == 1


def test_no_duplicate_after_timeout_even_when_the_leader_then_fails(live_ready, monkeypatch):
    monkeypatch.setattr(live, "_INFLIGHT_SLACK_SEC", 0.05)
    transport = Transport(delay=0.5, greeks_error=prov.ProviderUnavailable("down"))
    thread = threading.Thread(target=lambda: _call(transport, timeout=0.1))
    thread.start()
    time.sleep(0.1)
    with pytest.raises(prov.SingleFlightTimeout):
        _call(transport, timeout=0.1)
    thread.join(10)
    assert transport.greeks_calls == 1
    assert live.cached_live("NIFTY", EXPIRY, 20) is None
    assert live.inflight_info()["in_flight"] == 0


# ===========================================================================
# 4. Leader success / provider exception / throttling / timeout
# ===========================================================================

def test_leader_exception_reaches_every_waiter(live_ready):
    transport = Transport(delay=0.15, greeks_error=prov.ProviderThrottled("slow down"))
    results, errors = _concurrent(lambda: _call(transport), 8)
    assert results == []
    assert len(errors) == 8
    assert all(isinstance(e, prov.ProviderThrottled) for e in errors)
    assert transport.greeks_calls == 1
    assert live.inflight_info()["in_flight"] == 0


def test_leader_timeout_maps_to_unavailable(live_ready):
    transport = Transport(greeks_error=prov.ProviderUnavailable("provider timed out"))
    with pytest.raises(prov.ProviderUnavailable):
        _call(transport)
    assert live.cached_live("NIFTY", EXPIRY, 20) is None
    assert live.inflight_info()["in_flight"] == 0


def test_leader_success_populates_the_cache_for_the_next_call(live_ready):
    transport = Transport()
    first = _call(transport)
    assert first["cache"]["hit"] is False
    second = _call(transport)
    assert second["cache"]["hit"] is True
    assert transport.greeks_calls == 1


# ===========================================================================
# 5. Independence of different keys
# ===========================================================================

def test_different_keys_do_not_block_each_other(live_ready):
    transport = Transport()
    transport.gate = threading.Event()               # first key blocks inside fetch
    done = {}

    def blocked():
        done["wide"] = live.live_chain("NIFTY", EXPIRY, strike_window=20,
                                       session=SESSION, http_post=transport.post)

    thread = threading.Thread(target=blocked)
    thread.start()
    time.sleep(0.15)

    narrow = live.live_chain("NIFTY", EXPIRY, strike_window=1,
                             session=SESSION, http_post=transport.post)
    assert narrow is not None
    assert live._live_key("NIFTY", EXPIRY, 1) != live._live_key("NIFTY", EXPIRY, 20)

    transport.gate.set()
    thread.join(10)
    assert done.get("wide") is not None
    assert transport.greeks_calls == 2


# ===========================================================================
# 6. Registry hygiene
# ===========================================================================

def test_abandoned_entry_is_reclaimed(live_ready, monkeypatch):
    monkeypatch.setattr(live, "_INFLIGHT_RECLAIM_MARGIN_SEC", 0.05)
    key = live._live_key("NIFTY", EXPIRY, 20)
    stale = live._InFlight(0.01)                     # budget 10 ms, started now
    time.sleep(0.1)                                  # beyond budget + margin
    with live._INFLIGHT_LOCK:
        live._INFLIGHT[key] = stale

    is_leader, entry = live._inflight_begin(key, 5.0)
    assert is_leader, "an entry past its budget + margin must be reclaimable"
    assert entry is not stale
    live._inflight_finish(key, entry, payload={"ok": True})


def test_reset_inflight_releases_waiters(live_ready, monkeypatch):
    monkeypatch.setattr(live, "_INFLIGHT_SLACK_SEC", 0.05)
    transport = Transport(delay=1.0)
    leader = threading.Thread(target=lambda: _call(transport, timeout=0.1))
    leader.start()
    time.sleep(0.1)

    outcome = {}

    def waiter():
        try:
            _call(transport, timeout=0.1)
        except BaseException as exc:                   # noqa: BLE001 - collected
            outcome["err"] = exc

    thread = threading.Thread(target=waiter)
    thread.start()
    time.sleep(0.1)                                    # waiter is blocked on the event

    started = time.time()
    live.reset_inflight()                              # simulate shutdown/recovery
    thread.join(10)
    elapsed = time.time() - started
    leader.join(10)

    assert elapsed < 1.0, "reset_inflight must wake blocked waiters immediately"
    assert isinstance(outcome.get("err"), prov.SingleFlightTimeout)


def test_outcome_map_stays_bounded_and_expires():
    live.reset_inflight()
    for i in range(80):
        live._INFLIGHT_OUTCOME["k%d" % i] = (time.time(), "ok", {"i": i})
    live._inflight_prune(time.time())
    assert live.inflight_info()["outcomes"] == live._INFLIGHT_MAX_OUTCOMES

    live._INFLIGHT_OUTCOME["old"] = (time.time() - 3600, "ok", {})
    live._inflight_prune(time.time())
    assert "old" not in live._INFLIGHT_OUTCOME
    live.reset_inflight()
