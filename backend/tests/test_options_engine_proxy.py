"""/api/engine/* proxy: our login in, engine-format token out, read-only allow-list."""
import os
import sys
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jose import jwt

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import auth  # noqa: E402
from routers import options_engine_router as proxy  # noqa: E402

SECRET = "x" * 64
USER = SimpleNamespace(user_id=42, email="someone@example.invalid")


@pytest.fixture
def seen(monkeypatch):
    """Fake engine: records what reached it and answers like the engine would."""
    calls = []

    def handler(request: httpx.Request):
        calls.append(request)
        if request.url.path == "/api/price_stream":
            async def events():  # a real streamed body, like the engine's SSE
                yield b"data: {\"NIFTY\": 1}\n\n"
            return httpx.Response(200, headers={"content-type": "text/event-stream"},
                                  content=events())
        return httpx.Response(200, json={"path": request.url.path, "q": str(request.url.query, "ascii")})

    real = httpx.AsyncClient

    def fake_client(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real(*args, **kwargs)

    monkeypatch.setattr(proxy.httpx, "AsyncClient", fake_client)
    monkeypatch.setenv("OPTIONS_ENGINE_JWT_SECRET", SECRET)
    monkeypatch.setenv("OPTIONS_ENGINE_URL", "http://engine.test")
    return calls


def make_client(logged_in=True):
    app = FastAPI()
    app.include_router(proxy.router, prefix="/api/engine")
    if logged_in:
        app.dependency_overrides[auth.get_current_user] = lambda: USER
    return TestClient(app)


def test_forwards_get_with_query_and_engine_token(seen):
    r = make_client().get("/api/engine/analytics/gex/NIFTY?expiry=15DEC2026")
    assert r.status_code == 200
    assert r.json() == {"path": "/api/analytics/gex/NIFTY", "q": "expiry=15DEC2026"}
    token = seen[0].headers["authorization"].removeprefix("Bearer ")
    claims = jwt.decode(token, SECRET, algorithms=["HS256"])
    assert claims["user_id"] == "leverage:42" and claims["role"] == "viewer"
    assert claims["exp"] - claims["iat"] == 300 and len(claims["jti"]) >= 32


def test_token_is_readable_by_pyjwt_like_the_engine(seen):
    pyjwt = pytest.importorskip("jwt")
    if not hasattr(pyjwt, "decode") or pyjwt is jwt:
        pytest.skip("PyJWT not installed here")
    make_client().get("/api/engine/status")
    token = seen[0].headers["authorization"].removeprefix("Bearer ")
    assert pyjwt.decode(token, SECRET, algorithms=["HS256"])["user_id"] == "leverage:42"


@pytest.mark.parametrize("path", [
    "paper/config", "auth/me", "admin/generate-code", "debug/state", "metrics",
    "focus_token", "", "analytics/../paper/config",
])
def test_refuses_paths_outside_the_allow_list(seen, path):
    r = make_client().get(f"/api/engine/{path}")
    assert r.status_code in (403, 404)
    assert seen == []


@pytest.mark.parametrize("method", ["post", "put", "delete"])
def test_refuses_writes(seen, method):
    r = getattr(make_client(), method)("/api/engine/analytics/watchlists")
    assert r.status_code == 405
    assert seen == []


def test_needs_our_login(seen):
    r = make_client(logged_in=False).get("/api/engine/status")
    assert r.status_code == 401
    assert seen == []


def test_unconfigured_secret_is_503(seen, monkeypatch):
    monkeypatch.delenv("OPTIONS_ENGINE_JWT_SECRET")
    assert make_client().get("/api/engine/status").status_code == 503


def test_engine_down_is_502(monkeypatch):
    monkeypatch.setenv("OPTIONS_ENGINE_JWT_SECRET", SECRET)
    monkeypatch.setenv("OPTIONS_ENGINE_URL", "http://127.0.0.1:9")
    assert make_client().get("/api/engine/status").status_code == 502


def test_streams_price_stream(seen):
    with make_client().stream("GET", "/api/engine/price_stream") as r:
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("text/event-stream")
        assert b"NIFTY" in b"".join(r.iter_raw())
