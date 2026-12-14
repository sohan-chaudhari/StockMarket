"""/api/engine/* -> the Options engine (Flask, port 5001), behind OUR login.

The engine keeps its own user table and checks its own JWTs. Rather than make
people log in twice, this proxy signs a short-lived engine token on the server
for whoever is logged in here (the engine's JWT secret never reaches the
browser), forwards the request, and streams the answer back - including the
engine's Server-Sent Events price stream.

Read-only on purpose for now: GET only, and only the engine's market-data /
analytics / signal routes. Paper trading, auth, admin, debug and control routes
are refused until paper trading on the site is decided.

Settings (backend/.env):
    OPTIONS_ENGINE_URL         default http://127.0.0.1:5001
    OPTIONS_ENGINE_JWT_SECRET  must equal the engine's JWT_SECRET_KEY
"""
from __future__ import annotations

import os
import secrets
from datetime import datetime, timedelta, timezone

import httpx
from jose import jwt
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response, StreamingResponse
from starlette.background import BackgroundTask

import auth
import models

router = APIRouter()

# First path segment after /api/ that the site may read from the engine.
ALLOWED_GET_PREFIXES = frozenset({
    "analytics", "alpha_metrics", "eife", "fii_data", "full_index_history",
    "global_markets", "health", "history", "instruments", "oi_microstructure",
    "option_chain", "polling_status", "price_consistency", "price_stream",
    "ready", "signal_archive", "signals", "status",
})
STREAM_PATHS = frozenset({"price_stream"})
ENGINE_SYMBOLS = frozenset({"NIFTY", "BANKNIFTY"})

TOKEN_TTL = timedelta(minutes=5)
_TIMEOUT = httpx.Timeout(30.0, connect=3.0)
_STREAM_TIMEOUT = httpx.Timeout(None, connect=3.0)   # SSE stays open
_PASS_HEADERS = ("content-type", "cache-control", "etag", "last-modified")


def _engine_url() -> str:
    return os.environ.get("OPTIONS_ENGINE_URL", "http://127.0.0.1:5001").rstrip("/")


def engine_token(user: models.User) -> str:
    """Engine-format JWT (same fields as the engine's generate_jwt_token)."""
    secret = os.environ.get("OPTIONS_ENGINE_JWT_SECRET", "")
    if not secret:
        raise HTTPException(status_code=503, detail="Options engine is not configured")
    now = datetime.now(timezone.utc)
    payload = {
        "user_id": f"leverage:{user.user_id}",   # namespaced: not an engine users_auth id
        "email": user.email,
        "role": "viewer",
        "iat": int(now.timestamp()),
        "exp": int((now + TOKEN_TTL).timestamp()),
        "jti": secrets.token_urlsafe(32),
    }
    return jwt.encode(payload, secret, algorithm="HS256")


def check_path(path: str) -> str:
    """Normalised engine path, or 403 if it is outside the allow-list."""
    clean = path.strip("/")
    parts = clean.split("/")
    if not clean or ".." in parts or parts[0] not in ALLOWED_GET_PREFIXES:
        raise HTTPException(status_code=403, detail="Not available through the site")
    return clean


@router.get("/{path:path}", summary="Read-only proxy to the Options engine")
async def engine_get(path: str, request: Request,
                     current_user: models.User = Depends(auth.get_current_user)):
    clean = check_path(path)
    url = f"{_engine_url()}/api/{clean}"
    headers = {"Authorization": f"Bearer {engine_token(current_user)}"}
    # The engine picks the index for some routes (e.g. /api/signals) from X-Symbol.
    sym = (request.headers.get("x-symbol") or "").strip().upper()
    if sym in ENGINE_SYMBOLS:
        headers["X-Symbol"] = sym
    params = list(request.query_params.multi_items())

    if clean.split("/")[0] in STREAM_PATHS:
        client = httpx.AsyncClient(timeout=_STREAM_TIMEOUT)
        try:
            upstream = await client.send(
                client.build_request("GET", url, params=params,
                                     headers={**headers, "Accept": "text/event-stream"}),
                stream=True)
        except httpx.HTTPError:
            await client.aclose()
            raise HTTPException(status_code=502, detail="Options engine unavailable")

        async def _close():
            await upstream.aclose()
            await client.aclose()

        return StreamingResponse(
            upstream.aiter_raw(), status_code=upstream.status_code,
            media_type=upstream.headers.get("content-type", "text/event-stream"),
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            background=BackgroundTask(_close))

    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
            upstream = await client.get(url, params=params, headers=headers)
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="Options engine unavailable")
    passed = {k: v for k, v in upstream.headers.items() if k.lower() in _PASS_HEADERS}
    return Response(content=upstream.content, status_code=upstream.status_code, headers=passed)
