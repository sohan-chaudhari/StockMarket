"""Phase 2C.2F -- pre-enablement provider probe.

One `optionGreek` call, using the ALREADY authenticated session, gated by an
operator-supplied token. These tests use a fake transport: no broker, no socket.

Security properties pinned here:
  * no token configured  -> the endpoint behaves as if it does not exist (404);
  * wrong token          -> 401, and no provider call is made;
  * correct token        -> exactly ONE provider call, no login attempted;
  * the response carries market fields only (no token, no headers).
"""

import os
import threading
import unittest
from datetime import date

import pytest

import option_chain_service as svc
import option_instruments as oi
import option_live_service as live
import option_provider as prov
from routers import option_chain_router as router

AS_OF = date(2026, 11, 1)
EXPIRY = date(2026, 12, 29)
SESSION = prov.ProviderSession(jwt_token="synthetic.jwt", api_key="synthetic-key")
TOKEN = "probe-token-for-tests"


def _master_rows():
    return [{"token": "900001", "symbol": "NIFTY29DEC2624000CE", "name": "NIFTY",
             "expiry": "29DEC2026", "strike": "2400000.000000", "lotsize": "50",
             "instrumenttype": "OPTIDX", "exch_seg": "NFO",
             "tick_size": "0.050000", "freeze_qty": "0"}]


@pytest.fixture()
def env(tmp_path, monkeypatch):
    import json
    path = tmp_path / "instruments_cache.json"
    path.write_text(json.dumps(_master_rows()), encoding="utf-8")
    monkeypatch.setenv(svc.MASTER_PATH_ENV, str(path))
    monkeypatch.setattr(svc, "now_ist_date", lambda: AS_OF)
    oi._reset_cache()
    yield
    oi._reset_cache()


class FakeResponse:
    def __init__(self, status=200, body=None):
        self.status_code = status
        self._body = body
        self.text = ""

    def json(self):
        return self._body


class StubRequest:
    def __init__(self, headers=None):
        self.headers = headers or {}
        self.client = type("C", (), {"host": "127.0.0.1"})()
        self.url = type("U", (), {"path": "/api/options/provider/probe"})()


GREEK_BODY = {"status": True, "data": [{
    "name": "NIFTY", "expiry": "29DEC2026", "strikePrice": "24000.000000",
    "optionType": "CE", "delta": "0.52", "gamma": "0.0012", "theta": "-3.1",
    "vega": "11.5", "impliedVolatility": "14.25", "tradeVolume": "1200"}]}


def _transport(counter, body=None):
    def post(url, json=None, headers=None, timeout=None):
        counter["calls"] += 1
        return FakeResponse(200, body or GREEK_BODY)
    return post


# ===========================================================================
# Gating
# ===========================================================================

def test_no_token_configured_behaves_as_404(env, monkeypatch):
    monkeypatch.delenv(router.PROBE_TOKEN_ENV, raising=False)
    with pytest.raises(Exception) as ctx:
        router._require_probe_token(StubRequest())
    assert getattr(ctx.value, "status_code", None) == 404


def test_wrong_token_is_401_and_makes_no_provider_call(env, monkeypatch):
    monkeypatch.setenv(router.PROBE_TOKEN_ENV, TOKEN)
    counter = {"calls": 0}
    monkeypatch.setattr(live, "probe_option_greek", lambda *a, **k: counter.update(calls=1) or {})
    with pytest.raises(Exception) as ctx:
        router._require_probe_token(StubRequest({"x-options-probe-token": "wrong"}))
    assert getattr(ctx.value, "status_code", None) == 401
    assert counter["calls"] == 0, "a rejected probe must not touch the provider"


def test_correct_token_passes_the_gate(env, monkeypatch):
    monkeypatch.setenv(router.PROBE_TOKEN_ENV, TOKEN)
    assert router._require_probe_token(StubRequest({"x-options-probe-token": TOKEN})) is None


def test_probe_calls_the_provider_once(env, monkeypatch):
    monkeypatch.setenv(router.PROBE_TOKEN_ENV, TOKEN)
    counter = {"calls": 0}

    def fake_probe(underlying, timeout=None):
        counter["calls"] += 1
        return {"underlying": underlying, "row_count": 1}

    monkeypatch.setattr(live, "probe_option_greek", fake_probe)
    monkeypatch.setattr(router, "_require_probe_token", lambda request: None)
    out = router.probe_provider.__wrapped__(StubRequest(), underlying="NIFTY",
                                           kind="greek", path=None, timeout=5)
    assert out["row_count"] == 1
    assert counter["calls"] == 1


# ===========================================================================
# The probe itself
# ===========================================================================

def test_probe_reports_the_field_matrix(env, monkeypatch):
    counter = {"calls": 0}
    monkeypatch.setattr(live, "session_from_service", lambda: SESSION)
    out = live.probe_option_greek("NIFTY", timeout=5, http_post=_transport(counter))
    assert counter["calls"] == 1, "exactly one provider request"
    assert out["underlying"] == "NIFTY"
    assert out["expiry"] == EXPIRY.isoformat()
    assert out["expiry_requested_raw"] == "29DEC2026"
    assert out["row_count"] == 1
    assert out["all_fields_present"] is True
    for name in ("iv", "delta", "gamma", "theta", "vega", "volume"):
        assert out["fields"][name]["present"] == 1, name
        assert out["fields"][name]["type"] in ("float", "int"), name
    assert out["latency_ms"] >= 0


def test_probe_never_logs_in(env, monkeypatch):
    """It must use the supplied session and never call login/generateSession."""
    called = {"login": 0}

    import angelone_service as asm
    monkeypatch.setattr(asm.angelone_service, "login",
                        lambda *a, **k: called.__setitem__("login", called["login"] + 1), raising=False)
    monkeypatch.setattr(live, "session_from_service", lambda: SESSION)
    live.probe_option_greek("NIFTY", timeout=5, http_post=_transport({"calls": 0}))
    assert called["login"] == 0


def test_probe_without_a_session_fails_closed(env, monkeypatch):
    monkeypatch.setattr(live, "session_from_service",
                        lambda: (_ for _ in ()).throw(prov.ProviderNotAuthorized("no session")))
    with pytest.raises(prov.ProviderNotAuthorized):
        live.probe_option_greek("NIFTY", timeout=5, http_post=_transport({"calls": 0}))


def test_probe_reports_missing_fields_honestly(env, monkeypatch):
    body = {"status": True, "data": [{"name": "NIFTY", "expiry": "29DEC2026",
                                      "strikePrice": "24000", "optionType": "CE"}]}
    monkeypatch.setattr(live, "session_from_service", lambda: SESSION)
    out = live.probe_option_greek("NIFTY", timeout=5, http_post=_transport({"calls": 0}, body))
    assert out["row_count"] == 1
    assert out["all_fields_present"] is False
    assert out["fields"]["iv"]["present"] == 0
    assert out["issues"].get("iv_missing") == 1


def test_probe_rejects_an_unsupported_underlying(env, monkeypatch):
    monkeypatch.setattr(live, "session_from_service", lambda: SESSION)
    with pytest.raises(Exception):
        live.probe_option_greek("RELIANCE", timeout=5, http_post=_transport({"calls": 0}))
