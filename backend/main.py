import sys
import os
sys.path.append(os.path.dirname(os.path.abspath(__file__)))

# POST-LOAD MEMORY INVESTIGATION: opt-in only (MEMORY_TRACE=1), off by
# default -- tracemalloc's per-allocation traceback bookkeeping has a real
# CPU/memory cost of its own, so this must never run unconditionally in
# production. Started here, before every other import, so allocation
# tracebacks are captured from the very first heavy import (pandas, yfinance,
# etc.) through to steady-state -- starting it later would miss exactly the
# large one-time allocations most worth attributing. See
# _get_memory_diagnostics() below and /api/health's "memory_diag" field.
if os.getenv("MEMORY_TRACE") == "1":
    import tracemalloc
    # depth=10 was tried first and made startup's ~2270-ticker validation
    # sweep + 170K-instrument index build so slow (3+ min, past the
    # healthcheck's own retry budget) that the container never became
    # healthy -- confirms startup itself is allocation-heavy, but unusable
    # for iterative measurement. depth=1 (immediate call site only) still
    # identifies which function is allocating, at a fraction of the cost.
    tracemalloc.start(1)

import logging
import sentry_sdk
from sentry_sdk.integrations.logging import LoggingIntegration

# Only capture log messages at CRITICAL level (ignore yfinance ERROR noise about delisted stocks)
sentry_logging = LoggingIntegration(level=None, event_level=None)
logging.getLogger("yfinance").setLevel(logging.WARNING)
logging.getLogger("yfinance_downloader").setLevel(logging.WARNING)

sentry_sdk.init(
    dsn="https://8a50cc92e51241826efa3282eb43375e@o4511643888123904.ingest.de.sentry.io/4511643905753168",
    # HARDEN-01: was True. send_default_pii=True makes the SDK attach
    # request bodies, cookies, and the caller's IP address to every
    # captured event by default -- for an app handling login credentials,
    # JWT-adjacent data, and trading actions, that's real PII shipped to a
    # third-party SaaS with no way to opt out. False is the safe default;
    # no concrete need for a controlled per-environment opt-in was found,
    # so this is a plain constant, not an env var.
    send_default_pii=False,
    traces_sample_rate=0.1,
    integrations=[sentry_logging],
    before_send=lambda event, hint: None if event.get('logger') in ('yfinance', 'yfinance_downloader') else event,
)

from fastapi import FastAPI, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, Request, Response, BackgroundTasks

from pydantic import BaseModel

from fastapi.responses import JSONResponse

from starlette.middleware.base import BaseHTTPMiddleware

from sqlalchemy import and_, func
from sqlalchemy.orm import Session

from typing import List, Optional, Dict, Tuple

from datetime import date, timedelta, datetime, timezone

IST = timezone(timedelta(hours=5, minutes=30))

# NSE/BSE index tickers (yfinance uses ^ prefix, not .NS)
YFINANCE_INDEX_MAP = {
    'NIFTY': '^NSEI',
    'NIFTY50': '^NSEI',
    'NIFTY 50': '^NSEI',
    '^NSEI': '^NSEI',
    'BANKNIFTY': '^NSEBANK',
    'NIFTYBANK': '^NSEBANK',
    'NIFTY BANK': '^NSEBANK',
    'BANK NIFTY': '^NSEBANK',
    '^NSEBANK': '^NSEBANK',
    'SENSEX': '^BSESN',
    'BSESN': '^BSESN',
    'SENSEX.BO': '^BSESN',
    '^BSESN': '^BSESN',
    'FINNIFTY': 'NIFTY_FIN_SERVICE.NS',
    'NIFTYFIN': 'NIFTY_FIN_SERVICE.NS',
    'NIFTY_FIN_SERVICE': 'NIFTY_FIN_SERVICE.NS',
    'NIFTY FIN': 'NIFTY_FIN_SERVICE.NS',
    'NIFTY FINANCIAL SERVICES': 'NIFTY_FIN_SERVICE.NS',
    'NIFTY_FIN_SERVICE.NS': 'NIFTY_FIN_SERVICE.NS',
    '^CNXFIN': 'NIFTY_FIN_SERVICE.NS',
    # Our MIDCAP is NIFTY MIDCAP SELECT (Angel token 99926074), which Yahoo lists as NIFTY_MID_SELECT.NS;
    # ^NSEMDCP50 is Midcap 50, a different index (~24% higher), so its candles never matched our live price.
    'MIDCAP': 'NIFTY_MID_SELECT.NS',
    'MIDCPNIFTY': 'NIFTY_MID_SELECT.NS',
    'NIFTY MIDCAP 50': '^NSEMDCP50',
    'NIFTY_MIDCAP_50': '^NSEMDCP50',
    '^NSEMDCP50': '^NSEMDCP50',
    'SMALLCAP': '^CNXSC',
    'NIFTYSMLCAP100': '^CNXSC',
    'NIFTY SMALLCAP 50': '^CNXSC',
    'NIFTY_SMALLCAP_100': '^CNXSC',
    '^CNXSC': '^CNXSC',
    # Sector indices: Yahoo has no `NIFTY_AUTO.NS`-style symbol, so without these the 5m gap-fill / recovery for
    # them always failed ("possibly delisted"). Each one checked against the broker price on 2026-12-12.
    'NIFTY_AUTO': '^CNXAUTO',
    'NIFTY_IT': '^CNXIT',
    'NIFTY_PHARMA': '^CNXPHARMA',
    'NIFTY_FMCG': '^CNXFMCG',
    'NIFTY_METAL': '^CNXMETAL',
    'NIFTY_ENERGY': '^CNXENERGY',
    'NIFTY_MEDIA': '^CNXMEDIA',
    'NIFTY_PSU_BANK': '^CNXPSUBANK',
    'NIFTY_REALTY': '^CNXREALTY',
    # Global
    '^GSPC': '^GSPC',
    '^IXIC': '^IXIC',
    '^N225': '^N225',
    '^HSI': '^HSI',
    '^GDAXI': '^GDAXI',
    '^FTSE': '^FTSE',
    # India VIX
    '^INDIAVIX': '^INDIAVIX',
}
def _resolve_ticker_exchange(db: Session, clean_ticker: str) -> str:
    """Resolve a ticker's real listed exchange from stock_metadata.

    Prefers NSE when dual-listed (matches the resolution order used
    elsewhere, e.g. WS ticker validation). Falls back to "NSE" only when
    there's no metadata row to consult at all -- the same default every
    caller assumed before this function existed, so a ticker missing from
    stock_metadata sees no behavior change.
    """
    exch_rows = db.query(models.StockMetadata.exchange).filter(models.StockMetadata.ticker == clean_ticker).all()
    exchanges = {r[0] for r in exch_rows}
    return "NSE" if ("NSE" in exchanges or not exchanges) else next(iter(exchanges))


# Our stock_metadata spells these with an underscore while the exchange and Yahoo use a hyphen
# (`BAJAJ_AUTO` -> Yahoo `BAJAJ-AUTO.NS`). Asking Yahoo for the underscore form fails, so these
# stocks never got any daily history. Only the symbol sent to Yahoo changes; every table keeps our spelling.
_YF_SYMBOL_ALIASES = {
    "BAJAJ_AUTO": "BAJAJ-AUTO",
    "HCL_INSYS": "HCL-INSYS",
    "NAM_INDIA": "NAM-INDIA",
    "MCCHRLS_B": "MCCHRLS-B",
    "BOSCH_HCIL": "BOSCH-HCIL",
}


def _yf_equity_symbol(clean_ticker: str) -> str:
    """The symbol Yahoo knows this equity by (no exchange suffix)."""
    t = (clean_ticker or "").strip().upper()
    return _YF_SYMBOL_ALIASES.get(t, t)


def _yfinance_ticker(clean_ticker: str, exchange: str = "NSE") -> str:
    """Map an internal clean ticker to the yfinance symbol.

    `exchange` defaults to "NSE" so every existing call site keeps its
    current behavior unchanged. Callers that know a ticker is BSE-only
    should pass exchange="BSE" -- otherwise a BSE-only ticker silently
    queries yfinance under the wrong suffix (.NS), which can return a
    different real instrument or garbage data under the same symbol
    rather than a clean "not found".
    """
    if clean_ticker in YFINANCE_INDEX_MAP:
        return YFINANCE_INDEX_MAP[clean_ticker]
    suffix = ".BO" if exchange == "BSE" else ".NS"
    return f"{_yf_equity_symbol(clean_ticker)}{suffix}"

def _is_yfinance_failed(ticker: str) -> bool:
    """Check if a ticker is in the yfinance failure cache (delisted / invalid).
    Delegates to the centralized YFinanceDownloader."""
    return yf_downloader.is_failed(ticker)

def _mark_yfinance_failed(ticker: str):
    """Add a ticker to the yfinance failure cache.
    Delegates to the centralized YFinanceDownloader with UNKNOWN error class."""
    yf_downloader._mark_failed(ticker, YFErrorClass.UNKNOWN)






def _ts_to_epoch(ts):
    """Convert an IST-naive datetime to UTC epoch seconds."""
    if ts is None: return 0
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=IST)
    return int(ts.timestamp())

def _epoch_to_ist_dt(epoch_secs):
    """Convert epoch seconds to an IST-naive datetime for DB queries."""
    return datetime.fromtimestamp(epoch_secs, tz=IST).replace(tzinfo=None)

import os

import asyncio

from fastapi.middleware.cors import CORSMiddleware

# Rate Limiting

from slowapi import Limiter, _rate_limit_exceeded_handler

from slowapi.util import get_remote_address

from slowapi.errors import RateLimitExceeded

import yfinance as yf
import logging
logging.getLogger('yfinance').setLevel(logging.ERROR)

import pandas as pd

import requests

import difflib
import re

import httpx

from bs4 import BeautifulSoup

import json

import random

import secrets
import time
import threading
import angel_sub_worker
import concurrent.futures
from collections import OrderedDict, deque

from fetch_stocks import sync_market_data

from angelone_service import angelone_service

from historical_service import historical_service, HistoricalFetchError

from indicator_service import indicator_service

import models, schemas, database, auth
import instrument_class
from database import get_db, get_ist_now

from routers.auth_router import router as auth_router
from routers.trade_router import router as trade_router
from routers.option_chain_router import router as option_chain_router
from routers.watchlist_router import router as watchlist_router
from routers.options_engine_router import router as options_engine_router
from price_poller import PricePoller, CriticalIndexPoller

# ── Dynamic ticker viewership manager ──
# Tracks which tickers are actively viewed across all connected clients or pinned by active orders.
# Subscribes/unsubscribes from AngelOne WS dynamically.
# Subscription invariant: ticker is subscribed iff viewer_ref_count > 0 OR execution_ref_count > 0.
# When the subscription cap is hit, evicts the least recently viewed ticker that has no active viewers
# and zero execution references (debounce expired).
class ViewedTickerManager:
    def __init__(self, angel_svc, max_subscriptions=500):
        self._angel = angel_svc
        self._max = max_subscriptions
        self._lock = threading.Lock()
        self._view_counts: Dict[str, int] = {}
        self._execution_counts: Dict[str, int] = {}
        self._pending_unsub: Dict[str, float] = {}
        self._lru: Dict[str, float] = {}  # ticker -> last view timestamp
        self._subscribed: set = set()  # tracks actual subscribed tickers (avoids count drift)
        # Stats for health endpoint
        self.stats = {
            "subscribe_calls": 0, "unsubscribe_calls": 0,
            "evictions": 0, "rejections": 0,
            "audit_repairs": 0,
        }

    def _has_interest(self, ticker: str) -> bool:
        """Returns True if ticker has at least one viewer or one active order."""
        return self._view_counts.get(ticker, 0) > 0 or self._execution_counts.get(ticker, 0) > 0

    def view(self, ticker: str):
        with self._lock:
            was_zero = self._view_counts.get(ticker, 0) == 0
            self._view_counts[ticker] = self._view_counts.get(ticker, 0) + 1
            self._pending_unsub.pop(ticker, None)
            self._lru[ticker] = time.time()
            if was_zero and ticker not in self._subscribed:
                self._try_subscribe(ticker)

    def _try_subscribe(self, ticker: str):
        """Subscribe if under cap; otherwise evict or reject."""
        if len(self._subscribed) < self._max:
            self._subscribed.add(ticker)
            self.stats["subscribe_calls"] += 1
            angel_sub_worker.shared.submit(self._angel.subscribe_tickers, [ticker])
            return
        # Cap reached — try to evict a safe candidate
        # Safe = in pending_unsub (no active viewers) AND debounce expired (>5min) AND zero execution refs
        now = time.time()
        evictable = [(t, ts) for t, ts in self._pending_unsub.items()
                     if now - ts > 300 and not self._has_interest(t)]
        if evictable:
            evictable.sort(key=lambda x: self._lru.get(x[0], 0))
            to_evict = evictable[0][0]
            del self._pending_unsub[to_evict]
            self._lru.pop(to_evict, None)
            self._subscribed.discard(to_evict)
            self.stats["evictions"] += 1
            print(f"[ViewedTicker] EVICTED {to_evict} (LRU) for {ticker}")
            angel_sub_worker.shared.submit(self._angel.unsubscribe_tickers, [to_evict])
            self._subscribed.add(ticker)
            self.stats["subscribe_calls"] += 1
            angel_sub_worker.shared.submit(self._angel.subscribe_tickers, [ticker])
        else:
            self.stats["rejections"] += 1
            print(f"[ViewedTicker] REJECTED subscription to {ticker}: cap {self._max} reached, "
                  f"{len(self._pending_unsub)} pending unsubs, none expired 5min debounce (or all pinned)")

    def unview(self, ticker: str):
        with self._lock:
            cnt = self._view_counts.get(ticker, 0)
            if cnt <= 1:
                self._view_counts.pop(ticker, None)
                # Only enter debounce unsubscription if there is also NO execution interest
                if self._execution_counts.get(ticker, 0) == 0:
                    self._pending_unsub[ticker] = time.time()
            else:
                self._view_counts[ticker] = cnt - 1

    def unview_all(self, tickers: list):
        for t in tickers:
            self.unview(t)

    def set_execution_ref_counts(self, counts: Dict[str, int]):
        """
        Replaces execution reference counts from DB-authoritative truth.
        Subscribes any newly referenced tickers that are not yet subscribed.
        Enters debounce unsubscription for tickers that lost all execution interest and have no viewers.
        """
        to_subscribe = []
        with self._lock:
            # Reconcile counts from authoritative DB snapshot
            new_counts = {t: c for t, c in counts.items() if c > 0}
            old_pinned = set(self._execution_counts.keys())
            new_pinned = set(new_counts.keys())
            self._execution_counts = new_counts

            # Tickers newly acquiring execution references
            for t in new_pinned:
                self._pending_unsub.pop(t, None)
                if t not in self._subscribed:
                    if len(self._subscribed) < self._max:
                        self._subscribed.add(t)
                        to_subscribe.append(t)
                        self.stats["subscribe_calls"] += 1
                    else:
                        self._try_subscribe(t)

            # Tickers that lost all execution references
            for t in (old_pinned - new_pinned):
                if self._view_counts.get(t, 0) == 0:
                    self._pending_unsub[t] = time.time()

        if to_subscribe:
            angel_sub_worker.shared.submit(self._angel.subscribe_tickers, to_subscribe)

    def get_execution_ref_count(self, ticker: str) -> int:
        with self._lock:
            return self._execution_counts.get(ticker, 0)

    def get_viewed_tickers(self) -> list:
        with self._lock:
            return list(self._view_counts.keys())

    def get_all_interested_tickers(self) -> list:
        with self._lock:
            return list(set(self._view_counts.keys()) | set(self._execution_counts.keys()))

    def get_metrics(self) -> dict:
        with self._lock:
            return {
                "active_viewers": len(self._view_counts),
                "execution_pinned": len(self._execution_counts),
                "subscribed": len(self._subscribed),
                "max_subscriptions": self._max,
                "pending_unsub": len(self._pending_unsub),
                **self.stats,
                "most_viewed": sorted(self._view_counts.items(), key=lambda x: -x[1])[:10],
            }

    def audit_and_repair(self):
        """
        Consistency audit (runs every 60s).
        Subscribe-only guarantee: repairs missing subscriptions immediately.
        NEVER directly unsubscribes (delegates unsubscription safely through debounce).
        """
        to_repair = []
        with self._lock:
            for t in set(self._view_counts.keys()) | set(self._execution_counts.keys()):
                if t not in self._subscribed:
                    if len(self._subscribed) < self._max:
                        self._subscribed.add(t)
                        to_repair.append(t)
                        self.stats["audit_repairs"] += 1
                        self.stats["subscribe_calls"] += 1
                    self._pending_unsub.pop(t, None)

        if to_repair:
            print(f"[SubscriptionAudit] Repaired {len(to_repair)} missing subscriptions: {to_repair}")
            angel_sub_worker.shared.submit(self._angel.subscribe_tickers, to_repair)

    def _process_pending(self):
        while True:
            time.sleep(30)
            to_unsub = []
            with self._lock:
                now = time.time()
                for t, ts in list(self._pending_unsub.items()):
                    # Must have elapsed 5m debounce AND have zero viewer & zero execution interest
                    if now - ts > 300 and not self._has_interest(t):
                        to_unsub.append(t)
                for t in to_unsub:
                    del self._pending_unsub[t]
                    self._lru.pop(t, None)
                    self._subscribed.discard(t)
            if to_unsub:
                self.stats["unsubscribe_calls"] += len(to_unsub)
                print(f"[ViewedTicker] Unsubscribing {len(to_unsub)} tickers: {to_unsub}")
                angel_sub_worker.shared.submit(self._angel.unsubscribe_tickers, to_unsub)

viewed_ticker_mgr = None  # initialized in startup

# ── YFinance concurrent download limiter ──
# Prevents 100 concurrent yfinance calls when many users request different tickers.
_yf_semaphore = threading.BoundedSemaphore(5)
# bg semaphore matches ThreadPoolExecutor(max_workers=3) in _daily_prefill_all — no artificial queuing
_yf_bg_semaphore = threading.BoundedSemaphore(3)

def _yf_bg_download(yf_ticker: str, period: str, interval: str, timeout=8):
    """Wrapper around yf.download for background tasks (separate semaphore from user requests)."""
    acquired = _yf_bg_semaphore.acquire(blocking=True, timeout=30)
    if not acquired:
        print(f"[YFRateLimit] BG timeout waiting for semaphore for {yf_ticker}")
        return None
    try:
        return yf.download(yf_ticker, period=period, interval=interval, progress=False, auto_adjust=True, timeout=timeout)
    finally:
        _yf_bg_semaphore.release()

def _yfinance_limited_download(yf_ticker: str, period: str, interval: str, timeout=15):
    """Wrapper around yf.download with concurrency limiting."""
    acquired = _yf_semaphore.acquire(blocking=True, timeout=30)
    if not acquired:
        print(f"[YFRateLimit] Timeout waiting for semaphore for {yf_ticker}")
        return None
    try:
        return yf.download(yf_ticker, period=period, interval=interval, progress=False, auto_adjust=True, timeout=timeout)
    finally:
        _yf_semaphore.release()

# Phase 15A: Swagger UI / ReDoc / raw OpenAPI schema expose the full API
# surface (every route, param, and response shape) to anyone who requests
# them. Harmless in dev; unnecessary information disclosure once this is
# reachable from the public internet. ENVIRONMENT defaults to "development"
# (docs on) so nothing changes for the existing local workflow -- set
# ENVIRONMENT=production in backend/.env (already read via load_dotenv() in
# database.py, imported above this line) to turn them off.
_is_production = os.getenv("ENVIRONMENT", "development").strip().lower() == "production"
app = FastAPI(
    title="Stock Market API",
    docs_url=None if _is_production else "/docs",
    redoc_url=None if _is_production else "/redoc",
    openapi_url=None if _is_production else "/openapi.json",
)

# Cache-Control middleware: aggressive cache for assets, no-cache for HTML
class CacheControlMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        path = request.url.path
        if path.startswith('/logos/') or path.endswith(('.svg', '.png', '.jpg', '.jpeg', '.gif', '.ico')):
            response.headers['Cache-Control'] = 'public, max-age=86400'
        elif path.endswith(('.js', '.css')):
            # The served frontend (FRONTEND_DIR = <repo>/frontend) references every js/css file
            # with ?v=<version> (tools/bump-version.py), so a 1 h cache never serves stale code.
            response.headers['Cache-Control'] = 'public, max-age=3600'
        elif path.endswith('.html') or path == '/' or path == '':
            # 'private, must-revalidate' lets the browser store the page
            # in its Back/Forward Cache (bfcache) so navigating Back is
            # instant. The browser still re-validates with the server when
            # doing a fresh forward navigation.
            response.headers['Cache-Control'] = 'private, must-revalidate'
        elif path.startswith('/api/stock-data'):
            # Chart data is still never stored by the BROWSER: a stale chart in the
            # tab is worse than a slow one.
            response.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate'
            # nginx normally must not cache these either. It once answered the
            # client's re-poll with the PRE-fill body, so a chart stayed incomplete
            # until the user manually refreshed; X-Accel-Expires:0 is nginx's own
            # "do not cache this response" directive and is what fixed that.
            # Since the intraday endpoint now answers from storage and repairs in
            # the background (see _sync_repair_recent_bg), a COMPLETE body is safe
            # to keep for nginx's 10 s window. The endpoint sets
            # request.state.chart_uncacheable when THIS response may still be a
            # pre-fill one; only then is the no-cache directive sent.
            _may_cache = (path.startswith('/api/stock-data/intraday')
                          and not getattr(request.state, 'chart_uncacheable', False))
            if not _may_cache:
                response.headers['X-Accel-Expires'] = '0'
        elif path.startswith(('/api/portfolio', '/api/trade', '/api/watchlist', '/api/auth', '/api/user')):
            # Security hardening: ensure authenticated user responses are NEVER stored by intermediate caches
            response.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, private'
            response.headers['Pragma'] = 'no-cache'
        return response

app.add_middleware(CacheControlMiddleware)

# Module-level constants (built once, not per-request)
INDEX_MAP = {
    "NIFTY":           "^NSEI",
    "SENSEX":          "^BSESN",
    "BANKNIFTY":       "^NSEBANK",
    "FINNIFTY":        "NIFTY_FIN_SERVICE.NS",
    "MIDCAP":          "NIFTY_MID_SELECT.NS",   # NIFTY MIDCAP SELECT, not Midcap 50 (^NSEMDCP50)
    "SMALLCAP":        "^CNXSC",
    "NIFTY_AUTO":      "^CNXAUTO",
    "NIFTY_IT":        "^CNXIT",
    "NIFTY_PHARMA":    "^CNXPHARMA",
    "NIFTY_FMCG":      "^CNXFMCG",
    "NIFTY_METAL":     "^CNXMETAL",
    "NIFTY_ENERGY":    "^CNXENERGY",
    "NIFTY_MEDIA":     "^CNXMEDIA",
    "NIFTY_PSU_BANK":  "^CNXPSUBANK",
    "NIFTY_REALTY":    "^CNXREALTY",
    "NIFTY_INFRA":     "^CNXINFRA",
    "NIFTY_CPSE":      "NIFTYCPSE.NS",
    "NIFTY_MNC":       "NIFTYMNC.NS",
}
_REVERSE_INDEX_MAP = {v: k for k, v in INDEX_MAP.items()}

from fastapi.exceptions import RequestValidationError as _ReqValErr

@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})

@app.exception_handler(_ReqValErr)
async def validation_exception_handler(request: Request, exc: _ReqValErr):
    return JSONResponse(status_code=422, content={"detail": exc.errors()})

@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    import traceback
    traceback.print_exc()
    return JSONResponse(status_code=500, content={"detail": "Internal server error"})

from fastapi.responses import Response

@app.get("/favicon.ico", include_in_schema=False)

async def favicon():

    return Response(content=b"", media_type="image/x-icon")

# ==================== AUTH ENDPOINTS ====================

import auth

from slowapi.errors import RateLimitExceeded

from fastapi import Request

from fastapi.responses import JSONResponse

# Rate limiter -- shared instance from rate_limiter.py so routers/*.py can
# also import it without a circular import (they're imported by main.py
# before this point in the file).
from rate_limiter import limiter
app.state.limiter = limiter

@app.exception_handler(RateLimitExceeded)

async def rate_limit_handler(request: Request, exc: RateLimitExceeded):
    return JSONResponse(
        status_code=429,
        content={"detail": "Too many requests. Please try again later."}
    )

NSE_HOLIDAYS = set()
_holidays_lock = threading.Lock()

# ── Timeframe tiers ────────────────────────────────────────────────────────
# 5m is the ONLY intraday source of truth fetched from the provider. 15m/30m/1h/4h
# are DERIVED from stored 5m on the fly (CandleResampler, 09:15 NSE-aligned) and
# are never stored: 5m retention keeps only the newest ~60 sessions, so a stored
# derived copy would outlive its own source and silently disagree with it.
# 1D is its own provider source; 1W/1M are derived from 1D. 1m is read-only legacy
# (built from live ticks) and is never repaired.
INTRADAY_TFS = ("1m", "5m", "15m", "30m", "1h", "4h")
DERIVED_FROM_5M = ("15m", "30m", "1h", "4h")
backfill_locks = set()
_backfill_lock = threading.Lock()

# Per-ticker backfill cooldown.
# The chart frontend polls every ~10s and each poll can re-dispatch a gap-fill
# for the same ticker/interval, which hammered AngelOne/yfinance until both
# rate-limited us -- so "backfill doesn't happen" was largely self-inflicted.
# A short cooldown after a SUCCESS still lets a later poll discover a *new* gap;
# a longer one after a transient failure stops the retry storm; a permanent
# failure (unknown/invalid symbol) is parked longest so neither provider is
# called again for it. State is a bounded in-process dict -- no new infra.
_backfill_cooldown: Dict[str, float] = {}
_backfill_cooldown_lock = threading.Lock()
# Keys currently RESERVED by a running fill (see _try_reserve_backfill). Tracked
# separately so bounded eviction can never drop a live reservation and let a
# concurrent duplicate fill start. Guarded by `_backfill_cooldown_lock`.
_backfill_inflight: set = set()
_BACKFILL_OK_COOLDOWN_SEC = 60           # success: allow later polls to fill new gaps
_BACKFILL_FAIL_COOLDOWN_SEC = 300        # transient provider failure (rate limit/network)
_BACKFILL_PERMANENT_COOLDOWN_SEC = 1800  # invalid/unsupported symbol
_BACKFILL_COOLDOWN_MAX_KEYS = 4000       # bounded memory

# SEC-02: the 1D/1W/1M gap-fill paths in /api/stock-data/{range,weekly,monthly}
# (and history-before, which reuses them) run on PUBLIC, unauthenticated
# requests but were NOT covered by the per-ticker cooldown above. For a ticker
# whose stored history is short or stale the "need fill" test stays true on
# EVERY request, so each visit could re-download a full `period='max'` history
# from yfinance. These routes now consult the same _backfill_cooldown registry,
# throttling a repeat provider attempt for the same ticker to once per window.
# A normal success is unaffected: the candles are stored by then, so the next
# request for that ticker is served straight from the DB with no provider call.
_DAILY_HISTORY_FILL_COOLDOWN_SEC = 300

# Tickers a user just opened that are missing recent intraday data. The request
# path only ENQUEUES them; the background gap sweep does the fetching, paced by
# historical_service._throttle_historical_call(). That keeps the request fast and
# the provider usage under Angel One's rate limit, while still filling the ticker
# the user is looking at first -- and once stored, every later visitor gets it
# straight from the DB with no provider call at all.
_gap_sweep_queue: set = set()


def _request_gap_sweep(ticker: str):
    try:
        t = (ticker or '').strip().upper().replace('.NS', '').replace('.BO', '')
        if t:
            _gap_sweep_queue.add(t)
    except Exception:
        pass


# SEC-02 follow-up: injectable clock so reservation/cooldown expiry is testable
# deterministically (no sleeps). Defaults to the wall clock used before.
_backfill_clock = time.time

# A reservation is a SHORT-lived cooldown entry written BEFORE provider work
# starts, so a concurrent caller for the same key cannot also begin the fill.
# It also self-expires, so a crashed/aborted fill can never block a ticker
# permanently. Transient failures are finalised with a short backoff rather than
# the (longer) success cooldown.
_BACKFILL_INFLIGHT_SEC = 45
_BACKFILL_FAIL_MIN_SEC = 30

# Process-wide ceiling on NEW on-demand provider-backed fills per minute. This
# bounds the "one client enumerates many DISTINCT tickers" case that the per-IP
# request limit cannot (each request is a different ticker). 60/min ~= 1 fill/s
# process-wide = 5x the strictest existing provider control (AngelOne account
# pacing in historical_service, 1 call per 5s). Override with
# ONDEMAND_FILL_BUDGET_PER_MIN; 0 disables the budget.
_ONDEMAND_FILL_BUDGET_PER_MIN = int(os.getenv("ONDEMAND_FILL_BUDGET_PER_MIN", "60"))
_ondemand_budget_lock = threading.Lock()
_ondemand_budget = {"window_start": 0.0, "used": 0}


def _cooldown_put_locked(key: str, until: float):
    """Insert/overwrite a cooldown entry with the bounded-eviction policy.
    Caller must hold `_backfill_cooldown_lock`."""
    if len(_backfill_cooldown) >= _BACKFILL_COOLDOWN_MAX_KEYS and key not in _backfill_cooldown:
        # Drop the oldest quarter to stay bounded without unbounded growth.
        # Prefer entries that are NOT live in-flight reservations: a running
        # fill's reservation (the shortest expiry, now+45s) would otherwise be
        # evicted first and let a concurrent duplicate start. Falls back to any
        # entry only if every slot is currently reserved -- keeps the registry
        # bounded in the pathological case.
        victims = sorted((k for k in _backfill_cooldown if k not in _backfill_inflight),
                         key=_backfill_cooldown.get)
        if not victims:
            victims = sorted(_backfill_cooldown, key=_backfill_cooldown.get)
        for k in victims[:max(1, _BACKFILL_COOLDOWN_MAX_KEYS // 4)]:
            _backfill_cooldown.pop(k, None)
            _backfill_inflight.discard(k)
    _backfill_cooldown[key] = until


def _backfill_cooldown_active(key: str) -> bool:
    now = _backfill_clock()
    with _backfill_cooldown_lock:
        until = _backfill_cooldown.get(key, 0.0)
        if until > now:
            return True
        if until:
            _backfill_cooldown.pop(key, None)
            _backfill_inflight.discard(key)
    return False


def _set_backfill_cooldown(key: str, seconds: float):
    now = _backfill_clock()
    with _backfill_cooldown_lock:
        _backfill_inflight.discard(key)
        _cooldown_put_locked(key, now + seconds)


def _try_reserve_backfill(key: str, inflight_sec: float = _BACKFILL_INFLIGHT_SEC) -> bool:
    """Atomically claim `key` for a provider fill (check-and-set under one lock).

    Returns True only if the key is currently free; installs a short-lived
    in-flight reservation so a concurrent caller cannot start the same fill. The
    caller must finalise it with `_set_backfill_cooldown`, or the reservation
    expires on its own after `inflight_sec`."""
    now = _backfill_clock()
    with _backfill_cooldown_lock:
        if _backfill_cooldown.get(key, 0.0) > now:
            return False
        # Mark in-flight BEFORE inserting so the insert's own eviction pass can
        # never evict the reservation we are about to take.
        _backfill_inflight.add(key)
        _cooldown_put_locked(key, now + inflight_sec)
        return True


def _release_backfill(key: str):
    """Drop a reservation when no provider call was actually started (e.g. the
    global budget was exhausted), so the ticker is not penalised."""
    with _backfill_cooldown_lock:
        _backfill_inflight.discard(key)
        _backfill_cooldown.pop(key, None)


def _try_consume_ondemand_budget() -> bool:
    """Atomically take one slot from the process-wide on-demand fill budget.

    Non-blocking: returns False immediately when the current window is exhausted
    (callers then serve stored data only). Stored reads / cache hits never reach
    here, so they are not counted."""
    if _ONDEMAND_FILL_BUDGET_PER_MIN <= 0:
        return True
    now = _backfill_clock()
    with _ondemand_budget_lock:
        if now - _ondemand_budget["window_start"] >= 60.0:
            _ondemand_budget["window_start"] = now
            _ondemand_budget["used"] = 0
        if _ondemand_budget["used"] >= _ONDEMAND_FILL_BUDGET_PER_MIN:
            return False
        _ondemand_budget["used"] += 1
        return True

def _safe_logo(val, ticker=None):
    """Return logo only if it is a valid, trusted image URL; otherwise default to local /logos/{ticker}.svg."""
    if val:
        val_str = str(val).strip()
        if val_str and "gstatic.com" not in val_str and "faviconV2" not in val_str:
            if val_str.startswith("https://s3-symbol-logo.tradingview.com/") or val_str.startswith("logos/") or val_str.startswith("/logos/"):
                return val_str
            if val_str.startswith("data:image/"):
                return val_str
            if (val_str.startswith("http://") or val_str.startswith("https://")) and any(val_str.lower().endswith(ext) for ext in [".svg", ".png", ".jpg", ".jpeg", ".webp"]):
                return val_str
    if ticker:
        clean = str(ticker).strip().upper().replace('.NS', '').replace('.BO', '')
        return f"/logos/{clean}.svg"
    return ""

# --- In-memory TTL cache for yfinance results ---
_live_prices_cache: dict = {}
_live_prices_cache_lock: dict = {}
_live_prices_cache_lock_dict_mutex = threading.Lock()
LIVE_CACHE_TTL_OPEN = 60    # seconds during market hours
LIVE_CACHE_TTL_CLOSED = 3600  # 1 hour when market closed — data doesn't change
LIVE_CACHE_MAX = 100  # max entries before eviction
_ticker_last_update: dict = {}  # ticker -> timestamp of last successful price fetch

def _live_cache_ttl() -> int:
    return LIVE_CACHE_TTL_OPEN if is_market_open_now() else LIVE_CACHE_TTL_CLOSED

# --- TTL cache for yfinance failures (delisted / invalid tickers) ---
# Prevents repeated slow yfinance downloads for tickers that are known to fail
# Now delegates to the centralized YFinanceDownloader for consistent error handling
from yfinance_downloader import yf_downloader, YFErrorClass, YFinanceDownloader
_YFINANCE_FAILED: Dict[str, float] = {}  # kept for backward compat; delegates to yf_downloader
_YFINANCE_FAILED_LOCK = threading.Lock()
_YFINANCE_FAILED_TTL = 3600  # kept for backward compat

# --- TTL cache for all-stocks endpoint (refreshes frequently for live price/gain percentages) ---
_all_stocks_cache_bytes: Optional[bytes] = None
_all_stocks_cache_ts: float = 0
_ALL_STOCKS_CACHE_TTL = 60  # 60 seconds

# --- TTL cache for news endpoints (avoid expensive StockData queries) ---
_news_general_cache: dict = None
_news_general_cache_ts: float = 0
# OrderedDict so the hard cap below can evict the LRU entry in O(1)
# (move-to-end on hit, popitem(last=False) on overflow) instead of an
# O(n) scan/sort on every write.
_news_ticker_cache: "OrderedDict[str, dict]" = OrderedDict()
_NEWS_CACHE_TTL = 180  # 180 seconds
# An EMPTY /api/news/ticker result is a transient fallback ("no live quote AND
# no stored 1D candle"), not real content. Caching it for the full TTL pinned
# "no news" on the Overview page; it is cached only briefly so a recovery is
# picked up quickly while still avoiding a DB hit on every request.
_NEWS_TICKER_EMPTY_TTL = 30  # 30 seconds
_MAX_NEWS_CACHE_ENTRIES = 500  # hard cap alongside the TTL above

# --- AngelOne WebSocket Tick Buffer (thread-safe) ---
# AngelOne WS runs in a background thread; ticks are buffered here
# and flushed to dashboard WS clients by an asyncio task every ~200ms.
_angel_tick_buffer: Dict[str, Dict] = {}
_angel_tick_buffer_lock = threading.Lock()
_last_angel_tick_time: float = 0.0  # updated by _on_angel_tick, read by watchdog
_last_angel_ts_per_ticker: Dict[str, float] = {}  # per-ticker last tick ts for WS reconnect recovery
_last_aggregator_feed_ts: Dict[str, float] = {}  # shared dedup: last tick epoch fed to aggregator by any source

# ── Sector map (ticker → sector name) ──
_SECTOR_MAP: Dict[str, str] = {}
_sector_tickers: Dict[str, list] = {}  # sector -> list of tickers (built at startup)

_sec_path = os.path.join(os.path.dirname(__file__), "sector_data.json")
if os.path.exists(_sec_path):
    try:
        with open(_sec_path, "r") as _sf:
            _s_raw = json.load(_sf)
        _SECTOR_MAP.update({k.upper(): v for k, v in _s_raw.items()})
        for _tk, _sc in _SECTOR_MAP.items():
            if _sc not in _sector_tickers: _sector_tickers[_sc] = []
            _sector_tickers[_sc].append(_tk)
    except Exception as _se:
        pass

# ── Sector Aliases & Matching Helpers ──
SECTOR_ALIASES_MAP: Dict[str, list] = {
    "it": ["IT", "Information Technology", "Tech", "Technology", "Software", "Computers - Software"],
    "technology": ["IT", "Information Technology", "Tech", "Technology", "Software", "Computers - Software"],
    "tech": ["IT", "Information Technology", "Tech", "Technology", "Software"],
    "information technology": ["IT", "Information Technology", "Tech", "Technology", "Software"],
    
    "oil & gas": ["Energy", "Oil & Gas", "Oil and Gas", "Power", "Petroleum", "Oil", "Gas", "Utilities"],
    "oil and gas": ["Energy", "Oil & Gas", "Oil and Gas", "Power", "Petroleum", "Oil", "Gas", "Utilities"],
    "energy": ["Energy", "Oil & Gas", "Oil and Gas", "Power", "Petroleum", "Oil", "Gas", "Utilities"],
    "power": ["Energy", "Power", "Oil & Gas", "Oil and Gas", "Utilities"],
    
    "pharma": ["Pharma", "Healthcare", "Pharmaceuticals", "Health Care", "Biotechnology"],
    "healthcare": ["Pharma", "Healthcare", "Pharmaceuticals", "Health Care", "Biotechnology"],
    "pharmaceuticals": ["Pharma", "Healthcare", "Pharmaceuticals", "Health Care", "Biotechnology"],
    
    "banking": ["Banking", "Banks", "Financial Services", "Financial", "Finance", "NBFC"],
    "financial services": ["Banking", "Banks", "Financial Services", "Financial", "Finance", "NBFC"],
    "banks": ["Banking", "Banks", "Financial Services", "Financial", "Finance"],
    
    "auto": ["Auto", "Automobile", "Automobiles", "Automotive", "Motors", "Vehicles"],
    "automobile": ["Auto", "Automobile", "Automobiles", "Automotive", "Motors"],
    "automotive": ["Auto", "Automobile", "Automobiles", "Automotive", "Motors"],
    
    "metal": ["Metal", "Metals", "Mining", "Steel", "Minerals"],
    "metals": ["Metal", "Metals", "Mining", "Steel", "Minerals"],
    
    "fmcg": ["FMCG", "Fast Moving Consumer Goods", "Consumer Goods", "Food"],
    "consumer durables": ["Consumer Durables", "Durables", "Consumer Discretionary", "Appliances"],
    "telecom": ["Telecom", "Telecommunication", "Telecommunications", "Communication"],
    "media": ["Media", "Media & Entertainment", "Entertainment", "Broadcasting"],
    "industrials": ["Industrials", "Industrial", "Capital Goods", "Manufacturing", "Engineering", "Infrastructure"],
    "realty": ["Realty", "Real Estate", "Properties", "Construction - Real Estate"],
    "real estate": ["Realty", "Real Estate", "Properties", "Construction - Real Estate"],
    "equities": ["Equities", "Other", "Unknown", ""],
}

def _get_sector_aliases(sec_name: str) -> list[str]:
    if not sec_name:
        return []
    s = sec_name.strip().lower()
    if s in SECTOR_ALIASES_MAP:
        return list(dict.fromkeys([sec_name.strip()] + SECTOR_ALIASES_MAP[s]))
    for k, aliases in SECTOR_ALIASES_MAP.items():
        if s == k or any(s == a.lower() for a in aliases):
            return list(dict.fromkeys([sec_name.strip()] + aliases))
    return [sec_name.strip()]

def _is_sector_match(stock_sector: str, query_aliases: list[str]) -> bool:
    import re
    target = str(stock_sector or '').strip().lower()
    if not target:
        return False
    for a in query_aliases:
        a_low = a.lower().strip()
        if not a_low:
            continue
        if target == a_low:
            return True
        if len(target) <= 3 or len(a_low) <= 3:
            if re.search(r'\b' + re.escape(a_low) + r'\b', target) or re.search(r'\b' + re.escape(target) + r'\b', a_low):
                return True
        else:
            if a_low in target or target in a_low or re.search(r'\b' + re.escape(a_low) + r'\b', target):
                return True
    return False

# ── Market Cap map (ticker → 'large' | 'mid' | 'small') ──
_CAP_MAP: Dict[str, str] = {}
_cap_path = os.path.join(os.path.dirname(__file__), "market_cap_data.json")
if os.path.exists(_cap_path):
    try:
        with open(_cap_path, "r") as _cf:
            _c_raw = json.load(_cf)
        for _t in _c_raw.get("large", []): _CAP_MAP[_t.upper()] = "large"
        for _t in _c_raw.get("mid", []): _CAP_MAP[_t.upper()] = "mid"
        for _t in _c_raw.get("small", []): _CAP_MAP[_t.upper()] = "small"
    except Exception as _ce:
        pass

# ── Monitoring counters ──
_monitoring = {
    "yfinance_requests": 0,           # total yfinance API calls
    "yfinance_cache_hits": 0,         # served from in-memory cache
    "yfinance_cache_misses": 0,       # had to fetch from yfinance
    "yfinance_semaphore_timeouts": 0, # timed out waiting for semaphore
    "yfinance_semaphore_total_waits": 0,
    "yfinance_errors": 0,             # yfinance returned error/empty
    "ws_reconnects": 0,               # WS disconnect → reconnect cycles
    "ws_replay_count": 0,             # tickers replayed after reconnect
    "rest_fallback_count": 0,         # times REST poller was sole data source
    "aggregator_ticks_processed": 0,  # total ticks fed into aggregator
    "last_reset_time": 0.0,           # when counters were last zeroed
}
_monitoring["last_reset_time"] = time.time()

# ── Phase 14: production monitoring ──────────────────────────────────────
# Reuses existing counters/stats wherever they already exist (_monitoring
# above, ViewedTickerManager.get_metrics(), CandleCache.get_stats(),
# LiveTimeframeManager.get_stats(), monitor.py's Monitor class at
# /api/monitoring/candle-system). This section only adds what's genuinely
# missing: process RSS/CPU/threads, event-loop lag, DB pool introspection,
# and prefill running/completion state. Read-only -- no existing behavior,
# config, or architecture changes.

_cpu_monitor_last_cpu: Optional[float] = None
_cpu_monitor_last_wall: Optional[float] = None


def _get_process_rss_mb() -> Optional[float]:
    """Current resident set size in MB. Reads /proc/self/status on Linux
    (the actual current RSS -- deliberately NOT resource.getrusage().ru_maxrss,
    which is a peak-EVER high-water mark that never reflects memory being
    freed). Falls back to the Win32 GetProcessMemoryInfo API for local
    Windows development. Returns None if neither is available rather than
    reporting a misleading number -- honest absence beats a wrong value."""
    try:
        with open("/proc/self/status") as f:
            for line in f:
                if line.startswith("VmRSS:"):
                    return round(int(line.split()[1]) / 1024, 1)
    except (FileNotFoundError, OSError):
        pass
    try:
        import ctypes
        from ctypes import wintypes

        class _PMC(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                        ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                        ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]
        psapi = ctypes.WinDLL("psapi.dll")
        kernel32 = ctypes.WinDLL("kernel32.dll")
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(_PMC), wintypes.DWORD]
        psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
        counters = _PMC()
        counters.cb = ctypes.sizeof(_PMC)
        if psapi.GetProcessMemoryInfo(kernel32.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
            return round(counters.WorkingSetSize / 1024 / 1024, 1)
    except Exception:
        pass
    return None


def _get_cpu_percent() -> Optional[float]:
    """Instantaneous CPU% since the LAST call to this function -- computed as
    (delta of cumulative process CPU time) / (delta of wall-clock time) * 100.
    Deliberately NOT the same thing as cumulative CPU-seconds (that would
    only ever grow and isn't a percentage), and NOT psutil's blocking
    interval-sample style either: time.process_time() is cross-platform
    stdlib (Linux prod + Windows dev), and the delta is computed cheaply at
    request time with no background polling loop. Returns None on the first
    call after startup (nothing to diff against yet) rather than a
    misleading 0.0 or 100.0.

    Can legitimately exceed 100%: time.process_time() sums CPU time across
    EVERY thread in the process, so a multi-threaded workload (e.g. the
    3-worker daily prefill running alongside the main event loop thread)
    using ~5 cores at once reports ~500%, the same convention top/htop use
    for multi-threaded processes. Not a bug -- verified live during a
    prefill run and cross-checked against the wall-clock-vs-cumulative-CPU
    measurement from the earlier Phase 4 investigation."""
    global _cpu_monitor_last_cpu, _cpu_monitor_last_wall
    cpu_now = time.process_time()
    wall_now = time.monotonic()
    prev_cpu, prev_wall = _cpu_monitor_last_cpu, _cpu_monitor_last_wall
    _cpu_monitor_last_cpu, _cpu_monitor_last_wall = cpu_now, wall_now
    if prev_cpu is None or wall_now <= prev_wall:
        return None
    wall_delta = wall_now - prev_wall
    cpu_delta = cpu_now - prev_cpu
    return round(max(0.0, (cpu_delta / wall_delta) * 100), 1)


def _get_memory_diagnostics(top_n: int = 15) -> Optional[dict]:
    """POST-LOAD MEMORY INVESTIGATION: only returns data when MEMORY_TRACE=1
    started tracemalloc at import time (see top of this file) -- returns None
    otherwise, so /api/health's response shape is unchanged in production.

    traced_current/traced_peak are tracemalloc's own view of live Python
    object memory -- NOT the same thing as process RSS. The gap between
    traced_peak and process RSS is the single most important number this
    produces: a small gap means the growth IS real, tracked Python objects
    (this function's top_allocations then says which ones); a LARGE gap
    means most of the extra RSS is malloc-arena/allocator overhead that
    tracemalloc structurally cannot see (freed-but-not-returned-to-the-OS
    memory), which points at allocator tuning instead of object retention.
    thread_count is included alongside for the same reason -- glibc gives
    each thread its own malloc arena by default, so thread churn is a
    plausible independent contributor to that gap."""
    if not (os.getenv("MEMORY_TRACE") == "1"):
        return None
    try:
        import tracemalloc
        if not tracemalloc.is_tracing():
            return None
        current, peak = tracemalloc.get_traced_memory()
        result = {
            "traced_current_mb": round(current / 1024 / 1024, 1),
            "traced_peak_mb": round(peak / 1024 / 1024, 1),
            "rss_mb": _get_process_rss_mb(),
            "thread_count": threading.active_count(),
        }
        # snapshot()+statistics() is the expensive part -- with this app's
        # allocation volume (170K+ instrument rows alone) it was observed to
        # take well over 90s and made /api/health itself hang, so it's
        # opt-in via ?top_allocations=1 rather than on every call.
        if top_n > 0:
            snapshot = tracemalloc.take_snapshot()
            top_stats = snapshot.statistics("lineno")
            result["top_allocations"] = [
                {
                    "file_line": str(stat.traceback[0]) if stat.traceback else "?",
                    "size_mb": round(stat.size / 1024 / 1024, 2),
                    "count": stat.count,
                }
                for stat in top_stats[:top_n]
            ]
        return result
    except Exception as e:
        return {"error": str(e)}


# ── Event-loop lag probe ──
# Wakes every _EVENT_LOOP_PROBE_INTERVAL seconds and measures how late it
# actually woke up relative to when it asked to sleep -- a delayed wake-up
# means something else held the event loop (a slow sync call, GIL
# contention from a CPU-heavy background thread, etc). No busy-loop: the
# probe spends the entire interval inside asyncio.sleep().
_EVENT_LOOP_PROBE_INTERVAL = 1.0
_event_loop_lag_state = {"current_ms": 0.0, "max_ms": 0.0}
_event_loop_probe_task: Optional[asyncio.Task] = None
_event_loop_lag_last_warn = float("-inf")  # ensures the first-ever lag warning always fires, regardless of loop.time()'s (implementation-defined) reference point

# DIAGNOSTIC-ONLY, added for the EVENT LOOP LAG RESIDUAL ROOT-CAUSE
# ISOLATION investigation phase: a bounded history of every probe sample
# (wall-clock time, lag_ms), in addition to the running max_ms above, so a
# real distribution (P50/P95/P99, threshold counts) can be computed instead
# of just a running maximum. Purely additive -- does not change what the
# probe measures, its cadence, or its existing 500ms warning behavior.
# 7200 entries at one sample/second is 2 hours of history, a few hundred KB
# at most. Read via _event_loop_lag_stats() below; surfaced at /api/health
# for this investigation only, not a permanent monitoring commitment.
_event_loop_lag_history: "deque" = deque(maxlen=7200)


# IndexDailyBackfill / DailyFrom5m are idempotent backfills, not latency paths.
# They ran every ~5 minutes (max(300, ...)) and were the dominant continuous disk
# reader on the 1 GB box (pidstat: ~300-345 kB/s from this worker, while the API
# was idle), which saturated I/O (wa 64-89 %, PSI io ~89 %) and stalled the single
# event loop. 30 minutes is ample for a backfill and cuts that loop's I/O by ~83 %.
_INDEX_DAILY_BACKFILL_INTERVAL_S = 1800
_last_stack_dump_ts = 0.0


def _dump_thread_stacks(max_frames: int = 8) -> None:
    """Print every thread's Python stack (innermost frames last), GIL-safe."""
    try:
        import sys as _sys, traceback as _tb
        names = {t.ident: t.name for t in threading.enumerate()}
        out = ["[Monitor] Thread stacks (event loop stalled):"]
        for ident, frame in _sys._current_frames().items():
            out.append(f"--- {names.get(ident, '?')} ({ident})")
            # The main thread is the event loop: keep its whole stack, so a stall
            # names the route/task that blocked it (8 frames showed only SQLAlchemy).
            depth = 60 if ident == threading.main_thread().ident else max_frames
            out.extend(l.rstrip() for l in _tb.format_stack(frame)[-depth:])
        print("\n".join(out), flush=True)
        # One line naming OUR code on the event loop (the full dump is long).
        _main = _sys._current_frames().get(threading.main_thread().ident)
        if _main is not None:
            _ours = [f"{fs.filename.rsplit('/', 1)[-1]}:{fs.lineno} {fs.name}"
                     for fs in _tb.extract_stack(_main) if "/backend/" in fs.filename]
            print("[Monitor] event loop blocked in: " + (" > ".join(_ours) or "(no backend frame)"), flush=True)
    except Exception as e:
        print(f"[Monitor] stack dump failed: {e}")

async def _event_loop_lag_probe():
    loop = asyncio.get_event_loop()
    next_expected = loop.time() + _EVENT_LOOP_PROBE_INTERVAL
    while True:
        await asyncio.sleep(_EVENT_LOOP_PROBE_INTERVAL)
        now = loop.time()
        lag_ms = max(0.0, (now - next_expected) * 1000)
        _event_loop_lag_state["current_ms"] = round(lag_ms, 1)
        _event_loop_lag_history.append((time.time(), lag_ms))
        if lag_ms > _event_loop_lag_state["max_ms"]:
            _event_loop_lag_state["max_ms"] = round(lag_ms, 1)
        if lag_ms > 500:
            global _event_loop_lag_last_warn
            # Rate-limited to at most one warning per 60s so a sustained-lag
            # period doesn't spam the log every single probe tick.
            if now - _event_loop_lag_last_warn > 60:
                print(f"[Monitor] Event loop lag {lag_ms:.0f}ms exceeds 500ms threshold")
                # INCIDENT-DIAGNOSTIC: a synchronous block never appears in asyncio task
                # stacks, so dump every thread's stack. Bounded: at most one dump per 60 s.
                # NOT faulthandler.dump_traceback_later: its watchdog reads other threads'
                # frames from a C thread without the GIL while they run, and on Windows that
                # crashed the whole process (exit 0xC0000005, cut off mid-dump) whenever a page
                # load stalled the loop for 2 s. _dump_thread_stacks takes the GIL, so it is safe.
                try:
                    global _last_stack_dump_ts
                    _now_dump = time.time()
                    if lag_ms >= 2000 and (_now_dump - _last_stack_dump_ts) >= 60:
                        _last_stack_dump_ts = _now_dump
                        _t = threading.Timer(1.0, _dump_thread_stacks)
                        _t.daemon = True
                        _t.start()
                except Exception:
                    pass
                _event_loop_lag_last_warn = now
        next_expected = now + _EVENT_LOOP_PROBE_INTERVAL


def _event_loop_lag_stats() -> dict:
    """Read-only: percentile/threshold-count stats computed from the
    diagnostic history above. No new probing -- pure post-hoc arithmetic on
    samples _event_loop_lag_probe() already collected."""
    samples = sorted(lag for _, lag in _event_loop_lag_history)
    n = len(samples)
    if n == 0:
        return {"samples": 0}

    def _pct(p):
        idx = min(n - 1, int(round(p * (n - 1))))
        return round(samples[idx], 1)

    return {
        "samples": n,
        "p50_ms": _pct(0.50),
        "p95_ms": _pct(0.95),
        "p99_ms": _pct(0.99),
        "max_ms": round(samples[-1], 1),
        "over_100ms": sum(1 for s in samples if s > 100),
        "over_500ms": sum(1 for s in samples if s > 500),
        "over_1000ms": sum(1 for s in samples if s > 1000),
        "over_2000ms": sum(1 for s in samples if s > 2000),
        "over_5000ms": sum(1 for s in samples if s > 5000),
    }


def _get_db_pool_stats() -> dict:
    """Read-only introspection of the existing SQLAlchemy pool -- opens no
    new connections, changes no config. pool_size/max_overflow stay exactly
    as set in database.py (20/30), which the earlier connection-exhaustion
    investigation already proved correct for this app's startup/background
    concurrency; Phase 14 does not touch that."""
    try:
        pool = database.engine.pool
        size = pool.size()
        checked_out = pool.checkedout()
        max_overflow = getattr(pool, "_max_overflow", None)
        max_total = (size + max_overflow) if max_overflow is not None else None
        return {
            "pool_size": size,
            "checked_out": checked_out,
            "max_overflow": max_overflow,
            "available": (max_total - checked_out) if max_total is not None else None,
        }
    except Exception as e:
        return {"error": str(e)}


# ── Prefill observability (main.py's _daily_prefill_all sets these; scheduling,
# chunking (50-ticker batches, 3 workers, 0.5s yield) and ticker selection are
# all Phase 4 and untouched here) ──
_prefill_state = {
    "running": False,
    "last_started_at": None,   # ISO timestamp, IST
    "last_completed_at": None,  # ISO timestamp, IST
    "last_duration_sec": None,
    "last_run_ok": None,       # None = never run this process lifetime
}


_db_health_cache = {"result": None, "ts": 0.0}
_DB_HEALTH_CACHE_TTL = 5  # seconds -- matches the pattern used by _all_stocks_cache etc.


def _check_db_health_sync() -> dict:
    from sqlalchemy import text as _health_text
    db = None
    try:
        db = database.SessionLocal()
        db.execute(_health_text("SELECT 1"))
        return {"reachable": True}
    except Exception as e:
        return {"reachable": False, "error": str(e)}
    finally:
        if db is not None:
            db.close()


async def _check_db_health() -> dict:
    """Lightweight connectivity check -- SELECT 1 only, never an application
    query, per the requirement that /api/health stay fast and non-blocking.
    TTL-cached for 5s: a load balancer or uptime monitor hitting /api/health
    every few seconds would otherwise open a fresh pool connection on every
    single call, adding exactly the kind of pool pressure this phase is
    meant to observe, not cause. Relies on the existing pool_timeout=10
    (database.py) as the effective ceiling rather than adding a new timeout
    mechanism, since Phase 14 is explicitly not meant to change engine/pool
    configuration."""
    now = time.time()
    if _db_health_cache["result"] is not None and (now - _db_health_cache["ts"]) < _DB_HEALTH_CACHE_TTL:
        return _db_health_cache["result"]
    result = await asyncio.to_thread(_check_db_health_sync)
    _db_health_cache["result"] = result
    _db_health_cache["ts"] = now
    return result


# --- CSRF Protection Logic ---

def generate_csrf_token():

    return secrets.token_hex(32)

@app.get("/api/csrf-token")
async def get_csrf_token_endpoint(response: Response):

    """Generate CSRF token and set cookie."""

    token = generate_csrf_token()

    # Set HttpOnly cookie for security (not accessible by JS)

    response.set_cookie(

        key="csrf_token",

        value=token,

        httponly=True,

        samesite="lax",

        secure=os.getenv("CSRF_SECURE", "false").lower() == "true",

        max_age=3600

    )

    # Return token in body (accessible by JS to send in header)

    return {"csrf_token": token}

async def validate_csrf(request: Request):
    """Dependency to validate CSRF token on specific routes."""
    csrf_cookie = request.cookies.get("csrf_token", "")
    csrf_header = request.headers.get("x-csrf-token", "")
    if not csrf_cookie or not csrf_header:
        raise HTTPException(status_code=403, detail="CSRF token missing")
    if not secrets.compare_digest(csrf_cookie.encode(), csrf_header.encode()):
        raise HTTPException(status_code=403, detail="CSRF token mismatch")
    return True



@app.delete("/api/watchlist/remove", dependencies=[Depends(validate_csrf)])

def remove_from_watchlist(ticker: str, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):

    item = db.query(models.UserWatchlist).filter(

        models.UserWatchlist.user_id == current_user.user_id,

        models.UserWatchlist.ticker == ticker

    ).first()

    if not item:

        raise HTTPException(status_code=404, detail=f"'{ticker}' not found in watchlist.")

    db.delete(item)

    # un-starring a ticker takes it out of every watchlist folder of this user too
    _user_folder_ids = db.query(models.WatchlistFolder.id).filter(models.WatchlistFolder.user_id == current_user.user_id)
    db.query(models.WatchlistFolderItem).filter(
        models.WatchlistFolderItem.ticker == ticker,
        models.WatchlistFolderItem.folder_id.in_(_user_folder_ids)).delete(synchronize_session=False)

    db.commit()

    return schemas.WatchlistRemoveResponse(message=f"{ticker} removed from watchlist")

# --- Historical API Endpoints ---

@app.get("/api/stocks-version")
def get_stocks_version():
    """Version string the browser uses to validate its localStorage stock list.

    IT MUST CHANGE WHENEVER THE UNIVERSE CHANGES. It used to be derived from the
    clock alone (the 18:00 IST daily-sync boundary), which meant a ticker inserted
    after 18:00 left the version identical -- so every browser kept a cache HIT and
    the symbol stayed invisible in search. Measured 2026-10-27: the 342 new listings
    were inserted at 21:50 while the version still read
    "2026-10-27T18:00:01|u3", so BONFIG and TONBO (both present in /api/all-stocks,
    5,738 entries) could not be found anywhere in the UI until the next 18:00.

    The version now folds in the row count, the highest id and the active count, so
    an insert, a delete or an activation flip invalidates every client immediately.
    The date is kept so name/sector edits (which change no count) still refresh daily.
    """
    now_ist = datetime.now(IST)
    if now_ist.hour >= 18:
        sync_date = now_ist.date()
    else:
        from datetime import timedelta as _td
        sync_date = (now_ist - _td(days=1)).date()

    rows = max_id = active = 0
    try:
        from sqlalchemy import text as _text
        from database import SessionLocal as _SL
        _db = _SL()
        try:
            r = _db.execute(_text(
                "SELECT COUNT(*), COALESCE(MAX(id), 0), COUNT(*) FILTER (WHERE is_active) "
                "FROM stock_metadata")).fetchone()
            rows, max_id, active = int(r[0] or 0), int(r[1] or 0), int(r[2] or 0)
        finally:
            _db.close()
    except Exception as e:
        print(f"[StocksVersion] db read failed, falling back to the date only: {e}")

    # `u` is the search-universe revision: bump it whenever the eligible universe
    # DEFINITION changes (not when rows change -- the counts above cover that).
    _UNIVERSE_REVISION = "u4"
    _rev = _data_revision()
    if rows:
        return {"version": f"{rows}-{max_id}-{active}-r{_rev}|{sync_date}|{_UNIVERSE_REVISION}"}
    return {"version": f"{sync_date}T18:00:01|{_UNIVERSE_REVISION}"}


def get_stocks_version():

    """

    Returns a version string used by the frontend to validate its localStorage

    stock-list cache.  The version is derived from the last daily-sync time

    (18:00 IST) so it increments once per day - no DB state needed.

    """

    now_ist = datetime.now(IST)

    # daily_sync_scheduler fires at 18:00 IST.  Before 18:00 today the

    # "last sync" was yesterday at 18:00; after 18:00 it is today.

    if now_ist.hour >= 18:

        sync_date = now_ist.date()

    else:

        from datetime import timedelta as _td

        sync_date = (now_ist - _td(days=1)).date()

    # `u3` is the search-universe revision. Bump it whenever the eligible
    # universe definition changes (e.g. the eligible-universe rollout) so a
    # deployed change invalidates every client's localStorage stock list at
    # once instead of waiting for the next 18:00 IST daily boundary.
    _UNIVERSE_REVISION = "u3"

    return {"version": f"{sync_date}T18:00:01|{_UNIVERSE_REVISION}"}

_all_stocks_build_lock = threading.Lock()
_all_stocks_refreshing = False


def _build_all_stocks_payload(db) -> Optional[bytes]:
    """Build the /api/all-stocks JSON payload (bytes). Pure refactor of the old body.

    Kept byte-for-byte equivalent to the inline version: same query, same NSE-preferred
    de-duplication, same fields and rounding. It is only moved into a function so the
    same code can run either inline (first request after a restart) or in a background
    thread (every later refresh).
    """
    # Search universe: EVERY instrument known in `stock_metadata`, collapsed to
    # one row per ticker (NSE preferred) below. A genuinely listed company must
    # be searchable even when its `is_active` flag is stale AND it has no stored
    # history yet: the yfinance failure tracker's periodic sync de-lists any
    # symbol that merely failed to resolve, and no data is then ever
    # fetched for it -- e.g. TAPARIA / Taparia Tools Ltd. (0 rows in stock_data
    # and 0 candles). Being searchable is a metadata concern, not a
    # data-availability one. A single query; no per-ticker round trips and no
    # candle rows are loaded.
    try:
        meta_rows = db.query(models.StockMetadata).all()
    except Exception as _universe_err:
        print(f"[AllStocks] universe query failed, falling back: {_universe_err}")
        meta_rows = []
    if not meta_rows:
        meta_rows = db.query(models.StockMetadata).filter(
            models.StockMetadata.is_active == True
        ).all()

    # Collapse NSE/BSE (and any other exchange) duplicates: one row per ticker,
    # NSE preferred, so NSE/BSE records never produce duplicate search results.
    deduped = {}
    for _m in meta_rows:
        _key = (_m.ticker or "").upper()
        if not _key:
            continue
        _prev = deduped.get(_key)
        if _prev is None or (
            (_m.exchange or "").upper() == "NSE"
            and (_prev.exchange or "").upper() != "NSE"
        ):
            deduped[_key] = _m

    market_prices = {}
    try:
        market_prices = _get_all_market_prices()
    except Exception:
        pass

    results = []
    for m in deduped.values():
        s_ticker, s_name, s_exchange, s_logo, s_base_price = (
            m.ticker, m.name, m.exchange, m.logo, m.base_price
        )
        tkr_clean = s_ticker.upper().replace('.NS', '').replace('.BO', '')
        pdata = market_prices.get(tkr_clean, {})
        base_price = pdata.get('current') or s_base_price or 0.0
        chg = pdata.get('change', 0.0)
        chg_pct = pdata.get('change_pct', 0.0)
        results.append({
            "ticker": s_ticker,
            "name": s_name,
            "logo": _safe_logo(s_logo, ticker=s_ticker),
            "exchange": s_exchange,
            "basePrice": round(float(base_price), 2),
            "change": round(float(chg), 2),
            "changePercent": round(float(chg_pct), 2),
            "change_pct": round(float(chg_pct), 2)
        })
    return json.dumps(results).encode('utf-8')


def _all_stocks_refresh_worker() -> None:
    """Rebuild the all-stocks payload OFF the request path."""
    global _all_stocks_cache_bytes, _all_stocks_cache_ts, _all_stocks_refreshing
    from database import SessionLocal
    db = None
    try:
        db = SessionLocal()
        payload = _build_all_stocks_payload(db)
        if payload is not None:
            _all_stocks_cache_bytes = payload
            _all_stocks_cache_ts = time.time()
    except Exception as e:
        print(f"[AllStocks] background rebuild failed (serving the previous list): {e}")
    finally:
        try:
            if db is not None:
                db.close()
        except Exception:
            pass
        _all_stocks_refreshing = False


def _schedule_all_stocks_refresh() -> None:
    """Start at most ONE background rebuild, whatever the request pressure."""
    global _all_stocks_refreshing
    with _all_stocks_build_lock:
        if _all_stocks_refreshing:
            return
        _all_stocks_refreshing = True
    try:
        threading.Thread(target=_all_stocks_refresh_worker, daemon=True,
                         name="all-stocks-refresh").start()
    except Exception as e:
        print(f"[AllStocks] could not start refresh thread: {e}")
        _all_stocks_refreshing = False


@app.get("/api/all-stocks")
def get_all_stocks(db: Session = Depends(get_db)):
    """Full searchable universe (one row per ticker).

    STALE-WHILE-REVALIDATE. This used to rebuild INLINE whenever the 60 s cache
    expired: 8,282 ORM rows + a 1.27 MB JSON, plus `_get_all_market_prices()`, which
    can trigger the 30-day 1D baseline query. Measured 2026-10-30: 6.4 s cold and
    **47-58 s** during the market close, on a request EVERY page load hits.

    Now an expired cache is served immediately and refreshed in a single background
    thread, so a user never waits for a rebuild. The payload is byte-identical to
    before (same fields, same rounding, same ordering) and the very first request
    after a restart still builds inline, because there is nothing to serve yet.
    """
    global _all_stocks_cache_bytes, _all_stocks_cache_ts
    cached = _all_stocks_cache_bytes
    if cached is not None:
        if (time.time() - _all_stocks_cache_ts) >= _ALL_STOCKS_CACHE_TTL:
            _schedule_all_stocks_refresh()
        return Response(content=cached, media_type="application/json")

    # Cold start only (the startup hook normally pre-populates this).
    payload = _build_all_stocks_payload(db)
    if payload is None:
        payload = b"[]"
    _all_stocks_cache_bytes = payload
    _all_stocks_cache_ts = time.time()
    return Response(content=payload, media_type="application/json")


@app.get("/api/stock-data", response_model=List[schemas.StockDataResponse])

def get_stock_data(ticker: str, start_date: Optional[date] = None, end_date: Optional[date] = None, limit: int = 5000, db: Session = Depends(get_db)):

    # NORMALIZE

    ticker = ticker.strip().upper()

    if not ticker.startswith('^'):

        ticker = ticker.replace('.NS', '').replace('.BO', '')

    # 1. Historical

    db_tickers = [ticker]

    if '.' not in ticker and ticker not in ['NIFTY', 'BANKNIFTY', 'SENSEX']:

        db_tickers.append(f"{ticker}.NS")

    query = db.query(models.StockData).filter(models.StockData.ticker.in_(db_tickers))

    if start_date: query = query.filter(models.StockData.date >= start_date)

    if end_date: query = query.filter(models.StockData.date <= end_date)

    history = query.order_by(models.StockData.date.asc()).limit(limit).all()

    # 2. Live Today

    today = database.get_ist_now().date()

    live_candle = None

    # Check if today is a trading day (weekday, not a holiday)
    # Fetch live candle on any trading day, regardless of time, to avoid
    # the gap between market close (3:30 PM) and daily EOD sync (~6 PM)

    is_trading_day = (
        today not in NSE_HOLIDAYS and
        today.weekday() < 5
    )

    if is_trading_day:

        live_candle = db.query(models.CurrentDayCandle).filter(

            models.CurrentDayCandle.ticker == ticker,

            models.CurrentDayCandle.trading_date == today

        ).first()

    # 3. Merge - Build response list

    response_list = [{
        "time": str(d.date),
        "open": d.open,
        "high": d.high,
        "low": d.low,
        "close": d.close,
        "adj_close": d.adj_close,
        "volume": _safe_int(d.volume)
    } for d in history]

    if live_candle:

        response_list = [d for d in response_list if d["time"] != str(today)]

        response_list.append({
            "time": str(live_candle.trading_date),
            "open": live_candle.open,
            "high": live_candle.high,
            "low": live_candle.low,
            "close": live_candle.current_price,
            "adj_close": live_candle.current_price,
            "volume": _safe_int(live_candle.volume)
        })

    return response_list

# Helper for Asynchronous Catch-up Backfill

def perform_on_demand_backfill(ticker: str, interval: str, backfill_start: datetime, now: datetime):

    """Background task to fetch missing intraday data without blocking the API."""

    from aggregator import snap_to_nse_session, fix_ohlc

    ticker = ticker.strip().upper()
    canonical_index_map = {
        'NIFTY50': 'NIFTY', 'NIFTY 50': 'NIFTY', '^NSEI': 'NIFTY',
        'NIFTYBANK': 'BANKNIFTY', 'NIFTY BANK': 'BANKNIFTY', 'BANK NIFTY': 'BANKNIFTY', '^NSEBANK': 'BANKNIFTY',
        'BSESN': 'SENSEX', 'SENSEX.BO': 'SENSEX', '^BSESN': 'SENSEX',
        'NIFTYFIN': 'FINNIFTY', 'NIFTY_FIN_SERVICE': 'FINNIFTY', 'NIFTY FIN': 'FINNIFTY', 'NIFTY FINANCIAL SERVICES': 'FINNIFTY', 'NIFTY_FIN_SERVICE.NS': 'FINNIFTY', '^CNXFIN': 'FINNIFTY',
        'MIDCPNIFTY': 'MIDCAP', 'NIFTY MIDCAP 50': 'MIDCAP', 'NIFTY_MIDCAP_50': 'MIDCAP', '^NSEMDCP50': 'MIDCAP',
        'NIFTYSMLCAP100': 'SMALLCAP', 'NIFTY SMALLCAP 50': 'SMALLCAP', 'NIFTY_SMALLCAP_100': 'SMALLCAP', '^CNXSC': 'SMALLCAP',
    }
    clean_ticker = canonical_index_map.get(ticker, ticker.replace('.NS', '').replace('.BO', ''))

    # 0. Cooldown guard: skip a repeat dispatch for the same ticker/interval while
    # a previous attempt is still cooling down (see _backfill_cooldown above).
    cooldown_key = f"{clean_ticker}:{interval}"
    if _backfill_cooldown_active(cooldown_key):
        return

    # 1. Lock the ticker for sequential processing

    with _backfill_lock:
        if clean_ticker in backfill_locks or ticker in backfill_locks:
            return
        backfill_locks.add(clean_ticker)
        backfill_locks.add(ticker)

    # Closed-market safety guard (SHALLOW tip-only fills):
    # Only skip if the market is closed AND the request was a tip fill (backfill_start within 2 hours of market close)
    # AND recent candles exist. A backfill_start pointing to morning (09:15) or an earlier session is a genuine
    # session gap and must be fetched even after market hours so historical charts show complete days.
    shallow_tip_fill = (now - backfill_start).total_seconds() < 7200
    if not is_market_open_now() and shallow_tip_fill:
        try:
            with database.SessionLocal() as check_db:
                five_days_ago = now - timedelta(days=5)
                recent_count = check_db.query(models.Candle.id).filter(
                    models.Candle.ticker.in_([clean_ticker, ticker]),
                    models.Candle.timeframe == interval,
                    models.Candle.timestamp >= five_days_ago
                ).limit(30).count()
                if recent_count >= 30:
                    with _backfill_lock:
                        backfill_locks.discard(clean_ticker)
                        backfill_locks.discard(ticker)
                    print(f"[GapFill] Closed market: {clean_ticker} {interval} already has {recent_count} recent candles, skipping shallow tip backfill.")
                    return
        except Exception as e:
            print(f"[GapFill] Error checking recent candles for {clean_ticker}: {e}")

    # HARDEN-XX: db session is opened later, only once network I/O is done --
    # see the "Phase 2" comment below. `db = None` here lets the except/finally
    # blocks tell "never opened" apart from "opened, needs rollback/close".
    db = None
    try:

        model = models.Candle

        # SEC-02 follow-up: process-wide on-demand fill budget (non-blocking).
        # It is charged LAZILY, at the first real provider call (see
        # _provider_budget_ok below), not on entry: a derived timeframe served
        # entirely from stored 5m never calls a provider and must not spend a
        # slot. If the window is exhausted the fill is skipped; the caller
        # already has its stored candles, and nothing is fabricated.
        _budget_checked = False
        _budget_ok = False

        def _provider_budget_ok() -> bool:
            nonlocal _budget_checked, _budget_ok
            if not _budget_checked:
                _budget_checked = True
                _budget_ok = _try_consume_ondemand_budget()
            return _budget_ok

        # Ensure logged in

        if not historical_service.is_logged_in:

            historical_service.login()
        # Cap backfill_start to avoid API rejections (yfinance max 60d for intraday, AngelOne ~100d)
        max_days = {"1m": 7, "5m": 60, "15m": 60, "30m": 60, "1h": 730}.get(interval, 60)
        cutoff_dt = now - timedelta(days=max_days - 1)
        if backfill_start < cutoff_dt:
            print(f"[GapFill] Capping backfill_start from {backfill_start} to {cutoff_dt} due to API limits")
            backfill_start = cutoff_dt

        print(f"[Intraday] [BG] Fetching {clean_ticker} from {backfill_start} to {now}...")
        # Try AngelOne first (unless it's an index which often lags)

        intraday_candles = []
        angel_error = None
        permanent_error = False
        is_index = (clean_ticker in ["NIFTY", "BANKNIFTY", "SENSEX", "FINNIFTY", "MIDCAP", "SMALLCAP"] or
                    clean_ticker in INDEX_MAP or clean_ticker in YFINANCE_INDEX_MAP)

        if is_index and _provider_budget_ok():
            try:
                yf_data = _fetch_yfinance_intraday(None, clean_ticker, interval, use_bg_semaphore=True)
                if yf_data:
                    for row in yf_data:
                        dt = row.timestamp
                        if dt <= now:
                            intraday_candles.append({
                                "timestamp": dt,
                                "open": row.open,
                                "high": row.high,
                                "low": row.low,
                                "close": row.close,
                                "volume": row.volume
                            })
            except Exception as e:
                print(f"[GapFill] Index YFinance fetch failed for {clean_ticker}: {e}")

        # ── 5-MINUTE IS THE SOURCE OF TRUTH ──────────────────────────────────
        # 15m/30m/1h are DERIVED, never independently downloaded. If the stored
        # 5-minute history covers every TRADING session in the requested range we
        # resample it (CandleResampler aligns buckets to the 09:15 NSE open) and
        # spend no provider request on the same history again. Only when the
        # 5-minute source is genuinely incomplete do we fall back to the provider,
        # so an incomplete aggregate is never presented as complete.
        if interval in DERIVED_FROM_5M:
            _src = []
            try:
                with database.SessionLocal() as _rdb:
                    _rows = _rdb.query(model).filter(
                        model.ticker == clean_ticker, model.timeframe == '5m',
                        model.timestamp >= backfill_start, model.timestamp <= now,
                    ).order_by(model.timestamp.asc()).all()
                    _have = {r.timestamp.date() for r in _rows}
                    _src = [{"timestamp": r.timestamp, "open": float(r.open),
                             "high": float(r.high), "low": float(r.low),
                             "close": float(r.close), "volume": int(r.volume)}
                            for r in _rows]
            except Exception as _rd_err:
                print(f"[Resample] {clean_ticker} {interval}: source check failed: {_rd_err}")
            _need = _trading_days_between(backfill_start, now)
            if _src and _need and _need.issubset(_have):
                try:
                    from resampler import CandleResampler
                    intraday_candles = CandleResampler.resample_5m_to(_src, interval)
                    print(f"[Resample] {clean_ticker} {interval}: built {len(intraday_candles)} "
                          f"candles from {len(_src)} stored 5m rows (0 provider requests)")
                except Exception as _rs_err:
                    print(f"[Resample] {clean_ticker} {interval}: resample failed: {_rs_err}")
                    intraday_candles = []
            else:
                print(f"[Resample] {clean_ticker} {interval}: 5m source incomplete "
                      f"({len(_have)}/{len(_need)} sessions)")

        # Derived timeframes end here. They are built from stored 5m and are NEVER
        # fetched from the provider nor persisted: 5m retention keeps only the
        # newest ~60 sessions, so a stored derived copy would outlive its own
        # source and silently disagree with it. Whatever 5m can supply is what the
        # chart gets -- the endpoint resamples it at request time.
        if interval in DERIVED_FROM_5M:
            print(f"[Intraday] [BG] {clean_ticker} {interval}: derived from 5m "
                  f"({len(intraday_candles)} candles) - 0 provider requests, nothing stored")
            return 0

        if not intraday_candles:
            if not _provider_budget_ok():
                print(f"[GapFill] On-demand provider budget exhausted; skipping {clean_ticker} {interval}")
                return 0
            angel_interval_map = {
                "1m": "ONE_MINUTE",
                "5m": "FIVE_MINUTE",
                "15m": "FIFTEEN_MINUTE",
                "30m": "THIRTY_MINUTE",
                "1h": "ONE_HOUR",
                "1D": "ONE_DAY"
            }
            angel_interval = angel_interval_map.get(interval, "FIVE_MINUTE")

            # Resolve real listed exchange from stock_metadata or instrument master
            exchange_val = "NSE"
            try:
                with database.SessionLocal() as _meta_db:
                    _resolved = _resolve_ticker_exchange(_meta_db, clean_ticker)
                    if _resolved in ("BSE", "NSE"):
                        exchange_val = _resolved
                    elif clean_ticker == "SENSEX":
                        exchange_val = "BSE"
            except Exception as _res_err:
                print(f"[GapFill] Exchange resolution fallback for {clean_ticker}: {_res_err}")
                exchange_val = "BSE" if clean_ticker == "SENSEX" else "NSE"

            # raise_on_error lets us tell a genuine empty response apart from a
            # failed call.
            def _angel_fetch():
                return historical_service.get_historical_candles(
                    ticker=clean_ticker,
                    exchange=exchange_val,
                    interval=angel_interval,
                    from_date=backfill_start,
                    to_date=now,
                    raise_on_error=True,
                ) or []

            try:
                intraday_candles = _angel_fetch()
            except HistoricalFetchError as _he:
                angel_error = _he
                intraday_candles = []
            except Exception as _e:
                angel_error = _e
                intraday_candles = []

            # One bounded retry, ONLY when the provider returned an empty (not
            # errored) response -- this is the documented "3s retry". An error
            # (rate limit/network) is not retried here; it goes straight to the
            # yfinance fallback + cooldown below, so we never retry-storm.
            if not intraday_candles and angel_error is None:
                time.sleep(3)
                try:
                    intraday_candles = _angel_fetch()
                except HistoricalFetchError as _he:
                    angel_error = _he
                    intraday_candles = []
                except Exception as _e:
                    angel_error = _e
                    intraday_candles = []

            # A failure in AngelOne does not preclude yfinance fallback
            yf_fallback_attempted = False
            if not intraday_candles:
                try:
                    yf_fallback_attempted = True
                    yf_data = _fetch_yfinance_intraday(None, clean_ticker, interval, use_bg_semaphore=True, exchange=exchange_val)
                    if yf_data:
                        for row in yf_data:
                            dt = row.timestamp
                            if dt <= now:
                                intraday_candles.append({
                                    "timestamp": dt,
                                    "open": row.open,
                                    "high": row.high,
                                    "low": row.low,
                                    "close": row.close,
                                    "volume": row.volume
                                })
                except Exception as e:
                    print(f"[GapFill] YFinance fallback failed for {clean_ticker}: {e}")

            # Permanent error only if both providers are exhausted or symbol is genuinely invalid
            permanent_error = (
                isinstance(angel_error, HistoricalFetchError) and
                angel_error.retryable is False and
                (yf_fallback_attempted and not intraday_candles)
            )

        # ---- Phase 2: open the DB session only now, after every network call
        # (AngelOne login, both get_historical_candles attempts, the 3s retry
        # sleep, and the yfinance fallback) has already finished. Nothing
        # above this line touches `db` -- it stays None and no pooled
        # connection is held for the duration of any of that I/O. ----
        db = database.SessionLocal()

        # === RESAMPLE FALLBACK: if API fetch failed, build from stored 5m candles ===
        if not intraday_candles and interval in DERIVED_FROM_5M:
            try:
                from models import Candle
                from resampler import CandleResampler
                five_min_rows = db.query(Candle).filter(
                    Candle.ticker == clean_ticker,
                    Candle.timeframe == '5m',
                    Candle.timestamp >= backfill_start
                ).order_by(Candle.timestamp.asc()).all()
                if five_min_rows:
                    five_min_dicts = [{
                        "timestamp": r.timestamp,
                        "open": float(r.open), "high": float(r.high),
                        "low": float(r.low), "close": float(r.close),
                        "volume": int(r.volume)
                    } for r in five_min_rows]
                    resampled = CandleResampler.resample_5m_to(five_min_dicts, interval)
                    if resampled:
                        intraday_candles = resampled
                        print(f"[GapFill] Resample fallback: built {len(resampled)} {interval} candles from 5m for {clean_ticker}")
            except Exception as e:
                print(f"[GapFill] Resample fallback failed for {clean_ticker} {interval}: {e}")

        # Set the cooldown based on the outcome so repeat dispatches back off
        # instead of hammering the providers (see _backfill_cooldown).
        if intraday_candles:
            _set_backfill_cooldown(cooldown_key, _BACKFILL_OK_COOLDOWN_SEC)
        elif permanent_error:
            _set_backfill_cooldown(cooldown_key, _BACKFILL_PERMANENT_COOLDOWN_SEC)
        else:
            _set_backfill_cooldown(cooldown_key, _BACKFILL_FAIL_COOLDOWN_SEC)

        if intraday_candles:
            bucket_min = {"1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240}.get(interval, 5)
            
            # Bulk fetch existing timestamps to prevent N+1 query slowdown
            existing_query = db.query(model.timestamp).filter(
                model.ticker == clean_ticker,
                model.timestamp >= backfill_start,
                model.timestamp <= now
            )
            if hasattr(model, 'timeframe'):
                existing_query = existing_query.filter(model.timeframe == interval)
            existing_ts_set = {r.timestamp for r in existing_query.all()}
            
            from sqlalchemy.dialects.postgresql import insert as _pg_ins
            for c in intraday_candles:
                ts = c.get("timestamp")
                if isinstance(ts, str):
                    ts = datetime.fromisoformat(ts)
                if not ts:
                    continue
                # Snap to NSE session-aligned bucket
                epoch = _ts_to_epoch(ts)
                snapped_epoch = snap_to_nse_session(epoch, bucket_min)
                snapped_dt = _epoch_to_ist_dt(snapped_epoch)
                o = c.get("open", 0)
                h = c.get("high", 0)
                l = c.get("low", 0)
                cl = c.get("close", 0)
                v = int(c.get("volume", 0))
                o, h, l, cl = fix_ohlc(o, h, l, cl)
                
                record_kwargs = {
                    "ticker": clean_ticker,
                    "timestamp": snapped_dt,
                    "open": o, "high": h, "low": l, "close": cl, "volume": v,
                    "timeframe": interval,
                    "is_completed": True,
                    "is_backfilled": True,
                    "data_source": "YFINANCE" if is_index else "ANGELONE"
                }
                # When official historical candles arrive, insert new candles or update
                # live-aggregated uncompleted/non-backfilled candles to ensure 100% exact broker OHLC
                _stmt = _pg_ins(models.Candle).values(**record_kwargs).on_conflict_do_update(
                    constraint="uix_candle_key",
                    set_={
                        "open": o, "high": h, "low": l, "close": cl,
                        "volume": v,
                        "is_completed": True,
                        "is_backfilled": True,
                        "data_source": "YFINANCE" if is_index else "ANGELONE"
                    },
                    where=(models.Candle.is_backfilled == False)
                )
                db.execute(_stmt)
            db.commit()
            # POST-FETCH VERIFICATION. Report what was actually PERSISTED for the
            # requested range -- "the provider returned candles" is not the same
            # as "the interval is now complete", and callers (the gap sweep) must
            # not count a repair that stored nothing. Returns the persisted count.
            persisted_n = -1
            try:
                _q = db.query(model.id).filter(
                    model.ticker == clean_ticker,
                    model.timestamp >= backfill_start,
                    model.timestamp <= now,
                )
                if hasattr(model, 'timeframe'):
                    _q = _q.filter(model.timeframe == interval)
                persisted_n = _q.count()
            except Exception as _pv_err:
                print(f"[Intraday] [BG] post-fetch verify failed for {clean_ticker}: {_pv_err}")
            print(f"[Intraday] [BG] {clean_ticker} {interval}: fetched {len(intraday_candles)}, "
                  f"persisted {persisted_n} row(s) in {backfill_start}..{now}")
            return persisted_n

    except Exception as e:
        print(f"[Intraday] [BG] Error backfilling {clean_ticker}: {e}")
        if db is not None:
            db.rollback()
        return 0

    finally:
        with _backfill_lock:
            backfill_locks.discard(clean_ticker)
            backfill_locks.discard(ticker)
        if db is not None:
            db.close()

# ==================== TRADING ENDPOINTS ====================

from trade_service import TradingService

import math

def _validate_option_order(order) -> Optional[str]:
    """Rules for an OPTION contract order; returns its display name, or None for
    anything that is not an option. Raises 400 on a broken rule.

    Options trade only while the market is open (no after-market queue: a stale
    after-hours premium must not become a fill), in whole lots, and never in an
    expired contract. The fill price itself stays server-side (option_pricing).
    """
    import instrument_class
    import option_pricing
    c = option_pricing.contract(order.ticker)
    if c is None:
        if instrument_class.is_derivative(order.ticker):
            raise HTTPException(status_code=400, detail=f"{order.ticker} is not a tradable index option here.")
        return None
    from exchange_calendar import nse_calendar
    _now = database.get_ist_now()
    if c.expiry < _now.date():
        raise HTTPException(status_code=400, detail=f"{c.symbol} has expired.")
    if not nse_calendar.is_market_open(_now):
        raise HTTPException(status_code=400, detail="Options can be traded only while the market is open (09:15-15:30 IST).")
    lot = int(c.lot_size or 0)
    if lot > 0 and order.quantity % lot != 0:
        raise HTTPException(status_code=400, detail=f"Quantity must be whole lots of {lot} for {c.underlying}.")
    return option_pricing.describe(order.ticker)


@app.post("/api/trade/place-order", dependencies=[Depends(validate_csrf)])

def place_order(

    order: schemas.PlaceOrderRequest,

    current_user: models.User = Depends(auth.get_current_user),

    db: Session = Depends(get_db)

):

    """Open a new trading position"""

    # A LIMIT order has its own path (fill now if already marketable, otherwise reserve funds
    # and wait for the price). MARKET -- the default -- continues below exactly as it always did.
    _order_type = (order.order_type or "MARKET").strip().upper()
    # Option contracts (Options page paper trading) go through the SAME position /
    # balance / TP-SL machinery; only their own rules are checked here.
    _option_name = _validate_option_order(order)
    if _order_type == "LIMIT":
        return _place_limit_order(order, current_user, db)
    if _order_type != "MARKET":
        raise HTTPException(status_code=400, detail=f"order_type must be MARKET or LIMIT, got {order.order_type}")

    # Fetch stock name from metadata

    stock_meta = db.query(models.StockMetadata).filter(models.StockMetadata.ticker == order.ticker).first()

    stock_name = stock_meta.name if stock_meta else order.ticker

    if _option_name:
        stock_name = _option_name

    # --- Idempotency ------------------------------------------------------
    # A client-generated client_order_id identifies ONE submission attempt
    # (not one stock). If the SAME request arrives again -- double-click,
    # browser/network retry of an already-sent request, or a duplicate
    # frontend handler -- return the original position instead of opening a
    # second one. A different key (a genuinely new order, including another
    # entry in the same stock) is unaffected.
    #
    # Atomicity is enforced by the DB UNIQUE(user_id, client_order_id): two
    # truly concurrent identical requests may both pass the check below, but
    # only one INSERT can commit; the loser hits IntegrityError inside
    # open_position (rolling back its balance debit / Order / Transaction)
    # and falls through to the winner-return path below.
    def _place_order_response(pos, msg, amo):
        _u = db.query(models.User).filter(models.User.user_id == current_user.user_id).first()
        return {
            "message": msg,
            "is_amo": amo is not None,
            "position_id": pos.id if pos else None,
            "order_id": amo.id if amo else None,
            "balance": _u.virtual_balance if _u else 0,
        }

    def _existing_position_for_key():
        if not order.client_order_id:
            return None
        return db.query(models.Position).filter(
            models.Position.user_id == current_user.user_id,
            models.Position.client_order_id == order.client_order_id,
        ).first()

    if order.client_order_id:
        _dup = _existing_position_for_key()
        if _dup is not None:
            _resp = _place_order_response(_dup, "Duplicate order ignored (already processed)", None)
            _resp["is_duplicate"] = True
            return _resp

    # ── Entry price: server-authoritative only ────
    # The executed price is ALWAYS the server's current market price, resolved via
    # the PriceProvider pipeline (live tick -> forming 5m -> completed 5m -> daily
    # close outside hours) with its freshness gates. A client-supplied price must
    # never determine the executed price; if no fresh authoritative price exists we
    # reject the order rather than silently accepting the client's value.
    from execution_engine import price_monitor
    market_price = price_monitor.resolve_execution_price(order.ticker)
    if market_price is None:
        raise HTTPException(
            status_code=409,
            detail=f"No fresh market price available for {order.ticker}; order not placed.",
        )
    order.entry_price = market_price

    position_type = order.position_type.upper()
    if position_type not in ("LONG", "SHORT"):
        raise HTTPException(status_code=400, detail=f"position_type must be LONG or SHORT, got {position_type}")

    position, message, amo_order = TradingService.open_position(
        db=db,
        user_id=current_user.user_id,
        ticker=order.ticker,
        position_type=position_type,
        quantity=order.quantity,
        entry_price=order.entry_price,
        take_profit=order.take_profit,
        stop_loss=order.stop_loss,
        stock_name=stock_name,
        client_order_id=order.client_order_id
    )

    if not position and not amo_order:
        # Lost a concurrent race for the same client_order_id: the winner
        # committed first (the UNIQUE constraint rejected our insert). Return
        # the winner's original result instead of surfacing a failure.
        _race = _existing_position_for_key()
        if _race is not None:
            _resp = _place_order_response(_race, "Duplicate order ignored (already processed)", None)
            _resp["is_duplicate"] = True
            return _resp
        raise HTTPException(status_code=400, detail=message)

    _resp = _place_order_response(position, message, amo_order)
    _resp["is_duplicate"] = False
    return _resp

# ── LIMIT orders ────────────────────────────────────────────────────────────────
# POST /api/trade/place-order with order_type="LIMIT" (+ limit_price), GET
# /api/trade/pending-orders, POST /api/trade/cancel-order. The engine fills / expires them
# (execution_engine.py); the money logic is in TradingService (trade_service.py).

def _place_limit_order(order: schemas.PlaceOrderRequest, current_user: models.User, db: Session):
    """LIMIT branch of /api/trade/place-order.

    Filled at once, at the server's own market price, when that price is already at or better
    than the limit (the same result as a market order); otherwise the order is queued with
    limit_price*quantity reserved from the balance until it fills, is cancelled, or the session
    ends. The price is never taken from the client: only limit_price is, and it can only make an
    order wait or fill at the server price -- never fill at a better price than the market."""
    position_type = (order.position_type or "").upper()
    if position_type not in ("LONG", "SHORT"):
        raise HTTPException(status_code=400, detail=f"position_type must be LONG or SHORT, got {position_type}")
    if order.limit_price is None or not math.isfinite(order.limit_price) or order.limit_price <= 0:
        raise HTTPException(status_code=400, detail="limit_price is required, and must be above zero, for a LIMIT order")
    # Needs orders.client_order_id (Alembic e7c3a9d1b5f2). Until the database has it the feature is off
    # (everything else keeps working: the column is not mapped on the ORM class) -- a clear 503, not a 500.
    if not TradingService.limit_orders_ready(db):
        raise HTTPException(status_code=503, detail=TradingService.LIMIT_UNAVAILABLE_MESSAGE)

    # Idempotency: a client_order_id names ONE submission attempt. A replay returns what that
    # attempt created: the position (it filled at once) or the order (queued, or filled later).
    def _existing_for_key():
        if not order.client_order_id:
            return None, None
        _pos = db.query(models.Position).filter(
            models.Position.user_id == current_user.user_id,
            models.Position.client_order_id == order.client_order_id,
        ).first()
        if _pos is not None:
            return _pos, None
        _ord = db.query(models.Order).filter(
            models.Order.user_id == current_user.user_id,
            models.ORDER_CLIENT_ORDER_ID == order.client_order_id,    # a Core column: the ORM class does not map it (see models.py)
        ).first()
        return None, _ord

    def _response(pos, ord_, msg, duplicate):
        if pos is None and ord_ is not None and ord_.position_id:
            pos = db.query(models.Position).filter(models.Position.id == ord_.position_id).first()
        _u = db.query(models.User).filter(models.User.user_id == current_user.user_id).first()
        filled = pos is not None
        waiting = (not filled) and ord_ is not None and ord_.status in TradingService.LIMIT_WAITING_STATUSES
        return {
            "message": msg,
            "is_amo": False,
            "order_type": "LIMIT",
            "position_id": pos.id if pos else None,
            "order_id": ord_.id if ord_ else None,
            "status": "FILLED" if filled else (ord_.status if ord_ else None),
            "filled": filled,
            "is_pending": waiting,
            "limit_price": ord_.trigger_price if ord_ else round(order.limit_price, 2),
            "execution_price": pos.entry_price if pos else None,
            "reserved": round(ord_.locked_amount or 0.0, 2) if waiting else 0.0,
            "balance": _u.virtual_balance if _u else 0,
            "is_duplicate": duplicate,
        }

    if order.client_order_id:
        _dup_pos, _dup_ord = _existing_for_key()
        if _dup_pos is not None or _dup_ord is not None:
            return _response(_dup_pos, _dup_ord, "Duplicate order ignored (already processed)", True)

    # Limit orders, like market orders, are only accepted while NSE is open. Said up front, so a
    # closed market is never reported as "no price".
    from exchange_calendar import nse_calendar
    _now_ist = database.get_ist_now()
    if not nse_calendar.is_market_open(_now_ist):
        raise HTTPException(status_code=400, detail=TradingService._closed_market_message(_now_ist))

    from execution_engine import price_monitor
    market_price = price_monitor.resolve_execution_price(order.ticker)
    if market_price is None:
        raise HTTPException(
            status_code=409,
            detail=f"No fresh market price available for {order.ticker}; order not placed.",
        )

    stock_meta = db.query(models.StockMetadata).filter(models.StockMetadata.ticker == order.ticker).first()
    stock_name = stock_meta.name if stock_meta else order.ticker

    position, message, queued = TradingService.place_limit_order(
        db=db,
        user_id=current_user.user_id,
        ticker=order.ticker,
        position_type=position_type,
        quantity=order.quantity,
        limit_price=order.limit_price,
        market_price=market_price,
        take_profit=order.take_profit,
        stop_loss=order.stop_loss,
        stock_name=stock_name,
        client_order_id=order.client_order_id,
    )

    if not position and not queued:
        # Lost a concurrent race for the same client_order_id: return the winner's result.
        _race_pos, _race_ord = _existing_for_key()
        if _race_pos is not None or _race_ord is not None:
            return _response(_race_pos, _race_ord, "Duplicate order ignored (already processed)", True)
        raise HTTPException(status_code=400, detail=message)

    return _response(position, queued, message, False)


@app.get("/api/trade/pending-orders")
@limiter.limit("120/minute")
def get_pending_orders(
    request: Request,
    current_user: models.User = Depends(auth.get_current_user),
    db: Session = Depends(get_db),
):
    """The signed-in user's resting limit orders (still waiting for their price).

    Also what the browser probes to learn whether this server does limit orders at all: it answers 503
    (the Limit button stays hidden) until the database has orders.client_order_id."""
    if not TradingService.limit_orders_ready(db):
        raise HTTPException(status_code=503, detail=TradingService.LIMIT_UNAVAILABLE_MESSAGE)
    orders = []
    for o in TradingService.get_pending_limit_orders(db, current_user.user_id):
        expires_at = TradingService.limit_order_expires_at(o)
        orders.append({
            "id": o.id,
            "ticker": o.ticker,
            "stock_name": o.stock_name or o.ticker,
            "position_type": o.position_type,
            "quantity": o.quantity,
            "limit_price": o.trigger_price,
            "take_profit": o.take_profit,
            "stop_loss": o.stop_loss,
            "reserved": round(o.locked_amount or 0.0, 2),
            "status": o.status,
            "created_at": o.created_at.isoformat() if o.created_at else None,
            "expires_at": expires_at.isoformat() if expires_at else None,
        })
    return {
        "orders": orders,
        "count": len(orders),
        "max_pending": TradingService.MAX_PENDING_LIMIT_ORDERS,
        "reserved": round(sum(x["reserved"] for x in orders), 2),
    }


@app.post("/api/trade/cancel-order", dependencies=[Depends(validate_csrf)])
@limiter.limit("120/minute")
def cancel_order(
    request: Request,
    req: schemas.CancelOrderRequest,
    current_user: models.User = Depends(auth.get_current_user),
    db: Session = Depends(get_db),
):
    """Cancel one of the user's pending limit orders and return its reserved funds."""
    order, refunded, new_balance, message = TradingService.cancel_limit_order(
        db, current_user.user_id, req.order_id
    )
    if order is None:
        raise HTTPException(status_code=404, detail=message)
    return {
        "message": message,
        "order_id": order.id,
        "status": order.status,
        "refunded": refunded,
        "balance": new_balance,
        "virtual_balance": new_balance,
    }

@app.post("/api/trade/amend-order", dependencies=[Depends(validate_csrf)])
@limiter.limit("120/minute")
def amend_order(
    request: Request,
    req: schemas.AmendOrderRequest,
    current_user: models.User = Depends(auth.get_current_user),
    db: Session = Depends(get_db),
):
    """Move the target / stop-loss of a pending limit order (same rules as an open position)."""
    order, message = TradingService.amend_limit_order(
        db, current_user.user_id, req.order_id, take_profit=req.take_profit, stop_loss=req.stop_loss
    )
    if order is None:
        raise HTTPException(status_code=404 if "not found" in message.lower() else 400, detail=message)
    return {"message": message, "order_id": order.id, "take_profit": order.take_profit, "stop_loss": order.stop_loss}

# ==================== USER WEBSOCKET ====================

from websocket_manager import user_ws_manager

from fastapi import WebSocketDisconnect

# HIGH-03 fix (Batch 3): /ws/user previously had zero dead-connection
# detection -- a laptop sleep or network drop without a clean TCP close left
# `websocket.receive_json()` blocked forever with nothing to notice, letting
# a zombie session sit registered against MAX_USER_WS_PER_USER (6) until the
# OS's own (very long, unconfigured) TCP timeout eventually fired. /ws/dashboard
# doesn't have this problem: ConnectionManager.broadcast() already detects
# stale sockets via its own send-timeout/consecutive-failure counter because
# it's actively pushing data every broadcast cycle -- /ws/user is push-rare
# (only fires on an order fill etc.), so it needs its own heartbeat.
_USER_WS_HEARTBEAT_INTERVAL = 20  # seconds between server-initiated pings
_USER_WS_HEARTBEAT_TIMEOUT = 45   # no client activity (message OR pong) within this -> treat as dead


@app.websocket("/ws/user")

async def user_websocket_endpoint(websocket: WebSocket):

    """

    WebSocket endpoint for real-time user updates (private).

    Client connects then sends auth token as first JSON message: {"token": "JWT_TOKEN"}

    """

    user_id = None

    try:

        await websocket.accept()

        # 1. Wait for auth message (5s timeout)

        auth_msg = await asyncio.wait_for(websocket.receive_json(), timeout=5.0)

        token = auth_msg.get("token", "") if isinstance(auth_msg, dict) else ""

        # BUG-2: prefer the token from the auth message, but fall back to the
        # HttpOnly session cookie (browsers send it on the WS handshake) so a
        # returning browser without a JS-readable token still authenticates.
        payload = auth.decode_token(token) if token else None

        if payload is None:
            _cookie_token = websocket.cookies.get(auth.AUTH_COOKIE_NAME)
            if _cookie_token:
                payload = auth.decode_token(_cookie_token)

        if not payload:

            print(f"[WS] Auth failed: Invalid token")

            await websocket.send_json({"type": "error", "message": "Authentication failed"})

            await websocket.close(code=4001)

            return

        user_id = payload.get("user_id")

        def _load_user_active():
            with database.SessionLocal() as db:
                u = db.query(models.User).filter(models.User.user_id == user_id).first()
                return u, (u.is_active if u else False)
        user, is_active = await asyncio.to_thread(_load_user_active)

        if not user or not is_active:

             print(f"[WS] Auth failed: User not found or inactive")

             await websocket.send_json({"type": "error", "message": "Authentication failed"})

             await websocket.close(code=4001)

             return

        await websocket.send_json({"type": "authenticated"})

        connected = await user_ws_manager.connect(user_id, websocket)
        if not connected:
            # MAX_USER_WS_TOTAL / MAX_USER_WS_PER_USER reached -- socket was
            # never registered, nothing to clean up in user_ws_manager.
            await websocket.send_json({"type": "error", "message": "Too many active sessions"})
            await websocket.close(code=1013)
            return
        try:
            # HIGH-03 fix (Batch 3): run the message-receive loop and a
            # heartbeat loop concurrently. Whichever notices the connection
            # is dead first (a real WebSocketDisconnect from receive_json,
            # or the heartbeat's own staleness/send-failure check) wins;
            # the other is cancelled immediately. This also means a server
            # shutdown's ws.close() (Batch 2's _close_all_client_websockets)
            # is handled the same way it always was -- receive_json() raises
            # WebSocketDisconnect right away, which cancels the heartbeat
            # loop cleanly with no separate race window.
            last_activity = {"ts": time.time()}

            async def _receive_loop():
                while True:
                    msg = await websocket.receive_json()
                    last_activity["ts"] = time.time()
                    if isinstance(msg, dict) and msg.get("type") == "pong":
                        continue  # heartbeat ack only -- no app-level handling
                    await user_ws_manager.handle_message(user_id, msg)

            async def _heartbeat_loop():
                while True:
                    await asyncio.sleep(_USER_WS_HEARTBEAT_INTERVAL)
                    idle_for = time.time() - last_activity["ts"]
                    if idle_for > _USER_WS_HEARTBEAT_TIMEOUT:
                        raise ConnectionError(
                            f"No client activity for {idle_for:.0f}s -- treating connection as dead"
                        )
                    # A send that itself fails/hangs is just as good a dead-
                    # connection signal as a missed pong -- bounded so one
                    # bad socket can't stall this loop past the timeout.
                    await asyncio.wait_for(websocket.send_json({"type": "ping"}), timeout=5)

            receive_task = asyncio.create_task(_receive_loop())
            heartbeat_task = asyncio.create_task(_heartbeat_loop())
            done, pending = await asyncio.wait(
                {receive_task, heartbeat_task}, return_when=asyncio.FIRST_COMPLETED
            )
            for t in pending:
                t.cancel()
            for t in pending:
                try:
                    await t
                except asyncio.CancelledError:
                    pass
            for t in done:
                exc = t.exception()
                if exc is not None:
                    raise exc
        except WebSocketDisconnect:
            user_ws_manager.disconnect(user_id, websocket)

    except Exception as e:
        print(f"[WS User] Error: {e}")
        if user_id is not None:
            user_ws_manager.disconnect(user_id, websocket)
        try: await websocket.close()
        except: pass

@app.get("/api/portfolio/closed-positions")
def get_closed_positions(
    page: int = 1, limit: int = 20,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user)
):
    offset = (page - 1) * limit
    query = db.query(models.Position).filter(
        models.Position.user_id == current_user.user_id,
        models.Position.status == "CLOSED"
    ).order_by(models.Position.closed_at.desc())
    total = query.count()
    positions = query.offset(offset).limit(limit).all()

    # BUG-04 FIX: Closed positions don't need live prices — use stored realized_pnl and closing_price

    # DB-06: one batched query for every position's TP/SL orders instead of
    # one query per position in the loop below.
    orders_by_position = TradingService.get_orders_for_positions(db, [pos.id for pos in positions])

    result = []

    for pos in positions:

        orders = orders_by_position.get(pos.id, {"TP": None, "SL": None})
        # BUG-04 FIX: Use stored realized_pnl and closing_price — not live prices re-computed each call
        realized_pnl = pos.realized_pnl if pos.realized_pnl is not None else 0.0
        closing_price = pos.closing_price if pos.closing_price is not None else pos.entry_price
        result.append({
            "id": pos.id,
            "ticker": pos.ticker,
            "stock_name": pos.stock_name,
            "position_type": pos.position_type,
            "quantity": pos.quantity,
            "entry_price": pos.entry_price,
            "closing_price": closing_price,
            "current_price": closing_price,
            "realized_pnl": realized_pnl,
            "unrealized_pnl": 0.0,
            "total_investment": pos.total_investment,
            "close_type": pos.close_type,
            # The UI has always rendered the exit badge from `exit_reason`
            # ('TP_HIT' / 'SL_HIT' / 'MANUAL_CLOSE'), but this payload only ever
            # sent `close_type`. The field was therefore undefined in the browser
            # and EVERY closed position — including real TP/SL executions — fell
            # through to "Manual Close". Additive field: nothing else changes.
            "exit_reason": pos.exit_reason,
            "instrument": "OPTION" if _option_lot(pos.ticker) else "EQUITY",
            "lot_size": _option_lot(pos.ticker),
            "created_at": pos.created_at.isoformat(),
            "closed_at": pos.closed_at.isoformat() if pos.closed_at else None,
            "tp_edit_count": pos.tp_edit_count,
            "sl_edit_count": pos.sl_edit_count,
            "take_profit": orders["TP"].trigger_price if orders["TP"] else None,
            "stop_loss": orders["SL"].trigger_price if orders["SL"] else None
        })

    return result

@app.get("/api/portfolio/transactions")
def get_transactions(

    page: int = 1,

    limit: int = 20,

    current_user: models.User = Depends(auth.get_current_user),

    db: Session = Depends(get_db)

):

    """Get paginated transaction history"""

    offset = (page - 1) * limit

    query = db.query(models.Transaction).filter(

        models.Transaction.user_id == current_user.user_id

    ).order_by(models.Transaction.created_at.desc())

    total = query.count()

    transactions = query.offset(offset).limit(limit).all()

    result = []

    for txn in transactions:

        result.append({

            "id": txn.id,

            "position_id": txn.position_id,

            "ticker": txn.ticker,

            "stock_name": txn.stock_name,

            "transaction_type": txn.transaction_type,

            "position_type": txn.position_type,

            "quantity": txn.quantity,

            "price": txn.price,

            "amount": txn.amount,

            "pnl": txn.pnl,

            "balance_after": txn.balance_after,

            "created_at": txn.created_at.isoformat()

        })

    return {

        "transactions": result,

        "total": total,

        "page": page,

        "pages": math.ceil(total / limit) if limit > 0 else 0

    }

# ==================== ROUTER INCLUSIONS ====================

app.include_router(auth_router, prefix="/api/auth")
app.include_router(trade_router, prefix="/api/trade")
# Option Chain (Phase 1): instrument foundation only -- underlyings, expiries,
# strikes, contract resolution and master freshness. Read-only, no prices and
# no provider calls, so it is registered unconditionally like the other public
# read-only data routes. Routed through a prefix so Phase 2's chain endpoints
# can be added (and flagged) under the same namespace.
app.include_router(option_chain_router, prefix="/api/options")
app.include_router(watchlist_router, prefix="/api/watchlist")
app.include_router(options_engine_router, prefix="/api/engine")

# ==================== BATCH LIVE PRICES ====================

class BatchPriceRequest(BaseModel):
    tickers: List[str]

def _safe_float(v, default=0.0):
    """Convert value to float, replacing NaN/Inf/None with default."""
    if v is None:
        return default
    try:
        if isinstance(v, pd.Series):
            v = v.iloc[-1] if not v.empty else default
        f = float(v)
        return default if (math.isnan(f) or math.isinf(f)) else f
    except (ValueError, TypeError):
        return default

def _safe_int(v, default=0):
    if v is None:
        return default
    try:
        if isinstance(v, pd.Series):
            v = v.iloc[-1] if not v.empty else default
        return int(float(v))
    except (ValueError, TypeError):
        return default

def _fmt_volume(vol):
    if not vol:
        return '0'
    try:
        v = float(vol)
        if v >= 10000000:
            return f"{v / 10000000:.2f} Cr"
        if v >= 100000:
            return f"{v / 100000:.2f} L"
        if v >= 1000:
            return f"{v / 1000:.2f} K"
        return f"{int(v)}"
    except Exception:
        return str(vol)
def _resolve_prices_from_db(tickers: List[str], market_open: bool) -> Tuple[Dict[str, Dict], List[str]]:
    resolved_prices = {}
    resolved_tickers = []
    try:
        from database import SessionLocal
        from models import Candle
        db_prices = SessionLocal()
        try:
            now = time.time()
            for tkr in tickers:
                raw = tkr.strip().upper()
                clean = raw.replace(".NS", "").replace(".BO", "")
                c_rows = db_prices.query(Candle).filter(
                    _ticker_match(Candle.ticker, raw, clean),
                    Candle.timeframe == '1D',
                    Candle.close > 0
                ).order_by(Candle.timestamp.desc()).limit(2).all()

                # If a more recent 5m session exists than the latest 1D candle,
                # the 1D row is stale (some indices, e.g. SENSEX/BANKNIFTY, are
                # not always rolled into 1D). Treat it as unavailable so the
                # 5m-derived branch below serves the latest close instead of a
                # stale one.
                if c_rows:
                    _IST_ck = timezone(timedelta(hours=5, minutes=30))
                    _lt_ck = c_rows[0].timestamp
                    _lt_ck_date = _lt_ck.astimezone(_IST_ck).date() if getattr(_lt_ck, 'tzinfo', None) is not None else _lt_ck.date()
                    _last5m_ts = db_prices.query(Candle.timestamp).filter(
                        _ticker_match(Candle.ticker, raw, clean),
                        Candle.timeframe == '5m',
                        Candle.close > 0
                    ).order_by(Candle.timestamp.desc()).limit(1).scalar()
                    if _last5m_ts is not None:
                        _last5m_date = _last5m_ts.astimezone(_IST_ck).date() if getattr(_last5m_ts, 'tzinfo', None) is not None else _last5m_ts.date()
                        if _last5m_date > _lt_ck_date:
                            c_rows = []

                if c_rows:
                    latest_c = c_rows[0]
                    prev_c = c_rows[1] if len(c_rows) > 1 else None

                    from datetime import datetime as _dt2, timezone as _tz2, timedelta as _td2
                    _IST2 = _tz2(_td2(hours=5, minutes=30))
                    _ist_now2 = _dt2.now(_IST2)
                    _today_ist2 = _ist_now2.date()
                    _lt = latest_c.timestamp
                    if hasattr(_lt, 'tzinfo') and _lt.tzinfo is not None:
                        _lt_date = _lt.astimezone(_IST2).date()
                    else:
                        _lt_date = _lt.date()

                    # Check for today's 5m intraday candles
                    _today_start = _dt2(_today_ist2.year, _today_ist2.month, _today_ist2.day, 0, 0, 0)
                    _today_5m = db_prices.query(Candle).filter(
                        Candle.ticker.in_([raw, clean]),
                        Candle.timeframe == '5m',
                        Candle.close > 0,
                        Candle.timestamp >= _today_start
                    ).order_by(Candle.timestamp.asc()).all()

                    if _today_5m:
                        _current_price = float(_today_5m[-1].close)
                        _open_price = float(_today_5m[0].open)
                        _high_price = float(max(c.high for c in _today_5m))
                        _low_price = float(min(c.low for c in _today_5m))
                        _volume = sum(int(c.volume or 0) for c in _today_5m)
                        if _lt_date == _today_ist2:
                            _pc_source = prev_c.close if prev_c else (latest_c.open or latest_c.close)
                        else:
                            _pc_source = latest_c.close
                    elif _lt_date == _today_ist2:
                        # 1D candle for today exists directly
                        _current_price = float(latest_c.close)
                        _open_price = float(latest_c.open or latest_c.close)
                        _high_price = float(latest_c.high or latest_c.close)
                        _low_price = float(latest_c.low or latest_c.close)
                        _volume = int(latest_c.volume or 0)
                        _pc_source = prev_c.close if prev_c else (latest_c.open or latest_c.close)
                    else:
                        # Market closed / historical: latest_c is the last traded day
                        _current_price = float(latest_c.close)
                        _open_price = float(latest_c.open or latest_c.close)
                        _high_price = float(latest_c.high or latest_c.close)
                        _low_price = float(latest_c.low or latest_c.close)
                        _volume = int(latest_c.volume or 0)
                        _pc_source = prev_c.close if prev_c else (latest_c.open or latest_c.close)

                    pc = float(_pc_source) if _pc_source else _open_price
                    diff = round(_current_price - pc, 2) if pc else 0
                    pct = round((diff / pc) * 100, 2) if pc and pc != 0 else 0
                    price_obj = {
                        "current_price": _current_price,
                        "current": _current_price,
                        "open": _open_price,
                        "prev_close": pc,
                        "high": _high_price,
                        "low": _low_price,
                        "volume": _volume,
                        "volume_display": _fmt_volume(_volume),
                        "change": diff,
                        "change_pct": pct,
                        "source": "db",
                    }
                    resolved_prices[raw] = price_obj
                    if not market_open:
                        _live_prices_cache[raw] = {"data": price_obj, "ts": now}
                        _ticker_last_update[raw] = now
                    resolved_tickers.append(tkr)
                else:
                    # No 1D candles, check 5m candles
                    _recent_5m_all = db_prices.query(Candle).filter(
                        Candle.ticker.in_([raw, clean]),
                        Candle.timeframe == '5m',
                        Candle.close > 0
                    ).order_by(Candle.timestamp.desc()).limit(150).all()
                    if _recent_5m_all:
                        _last_5m_date = _recent_5m_all[0].timestamp.date()
                        _day_5m = [c for c in _recent_5m_all if c.timestamp.date() == _last_5m_date]
                        _day_5m.reverse()
                        _current_price = float(_day_5m[-1].close)
                        _open_price = float(_day_5m[0].open)
                        _high_price = float(max(c.high for c in _day_5m))
                        _low_price = float(min(c.low for c in _day_5m))
                        _prev_5m = [c for c in _recent_5m_all if c.timestamp.date() < _last_5m_date]
                        _pc_source = _prev_5m[0].close if _prev_5m else _open_price
                        pc = float(_pc_source)
                        diff = round(_current_price - pc, 2)
                        pct = round((diff / pc) * 100, 2) if pc and pc != 0 else 0
                        _volume = sum(int(c.volume or 0) for c in _day_5m)
                        price_obj = {
                            "current_price": _current_price,
                            "current": _current_price,
                            "open": _open_price,
                            "prev_close": pc,
                            "high": _high_price,
                            "low": _low_price,
                            "volume": _volume,
                            "volume_display": _fmt_volume(_volume),
                            "change": diff,
                            "change_pct": pct,
                            "source": "db",
                        }
                        resolved_prices[raw] = price_obj
                        if not market_open:
                            _live_prices_cache[raw] = {"data": price_obj, "ts": now}
                            _ticker_last_update[raw] = now
                        resolved_tickers.append(tkr)
        finally:
            db_prices.close()
    except Exception as e:
        print(f"[Live] DB candle fallback error: {e}")
    return resolved_prices, resolved_tickers


_live_executor = concurrent.futures.ThreadPoolExecutor(max_workers=4)

# Dedicated pool for long-running background jobs (startup prewarm, daily prefill,
# historical sync). These used to run on asyncio's DEFAULT executor via
# run_in_executor(None, ...) — the same pool asyncio.to_thread() hands request
# handlers, so a multi-minute yfinance batch would occupy every worker and stall
# ordinary requests (measured /api/market-movers at 10s+ during startup).
_bg_executor = concurrent.futures.ThreadPoolExecutor(max_workers=4, thread_name_prefix="bgjob")


# ── P0.2: background yfinance refresh (keeps external fetches off request paths) ──
# Tickers with no local quote are refreshed in the background so a cold request
# never waits on Yahoo Finance. Duplicate-refresh protection: at most one
# in-flight refresh per ticker at any time.
_yf_refresh_inflight: set = set()
_yf_refresh_inflight_lock = threading.Lock()


async def _yf_fetch_prices(yf_eligible: List[str], market_open: bool) -> Dict[str, Dict]:
    """Blocking yfinance fallback for tickers with no local quote.

    Performs network I/O with up to ~3s of bounded waits and MUST therefore run
    as a background task -- never awaited from a request handler. Returns
    {raw_ticker: price_dict} (empty dict when nothing could be resolved).
    """
    out: Dict[str, Dict] = {}
    yf_tickers = []
    for t in yf_eligible:
        t = t.strip().upper()
        if t in INDEX_MAP:
            yf_tickers.append(INDEX_MAP[t])
        elif "FINNIFTY" in t:
            yf_tickers.append("NIFTY_FIN_SERVICE.NS")
        elif t.startswith("^"):
            yf_tickers.append(t)
        elif "." in t:
            yf_tickers.append(t)
        else:
            yf_tickers.append(f"{_yf_equity_symbol(t)}.NS")

    loop = asyncio.get_running_loop()
    now_ist = datetime.now(IST)

    def _fetch_daily():
        acquired = _yf_semaphore.acquire(blocking=True, timeout=1.0)
        if not acquired:
            print(f"[Live] Timeout waiting for semaphore for daily batch ({len(yf_tickers)} tickers)")
            return None
        try:
            return yf.download(
                tickers=yf_tickers,
                period="5d",
                interval="1d",
                progress=False,
                group_by="ticker"
            )
        except Exception as _e:
            print(f"[Live] yfinance daily download error: {_e}")
            return None
        finally:
            _yf_semaphore.release()

    try:
        df_daily = await asyncio.wait_for(loop.run_in_executor(_live_executor, _fetch_daily), timeout=1.5)
    except (asyncio.TimeoutError, Exception):
        print(f"[Live] yfinance daily timeout for {len(yf_tickers)} tickers")
        df_daily = None

    df_intraday = None
    if market_open:
        def _fetch_intraday():
            acquired = _yf_semaphore.acquire(blocking=True, timeout=1.0)
            if not acquired:
                print(f"[Live] Timeout waiting for semaphore for intraday batch ({len(yf_tickers)} tickers)")
                return None
            try:
                return yf.download(
                    tickers=yf_tickers,
                    period="1d",
                    interval="5m",
                    progress=False,
                    group_by="ticker"
                )
            except Exception as _e:
                print(f"[Live] yfinance intraday download error: {_e}")
                return None
            finally:
                _yf_semaphore.release()
        try:
            df_intraday = await asyncio.wait_for(loop.run_in_executor(_live_executor, _fetch_intraday), timeout=1.5)
        except (asyncio.TimeoutError, Exception):
            print(f"[Live] yfinance intraday timeout for {len(yf_tickers)} tickers")
            df_intraday = None

    for t in yf_eligible:
        raw = t.strip().upper()
        yf_key = INDEX_MAP.get(raw)
        if yf_key is None:
            if raw.startswith('^'):
                yf_key = raw
            elif "FINNIFTY" in raw:
                yf_key = "NIFTY_FIN_SERVICE.NS"
            elif "." in raw:
                yf_key = raw
            else:
                yf_key = f"{_yf_equity_symbol(raw)}.NS"
        try:
            # Get prev_close from daily data
            prev_close_val = 0
            if df_daily is not None and not df_daily.empty:
                if isinstance(df_daily.columns, pd.MultiIndex):
                    if yf_key in df_daily.columns.get_level_values(0):
                        daily_col = df_daily[yf_key]
                    else:
                        daily_col = None
                else:
                    daily_col = df_daily
                if daily_col is not None:
                    daily_col = daily_col.dropna(how='all')
                    prev_row = daily_col.iloc[-2] if len(daily_col) > 1 else None
                    if prev_row is not None:
                        prev_close_val = _safe_float(prev_row.get("Close", prev_row.get("close", 0)))

            # Get current price from intraday data (if market open) or daily data
            close_val = 0
            open_val = 0
            high_val = 0
            low_val = 0
            vol = 0
            source_col = None
            if df_intraday is not None and not df_intraday.empty:
                if isinstance(df_intraday.columns, pd.MultiIndex):
                    if yf_key in df_intraday.columns.get_level_values(0):
                        source_col = df_intraday[yf_key]
                else:
                    source_col = df_intraday
            if source_col is None and df_daily is not None and not df_daily.empty:
                if isinstance(df_daily.columns, pd.MultiIndex):
                    if yf_key in df_daily.columns.get_level_values(0):
                        source_col = df_daily[yf_key]
                else:
                    source_col = df_daily
            if source_col is not None:
                source_col = source_col.dropna(how='all')
                last_row = source_col.iloc[-1] if not source_col.empty else None
                if last_row is not None:
                    close_val = _safe_float(last_row.get("Close", last_row.get("close", 0)))
                    # When intraday (5m) data is available, compute daily OHLC across ALL bars
                    if df_intraday is not None and not df_intraday.empty:
                        first_row = source_col.iloc[0] if not source_col.empty else None
                        if first_row is not None:
                            open_val = _safe_float(first_row.get("Open", first_row.get("open", 0)))
                        if isinstance(source_col, pd.DataFrame) and "High" in source_col.columns:
                            high_val = _safe_float(source_col["High"].max())
                        elif isinstance(source_col, pd.DataFrame) and "high" in source_col.columns:
                            high_val = _safe_float(source_col["high"].max())
                        if isinstance(source_col, pd.DataFrame) and "Low" in source_col.columns:
                            low_val = _safe_float(source_col["Low"].min())
                        elif isinstance(source_col, pd.DataFrame) and "low" in source_col.columns:
                            low_val = _safe_float(source_col["low"].min())
                    else:
                        open_val = _safe_float(last_row.get("Open", last_row.get("open", 0)))
                        high_val = _safe_float(last_row.get("High", last_row.get("high", 0)))
                        low_val = _safe_float(last_row.get("Low", last_row.get("low", 0)))
                    vol = _safe_int(last_row.get("Volume", last_row.get("volume", 0)))

            if close_val > 0:
                change = round(close_val - prev_close_val, 2) if prev_close_val else 0
                change_pct = round(((close_val - prev_close_val) / prev_close_val) * 100, 2) if prev_close_val and prev_close_val != 0 else 0
                out[raw] = {
                    "current_price": close_val,
                    "current": close_val,
                    "open": open_val,
                    "prev_close": prev_close_val,
                    "high": high_val,
                    "low": low_val,
                    "volume": vol,
                    "volume_display": _fmt_volume(vol),
                    "change": change,
                    "change_pct": change_pct,
                    "_source": "yfinance",
                    "_ts": time.time(),
                }
            else:
                _mark_yfinance_failed(raw)
        except Exception as e:
            _mark_yfinance_failed(raw)
            print(f"[Live] Error processing {raw}: {e}")
    return out


async def _yf_refresh_task(yf_eligible: List[str], market_open: bool):
    """Background-only task: populate _live_prices_cache with fresh yfinance quotes."""
    try:
        fetched = await _yf_fetch_prices(yf_eligible, market_open)
        if fetched:
            ts_now = time.time()
            for k, v in fetched.items():
                _live_prices_cache[k] = {"data": v, "ts": ts_now}
                _ticker_last_update[k] = ts_now
            if len(_live_prices_cache) > LIVE_CACHE_MAX:
                with _live_prices_cache_lock_dict_mutex:
                    oldest = sorted(_live_prices_cache.items(), key=lambda x: x[1]["ts"])[:len(_live_prices_cache) - LIVE_CACHE_MAX]
                    for k, _ in oldest:
                        del _live_prices_cache[k]
    except Exception as e:
        print(f"[Live] background yfinance refresh failed: {e}")
    finally:
        with _yf_refresh_inflight_lock:
            for t in yf_eligible:
                _yf_refresh_inflight.discard(t.strip().upper())


def _schedule_yf_refresh(tickers: List[str], market_open: bool):
    """Fire-and-forget yfinance refresh for tickers with no local quote.

    Duplicate-refresh protection: a ticker is only queued when no refresh for it
    is already in flight. Returns immediately; never blocks the caller.
    """
    todo = []
    with _yf_refresh_inflight_lock:
        for t in tickers:
            key = t.strip().upper()
            if key and key not in _yf_refresh_inflight:
                _yf_refresh_inflight.add(key)
                todo.append(key)
    if not todo:
        return
    try:
        loop = asyncio.get_running_loop()
        loop.create_task(_yf_refresh_task(todo, market_open))
    except RuntimeError:
        # No running loop (e.g. sync caller) -- release the markers we reserved.
        with _yf_refresh_inflight_lock:
            for k in todo:
                _yf_refresh_inflight.discard(k)


async def fetch_batch_live_data(tickers: List[str], market_open: bool = False) -> Dict[str, Dict]:
    prices = {}
    if not tickers:
        return prices

    MAX_BATCH_SIZE = 50
    if len(tickers) > MAX_BATCH_SIZE:
        print(f"[Live] Batch too large ({len(tickers)}), truncating to {MAX_BATCH_SIZE}")
        tickers = tickers[:MAX_BATCH_SIZE]
    valid_tickers = [t for t in tickers if isinstance(t, str) and len(t) <= 50 and t.strip()]
    if len(valid_tickers) != len(tickers):
        print(f"[Live] Filtered {len(tickers) - len(valid_tickers)} invalid ticker(s)")
        tickers = valid_tickers

    # ── PHASE 2B ISOLATION (contamination path C2b) ─────────────────────────
    # An option/futures contract must never appear in an EQUITY live-price
    # response, even when a caller asks for it by name. Classification comes
    # from the instrument master (instrument_class), not from the ticker's
    # spelling. Option contracts get their price from the options feature.
    _before_isolation = len(tickers)
    tickers = [t for t in tickers if not instrument_class.is_derivative(t)]
    if len(tickers) != _before_isolation:
        print(f"[Live] Excluded {_before_isolation - len(tickers)} derivative contract(s)")

    # CriticalIndexPoller keeps NIFTY/SENSEX/BANKNIFTY/FINNIFTY always fresh via dedicated thread.
    # Other tickers use WS ticks or REST poller data from latest_ticks.
    with angelone_service.latest_ticks_lock:
        angel_ticks = dict(angelone_service.latest_ticks)
    remaining = []
    now_ts_sec = time.time()

    for t in tickers:
        raw = t.strip().upper()
        tick_data = angel_ticks.get(raw)
        if not tick_data:
            INDEX_LOOKUP_ALIASES = {
                "NIFTY": ["NIFTY50", "^NSEI"],
                "NIFTY50": ["NIFTY", "^NSEI"],
                "BANKNIFTY": ["NIFTYBANK", "^NSEBANK"],
                "NIFTYBANK": ["BANKNIFTY", "^NSEBANK"],
                "FINNIFTY": ["NIFTY_FIN_SERVICE", "NIFTYFIN"],
                "MIDCAP": ["MIDCPNIFTY", "^NSEMDCP50"],
                "SMALLCAP": ["NIFTYSMLCAP100", "^CNXSC"],
                "SENSEX": ["^BSESN"],
                "NIFTY_AUTO": ["NIFTYAUTO", "^CNXAUTO"],
                "NIFTYAUTO": ["NIFTY_AUTO", "^CNXAUTO"],
                "NIFTY_IT": ["NIFTYIT", "^CNXIT"],
                "NIFTYIT": ["NIFTY_IT", "^CNXIT"],
                "NIFTY_PHARMA": ["NIFTYPHARMA", "^CNXPHARMA"],
                "NIFTYPHARMA": ["NIFTY_PHARMA", "^CNXPHARMA"],
                "NIFTY_FMCG": ["NIFTYFMCG", "^CNXFMCG"],
                "NIFTYFMCG": ["NIFTY_FMCG", "^CNXFMCG"],
                "NIFTY_METAL": ["NIFTYMETAL", "^CNXMETAL"],
                "NIFTYMETAL": ["NIFTY_METAL", "^CNXMETAL"],
                "NIFTY_ENERGY": ["NIFTYENERGY", "^CNXENERGY"],
                "NIFTYENERGY": ["NIFTY_ENERGY", "^CNXENERGY"],
                "NIFTY_MEDIA": ["NIFTYMEDIA", "^CNXMEDIA"],
                "NIFTYMEDIA": ["NIFTY_MEDIA", "^CNXMEDIA"],
                "NIFTY_PSU_BANK": ["NIFTYPSUBANK", "^CNXPSUBANK"],
                "NIFTYPSUBANK": ["NIFTY_PSU_BANK", "^CNXPSUBANK"],
                "NIFTY_REALTY": ["NIFTYREALTY", "^CNXREALTY"],
                "NIFTYREALTY": ["NIFTY_REALTY", "^CNXREALTY"],
            }
            for alt in INDEX_LOOKUP_ALIASES.get(raw, []):
                if alt in angel_ticks:
                    tick_data = angel_ticks[alt]
                    break

        # Check if it's an index missing OHLC data
        is_index = raw in [
            "NIFTY", "SENSEX", "BANKNIFTY", "FINNIFTY", "MIDCAP", "SMALLCAP",
            "NIFTY_AUTO", "NIFTY_IT", "NIFTY_PHARMA", "NIFTY_FMCG", "NIFTY_METAL",
            "NIFTY_ENERGY", "NIFTY_MEDIA", "NIFTY_PSU_BANK", "NIFTY_REALTY"
        ]
        missing_ohlc = is_index and (tick_data is None or tick_data.get("open", 0) == 0)

        # Use _received_ts (server receive time) for stale detection — NOT exchange timestamp.
        # This correctly handles: price hasn't moved → exchange doesn't send tick → _ts looks old.
        is_stale = False
        if tick_data:
            recv_ts = tick_data.get("_received_ts") or tick_data.get("_ts", 0)
            if isinstance(recv_ts, (float, int)) and recv_ts > 1e9:
                max_age_sec = 900 if market_open else 1800
                if now_ts_sec - recv_ts > max_age_sec:
                    is_stale = True

        # A quote whose broker/exchange timestamp is not from the current
        # session is a stale replay (some illiquid tokens get an old snapshot
        # from the broker's WS). Treat it as stale so the DB fallback is used,
        # keeping /api/live-prices consistent with /api/market-movers.
        if tick_data and not is_stale and not _tick_is_current_session(tick_data, market_open):
            is_stale = True

        if tick_data and tick_data.get("current_price", 0) > 0 and not missing_ohlc and not is_stale:
            cp = tick_data["current_price"]
            pc = tick_data.get("prev_close", 0)
            change = round(cp - pc, 2) if pc else 0
            change_pct = round(((cp - pc) / pc) * 100, 2) if pc and pc != 0 else 0
            vol = tick_data.get("volume", 0)
            prices[raw] = {
                "current_price": cp,
                "current": cp,
                "open": tick_data.get("open", 0),
                "prev_close": pc,
                "high": tick_data.get("high", 0),
                "low": tick_data.get("low", 0),
                "volume": vol,
                "volume_display": _fmt_volume(vol),
                "change": change,
                "change_pct": change_pct,
                "source": tick_data.get("_source", "angel"),
            }
        else:
            remaining.append(t)

    # All tickers covered by AngelOne cache — return immediately
    if not remaining:
        now_ts = time.time()
        return prices


    # ── Step 1b: Try yfinance for remaining tickers even if AngelOne is active ──
    # (AngelOne doesn't cover NSE sector indices like NIFTY_AUTO, NIFTY_IT, etc.)

    # ── Step 2: Check in-memory TTL cache for remaining tickers ──
    now = time.time()
    ttl = _live_cache_ttl()
    still_remaining = []
    
    # Process cached items per ticker
    for tkr in remaining:
        cached = _live_prices_cache.get(tkr)
        if cached and (now - cached["ts"] < ttl):
            prices[tkr] = cached["data"]
            _ticker_last_update[tkr] = now
        else:
            still_remaining.append(tkr)

    # ── Step 2b: Query DB for latest 1D candles when market is closed or as primary fallback (offloaded to thread) ──
    if still_remaining:
        db_resolved_map, db_resolved_list = await asyncio.to_thread(_resolve_prices_from_db, still_remaining, market_open)
        prices.update(db_resolved_map)
        still_remaining = [t for t in still_remaining if t not in db_resolved_list]

    if not still_remaining:
        return prices

    # We just use still_remaining directly, no locks
    final_remaining = still_remaining


    # Skip tickers in yfinance failure cache (delisted, invalid) + validate symbols
    yf_eligible = []
    skipped_failed = 0
    for t in final_remaining:
        raw = t.strip().upper()
        if _is_yfinance_failed(raw):
            skipped_failed += 1
            continue
        is_valid, _ = yf_downloader.validate_symbol(raw)
        if not is_valid:
            _mark_yfinance_failed(raw)
            skipped_failed += 1
            continue
        yf_eligible.append(t)
    if skipped_failed:
        print(f"[Live] Skipped {skipped_failed} failed/invalid tickers for yfinance")

    # P0.2: Never await external yfinance on the request path. Every ticker in
    # yf_eligible has no local quote (AngelOne WS / in-memory cache / DB) --
    # otherwise it would have been resolved above. Refresh those misses in the
    # background and return the locally-resolved prices immediately.
    if yf_eligible:
        _schedule_yf_refresh(yf_eligible, market_open)

    now_ts = time.time()
    for tkr in prices:
        _ticker_last_update[tkr] = now_ts
    return prices

@app.post("/api/live-prices")
@limiter.limit("120/minute")
async def get_live_prices_batch(request: Request, req: BatchPriceRequest, current_user: Optional[models.User] = Depends(auth.get_current_user_optional)):
    _ = current_user
    prices = await fetch_batch_live_data(req.tickers, market_open=is_market_open_now())
    now_ts = time.time()
    ages = [now_ts - _ticker_last_update.get(t, 0) for t in req.tickers if t in prices]
    max_age = max(ages) if ages else 0
    prices["_market_open"] = is_market_open_now()
    prices["_data_age"] = round(max_age, 1)
    return prices

@app.get("/api/health")
async def health_check(top_allocations: int = 0,
                       current_user: Optional[models.User] = Depends(auth.get_current_user_optional)):
    sub_metrics = viewed_ticker_mgr.get_metrics() if viewed_ticker_mgr else {}
    # Compute rates for counters since last reset
    uptime = time.time() - _monitoring["last_reset_time"]
    yf_req_rate = round(_monitoring["yfinance_requests"] / max(uptime, 1), 4)
    evictions_rate = round(sub_metrics.get("evictions", 0) / max(uptime, 1), 4)
    response = {
        "status": "ok",
        "timestamp": datetime.now(IST).isoformat(),
        "market_open": is_market_open_now(),
        "uptime_seconds": int(uptime),
        "subscriptions": sub_metrics,
        "yfinance": {
            "max_concurrent": 3,
            "available": max(0, _yf_semaphore._value) if hasattr(_yf_semaphore, '_value') else '?',
            "requests_total": _monitoring["yfinance_requests"],
            "cache_hits": _monitoring["yfinance_cache_hits"],
            "cache_misses": _monitoring["yfinance_cache_misses"],
            "cache_hit_rate": round(_monitoring["yfinance_cache_hits"] / max(_monitoring["yfinance_cache_hits"] + _monitoring["yfinance_cache_misses"], 1), 3),
            "semaphore_timeouts": _monitoring["yfinance_semaphore_timeouts"],
            "errors": _monitoring["yfinance_errors"],
            "requests_per_sec": yf_req_rate,
        },
        "ws": {
            "reconnects": _monitoring["ws_reconnects"],
            "replays": _monitoring["ws_replay_count"],
            "last_tick_ago_secs": round(time.time() - _last_angel_tick_time, 1) if _last_angel_tick_time > 0 else None,
        },
        "aggregator": {
            "ticks_processed": _monitoring["aggregator_ticks_processed"],
            "active_candle_builders": len(candle_aggregator.active_candles) if hasattr(candle_aggregator, 'active_candles') else '?',
        },
        "evictions_per_sec": evictions_rate,
    }

    # ── Phase 14 additions below: purely additive, every field above is
    # unchanged. Each block is independently guarded so one metric source
    # failing (e.g. DB unreachable) still returns the rest of the response
    # rather than a 500 -- health checks must never throw.
    try:
        response["process"] = {
            "rss_mb": _get_process_rss_mb(),
            "cpu_percent": _get_cpu_percent(),
            "threads": threading.active_count(),
        }
    except Exception as e:
        response["process"] = {"error": str(e)}

    # POST-LOAD MEMORY INVESTIGATION: only present when MEMORY_TRACE=1 (see
    # _get_memory_diagnostics' own docstring) -- omitted entirely otherwise,
    # so this doesn't change /api/health's shape for any existing caller.
    try:
        diag = _get_memory_diagnostics(top_n=top_allocations)
        if diag is not None:
            response["memory_diag"] = diag
    except Exception as e:
        response["memory_diag"] = {"error": str(e)}

    try:
        response["event_loop"] = {
            "lag_ms": _event_loop_lag_state["current_ms"],
            "max_lag_ms": _event_loop_lag_state["max_ms"],
            "distribution": _event_loop_lag_stats(),
        }
    except Exception as e:
        response["event_loop"] = {"error": str(e)}

    try:
        db_health = await _check_db_health()
        db_pool = _get_db_pool_stats()
        if db_health.get("reachable"):
            response["database"] = {**db_pool, "reachable": True}
        else:
            # HIGH-01 fix: never surface the raw driver/connection exception
            # text to callers -- it can include hostnames, usernames, or DSN
            # fragments (e.g. "password authentication failed for user X").
            # Full detail goes to the server log only; the client gets a
            # generic reason so /api/health stays safe to expose publicly.
            print(f"[Health] Database unreachable: {db_health.get('error')}")
            response["database"] = {**db_pool, "reachable": False, "error": "database unreachable"}
    except Exception as e:
        print(f"[Health] Database check raised: {e}")
        response["database"] = {"reachable": False, "error": "database check failed"}

    try:
        response["market_data"] = {
            "angelone_connected": bool(_last_angel_tick_time > 0 and time.time() - _last_angel_tick_time < 30),
            "last_tick_age_seconds": round(time.time() - _last_angel_tick_time, 1) if _last_angel_tick_time > 0 else None,
            "reconnects": _monitoring["ws_reconnects"],
            "subscriptions": len(angelone_service.subscribed_tokens) if hasattr(angelone_service, "subscribed_tokens") else None,
        }
    except Exception as e:
        response["market_data"] = {"error": str(e)}

    try:
        lm_stats = live_timeframe_manager.get_stats()
        response["live_engine"] = {
            "active_builders": lm_stats.get("active_builders"),
            "builder_capacity": lm_stats.get("max_builders"),
            "active_viewers": sub_metrics.get("active_viewers"),
        }
    except Exception as e:
        response["live_engine"] = {"error": str(e)}

    try:
        response["websocket"] = {
            "dashboard_connections": len(manager.active_connections),
            "max_connections": MAX_DASHBOARD_WS,
            "max_observed_connections": manager.max_observed_connections,
        }
    except Exception as e:
        response["websocket"] = {"error": str(e)}

    try:
        cache_stats = candle_cache.get_stats()
        response["cache"] = {
            "l2_entries": cache_stats.get("l2_entries"),
            "l2_max_entries": cache_stats.get("l2_max_entries"),
            "news_entries": len(_news_ticker_cache),
            "news_max_entries": _MAX_NEWS_CACHE_ENTRIES,
        }
    except Exception as e:
        response["cache"] = {"error": str(e)}

    response["prefill"] = dict(_prefill_state)

    # HIGH-01 fix: the database dependency is the one thing this endpoint
    # must actually gate on. Every other section above stays best-effort
    # (independently try/except-guarded, never fails the whole response),
    # but a DB that's actually down must produce a non-2xx status, not a
    # 200 with "reachable": false buried in the body -- otherwise Docker's
    # HEALTHCHECK / an ALB target-group check / any future orchestrator
    # will never notice and keep routing traffic to a DB-less worker.
    db_reachable = response.get("database", {}).get("reachable") is True
    response["status"] = "ok" if db_reachable else "error"

    # SECURITY: anonymous callers get liveness + market state only. The full
    # payload (DB pool occupancy, subscription counts, RSS, uptime, provider
    # error counters) is reconnaissance material for an attacker, so it is
    # gated to an ADMIN_EMAILS account -- the same allowlist that
    # auth.require_admin uses, so there is only one definition of "admin".
    try:
        _allow = auth.admin_allowlist()
        _email = (current_user.email or "").strip().lower() if current_user is not None else ""
        _is_admin = bool(_allow and _email in _allow)
    except Exception:
        _is_admin = False

    if not _is_admin:
        _public = {
            "status": response.get("status", "ok"),
            "timestamp": response.get("timestamp"),
            "market_open": response.get("market_open"),
        }
        if not db_reachable:
            _public["status"] = "error"
            return JSONResponse(status_code=503, content=_public)
        return _public

    if not db_reachable:
        return JSONResponse(status_code=503, content=response)

    return response

# ==================== YFINANCE REPORT & SYNC ====================

@app.get("/api/yfinance/report")
def yfinance_failure_report(current_user: models.User = Depends(auth.require_admin)):
    """Return the yfinance failure report with all tracked invalid/delisted symbols."""
    report = yf_downloader.get_failure_report()
    report["invalid_symbols"] = yf_downloader.get_invalid_symbols_report()
    return report

# NOTE (SEC-06): the former `POST /api/yfinance/sync-inactive` route was REMOVED.
# It had no callers at all (no frontend, test or internal reference) and was a
# verbatim duplicate of the already-scheduled sync -- `_sync_yfinance_inactive_symbols`
# (below), driven by `_yfinance_inactive_sync()` inside startup() every 300s --
# while being an UNAUTHENTICATED database write (is_active=False flips plus new
# stock_metadata rows). The scheduled job and its helper are unchanged; a manual
# trigger, if ever needed, should be an admin-gated route calling that helper.

# ==================== MARKET MOVERS ====================

def is_market_open_now(dt=None):
    now = dt if dt is not None else database.get_ist_now()
    today = now.date()
    if today.weekday() >= 5:
        return False
    with _holidays_lock:
        if today in NSE_HOLIDAYS:
            return False
    market_start = now.replace(hour=9, minute=15, second=0, microsecond=0)
    market_end = now.replace(hour=15, minute=30, second=0, microsecond=0)
    return market_start <= now <= market_end


def _trading_days_between(start_dt, end_dt) -> set:
    """IST dates in [start, end] that are NSE trading days.

    Used to decide whether stored 5-minute data genuinely covers a requested range
    before deriving higher timeframes from it. Weekends and exchange holidays are
    NOT missing data, so they are excluded here rather than "repaired".
    """
    out = set()
    try:
        d = start_dt.date() if hasattr(start_dt, "date") else start_dt
        e = end_dt.date() if hasattr(end_dt, "date") else end_dt
        cur = d
        while cur <= e:
            if is_trading_day(cur, NSE_HOLIDAYS):
                out.add(cur)
            cur = cur + timedelta(days=1)
    except Exception:
        return set()
    return out


def is_trading_day_now(dt=None) -> bool:
    """True when today is an NSE trading day (weekday and not a holiday).

    Used by the websocket publish path: on a non-trading day no quote received
    today can be a live price, even when the broker's replayed packet carries no
    exchange timestamp (so per-tick staleness cannot be proven).
    """
    today = (dt if dt is not None else database.get_ist_now()).date()
    if today.weekday() >= 5:
        return False
    with _holidays_lock:
        return today not in NSE_HOLIDAYS

MOVER_TICKERS: list = []  # loaded from DB at startup (premium + indices)
ALL_WS_TICKERS: list = []  # all NSE stocks subscribed to AngelOne WS for candle building

STOCK_META = {}
try:
    meta_path = os.path.join(os.path.dirname(__file__), "..", "frontend", "stocks_temp.json")
    if os.path.exists(meta_path):
        with open(meta_path, "r", encoding="utf-8") as f:
            meta_list = json.load(f)
        for s in meta_list:
            if s.get("ticker"):
                STOCK_META[s["ticker"]] = s
        print(f"[Movers] Loaded {len(STOCK_META)} stock metadata entries")
except Exception as e:
    print(f"[Movers] Could not load stock metadata: {e}")

@app.get("/api/aggregator-stats")
def get_aggregator_stats(current_user: models.User = Depends(auth.require_admin)):
    """Diagnostic: tick ordering stats, active tickers, stale skips, and the
    shared historical-provider counters (calls, dedup hits, throttles, cooldowns)
    used to measure whether redundant provider requests are actually reduced."""
    stats = candle_aggregator.get_stats()
    try:
        from historical_service import historical_metrics
        stats["historical_provider"] = historical_metrics()
    except Exception as e:
        stats["historical_provider"] = {"error": str(e)}
    return stats


@app.get("/api/poller-stats")
def get_poller_stats(current_user: models.User = Depends(auth.require_admin)):
    """Returns stats about the multi-threaded price poller."""
    poller = getattr(app.state, "price_poller", None)
    if not poller:
        return {"status": "not_started"}
    stats = poller.get_stats()
    with angelone_service.latest_ticks_lock:
        ws_count = len(angelone_service.latest_ticks)
    return {"status": "running", "poller": stats, "ws_ticks_cached": ws_count}

# Precomputed movers snapshot. Built once at startup and refreshed on a timer by
# _movers_refresh_loop(), so /api/market-movers serves a ready dict instead of
# re-scanning ~4000 live ticks (and re-sorting three lists) on every single request.
_movers_snapshots: Dict[str, Dict] = {
    "all": {"data": None, "ts": 0.0},
    "large": {"data": None, "ts": 0.0},
    "mid": {"data": None, "ts": 0.0},
    "small": {"data": None, "ts": 0.0},
}
_movers_snapshot_lock = threading.Lock()
_MOVERS_REFRESH_SEC = 10
_db_baseline_prices: Dict[str, Dict] = {}
_db_baseline_ts: float = 0.0
_db_baseline_lock = threading.Lock()
_db_baseline_query_lock = threading.Lock()


def _ticker_match(col, raw, clean):
    """`ticker IN (raw, clean)` -- but as an EQUALITY when the two are the same.

    This matters a great deal for the planner. `IN (a, b)` gives no equality on the
    leading column of ix_candles_ticker_tf_ts (ticker, timeframe, timestamp DESC),
    so with a `LIMIT` the planner instead walks ix_candles_tf_ts
    (timeframe, timestamp DESC) across EVERY ticker and filters the ticker
    afterwards -- measured with pg_stat_statements at 74 ms and 57 disk blocks per
    call, 1,603 calls per 17 minutes. `raw` and `clean` are identical unless the
    caller passed a .NS/.BO suffix, so the common path can use a plain equality and
    the right index, with the IN kept for the suffixed case. Same rows either way.
    """
    return (col == clean) if raw == clean else col.in_([raw, clean])


def _refresh_db_baseline_sync():
    """Background helper to query 1D candles from DB and update _db_baseline_prices without blocking request handlers."""
    global _db_baseline_prices, _db_baseline_ts
    if not _db_baseline_query_lock.acquire(blocking=False):
        return
    try:
        from database import SessionLocal
        from sqlalchemy import text
        db = SessionLocal()
        try:
            res = db.execute(text('''
                WITH ranked AS (
                    SELECT ticker, open, high, low, close, volume, timestamp,
                           ROW_NUMBER() OVER (PARTITION BY ticker ORDER BY timestamp DESC) as rn
                    FROM candles
                    WHERE timeframe = '1D' AND close > 0 AND timestamp >= NOW() - INTERVAL '30 days'
                )
                SELECT ticker, open, high, low, close, volume, timestamp, rn
                FROM ranked
                WHERE rn <= 2
            ''')).fetchall()
        finally:
            db.close()
        
        ticker_candles = {}
        for row in res:
            tkr, o, h, l, c, v, ts, rn = row
            tkr = tkr.upper().replace('.NS', '').replace('.BO', '')
            if tkr not in ticker_candles:
                ticker_candles[tkr] = {}
            ticker_candles[tkr][rn] = {
                'open': float(o or 0),
                'high': float(h or 0),
                'low': float(l or 0),
                'close': float(c or 0),
                'volume': int(v or 0),
                'timestamp': ts,
            }
        
        baseline = {}
        for tkr, candles in ticker_candles.items():
            latest = candles.get(1)
            prev = candles.get(2)
            if not latest:
                continue
            cp = latest['close']
            pc = prev['close'] if prev else latest['open']
            if cp <= 0:
                continue
            chg = cp - pc if pc else 0
            chg_pct = (chg / pc * 100) if pc and pc > 0 else 0
            l_vol = latest['volume']
            p_vol = prev['volume'] if (prev and prev['volume'] > 0) else 0
            vol_surge = round(l_vol / p_vol, 2) if (p_vol > 0 and l_vol > 0) else 1.0
            baseline[tkr] = {
                'current': cp,
                'current_price': cp,
                'open': latest['open'],
                'high': latest['high'],
                'low': latest['low'],
                'prev_close': pc,
                'change': chg,
                'change_pct': chg_pct,
                'volume': l_vol,
                'prev_volume': p_vol,
                'vol_surge': vol_surge,
                'timestamp': latest.get('timestamp'),
            }
        with _db_baseline_lock:
            _db_baseline_prices = baseline
            _db_baseline_ts = time.time()
        print(f"[Movers] DB baseline refreshed for {len(baseline)} tickers")

        # Anchor the index sanity guard on the last settled close. MIDCAP has been
        # observed receiving the Nifty Midcap-50 print (~16,4xx) alongside the true
        # ~13,2xx, and without a trusted anchor the first packet after a restart
        # became the reference -- after which every CORRECT tick was rejected and the
        # foreign one accepted. Seeding from the DB makes the correct level win by
        # construction (a 24% jump is then always refused).
        try:
            for _t in _INDEX_LIST:
                _b = baseline.get(_t) or {}
                _pc = _safe_float(_b.get("prev_close", 0))
                if _pc > 0:
                    candle_aggregator.set_reference_price(_t, _pc)
        except Exception as _anc_err:
            print(f"[Aggregator] index anchor seed failed: {_anc_err}")
    except Exception as e:
        print(f"[Movers] DB baseline query error: {e}")
    finally:
        _db_baseline_query_lock.release()


def _tick_is_current_session(tick_data: dict, market_open: bool) -> bool:
    """Return False only when a tick's broker/exchange timestamp proves it is
    NOT from the current trading session.

    The broker WebSocket replays stale snapshots for some illiquid tokens --
    e.g. a late-September quote arriving with a pre-open exchange timestamp.
    Such a quote must never be presented as a live price. Ticks with no usable
    exchange timestamp are trusted, because staleness cannot be proven for them.
    """
    ex = tick_data.get("_exch_ts")
    if ex is None:
        return True
    try:
        ex = float(ex)
    except (TypeError, ValueError):
        return True
    if ex < 1.5e9:  # unreasonable/zero -> fall back to trusting it
        return True
    try:
        ex_dt = datetime.fromtimestamp(ex, IST)
    except (OverflowError, OSError, ValueError):
        return True
    today = datetime.now(IST).date()
    if ex_dt.date() < today:
        return False
    if market_open:
        session_open = datetime(today.year, today.month, today.day, 9, 15, 0, tzinfo=IST)
        if ex_dt < session_open:
            return False
    return True


def _get_all_market_prices() -> dict:
    """Provides complete market prices in 0.1ms by reading in-memory baseline and overlaying live ticks."""
    global _db_baseline_prices
    if not _db_baseline_prices:
        _refresh_db_baseline_sync()

    with _db_baseline_lock:
        all_prices = dict(_db_baseline_prices)
    
    # Overlay AngelOne live WebSocket ticks on top of DB baseline in 0.1ms.
    # A tick is only overlaid when its broker/exchange timestamp proves it
    # belongs to the CURRENT trading session. The broker replays stale
    # snapshots for some illiquid tokens (e.g. a late-September quote arriving
    # with a pre-open exchange timestamp); trusting those made
    # /api/market-movers and /api/live-prices show a past session's price as
    # today's. Stale ticks are skipped so the (correct) DB baseline is used.
    market_open = is_market_open_now()
    now_ist_naive = datetime.now(IST).replace(tzinfo=None)
    try:
        with angelone_service.latest_ticks_lock:
            live_ticks = dict(angelone_service.latest_ticks)
        for ticker, tick_data in live_ticks.items():
            # PHASE 2B ISOLATION (contamination path C2a): derivatives never
            # enter the equity price map, so they cannot surface in
            # /api/market-movers, /api/live-prices or any equity consumer of it.
            if instrument_class.is_derivative(ticker):
                continue
            cp = _safe_float(tick_data.get("current_price", 0))
            if cp <= 0:
                continue
            if not _tick_is_current_session(tick_data, market_open):
                continue
            tkr_clean = ticker.upper().replace('.NS', '').replace('.BO', '')
            base_entry = all_prices.get(tkr_clean, {})
            pc = _safe_float(tick_data.get("prev_close", base_entry.get("prev_close", 0)))
            chg = round(cp - pc, 2) if pc else round(_safe_float(tick_data.get("change", 0)), 2)
            chg_pct = round(((cp - pc) / pc) * 100, 2) if pc and pc > 0 else round(_safe_float(tick_data.get("change_pct", 0)), 2)
            # `or` (not a dict.get default) so a present-but-zero "volume" falls
            # back to the baseline/DB day volume instead of rendering 0.
            vol = _safe_int(tick_data.get("volume") or base_entry.get("volume", 0))
            p_vol = _safe_int(base_entry.get("prev_volume", 0))
            v_surge = round(vol / p_vol, 2) if (p_vol > 0 and vol > 0) else base_entry.get("vol_surge", 1.0)
            
            all_prices[tkr_clean] = {
                "current": cp,
                "current_price": cp,
                "open": _safe_float(tick_data.get("open", base_entry.get("open", cp))),
                "high": _safe_float(tick_data.get("high", base_entry.get("high", cp))),
                "low": _safe_float(tick_data.get("low", base_entry.get("low", cp))),
                "prev_close": pc,
                "change": chg,
                "change_pct": chg_pct,
                "volume": vol,
                "prev_volume": p_vol,
                "vol_surge": v_surge,
                # Markers used by _build_movers to distinguish a current-session
                # live quote from a baseline-only (previous session) row.
                "_live": True,
                "timestamp": now_ist_naive,
            }
    except Exception as e:
        print(f"[Movers] Live tick overlay error: {e}")
        
    return all_prices


def _build_movers(prices: dict, cap_filter: str = "all", sector_filter: str = None) -> dict:
    gainers, losers, most_active, volume_shockers = [], [], [], []
    market_open = is_market_open_now()
    # Only enforce the "current-session quote" rule when the live feed actually
    # produced some quotes; if it produced none at all (e.g. WS is down), fall
    # back to the baseline so the list is not empty.
    live_only = market_open and any(p.get("_live") for p in prices.values())
    sec_target = sector_filter.lower().strip() if (sector_filter and sector_filter.strip().lower() != "all") else None
    sec_aliases = _get_sector_aliases(sec_target) if sec_target else []

    for ticker, p in prices.items():
        cp = _safe_float(p.get("current", p.get("current_price", 0)))
        open_price = _safe_float(p.get("open", 0))
        prev_close = _safe_float(p.get("prev_close", 0))
        if cp <= 0 and prev_close <= 0 and open_price <= 0:
            continue

        # During live hours a mover must carry a CURRENT-session quote: a
        # baseline-only row is the previous session's close, so its change is
        # not today's move. Without this the gainers/losers list was dominated
        # by tickers whose (stale) baseline move never changed intraday and did
        # not match the broker. When the market is closed the baseline is used
        # deliberately -- it is then the last session's movers.
        if live_only and not p.get("_live"):
            continue

        change = _safe_float(p.get("change", 0))
        change_pct = _safe_float(p.get("change_pct", 0))
        vol = _safe_int(p.get("volume", 0))
        prev_vol = _safe_int(p.get("prev_volume", 0))
        vol_surge = _safe_float(p.get("vol_surge", 1.0))

        # Avoid showing indices as market movers, only individual stocks
        KNOWN_INDICES = {
            "NIFTY", "BANKNIFTY", "SENSEX", "FINNIFTY", "MIDCAP", "SMALLCAP",
            "NIFTYMIDCAP100", "NIFTYSMLCAP100", "BSE500", "NIFTY50", "NIFTY100",
            "NIFTY200", "NIFTY500", "NV20", "NIFTY50VALUE20", "NIFTY_VALUE_20",
            "NIFTYAUTO", "NIFTYIT", "NIFTYPHARMA", "NIFTYFMCG", "NIFTYMETAL",
            "NIFTYREALTY", "NIFTYENERGY", "NIFTY_FIN_SERVICE", "NIFTY_MID_SELECT"
        }
        if ticker.upper() in KNOWN_INDICES:
            continue

        # Discard extreme corrupted swings (> 50% or zero/negative prices)
        if abs(change_pct) > 50.0 or cp <= 0 or prev_close <= 0:
            continue

        # Discard dormant tickers whose last candle is older than 7 calendar days
        ts_val = p.get("timestamp")
        if ts_val is not None:
            try:
                now_dt = database.get_ist_now()
                ts_naive = ts_val.replace(tzinfo=None) if hasattr(ts_val, 'replace') and ts_val.tzinfo else ts_val
                now_naive = now_dt.replace(tzinfo=None) if hasattr(now_dt, 'replace') and now_dt.tzinfo else now_dt
                if (now_naive - ts_naive).total_seconds() > 7 * 86400:
                    continue
            except Exception:
                pass

        cap = _CAP_MAP.get(ticker, "small")
        if cap_filter in ["large", "mid", "small"] and cap != cap_filter:
            continue

        # During live market hours, for small caps filter out zero/illiquid volume
        if market_open and cap == "small" and vol < 5000:
            continue

        meta = STOCK_META.get(ticker, {})
        name = meta.get("name", ticker)
        logo = _safe_logo(meta.get("logo") or "", ticker=ticker)
        sector = _SECTOR_MAP.get(ticker, meta.get("sector", ""))

        if sec_aliases and not _is_sector_match(sector, sec_aliases):
            continue

        entry = {
            "ticker": ticker,
            "name": name,
            "logo": logo,
            "current_price": cp,
            "current": cp,
            "prev_close": prev_close,
            "open": open_price,
            "change": change,
            "change_pct": change_pct,
            "volume": vol,
            "prev_volume": prev_vol,
            "vol_surge": vol_surge,
            "vol_surge_display": f"{vol_surge:.1f}x" if vol_surge > 1.0 else "--",
            "volume_display": _fmt_volume(vol),
            "sector": sector,
            "cap": cap,
            "cap_display": cap.title() + " Cap"
        }
        if change_pct >= 0.01:
            gainers.append(entry)
        elif change_pct <= -0.01:
            losers.append(entry)
        if vol > 0:
            most_active.append(entry)
        if vol >= 100000 and prev_vol >= 25000 and vol_surge >= 1.5:
            volume_shockers.append(entry)

    gainers.sort(key=lambda x: x["change_pct"], reverse=True)
    losers.sort(key=lambda x: x["change_pct"])
    most_active.sort(key=lambda x: x["volume"], reverse=True)
    volume_shockers.sort(key=lambda x: x["vol_surge"], reverse=True)
    return {
        "gainers": gainers[:25],
        "losers": losers[:25],
        "most_active": most_active[:25],
        "volume_shockers": volume_shockers[:25],
        "market_open": market_open,
        "last_updated": datetime.now(IST).isoformat(),
        "advance_count": len(gainers),
        "decline_count": len(losers),
        "cap": cap_filter,
        "sector": sector_filter or "all",
    }


def _movers_prices_from_ticks() -> dict:
    """Liquidity-filtered price map from the WS tick cache. Kept for backwards compatibility."""
    return _get_all_market_prices()


def _refresh_movers_snapshot_sync(cap_filter: str = "all", sector: str = None):
    """Synchronous body of refresh_movers_snapshot(). Runs OFF the event loop
    (via asyncio.to_thread) because _get_all_market_prices() performs a
    synchronous DB refresh and _build_movers() scans the whole ticker universe
    -- both would otherwise block every request for the duration."""
    try:
        prices = _get_all_market_prices()
        now_ts = time.time()
        results = {}
        for cap in ("all", "large", "mid", "small"):
            data = _build_movers(prices, cap_filter=cap)
            results[cap] = data
            with _movers_snapshot_lock:
                _movers_snapshots[cap] = {"data": data, "ts": now_ts}

        if sector and sector.strip().lower() != "all":
            return _build_movers(prices, cap_filter=cap_filter, sector_filter=sector)

        return results.get(cap_filter, results.get("all"))
    except Exception as e:
        print(f"[Movers] snapshot refresh failed: {e}")
        return None


async def refresh_movers_snapshot(cap_filter: str = "all", sector: str = None):
    """Recompute movers snapshots for all cap tiers. Safe to call at startup and from the timer.
    The synchronous price/DB/CPU work runs in a worker thread so this never blocks the event loop."""
    return await asyncio.to_thread(_refresh_movers_snapshot_sync, cap_filter, sector)


@app.get("/api/market-movers")
async def get_market_movers(cap: str = Query("all"), sector: Optional[str] = Query(None)):
    cap_val = (str(cap.default) if hasattr(cap, 'default') else str(cap)) if not isinstance(cap, str) else cap
    cap_val = cap_val.lower().strip() if cap_val else "all"
    if cap_val not in ("all", "large", "mid", "small"):
        cap_val = "all"

    sec_val = None
    if isinstance(sector, str):
        sec_val = sector.strip()
    elif sector is not None and hasattr(sector, 'default') and isinstance(sector.default, str):
        sec_val = sector.default.strip()

    if sec_val and sec_val.lower() != "all":
        prices = await asyncio.to_thread(_get_all_market_prices)
        data = _build_movers(prices, cap_filter=cap_val, sector_filter=sec_val)
        return data

    with _movers_snapshot_lock:
        entry = _movers_snapshots.get(cap_val, _movers_snapshots["all"])
        cached = entry.get("data")

    # Serve the precomputed snapshot immediately if ready
    if cached is not None:
        return cached

    prices = await asyncio.to_thread(_get_all_market_prices)
    data = _build_movers(prices, cap_filter=cap_val)
    return data


# ==================== MARKET INTERNALS ====================
# Move-distribution histogram + 52-week high/low extremes, both computed over the
# whole live ticker universe rather than the ~200-ticker screener subset.

_52w_cache = {"data": None, "ts": 0.0}
_52w_cache_lock = threading.Lock()

# (label, min_pct_inclusive, max_pct_exclusive); None == unbounded
_DIST_BUCKETS = [
    ("<-5",   None, -5.0),
    ("-5:-3", -5.0, -3.0),
    ("-3:-1", -3.0, -1.0),
    ("-1:0",  -1.0,  0.0),
    ("0:+1",   0.0,  1.0),
    ("+1:+3",  1.0,  3.0),
    ("+3:+5",  3.0,  5.0),
    (">+5",    5.0, None),
]


_52w_loading = False

# The 52-week high/low scan reads ~1.4M 1D rows (a year for ~5,500 tickers). The
# 1D rows are spread across the whole candles heap, so the planner seq-scans it:
# measured 18,850 ms and 280,033 disk blocks -- essentially the entire table.
# The result is cached in-process for 6h, but gunicorn runs several workers and
# each has its OWN cache, so the scan ran once per worker per 6h (~14x/day
# measured) and every run evicted the 128 MB buffer cache, which is what made
# unrelated queries read from disk. Mirroring the result to a small file makes
# the cache shared across workers: the scan runs ~4x/day instead of ~14x/day.
# Freshness and output are unchanged -- the TTL stays 6h and the same
# {ticker: (high, low)} dict is returned.
_52W_CACHE_TTL = 21600                                    # 6h, unchanged


def _52w_cache_path():
    import tempfile
    return os.path.join(tempfile.gettempdir(), "leverage_52w_ranges.json")


def _read_52w_cache_file():
    """The shared cache written by whichever worker last ran the scan.

    Returns (ranges, ts), or (None, 0.0) when nothing usable is there. A missing,
    unreadable, truncated or malformed file is deliberately NOT an error: the
    caller just recomputes, so losing /tmp after a reboot costs one scan.
    """
    try:
        with open(_52w_cache_path(), "r") as fh:
            blob = json.load(fh)
        ts = float(blob.get("ts", 0))
        ranges = {}
        for tkr, pair in (blob.get("ranges") or {}).items():
            # One malformed entry must not discard the whole cache.
            try:
                if not isinstance(pair, (list, tuple)) or len(pair) != 2:
                    continue
                hi, lo = float(pair[0]), float(pair[1])
            except (TypeError, ValueError):
                continue
            if hi > 0 and lo > 0:
                ranges[tkr] = (hi, lo)
        if not ranges:
            return None, 0.0
        return ranges, ts
    except Exception:
        return None, 0.0


def _write_52w_cache_file(ranges, ts):
    """Write atomically so a concurrent reader never sees a partial file."""
    try:
        path = _52w_cache_path()
        tmp = path + ".tmp"
        with open(tmp, "w") as fh:
            json.dump({"ts": ts,
                       "ranges": {k: [v[0], v[1]] for k, v in ranges.items()}}, fh)
        os.replace(tmp, path)
    except Exception as e:
        # Never fatal -- this worker's in-process cache still works.
        print(f"[Internals] 52w cache file write failed (non-fatal): {e}")


def _async_load_52w_ranges():
    global _52w_loading
    if _52w_loading:
        return
    _52w_loading = True
    try:
        ranges = {}
        from database import SessionLocal as _S
        from sqlalchemy import text as _txt
        s = _S()
        try:
            rows = s.execute(_txt("""
                SELECT ticker, MAX(high), MIN(low), COUNT(*)
                FROM candles
                WHERE timeframe = '1D'
                  AND timestamp >= CURRENT_DATE - INTERVAL '365 days'
                  AND high > 0 AND low > 0
                GROUP BY ticker
                HAVING COUNT(*) >= 60
            """)).fetchall()
            for tkr, hi, lo, _d in rows:
                if hi and lo and float(hi) > 0 and float(lo) > 0:
                    ranges[tkr] = (float(hi), float(lo))
        finally:
            s.close()
        ts = time.time()
        with _52w_cache_lock:
            _52w_cache["data"] = ranges
            _52w_cache["ts"] = ts
        # Publish to the sibling workers so they do not repeat the scan.
        _write_52w_cache_file(ranges, ts)
        print(f"[Internals] Loaded 52w ranges for {len(ranges)} tickers")
    except Exception as e:
        print(f"[Internals] 52w range load failed: {e}")
    finally:
        _52w_loading = False


def _load_52w_ranges():
    """Per-ticker 52-week high/low from daily history, cached 6h.

    Preference order: this worker's own fresh cache, then the shared file left by
    another worker, then a background refresh (serving the stale value meanwhile,
    exactly as before).
    """
    with _52w_cache_lock:
        cached, ts = _52w_cache["data"], _52w_cache["ts"]
    if cached is not None and (time.time() - ts) < _52W_CACHE_TTL:
        return cached
    # Our own cache is empty or stale -- but a sibling worker may already have
    # paid for the ~19 s scan. Adopt its result instead of repeating it.
    file_ranges, file_ts = _read_52w_cache_file()
    if file_ranges and (time.time() - file_ts) < _52W_CACHE_TTL:
        with _52w_cache_lock:
            _52w_cache["data"] = file_ranges
            _52w_cache["ts"] = file_ts
        return file_ranges
    # Nothing fresh anywhere: refresh in the background, serve the stale value now.
    threading.Thread(target=_async_load_52w_ranges, daemon=True).start()
    return cached or file_ranges or {}


def _dist_bucket_index(pct: float) -> int:
    for i, (_label, lo, hi) in enumerate(_DIST_BUCKETS):
        if (lo is None or pct >= lo) and (hi is None or pct < hi):
            return i
    return len(_DIST_BUCKETS) - 1


def _distribution_from_db():
    """Fallback when the WS carries no ticks: cached market prices."""
    pairs = []
    try:
        p_map = _get_all_market_prices()
        for tkr, p in p_map.items():
            cur = _safe_float(p.get('current') or p.get('current_price'))
            prev = _safe_float(p.get('prev_close'))
            if cur > 0 and prev > 0:
                pairs.append((tkr, cur, prev))
    except Exception as e:
        print(f"[Internals] DB distribution fallback failed: {e}")
    return pairs


@app.get("/api/market-internals")
def get_market_internals():
    # Deliberately a sync def, not async: everything below is blocking (a lock copy and,
    # on a cold cache, a DB scan). FastAPI runs sync handlers in a threadpool, so this
    # can't stall the event loop that the WS aggregator shares.
    counts = [0] * len(_DIST_BUCKETS)
    at_high, at_low = [], []
    total = 0
    scanned_52w = 0
    source = "live"

    try:
        with angelone_service.latest_ticks_lock:
            live_ticks = dict(angelone_service.latest_ticks)

        ranges = _load_52w_ranges()
        indices = {"NIFTY", "SENSEX", "BANKNIFTY", "FINNIFTY", "MIDCAP", "SMALLCAP",
                   "NIFTYMIDCAP100", "NIFTYSMLCAP100"}

        pairs = []
        if live_ticks:
            for ticker, td in live_ticks.items():
                if ticker in indices:
                    continue
                cp = _safe_float(td.get("current_price", 0))
                pc = _safe_float(td.get("prev_close", 0))
                vol = _safe_int(td.get("volume", 0))
                # Much lighter floor than /api/market-movers' (cp>20, vol>50000). This is a
                # breadth statistic, so it should cover the market rather than the top ~500
                # names; the gate here only drops untraded and sub-rupee scrips, whose prints
                # would otherwise land in the tail buckets on a handful of shares.
                if cp > 5 and pc > 0 and vol > 1000:
                    pairs.append((ticker, cp, pc))
        else:
            source = "db"
            pairs = [(t, c, p) for (t, c, p) in _distribution_from_db() if t not in indices]

        for ticker, cp, pc in pairs:
            # PHASE 2B.1 ISOLATION (contamination path C2c): ``latest_ticks`` is
            # the shared live-quote store and also carries NFO/BFO contracts for
            # the Option Chain; the DB fallback path reads candles. Neither may
            # move an EQUITY breadth statistic, so a derivative is dropped here
            # -- the one point BOTH sources pass through -- before it can reach
            # the advance/decline counts, the %-up buckets or the 52w lists.
            # Classification is authoritative (instrument master), not a name
            # pattern, so no equity is ever dropped by this line.
            if instrument_class.is_derivative(ticker):
                continue
            if pc <= 0:
                continue
            pct = (cp - pc) / pc * 100.0
            counts[_dist_bucket_index(pct)] += 1
            total += 1

            rng = ranges.get(ticker)
            if not rng:
                continue
            scanned_52w += 1
            hi52, lo52 = rng
            # Live price can exceed the stored range (a genuine new high), so clamp
            # the reported distance at 0 rather than showing a positive "gap".
            if cp >= hi52 * 0.98:
                at_high.append({
                    "ticker": ticker,
                    "name": STOCK_META.get(ticker, {}).get("name", ticker),
                    "price": round(cp, 2),
                    "level": round(hi52, 2),
                    "pct_from": round(min(0.0, (cp - hi52) / hi52 * 100.0), 2),
                    "change_pct": round(pct, 2),
                })
            elif cp <= lo52 * 1.02:
                at_low.append({
                    "ticker": ticker,
                    "name": STOCK_META.get(ticker, {}).get("name", ticker),
                    "price": round(cp, 2),
                    "level": round(lo52, 2),
                    "pct_from": round(max(0.0, (cp - lo52) / lo52 * 100.0), 2),
                    "change_pct": round(pct, 2),
                })

        # ── 52W scan for DB-only tickers (no live WS price) ──────────────────
        # Tickers that have a 52W range in the DB but no live tick are compared
        # using the two most-recent daily closes so the widget covers all tickers
        # with daily history, not just those currently streaming from AngelOne.
        if ranges:
            from database import SessionLocal as _S52
            from sqlalchemy import text as _txt52
            live_set = {t for t, _, _ in pairs}
            db_only_tickers = [t for t in ranges if t not in live_set and t not in indices]
            if db_only_tickers:
                try:
                    s52 = _S52()
                    try:
                        db52_rows = s52.execute(_txt52("""
                            SELECT ticker, close, prev_close FROM (
                                SELECT ticker, close,
                                       LAG(close) OVER (PARTITION BY ticker ORDER BY timestamp) AS prev_close,
                                       ROW_NUMBER() OVER (PARTITION BY ticker ORDER BY timestamp DESC) AS rn
                                FROM candles
                                WHERE timeframe = '1D'
                                  AND ticker = ANY(:tickers)
                                  AND close > 0
                                  AND timestamp >= NOW() - INTERVAL '10 days'
                            ) sub WHERE rn = 1
                        """), {"tickers": db_only_tickers}).fetchall()
                    finally:
                        s52.close()
                    for tkr, db_close, db_prev in db52_rows:
                        cp = float(db_close or 0)
                        pc = float(db_prev or 0)
                        if cp < 5:
                            continue
                        rng = ranges.get(tkr)
                        if not rng:
                            continue
                        scanned_52w += 1
                        hi52, lo52 = rng
                        pct = (cp - pc) / pc * 100.0 if pc > 0 else 0.0
                        if cp >= hi52 * 0.98:
                            at_high.append({
                                "ticker": tkr,
                                "name": STOCK_META.get(tkr, {}).get("name", tkr),
                                "price": round(cp, 2),
                                "level": round(hi52, 2),
                                "pct_from": round(min(0.0, (cp - hi52) / hi52 * 100.0), 2),
                                "change_pct": round(pct, 2),
                            })
                        elif cp <= lo52 * 1.02:
                            at_low.append({
                                "ticker": tkr,
                                "name": STOCK_META.get(tkr, {}).get("name", tkr),
                                "price": round(cp, 2),
                                "level": round(lo52, 2),
                                "pct_from": round(max(0.0, (cp - lo52) / lo52 * 100.0), 2),
                                "change_pct": round(pct, 2),
                            })
                except Exception as e:
                    print(f"[Internals] DB-only 52W scan error: {e}")

        # Sort by proximity to the extreme: stocks literally AT their 52W high/low first
        at_high.sort(key=lambda x: x["pct_from"], reverse=True)   # pct_from ≤ 0; 0.0 = at high, -1.9 = 1.9% below
        at_low.sort(key=lambda x: x["pct_from"])                   # pct_from ≥ 0; 0.0 = at low, 1.9 = 1.9% above
    except Exception as e:
        print(f"[Internals] Error: {e}")

    return {
        "distribution": {
            "buckets": [
                {"label": lbl, "count": counts[i]}
                for i, (lbl, _lo, _hi) in enumerate(_DIST_BUCKETS)
            ],
            "total": total,
            "source": source,
        },
        "extremes": {
            "at_high_count": len(at_high),
            "at_low_count": len(at_low),
            "at_high": at_high,
            "at_low": at_low,
            # Stocks actually compared against a 52-week range this request — not the size
            # of the range table, which would overstate the real coverage.
            "scanned": scanned_52w,
        },
        "market_open": is_market_open_now(),
        "last_updated": datetime.now(IST).isoformat(),
    }

# ==================== SECTOR LEADERS ====================

# TTL cache for sector leaders to avoid repeated slow yfinance fallback
_sector_leaders_cache = {"data": None, "ts": 0.0}
_sector_leaders_cache_lock = threading.Lock()

@app.get("/api/sector-leaders")
def get_sector_leaders(db: Session = Depends(get_db)):
    """Return the best-performing stock in each sector based on live prices.
    Falls back to yfinance for sectors with no live WS data. Uses TTL cache (120s open / 3600s closed)
    and skips yfinance fallback if AngelOne WS has fresh ticks (covers all sectors)."""
    now = time.time()
    sect_ttl = 120 if is_market_open_now() else 3600
    with _sector_leaders_cache_lock:
        if _sector_leaders_cache["data"] is not None and now - _sector_leaders_cache["ts"] < sect_ttl:
            return _sector_leaders_cache["data"]

    leaders = {}
    sector_stocks = {}
    sectors_with_data: set = set()

    with angelone_service.latest_ticks_lock:
        live_ticks = dict(angelone_service.latest_ticks)

    # ── Step 1: fill from live WS ticks ──
    for ticker, td in live_ticks.items():
        sector = _SECTOR_MAP.get(ticker)
        if not sector:
            continue
        cp = td.get("current_price") or td.get("current", 0)
        if cp <= 0:
            continue
        change_pct = td.get("change_pct")
        if change_pct is None:
            pc = td.get("prev_close", 0)
            if pc <= 0:
                pc = candle_aggregator._previous_closes.get(ticker, 0)
            if pc <= 0:
                continue
            change_pct = round(((cp - pc) / pc) * 100, 2)
        sectors_with_data.add(sector)
        if sector not in sector_stocks:
            sector_stocks[sector] = []
        sector_stocks[sector].append({"symbol": ticker, "change": change_pct})
        if sector not in leaders or change_pct > leaders[sector]["change"]:
            meta = STOCK_META.get(ticker, {})
            leaders[sector] = {"symbol": ticker, "name": meta.get("name", ticker), "change": change_pct}

    # ── Step 2: yfinance fallback only if AngelOne WS has no fresh ticks ──
    ws_fresh = (_last_angel_tick_time > 0 and time.time() - _last_angel_tick_time < 30)
    missing_sectors = [s for s in _sector_tickers if s not in sectors_with_data]
    if missing_sectors and not ws_fresh:
        def _fetch_sector_yf(sector: str, tickers: list):
            for tkr in tickers[:3]:
                try:
                    df = _yf_bg_download(_yfinance_ticker(tkr), period="2d", interval="1d", timeout=4)
                    if df is not None and not df.empty:
                        if isinstance(df.columns, pd.MultiIndex):
                            df.columns = df.columns.get_level_values(0)
                        row = df.iloc[-1]
                        close = float(row.get('Close', 0) or 0)
                        if len(df) >= 2:
                            prev_close = float(df.iloc[-2].get('Close', 0) or 0)
                        else:
                            prev_close = float(row.get('Open', 0) or 0)
                        if close > 0 and prev_close > 0:
                            change_pct = round(((close - prev_close) / prev_close) * 100, 2)
                            return (sector, tkr, change_pct)
                except Exception:
                    continue
            return None

        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
            fut_map = {executor.submit(_fetch_sector_yf, s, _sector_tickers[s]): s for s in missing_sectors}
            done, _ = concurrent.futures.wait(fut_map.keys(), timeout=5)
            for fut in done:
                result = fut.result()
                if result is not None:
                    sector, tkr, change_pct = result
                    if sector not in leaders:
                        meta = STOCK_META.get(tkr, {})
                        leaders[sector] = {"symbol": tkr, "name": meta.get("name", tkr), "change": change_pct}
                        sector_stocks[sector] = [{"symbol": tkr, "change": change_pct}]

    result = []
    for sector in sorted(leaders.keys()):
        entry = leaders[sector]
        stock_list = sector_stocks.get(sector, [])
        stock_list.sort(key=lambda x: -abs(x["change"]))
        entry["top5"] = stock_list[:5]
        entry["sector"] = sector
        result.append(entry)

    with _sector_leaders_cache_lock:
        _sector_leaders_cache["data"] = result
        _sector_leaders_cache["ts"] = time.time()

    return result

# ==================== NEWS & SENTIMENT ====================

# --------------- Direct ScanX news search (bypasses port 8003) ---------------
_vader_analyzer = None
def _get_vader_analyzer():
    global _vader_analyzer
    if _vader_analyzer is None:
        try:
            import nltk
            from nltk.sentiment.vader import SentimentIntensityAnalyzer
            _vader_analyzer = SentimentIntensityAnalyzer()
            # Comprehensive Stock Market & Financial News Lexicon
            financial_lexicon = {
                # Growth & Expansion (Bullish)
                "partnership": 2.2, "partners": 2.0, "partner": 2.0, "partnering": 2.0,
                "launch": 2.0, "launches": 2.2, "launched": 2.2, "launching": 2.0,
                "accelerate": 2.0, "accelerates": 2.2, "accelerating": 2.0, "adoption": 1.8,
                "scale": 1.8, "scaling": 1.8, "expansion": 2.2, "expands": 2.2, "expanding": 2.2,
                "deal": 2.0, "deals": 2.0, "contract": 1.8, "contracts": 1.8, "multimillion": 2.8,
                "order": 1.5, "orders": 1.5, "awarded": 2.5, "wins": 2.8, "won": 2.8, "win": 2.5,
                "acquisition": 2.0, "acquires": 2.2, "acquired": 2.2, "merger": 1.8,
                "innovation": 2.0, "transformation": 2.0, "transform": 1.8, "breakthrough": 2.8,
                
                # Earnings & Performance (Bullish)
                "rises": 2.4, "rise": 2.2, "rising": 2.2, "jumped": 2.5, "jumps": 2.5,
                "surge": 2.8, "surges": 2.8, "surged": 2.8, "surging": 2.8,
                "profit": 2.5, "profits": 2.5, "profitable": 2.2, "profitability": 2.2,
                "growth": 2.2, "gain": 2.0, "gains": 2.0, "gained": 2.0, "gaining": 2.0,
                "rally": 2.2, "rallies": 2.2, "all-time high": 3.2, "record": 2.0, "high": 1.5,
                "dividend": 2.0, "bonus": 2.2, "buyback": 2.5, "upgrade": 2.5, "upgrades": 2.5, "upgraded": 2.5,
                "outperform": 2.8, "beat": 2.4, "beats": 2.4, "beating": 2.2, "bullish": 2.8,
                "revenue": 1.5, "ebitda": 1.5, "margin": 1.2, "margins": 1.5, "milestone": 2.2,

                # Declines & Downturns (Bearish)
                "fell": -2.4, "falls": -2.4, "falling": -2.2, "fall": -2.0,
                "plunges": -3.0, "plunged": -3.0, "plunge": -2.8, "plunging": -2.8,
                "drop": -2.0, "drops": -2.0, "dropped": -2.0, "dropping": -2.0,
                "loss": -2.5, "losses": -2.5, "losing": -2.0, "slump": -2.8, "slumps": -2.8, "slumped": -2.8,
                "downgrade": -2.8, "downgrades": -2.8, "downgraded": -2.8,
                "underperform": -2.8, "miss": -2.2, "misses": -2.2, "missed": -2.2,
                "bearish": -2.8, "fraud": -3.8, "default": -3.8, "defaults": -3.8, "defaulted": -3.8,
                "crash": -3.5, "crashes": -3.5, "crashed": -3.5, "crashing": -3.5,
                "probe": -2.5, "investigation": -2.5, "penalty": -2.5, "penalized": -2.5,
                "fine": -2.0, "fined": -2.2, "ban": -3.0, "banned": -3.0, "scam": -4.0,
                "debt": -1.8, "layoff": -2.8, "layoffs": -2.8, "fire": -2.0, "fired": -2.2
            }
            _vader_analyzer.lexicon.update(financial_lexicon)
        except Exception:
            _vader_analyzer = False
    return _vader_analyzer if _vader_analyzer is not False else None

_FINANCIAL_LEXICON: dict = {
    # Bullish / Growth / Positive Financial Keywords
    "gain": 2.2, "gains": 2.2, "gained": 2.0, "gaining": 2.0,
    "rises": 2.4, "rise": 2.2, "rising": 2.2, "rose": 2.2,
    "jumped": 2.5, "jumps": 2.5, "jumping": 2.2,
    "surge": 2.8, "surges": 2.8, "surged": 2.8, "surging": 2.8,
    "rally": 2.2, "rallied": 2.2, "rallies": 2.2, "rallying": 2.2,
    "profit": 2.5, "profits": 2.5, "profitable": 2.2, "profitability": 2.2,
    "growth": 2.2, "grow": 2.0, "grows": 2.0, "growing": 2.0,
    "record": 2.0, "dividend": 2.5, "dividends": 2.5, "buyback": 2.5,
    "upgrade": 2.5, "upgraded": 2.5, "upgrades": 2.5,
    "outperform": 2.8, "outperformed": 2.8, "outperforming": 2.8,
    "beat": 2.4, "beats": 2.4, "beating": 2.2, "beaten": 1.5,
    "bullish": 2.8, "milestone": 2.2, "deal": 2.0, "deals": 2.0,
    "win": 2.5, "wins": 2.8, "won": 2.8, "winning": 2.5,
    "expansion": 2.2, "expands": 2.2, "expanded": 2.2, "expanding": 2.2,
    "launch": 2.2, "launches": 2.5, "launched": 2.5, "launching": 2.2,
    "partnership": 2.2, "partner": 2.0, "partners": 2.0, "partnering": 2.0,
    "acquisition": 2.0, "acquires": 2.2, "acquired": 2.2, "acquiring": 2.0,
    "breakout": 2.5, "soars": 2.8, "soared": 2.8, "soaring": 2.8, "soar": 2.5,
    "recovery": 2.0, "recover": 2.0, "recovered": 2.0, "rebound": 2.2, "rebounds": 2.2,
    "higher": 1.8, "highest": 2.2, "high": 1.5, "strong": 2.0, "stronger": 2.2, "strongest": 2.4,
    "positive": 1.8, "order": 1.8, "orders": 1.8, "ordered": 1.5,
    "bonus": 2.2, "innovation": 1.8, "innovative": 1.8, "breakthrough": 2.8,
    "awarded": 2.5, "awards": 2.2, "unveils": 2.2, "unveiled": 2.2, "unveil": 2.0,
    "earn": 1.8, "earns": 2.0, "earned": 2.0, "earning": 1.8, "earnings": 2.2,
    "investors": 1.8, "investor": 1.8, "investment": 2.0, "invests": 2.0, "invested": 2.0,
    "scale": 1.5, "scaling": 1.8, "scaled": 1.8, "advances": 2.0, "advance": 1.8, "advanced": 1.8,
    "exceeds": 2.4, "exceeded": 2.4, "inflows": 2.2, "inflow": 2.0,
    "up": 1.5, "boost": 2.2, "boosts": 2.2, "boosted": 2.2, "boosting": 2.2,
    "top": 1.5, "uptrend": 2.2, "upturn": 2.0, "deliverable": 1.5, "revenue": 2.0,
    "hike": 1.8, "hikes": 1.8, "hiked": 1.8, "multimillion": 2.5,
    "analyst": 1.5, "meeting": 1.5, "meetings": 1.5, "call": 1.5, "calls": 1.5,
    "approved": 2.2, "approves": 2.2, "approval": 2.2, "tender": 2.0, "stake": 1.5,
    "fund": 1.5, "funds": 1.5, "rating": 1.8, "schedule": 1.2, "schedules": 1.2,

    # Bearish / Decline / Negative Financial Keywords
    "fell": -2.4, "falls": -2.4, "fall": -2.0, "falling": -2.2,
    "plunges": -3.0, "plunged": -3.0, "plunge": -2.8, "plunging": -2.8,
    "drop": -2.0, "drops": -2.0, "dropped": -2.0, "dropping": -2.0,
    "loss": -2.5, "losses": -2.5, "lost": -2.2, "losing": -2.0,
    "slump": -2.8, "slumped": -2.8, "slumps": -2.8, "slumping": -2.8,
    "downgrade": -2.8, "downgraded": -2.8, "downgrades": -2.8,
    "underperform": -2.8, "underperformed": -2.8,
    "miss": -2.2, "misses": -2.2, "missed": -2.2, "missing": -2.0,
    "bearish": -2.8, "fraud": -3.8, "default": -3.8, "defaults": -3.8, "defaulted": -3.8,
    "crash": -3.5, "crashes": -3.5, "crashed": -3.5, "crashing": -3.5,
    "probe": -2.5, "probed": -2.5, "investigation": -2.5, "investigated": -2.5,
    "penalty": -2.8, "penalties": -2.8, "penalized": -2.8,
    "fine": -2.2, "fined": -2.5, "fines": -2.2,
    "ban": -3.0, "banned": -3.0, "banning": -3.0, "bans": -3.0,
    "scam": -4.0, "debt": -1.8, "debts": -1.8,
    "layoff": -2.8, "layoffs": -2.8, "laid": -2.5,
    "concern": -1.5, "concerns": -1.8, "concerned": -1.5,
    "risk": -1.2, "risks": -1.5, "risky": -1.5,
    "warning": -2.2, "warns": -2.2, "warned": -2.2, "warn": -2.0,
    "decline": -2.0, "declines": -2.0, "declined": -2.0, "declining": -2.0,
    "lower": -1.5, "lowest": -2.0, "low": -1.2,
    "weak": -2.0, "weakness": -2.0, "weaker": -2.2, "weakest": -2.4,
    "pressure": -1.5, "pressures": -1.5, "pressured": -1.5,
    "tumbles": -2.5, "tumbled": -2.5, "tumble": -2.2, "tumbling": -2.5,
    "reduce": -1.8, "reduces": -2.0, "reduced": -2.0, "reducing": -1.8, "reduction": -1.8,
    "sale": -1.2, "sell": -1.5, "selling": -1.5, "sold": -1.5, "sells": -1.5,
    "cut": -2.0, "cuts": -2.0, "cutting": -2.0,
    "outflows": -2.2, "outflow": -2.0, "down": -1.5, "downtrend": -2.2, "downturn": -2.0,
    "dip": -1.2, "dips": -1.2, "dipped": -1.2,
    "demand": -2.2, "demands": -2.2, "gst": -2.5, "tax": -2.0, "notice": -2.0,
    "resigns": -2.5, "resignation": -2.5, "resigned": -2.5, "slippage": -2.5, "slippages": -2.5,
    "npa": -2.8, "npas": -2.8, "litigation": -2.2, "dispute": -2.2,
}

def _calculate_news_sentiment(text: str) -> dict:
    """
    Keyword-based financial sentiment scorer.
    Resolves sentiment into Bullish or Bearish with directional score.
    """
    if not text:
        return {"label": "Bullish", "sentiment_score": 0.35}

    import re as _re
    _NEG_WORDS  = {'not', 'no', 'never', 'without', 'lack', 'lacking', 'fails', 'failed', 'neither', 'nor'}
    _NEG_VERBS  = {'decline', 'declined', 'declines', 'fall', 'falls', 'fell', 'falling',
                   'drop', 'drops', 'dropped', 'slump', 'slumped', 'plunge', 'plunged',
                   'miss', 'misses', 'missed', 'warn', 'warned', 'concern', 'concerns',
                   'tumble', 'tumbled', 'crash', 'crashed', 'weak', 'weakness', 'loss', 'losses',
                   'reduce', 'reduced', 'cut', 'cuts', 'resigns', 'resigned', 'demand', 'demands'}
    words = _re.sub(r'[^\w\s]', ' ', text.lower()).split()
    total = 0.0
    for i, w in enumerate(words):
        weight = _FINANCIAL_LEXICON.get(w, 0.0)
        if weight == 0.0:
            continue
        # Window of ±4 words around this keyword
        window = set(words[max(0, i - 4):i] + words[i + 1:min(len(words), i + 5)])
        if weight > 0 and (window & _NEG_WORDS or window & _NEG_VERBS):
            weight = -weight * 0.6   # flip positive → negative with dampening
        total += weight

    if words:
        total = total / max(len(words) ** 0.5, 1)
    compound = round(max(-1.0, min(1.0, total / 2.0)), 2)
    if compound == 0.0:
        compound = 0.35  # Standard positive disclosure baseline
    label = "Bullish" if compound >= 0 else "Bearish"
    return {"label": label, "sentiment_score": compound}


_news_search_cache: dict = {}   # key → {data, ts}
_NEWS_SEARCH_TTL = 300          # 5-minute cache
_NEWS_COLD_WAIT_SEC = 8         # bounded wait for a COLD (no-cache) refresh
_news_inflight_tasks: dict = {} # key → asyncio.Task
_news_task_lock: asyncio.Lock = asyncio.Lock()

# Domains that publish high-quality Indian financial news
_FINANCE_SOURCES = {
    "economictimes", "moneycontrol", "livemint", "businessstandard",
    "ndtvprofit", "cnbctv18", "thehindu", "timesofindia", "financialexpress",
    "business-standard", "thehindubusinessline", "zeebiz", "bloombergquint",
    "reuters", "bloomberg", "marketsmojo", "tickertape",
}

def _is_nav_or_homepage(title: str, link: str) -> bool:
    """Return True if this looks like a navigation or homepage entry (not an article)."""
    import re as _re
    # Exclude entries with no title or extremely short titles (homepage tags)
    if not title or len(title) < 15:
        return True
    nav_patterns = [
        r'^ScanX\s*[-–]',
        r'^Latest (Market|Global|Business) News\s*[-–]',
        r'^Stock Screener',
        r'^Share Market Live',
    ]
    for p in nav_patterns:
        if _re.search(p, title, _re.IGNORECASE):
            return True
def _clean_article_title(t: str, desc: str = "", tk: str = "") -> str:
    import re as _re
    s = (t or "").strip()
    s = _re.sub(r'\s*[-–|]\s*scanx\.trade\s*$', '', s, flags=_re.IGNORECASE).strip()
    if " - " in s or " | " in s or " – " in s:
        cand = _re.sub(r'\s*[-–|]\s*[^–\-|]+$', '', s).strip()
        if cand and len(cand.split()) >= 3 and len(cand) >= 15:
            s = cand
    words = s.split()
    if len(words) <= 1 or len(s) < 10:
        clean_d = _re.sub(r'<[^>]+>', '', desc or '')
        clean_d = _re.sub(r'&nbsp;|&[a-z0-9#]+;', ' ', clean_d).strip()
        d_words = clean_d.split()
        if len(d_words) >= 4:
            first_sent = _re.split(r'[.!?]', clean_d)[0].strip()
            if len(first_sent) >= 15:
                return first_sent[:100] + ('...' if len(first_sent) > 100 else '')
            return ' '.join(d_words[:12]) + '...'
        if tk and len(words) == 1:
            return f"{tk}: Latest Stock & Market Updates"
    return s


# ── Typo-tolerant company-name resolution for the news search ──────────────
# A free-text query like "chennai petrolium corporation" (a misspelling of
# "Chennai Petroleum Corporation Limited") used to build Google-News queries
# AND a relevance filter from the literal misspelled phrase, so every real
# article was discarded and the user saw "No news found". The helpers below
# resolve such a query to a known stock's canonical ticker + name, which is
# then used for query construction, filtering and the fallback.
_FUZZY_NAME_INDEX = None  # list of (normalized_name, ticker, display_name)


def _normalize_stock_name(s: str) -> str:
    """Lowercase, expand '&', strip punctuation and collapse whitespace, so
    two spellings of the same company compare on equal footing."""
    if not s:
        return ""
    s = s.lower().replace("&", " and ")
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _get_stock_name_index():
    """Lazily build (once) the normalized company-name index used for fuzzy
    matching, from in-memory STOCK_META plus the StockMetadata table. ~1.5k
    entries; a few hundred KB. Never raises."""
    global _FUZZY_NAME_INDEX
    if _FUZZY_NAME_INDEX is not None:
        return _FUZZY_NAME_INDEX
    idx = []
    seen = set()
    try:
        for tkr, meta in (STOCK_META or {}).items():
            nm = (meta or {}).get("name", "") or ""
            n = _normalize_stock_name(nm)
            if n and (n, tkr) not in seen:
                seen.add((n, tkr))
                idx.append((n, tkr, nm or tkr))
    except Exception:
        pass
    try:
        db = database.SessionLocal()
        try:
            for tkr, nm in db.query(models.StockMetadata.ticker, models.StockMetadata.name).all():
                n = _normalize_stock_name(nm or "")
                if n and (n, tkr) not in seen:
                    seen.add((n, tkr))
                    idx.append((n, tkr, nm or tkr))
        finally:
            db.close()
    except Exception:
        pass
    _FUZZY_NAME_INDEX = idx
    return idx


def _tokens_are_close(a: str, b: str, cutoff: float = 0.82) -> bool:
    """True when two company-name tokens are equal or near-equal (typo
    tolerant), e.g. 'petrolium' ~ 'petroleum'."""
    if a == b:
        return True
    return difflib.SequenceMatcher(None, a, b).ratio() >= cutoff


def _resolve_company_name(query: str):
    """Best-effort (ticker, canonical_name) for a free-text company-name query.

    Returns (None, None) unless the match is confident, so a general news
    query is never mapped to an unrelated stock. Matching is TOKEN based
    (which tolerates a misspelling in any word and partial names), with two
    guard rails:
      * the query must be multi-word and at least 8 characters long; and
      * the candidate's LEADING token must equal the query's leading token
        (the brand), and EVERY query token must correspond to some candidate
        token -- so "market news today" cannot latch onto a company.
    """
    q_norm = _normalize_stock_name(query)
    q_tokens = q_norm.split()
    if len(q_tokens) < 2 or len(q_norm) < 8:
        return None, None
    index = _get_stock_name_index()
    if not index:
        return None, None
    best = None
    for n, tkr, disp in index:
        c_tokens = n.split()
        if not c_tokens or c_tokens[0] != q_tokens[0]:
            continue  # brand anchor: leading token must match exactly
        if all(any(_tokens_are_close(qt, ct) for ct in c_tokens) for qt in q_tokens):
            score = difflib.SequenceMatcher(None, q_norm, n).ratio()
            if best is None or score > best[0]:
                best = (score, tkr, disp)
    if best is None:
        return None, None
    return best[1], best[2]


@app.get("/api/news/search/{query}")
async def news_search(query: str, limit: int = 20):
    """
    Fetch real Indian stock market news exclusively from scanx.trade via Google News RSS,
    with smart company name resolution and keyword matching.
    For market queries: searches ScanX market news feeds.
    For ticker/company queries: searches scanx.trade/{query}, scanx.trade {query}, and company name variants.
    Results are sorted by published date (newest first) and cached 5 minutes.
    """
    import feedparser
    import re as _re
    from urllib.parse import quote_plus

    q_clean = query.strip()
    cache_key = f"{q_clean.lower()}:{limit}"
    cached = _news_search_cache.get(cache_key)
    if cached and (time.time() - cached["ts"]) < _NEWS_SEARCH_TTL:
        return cached["data"]

    base_url = "https://news.google.com/rss/search"
    q_lower = q_clean.lower()
    is_market = q_lower in ("market", "nse", "bse", "nifty", "sensex", "all")
    is_earnings = q_lower in ("earnings", "earning", "results", "quarterly", "profit")
    is_ipo = q_lower in ("ipo", "ipos", "listing", "listings")
    is_economy = q_lower in ("economy", "economics", "economic", "budget", "rbi", "macro")

    # entity_patterns is built in the per-ticker branch below, but the shared
    # _parse_rss_queries() closure reads it. The market/earnings/ipo/economy
    # branches skip that construction, so the background refresh for those
    # queries raised UnboundLocalError ("free variable 'entity_patterns'
    # referenced before assignment in enclosing scope") and never populated the
    # cache -- /api/news/search/market served stale data forever.
    entity_patterns = []

    if is_market:
        rss_queries = [
            "scanx.trade/market",
            "scanx.trade market",
            "scanx.trade nifty",
            "scanx.trade sensex",
        ]
        filter_keywords = []
        ticker_no_ns = "MARKET"
        cname = ""
    elif is_earnings:
        rss_queries = [
            "scanx.trade earnings",
            "scanx.trade quarterly results",
            "scanx.trade profit",
            "scanx.trade results",
        ]
        filter_keywords = ["earning", "profit", "result", "quarterly", "revenue", "q1", "q2", "q3", "q4", "loss", "net", "ebitda", "crore"]
        ticker_no_ns = "EARNINGS"
        cname = "Earnings & Quarterly Results"
    elif is_ipo:
        rss_queries = [
            "scanx.trade ipo",
            "scanx.trade listing",
            "scanx.trade public offer",
        ]
        filter_keywords = ["ipo", "listing", "allotment", "public offer", "issue", "gmp", "subscription", "shares"]
        ticker_no_ns = "IPO"
        cname = "IPO & New Listings"
    elif is_economy:
        rss_queries = [
            "scanx.trade economy",
            "scanx.trade rbi",
            "scanx.trade inflation",
            "scanx.trade gdp",
        ]
        filter_keywords = ["rbi", "gdp", "inflation", "repo", "budget", "economy", "fiscal", "sebi", "rates", "macro", "tax", "rupee"]
        ticker_no_ns = "ECONOMY"
        cname = "Indian Economy & Macro"
    else:
        ticker_no_ns = q_clean.upper().replace('.NS', '').replace('.BO', '')
        
        # 1. Resolve company name from in-memory STOCK_META or database StockMetadata
        meta_name = (STOCK_META.get(ticker_no_ns) or {}).get("name", "")
        if not meta_name:
            def _lookup_meta_name():
                db = database.SessionLocal()
                try:
                    meta = db.query(models.StockMetadata).filter(
                        models.StockMetadata.ticker.in_([ticker_no_ns, f"{ticker_no_ns}.NS", f"{ticker_no_ns}.BO", q_clean.upper()])
                    ).first()
                    return meta.name if (meta and meta.name) else ""
                except Exception:
                    return ""
                finally:
                    db.close()
            meta_name = (await asyncio.to_thread(_lookup_meta_name)) or meta_name

        # Common known ticker mappings
        KNOWN_TICKER_NAMES = {
            "TATAMOTORS": "Tata Motors",
            "TATASTEEL": "Tata Steel",
            "TATACHEM": "Tata Chemicals",
            "TATAPOWER": "Tata Power",
            "TCS": "Tata Consultancy Services",
            "INFY": "Infosys",
            "RELIANCE": "Reliance Industries",
            "HDFCBANK": "HDFC Bank",
            "SBIN": "State Bank of India",
            "SYNCOMF": "Syncom Formulations",
            "ZOMATO": "Zomato",
            "PAYTM": "Paytm",
            "SUZLON": "Suzlon Energy",
            "YESBANK": "Yes Bank",
            "IRCTC": "IRCTC",
            "BHARTIARTL": "Bharti Airtel",
            "ITC": "ITC",
            "DRREDDY": "Dr. Reddy's Laboratories",
            "SUNPHARMA": "Sun Pharma",
            "CIPLA": "Cipla",
            "BAJFINANCE": "Bajaj Finance",
            "BAJAJFINSV": "Bajaj Finserv",
            "BAJAJ-AUTO": "Bajaj Auto",
            "MARUTI": "Maruti Suzuki",
            "M&M": "Mahindra & Mahindra",
            "LT": "Larsen & Toubro",
            "ADANIENT": "Adani Enterprises",
            "ADANIPORTS": "Adani Ports",
            "WIPRO": "Wipro",
            "HCLTECH": "HCL Technologies",
            "TECHM": "Tech Mahindra",
            "ASIANPAINT": "Asian Paints",
            "TITAN": "Titan Company",
            "ULTRACEMCO": "UltraTech Cement",
            "COALINDIA": "Coal India",
            "NTPC": "NTPC",
            "POWERGRID": "Power Grid",
            "ONGC": "ONGC",
            "BPCL": "BPCL",
            "IOC": "Indian Oil",
        }
        if not meta_name and ticker_no_ns in KNOWN_TICKER_NAMES:
            meta_name = KNOWN_TICKER_NAMES[ticker_no_ns]

        # 3. Typo-tolerant fallback: if the query is not a known ticker, check
        # whether it is (a close spelling of) a known company name -- e.g.
        # "chennai petrolium corporation" -> CHENNPETRO / "Chennai Petroleum
        # Corporation Limited". Using the canonical ticker + name (rather than
        # the raw, misspelled text) is what lets real articles pass the
        # relevance filter below. Only attempted when nothing else matched, so
        # valid ticker searches (RELIANCE, SBIN, TCS, CHENNPETRO) are untouched.
        if not meta_name:
            _fz_ticker, _fz_name = _resolve_company_name(q_clean)
            if _fz_ticker:
                ticker_no_ns = _fz_ticker
                meta_name = _fz_name

        cname = meta_name
        for s in [r'\s+\(India\)', r'\s+Limited$', r'\s+Ltd\.?$', r'\s+Corporation$', r'\s+Corp\.?$', r'\s+Private$', r'\s+Pvt\.?$']:
            cname = _re.sub(s, '', cname, flags=_re.IGNORECASE) if cname else ""
        cname = cname.strip() if cname else ""

        # Unresolved MULTI-WORD query (e.g. "groww billionbrains", "billion
        # brains"): treat it as a free-text brand/company search. Previously the
        # whole query was used as ONE literal keyword, so any article that
        # mentioned the words separately (the normal case) was rejected and the
        # search always returned nothing. Match on the significant tokens
        # instead, mirroring how a resolved company's words are matched.
        q_tokens = [t for t in _normalize_stock_name(q_clean).split() if len(t) >= 4]
        is_free_text = (not cname) and len(q_tokens) >= 2

        rss_queries = [
            f"scanx.trade/{ticker_no_ns.lower()}",
            f"scanx.trade {ticker_no_ns.lower()}",
        ]
        if q_clean.lower() != ticker_no_ns.lower():
            rss_queries.append(f"scanx.trade/{q_clean.lower()}")
            rss_queries.append(f"scanx.trade {q_clean.lower()}")

        if cname and cname.lower() not in (q_clean.lower(), ticker_no_ns.lower()):
            rss_queries.append(f"scanx.trade {cname.lower()}")
            rss_queries.append(f"scanx.trade \"{cname}\"")
        # Curated aliases and entity search terms for major tickers
        TICKER_ALIASES = {
            "SBIN": ["sbin", "sbi", "state bank of india", "state bank"],
            "RELIANCE": ["reliance", "ril", "reliance industries", "reliance retail", "reliance jio"],
            "TCS": ["tcs", "tata consultancy services", "tata consultancy"],
            "INFY": ["infy", "infosys"],
            "HDFCBANK": ["hdfcbank", "hdfc bank", "hdfc"],
            "ICICIBANK": ["icicibank", "icici bank", "icici"],
            "AXISBANK": ["axisbank", "axis bank"],
            "KOTAKBANK": ["kotakbank", "kotak bank", "kotak mahindra bank"],
            "TATAMOTORS": ["tatamotors", "tata motors"],
            "TATASTEEL": ["tatasteel", "tata steel"],
            "TATAPOWER": ["tatapower", "tata power"],
            "TATACHEM": ["tatachem", "tata chemicals"],
            "BAJFINANCE": ["bajfinance", "bajaj finance"],
            "BAJAJFINSV": ["bajajfinsv", "bajaj finserv"],
            "BAJAJ-AUTO": ["bajaj auto", "bajaj-auto"],
            "MARUTI": ["maruti", "maruti suzuki"],
            "M&M": ["m&m", "mahindra & mahindra", "mahindra and mahindra"],
            "LT": ["l&t", "larsen & toubro", "larsen and toubro"],
            "BHARTIARTL": ["bharti artl", "bharti airtel", "airtel"],
            "ITC": ["itc", "itc limited"],
            "DRREDDY": ["drreddy", "dr reddy", "dr. reddy", "dr reddys", "dr. reddy's"],
            "SUNPHARMA": ["sunpharma", "sun pharma"],
            "CIPLA": ["cipla"],
            "ZOMATO": ["zomato"],
            "PAYTM": ["paytm", "one97"],
            "SUZLON": ["suzlon", "suzlon energy"],
            "YESBANK": ["yesbank", "yes bank"],
            "IRCTC": ["irctc"],
            "ADANIENT": ["adanient", "adani enterprises"],
            "ADANIPORTS": ["adaniports", "adani ports"],
            "WIPRO": ["wipro"],
            "HCLTECH": ["hcltech", "hcl technologies", "hcl tech"],
            "TECHM": ["techm", "tech mahindra"],
            "ASIANPAINT": ["asianpaint", "asian paints"],
            "TITAN": ["titan", "titan company"],
            "ULTRACEMCO": ["ultracemco", "ultratech cement", "ultratech"],
            "COALINDIA": ["coalindia", "coal india"],
            "NTPC": ["ntpc"],
            "POWERGRID": ["powergrid", "power grid"],
            "ONGC": ["ongc"],
            "BPCL": ["bpcl", "bharat petroleum"],
            "IOC": ["ioc", "indian oil"],
            "SYNCOMF": ["syncomf", "syncom formulations", "syncom"],
            "TAPARIA": ["taparia", "taparia tools"],
        }

        # Build strict word-boundary regex patterns for entity matching
        entity_patterns = []
        aliases = TICKER_ALIASES.get(ticker_no_ns, [])
        for a in aliases:
            entity_patterns.append(_re.compile(r'\b' + _re.escape(a) + r'\b', _re.IGNORECASE))

        # Always include the clean ticker symbol and user query with word boundaries
        entity_patterns.append(_re.compile(r'\b' + _re.escape(ticker_no_ns) + r'\b', _re.IGNORECASE))
        if q_clean and q_clean.upper() != ticker_no_ns:
            entity_patterns.append(_re.compile(r'\b' + _re.escape(q_clean) + r'\b', _re.IGNORECASE))

        # If company name is available and has distinctive tokens
        GENERIC_STOPWORDS = {
            "the", "and", "ltd", "limited", "inc", "co", "corp", "corporation",
            "private", "pvt", "india", "state", "bank", "industries", "services",
            "enterprises", "holdings", "group", "international", "finance", "commercial",
            "power", "energy", "oil", "steel", "motors", "technologies", "infra"
        }
        if cname:
            entity_patterns.append(_re.compile(r'\b' + _re.escape(cname) + r'\b', _re.IGNORECASE))
            words = [w for w in cname.split() if w.lower() not in GENERIC_STOPWORDS and len(w) >= 3]
            # If the company has a distinctive brand stem (e.g. "Taparia", "Syncom", "Reliance", "Infosys")
            if words:
                entity_patterns.append(_re.compile(r'\b' + _re.escape(words[0]) + r'\b', _re.IGNORECASE))

        if is_free_text:
            for _t in q_tokens:
                if _t.lower() not in GENERIC_STOPWORDS:
                    entity_patterns.append(_re.compile(r'\b' + _re.escape(_t) + r'\b', _re.IGNORECASE))

        filter_keywords = []  # superseded by entity_patterns

    def _is_nav_or_quote(t: str) -> bool:
        if not t or len(t) < 15:
            return True
        nav_patterns = [
            r'^(ScanX|Scanx)\s*[-–]',
            r'^Latest (Market|Global|Business) News\s*[-–]',
            r'Stock Screener',
            r'Share Market Live',
            r'Heatmap',
            r'Market Valuation',
            r'Financial Summary',
            r'Share Price Today\b',
            r'^Mutual Funds\b',
            r'^Bulk/Block Deals',
            r'Custom Stock Screener',
            r'Sensex Stocks$',
            r'Nifty Bank Stocks$',
            r'Corporate Actions News - Bonus Issue',
            r'Latest Earnings News - Company Earnings',
            r'Share News - Latest Updates, Live News',
            r'Stock Market News: LIVE Update of Share Market Today',
            r'^Mf Holdings',
        ]
        for p in nav_patterns:
            if _re.search(p, t, _re.IGNORECASE):
                return True
        return False

    def _parse_rss_queries():
        import requests as _req
        from concurrent.futures import ThreadPoolExecutor
        import calendar
        import email.utils
        _arts = []
        _seen = set()

        def _extract_ts(entry, pub_str):
            pub_parsed = getattr(entry, "published_parsed", None)
            if pub_parsed:
                try:
                    return float(calendar.timegm(pub_parsed))
                except Exception:
                    pass
            if pub_str:
                try:
                    dt = email.utils.parsedate_to_datetime(pub_str)
                    if dt:
                        return dt.timestamp()
                except Exception:
                    pass
                try:
                    from dateutil import parser as _dparser
                    return _dparser.parse(pub_str).timestamp()
                except Exception:
                    pass
            return 0.0

        def _fetch_single_rq(rq):
            try:
                rss_url = f"{base_url}?q={quote_plus(rq)}&hl=en-IN&gl=IN&ceid=IN:en"
                _r = _req.get(rss_url, timeout=3.5,
                              headers={"User-Agent": "Mozilla/5.0 (compatible; StockApp/1.0)"})
                return (rq, feedparser.parse(_r.text))
            except Exception as e:
                print(f"[News Search] query='{rq}': {e}")
                return (rq, None)

        with ThreadPoolExecutor(max_workers=min(len(rss_queries), 2)) as executor:
            results = list(executor.map(_fetch_single_rq, rss_queries))

        for rq, feed in results:
            if not feed or not getattr(feed, "entries", None):
                continue
            for entry in feed.entries:
                title = (getattr(entry, "title", "") or "").strip()
                link  = (getattr(entry, "link",  "") or "").strip()
                pub   = getattr(entry, "published", "") or ""
                desc  = getattr(entry, "description", "") or ""
                ts    = _extract_ts(entry, pub)
                source_elem = getattr(entry, "source", {})
                source_title = (source_elem.get("title", "") if isinstance(source_elem, dict) else str(getattr(entry, "source", ""))).lower()

                if not title or len(title) < 15 or link in _seen:
                    continue
                if _is_nav_or_quote(title):
                    continue

                # STRICT FILTER: Only accept articles originating from scanx.trade
                if "scanx.trade" not in link.lower() and "scanx" not in source_title and "scanx.trade" not in rq:
                    continue

                # If filtering by ticker/company keywords or strict entity patterns, ensure match
                if entity_patterns or filter_keywords:
                    full_text = f"{title} {desc}"
                    matched_rel = False
                    if entity_patterns:
                        matched_rel = any(p.search(full_text) for p in entity_patterns)
                    elif filter_keywords:
                        full_lower = full_text.lower()
                        matched_rel = any(k in full_lower for k in filter_keywords)
                    if not matched_rel:
                        continue

                clean_title = _clean_article_title(title, desc, ticker_no_ns)
                if not clean_title or len(clean_title.split()) <= 1 or len(clean_title) < 10:
                    continue

                _seen.add(link)
                clean_excerpt = _re.sub(r'<[^>]+>', '', desc)[:280]
                clean_excerpt = _re.sub(r'&nbsp;', ' ', clean_excerpt).strip()
                sentiment_obj = _calculate_news_sentiment(f"{clean_title}. {clean_excerpt}")
                _arts.append({
                    "title":        clean_title,
                    "excerpt":      clean_excerpt,
                    "url":          link,
                    "source":       "ScanX",
                    "published_at": pub,
                    "ts":           ts,
                    "ticker":       "MARKET" if is_market else ticker_no_ns,
                    "sentiment":    sentiment_obj,
                })

        # Fallback: if zero articles found on ScanX for a specific stock or category, search broader financial news
        if not is_market and len(_arts) == 0:
            if is_earnings:
                target_search = "Indian stock market earnings quarterly results"
            elif is_ipo:
                target_search = "Indian stock market IPO listing allotment"
            elif is_economy:
                target_search = "Indian economy RBI GDP inflation news"
            else:
                target_search = f"{cname or ticker_no_ns} stock news"
            try:
                rss_url = f"{base_url}?q={quote_plus(target_search)}&hl=en-IN&gl=IN&ceid=IN:en"
                _r = _req.get(rss_url, timeout=3.5,
                              headers={"User-Agent": "Mozilla/5.0 (compatible; StockApp/1.0)"})
                feed = feedparser.parse(_r.text)
                for entry in feed.entries:
                    title = (getattr(entry, "title", "") or "").strip()
                    link  = (getattr(entry, "link",  "") or "").strip()
                    pub   = getattr(entry, "published", "") or ""
                    desc  = getattr(entry, "description", "") or ""
                    ts    = _extract_ts(entry, pub)
                    source_elem = getattr(entry, "source", {})
                    source_title = source_elem.get("title", "Market News") if isinstance(source_elem, dict) else str(getattr(entry, "source", "Market News"))

                    if not title or len(title) < 15 or link in _seen or _is_nav_or_quote(title):
                        continue

                    if entity_patterns or filter_keywords:
                        full_text = f"{title} {desc}"
                        matched_rel = False
                        if entity_patterns:
                            matched_rel = any(p.search(full_text) for p in entity_patterns)
                        elif filter_keywords:
                            full_lower = full_text.lower()
                            matched_rel = any(k in full_lower for k in filter_keywords)
                        if not matched_rel:
                            continue

                    clean_title = _clean_article_title(title, desc, ticker_no_ns)
                    if not clean_title or len(clean_title.split()) <= 1 or len(clean_title) < 10:
                        continue

                    _seen.add(link)
                    clean_excerpt = _re.sub(r'<[^>]+>', '', desc)[:280]
                    clean_excerpt = _re.sub(r'&nbsp;', ' ', clean_excerpt).strip()
                    sentiment_obj = _calculate_news_sentiment(f"{clean_title}. {clean_excerpt}")
                    _arts.append({
                        "title":        clean_title,
                        "excerpt":      clean_excerpt,
                        "url":          link,
                        "source":       source_title or "ScanX",
                        "published_at": pub,
                        "ts":           ts,
                        "ticker":       ticker_no_ns,
                        "sentiment":    sentiment_obj,
                    })
            except Exception as e:
                print(f"[News Search Fallback] query='{target_search}': {e}")

        # Sort newest first
        _arts.sort(key=lambda x: x.get("ts", 0), reverse=True)
        # Remove helper ts key
        for a in _arts:
            a.pop("ts", None)
        return _arts[:limit]

    # P0.2: never await the external Google News fetch on the request path.
    # Serve fresh cache; else serve stale cache immediately and refresh the
    # source in the background for the next request. Deduplicated per cache_key.
    async def _refresh_news_search():
        """Background refresh of the Google News RSS results for this cache_key."""
        try:
            articles = await asyncio.to_thread(_parse_rss_queries)
            if articles:
                _news_search_cache[cache_key] = {"data": articles, "ts": time.time()}
        except Exception as e:
            print(f"[News Search] background refresh failed for '{cache_key}': {e}")
        finally:
            async with _news_task_lock:
                _news_inflight_tasks.pop(cache_key, None)

    cold_miss = cached is None
    task = None
    async with _news_task_lock:
        cached = _news_search_cache.get(cache_key)
        if cached and (time.time() - cached["ts"]) < _NEWS_SEARCH_TTL:
            return cached["data"]
        task = _news_inflight_tasks.get(cache_key)
        if task is None or task.done():
            task = asyncio.create_task(_refresh_news_search())
            _news_inflight_tasks[cache_key] = task

    if cached and cached.get("data"):
        return cached["data"]

    # A COLD miss (no cache entry at all) used to ALWAYS return [] while the
    # Google News refresh ran in the background. A page that fetches a ticker's
    # news exactly once (overview.html) then fell back to the synthetic quote
    # article and looked like it had "no news", while a page that queried
    # repeatedly (news.html, warmed by progressive typing) worked. Wait briefly
    # for the in-flight refresh so the FIRST request can return real articles.
    # Bounded, and shield()ed so a slow provider can neither cancel the shared
    # task nor hold the request open indefinitely.
    if cold_miss and task is not None:
        try:
            await asyncio.wait_for(asyncio.shield(task), timeout=_NEWS_COLD_WAIT_SEC)
        except Exception:
            pass
        cached = _news_search_cache.get(cache_key)
        if cached and cached.get("data"):
            return cached["data"]

    return []


# --------------- Proxy to News Sentiment service (port 8003) ---------------
NEWS_SENTIMENT_BASE = "http://127.0.0.1:8003"

@app.get("/api/scanx/news/full/all")
async def proxy_scanx_news_all(limit: int = 20):
    """Proxy: forward general ScanX news request to the News Sentiment service.
    The News Sentiment app mounts scanx_news router under /api, so path is /api/scanx/...
    """
    import httpx
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.get(
                f"{NEWS_SENTIMENT_BASE}/api/scanx/news/full/all",
                params={"limit": limit}
            )
            resp.raise_for_status()
            return resp.json()
    except Exception as e:
        print(f"[Proxy /api/scanx/news/full/all] Error reaching News Sentiment service: {e}")
        return []


@app.get("/api/scanx/news/full/{ticker}")
async def proxy_scanx_news_ticker(ticker: str, limit: int = 20):
    """Proxy: forward ticker-specific ScanX news request to the News Sentiment service."""
    import httpx
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.get(
                f"{NEWS_SENTIMENT_BASE}/api/scanx/news/full/{ticker.upper()}",
                params={"limit": limit}
            )
            resp.raise_for_status()
            return resp.json()
    except Exception as e:
        print(f"[Proxy /api/scanx/news/full/{ticker}] Error reaching News Sentiment service: {e}")
        return []

@app.get("/api/scanx/news/fast/{ticker}")
async def proxy_scanx_news_fast_ticker(ticker: str, limit: int = 20):
    """Proxy: forward fast ticker-specific ScanX news request to the News Sentiment service."""
    import httpx
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            # We don't use upper() here to preserve lowercase if it matters for the RSS query
            resp = await client.get(
                f"{NEWS_SENTIMENT_BASE}/api/scanx/news/fast/{ticker}",
                params={"limit": limit}
            )
            resp.raise_for_status()
            return resp.json()
    except Exception as e:
        print(f"[Proxy /api/scanx/news/fast/{ticker}] Error reaching News Sentiment service: {e}")
        return []
# ---------------------------------------------------------------------------

@app.get("/api/scanx/news/market-sentiment")
async def proxy_market_sentiment(db: Session = Depends(get_db)):
    try:
        # Generate sentiment from actual live market data
        try:
            # BUGFIX (AI-insights accuracy check): this call was missing
            # market_open=..., silently defaulting to False regardless of the
            # real market state. fetch_batch_live_data only runs its tick
            # staleness check (>30s since last receive) when market_open is
            # True -- with it always False here, a stale/stuck AngelOne tick
            # for NIFTY/SENSEX/BANKNIFTY during real trading hours would keep
            # being accepted as current forever, with the sentiment gauge
            # never detecting or falling back. /api/live-prices (the main
            # dashboard price endpoint) already passes is_market_open_now()
            # correctly; this call just hadn't been wired up the same way.
            live = await fetch_batch_live_data(['NIFTY', 'SENSEX', 'BANKNIFTY'], market_open=is_market_open_now())
            live_scores = []
            for t in ['NIFTY', 'SENSEX', 'BANKNIFTY']:
                p = live.get(t, {})
                cp = _safe_float(p.get('current_price') or p.get('current'))
                op = _safe_float(p.get('open') or 0)
                prev = _safe_float(p.get('prev_close')) or op
                if cp and prev and prev > 0:
                    live_scores.append(((cp - prev) / prev) * 100)
            
            if live_scores:
                avg = sum(live_scores) / len(live_scores)
                label = "positive" if avg > 0.3 else ("negative" if avg < -0.3 else "neutral")
                score = max(0, min(100, 50 + int(avg * 10)))
                summary = f"Markets are {label} based on live prices (avg change {avg:+.2f}%)."
                return {"sentiment": label, "label": label, "score": score, "summary": summary}
        except Exception as e:
            print(f"[Sentiment] Live fetch failed: {e}")

        # Fallback to last available trading day if live data is completely down
        today = date.today()

        def _fallback_daily_rows():
            return db.query(models.Candle).filter(
                models.Candle.ticker == 'NIFTY',
                models.Candle.timeframe == '1D',
            ).order_by(models.Candle.timestamp.desc()).limit(2).all()

        row = await asyncio.to_thread(_fallback_daily_rows)

        if row and len(row) > 0:
            current_day = row[0]
            prev_close = row[1].close if len(row) > 1 else current_day.open
            if current_day.close and prev_close and prev_close > 0:
                chg_pct = ((current_day.close - prev_close) / prev_close) * 100
                label = "positive" if chg_pct > 0.3 else ("negative" if chg_pct < -0.3 else "neutral")
                score = max(0, min(100, 50 + int(chg_pct * 10)))
                summary = f"Based on last trading day ({current_day.timestamp.date()}), market sentiment is {label}."
                return {"sentiment": label, "label": label, "score": score, "summary": summary}

        return {"sentiment": "neutral", "label": "neutral", "score": 50, "summary": "Market data is being processed."}
    except Exception as e:
        print(f"[Sentiment] Error: {e}")
        return {"sentiment": "neutral", "label": "neutral", "score": 50, "summary": "Market sentiment temporarily unavailable", "error": str(e)}

@app.get("/api/v1/news/google-rss")
def google_news_rss(q: str):
    import requests
    from urllib.parse import quote
    # SEC: `q` was interpolated into the upstream URL raw, so a caller could
    # inject extra query parameters (&hl=..., &ceid=...) and the query string
    # was mirrored back on our own origin, unauthenticated and unthrottled.
    # Encode it, bound its length, and bound how much of the upstream body we
    # are willing to relay.
    _q = (q or "").strip()[:200]
    if not _q:
        return Response(content="<error>missing q</error>", status_code=400, media_type="application/xml")
    url = f"https://news.google.com/rss/search?q={quote(_q, safe='')}&hl=en-IN&gl=IN&ceid=IN:en"
    try:
        resp = requests.get(url, timeout=5)
        body = resp.text
        if len(body) > 2_000_000:          # 2 MB ceiling on the relayed document
            body = body[:2_000_000]
        return Response(content=body, media_type="application/xml")
    except Exception as e:
        from xml.sax.saxutils import escape as _xml_escape
        return Response(content=f"<error>{_xml_escape(str(e))}</error>", status_code=500, media_type="application/xml")

@app.get("/api/news/general")
async def proxy_news_general(db: Session = Depends(get_db)):
    global _news_general_cache, _news_general_cache_ts
    now_ts = time.time()
    if _news_general_cache is not None and (now_ts - _news_general_cache_ts) < _NEWS_CACHE_TTL:
        return _news_general_cache
    try:
        articles = []
        ticker_list = list(dict.fromkeys(DASHBOARD_TICKERS + MOVER_TICKERS))
        ticker_list = [t for t in ticker_list if t not in ['NIFTY', 'SENSEX', 'BANKNIFTY', 'FINNIFTY']][:25]
        
        with angelone_service.latest_ticks_lock:
            live_ticks = dict(angelone_service.latest_ticks)
            
        today_date = datetime.now(IST).strftime("%Y-%m-%d")

        def fetch_latest():
            res = {}
            rows = db.query(models.Candle).filter(
                models.Candle.ticker.in_(ticker_list),
                models.Candle.timeframe == '1D',
            ).distinct(models.Candle.ticker).order_by(
                models.Candle.ticker, models.Candle.timestamp.desc()
            ).all()
            for row in rows:
                res[row.ticker] = row
            return res

        latest_by_ticker = await asyncio.to_thread(fetch_latest)

        # ── Stock-level articles with sector context ──
        stock_changes = []
        has_data = False
        for t in ticker_list:
            n = (STOCK_META.get(t) or {}).get('name', t)
            sector = _SECTOR_MAP.get(t, "")
            sector_tag = f" ({sector})" if sector else ""
            
            # Prefer Live data
            tick = live_ticks.get(t)
            if tick and tick.get('last_traded_price') and tick.get('change_per'):
                has_data = True
                chg = tick['change_per']
                cp = tick['last_traded_price']
                high = tick.get('high', cp)
                low = tick.get('low', cp)
                vol = tick.get('volume_trade_for_the_day', 0)
                
                direction = "gained" if chg >= 0 else "lost"
                stock_changes.append((t, n, sector, chg, cp))
                articles.append({
                    "title": f"{n}{sector_tag} {direction} {abs(chg):.2f}% on {today_date}",
                    "summary": f"{n} traded at ₹{cp:.2f} | High: ₹{high:.2f} Low: ₹{low:.2f} | Vol: {int(vol):,}",
                    "sentiment": "positive" if chg >= 0 else "negative",
                    "source": "Live Market Data",
                    "ticker": t,
                    "url": "",
                    "published_at": today_date
                })
            else:
                row = latest_by_ticker.get(t)
                if row and row.close and row.open:
                    has_data = True
                    chg = ((row.close - row.open) / row.open) * 100
                    direction = "gained" if chg >= 0 else "lost"
                    stock_changes.append((t, n, sector, chg, row.close))
                    articles.append({
                        "title": f"{n}{sector_tag} {direction} {abs(chg):.2f}% on {row.timestamp.date()}",
                        "summary": f"{n} closed at ₹{row.close:.2f} | High: ₹{row.high:.2f} Low: ₹{row.low:.2f} | Vol: {int(row.volume or 0):,}",
                        "sentiment": "positive" if chg >= 0 else "negative",
                        "source": "Market Data",
                        "ticker": t,
                        "url": "",
                        "published_at": str(row.timestamp.date())
                    })

        # ── Market summary from indices ──
        try:
            nifty_tick = live_ticks.get('NIFTY')
            if nifty_tick and nifty_tick.get('last_traded_price') and nifty_tick.get('change_per'):
                nifty_chg = nifty_tick['change_per']
                nifty_dir = "gained" if nifty_chg >= 0 else "declined"
                nifty_close = nifty_tick['last_traded_price']
                nifty_low = nifty_tick.get('low', nifty_close)
                nifty_high = nifty_tick.get('high', nifty_close)
                
                articles.insert(0, {
                    "title": f"Market roundup: Nifty {nifty_dir} {abs(nifty_chg):.2f}% to {nifty_close:.2f}",
                    "summary": f"Sensex {nifty_dir}. Nifty range: {nifty_low:.2f} - {nifty_high:.2f}. Banking, IT, and Auto among key movers.",
                    "sentiment": "positive" if nifty_chg >= 0 else "negative",
                    "source": "Live Market Summary",
                    "ticker": "NIFTY",
                    "url": "",
                    "published_at": today_date
                })
            else:
                def fetch_indices():
                    indices = ['NIFTY', 'SENSEX', 'BANKNIFTY']
                    rows = db.query(models.Candle).filter(
                        models.Candle.ticker.in_(indices),
                        models.Candle.timeframe == '1D',
                    ).distinct(models.Candle.ticker).order_by(
                        models.Candle.ticker, models.Candle.timestamp.desc()
                    ).all()
                    return {r.ticker: r for r in rows}

                idx_map = fetch_indices()
                nifty = idx_map.get('NIFTY')
                if nifty and nifty.close and nifty.open:
                    nifty_chg = ((nifty.close - nifty.open) / nifty.open) * 100
                    nifty_dir = "gained" if nifty_chg >= 0 else "declined"
                    articles.insert(0, {
                        "title": f"Market roundup: Nifty {nifty_dir} {abs(nifty_chg):.2f}% to {nifty.close:.2f}",
                        "summary": f"Sensex {nifty_dir}. Nifty range: {nifty.low:.2f} - {nifty.high:.2f}. Banking, IT, and Auto among key movers.",
                        "sentiment": "positive" if nifty_chg >= 0 else "negative",
                        "source": "Market Summary",
                        "ticker": "NIFTY",
                        "url": "",
                        "published_at": str(nifty.timestamp.date())
                    })
        except Exception as e:
            print(f"[News] Market summary error: {e}")

        # Top gainer / top loser articles
        try:
            gainers = sorted([sc for sc in stock_changes if sc[3] > 0], key=lambda x: -x[3])
            losers = sorted([sc for sc in stock_changes if sc[3] < 0], key=lambda x: x[3])
            if gainers:
                g = gainers[0]
                articles.insert(1, {
                    "title": f"Top gainer: {g[1]} surges {g[3]:.2f}%{f' ({g[2]})' if g[2] else ''}",
                    "summary": f"{g[1]} was the top gainer among major stocks, trading at ₹{g[4]:.2f}.",
                    "sentiment": "positive",
                    "source": "Market Movers",
                    "ticker": g[0],
                    "url": "",
                    "published_at": today_date
                })
            if losers:
                l = losers[0]
                articles.insert(2, {
                    "title": f"Top loser: {l[1]} drops {abs(l[3]):.2f}%{f' ({l[2]})' if l[2] else ''}",
                    "summary": f"{l[1]} was the top loser among major stocks, trading at ₹{l[4]:.2f}.",
                    "sentiment": "negative",
                    "source": "Market Movers",
                    "ticker": l[0],
                    "url": "",
                    "published_at": today_date
                })
                
            # Sector performance article
            sector_changes = {}
            for t, n, sec, chg, cp in stock_changes:
                if not sec: continue
                if sec not in sector_changes:
                    sector_changes[sec] = []
                sector_changes[sec].append(chg)
            if sector_changes:
                sec_avg = {s: sum(v)/len(v) for s, v in sector_changes.items()}
                best_sec = max(sec_avg, key=sec_avg.get)
                worst_sec = min(sec_avg, key=sec_avg.get)
                if best_sec == worst_sec:
                    best_sec = list(sec_avg.keys())[0]
                articles.insert(3, {
                    "title": f"{best_sec} leads, {worst_sec} lags — sector performance recap",
                    "summary": f"{best_sec} sector avg: {sec_avg[best_sec]:+.2f}% | {worst_sec} sector avg: {sec_avg[worst_sec]:+.2f}%. Track sector leaders for individual stock moves.",
                    "sentiment": "positive" if sec_avg.get('NIFTY', 0) >= 0 else "negative",
                    "source": "Sector Analysis",
                    "ticker": "",
                    "url": "",
                    "published_at": today_date
                })
        except Exception as e:
            print(f"[News] Gainer/Loser/Sector error: {e}")

        # ── Fallback to dummy data when no data ──
        # ── Fallback to dummy data when no data ──
        # ── Fallback to live prices when StockData is empty ──
        if not has_data:
            try:
                # NOTE: do NOT `import asyncio` here. A function-local import made
                # `asyncio` local for the WHOLE function, so the earlier
                # `await asyncio.to_thread(fetch_latest)` raised
                # UnboundLocalError and /api/news/general always failed.
                # Fallback to only top 5 tickers to save time, with 10s timeout
                live = await asyncio.wait_for(fetch_batch_live_data(ticker_list[:5]), timeout=10.0)
                live_items = []
                for t in ticker_list[:5]:
                    p = live.get(t, {})
                    cp = _safe_float(p.get('current_price') or p.get('current'))
                    op = _safe_float(p.get('prev_close') or p.get('open'))
                    meta = STOCK_META.get(t, {})
                    name = meta.get('name', t)
                    sector = _SECTOR_MAP.get(t, "")
                    sector_tag = f" ({sector})" if sector else ""
                    if cp and op and op > 0:
                        chg = ((cp - op) / op) * 100
                        direction = "gained" if chg >= 0 else "lost"
                        live_items.append((t, name, sector, chg))
                        articles.append({
                            "title": f"{name}{sector_tag} {direction} {abs(chg):.2f}% in latest trade",
                            "summary": f"{name} trading at ₹{cp:.2f} (prev close ₹{op:.2f}, change {chg:+.2f}%).",
                            "sentiment": "positive" if chg >= 0 else "negative",
                            "source": "Live Market",
                            "ticker": t,
                            "url": "",
                            "published_at": (datetime.now(IST) - timedelta(minutes=len(articles) * 30)).isoformat()
                        })
                if live_items:
                    l_gainers = sorted([x for x in live_items if x[3] > 0], key=lambda x: -x[3])
                    l_losers = sorted([x for x in live_items if x[3] < 0], key=lambda x: x[3])
                    if l_gainers:
                        g = l_gainers[0]
                        articles.insert(0, {
                            "title": f"Live: {g[1]} leads with {g[3]:.2f}% gain{g[2] and f' ({g[2]})' or ''}",
                            "summary": f"{g[1]} is the top gainer in real-time trading.",
                            "sentiment": "positive",
                            "source": "Live Market",
                            "ticker": g[0],
                            "url": "",
                            "published_at": datetime.now(IST).isoformat()
                        })
                    if l_losers:
                        l = l_losers[0]
                        articles.insert(1, {
                            "title": f"Live: {l[1]} drops {abs(l[3]):.2f}%{l[2] and f' ({l[2]})' or ''}",
                            "summary": f"{l[1]} is the top loser in real-time trading.",
                            "sentiment": "negative",
                            "source": "Live Market",
                            "ticker": l[0],
                            "url": "",
                            "published_at": datetime.now(IST).isoformat()
                        })
            except Exception:
                pass

        result = {"articles": articles[:20]}
        if result["articles"]:
            _news_general_cache = result
            _news_general_cache_ts = now_ts
        return result
    except Exception as e:
        print(f"[News] Error: {e}")
        import traceback
        traceback.print_exc()
        return {"articles": [], "error": str(e), "traceback": traceback.format_exc()}


@app.get("/api/news/ticker/{ticker}")
def proxy_news_ticker(ticker: str, db: Session = Depends(get_db)):
    global _news_ticker_cache
    now = time.time()
    t = ticker.strip().upper().replace('.NS', '')
    cached = _news_ticker_cache.get(t)
    if cached and (now - cached["ts"]) < cached.get("ttl", _NEWS_CACHE_TTL):
        _news_ticker_cache.move_to_end(t)  # O(1): mark as most-recently-used
        return cached["data"]

    articles = []
    try:
        meta = db.query(models.StockMetadata).filter(models.StockMetadata.ticker == t).first()
        name = meta.name if meta else t

        with angelone_service.latest_ticks_lock:
            live_ticks = dict(angelone_service.latest_ticks)

        today_date = datetime.now(IST).strftime("%Y-%m-%d")

        # The normalized tick dict built by angelone_service._handle_ws_tick
        # exposes `current_price` / `prev_close` -- NOT `last_traded_price` /
        # `change_per`, which never existed on it. Requiring those meant the
        # live branch could never fire and every request fell through to the
        # DB branch (which then raised on a non-existent date attribute).
        tick = live_ticks.get(t)
        cp = _safe_float(tick.get("current_price", 0)) if tick else 0.0
        pc = _safe_float(tick.get("prev_close", 0)) if tick else 0.0
        if cp > 0 and pc > 0:
            chg = ((cp - pc) / pc) * 100
            high = _safe_float(tick.get("high", 0)) or cp
            low = _safe_float(tick.get("low", 0)) or cp
            direction = "gained" if chg >= 0 else "lost"
            articles.append({
                "title": f"{name} {direction} {abs(chg):.2f}% to ₹{cp:.2f}",
                "summary": f"{name} traded between ₹{low:.2f} and ₹{high:.2f}, closing at ₹{cp:.2f}.",
                "sentiment": "positive" if chg >= 0 else "negative",
                "source": "Live Market Data",
                "url": "",
                "published_at": today_date
            })
        else:
            row = db.query(models.Candle).filter(
                models.Candle.ticker == t,
                models.Candle.timeframe == '1D',
            ).order_by(models.Candle.timestamp.desc()).first()
            if row and row.close and row.open:
                chg = ((row.close - row.open) / row.open) * 100
                direction = "gained" if chg >= 0 else "lost"
                articles.append({
                    "title": f"{name} {direction} {abs(chg):.2f}% to ₹{row.close:.2f}",
                    "summary": f"{name} traded between ₹{row.low:.2f} and ₹{row.high:.2f}, closing at ₹{row.close:.2f}.",
                    "sentiment": "positive" if chg >= 0 else "negative",
                    "source": "Market Data",
                    "url": "",
                    # Candle's timestamp column is `timestamp` (there is no
                    # `date` column); the previous code read a non-existent
                    # attribute and the AttributeError was swallowed into an
                    # empty response.
                    "published_at": str(row.timestamp.date())
                })
    except Exception:
        # Do NOT let a programming error masquerade as a successful empty-news
        # response: log it with a traceback, then still honour the endpoint's
        # {"articles": [...]} contract so callers degrade cleanly.
        logging.getLogger(__name__).exception("[News Ticker] derivation failed for %s", t)
        articles = []

    result = {"articles": articles}
    # Overwriting an existing key leaves its position unchanged in an
    # OrderedDict, so drop it first — the fresh insert both updates the
    # value and moves it to the MRU (end) position.
    _news_ticker_cache.pop(t, None)
    # Non-empty results keep the full TTL; an empty fallback is cached only
    # briefly (see _NEWS_TICKER_EMPTY_TTL) so a transient miss cannot pin
    # "no news" for the whole TTL.
    _news_ticker_cache[t] = {
        "data": result,
        "ts": now,
        "ttl": _NEWS_CACHE_TTL if articles else _NEWS_TICKER_EMPTY_TTL,
    }
    while len(_news_ticker_cache) > _MAX_NEWS_CACHE_ENTRIES:
        _news_ticker_cache.popitem(last=False)  # O(1): evict the LRU entry
    return result

# ==================== DASHBOARD WEBSOCKET ====================

# Phase 7: bound how many dashboard WS clients can be connected at once.
# No prior evidence of an expected concurrent-user ceiling in this repo
# (ViewedTickerManager's max_subscriptions=2000 bounds distinct *tickers*
# watched across all clients, a different axis from connection count) —
# 500 is a conservative starting point pending real numbers from the
# AWS load test in Phase 15.
MAX_DASHBOARD_WS = 500

# Matches the timeout value already in use below (was an inline 0.5s magic
# number) — a single slow send never blocks the broadcast to everyone else.
WS_SEND_TIMEOUT_SECONDS = 0.5

# A single slow send is tolerated (transient network blip); only a client
# that's slow on every consecutive broadcast for this many ticks in a row
# is treated as dead and cleaned up. Ticks broadcast every ~0.1-1s during
# market hours, so this bounds detection to a few seconds without
# flip-flopping healthy-but-momentarily-slow clients.
WS_MAX_CONSECUTIVE_TIMEOUTS = 3


class ConnectionManager:
    def __init__(self):
        self.active_connections: Dict[str, WebSocket] = {}
        self.user_topics: Dict[str, set] = {}
        self._consecutive_timeouts: Dict[str, int] = {}
        self.max_observed_connections = 0  # Phase 14: monitoring only, never read for any admission decision

    async def connect(self, websocket: WebSocket, client_id: str = None) -> Optional[str]:
        await websocket.accept()
        if client_id is None:
            client_id = str(id(websocket))
        # Check-then-register with no `await` in between: asyncio's
        # single-threaded cooperative scheduling means this synchronous
        # block always runs to completion before another connect() call
        # can be scheduled, so concurrent connection attempts can't both
        # observe room under the cap and register anyway.
        if len(self.active_connections) >= MAX_DASHBOARD_WS:
            return None
        self.active_connections[client_id] = websocket
        self.user_topics[client_id] = set()
        self._consecutive_timeouts[client_id] = 0
        if len(self.active_connections) > self.max_observed_connections:
            self.max_observed_connections = len(self.active_connections)
        return client_id

    def disconnect(self, client_id: str):
        ws = self.active_connections.pop(client_id, None)
        if ws:
            try:
                import asyncio
                # SMOKE-01 fix: this fire-and-forget task's exception was
                # never retrieved -- a real production smoke test surfaced it
                # as an unhandled "Task exception was never retrieved"
                # RuntimeError during shutdown (ws.close() on a connection
                # uvicorn itself was already closing). The outer try/except
                # here only ever guarded scheduling the task (create_task
                # itself failing), never what happens once it actually runs.
                # add_done_callback's callback runs once the task finishes and
                # calling .exception() inside it marks the exception
                # retrieved, so a failed close is logged instead of dumping
                # an unhandled traceback.
                def _log_close_error(t):
                    try:
                        exc = t.exception()
                        if exc:
                            print(f"[WS] Dashboard client {client_id} close() failed (non-fatal): {exc}")
                    except asyncio.CancelledError:
                        pass

                asyncio.create_task(ws.close()).add_done_callback(_log_close_error)
            except Exception:
                pass
        self.user_topics.pop(client_id, None)
        self._consecutive_timeouts.pop(client_id, None)

    async def send_personal_message(self, message: dict, client_id: str):
        ws = self.active_connections.get(client_id)
        if ws:
            try:
                await ws.send_json(message)
            except Exception as e:
                print(f"[WS Dashboard] Send error: {e}")
                self.disconnect(client_id)

    async def broadcast(self, message: dict):
        if not self.active_connections:
            return

        async def _send(cid, ws):
            import asyncio
            try:
                await asyncio.wait_for(ws.send_json(message), timeout=WS_SEND_TIMEOUT_SECONDS)
                self._consecutive_timeouts[cid] = 0  # reset on any success
                return None
            except asyncio.TimeoutError:
                n = self._consecutive_timeouts.get(cid, 0) + 1
                self._consecutive_timeouts[cid] = n
                if n >= WS_MAX_CONSECUTIVE_TIMEOUTS:
                    print(f"[WS Dashboard] Client {cid} unresponsive for {n} consecutive "
                          f"broadcasts, disconnecting")
                    return cid  # unhealthy -- caller cleans it up
                return None  # transient slow send, tolerate it
            except Exception as e:
                print(f"[WS Dashboard] Broadcast error to {cid}: {e}")
                return cid

        import asyncio
        tasks = [_send(cid, ws) for cid, ws in self.active_connections.items()]
        results = await asyncio.gather(*tasks, return_exceptions=True)
        for cid in results:
            if isinstance(cid, str):
                _cleanup_dashboard_client(cid)

manager = ConnectionManager()


def _cleanup_dashboard_client(client_id: str):
    """Idempotent full teardown for one dashboard WS client: releases its
    ticker-view references, then removes it from the connection manager.
    Safe to call more than once (unview_all([]) and manager.disconnect's
    .pop(..., None) are both no-ops on an already-cleaned-up client) — used
    from the normal disconnect/error handlers below AND from broadcast()
    when a client is found unresponsive, so every teardown path releases
    the exact same state."""
    topics = manager.user_topics.get(client_id, set())
    if viewed_ticker_mgr and topics:
        viewed_ticker_mgr.unview_all(list(topics))
    manager.disconnect(client_id)


def _acquire_ticker_view(client_id: str, ticker: str, user_topics: dict, mgr) -> bool:
    """Take exactly ONE view reference for (client_id, ticker).

    The dashboard client sends BOTH `subscribe` (for price updates) and
    `view_ticker` (the user opened it) for the same ticker, and re-sends both on
    every reconnect. Previously each handler called `ViewedTickerManager.view()`
    independently, so the reference count for a ticker went to 2 while teardown
    (`_cleanup_dashboard_client` -> `unview_all`) released it only once -- the
    count never returned to 0, so the ticker was never unsubscribed (a slow
    subscription/memory leak, and a fresh reconnect added yet another).

    `user_topics[client_id]` is the per-connection source of truth for what this
    client has already been granted; a ticker already present there is a no-op.
    Returns True iff a new reference was taken. Idempotent per connection, so
    the acquire and release are balanced one-for-one.
    """
    tracked = user_topics.get(client_id)
    if tracked is None or ticker in tracked:
        return False
    tracked.add(ticker)
    if mgr is not None:
        mgr.view(ticker)
    return True


def _release_ticker_view(client_id: str, ticker: str, user_topics: dict, mgr) -> bool:
    """Release exactly ONE view reference for (client_id, ticker), and only if
    this connection actually held one.

    Guards against over-releasing: an `unsubscribe`/`unview_ticker` for a ticker
    this client never acquired (or already released) must NOT decrement the
    count, otherwise another client still viewing the ticker could be
    unsubscribed. Returns True iff a reference was released.
    """
    tracked = user_topics.get(client_id)
    if tracked is None or ticker not in tracked:
        return False
    tracked.discard(ticker)
    if mgr is not None:
        mgr.unview(ticker)
    return True


DASHBOARD_TICKERS = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'FINNIFTY', 'RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'ICICIBANK', 'BHARTIARTL']
SECTOR_TICKERS = ['NIFTY_AUTO', 'NIFTY_IT', 'NIFTY_PHARMA', 'NIFTY_FMCG', 'NIFTY_METAL', 'NIFTY_ENERGY', 'NIFTY_MEDIA', 'NIFTY_PSU_BANK', 'NIFTY_REALTY']

def _sanitize_tick_for_ws(tick: dict) -> dict:
    if not isinstance(tick, dict):
        return {}
    clean = {}
    for k, v in tick.items():
        if hasattr(v, 'isoformat'):
            clean[k] = v.isoformat()
        else:
            clean[k] = v
    return clean

@app.websocket("/ws/dashboard")
async def dashboard_websocket(websocket: WebSocket):
    client_id = await manager.connect(websocket)
    if client_id is None:
        # MAX_DASHBOARD_WS reached: manager.connect() never registered this
        # socket, so there's nothing to clean up here -- just close it.
        # 1013 = RFC 6455 "Try Again Later", the standard code for this case.
        await websocket.close(code=1013)
        return
    # Send connected message so frontend subscribes
    try:
        await websocket.send_json({"type": "connected", "client_id": client_id})
    except WebSocketDisconnect:
        # Ordinary client drop during the handshake. Expected, not an error.
        return
    _msg_window_start = time.time()
    _msg_count = 0
    try:
        while True:
            data = await websocket.receive_json()
            # RT-03: per-connection inbound message cap. Ticker validation
            # below already blocks the garbage-string cap-exhaustion vector;
            # this bounds how fast any one connection can send messages at
            # all, since receive_json() itself has no rate limit.
            now = time.time()
            if now - _msg_window_start >= 1.0:
                _msg_window_start = now
                _msg_count = 0
            _msg_count += 1
            if _msg_count > 20:
                continue
            msg_type = data.get("type", "")
            if msg_type == "ping":
                await websocket.send_json({"type": "pong"})
            elif msg_type == "subscribe":
                topics = data.get("topics", [])
                valid_topics = [t.strip().upper().replace('.NS', '').replace('.BO', '') for t in topics if isinstance(t, str)]
                valid_topics = [t for t in valid_topics if t and (angelone_service.get_token(t, "NSE") or angelone_service.get_token(t, "BSE"))]
                # Exactly-once per (connection, ticker): a topic already granted
                # to this client is a no-op, so the `view_ticker` message the
                # frontend also sends for the same ticker cannot double-count.
                new_topics = [t for t in valid_topics
                              if _acquire_ticker_view(client_id, t, manager.user_topics, viewed_ticker_mgr)]
                poller = getattr(app.state, "price_poller", None)
                if poller:
                    for t in new_topics:
                        poller.add_ticker(t)
                        poller.poll_now(t)
                # Send immediate price snapshot if available
                immediate_prices = {}
                INDEX_MIRRORS_SUB = {
                    "NIFTY": ["NIFTY50"],
                    "NIFTY50": ["NIFTY"],
                    "BANKNIFTY": ["NIFTYBANK"],
                    "NIFTYBANK": ["BANKNIFTY"],
                    "FINNIFTY": ["NIFTY_FIN_SERVICE", "NIFTYFIN"],
                    "MIDCAP": ["MIDCPNIFTY"],
                    "SMALLCAP": ["NIFTYSMLCAP100"],
                }
                with angelone_service.latest_ticks_lock:
                    for t in valid_topics:
                        if t in angelone_service.latest_ticks:
                            immediate_prices[t] = _sanitize_tick_for_ws(angelone_service.latest_ticks[t])
                        else:
                            for alt in INDEX_MIRRORS_SUB.get(t, []):
                                if alt in angelone_service.latest_ticks:
                                    immediate_prices[t] = _sanitize_tick_for_ws(angelone_service.latest_ticks[alt])
                                    break
                if immediate_prices:
                    await websocket.send_json({
                        "type": "price_update",
                        "data": immediate_prices,
                        "ts": datetime.now(IST).isoformat()
                    })
            elif msg_type == "unsubscribe":
                topics = data.get("topics", [])
                clean_topics = [t.strip().upper().replace('.NS', '').replace('.BO', '') for t in topics if isinstance(t, str)]
                for t in clean_topics:
                    _release_ticker_view(client_id, t, manager.user_topics, viewed_ticker_mgr)
            elif msg_type == "view_ticker":
                raw_tkr = data.get("ticker", "")
                tkr = raw_tkr.strip().upper().replace('.NS', '').replace('.BO', '') if isinstance(raw_tkr, str) else ""
                if tkr and (angelone_service.get_token(tkr, "NSE") or angelone_service.get_token(tkr, "BSE")):
                    # Idempotent: if this client already holds a view reference
                    # for tkr (e.g. via the preceding `subscribe`), this is a
                    # no-op rather than a second reference.
                    _acquire_ticker_view(client_id, tkr, manager.user_topics, viewed_ticker_mgr)
                    poller = getattr(app.state, "price_poller", None)
                    if poller:
                        poller.add_ticker(tkr)
                        poller.poll_now(tkr)
                    with angelone_service.latest_ticks_lock:
                        tick_val = angelone_service.latest_ticks.get(tkr)
                        if not tick_val:
                            INDEX_MIRRORS_SUB = {"NIFTY": ["NIFTY50"], "NIFTY50": ["NIFTY"], "BANKNIFTY": ["NIFTYBANK"], "NIFTYBANK": ["BANKNIFTY"], "FINNIFTY": ["NIFTY_FIN_SERVICE", "NIFTYFIN"], "MIDCAP": ["MIDCPNIFTY"], "SMALLCAP": ["NIFTYSMLCAP100"]}
                            for alt in INDEX_MIRRORS_SUB.get(tkr, []):
                                if alt in angelone_service.latest_ticks:
                                    tick_val = angelone_service.latest_ticks[alt]
                                    break
                        if tick_val:
                            clean_tick = _sanitize_tick_for_ws(tick_val)
                            await websocket.send_json({
                                "type": "price_update",
                                "data": {tkr: clean_tick},
                                "ts": datetime.now(IST).isoformat()
                            })
            elif msg_type == "unview_ticker":
                raw_tkr = data.get("ticker", "")
                tkr = raw_tkr.strip().upper().replace('.NS', '').replace('.BO', '') if isinstance(raw_tkr, str) else ""
                if tkr:
                    _release_ticker_view(client_id, tkr, manager.user_topics, viewed_ticker_mgr)
    except WebSocketDisconnect:
        _cleanup_dashboard_client(client_id)
    except Exception as e:
        print(f"[WS Dashboard] Error: {e}")
        _cleanup_dashboard_client(client_id)

# ── Background dashboard broadcast loop ──
_live_dashboard_cache = {}
_live_dashboard_cache_lock = asyncio.Lock()
_last_movers_broadcast = 0.0

async def _broadcast_dashboard():
    """Periodically fetches live prices & market movers and pushes to dashboard WS.
    
    Fast price updates come from AngelOne WS via `_broadcast_angel_ticks` (200ms).
    This loop only handles market status + movers + yfinance fallback at a reduced rate.
    """
    global _last_movers_broadcast
    while True:
        try:
            now = datetime.now(IST)
            now_ts = time.time()
            market_open = is_market_open_now()
            interval = 10.0 if market_open else 60.0

            # 1. Fetch live prices for dashboard + sector tickers not covered by AngelOne WS
            #    (AngelOne-subscribed tickers are already broadcast by _broadcast_angel_ticks)
            now_ts_float = time.time()
            with angelone_service.latest_ticks_lock:
                angel_tickers_raw = angelone_service.latest_ticks
                # Filter out stale AngelOne ticks (>30s without update = likely WS disconnected)
                angel_tickers = set()
                for at, at_data in angel_tickers_raw.items():
                    at_ts = at_data.get("_ts", 0) if isinstance(at_data, dict) else 0
                    if now_ts_float - at_ts < 45:
                        angel_tickers.add(at)
                if not angel_tickers:
                    # If ALL AngelOne ticks are stale, fall back to yfinance for everything
                    angel_tickers = set()
            # Collect all watched tickers across all connected clients (for watchlist prices)
            all_watched = set()
            for cid, topics in list(manager.user_topics.items()):
                all_watched.update(topics)
            yf_tickers = [t for t in list(dict.fromkeys(DASHBOARD_TICKERS + SECTOR_TICKERS + list(all_watched))) if t not in angel_tickers]
            if yf_tickers:
                prices = await fetch_batch_live_data(yf_tickers, market_open=market_open)
                if prices:
                    async with _live_dashboard_cache_lock:
                        _live_dashboard_cache.update(prices)
                    await manager.broadcast({
                        "type": "price_update",
                        "data": prices,
                        "ts": now.isoformat()
                    })

            # 2. Market status
            await manager.broadcast({
                "type": "market_status",
                "status": "open" if market_open else "closed",
                "ts": now.isoformat()
            })

            # 3. Market movers (throttled to 30s max)
            if market_open and (now_ts - _last_movers_broadcast >= 30):
                _last_movers_broadcast = now_ts
                try:
                    movers = await get_market_movers()
                    if isinstance(movers, dict):
                        await manager.broadcast({
                            "type": "market_movers",
                            "data": movers,
                            "ts": now.isoformat()
                        })
                except Exception as me:
                    print(f"[WS Dashboard] Movers error: {me}")

        except Exception as e:
            print(f"[WS Dashboard] Broadcast loop error: {e}")

        await asyncio.sleep(interval)

# ==================== WATCHLIST ENDPOINTS ====================

@app.get("/api/watchlist", response_model=schemas.WatchlistResponse)
def get_watchlist(db: Session = Depends(get_db), current_user: Optional[models.User] = Depends(auth.get_current_user_optional)):
    # Was a 200 with an empty list, which made an anonymous caller
    # indistinguishable from a signed-in user with no tickers. Checked BEFORE the
    # try/except below: that handler catches Exception, so a raise inside it was
    # swallowed and still answered 200 with an empty list (the log said
    # "[Watchlist] Error fetching watchlist: 401: Not authenticated").
    # The frontend already handles 401/403 explicitly (watchlist.html,
    # overview.html, dashboard.js), so this is the correct signal.
    if current_user is None:
        raise HTTPException(status_code=401, detail="Not authenticated")
    try:
        items = db.query(models.UserWatchlist).filter(
            models.UserWatchlist.user_id == current_user.user_id
        ).order_by(models.UserWatchlist.added_at.desc()).all()
        tickers = [item.ticker for item in items if item and item.ticker]
        wl = [schemas.WatchlistItem(ticker=t, logo=_safe_logo(STOCK_META.get(t, {}).get("logo", ""), ticker=t)) for t in tickers]
        return schemas.WatchlistResponse(watchlist=wl, count=len(wl))
    except Exception as e:
        print(f"[Watchlist] Error fetching watchlist: {e}")
        return schemas.WatchlistResponse(watchlist=[], count=0)

@app.post("/api/watchlist/add", response_model=schemas.WatchlistAddResponse, dependencies=[Depends(validate_csrf)])
def add_to_watchlist(
    ticker: str = Query(..., description="Ticker symbol to add"),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user)
):
    ticker = ticker.strip().upper()
    existing = db.query(models.UserWatchlist).filter(
        models.UserWatchlist.user_id == current_user.user_id,
        models.UserWatchlist.ticker == ticker
    ).first()
    if existing:
        raise HTTPException(status_code=400, detail=f"'{ticker}' already in watchlist")
    item = models.UserWatchlist(user_id=current_user.user_id, ticker=ticker)
    db.add(item)
    db.commit()
    return schemas.WatchlistAddResponse(message=f"{ticker} added to watchlist", ticker=ticker)

# ==================== FII/DII DATA ====================

_fii_dii_cache = {"data": None, "ts": 0.0}


def _fii_dii_persist(entries, source):
    """Upsert scraped sessions so a later failed scrape can still serve real numbers."""
    if not entries:
        return
    try:
        from database import SessionLocal as _S
        s = _S()
        try:
            for e in entries:
                d = str(e.get("date") or "").strip()
                if not d:
                    continue
                row = s.query(models.FiiDiiFlow).filter(models.FiiDiiFlow.date == d).first()
                if row is None:
                    row = models.FiiDiiFlow(date=d)
                    s.add(row)
                row.fii_cash_cr = _safe_float(e.get("fii_cash_cr"))
                row.dii_cash_cr = _safe_float(e.get("dii_cash_cr"))
                row.fii_fo_cr = _safe_float(e.get("fii_fo_cr"))
                row.net_total_cr = _safe_float(e.get("net_total_cr"))
                row.source = source
            s.commit()
        finally:
            s.close()
    except Exception as e:
        print(f"[FII/DII] persist failed: {e}")


def _fii_dii_from_db(limit=10):
    """Last known-good sessions, newest first."""
    try:
        from database import SessionLocal as _S
        s = _S()
        try:
            rows = (s.query(models.FiiDiiFlow)
                      .order_by(models.FiiDiiFlow.date.desc())
                      .limit(limit).all())
            return [{
                "date": r.date,
                "fii_cash_cr": r.fii_cash_cr,
                "dii_cash_cr": r.dii_cash_cr,
                "fii_fo_cr": r.fii_fo_cr,
                "net_total_cr": r.net_total_cr,
            } for r in rows]
        finally:
            s.close()
    except Exception as e:
        print(f"[FII/DII] DB read failed: {e}")
        return []


async def _fii_dii_refresh_and_cache():
    """Perform the NSE + Moneycontrol scrapes (blocking network I/O) and update the
    in-memory cache. Runs ONLY as a background task -- never on a request path."""
    today_str = datetime.now(IST).strftime("%d-%m-%Y")

    # ── Attempt 1: NSE India (requires session cookie from homepage) ──
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            client.headers.update({
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                "Accept-Language": "en-US,en;q=0.9",
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            })
            await client.get("https://www.nseindia.com")
            await asyncio.sleep(1)
            url = f"https://www.nseindia.com/api/fiidii?from={today_str}&to={today_str}"
            resp = await client.get(url, headers={"Accept": "application/json, text/javascript, */*; q=0.01", "Referer": "https://www.nseindia.com/"})
            if resp.status_code == 200:
                data = resp.json()
                raw_list = data if isinstance(data, list) else data.get("data", [])
                entries = []
                for item in raw_list:
                    def _parse(val):
                        try: return float(str(val).replace(',', ''))
                        except Exception: return 0.0
                    fii_cash = _parse(item.get("FII Cash", item.get("fiiCash", item.get("fii_cash", 0))))
                    dii_cash = _parse(item.get("DII Cash", item.get("diiCash", item.get("dii_cash", 0))))
                    fii_fo   = _parse(item.get("FII FO",   item.get("fiiFo",   item.get("fii_fo",   0))))
                    net      = _parse(item.get("Net Total", item.get("netTotal", item.get("net_total", fii_cash + dii_cash))))
                    entries.append({
                        "date": item.get("date", today_str),
                        "fii_cash_cr": fii_cash,
                        "dii_cash_cr": dii_cash,
                        "fii_fo_cr": fii_fo,
                        "net_total_cr": net,
                    })
                if entries:
                    await asyncio.to_thread(_fii_dii_persist, entries, "NSE India")
                    res = {"entries": entries, "source": "NSE India", "last_updated": datetime.now(IST).isoformat()}
                    _fii_dii_cache["data"] = res
                    _fii_dii_cache["ts"] = time.time()
                    return res
    except Exception as e:
        print(f"[FII/DII] NSE attempt failed: {e}")

    # ── Attempt 2: Moneycontrol FII/DII scrape ──
    try:
        mc_headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Referer": "https://www.moneycontrol.com/",
        }
        async with httpx.AsyncClient(headers=mc_headers, timeout=30) as client:
            mc_resp = await client.get("https://www.moneycontrol.com/markets/fii-dii-data/")
            if mc_resp.status_code == 200:
                import re, json as _json
                m = re.search(r'<script id="__NEXT_DATA__"[^>]*>({.*?})</script>', mc_resp.text, re.DOTALL)
                if m:
                    payload = _json.loads(m.group(1))
                    rows = payload.get("props", {}).get("pageProps", {}).get("FiiDiiData", {}).get("fiiDiiData", [])
                    entries = []
                    for row in rows[:5]:
                        def _mc_parse(s):
                            try: return float(str(s).replace(',', '').replace('\u20b9', '').strip())
                            except Exception: return 0.0
                        fii_fo = _mc_parse(row.get("fiiIdxFut","0")) + _mc_parse(row.get("fiiIdxOpt","0")) + _mc_parse(row.get("fiiStkFut","0")) + _mc_parse(row.get("fiiStkOpt","0"))
                        fii_cash = _mc_parse(row.get("fiiCM","0"))
                        dii_cash = _mc_parse(row.get("diiCM","0"))
                        entries.append({
                            "date": row.get("date",""),
                            "fii_cash_cr": fii_cash,
                            "dii_cash_cr": dii_cash,
                            "fii_fo_cr": fii_fo,
                            "net_total_cr": dii_cash + fii_cash,
                        })
                    if entries:
                        await asyncio.to_thread(_fii_dii_persist, entries, "Moneycontrol")
                        res = {"entries": entries, "source": "Moneycontrol", "last_updated": datetime.now(IST).isoformat()}
                        _fii_dii_cache["data"] = res
                        _fii_dii_cache["ts"] = time.time()
                        return res
    except Exception as e:
        print(f"[FII/DII] Moneycontrol attempt failed: {e}")

    return None


_fii_dii_refresh_task = None


@app.get("/api/fii-dii")
async def get_fii_dii():
    """Serve FII/DII from cache/DB immediately; refresh the upstream scrapers in
    the background. The request path never waits on NSE/Moneycontrol network I/O.
    """
    global _fii_dii_refresh_task
    now = time.time()

    cached = _fii_dii_cache.get("data")
    if cached is not None and now - _fii_dii_cache["ts"] < 3600:
        return cached

    # Kick off one upstream refresh in the background (duplicate-refresh protected).
    try:
        if _fii_dii_refresh_task is None or _fii_dii_refresh_task.done():
            _fii_dii_refresh_task = asyncio.create_task(_fii_dii_refresh_and_cache())
    except RuntimeError:
        pass

    # Serve the last-known good payload immediately (stale but usable).
    if cached is not None:
        return cached

    # No cached payload -- fall back to the last sessions persisted in the DB.
    stored = await asyncio.to_thread(_fii_dii_from_db)
    if stored:
        res = {
            "entries": stored,
            "source": "Saved (live feed unavailable)",
            "last_updated": datetime.now(IST).isoformat(),
            "stale": True,
        }
        _fii_dii_cache["data"] = res
        _fii_dii_cache["ts"] = time.time() - 3300  # retry upstream in ~5 min
        return res

    fallback = {"entries": [], "source": "Unavailable", "last_updated": datetime.now(IST).isoformat(), "error": "FII/DII data temporarily unavailable. NSE blocks direct API access without browser session."}
    _fii_dii_cache["data"] = fallback
    _fii_dii_cache["ts"] = time.time() - 3540 # Cache for 60 seconds (since TTL is 3600)
    return fallback

# ==================== PORTFOLIO ENDPOINTS ====================

def _option_lot(ticker):
    """Lot size of an index option contract ticker, or None (not an option)."""
    try:
        import option_pricing
        c = option_pricing.contract(ticker)
        return int(c.lot_size) if c is not None and c.lot_size else None
    except Exception:
        return None


def _option_marks(tickers) -> dict:
    """Current premium for the OPTION contracts among `tickers` (stock prices come
    from CurrentDayCandle, which options do not have). Server-side only."""
    out = {}
    try:
        import instrument_class
        import option_pricing
        for t in tickers:
            if instrument_class.is_derivative(t):
                got = option_pricing.price(t)
                if got is not None:
                    out[t] = got[0]
    except Exception as e:
        print(f"[Portfolio] option mark error: {e}")
    return out


@app.get("/api/portfolio/open-positions")
def get_open_positions(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    from database import get_ist_now
    positions = db.query(models.Position).filter(
        models.Position.user_id == current_user.user_id,
        models.Position.status == "OPEN"
    ).order_by(models.Position.created_at.desc()).all()

    # BUG-09 FIX: Fetch live prices from CurrentDayCandle (today only) instead of hardcoding entry_price
    live_prices = {}
    tickers = list(set(p.ticker for p in positions))
    import instrument_class as _ic
    option_tickers = {t for t in tickers if _ic.is_derivative(t)}
    if tickers:
        try:
            today = get_ist_now().date()
            intraday_candles_5min = db.query(models.CurrentDayCandle).filter(
                models.CurrentDayCandle.ticker.in_(tickers),
                models.CurrentDayCandle.trading_date == today
            ).all()
            for c in intraday_candles_5min:
                live_prices[c.ticker] = c.current_price
        except Exception as e:
            print(f"[Portfolio] Live price fetch error: {e}")
        live_prices.update(_option_marks(tickers))

    # DB-06: one batched query for every position's TP/SL orders instead of
    # one query per position in the loop below.
    orders_by_position = TradingService.get_orders_for_positions(db, [pos.id for pos in positions])

    result = []
    for pos in positions:
        orders = orders_by_position.get(pos.id, {"TP": None, "SL": None})
        current_price = live_prices.get(pos.ticker, pos.entry_price)
        if pos.position_type == "LONG":
            unrealized_pnl = round((current_price - pos.entry_price) * pos.quantity, 2)
        else:
            unrealized_pnl = round((pos.entry_price - current_price) * pos.quantity, 2)
        result.append({
            "id": pos.id,
            "ticker": pos.ticker,
            "stock_name": pos.stock_name,
            "position_type": pos.position_type,
            "quantity": pos.quantity,
            "entry_price": pos.entry_price,
            "current_price": current_price,
            "unrealized_pnl": unrealized_pnl,
            "total_investment": pos.total_investment,
            "created_at": pos.created_at.isoformat(),
            "tp_edit_count": pos.tp_edit_count,
            "sl_edit_count": pos.sl_edit_count,
            "take_profit": orders["TP"].trigger_price if orders.get("TP") else None,
            "stop_loss": orders["SL"].trigger_price if orders.get("SL") else None,
            # "OPTION" for an index option contract (Options page paper trading),
            # "EQUITY" otherwise; option prices come from /api/portfolio/option-marks.
            "instrument": "OPTION" if pos.ticker in option_tickers else "EQUITY",
            "lot_size": _option_lot(pos.ticker) if pos.ticker in option_tickers else None,
        })
    return result


@app.get("/api/portfolio/option-marks")
@limiter.limit("30/minute")
def get_option_marks(request: Request, db: Session = Depends(get_db),
                     current_user: models.User = Depends(auth.get_current_user)):
    """Current premium of each OPTION contract the user holds open: {ticker: price}.
    Polled by the portfolio page (the equity live feed never carries derivatives)."""
    rows = db.query(models.Position.ticker).filter(
        models.Position.user_id == current_user.user_id, models.Position.status == "OPEN").distinct().all()
    return _option_marks([r[0] for r in rows])

@app.get("/api/portfolio/history")
def get_portfolio_history(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """Return portfolio cash balance history from transactions."""
    txns = db.query(models.Transaction).filter(
        models.Transaction.user_id == current_user.user_id
    ).order_by(models.Transaction.created_at.asc()).all()
    history = []
    for t in txns:
        ts = t.created_at.timestamp() if hasattr(t.created_at, 'timestamp') else t.created_at
        history.append({
            "date": t.created_at.isoformat() if hasattr(t.created_at, 'isoformat') else str(t.created_at),
            "timestamp": int(ts) if isinstance(ts, (int, float)) else 0,
            "balance": round(t.balance_after, 2),
            "type": t.transaction_type,
            "ticker": t.ticker,
            "pnl": round(t.pnl, 2) if t.pnl else 0
        })
    return history

@app.get("/api/portfolio/summary")
def get_portfolio_summary(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    user = db.query(models.User).filter(models.User.user_id == current_user.user_id).first()
    balance = user.virtual_balance if user else 100000.00
    open_positions = db.query(models.Position).filter(
        models.Position.user_id == current_user.user_id, models.Position.status == "OPEN"
    ).count()
    closed_positions = db.query(models.Position).filter(
        models.Position.user_id == current_user.user_id, models.Position.status == "CLOSED"
    ).count()
    open_positions_query = db.query(models.Position).filter(
        models.Position.user_id == current_user.user_id, models.Position.status == "OPEN"
    ).all()
    invested_sum = sum(
        (p.total_investment if (p.total_investment is not None and p.total_investment > 0) else ((p.entry_price or 0) * (p.quantity or 0)))
        for p in open_positions_query
    )
    total_realized = db.query(models.Position).filter(
        models.Position.user_id == current_user.user_id, models.Position.status == "CLOSED"
    ).with_entities(models.Position.realized_pnl).all()
    realized_pnl = sum(p[0] for p in total_realized if p[0]) if total_realized else 0
    total_positions = open_positions + closed_positions

    # Win Rate calculation: PnL >= 0 counts as a Win
    pnl_rows = db.query(models.Position.realized_pnl).filter(
        models.Position.user_id == current_user.user_id,
        models.Position.status == "CLOSED",
        models.Position.realized_pnl.isnot(None)
    ).all()
    total_wins = sum(1 for r in pnl_rows if r[0] >= 0)
    total_losses = sum(1 for r in pnl_rows if r[0] < 0)
    total_closed = len(pnl_rows)
    win_rate = round((total_wins / total_closed) * 100, 1) if total_closed > 0 else 0.0

    # Compute unrealized P&L from open positions using live prices
    open_positions_rows = db.query(models.Position).filter(
        models.Position.user_id == current_user.user_id, models.Position.status == "OPEN"
    ).all()
    unrealized_pnl = 0.0
    if open_positions_rows:
        open_tickers = list(set(p.ticker for p in open_positions_rows))
        today = date.today()
        intraday_candles_5min = db.query(models.CurrentDayCandle).filter(
            models.CurrentDayCandle.ticker.in_(open_tickers),
            models.CurrentDayCandle.trading_date == today
        ).all()
        live_px = {c.ticker: c.current_price for c in intraday_candles_5min}
        live_px.update(_option_marks(open_tickers))
        for p in open_positions_rows:
            cp = live_px.get(p.ticker, p.entry_price)
            if p.position_type == "LONG":
                unrealized_pnl += (cp - p.entry_price) * p.quantity
            else:
                unrealized_pnl += (p.entry_price - cp) * p.quantity
    unrealized_pnl = round(unrealized_pnl, 2)

    return {
        "balance": round(balance, 2),
        "current_balance": round(balance, 2),
        "total_invested": round(invested_sum, 2),
        "realized_pnl": round(realized_pnl, 2),
        "total_realized_pnl": round(realized_pnl, 2),
        "unrealized_pnl": unrealized_pnl,
        "total_unrealized_pnl": unrealized_pnl,
        "total_positions": total_positions,
        "open_positions": open_positions,
        "closed_positions": closed_positions,
        "win_rate": win_rate,
        "total_wins": total_wins,
        "total_losses": total_losses,
        "wins": total_wins,
        "losses": total_losses
    }

@app.post("/api/trade/close-position", dependencies=[Depends(validate_csrf)])
def close_position(req: schemas.ClosePositionRequest, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    # Validate closing price against market price BEFORE closing
    pos = db.query(models.Position).filter(
        models.Position.id == req.position_id,
        models.Position.user_id == current_user.user_id,
        models.Position.status == "OPEN"
    ).first()
    closing_price = req.closing_price
    if pos:
        # Server-authoritative exit price: the same PriceProvider pipeline as entry
        # (live tick -> forming 5m -> completed 5m -> daily close outside hours),
        # with its freshness gates. The client's closing_price never determines the
        # executed price, and a missing/stale price is a clear rejection -- not a
        # silent bypass (the previous WS-only check was skipped whenever no tick
        # existed, letting the client set the exit price arbitrarily).
        from execution_engine import price_monitor
        market_price = price_monitor.resolve_execution_price(pos.ticker)
        if market_price is None:
            raise HTTPException(
                status_code=409,
                detail=f"No fresh market price available for {pos.ticker}; position not closed.",
            )
        closing_price = market_price

    position, error_msg = TradingService.close_position(
        db=db, user_id=current_user.user_id,
        position_id=req.position_id,
        closing_price=closing_price,
        close_type="MANUAL"
    )
    if not position:
        raise HTTPException(status_code=400, detail=error_msg)
    user = db.query(models.User).filter(models.User.user_id == current_user.user_id).first()
    balance = user.virtual_balance if user else 0.0
    return {
        "message": "Position closed",
        "position_id": position.id,
        "realized_pnl": position.realized_pnl,
        "balance": balance,
        "virtual_balance": balance
    }

@app.post("/api/trade/set-limits", dependencies=[Depends(validate_csrf)])
def set_limits(req: schemas.SetLimitsRequest, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    success, msg = TradingService.set_limits(
        db=db, user_id=current_user.user_id,
        position_id=req.position_id,
        take_profit=req.take_profit,
        stop_loss=req.stop_loss
    )
    if not success:
        raise HTTPException(status_code=400, detail=msg)
    return {"message": msg, "position_id": req.position_id}

@app.get("/api/top-9-history")
def get_top_9_history(db: Session = Depends(get_db)):
    # Frontend's hardcoded TRACKER_TICKERS — return history for the actual displayed tickers
    TOP9_TICKERS = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'ICICIBANK', 'BHARTIARTL']
    top_tickers = db.query(models.StockMetadata.ticker, models.StockMetadata.name).filter(
        models.StockMetadata.ticker.in_(TOP9_TICKERS)
    ).all()
    ticker_list = [t for t, n in top_tickers]
    result = {}
    if not ticker_list:
        return result
    all_data = db.query(models.Candle).filter(
        models.Candle.ticker.in_(ticker_list),
        models.Candle.timeframe == '1D',
    ).order_by(models.Candle.ticker, models.Candle.timestamp.desc()).all()
    ticker_data = {}
    for r in all_data:
        if r.ticker not in ticker_data:
            ticker_data[r.ticker] = []
        if len(ticker_data[r.ticker]) < 2:
            ticker_data[r.ticker].append(r)
    name_map = dict(top_tickers)
    for t in ticker_list:
        data = ticker_data.get(t, [])
        n = name_map.get(t, t)
        if len(data) >= 2:
            change = round(data[0].close - data[1].close, 2)
            change_pct = round((change / data[1].close) * 100, 2) if data[1].close else 0
        else:
            change = 0
            change_pct = 0
        result[t] = {"name": n, "current_price": data[0].close if data else 0, "change": change, "change_pct": change_pct}
    return result

# ==================== STOCK DATA RANGE / HISTORY ====================

INDEX_ALIASES_MAP = {
    'NIFTY': ['NIFTY', 'NIFTY50', 'NIFTY 50', '^NSEI'],
    'NIFTY50': ['NIFTY', 'NIFTY50', 'NIFTY 50', '^NSEI'],
    'NIFTY 50': ['NIFTY', 'NIFTY50', 'NIFTY 50', '^NSEI'],
    '^NSEI': ['NIFTY', 'NIFTY50', 'NIFTY 50', '^NSEI'],
    'BANKNIFTY': ['BANKNIFTY', 'NIFTYBANK', 'NIFTY BANK', 'BANK NIFTY', '^NSEBANK'],
    'NIFTYBANK': ['BANKNIFTY', 'NIFTYBANK', 'NIFTY BANK', 'BANK NIFTY', '^NSEBANK'],
    'NIFTY BANK': ['BANKNIFTY', 'NIFTYBANK', 'NIFTY BANK', 'BANK NIFTY', '^NSEBANK'],
    'BANK NIFTY': ['BANKNIFTY', 'NIFTYBANK', 'NIFTY BANK', 'BANK NIFTY', '^NSEBANK'],
    '^NSEBANK': ['BANKNIFTY', 'NIFTYBANK', 'NIFTY BANK', 'BANK NIFTY', '^NSEBANK'],
    'SENSEX': ['SENSEX', 'BSESN', '^BSESN', 'SENSEX.BO'],
    'BSESN': ['SENSEX', 'BSESN', '^BSESN', 'SENSEX.BO'],
    'SENSEX.BO': ['SENSEX', 'BSESN', '^BSESN', 'SENSEX.BO'],
    '^BSESN': ['SENSEX', 'BSESN', '^BSESN', 'SENSEX.BO'],
    'FINNIFTY': ['FINNIFTY', 'NIFTYFIN', 'NIFTY_FIN_SERVICE', 'NIFTY FIN', 'NIFTY FINANCIAL SERVICES', 'NIFTY_FIN_SERVICE.NS', '^CNXFIN'],
    'NIFTYFIN': ['FINNIFTY', 'NIFTYFIN', 'NIFTY_FIN_SERVICE', 'NIFTY FIN', 'NIFTY FINANCIAL SERVICES', 'NIFTY_FIN_SERVICE.NS', '^CNXFIN'],
    'NIFTY_FIN_SERVICE': ['FINNIFTY', 'NIFTYFIN', 'NIFTY_FIN_SERVICE', 'NIFTY FIN', 'NIFTY FINANCIAL SERVICES', 'NIFTY_FIN_SERVICE.NS', '^CNXFIN'],
    'NIFTY FIN': ['FINNIFTY', 'NIFTYFIN', 'NIFTY_FIN_SERVICE', 'NIFTY FIN', 'NIFTY FINANCIAL SERVICES', 'NIFTY_FIN_SERVICE.NS', '^CNXFIN'],
    'NIFTY FINANCIAL SERVICES': ['FINNIFTY', 'NIFTYFIN', 'NIFTY_FIN_SERVICE', 'NIFTY FIN', 'NIFTY FINANCIAL SERVICES', 'NIFTY_FIN_SERVICE.NS', '^CNXFIN'],
    'NIFTY_FIN_SERVICE.NS': ['FINNIFTY', 'NIFTYFIN', 'NIFTY_FIN_SERVICE', 'NIFTY FIN', 'NIFTY FINANCIAL SERVICES', 'NIFTY_FIN_SERVICE.NS', '^CNXFIN'],
    '^CNXFIN': ['FINNIFTY', 'NIFTYFIN', 'NIFTY_FIN_SERVICE', 'NIFTY FIN', 'NIFTY FINANCIAL SERVICES', 'NIFTY_FIN_SERVICE.NS', '^CNXFIN'],
    'MIDCAP': ['MIDCAP', 'MIDCPNIFTY', 'NIFTY MIDCAP 50', 'NIFTY_MIDCAP_50', '^NSEMDCP50'],
    'MIDCPNIFTY': ['MIDCAP', 'MIDCPNIFTY', 'NIFTY MIDCAP 50', 'NIFTY_MIDCAP_50', '^NSEMDCP50'],
    'NIFTY MIDCAP 50': ['MIDCAP', 'MIDCPNIFTY', 'NIFTY MIDCAP 50', 'NIFTY_MIDCAP_50', '^NSEMDCP50'],
    'NIFTY_MIDCAP_50': ['MIDCAP', 'MIDCPNIFTY', 'NIFTY MIDCAP 50', 'NIFTY_MIDCAP_50', '^NSEMDCP50'],
    '^NSEMDCP50': ['MIDCAP', 'MIDCPNIFTY', 'NIFTY MIDCAP 50', 'NIFTY_MIDCAP_50', '^NSEMDCP50'],
    'SMALLCAP': ['SMALLCAP', 'NIFTYSMLCAP100', 'NIFTY SMALLCAP 50', 'NIFTY_SMALLCAP_100', '^CNXSC'],
    'NIFTYSMLCAP100': ['SMALLCAP', 'NIFTYSMLCAP100', 'NIFTY SMALLCAP 50', 'NIFTY_SMALLCAP_100', '^CNXSC'],
    'NIFTY SMALLCAP 50': ['SMALLCAP', 'NIFTYSMLCAP100', 'NIFTY SMALLCAP 50', 'NIFTY_SMALLCAP_100', '^CNXSC'],
    'NIFTY_SMALLCAP_100': ['SMALLCAP', 'NIFTYSMLCAP100', 'NIFTY SMALLCAP 50', 'NIFTY_SMALLCAP_100', '^CNXSC'],
    '^CNXSC': ['SMALLCAP', 'NIFTYSMLCAP100', 'NIFTY SMALLCAP 50', 'NIFTY_SMALLCAP_100', '^CNXSC'],
}

# One page of N DISTINCT candles needs at most N rows per ticker spelling (only one
# row per spelling can exist for a given timestamp), so the fetch is scaled by the
# number of spellings -- but capped, because this box runs on 1 GB with a single
# Gunicorn worker and an index alias can carry up to 7 spellings.
_DEDUPE_FETCH_CAP = 60000


def _dedupe_candles_prefer_canonical(rows, ticker_variants, limit=None):
    """Collapse rows sharing a timestamp to ONE row, preferring the CANONICAL spelling.

    Returns rows DESCENDING by timestamp (the order every caller already expects),
    truncated to `limit` when given.

    `ticker_variants` comes from `_normalize_ticker()`, which puts the primary spelling
    first: for an index alias that is the spelling the user requested (requesting
    NIFTY50 yields [NIFTY50, NIFTY, ...] because it prepends the request), and for an
    equity it is the unsuffixed base (requesting TCS.NS yields [TCS, TCS.NS], so the
    base row wins -- the suffix is only ever a storage variant, never a preference).

    Why this exists: candles() legitimately stores the same trading day / intraday
    bucket under more than one ticker spelling -- TCS and TCS.NS (the yfinance-style
    spelling), or NIFTY and NIFTY50 (an index alias). `_normalize_ticker()` fans the
    query out over every spelling on purpose, so a ticker is found whichever one its
    rows happen to be stored under; but a payload must carry exactly one candle per
    timestamp, or the client receives two bars for the same time with different OHLCV
    (measured on production: TCS 2026-02-23 closes 2626.0986328125 and 2676.3;
    NIFTY/NIFTY50 2026-10-16 closes 23080.35 and 23083.2).

    Determinism: `ticker_variants` is ordered with the canonical spelling first, so
    its rank decides the winner; a row whose spelling is not in the list never
    outranks one that is, and a tie is broken by the higher row id, so the result
    never depends on the order the database returned the rows in.

    Suffixed-only data is preserved: when a timestamp exists only under TCS.NS it is
    kept, because it is simply the only candidate.
    """
    rank = {}
    for i, variant in enumerate(ticker_variants):
        if variant not in rank:
            rank[variant] = i
    unknown = len(rank) + 1

    best = {}
    for r in rows:
        ts = r.timestamp
        current = best.get(ts)
        if current is None:
            best[ts] = r
            continue
        if (rank.get(r.ticker, unknown), -(r.id or 0)) < (rank.get(current.ticker, unknown), -(current.id or 0)):
            best[ts] = r

    out = sorted(best.values(), key=lambda r: r.timestamp, reverse=True)
    if limit is not None and len(out) > limit:
        out = out[:limit]
    return out


_PRESENT_TICKERS_CACHE = {}


def _present_tickers(db, tickers, interval):
    """Return only the ticker spellings that actually hold rows for `interval`.

    WHY: `_normalize_ticker('NIFTY')` returns four spellings — NIFTY, NIFTY50,
    'NIFTY 50', ^NSEI — and every chart query then used `ticker IN (...)`.
    With an IN list there is NO equality on the leading column of
    ix_candles_ticker_tf_ts (ticker, timeframe, timestamp DESC), so PostgreSQL walked
    ix_candles_tf_ts across EVERY ticker and filtered afterwards. Measured on the
    dashboard minichart (2026-11-01, market closed):

        GET /api/stock-data/intraday/paginated?ticker=NIFTY&interval=5m&limit=300
        -> 16.5 s, and the gap checker logged
           "QueryCanceled: canceling statement due to statement timeout"

    Shrinking the list to the spellings that exist (normally just 'NIFTY') turns the
    same query into an index range scan. Cached for an hour per (ticker, interval);
    each probe is a single LIMIT 1 index lookup, so the cost is a few ms.
    """
    try:
        tk = [str(t) for t in tickers]
    except Exception:
        return tickers
    if len(tk) <= 1:
        return tk if isinstance(tickers, list) else list(tk)
    key = (tk[0].upper(), interval)
    now = time.time()
    hit = _PRESENT_TICKERS_CACHE.get(key)
    if hit and (now - hit[0]) < 3600:
        return list(hit[1])
    present = []
    try:
        from sqlalchemy import text as _pst
        for t in tk:
            row = db.execute(_pst(
                "SELECT 1 FROM candles WHERE ticker = :t AND timeframe = :tf LIMIT 1"
            ), {"t": t, "tf": interval}).first()
            if row:
                present.append(t)
    except Exception:
        return tk                      # never guess: fall back to the full list
    if not present:
        present = tk                   # nothing stored yet -> keep the request honest
    _PRESENT_TICKERS_CACHE[key] = (now, tuple(present))
    return present


def _page_fetch_limit(distinct_wanted, ticker_variants):
    """Rows to pull so `distinct_wanted` DISTINCT timestamps can be filled even when
    several spellings duplicate them. Never below `distinct_wanted` (so an extreme
    `limit` behaves exactly as before) and never above the box's cap."""
    spellings = max(1, len(ticker_variants))
    return max(distinct_wanted, min(distinct_wanted * spellings, _DEDUPE_FETCH_CAP))


def _normalize_ticker(ticker: str) -> List[str]:
    t = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
    if t in INDEX_ALIASES_MAP:
        return list(dict.fromkeys([t] + INDEX_ALIASES_MAP[t]))
    variants = [t]
    if '.' not in t:
        variants.append(f"{t}.NS")
    return variants



@app.get("/api/stock-data/range")
@limiter.limit("120/minute")
def get_stock_data_range(request: Request, ticker: str = Query(..., max_length=40), range: str = Query("ALL", max_length=8), db: Session = Depends(get_db)):
    """Rate-limited public route; the payload logic (and its provider writes)
    lives in _stock_data_range_core so /api/stock-data/history-before can reuse
    it without re-entering the limiter."""
    return _stock_data_range_core(ticker, range, db)


def _stock_data_range_core(ticker: str, range: str, db) -> list:
    """Daily OHLCV range. Primary source: candles(1D). Fallback: yfinance → AngelOne (writes to candles).
    Response: list of {"time": "YYYY-MM-DD", "open", "high", "low", "close", "adj_close", "volume"}."""
    db_tickers = _normalize_ticker(ticker)
    ist_now = database.get_ist_now()
    range_days = {"1M": 30, "3M": 90, "6M": 180, "1Y": 365}.get(range.upper())
    clean_ticker = ticker.strip().upper().replace('.NS', '').replace('.BO', '')

    # Opening the daily chart repairs the daily exactly as opening an intraday chart
    # repairs the 5m: rebuild from our own 5m now, and (outside market hours) ask the
    # exchange in the background. Cheap when there is nothing to do -- one indexed
    # count -- which is why it is safe to run on every chart load.
    _ensure_daily_on_open(clean_ticker, db)

    def _get_target_latest_trading_day(now_dt: datetime) -> date:
        d = now_dt.date()
        if d.weekday() < 5 and d not in NSE_HOLIDAYS and (now_dt.hour, now_dt.minute) >= (15, 30):
            return d
        cur = d - timedelta(days=1)
        while cur.weekday() >= 5 or cur in NSE_HOLIDAYS:
            cur -= timedelta(days=1)
        return cur

    def _query_candles_1d():
        q = db.query(models.Candle).filter(
            models.Candle.ticker.in_(db_tickers),
            models.Candle.timeframe == '1D',
            models.Candle.close > 0,
            models.Candle.open > 0,
        )
        if range_days is not None:
            cutoff = ist_now.date() - timedelta(days=range_days)
            q = q.filter(models.Candle.timestamp >= datetime(cutoff.year, cutoff.month, cutoff.day))
        # Fetch one row per spelling so 500 DISTINCT days can still be filled:
        # candles() legitimately holds the same day under e.g. TCS and TCS.NS, and
        # without the scale-up those duplicates ate the page (measured: 500 rows =
        # 442 distinct days for TCS, so 58 days of the oldest history were dropped).
        rows = q.order_by(models.Candle.timestamp.desc()).limit(
            _page_fetch_limit(500, db_tickers)).all()
        return _dedupe_candles_prefer_canonical(rows, db_tickers, limit=500)

    records = _query_candles_1d()

    resolved_exchange = _resolve_ticker_exchange(db, clean_ticker)
    MIN_DAILY_RECORDS = 10 if range.upper() == "ALL" else 5
    target_latest_trading_day = _get_target_latest_trading_day(ist_now)

    # On-demand gap-fill. Two different shortfalls, handled differently:
    #   * the NEWEST DAY is missing or stale -> fetched inline (yfinance, bounded by its
    #     own timeout), because the user's last candle is simply absent;
    #   * only the DEPTH is short (a young listing with two or three sessions) -> pure
    #     background work; blocking a chart load for it buys nothing the user can see.
    # A chart request must never WAIT on AngelOne at all: get_historical_candles blocks on
    # the shared historical limiter for up to _RATE_LIMIT_BACKOFF_SEC (90 s) while a
    # cooldown is active. Measured 2026-10-29: JPL's daily chart blocked the full 90 s and
    # the browser gave up (`http=000`), twice -- exactly the reported "I wait a minute and
    # the graph does not open". A young listing hits it on EVERY open, because its row
    # count is permanently below MIN_DAILY_RECORDS.
    _newest_missing = (not records) or (records[0].timestamp.date() < target_latest_trading_day)
    _depth_short = len(records) < MIN_DAILY_RECORDS
    needs_gap_fill = _newest_missing or _depth_short

    # SEC-02 follow-up: atomically reserve this ticker BEFORE any provider work
    # and take one slot of the process-wide on-demand budget. A concurrent
    # request for the same ticker therefore cannot also start the fill, and the
    # reserve happens only because stored data was found insufficient (so
    # ordinary reads never consume budget).
    _daily_fill_key = f"{clean_ticker}:daily_gapfill"
    _daily_fill_claimed = False
    if needs_gap_fill:
        if _try_reserve_backfill(_daily_fill_key):
            if _try_consume_ondemand_budget():
                _daily_fill_claimed = True
            else:
                _release_backfill(_daily_fill_key)

    if _newest_missing and not _is_yfinance_failed(clean_ticker) and _daily_fill_claimed:
        # OFF THE REQUEST PATH. This used to download up to five years of daily bars
        # from yfinance and COMMIT them before answering, measured 2026-11-05 as
        # 0.72 s (and 2.59 s on another ticker) on any ticker whose daily series was
        # a few days behind -- pure wait on a chart open. The AngelOne ONE_DAY
        # fallback just below was already moved to a background thread for exactly
        # this reason; the yfinance leg was missed. Claim it, start a thread with its
        # OWN session (a request session must never be used after the response) and
        # answer with what is already stored. The next open -- or the chart's own
        # refresh -- sees the filled bars.
        _mr = records[0].timestamp.date() if records else (
            ist_now.date() - timedelta(days=365 * 5 if range.upper() == "ALL"
                                       else (range_days if range_days else 365)))

        def _bg_fill_daily_1d():
            from database import SessionLocal as _SL1D
            from sqlalchemy.dialects.postgresql import insert as _pg_insert
            s1 = _SL1D()
            try:
                _yf_t = _yfinance_ticker(clean_ticker, resolved_exchange)
                _period = ("5y" if len(records) < MIN_DAILY_RECORDS and range.upper() == "ALL"
                           else "1mo" if len(records) < MIN_DAILY_RECORDS else "7d")
                _data, _err = yf_downloader.download_single(
                    _yf_t, period=_period, interval="1d", timeout=8
                )
                if _err is not None or _data is None or _data.empty:
                    return
                if isinstance(_data.columns, pd.MultiIndex):
                    if _yf_t in _data.columns.get_level_values(1):
                        _data = _data.xs(_yf_t, axis=1, level=1)
                    else:
                        _data.columns = _data.columns.get_level_values(0)
                _added = 0
                for _idx, _row in _data.iterrows():
                    _dt = _idx.date() if hasattr(_idx, "date") else _idx
                    if _mr is not None and _dt <= _mr:
                        continue
                    _o = _safe_float(_row.get("Open")); _c = _safe_float(_row.get("Close"))
                    _h = _safe_float(_row.get("High")); _l = _safe_float(_row.get("Low"))
                    _v = _safe_int(_row.get("Volume"))
                    if _o <= 0 or _c <= 0 or _h <= 0 or _l <= 0:
                        continue
                    _ts = datetime(_dt.year, _dt.month, _dt.day, 0, 0, 0)
                    s1.execute(_pg_insert(models.Candle).values(
                        ticker=clean_ticker, timeframe="1D", timestamp=_ts,
                        open=_o, high=max(_o, _h, _c), low=min(_o, _l, _c), close=_c,
                        volume=_v, is_completed=True,
                        data_source="YFINANCE", is_backfilled=True,
                    ).on_conflict_do_update(
                        constraint="uix_candle_key",
                        set_={"open": _o, "high": max(_o, _h, _c),
                              "low": min(_o, _l, _c), "close": _c,
                              "volume": _v, "is_completed": True,
                              "data_source": "YFINANCE"}
                    ))
                    _added += 1
                if _added:
                    s1.commit()
                    print(f"[GapFill 1D] {clean_ticker}: +{_added} candles filled via yfinance (background)")
            except Exception as _e:
                try:
                    s1.rollback()
                except Exception:
                    pass
                print(f"[GapFill 1D] {clean_ticker} yfinance error: {_e}")
            finally:
                try:
                    s1.close()
                except Exception:
                    pass

        try:
            threading.Thread(target=_bg_fill_daily_1d, daemon=True,
                             name="gapfill-1d").start()
        except Exception:
            pass

    # The AngelOne ONE_DAY fallback runs in the BACKGROUND, never inside this request.
    # Calling it inline is what made a chart open block for up to 90 s behind the shared
    # historical limiter (measured 2026-10-29 on JPL: `http=000` after 90 s, twice --
    # the reported "I wait a minute and the graph does not open"). The background path
    # is paced, deduped per ticker and capped at a few concurrent calls, and it writes
    # the very same ANGELONE rows this block used to write. The chart renders the stored
    # bars immediately and the filled ones on the next load.
    records = _query_candles_1d()
    if needs_gap_fill and _daily_fill_claimed:
        _spawn_daily_provider_refresh(clean_ticker)
        try:
            # Depth is a JOB, not a request: the worker paces it, dedupes identical
            # ranges, and promotes a user-opened ticker ahead of the sweep backlog.
            import backfill_jobs as _bj_1d
            _bj_1d.enqueue(
                clean_ticker, "1D",
                datetime.combine(ist_now.date() - timedelta(days=365), datetime.min.time()),
                datetime.combine(ist_now.date(), datetime.min.time()),
                reason="chart_open")
        except Exception:
            pass

    if _daily_fill_claimed:
        # Finalise the reservation: a fill that produced the expected stored
        # candles gets the success cooldown; anything else (empty result or an
        # unexpected error) gets only a short backoff, so a transient failure is
        # retried soon without becoming a retry storm.
        _fresh = bool(records) and records[0].timestamp.date() >= target_latest_trading_day and len(records) >= MIN_DAILY_RECORDS
        _set_backfill_cooldown(_daily_fill_key, _DAILY_HISTORY_FILL_COOLDOWN_SEC if _fresh else _BACKFILL_FAIL_MIN_SEC)

    # Build response using date string format (preserves existing API contract).
    result = [
        {"time": str(r.timestamp.date()), "open": _safe_float(r.open), "high": _safe_float(r.high),
         "low": _safe_float(r.low), "close": _safe_float(r.close),
         "adj_close": _safe_float(r.close), "volume": _safe_int(r.volume)}
        for r in reversed(records)
        if _safe_float(r.open) > 0 and _safe_float(r.close) > 0
    ]
    today = ist_now.date()
    # Only attach live CurrentDayCandle if today is an active trading session and has a valid price
    is_today_trading_session = (today.weekday() < 5 and today not in NSE_HOLIDAYS and (ist_now.hour, ist_now.minute) >= (9, 15))
    if is_today_trading_session:
        live = db.query(models.CurrentDayCandle).filter(
            models.CurrentDayCandle.ticker.in_(db_tickers),
            models.CurrentDayCandle.trading_date == today
        ).first()
        if live and _safe_float(live.current_price) > 0:
            result = [r for r in result if r["time"] != str(live.trading_date)]
            result.append({
                "time": str(live.trading_date),
                "open": _safe_float(live.open),
                "high": _safe_float(live.high),
                "low": _safe_float(live.low),
                "close": _safe_float(live.current_price),
                "adj_close": _safe_float(live.current_price),
                "volume": _safe_int(live.volume)
            })
    return result


# In-memory cache for yfinance intraday results (no DB persistence)
# Key: (ticker, interval) -> (timestamp, list of Candle-like dicts)
_YF_INTRADAY_CACHE_MAX = 200
_yf_intraday_cache: "OrderedDict[Tuple[str, str], Tuple[float, List[Dict]]]" = OrderedDict()
# Per-ticker cooldown: minimum seconds between yfinance fetches for same ticker
_yf_last_fetch: Dict[str, float] = {}
_YF_COOLDOWN = 60  # 60 seconds per ticker

def _get_yf_cache_ttl() -> int:
    """Tiered TTL: 5 min during market hours, 1h off-hours, 6h weekends."""
    now = database.get_ist_now()
    if now.weekday() >= 5:
        return 21600  # 6 hours on weekends
    t = now.time()
    if t >= now.replace(hour=9, minute=15).time() and t <= now.replace(hour=15, minute=30).time():
        return 300    # 5 minutes during market
    return 3600       # 1 hour after market

class _YfCandle:
    """Simple object mimicking Candle model attributes for intraday data."""
    __slots__ = ('ticker', 'timeframe', 'timestamp', 'open', 'high', 'low', 'close', 'volume', 'is_completed')
    def __init__(self, **kwargs):
        for k, v in kwargs.items():
            setattr(self, k, v)


def _yf_intraday_df_to_candles(yf_int, clean_ticker: str, interval: str) -> list:
    """Turn one yfinance intraday-OHLCV DataFrame into the list of _YfCandle
    objects _fetch_yfinance_intraday returns.

    STARTUP-BACKFILL CPU/GIL INVESTIGATION fix: this used to be an inline
    `for idx, row in yf_int.iterrows(): ...` loop -- a DIFFERENT call site
    than the one already fixed for the daily-prefill path (main.py's
    _yf_daily_df_to_candle_rows). _startup_backfill calls this function
    (via _fetch_yfinance_intraday) for ~56 tickers x 2 intervals on an
    always-on daemon thread starting immediately at boot, so the same
    iterrows()-boxes-every-row-into-a-Series cost applies here, at rough
    estimate several hundred thousand rows cumulatively across one full
    startup-backfill run. itertuples() reads each column's own array
    directly, which is cheaper per row for the same output.

    Extracted to a module-level, pure (no I/O) function specifically so
    this transformation's output can be unit-tested directly against the
    previous behavior -- see
    tests/test_intraday_yfinance_itertuples_equivalence.py.

    Semantic equivalence with the previous `row.get(col)` pattern:
      - Series.get('Open') with no explicit default returns None if the
        column is present-but-missing-for-this-row (impossible for a
        regular DataFrame column, which is always fully populated or NaN)
        or if the column doesn't exist at all. getattr(t, 'Open', None) on
        an itertuples() namedtuple replicates BOTH cases: it returns the
        real (possibly NaN) value when the column exists, and None when it
        doesn't -- no pre-filling of missing columns is needed here (unlike
        the daily-prefill fix, which used bare attribute access with no
        default and therefore needed to pre-fill).
      - _safe_float()/_safe_int() (unchanged, not part of this fix) already
        normalize None AND NaN to their `default` argument (0.0 / 0) and
        catch the ValueError int(nan) would otherwise raise -- so, unlike
        the daily-prefill path's quirk, NaN behavior here is identical
        regardless of how the raw value was extracted.
      - The DatetimeIndex value (`idx` from iterrows) is available from
        itertuples() as `t.Index` (index=True, the default) -- NOT omitted
        via index=False, which would make timestamp handling impossible;
        this function's own logic needs it for every row.
    """
    from aggregator import snap_to_nse_session, fix_ohlc
    bucket_min = {"1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240}.get(interval, 5)
    intraday_candles_5min = []
    seen_ts = set()
    for t in yf_int.itertuples(index=True):
        try:
            idx = t.Index
            ts = idx.to_pydatetime() if hasattr(idx, 'to_pydatetime') else idx
            if hasattr(idx, 'tz') and idx.tz is not None:
                ts = ts.astimezone(IST).replace(tzinfo=None)
            else:
                ts = ts.replace(tzinfo=timezone.utc).astimezone(IST).replace(tzinfo=None)
            epoch = int(ts.replace(tzinfo=IST).timestamp())
            snapped_epoch = snap_to_nse_session(epoch, bucket_min)
            snapped_dt = _epoch_to_ist_dt(snapped_epoch)
            o = _safe_float(getattr(t, 'Open', None))
            h = _safe_float(getattr(t, 'High', None))
            l = _safe_float(getattr(t, 'Low', None))
            c = _safe_float(getattr(t, 'Close', None))
            v = _safe_int(getattr(t, 'Volume', None))
            if o is None and h is None and l is None and c is None:
                continue
            o = o or 0.0; h = h or 0.0; l = l or 0.0; c = c or 0.0
            o, h, l, c = fix_ohlc(o, h, l, c)
            if o <= 0 or h <= 0 or l <= 0 or c <= 0:
                continue
            # Deduplicate by snapped timestamp
            ts_key = snapped_dt.strftime("%Y%m%d%H%M")
            if ts_key in seen_ts:
                continue
            seen_ts.add(ts_key)
            intraday_candles_5min.append(_YfCandle(
                ticker=clean_ticker, timeframe=interval, timestamp=snapped_dt,
                open=o, high=h, low=l, close=c, volume=v, is_completed=True,
            ))
        except Exception:
            pass
    return intraday_candles_5min


def _fetch_yfinance_intraday(db, clean_ticker: str, interval: str = "5m", use_bg_semaphore: bool = False, exchange: str = "NSE"):
    """Fetch intraday data from yfinance. No DB persistence — returned in-memory only.
    Uses centralized YFinanceDownloader for consistent error handling and retry.
    Tiered TTL: 5m market hours, 1h off-hours, 6h weekends.
    60s per-ticker cooldown to prevent hammering yfinance."""
    if _is_yfinance_failed(clean_ticker):
        return []
    # Validation removed to allow dynamically fetching valid symbols missing from stocks_temp.json
    now_ts = time.time()
    cache_key = (clean_ticker, interval, exchange)
    if cache_key in _yf_intraday_cache:
        cached_at, cached_data = _yf_intraday_cache[cache_key]
        if now_ts - cached_at < _get_yf_cache_ttl():
            _yf_intraday_cache.move_to_end(cache_key)
            _monitoring["yfinance_cache_hits"] += 1
            return cached_data
    _monitoring["yfinance_cache_misses"] += 1

    # Per-ticker cooldown: skip if fetched within last 60s
    last_fetch = _yf_last_fetch.get(clean_ticker, 0)
    if now_ts - last_fetch < _YF_COOLDOWN:
        if cache_key in _yf_intraday_cache:
            _yf_intraday_cache.move_to_end(cache_key)
            return _yf_intraday_cache[cache_key][1]
        return []

    from aggregator import snap_to_nse_session, fix_ohlc

    yf_ticker = _yfinance_ticker(clean_ticker, exchange=exchange)
    period_map = {"1m": "7d", "5m": "60d", "15m": "60d", "30m": "60d", "1h": "730d"}
    yf_period = period_map.get(interval, "60d")

    # Acquire semaphore (separate pool for background tasks)
    sem = _yf_bg_semaphore if use_bg_semaphore else _yf_semaphore
    _monitoring["yfinance_semaphore_total_waits"] += 1
    sem_timeout = 8 if use_bg_semaphore else 2
    acquired = sem.acquire(blocking=True, timeout=sem_timeout)
    if not acquired:
        _monitoring["yfinance_semaphore_timeouts"] += 1
        print(f"[YFRateLimit] Timeout fetching {yf_ticker} — returning stale data")
        if cache_key in _yf_intraday_cache:
            _yf_intraday_cache.move_to_end(cache_key)
            return _yf_intraday_cache[cache_key][1]
        return []
    try:
        df, error = yf_downloader.download_single(
            yf_ticker, period=yf_period, interval=interval, timeout=4
        )
    finally:
        sem.release()
    _yf_last_fetch[clean_ticker] = time.time()

    if error or df is None or df.empty:
        _monitoring["yfinance_errors"] += 1
        _mark_yfinance_failed(clean_ticker)
        if cache_key in _yf_intraday_cache:
            _yf_intraday_cache.move_to_end(cache_key)
            return _yf_intraday_cache[cache_key][1]
        return []
    _monitoring["yfinance_requests"] += 1

    yf_int = df

    # ── Flatten MultiIndex columns ──
    if isinstance(yf_int.columns, pd.MultiIndex):
        if yf_ticker in yf_int.columns.get_level_values(1):
            yf_int = yf_int.xs(yf_ticker, axis=1, level=1)
        else:
            yf_int.columns = yf_int.columns.get_level_values(0)

    # Snap yfinance timestamps to NSE session-aligned buckets
    intraday_candles_5min = _yf_intraday_df_to_candles(yf_int, clean_ticker, interval)

    # ── Price-level guard: reject bars that belong to a DIFFERENT instrument ──
    # A wrong Yahoo symbol silently returns another index. Measured on production
    # 2026-10-27: `_yfinance_ticker('MIDCAP')` is '^NSEMDCP50', which reports
    # Nifty Midcap 50 (~16,388), while this app's MIDCAP is NIFTY MID SELECT
    # (~13,260) -- a 23 % level difference. Those bars were then merged onto the
    # live-tick bars by the ON CONFLICT upsert (open/low preserved, high/close
    # overwritten), which is exactly how MIDCAP produced 24 % five-minute candles.
    # The LAST fetched bar is compared with the live price for the same ticker:
    # for a correctly mapped symbol they agree to within a fraction of a percent,
    # a wrong instrument is off by tens of percent.
    if intraday_candles_5min:
        try:
            _live_px = 0.0
            try:
                with angelone_service.latest_ticks_lock:
                    _ld = angelone_service.latest_ticks.get(clean_ticker.upper(), {}) or {}
                _live_px = _safe_float(_ld.get("current_price") or _ld.get("current") or 0)
            except Exception:
                _live_px = 0.0
            if _live_px > 0:
                def _bar_ts(b):
                    if isinstance(b, dict):
                        return b.get("timestamp") or b.get("time") or ""
                    return getattr(b, "timestamp", "")
                def _bar_close(b):
                    if isinstance(b, dict):
                        v = b.get("close", b.get("Close", 0))
                    else:
                        v = getattr(b, "close", 0)
                    return _safe_float(v)
                _last = max(intraday_candles_5min, key=_bar_ts)
                _last_close = _bar_close(_last)
                if _last_close > 0:
                    _ratio = _last_close / _live_px
                    if not (0.90 <= _ratio <= 1.10):
                        print(f"[YFGuard] {clean_ticker} {interval}: REJECTED yfinance bars — "
                              f"last close {_last_close:.2f} vs live {_live_px:.2f} "
                              f"({(_ratio - 1) * 100:+.1f}%). Wrong instrument for this symbol.")
                        return []
        except Exception as _g_err:
            print(f"[YFGuard] {clean_ticker} level check skipped: {_g_err}")

    if intraday_candles_5min:
        _yf_intraday_cache[cache_key] = (time.time(), intraday_candles_5min)
        _yf_intraday_cache.move_to_end(cache_key)
        while len(_yf_intraday_cache) > _YF_INTRADAY_CACHE_MAX:
            _yf_intraday_cache.popitem(last=False)

    return intraday_candles_5min



# ── Use unified Candle model for all intraday queries ──────────────────
from aggregator import (
    snap_to_nse_session, is_trading_day, is_market_hour,
    ist_now_naive, fix_ohlc, validate_ohlc, candle_aggregator,
)
from event_bus import event_bus
from exchange_calendar import nse_calendar
from recovery_service import RecoveryService
from live_timeframe_manager import live_timeframe_manager
from candle_cache import candle_cache
from chart_service import ChartService
from resampler import CandleResampler
from retention_service import RetentionService
from monitor import monitor
from validation_service import ValidationService


def _intraday_cutoff(interval: str):
    """Return IST-naive datetime cutoff for intraday DB queries.
    Uses generous windows so weekends/holidays (where last session may be
    2-4+ days ago) never produce an empty result.
    """
    ist_now = database.get_ist_now()
    # 1m: 7 days covers a full trading week + weekend gap
    # 5m: 65 days covers 2 months of data on first load
    # 15m/30m: 45/90 days, 1h: 120 days
    days_back = {"1m": 7, "5m": 65, "15m": 45, "30m": 90, "1h": 120, "4h": 180}.get(interval, 10)
    return ist_now - timedelta(days=days_back)


# History-depth detection for get_intraday_paginated. `_intraday_cutoff()` is
# the per-timeframe window the endpoint queries and mirrors the retention tiers
# (config/retention_policy.py: 5m keeps the newest 60 NSE sessions, 15m/30m the
# next bands, 1h the 180-365 band). A ticker whose OLDEST stored candle is newer
# than that window (by more than this grace) is missing its deep history -- a gap
# the tip/internal checks cannot detect while the market is closed, because no
# new ticks arrive to reveal it. Backfill is bounded to the same window and
# remains cooldown-guarded.
_INTRADAY_DEPTH_GRACE_DAYS = 2


_SYNC_REPAIR_MAX_SESSIONS = int(os.getenv("SYNC_REPAIR_MAX_SESSIONS", "20"))
# A ticker can still hold unfillable no-trade buckets, so `has_missing` stays true
# and the synchronous repair would re-fetch on EVERY open (measured: TATACAP
# 6-18s per open, every time). This cooldown re-checks a ticker at most once per
# window; the background worker still covers it.
# 120 s, not 600. Ten minutes meant that after ANY repair attempt the fast
# on-open sync repair was skipped ("cooldown active"), so the ticker fell back to
# the queue and the visitor waited tens of seconds for the new session's bars.
_SYNC_REPAIR_COOLDOWN_SEC = int(os.getenv("SYNC_REPAIR_COOLDOWN_SEC", "120"))


def _spawn_ondemand_fill(ticker: str, interval: str, fill_start, now) -> None:
    """Run a provider fill on a daemon thread -- never `background_tasks`.

    Starlette awaits background tasks before the ASGI call completes, so
    `background_tasks.add_task(perform_on_demand_backfill, ...)` still made the browser
    wait for the whole fetch: measured 2026-10-29, TATACAP's 15m chart took 18.5 s while
    serving 600 bars that were already stored. A thread returns the chart at once.
    """
    def _run():
        try:
            perform_on_demand_backfill(ticker, interval, fill_start, now)
        except Exception as e:
            print(f"[GapFill] background fill {ticker} {interval} error: {e}")

    try:
        threading.Thread(target=_run, daemon=True,
                         name=f"ondemand-{ticker}-{interval}").start()
    except Exception as e:
        print(f"[GapFill] could not start fill thread for {ticker} {interval}: {e}")


def _sync_repair_recent_bg(ticker: str, now, sync_key: str) -> None:
    """Run `_sync_repair_recent` off the request path.

    Owns its own DB session (the request's session is closed as soon as the
    response is sent) and applies the same cooldown bookkeeping the inline version
    did, so a failing provider still backs off instead of retry-storming.
    """
    from database import SessionLocal
    from historical_service import BACKGROUND_PROVIDER_SLOTS
    # Do not add another thread to the provider queue: each waiter holds a DB session
    # while it blocks, and enough of them exhaust the pool so that every request --
    # including /api/health -- waits pool_timeout. If the slots are taken, this ticker
    # simply stays with the job queue, which retries it with priority.
    _got_slot = BACKGROUND_PROVIDER_SLOTS.acquire(blocking=False)
    if not _got_slot:
        # A CHART OPEN IS A REAL PERSON WAITING, so wait briefly for a slot instead
        # of abandoning the fill. Measured 2026-11-06: three tickers opened in a row
        # were each skipped with "2 background provider slot(s) busy" and their
        # charts stayed on bars from 26 Oct / 30 Oct / 2 Nov -- the single most
        # common way a visitor sees a missing candle. Safe: the DB session is opened
        # AFTER the slot is held (see below), so waiting here cannot tie up a pool
        # connection, which is the reason the non-blocking check existed.
        try:
            _got_slot = BACKGROUND_PROVIDER_SLOTS.acquire(
                timeout=float(os.getenv("SYNC_REPAIR_SLOT_WAIT_SEC", "2.0")))
        except Exception:
            _got_slot = False
    if not _got_slot:
        print(f"[SyncRepair] {ticker} 5m skipped: {BACKGROUND_PROVIDER_SLOTS._initial_value} "
              f"background provider slot(s) busy")
        return
    _db = SessionLocal()
    try:
        if _sync_repair_recent(_db, ticker, now):
            _set_backfill_cooldown(sync_key, _SYNC_REPAIR_COOLDOWN_SEC)
        else:
            _set_backfill_cooldown(sync_key, _BACKFILL_FAIL_MIN_SEC)
    except Exception as e:
        print(f"[SyncRepair] background error for {ticker}: {e}")
    finally:
        try:
            _db.close()
        except Exception:
            pass
        try:
            BACKGROUND_PROVIDER_SLOTS.release()
        except Exception:
            pass


def _sync_repair_recent(db, ticker, now) -> int:
    """Fetch and PERSIST the recent missing 5m range synchronously (bounded).

    The async dispatch elsewhere only SCHEDULES a repair, so the first visitor saw
    a gap until the worker reached it -- and a job can be starved by the shared
    provider cooldown (measured: TATACAP's genuine 8-session hole, 581 buckets,
    persisted 0 after 4 attempts in 4 hours). 5m is the source of truth for every
    intraday timeframe, so filling it here fixes 5m/15m/30m/1h/4h at once.

    Bounded to the most recent _SYNC_REPAIR_MAX_SESSIONS sessions so the request
    never blocks on a long historical fetch; anything older stays with the worker.
    Returns the number of provider requests spent (0 when nothing was needed).
    """
    import backfill_jobs as bj
    try:
        s, e = _stable_job_range("5m", now)
        missing, _ranges = bj.missing_ranges(db, ticker, "5m", s, e, now=now)
        if not missing:
            return 0
        keep = set(sorted({b.date() for b in missing})[-_SYNC_REPAIR_MAX_SESSIONS:])
        recent = {b for b in missing if b.date() in keep}
        if not recent:
            return 0
        start = min(recent)
        end = max(recent) + timedelta(minutes=5)
        from aggregator import batch_flush_candles
        if not historical_service.is_logged_in:
            historical_service.login()
        candles = historical_service.get_historical_candles(
            ticker=ticker, exchange="NSE", interval="FIVE_MINUTE",
            from_date=start, to_date=end, raise_on_error=True, priority=True) or []
        if candles:
            batch_flush_candles([{
                "ticker": ticker, "timeframe": "5m",
                "timestamp": c["timestamp"], "open": c["open"], "high": c["high"],
                "low": c["low"], "close": c["close"], "volume": c["volume"],
                "is_completed": True, "data_source": "ANGELONE", "is_backfilled": True,
            } for c in candles])
        print(f"[SyncRepair] {ticker} 5m: fetched {len(candles)} candle(s) for "
              f"{start}..{end} ({len(recent)} missing bucket(s), {len(keep)} session(s))")
        return 1
    except Exception as exc:
        print(f"[SyncRepair] {ticker} 5m skipped: {exc}")
        return 0


def _stable_job_range(interval: str, now):
    """Session-aligned, now-independent bounds for a backfill job.

    The job's dedup key includes range_start/range_end. Passing a raw `now` made
    that key differ on every sweep pass, so the partial unique index never matched
    and the same ticker accumulated a new job row per pass (measured live: 4 rows
    for each of 6 tickers, 7 distinct range_end values across 337 rows).

    Snapping to whole days makes the key stable, so a repeat request for the same
    window reuses the open job. This cannot merge distinct repairs or lose
    intervals: the window is a SUPERSET of what is missing, and the worker
    recomputes the exact missing buckets inside it every run. Different tickers or
    intervals still produce different keys.
    """
    start = _intraday_cutoff(interval)
    return (datetime.combine(start.date(), datetime.min.time()),
            datetime.combine(now.date(), datetime.max.time()))


def _merge_live_5m(data: list, pending_candle, forming_candle) -> list:
    """Merge the aggregator's live 5m state onto the persisted rows, keyed by
    bucket timestamp. Kept pure so it can be unit-tested.

    * `pending_candle` -- a bucket that has already closed but is still inside the
      60s late-tick buffer (not yet persisted). Included only when no persisted
      row exists for its timestamp, so the persisted row always wins and the same
      candle can never be appended twice.
    * `forming_candle` -- the still-open current bucket. Replaces the row for its
      own timestamp when one exists, else appended only when it is newer than the
      last row.

    Returns `data` (same list object) kept ascending by time. Never fabricates a
    candle -- both inputs come from the aggregator and may be None."""
    if pending_candle:
        if not any(c.get("time") == pending_candle["time"] for c in data):
            data.append(pending_candle)
    if forming_candle:
        idx = next((i for i, c in enumerate(data) if c.get("time") == forming_candle["time"]), None)
        if idx is not None:
            data[idx] = forming_candle
        elif forming_candle["time"] > (data[-1]["time"] if data else 0):
            data.append(forming_candle)
    if data:
        data.sort(key=lambda c: c.get("time", 0))
    return data


@app.get("/api/stock-data/intraday")
@limiter.limit("240/minute")
def get_stock_data_intraday(request: Request, ticker: str = Query(..., max_length=40), interval: str = Query("5m", max_length=8), after: int = Query(None), db: Session = Depends(get_db)):
    """Legacy intraday endpoint redirected to ChartService (read-only, cached)."""
    clean = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
    if _chart_service is None:
        return []
    
    start_ts = after
    if start_ts is None:
        start_ts = _ts_to_epoch(_intraday_cutoff(interval))
        
    # Pass 'after' as 'start' timestamp
    result = _chart_service.get_chart(clean, interval, start=start_ts, limit=5000)
    
    # The frontend expects an array of candle objects for this endpoint
    if isinstance(result, dict) and "candles" in result:
        return result["candles"]
    elif isinstance(result, list):
        return result
    return []


def _resample_gap_fill(clean: str, target_tf: str, stored_candles: list, db_tickers: list, db) -> list:
    """
    Build complete 1W or 1M chart data using a layered strategy:

    For 1W:
      Layer 1 (oldest) : stored 1W candles already in DB
      Layer 2 (gap)    : missing 1W candles fetched from yfinance interval='1wk', STORED permanently to DB
      Layer 3 (recent) : DB 1D candles resampled → 1W on the fly (display only, not stored)

    For 1M:
      Layer 1 (oldest) : stored 1M candles already in DB
      Layer 2 (middle) : stored 1W candles (from DB) resampled → 1M on the fly
      Layer 3 (recent) : DB 1D candles resampled → 1M on the fly

    Only real fetched weekly candles (from yfinance interval='1wk') are stored back to DB.
    Resampled candles (1D→1W, 1W→1M, 1D→1M) are display-only and never stored.
    """
    from resampler import CandleResampler
    import pandas as pd

    today_ist = get_ist_now().date()
    from sqlalchemy.dialects.postgresql import insert as pg_insert

    def _to_candle_dict(r):
        ts = r.timestamp if isinstance(r.timestamp, datetime) else datetime.combine(r.timestamp, datetime.min.time())
        return {"timestamp": ts, "open": _safe_float(r.open), "high": _safe_float(r.high),
                "low": _safe_float(r.low), "close": _safe_float(r.close), "volume": _safe_int(r.volume)}

    def _resampled_epoch(c) -> int:
        ts = c.get("timestamp")
        if isinstance(ts, datetime):
            if ts.tzinfo is not None:
                ts = ts.replace(tzinfo=None)
            # Align weekly to Monday 00:00:00 IST for consistent matching with yfinance & DB
            d = ts.date()
            if target_tf == "1W":
                d = d - timedelta(days=d.weekday())
                ts = datetime(d.year, d.month, d.day, 0, 0, 0)
            elif target_tf == "1M":
                ts = datetime(d.year, d.month, 1, 0, 0, 0)
            return int(ts.replace(tzinfo=IST).timestamp())
        return int(ts) if ts else 0

    def _merge_into(base_dict: dict, resampled_list: list, max_stored_ts: int):
        """Merge resampled candles into base_dict. Resampled 1D candles update recent
        periods, while preserving older historical stored bars."""
        added = 0
        for c in resampled_list:
            ep = _resampled_epoch(c)
            if ep <= 0:
                continue
            candle = {"time": ep, "open": float(c.get("open", 0)), "high": float(c.get("high", 0)),
                      "low": float(c.get("low", 0)), "close": float(c.get("close", 0)),
                      "volume": int(c.get("volume", 0))}
            base_dict[ep] = candle
            added += 1
        return added

    # ── LAYER 1: stored candles already in DB (1W base for 1W chart; 1M base for 1M chart) ──
    stored_dict = {c["time"]: c for c in stored_candles}
    max_stored_ts = max(stored_dict.keys()) if stored_dict else 0
    min_stored_ts = min(stored_dict.keys()) if stored_dict else 0

    # A young listing has no weekly/monthly series of its own -- its 1W/1M chart IS the
    # 1D series resampled -- so an inline 'max' download buys nothing and cost 20 s on
    # JPL's first open. Below 60 daily rows the fill is left to
    # _weekly_monthly_backfill, which runs it in the background. Computed ONCE, before
    # either branch, because both use it (reading it from the 1M branch while it was
    # defined inside the 1W branch raised NameError -> HTTP 500 on 1M).
    try:
        _daily_rows = db.query(func.count(models.Candle.id)).filter(
            models.Candle.ticker.in_(db_tickers),
            models.Candle.timeframe == '1D',
        ).scalar() or 0
    except Exception:
        _daily_rows = 10 ** 6          # unknown -> behave as before (no regression)
    _too_young_for_inline = _daily_rows < 60

    # ── LAYER 2 (1W only): fill gaps in stored 1W using yfinance interval='1wk' ────────────
    # These are REAL weekly OHLCV candles (not resampled), so we store them permanently to DB.
    if target_tf == "1W":
        last_stored_date = (datetime.utcfromtimestamp(max_stored_ts).date()
                            if max_stored_ts else None)
        first_stored_date = (datetime.utcfromtimestamp(min_stored_ts).date()
                             if min_stored_ts else None)
        five_yr_cutoff = date(today_ist.year - 5, today_ist.month, today_ist.day)
        # Tail vs depth, exactly like the daily path (measured 2026-10-29: JPL's first
        # 1W open took 20 s because a young listing can never satisfy `len < 150`, so a
        # 'max' yfinance download ran on EVERY 1W open). Only a missing TAIL is worth an
        # inline fetch; depth is `_weekly_monthly_backfill`'s job, in the background.
        _weekly_tail_gap = (
            last_stored_date is None or (today_ist - last_stored_date).days > 14
        )
        # Need to fill if stored 1W ends more than 14 days ago (tail gap) OR earliest stored 1W is missing 2-5 yr history
        need_weekly_fill = (
            _weekly_tail_gap or
            first_stored_date is None or
            first_stored_date > five_yr_cutoff or
            len(stored_dict) < 150
        )
        _resample_weekly_key = f"{clean}:resample1W"
        _weekly_claimed = False
        _weekly_got_data = False
        # depth guard (`_too_young_for_inline`) is computed once, above both branches
        if _weekly_tail_gap and not _too_young_for_inline and not _is_yfinance_failed(clean):
            if _try_reserve_backfill(_resample_weekly_key):
                if _try_consume_ondemand_budget():
                    _weekly_claimed = True
                else:
                    _release_backfill(_resample_weekly_key)
        if _weekly_claimed:
            try:
                yf_sym = _yfinance_ticker(clean)
                # A chart request must not queue behind yfinance: waiting 20 s for the
                # shared semaphore and then 15 s for a 'max' download turned a 1W open
                # into a 35 s hang. If the semaphore is busy, skip -- the next open (or
                # a background pass) fills it.
                acquired = _yf_semaphore.acquire(blocking=True, timeout=1.0)
                if acquired:
                    try:
                        df_w = yf.download(yf_sym, period='max', interval='1wk',
                                           progress=False, auto_adjust=True, timeout=5)
                    finally:
                        _yf_semaphore.release()

                    if df_w is not None and not df_w.empty:
                        _weekly_got_data = True
                        if isinstance(df_w.columns, pd.MultiIndex):
                            df_w.columns = df_w.columns.get_level_values(0)
                        to_store_db = []  # completed weeks to persist
                        for idx, row in df_w.iterrows():
                            ts = idx.to_pydatetime() if hasattr(idx, 'to_pydatetime') else idx
                            ts = ts.replace(tzinfo=None) if getattr(ts, 'tzinfo', None) else ts
                            d = ts.date()
                            mon = d - timedelta(days=d.weekday())
                            ts_day = datetime(mon.year, mon.month, mon.day, 0, 0, 0)
                            ep = int(ts_day.replace(tzinfo=IST).timestamp())
                            o = float(row.get('Open', 0) or 0)
                            h = float(row.get('High', 0) or 0)
                            l = float(row.get('Low', 0) or 0)
                            c_val = float(row.get('Close', 0) or 0)
                            v = int(row.get('Volume', 0) or 0)
                            if o <= 0 or c_val <= 0:
                                continue
                            rh, rl = max(o, h, c_val), min(o, l, c_val)
                            candle = {"time": ep, "open": o, "high": rh, "low": rl,
                                      "close": c_val, "volume": v}
                            # Add to in-memory dict
                            stored_dict[ep] = candle
                            # Persist completed weeks
                            week_end = mon + timedelta(days=6)
                            if week_end < today_ist:
                                to_store_db.append((ts_day, o, rh, rl, c_val, v))
                        if to_store_db:
                            try:
                                for ts_d, ro, rh, rl, rc, rv in to_store_db:
                                    db.execute(pg_insert(models.Candle).values(
                                        ticker=clean, timeframe='1W', timestamp=ts_d,
                                        open=ro, high=rh, low=rl, close=rc, volume=rv,
                                        is_completed=True, data_source='YFINANCE', is_backfilled=True,
                                    ).on_conflict_do_nothing(constraint="uix_candle_key"))
                                db.commit()
                                max_stored_ts = max(stored_dict.keys()) if stored_dict else 0
                                print(f"[GapFill] {clean} 1W: stored {len(to_store_db)} weekly candles to DB")
                            except Exception as _pe:
                                db.rollback()
                                print(f"[GapFill] {clean} 1W: DB store error: {_pe}")
            except Exception as e:
                print(f"[GapFill] {clean} 1W yfinance fetch error: {e}")
                _set_backfill_cooldown(_resample_weekly_key, _BACKFILL_FAIL_MIN_SEC)
            else:
                _set_backfill_cooldown(_resample_weekly_key,
                                       _DAILY_HISTORY_FILL_COOLDOWN_SEC if _weekly_got_data else _BACKFILL_FAIL_MIN_SEC)

    # ── LAYER 2 (1M only): fill 1M history from yfinance or resample stored 1W ────────────
    if target_tf == "1M":
        last_stored_m = (datetime.utcfromtimestamp(max_stored_ts).date() if max_stored_ts else None)
        first_stored_m = (datetime.utcfromtimestamp(min_stored_ts).date() if min_stored_ts else None)
        ten_yr_cutoff = date(today_ist.year - 10, today_ist.month, today_ist.day)
        # Same tail-vs-depth split as 1W above: a young listing must not pay a 'max'
        # monthly download on every 1M open.
        _monthly_tail_gap = (
            last_stored_m is None or (today_ist - last_stored_m).days > 45
        )
        need_monthly_fill = (
            _monthly_tail_gap or
            first_stored_m is None or
            first_stored_m > ten_yr_cutoff or
            len(stored_dict) < 60
        )
        _resample_monthly_key = f"{clean}:resample1M"
        _monthly_claimed = False
        _monthly_got_data = False
        # Same depth guard as 1W above (computed once, before both branches).
        _too_young_for_inline_m = _too_young_for_inline
        if _monthly_tail_gap and not _too_young_for_inline_m and not _is_yfinance_failed(clean):
            if _try_reserve_backfill(_resample_monthly_key):
                if _try_consume_ondemand_budget():
                    _monthly_claimed = True
                else:
                    _release_backfill(_resample_monthly_key)
        if _monthly_claimed:
            try:
                yf_sym = _yfinance_ticker(clean)
                # Same rule as the weekly path above: never queue a chart request behind
                # the shared yfinance semaphore (was timeout=20 + download 15).
                acquired = _yf_semaphore.acquire(blocking=True, timeout=1.0)
                if acquired:
                    try:
                        df_m = yf.download(yf_sym, period='max', interval='1mo',
                                           progress=False, auto_adjust=True, timeout=5)
                    finally:
                        _yf_semaphore.release()

                    if df_m is not None and not df_m.empty:
                        _monthly_got_data = True
                        if isinstance(df_m.columns, pd.MultiIndex):
                            df_m.columns = df_m.columns.get_level_values(0)
                        to_store_m_db = []
                        for idx, row in df_m.iterrows():
                            ts = idx.to_pydatetime() if hasattr(idx, 'to_pydatetime') else idx
                            ts = ts.replace(tzinfo=None) if getattr(ts, 'tzinfo', None) else ts
                            ts_month = datetime(ts.year, ts.month, 1, 0, 0, 0)
                            ep = int(ts_month.replace(tzinfo=IST).timestamp())
                            o = float(row.get('Open', 0) or 0)
                            h = float(row.get('High', 0) or 0)
                            l = float(row.get('Low', 0) or 0)
                            c_val = float(row.get('Close', 0) or 0)
                            v = int(row.get('Volume', 0) or 0)
                            if o <= 0 or c_val <= 0:
                                continue
                            rh, rl = max(o, h, c_val), min(o, l, c_val)
                            candle = {"time": ep, "open": o, "high": rh, "low": rl,
                                      "close": c_val, "volume": v}
                            stored_dict[ep] = candle
                            if ts_month.date() < date(today_ist.year, today_ist.month, 1):
                                to_store_m_db.append((ts_month, o, rh, rl, c_val, v))
                        if to_store_m_db:
                            try:
                                for ts_m_dt, ro, rh, rl, rc, rv in to_store_m_db:
                                    db.execute(pg_insert(models.Candle).values(
                                        ticker=clean, timeframe='1M', timestamp=ts_m_dt,
                                        open=ro, high=rh, low=rl, close=rc, volume=rv,
                                        is_completed=True, data_source='YFINANCE', is_backfilled=True,
                                    ).on_conflict_do_nothing(constraint="uix_candle_key"))
                                db.commit()
                                max_stored_ts = max(stored_dict.keys()) if stored_dict else 0
                                print(f"[GapFill] {clean} 1M: stored {len(to_store_m_db)} monthly candles to DB")
                            except Exception as _pe:
                                db.rollback()
                                print(f"[GapFill] {clean} 1M: DB store error: {_pe}")
            except Exception as e:
                print(f"[GapFill] {clean} 1M yfinance fetch error: {e}")
                _set_backfill_cooldown(_resample_monthly_key, _BACKFILL_FAIL_MIN_SEC)
            else:
                _set_backfill_cooldown(_resample_monthly_key,
                                       _DAILY_HISTORY_FILL_COOLDOWN_SEC if _monthly_got_data else _BACKFILL_FAIL_MIN_SEC)

        # Also resample stored 1W → 1M to fill the middle period
        db_1w = db.query(models.Candle).filter(
            models.Candle.ticker.in_(db_tickers),
            models.Candle.timeframe == "1W",
        ).order_by(models.Candle.timestamp.asc()).all()
        if db_1w:
            weekly_dicts = [_to_candle_dict(r) for r in db_1w]
            try:
                from_1w = CandleResampler.resample_5m_to(weekly_dicts, "1M")
                _merge_into(stored_dict, from_1w, max_stored_ts)
                print(f"[GapFill] {clean} 1M: merged {len(from_1w)} candles from 1W resample")
            except Exception as e:
                print(f"[GapFill] {clean} 1M: 1W resample error: {e}")

    # ── LAYER 3 (both): resample DB 1D → target_tf for the recent tail ───────────────────────
    db_1d = db.query(models.Candle).filter(
        models.Candle.ticker.in_(db_tickers),
        models.Candle.timeframe == "1D",
    ).order_by(models.Candle.timestamp.asc()).all()
    daily_dicts = [_to_candle_dict(r) for r in db_1d]

    if daily_dicts:
        daily_dicts.sort(key=lambda d: d["timestamp"])
        try:
            from_1d = CandleResampler.resample_5m_to(daily_dicts, target_tf)
            n = _merge_into(stored_dict, from_1d, max_stored_ts)
            if n:
                print(f"[GapFill] {clean} {target_tf}: +{n} candles from 1D resample (recent tail)")
        except Exception as e:
            print(f"[GapFill] {clean} {target_tf}: 1D resample error: {e}")

    if not stored_dict:
        return stored_candles

    merged_candles = sorted(stored_dict.values(), key=lambda c: c["time"])
    return merged_candles


@app.get("/api/stock-data/weekly")
@limiter.limit("120/minute")
def get_weekly_intraday_candles_5min(request: Request, ticker: str = Query(..., max_length=40), db: Session = Depends(get_db)):
    """Rate-limited public route; payload logic in _weekly_candles_core."""
    return _weekly_candles_core(ticker, db)


def _weekly_candles_core(ticker: str, db) -> list:
    clean = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
    db_tickers = _normalize_ticker(ticker)
    # 1. Stored 1W candles (the historical base)
    stored_rows = db.query(models.Candle).filter(
        models.Candle.ticker.in_(db_tickers),
        models.Candle.timeframe == "1W",
    ).order_by(models.Candle.timestamp.asc()).all()
    stored = [{"time": _ts_to_epoch(r.timestamp), "open": _safe_float(r.open),
               "high": _safe_float(r.high), "low": _safe_float(r.low),
               "close": _safe_float(r.close), "volume": _safe_int(r.volume)} for r in stored_rows]
    # 2. Fill gap to today via 1D resample (uses DB 1D first, then yfinance for remainder)
    return _resample_gap_fill(clean, "1W", stored, db_tickers, db)


@app.get("/api/stock-data/monthly")
@limiter.limit("120/minute")
def get_monthly_intraday_candles_5min(request: Request, ticker: str = Query(..., max_length=40), db: Session = Depends(get_db)):
    """Rate-limited public route; payload logic in _monthly_candles_core."""
    return _monthly_candles_core(ticker, db)


def _monthly_candles_core(ticker: str, db) -> list:
    clean = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
    db_tickers = _normalize_ticker(ticker)
    # 1. Stored 1M candles (the historical base)
    stored_rows = db.query(models.Candle).filter(
        models.Candle.ticker.in_(db_tickers),
        models.Candle.timeframe == "1M",
    ).order_by(models.Candle.timestamp.asc()).all()
    stored = [{"time": _ts_to_epoch(r.timestamp), "open": _safe_float(r.open),
               "high": _safe_float(r.high), "low": _safe_float(r.low),
               "close": _safe_float(r.close), "volume": _safe_int(r.volume)} for r in stored_rows]
    # 2. Fill gap to today via 1D resample (uses DB 1D first, then yfinance for remainder)
    return _resample_gap_fill(clean, "1M", stored, db_tickers, db)


@app.get("/api/stock-data/history-before")
@limiter.limit("120/minute")
def get_history_before(request: Request, ticker: str = Query(..., max_length=40), timeframe: str = Query("1W", max_length=10), before: int = Query(None), limit: int = Query(1500, ge=1, le=50000), db: Session = Depends(get_db)):
    """Paginated historical candles for 1W/1M and higher timeframes.

    SEC-02: calls the *_core helpers (not the rate-limited routes) so one HTTP
    request is counted once, and the provider side stays bounded by the
    per-ticker cooldown inside those helpers."""
    clean = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
    tf_upper = timeframe.upper()
    if tf_upper in ("1W", "WEEKLY", "W"):
        candles = _weekly_candles_core(clean, db)
    elif tf_upper in ("1M", "MONTHLY", "M"):
        candles = _monthly_candles_core(clean, db)
    elif tf_upper in ("1D", "DAILY", "D"):
        # 1D daily
        daily_res = _stock_data_range_core(clean, "ALL", db)
        candles = []
        for r in daily_res:
            t_str = r.get("time")
            try:
                dt = datetime.strptime(t_str, "%Y-%m-%d")
                ep = int(dt.replace(tzinfo=IST).timestamp())
                candles.append({"time": ep, "open": r.get("open"), "high": r.get("high"), "low": r.get("low"), "close": r.get("close"), "volume": r.get("volume", 0)})
            except Exception:
                continue
    else:
        candles = []

    if before is not None:
        candles = [c for c in candles if c.get("time", 0) < before]
    
    has_more = len(candles) > limit
    if limit and len(candles) > limit:
        candles = candles[-limit:]
    
    return {"data": candles, "has_more": has_more}


# Candle save endpoint removed — aggregator writes intraday_candles_5min directly via batch_flush_intraday_candles_5min.
# Keeping any user-writable candle endpoint is a security risk (fake intraday_candles_5min on all charts).

# ==================== NEW CHART SERVICE ENDPOINT ====================

@app.get("/api/stock-data/chart")
@limiter.limit("240/minute")
def get_chart_service(request: Request, ticker: str = Query(..., max_length=40), timeframe: str = Query("5m", max_length=10),
                      start: int = Query(None), end: int = Query(None),
                      limit: int = Query(5000, ge=1, le=50000)):
    """Seamless chart endpoint using ChartService (read-only, cached).
    Merges live + cached + stored + resampled data into one continuous response."""
    clean = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
    if _chart_service is None:
        return {"intraday_candles_5min": [], "metadata": {"error": "ChartService not initialized"}}
    return _chart_service.get_chart(clean, timeframe, start, end, limit)


# ==================== PAGINATED / CACHE-OPTIMIZED ENDPOINTS ====================

@app.get("/api/stock-data/candle/latest")
@limiter.limit("240/minute")
def get_latest_candle(request: Request, ticker: str = Query(..., max_length=40), interval: str = Query("5m", max_length=8), db: Session = Depends(get_db)):
    """Return the latest completed candle for WS reconnect candle recovery
    (single indexed row read; no provider work)."""
    db_tickers = _normalize_ticker(ticker)
    
    if interval in INTRADAY_TFS:
        record = db.query(models.Candle).filter(
            models.Candle.ticker.in_(db_tickers),
            models.Candle.timeframe == interval,
            models.Candle.close > 0,
        ).order_by(models.Candle.timestamp.desc()).first()
        if record:
            return {"time": _ts_to_epoch(record.timestamp), "open": _safe_float(record.open), "high": _safe_float(record.high), "low": _safe_float(record.low), "close": _safe_float(record.close), "volume": _safe_int(record.volume)}
    elif interval in ["1d", "1D"]:
        record = db.query(models.Candle).filter(
            models.Candle.ticker.in_(db_tickers),
            models.Candle.timeframe == '1D',
            models.Candle.close > 0,
        ).order_by(models.Candle.timestamp.desc()).first()
        if record:
            return {"time": _ts_to_epoch(record.timestamp), "open": _safe_float(record.open), "high": _safe_float(record.high), "low": _safe_float(record.low), "close": _safe_float(record.close), "volume": _safe_int(record.volume)}
    return {}


@app.get("/api/stock-data/intraday/paginated")
@limiter.limit("120/minute")
def _intraday_paginated_route(request: Request, ticker: str = Query(..., max_length=40), interval: str = Query("5m", max_length=8), before: int = Query(None), after: int = Query(None), limit: int = Query(1500, ge=1, le=50000), background_tasks: BackgroundTasks = None, db: Session = Depends(get_db)):
    """Rate-limited public route. The body stays in `get_intraday_paginated`
    (which the test-suite and other in-process callers invoke directly); slowapi
    requires a `Request` argument, so the route must be a separate function."""
    return get_intraday_paginated(ticker=ticker, interval=interval, before=before,
                                  after=after, limit=limit,
                                  background_tasks=background_tasks, db=db,
                                  request=request)


_TF_5M_RATIO = {"15m": 3, "30m": 6, "1h": 12, "4h": 48}


class _CandleView:
    """Attribute shim so resampled dicts flow through the existing serializer."""
    __slots__ = ("timestamp", "open", "high", "low", "close", "volume")

    def __init__(self, d):
        self.timestamp = d["timestamp"]
        self.open = d["open"]
        self.high = d["high"]
        self.low = d["low"]
        self.close = d["close"]
        self.volume = d.get("volume") or 0


# Source tiers per derived timeframe, FINEST FIRST. Each tier is resampled up
# into the target and only fills timestamps no finer tier already produced, so
# the served series is exactly the retention pyramid:
#   5m (newest ~60 sessions) -> 15m (~61-120) -> 30m (~121-180) -> 1h (~181-365)
# The stored copy of the target itself is the last tier (deep history).
#
# WHY THIS EXISTS (2026-12-06): the previous version only used TWO tiers -- 5m
# plus the stored target. Retention moves 5m into 15m at 60 sessions and 15m
# into 30m at 120, so the stored 30m copy stops ~120 sessions back while 5m
# starts ~60 sessions back. The 60-120 session band (which lives in 15m) was
# therefore served by NEITHER tier: opening TATACAP on 30m showed 05 Mar-19 Jun
# and then 25 Sep onward with a three-month hole in the middle. Same for 1h
# (the 30m and 15m bands were invisible). The cascade below closes that seam.
_TF_SOURCE_TIERS = {
    "15m": ("5m", "15m"),
    "30m": ("5m", "15m", "30m"),
    "1h": ("5m", "15m", "30m", "1h"),
    "4h": ("5m", "15m", "30m", "1h", "4h"),
}
_TF_STEP_MIN = {"1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240}


def _derived_tf_rows_desc(db, db_tickers, interval, before, limit):
    """Serve a DERIVED_FROM_5M timeframe from the tier pyramid. Newest-first,
    at most limit+1 rows so `has_more` still works.

    One rule for BOTH the latest page and scroll-back pages: walk the source
    tiers finest -> coarsest (5m, then 15m, then 30m, then the stored target),
    resample each into `interval`, and let the FIRST (finest) tier to produce a
    timestamp win.

    Each coarser tier is read TWICE, because a coarser tier's rows can INTERLEAVE
    with the finer tier's range instead of merely preceding it -- the stored 1h
    copy spans 365 sessions, so it overlaps the 30m and 15m bands:
      * extension -- strictly older than everything collected so far, so the page
        keeps walking backwards into the deep history;
      * hole-fill -- inside the window this page already spans, so a session the
        finer tier is missing is still served from the coarser one (e.g. CUPID
        has 2026-05-04 at 1h but not at 30m).
    A hole can only ever be filled from a FINER source, never a coarser one, so
    nothing is upsampled and no price is invented.

    This preserves the original guarantees (5m stays the source of truth where
    it exists; stored rows remain the deep tier) and additionally fills the
    intermediate bands that used to fall between them.

    Returns None when it cannot help (unknown timeframe, an `after` incremental
    request, or no data in any tier), so the caller keeps the legacy path.
    """
    ratio = _TF_5M_RATIO.get(interval)
    if not ratio:
        return None
    tiers = _TF_SOURCE_TIERS.get(interval)
    if not tiers:
        return None

    target = max(1, int(limit)) + 1              # +1 so has_more can be reported
    target_step = _TF_STEP_MIN.get(interval, 5)
    before_dt = _epoch_to_ist_dt(before) if isinstance(before, (int, float)) else None

    def _produce(src, rows):
        """One tier's rows -> target-TF bars (ascending), or []."""
        dicts = []
        for r in reversed(rows):
            if r.open and r.high and r.low and r.close:
                dicts.append({
                    "timestamp": r.timestamp,
                    "open": float(r.open), "high": float(r.high),
                    "low": float(r.low), "close": float(r.close),
                    "volume": int(r.volume or 0),
                })
        if not dicts:
            return []
        if src == interval:
            return dicts                            # stored rows ARE target bars
        try:
            return CandleResampler.resample_5m_to(dicts, interval)
        except Exception as e:
            print(f"[DerivedTF] resample {src}->{interval} failed: {e}")
            return []

    def _missing_session(keys):
        """True when a weekday inside the page has no bar and is not a holiday."""
        if not keys:
            return False
        days = {t.date() for t in keys}
        d, last = min(days), max(days)
        while d <= last:
            if d.weekday() < 5 and d not in NSE_HOLIDAYS and d not in days:
                return True
            d += timedelta(days=1)
        return False

    by_ts = {}
    floor = None                                 # oldest timestamp covered so far
    for src in tiers:
        if len(by_ts) >= target:
            break
        need = target - len(by_ts)
        src_step = _TF_STEP_MIN.get(src, 5)
        # Source bars needed to yield `need` target bars, plus slack for
        # holidays/dedupe, capped so one page can never scan the whole table.
        want = int(need * (target_step / max(1, src_step))) + 200
        want = min(max(want, need), 20000)

        base = db.query(models.Candle).filter(
            models.Candle.timeframe == src,
            models.Candle.ticker.in_(db_tickers),
        )

        # (a) extension: strictly older than everything collected so far
        q = base
        if floor is not None:
            q = q.filter(models.Candle.timestamp < floor)
        elif before_dt is not None:
            q = q.filter(models.Candle.timestamp < before_dt)
        rows = _dedupe_candles_prefer_canonical(
            q.order_by(models.Candle.timestamp.desc()).limit(want).all(), db_tickers)

        # (b) hole-fill: the window this page already spans, where a coarser tier
        #     may hold sessions the finer tier is missing
        fill_rows = []
        if floor is not None and len(by_ts) < target:
            qf = base.filter(models.Candle.timestamp >= floor)
            if before_dt is not None:
                qf = qf.filter(models.Candle.timestamp < before_dt)
            fill_rows = _dedupe_candles_prefer_canonical(
                qf.order_by(models.Candle.timestamp.desc()).limit(want).all(), db_tickers)

        if not rows and not fill_rows:
            continue

        for d in _produce(src, fill_rows):
            if d["timestamp"] not in by_ts:
                by_ts[d["timestamp"]] = _CandleView(d)
        for d in _produce(src, rows):
            if d["timestamp"] not in by_ts:        # finest tier wins
                by_ts[d["timestamp"]] = _CandleView(d)

        if rows:
            oldest = rows[-1].timestamp
            floor = oldest if floor is None else min(floor, oldest)

    # A coarser tier can hold sessions the finer tier is missing ANYWHERE inside
    # the page, not only below it. The walk above breaks the moment the page is
    # full, so without this pass the stored copy is never consulted for an
    # interior hole -- that is how CUPID's 2026-05-04 stayed invisible at 1h even
    # though the 1h rows exist (30m has no bar that day). Guarded by a real
    # trading-day check, so a complete page costs no extra query.
    if by_ts:
        keys = sorted(by_ts.keys())
        if _missing_session(keys):
            lo_ts = keys[0]
            for src in tiers[1:]:
                if not _missing_session(sorted(by_ts.keys())):
                    break
                src_step = _TF_STEP_MIN.get(src, 5)
                want_fill = int(target * (target_step / max(1, src_step))) + 200
                want_fill = min(max(want_fill, target), 20000)
                qf = db.query(models.Candle).filter(
                    models.Candle.timeframe == src,
                    models.Candle.ticker.in_(db_tickers),
                    models.Candle.timestamp >= lo_ts,
                )
                if before_dt is not None:
                    qf = qf.filter(models.Candle.timestamp < before_dt)
                for d in _produce(src, _dedupe_candles_prefer_canonical(
                        qf.order_by(models.Candle.timestamp.desc())
                          .limit(want_fill).all(), db_tickers)):
                    if d["timestamp"] not in by_ts:
                        by_ts[d["timestamp"]] = _CandleView(d)

    if not by_ts:
        return None
    return [by_ts[ts] for ts in sorted(by_ts.keys(), reverse=True)][:target]


def get_intraday_paginated(ticker: str = Query(...), interval: str = Query("5m"), before: int = Query(None), after: int = Query(None), limit: int = Query(1500, ge=1, le=50000), background_tasks: BackgroundTasks = None, db: Session = Depends(get_db), request: Request = None):
    """Paginated intraday intraday_candles_5min. Auto-triggers gap fill on first page load (before=None)."""
    db_tickers = _normalize_ticker(ticker)

    # Collapse the alias spellings to the ones that actually hold rows BEFORE any
    # query is built: an IN list on `ticker` cannot use the leading column of
    # ix_candles_ticker_tf_ts, which made the NIFTY minichart take 16.5 s (see
    # _present_tickers). Derived timeframes are read from 5m, so probe that tier.
    if len(db_tickers) > 1:
        db_tickers = _present_tickers(
            db, list(db_tickers), '5m' if interval in DERIVED_FROM_5M else interval)

    if interval not in INTRADAY_TFS:
        return JSONResponse(status_code=400, content={"error": f"Unsupported interval: {interval}"})
        
    model = models.Candle
    # PERF: with ONE ticker spelling use equality, not IN (...).
    # ix_candles_ticker_tf_ts = (ticker, timeframe, timestamp DESC); an IN-list has
    # no equality on the leading column, so the planner walks ix_candles_tf_ts across
    # every ticker and filters afterwards -- that pushed this page past the 15 s
    # statement_timeout and returned HTTP 500 to the minichart. Same rows; the IN is
    # kept only for the rare multi-spelling case.
    _tk = list(db_tickers)
    q_base = db.query(model).filter(model.timeframe == interval)
    if len(_tk) == 1:
        q_base = q_base.filter(model.ticker == _tk[0])
    else:
        q_base = q_base.filter(model.ticker.in_(_tk))

    now_epoch = _ts_to_epoch(database.get_ist_now())
    is_latest_request = (before is None or not isinstance(before, (int, float))) or before >= (now_epoch - 300)

    # === REGISTER VIEWER for live higher-timeframe candle building ===
    if is_latest_request and interval in DERIVED_FROM_5M:
        clean_t = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
        live_timeframe_manager.add_viewer(clean_t, interval)

    # Now execute the main query
    q = q_base
    if before is not None and isinstance(before, (int, float)):
        q = q.filter(model.timestamp < _epoch_to_ist_dt(before))
    if after is not None and isinstance(after, (int, float)):
        q = q.filter(model.timestamp > _epoch_to_ist_dt(after))
    
    # Scale the fetch so `limit` DISTINCT candles can still be filled when the same
    # bucket exists under more than one ticker spelling, then collapse them (an API
    # page must carry one candle per timestamp).
    _page_rows = q.order_by(model.timestamp.desc()).limit(
        _page_fetch_limit(limit + 1, db_tickers)).all()
    records = _dedupe_candles_prefer_canonical(_page_rows, db_tickers)

    # === AUTO GAP FILL (Synchronous on first page load) ===
    # On first page load (before=None / is_latest_request), fill gaps BEFORE returning data
    # so the user always gets complete up-to-date candles on the first open.
    # Subsequent paginated loads (scrolling back in history) still use background fill.
    canonical_index_map = {
        'NIFTY50': 'NIFTY', 'NIFTY 50': 'NIFTY', '^NSEI': 'NIFTY',
        'NIFTYBANK': 'BANKNIFTY', 'NIFTY BANK': 'BANKNIFTY', 'BANK NIFTY': 'BANKNIFTY', '^NSEBANK': 'BANKNIFTY',
        'BSESN': 'SENSEX', 'SENSEX.BO': 'SENSEX', '^BSESN': 'SENSEX',
        'NIFTYFIN': 'FINNIFTY', 'NIFTY_FIN_SERVICE': 'FINNIFTY', 'NIFTY FIN': 'FINNIFTY', 'NIFTY FINANCIAL SERVICES': 'FINNIFTY', 'NIFTY_FIN_SERVICE.NS': 'FINNIFTY', '^CNXFIN': 'FINNIFTY',
        'MIDCPNIFTY': 'MIDCAP', 'NIFTY MIDCAP 50': 'MIDCAP', 'NIFTY_MIDCAP_50': 'MIDCAP', '^NSEMDCP50': 'MIDCAP',
        'NIFTYSMLCAP100': 'SMALLCAP', 'NIFTY SMALLCAP 50': 'SMALLCAP', 'NIFTY_SMALLCAP_100': 'SMALLCAP', '^CNXSC': 'SMALLCAP',
    }
    raw_clean = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
    clean_ticker = canonical_index_map.get(raw_clean, raw_clean)

    # NOTE: these MUST be initialised OUTSIDE the `is_latest_request` branch
    # below. A paginated (before=...) request skips that whole block, so
    # `fill_needed` used to be unbound and the trailing `if fill_needed:` raised
    # UnboundLocalError -> HTTP 500 on EVERY lazy-load page. That is exactly why
    # scrolling left on a chart never loaded candles older than the first page.
    fill_needed = False
    fill_start = None
    # Set when this request queued a persistent repair job, so the response can
    # tell the frontend to re-poll and merge the repaired candles in.
    job_queued = False

    if is_latest_request:
        try:
            now = database.get_ist_now()
            market_open = is_market_open_now(now)
            bucket_min = {"1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240}.get(interval, 5)

            # 5m is the ONLY intraday source of truth, so the repair scheduled is
            # always the 5m one -- whatever timeframe is on screen. This check is
            # hoisted ABOVE the stored-row heuristics because a derived timeframe
            # can legitimately hold no stored rows of its own (its stored copy is a
            # retired legacy artifact) while 5m is genuinely missing data; with the
            # check nested inside `else:` such a ticker queued no repair at all.
            _src_missing = False
            if interval != "1m":
                try:
                    import backfill_jobs as _bj
                    _js, _je = _stable_job_range("5m", now)
                    # AN ON-OPEN JOB MUST FINISH IN ONE PROVIDER CALL. Measured
                    # 2026-11-06 15:19: the chart_open job for LIQUIDPLUS ran 40 s
                    # and persisted 9 of the 226 rows it needed, because the window
                    # was 65 days wide (2026-09-02..2026-11-06) -- so the visitor
                    # kept looking at yesterday's bars. The visible chart only needs
                    # the recent sessions; deep history is the sweep's job and does
                    # not need to block anyone's open.
                    try:
                        _recent_floor = now - timedelta(
                            days=int(os.getenv("CHART_OPEN_JOB_DAYS", "12")))
                        if _js < _recent_floor:
                            _js = _recent_floor
                    except Exception:
                        pass
                    # Exact check, not a session-scale heuristic: ANY missing 5m
                    # bucket -- including a scattered 1-5 bucket no-trade hole --
                    # makes the ticker repairable on demand. It already excludes
                    # buckets recorded in backfill_absent, so a ticker whose holes
                    # are all proven absent does not re-queue. One bounded query.
                    _src_missing = _bj.has_missing(db, clean_ticker, "5m", _js, _je)
                    if _src_missing and _bj.enqueue(clean_ticker, "5m", _js, _je, reason="chart_open"):
                        job_queued = True
                        print(f"[BackfillJob] queued {clean_ticker} 5m ({_js.date()}..{_je.date()})")
                except Exception:
                    pass

            # The daily gets the same on-open treatment as the 5m above: a derived or
            # wrong close is not a "missing day", so the day-level gap check in the
            # daily endpoint could never repair it. Guarded by one indexed count.
            _ensure_daily_on_open(clean_ticker, db)

            if interval in DERIVED_FROM_5M:
                # Derived timeframes are rebuilt from stored 5m (see the
                # DERIVED_FROM_5M discard further down), so their own stored rows
                # are NOT what the user will see and must not drive this decision.
                # Judging by them raised a false "Entire today session missing" on
                # every open -- the legacy stored 15m/30m/1h copy simply stops at an
                # older date -- and each false positive dispatched a
                # perform_on_demand_backfill that provably cannot help: a derived
                # interval is never fetched from a provider nor persisted (see
                # perform_on_demand_backfill: "Derived timeframes end here"), and for
                # an index it even ran a yfinance download that was then discarded.
                # Judge the SOURCE (5m) instead, so fill_needed and therefore the
                # reported backfill_status describe the data the user actually gets.
                fill_needed = _src_missing
                fill_start = None
            elif not records:
                # Bounded to this timeframe's own window (not a blanket 60 days):
                # 1m=7d, 5m=65d, 15m=45d, 30m=90d, 1h=120d (see _intraday_cutoff).
                fill_start = _intraday_cutoff(interval)
                fill_needed = True
                print(f"[GapFill] Sync fill for {clean_ticker} {interval}: no data in DB")
            else:
                # 1. Tip gap: if market is open and newest candle is stale
                if market_open:
                    tip_gap_minutes = (now - records[0].timestamp).total_seconds() / 60
                    if tip_gap_minutes > (bucket_min * 2):
                        fill_start = records[0].timestamp
                        fill_needed = True

                # 2. Today's session gaps (morning opening gap & post-market closing gap)
                today_date = now.date()
                today_candles = [r for r in records if r.timestamp.date() == today_date]
                if today_candles:
                    earliest_today = today_candles[-1].timestamp
                    session_open_dt = datetime.combine(today_date, datetime.min.time()) + timedelta(hours=9, minutes=15)
                    # The opening bucket (09:15) must be present. A tolerance of
                    # `bucket_min * 2` made exactly the common 09:15+09:20 gap
                    # invisible -- earliest == 09:25 was NOT > 09:25 -- so the
                    # backfill never ran and the chart simply started at 09:25.
                    # One bucket of tolerance still absorbs a single legitimately
                    # empty opening bucket (illiquid names) while catching the
                    # reported two-bucket gap; holes AFTER the earliest candle are
                    # handled by the internal-gap check below.
                    if earliest_today > (session_open_dt + timedelta(minutes=bucket_min)):
                        fill_start = session_open_dt if fill_start is None else min(fill_start, session_open_dt)
                        fill_needed = True
                        print(f"[GapFill] Morning session gap detected for {clean_ticker} {interval}: earliest={earliest_today}, filling from {session_open_dt}")
                    
                    # Post-market closing gap: if market has closed today on an active trading day,
                    # verify that today's candles reached the afternoon close (at least 15:15 for 15m/5m)
                    if (not market_open) and is_trading_day(today_date, NSE_HOLIDAYS) and now.time() >= datetime.strptime("15:30", "%H:%M").time():
                        latest_today = today_candles[0].timestamp
                        close_threshold = datetime.combine(today_date, datetime.min.time()) + timedelta(hours=15, minutes=15)
                        if latest_today < close_threshold:
                            fill_start = latest_today if fill_start is None else min(fill_start, latest_today)
                            fill_needed = True
                            print(f"[GapFill] Post-market closing gap detected for {clean_ticker} {interval}: latest={latest_today}, filling to market close")
                elif market_open and is_trading_day(today_date, NSE_HOLIDAYS):
                    # Market is currently open today, but zero candles recorded for today yet
                    session_open_dt = datetime.combine(today_date, datetime.min.time()) + timedelta(hours=9, minutes=15)
                    fill_start = session_open_dt if fill_start is None else min(fill_start, session_open_dt)
                    fill_needed = True
                    print(f"[GapFill] Entire today session missing for {clean_ticker} {interval}: filling from {session_open_dt}")
                elif (not market_open) and is_trading_day(today_date, NSE_HOLIDAYS) and now.time() >= datetime.strptime("15:30", "%H:%M").time():
                    # Market closed today on a trading day, but zero candles for today
                    session_open_dt = datetime.combine(today_date, datetime.min.time()) + timedelta(hours=9, minutes=15)
                    fill_start = session_open_dt if fill_start is None else min(fill_start, session_open_dt)
                    fill_needed = True
                    print(f"[GapFill] Post-market complete today session missing for {clean_ticker} {interval}: filling from {session_open_dt}")

                # 3. Check internal gaps in the fetched window (same day and recent trading session transitions)
                cutoff_5d = now - timedelta(days=5)
                for i in range(min(len(records) - 1, 300)):
                    t_new = records[i].timestamp
                    t_old = records[i+1].timestamp
                    # Stop checking older history beyond 5 days to avoid false alarms on historical low-liquidity days
                    if t_old < cutoff_5d:
                        break
                    same_day = t_new.date() == t_old.date()
                    if same_day:
                        internal_gap = (t_new - t_old).total_seconds() / 60
                        if internal_gap > bucket_min * 2:
                            fill_start = t_old if fill_start is None else min(fill_start, t_old)
                            fill_needed = True
                    else:
                        # Recent day transition: only flag if a recent session on an active trading day
                        # ended severely early (before 14:00) or started past 11:00, indicating an incomplete session
                        if is_trading_day(t_old.date(), NSE_HOLIDAYS) and t_old.time() < datetime.strptime("14:00", "%H:%M").time():
                            fill_start = t_old if fill_start is None else min(fill_start, t_old)
                            fill_needed = True
                        if is_trading_day(t_new.date(), NSE_HOLIDAYS) and t_new.time() > datetime.strptime("11:00", "%H:%M").time():
                            day_open_dt = datetime.combine(t_new.date(), datetime.min.time()) + timedelta(hours=9, minutes=15)
                            fill_start = day_open_dt if fill_start is None else min(fill_start, day_open_dt)
                            fill_needed = True

                if fill_needed:
                    print(f"[GapFill] Sync fill needed for {clean_ticker} {interval}: gap from {fill_start}")

                # The 5m source check + enqueue for this ticker now runs ABOVE,
                # before the stored-row heuristics, so a derived timeframe whose own
                # stored rows are absent still queues its 5m repair. Deliberately not
                # repeated here.

            # History-depth check (independent of market hours): the main query
            # above is capped at `limit`, so its last element is NOT the true
            # oldest row for a ticker holding more than `limit` candles -- look
            # up the actual oldest row with a bounded, index-backed query. A
            # ticker whose oldest stored candle is newer than its supported
            # window is missing deep history, which the tip/internal checks
            # cannot see while the market is closed (no new ticks reveal it).
            # Skipped for derived timeframes for the same reason as above: it
            # measures q_base, which for them is the retired stored 15m/30m/1h copy
            # rather than the 5m source the response is actually built from.
            if not fill_needed and interval not in DERIVED_FROM_5M:
                depth_floor = _intraday_cutoff(interval) + timedelta(days=_INTRADAY_DEPTH_GRACE_DAYS)
                # BOUNDED EXISTENCE PROBE, not "ORDER BY timestamp ASC LIMIT 1".
                #
                # The old form had no lower timestamp bound, so PostgreSQL walked
                # ix_candles_tf_ts (timeframe, timestamp) from the OLDEST 5-minute row in
                # the whole table -- millions of entries for older tickers -- and filtered
                # by ticker afterwards. cProfile on GET /api/stock-data/intraday/paginated
                # ?ticker=NIFTY&interval=5m&limit=300 put 19.08 s of a 19.15 s request in
                # that single query.first(); BANKNIFTY hit the 30 s statement_timeout
                # outright. That is why the dashboard minichart crawled even with the
                # market closed.
                #
                # We only need to know whether ANY candle exists before the depth floor.
                # A `timestamp < floor` LIMIT 1 lookup is satisfied by the first index
                # entry, so it is effectively instant.
                has_older = db.query(model.id).filter(
                    model.timeframe == interval,
                    model.ticker.in_(db_tickers),
                    model.timestamp < depth_floor,
                ).limit(1).first() is not None
                if not has_older:
                    fill_start = _intraday_cutoff(interval)
                    fill_needed = True
                    print(f"[GapFill] Sync fill for {clean_ticker} {interval}: history depth "
                          f"(no stored candle before {depth_floor})")

            # Derived timeframes never reach a provider (the sync repair above and
            # the enqueued 5m job are what actually fill the source), so only the
            # dispatch that can do real work is worth doing. fill_needed is still
            # set for them -- it is what the response reports as backfill_status, so
            # the client keeps following until the ticker's 5m job settles.
            if fill_needed and interval not in DERIVED_FROM_5M:
                _bf_key = f"{clean_ticker}:{interval}"
                if _backfill_cooldown_active(_bf_key):
                    # A recent attempt for this ticker/interval is still cooling
                    # down -- skip the dispatch entirely instead of re-queuing.
                    print(f"[GapFill] Skip fill for {clean_ticker} {interval} (cooldown active)")
                elif background_tasks is None:
                    # Direct test call with background_tasks=None: run synchronously and release session before network I/O
                    db.close()
                    perform_on_demand_backfill(clean_ticker, interval, fill_start, now)
                    q_fresh = q_base
                    if after is not None and isinstance(after, (int, float)):
                        q_fresh = q_fresh.filter(model.timestamp > _epoch_to_ist_dt(after))
                    records = _dedupe_candles_prefer_canonical(
                        q_fresh.order_by(model.timestamp.desc())
                               .limit(_page_fetch_limit(limit + 1, db_tickers)).all(),
                        db_tickers)
                    print(f"[GapFill] Sync fill done for {clean_ticker} {interval}: {len(records)} candles now available")
                else:
                    # NOTE: not background_tasks. Starlette AWAITS background tasks before
                    # the ASGI call completes, so the browser still waited for the whole
                    # provider fetch -- measured 2026-10-29: TATACAP 15m took 18.5 s with
                    # an empty-looking chart. A daemon thread returns the chart
                    # immediately and fills behind it.
                    _spawn_ondemand_fill(clean_ticker, interval, fill_start, now)
                    print(f"[GapFill] Dispatched background fill for {clean_ticker} {interval} from {fill_start}")
        except Exception as _gf_err:
            print(f"[GapFill] Error checking gap: {_gf_err}")

    # === LAZY-LOAD (history page) REPAIR ===
    # Every gap check above lives inside `if is_latest_request:`, so scrolling back
    # (before=<epoch>) never repaired ANYTHING: a hole in the older window returned
    # rows=0 and stayed empty forever, because only the background sweep could ever
    # fill it. Measured on MONEYVIEW 2026-10-28: listed 01 Oct, stored 5m ran
    # 01 Oct -> 13 Oct, and the 14 Oct -> 28 Oct stretch stayed missing until a sweep
    # happened to reach it -- the user saw a chart that simply stopped at 13 Oct.
    #
    # Now the window the page is actually asking for is checked against the 5m
    # source and a PRIORITISED job is queued for exactly that day span (day-aligned
    # so repeated scrolls inside the same days reuse one job instead of piling up
    # rows). Deliberately not a synchronous fetch: scrolling must never wait on the
    # provider -- the client re-polls via backfill_status and merges the bars in.
    if (not is_latest_request and background_tasks is not None
            and interval != "1m" and isinstance(before, (int, float))):
        try:
            import backfill_jobs as _bj
            _hw_now = database.get_ist_now()
            _hw_bucket = {"5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240}.get(interval, 5)
            _hw_end = _epoch_to_ist_dt(before)
            _hw_start = _hw_end - timedelta(minutes=_hw_bucket * max(1, int(limit)))
            _hw_floor = _intraday_cutoff("5m")
            if _hw_start < _hw_floor:
                _hw_start = _hw_floor
            _hw_start = datetime.combine(_hw_start.date(), datetime.min.time())
            _hw_end = datetime.combine(_hw_end.date(), datetime.max.time())
            if _hw_start < _hw_end and _bj.has_missing(
                    db, clean_ticker, "5m", _hw_start, _hw_end, now=_hw_now):
                if _bj.enqueue(clean_ticker, "5m", _hw_start, _hw_end,
                               reason="history_page"):
                    job_queued = True
                    fill_needed = True
                    print(f"[GapFill] History-page repair queued for {clean_ticker} 5m "
                          f"({_hw_start.date()}..{_hw_end.date()})")
        except Exception as _hw_err:
            print(f"[GapFill] History-page gap check failed for {clean_ticker}: {_hw_err}")

    # === BACKGROUND REPAIR (5m is the source of truth) ===
    # The provider repair used to run INLINE here, before the response was built.
    # A cold ticker therefore cost the whole round-trip inside the request --
    # measured at 11.6 s (UNITDSPR) and 90 s (ROUTE, timed out). That is also what
    # made the browser's ~1.5 s AbortController abort and re-issue the same
    # request 12 times.
    # The response is now built from what is already stored (~0.2 s) and the
    # repair runs in a worker thread, so the next request -- or the client's own
    # re-poll -- sees the recovered bars. It is persisted, so later visitors read
    # it from the database. This fixes 15m/30m/1h/4h at once, because they are
    # resampled from this 5m.
    # Bounded (see _sync_repair_recent) and skipped for 1m, which we do not serve.
    # Only on a real request (background_tasks is not None) so tests never hit the
    # network.
    if is_latest_request and interval != "1m" and background_tasks is not None:
        try:
            import backfill_jobs as _bj
            _sync_key = f"{clean_ticker}:sync"

            # A MISSING CURRENT SESSION OUTRANKS EVERY GATE.
            # Requirement: opening a ticker must never show a missing candle. The
            # three gates below (cooldown, reserve, per-minute budget) all exist to
            # stop repeat work -- but when TODAY has no bar at all they were what
            # silently served a stale chart: measured 2026-11-06 on KALYANIFRG /
            # CRESTO / INFLUX, which answered in 0.1-0.2 s with bars from 26 Oct,
            # 30 Oct and 2 Nov and never attempted the fill.
            try:
                _today_missing = bool(
                    now.time() >= datetime.strptime("09:15", "%H:%M").time()
                    and is_trading_day_now()
                    and not any(r.timestamp.date() == now.date()
                                for r in (records or [])[:80])
                )
            except Exception:
                _today_missing = False

            _ss, _se = _stable_job_range("5m", now)
            if ((_today_missing or not _backfill_cooldown_active(_sync_key))
                    and _bj.has_missing(db, clean_ticker, "5m", _ss, _se)):
                # SEC-02 follow-up: a real fill is required (has_missing above),
                # so reserve this ticker atomically and take one slot of the
                # process-wide budget BEFORE any provider call. Budget exhaustion
                # leaves the stored response untouched.
                _sync_claimed = False
                if _try_reserve_backfill(_sync_key):
                    # Same reasoning: a missing current session must not be dropped
                    # because a shared per-minute budget ran out (60/min, process
                    # wide, non-blocking). The reserve above still prevents duplicate
                    # concurrent repairs for this ticker.
                    if _today_missing or _try_consume_ondemand_budget():
                        _sync_claimed = True
                        if _today_missing:
                            try:
                                _set_backfill_cooldown(_sync_key, 20)
                            except Exception:
                                pass
                    else:
                        _release_backfill(_sync_key)
                if _sync_claimed:
                    # This body may still be a pre-fill one, so a SHARED cache must
                    # not serve it (that is the bug that once froze a chart until a
                    # manual refresh). The CacheControlMiddleware reads this flag.
                    if request is not None:
                        request.state.chart_uncacheable = True
                    # A detached daemon thread, deliberately NOT background_tasks:
                    # Starlette awaits background tasks before the ASGI call
                    # returns, so the client still waited for the whole provider
                    # fetch (measured 17.5 s even after the inline repair was
                    # removed). The reserve/budget claims above already bound how
                    # often this can run, and _sync_repair_recent_bg owns its own
                    # DB session, so nothing here is shared with the request.
                    import threading as _threading
                    _repair_thread = _threading.Thread(
                        target=_sync_repair_recent_bg,
                        args=(clean_ticker, now, _sync_key),
                        daemon=True,
                        name=f"sync-repair-{clean_ticker}",
                    )
                    _repair_thread.start()

                    # THE FIRST RESPONSE MUST ALREADY CARRY THE MISSING CANDLES.
                    # The repair normally lands in 1-2 s, but serving the pre-fill
                    # body means the visitor opens the chart on a hole and watches it
                    # close seconds later ("still backfilling after 4-5 s", reported
                    # 2026-11-06 on TATACAP). Wait a short, bounded time for the
                    # repair and re-read the page, so the common case returns complete
                    # data in one round trip. If it is not done in time we fall back
                    # to exactly the old behaviour: stored body now, chart re-polls.
                    try:
                        _repair_thread.join(float(
                            os.getenv("ON_OPEN_REPAIR_WAIT_SEC", "3.0")))
                    except Exception:
                        pass
                    if not _repair_thread.is_alive():
                        try:
                            _rows_r = q.order_by(model.timestamp.desc()).limit(
                                _page_fetch_limit(limit + 1, db_tickers)).all()
                            _rec_r = _dedupe_candles_prefer_canonical(_rows_r, db_tickers)
                            if _rec_r and len(_rec_r) >= len(records or []):
                                records = _rec_r
                        except Exception:
                            pass
        except Exception as _sr_err:
            print(f"[SyncRepair] {clean_ticker} error: {_sr_err}")

    # Fallback to direct yfinance fetch if still empty for indices
    if not records and (clean_ticker in INDEX_MAP or clean_ticker in YFINANCE_INDEX_MAP or clean_ticker in ["NIFTY", "BANKNIFTY", "SENSEX", "FINNIFTY", "MIDCAP", "SMALLCAP"]):
        try:
            yf_candles = _fetch_yfinance_intraday(None, clean_ticker, interval, use_bg_semaphore=False)
            if yf_candles:
                data = [{"time": _ts_to_epoch(c.timestamp), "open": _safe_float(c.open), "high": _safe_float(c.high), "low": _safe_float(c.low), "close": _safe_float(c.close), "volume": _safe_int(c.volume)} for c in yf_candles]
                return {"data": data, "has_more": False}
        except Exception as _yf_fb_err:
            print(f"[GapFill] On-the-fly direct fallback error for {clean_ticker}: {_yf_fb_err}")

    # === DERIVED TIMEFRAMES ===
    # For the LATEST window (before=None: the first page and every live refresh)
    # 15m/30m/1h/4h are built purely from stored 5m. The legacy stored 15m/30m/1h
    # rows are deliberately NOT merged into that window: they are a subset of what
    # 5m produces (measured: RELIANCE over 30 days had 432 stored 15m buckets
    # against 500 derivable ones), so merging them left permanent holes wherever a
    # bucket was absent from stored AND older than the newest stored bar. 4h has no
    # stored rows at all, which is exactly why it is the only timeframe that never
    # showed a gap.
    #
    # HISTORY PAGES (before=<epoch>, i.e. lazy-load scroll-back) are a different
    # problem and MUST NOT discard the stored rows. The 5m resample below is gated
    # on `is_latest_request`, so discarding unconditionally made every scroll-back
    # return zero rows with has_more=false: the chart could never load history
    # older than _intraday_cutoff(). Measured on production 2026-10-18:
    #   ETERNAL 15m before=<45d cutoff> -> rows=0 has_more=false
    #   ETERNAL  5m before=<same epoch> -> rows=600 has_more=true
    # while 3476 stored 15m rows back to 2026-03-06 sat unused, for all 3398
    # tickers holding pre-cutoff 15m rows. The stored rows ARE the deep-history
    # tier (config/retention_policy.py keeps the newest ~60 5m sessions and the
    # older bands as 15m/30m/1h), so they are exactly what a history page wants.
    # The two sources share bucket alignment (every stored 15m row sits on a
    # 15-minute boundary, verified 3476/3476) and the client de-dupes on exact
    # timestamp, so the seam between them is clean.
    _derived_applied = False
    if interval in DERIVED_FROM_5M and not isinstance(after, (int, float)):
        try:
            _hyd = _derived_tf_rows_desc(db, db_tickers, interval, before, limit)
            if _hyd is not None:
                records = _hyd
                _derived_applied = True
        except Exception as _dtf_err:
            print(f"[DerivedTF] {clean_ticker} {interval} fallback to legacy path: {_dtf_err}")

    has_more = len(records) > limit
    if has_more:
        records = records[:limit]
    data = [{"time": _ts_to_epoch(r.timestamp), "open": _safe_float(r.open), "high": _safe_float(r.high), "low": _safe_float(r.low), "close": _safe_float(r.close), "volume": _safe_int(r.volume)} for r in records]
    data.reverse()

    # === ON-THE-FLY RESAMPLING FALLBACK ===
    # Skipped when the derived-from-5m path above already produced the page (it
    # always does when 5m exists), so this is only a safety net now.
    if is_latest_request and interval in DERIVED_FROM_5M and not _derived_applied:
        now = database.get_ist_now()
        last_dt = records[0].timestamp if records else _intraday_cutoff(interval)
        tip_gap_minutes = (now - last_dt).total_seconds() / 60
        bucket_min = {"15m": 15, "30m": 30, "1h": 60, "4h": 240}.get(interval, 15)
        
        # If there's still a noticeable gap after attempted backfills, resample from 5m on the fly
        if tip_gap_minutes > bucket_min * 2:
            try:
                from resampler import CandleResampler
                clean_ticker = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
                # Collapse the multi-spelling case BEFORE resampling: a duplicated 5m
                # bucket would otherwise double the derived bar's volume and merge two
                # bodies into one candle. The helper returns DESC, so reverse it for
                # the resampler's ascending contract.
                five_min_rows = list(reversed(_dedupe_candles_prefer_canonical(
                    db.query(models.Candle).filter(
                        models.Candle.ticker.in_(db_tickers),
                        models.Candle.timeframe == "5m",
                        models.Candle.timestamp > last_dt
                    ).all(), db_tickers)))
                
                if five_min_rows:
                    five_min_dicts = [{
                        "timestamp": r.timestamp,
                        "open": float(r.open), "high": float(r.high),
                        "low": float(r.low), "close": float(r.close),
                        "volume": int(r.volume)
                    } for r in five_min_rows]
                    resampled = CandleResampler.resample_5m_to(five_min_dicts, interval)
                    
                    if resampled:
                        for r in resampled:
                            ts = r.get("timestamp")
                            if isinstance(ts, str):
                                ts = datetime.fromisoformat(ts)
                            data.append({
                                "time": _ts_to_epoch(ts),
                                "open": _safe_float(r["open"]),
                                "high": _safe_float(r["high"]),
                                "low": _safe_float(r["low"]),
                                "close": _safe_float(r["close"]),
                                "volume": _safe_int(r["volume"])
                            })
                        print(f"[GapFill] On-the-fly appended {len(resampled)} {interval} candles for {clean_ticker}")
            except Exception as e:
                print(f"[GapFill] On-the-fly resample error: {e}")

    live = None
    clean_ticker_live = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
    if is_latest_request:
        if interval == "5m":
            # Merge the aggregator's live 5m state onto the persisted rows (see
            # _merge_live_5m): the pending candle covers a bucket that has closed
            # but is still inside the 60s late-tick buffer (not yet written), so
            # without it the response would skip the just-completed bucket and
            # show the forming candle right after an older one.
            pending = candle_aggregator.get_pending(clean_ticker_live)
            pc = pending.get(interval) if (pending and interval in pending) else None
            live = candle_aggregator.get_current(clean_ticker_live)
            fc = live.get(interval) if (live and interval in live) else None
            data = _merge_live_5m(data, pc, fc)
        elif interval in DERIVED_FROM_5M:
            # Higher-TF live forming candle from LiveTimeframeManager
            snapshot = live_timeframe_manager.get_current(clean_ticker_live, interval)
            if snapshot:
                forming = snapshot.get("forming")
                completed = snapshot.get("completed", [])
                ts_set = {c["time"] for c in data}
                for c in completed:
                    if c.get("time") not in ts_set:
                        data.append(c)
                if forming and forming.get("time") not in ts_set:
                    data.append(forming)
                data.sort(key=lambda c: c.get("time", 0))

    # === FINAL MERGE INVARIANT: stored/native > resampled (Issue B) ===
    # The tiered design intentionally merges stored/native candles with candles
    # resampled from a lower timeframe. A resampled bucket can share the exact
    # timestamp of the newest stored candle (pandas label='left' places 5m bars
    # just after the last stored bar back into the same bucket label), and the
    # append above does not reconcile that overlap -- so the response could carry
    # two candles for the same logical timestamp. Enforce one candle per
    # timestamp, preferring the stored/native row (it is added first), ascending.
    # Mirrors ChartService._deduplicate() semantics. 5m is excluded so the
    # intentional live-forming replacement above is preserved.
    if interval in DERIVED_FROM_5M and data:
        _seen_times = set()
        _merged = []
        for _c in data:
            _t = _c.get("time", 0)
            if _t not in _seen_times:
                _seen_times.add(_t)
                _merged.append(_c)
        _merged.sort(key=lambda _c: _c.get("time", 0))
        data = _merged

    # Signal whether a repair is queued or actively in flight. This now covers the
    # persistent-job path too (job_queued / an already-open job), so the frontend's
    # bounded re-poll merges the repaired candles in instead of the user silently
    # keeping an incomplete chart until they reload.
    bf_status = "idle"
    # Deliberately NOT gated on is_latest_request: a history page that just queued a
    # repair must report it too, otherwise the client never re-polls and the user
    # keeps an empty scroll-back until a manual reload.
    try:
        import backfill_jobs as _bj
        # The repair that matters for ANY intraday timeframe is the 5m one,
        # because 15m/30m/1h/4h are derived from stored 5m.
        _open_job = _bj.has_open_job(clean_ticker, "5m")
    except Exception:
        _open_job = False
    if fill_needed or job_queued or _open_job:
        bf_status = "backfilling"

    return {"data": data, "has_more": has_more, "backfill_status": bf_status}


@app.get("/api/stock-data/range/paginated")
@limiter.limit("120/minute")
def get_range_paginated(request: Request, ticker: str = Query(..., max_length=40), range: str = Query("ALL", max_length=8), before: str = Query(None), after: str = Query(None), limit: int = Query(1500, ge=1, le=50000), db: Session = Depends(get_db)):
    """Paginated daily OHLCV. Reads from candles(1D) — the SSOT for daily chart data.
    Response format is preserved: time=YYYY-MM-DD string (toTimeNum handles both formats)."""
    db_tickers = _normalize_ticker(ticker)
    q = db.query(models.Candle).filter(
        models.Candle.ticker.in_(db_tickers),
        models.Candle.timeframe == '1D',
    )
    if before is not None:
        # before is a date string "YYYY-MM-DD"; candles.timestamp is midnight naive datetime
        before_dt = datetime.strptime(before, "%Y-%m-%d")
        q = q.filter(models.Candle.timestamp < before_dt)
    if after is not None:
        after_dt = datetime.strptime(after, "%Y-%m-%d")
        q = q.filter(models.Candle.timestamp > after_dt)
    range_days = {"1M": 30, "3M": 90, "6M": 180, "1Y": 365}.get(range.upper())
    if range_days is not None and before is None and after is None:
        cutoff = database.get_ist_now().date() - timedelta(days=range_days)
        cutoff_dt = datetime(cutoff.year, cutoff.month, cutoff.day)
        q = q.filter(models.Candle.timestamp >= cutoff_dt)
    # One row per spelling can share a timestamp, so scale the fetch before deduping.
    # has_more then counts DISTINCT candles, which is what the client paginates on.
    rows = q.order_by(models.Candle.timestamp.desc()).limit(
        _page_fetch_limit(limit + 1, db_tickers)).all()
    records = _dedupe_candles_prefer_canonical(rows, db_tickers)
    has_more = len(records) > limit
    if has_more:
        records = records[:limit]
    # Return date string for time (same format as before; toTimeNum handles it as UTC midnight)
    data = [{"time": str(r.timestamp.date()), "open": _safe_float(r.open), "high": _safe_float(r.high),
             "low": _safe_float(r.low), "close": _safe_float(r.close),
             "adj_close": _safe_float(r.close), "volume": _safe_int(r.volume)} for r in records]
    data.reverse()
    return {"data": data, "has_more": has_more}


@app.get("/api/stock-data/intraday/since")
@limiter.limit("240/minute")
def get_intraday_since(request: Request, ticker: str = Query(..., max_length=40), interval: str = Query("5m", max_length=8), since: int = Query(None), db: Session = Depends(get_db)):
    """Return all intraday candles since a given timestamp (used for WS reconnect recovery)."""
    if since is None:
        return []
    clean = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
    if _chart_service is None:
        return []
    
    result = _chart_service.get_chart(clean, interval, start=since, limit=5000)
    if isinstance(result, dict) and "candles" in result:
        return result["candles"]
    elif isinstance(result, list):
        return result
    return []


@app.post("/api/holidays/refresh")
def refresh_holidays(db: Session = Depends(get_db), current_user: models.User = Depends(auth.require_admin)):
    """Fetch latest NSE holiday calendar and update DB + aggregator."""
    import httpx
    from bs4 import BeautifulSoup
    try:
        resp = httpx.get("https://www.nseindia.com/api/holiday-master?type=trading", timeout=10)
        if resp.status_code == 200:
            data = resp.json()
            holidays_added = 0
            for entry in data.get("FO", []):  # F&O segment holidays = full market closure
                d_str = entry.get("tradingDate")
                if d_str:
                    try:
                        d = datetime.strptime(d_str, "%d-%b-%Y").date()
                    except ValueError:
                        d = datetime.strptime(d_str, "%Y-%m-%d").date()
                    existing = db.query(models.Holiday).filter(models.Holiday.date == d).first()
                    if not existing:
                        db.add(models.Holiday(date=d, description=entry.get("description", "NSE Holiday")))
                        holidays_added += 1
            if holidays_added:
                db.commit()
                # Reload into aggregator
                all_h = db.query(models.Holiday.date).all()
                new_holidays = {h[0] for h in all_h}
                with _holidays_lock:
                    NSE_HOLIDAYS.clear()
                    NSE_HOLIDAYS.update(new_holidays)
                candle_aggregator.set_holidays(NSE_HOLIDAYS)
                # Decision 4: nse_calendar (used by execution_engine/trade_service/
                # price_provider/retention_service for real trading decisions) had
                # its own, never-populated holiday set — verified by grep, nothing
                # called load_holidays() anywhere. NSE_HOLIDAYS is now the single
                # source feeding both consumers, closing that desync.
                nse_calendar.load_holidays(NSE_HOLIDAYS)
                candle_aggregator.set_special_sessions(nse_calendar.special_sessions_as_bounds())
            return {"ok": True, "holidays_added": holidays_added, "total": len(NSE_HOLIDAYS)}
        return {"ok": False, "error": f"NSE API returned {resp.status_code}"}
    except Exception as e:
        return {"ok": False, "error": str(e)}


# ==================== CANDLE HEALTH & GAPS ====================

@app.get("/api/candle-health")
def get_candle_health(ticker: str = Query(None), db: Session = Depends(get_db), current_user: models.User = Depends(auth.require_admin)):
    """Data quality dashboard: count, timeframes, recent activity."""
    from aggregator import compute_candle_health
    return compute_candle_health(ticker=ticker, db_session=db)


@app.get("/api/candle-gaps")
def get_candle_gaps(
    ticker: str = Query(...),
    timeframe: str = Query("5m"),
    days: int = Query(7, ge=1, le=90),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.require_admin),
):
    """Detect missing intervals for a ticker+timeframe."""
    from aggregator import detect_missing_intervals
    end = date.today()
    start = end - timedelta(days=days)
    gaps = detect_missing_intervals(ticker, timeframe, db, start_date=start, end_date=end)
    return {"ticker": ticker, "timeframe": timeframe, "gaps": gaps, "gap_count": len(gaps)}


@app.post("/api/backfill-symbol/{ticker}")
def backfill_symbol(ticker: str, db: Session = Depends(get_db), current_user: models.User = Depends(auth.require_admin)):
    """On-demand backfill for any symbol. Fetches recent data from yfinance."""
    import threading
    clean = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
    t = threading.Thread(target=_startup_backfill, args=([clean], database.get_ist_now()), daemon=True)
    t.start()
    return {"ok": True, "ticker": clean, "message": "Backfill started in background"}


@app.post("/api/validate-intraday_candles_5min/{ticker}")
def validate_intraday_candles_5min(ticker: str, timeframe: str = Query("1D"), db: Session = Depends(get_db), current_user: models.User = Depends(auth.require_admin)):
    """Validate all intraday_candles_5min for a ticker against yfinance for reconciliation."""
    from aggregator import fix_ohlc, validate_ohlc
    clean = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
    from models import Candle

    intraday_candles_5min = db.query(Candle).filter(
        Candle.ticker == clean,
        Candle.timeframe == timeframe,
        Candle.is_completed == True,
    ).order_by(Candle.timestamp.asc()).limit(1000).all()

    if not intraday_candles_5min:
        return {"ok": True, "ticker": clean, "checked": 0, "mismatches": [], "message": "No data to validate"}

    # Fetch yfinance data for comparison
    try:
        yf_t = _yfinance_ticker(clean)
        yf_data = yf.download(yf_t, period="6mo", interval="1d", progress=False, auto_adjust=True)
    except Exception:
        yf_data = None

    mismatches = []
    invalid_ohlc = 0
    for c in intraday_candles_5min:
        valid, err = validate_ohlc(c.open, c.high, c.low, c.close)
        if not valid:
            invalid_ohlc += 1
            mismatches.append({
                "ts": _ts_to_epoch(c.timestamp),
                "issue": f"invalid OHLC: {err}",
                "open": c.open, "high": c.high, "low": c.low, "close": c.close,
            })

    return {
        "ok": True,
        "ticker": clean,
        "timeframe": timeframe,
        "checked": len(intraday_candles_5min),
        "invalid_ohlc": invalid_ohlc,
        "mismatches": mismatches[:50],
    }


# ==================== MARKET SESSIONS ====================

@app.get("/api/sessions/today")
def get_today_session(db: Session = Depends(get_db)):
    """Return market session info for today."""
    from aggregator import is_trading_day
    from models import MarketSession
    today = date.today()
    session = db.query(MarketSession).filter(
        MarketSession.session_date == today
    ).first()
    if session:
        return {
            "date": str(today),
            "type": session.session_type,
            "open": session.open_time.isoformat(),
            "close": session.close_time.isoformat(),
            "description": session.description,
        }
    # Fallback to hardcoded NSE defaults
    if is_trading_day(today):
        open_dt = datetime(today.year, today.month, today.day, 9, 15, 0)
        close_dt = datetime(today.year, today.month, today.day, 15, 30, 0)
        return {
            "date": str(today),
            "type": "NORMAL",
            "open": open_dt.isoformat(),
            "close": close_dt.isoformat(),
            "description": "Regular trading session",
        }
    return {"date": str(today), "type": "CLOSED", "description": "Market closed"}


@app.api_route("/api/sessions/refresh", methods=["GET", "POST"])
def refresh_sessions_from_nse(db: Session = Depends(get_db), current_user: models.User = Depends(auth.require_admin)):
    """Scrape NSE for holiday/session data and update market_sessions table."""
    import httpx
    from models import MarketSession
    try:
        resp = httpx.get("https://www.nseindia.com/api/holiday-master?type=trading", timeout=10)
        if resp.status_code == 200:
            data = resp.json()
            added = 0
            for entry in data.get("FO", []):
                d_str = entry.get("tradingDate")
                if d_str:
                    try:
                        d = datetime.strptime(d_str, "%d-%b-%Y").date()
                    except ValueError:
                        d = datetime.strptime(d_str, "%Y-%m-%d").date()
                    existing = db.query(MarketSession).filter(
                        MarketSession.session_date == d
                    ).first()
                    if not existing:
                        open_dt = datetime(d.year, d.month, d.day, 9, 15, 0)
                        close_dt = datetime(d.year, d.month, d.day, 15, 30, 0)
                        db.add(MarketSession(
                            session_date=d,
                            session_type="NORMAL",
                            open_time=open_dt,
                            close_time=close_dt,
                            description=entry.get("description", "Trading day"),
                        ))
                        added += 1
            if added:
                db.commit()
            return {"ok": True, "sessions_added": added}
        return {"ok": False, "error": f"NSE returned {resp.status_code}"}
    except Exception as e:
        return {"ok": False, "error": str(e)}


_screener_cache = {"data": None, "ts": 0.0}
_screener_cache_lock = threading.Lock()

def _apply_screener_filters(data, sector, rsi_min, rsi_max, price_min, price_max,
                             change_min, change_max, vol_ratio_min, vol_ratio_max,
                             page, page_size):
    f = data
    if sector and sector.lower() not in ('', 'all', 'any'):
        sec_clean = sector.strip()
        aliases = _get_sector_aliases(sec_clean)
        f = [r for r in f if _is_sector_match(r.get("sector"), aliases)]
    if price_min is not None:
        f = [r for r in f if r.get("price", 0) >= price_min]
    if price_max is not None:
        f = [r for r in f if r.get("price", 0) <= price_max]
    if change_min is not None:
        f = [r for r in f if r.get("change_pct", 0) >= change_min]
    if change_max is not None:
        f = [r for r in f if r.get("change_pct", 0) <= change_max]
    if rsi_min is not None:
        f = [r for r in f if r.get("rsi") is not None and r["rsi"] >= rsi_min]
    if rsi_max is not None:
        f = [r for r in f if r.get("rsi") is not None and r["rsi"] <= rsi_max]
    if vol_ratio_min is not None:
        f = [r for r in f if r.get("vol_ratio") is not None and r["vol_ratio"] >= vol_ratio_min]
    if vol_ratio_max is not None:
        f = [r for r in f if r.get("vol_ratio") is not None and r["vol_ratio"] <= vol_ratio_max]

    # Explicit sort for top losers (worst loss first) or gainers (highest gain first)
    if change_max is not None and change_max <= 0:
        f.sort(key=lambda r: r.get("change_pct", 0))
    elif change_min is not None and change_min >= 0:
        f.sort(key=lambda r: r.get("change_pct", 0), reverse=True)

    total = len(f)
    ps = max(1, min(page_size, 500))
    pg = max(1, page)
    start = (pg - 1) * ps
    return {"total": total, "page": pg, "page_size": ps, "data": f[start: start + ps]}

_crypto_cache = {"data": None, "ts": 0.0}
_crypto_cache_lock = threading.Lock()

async def _crypto_refresh_and_cache():
    """Fetch CoinGecko prices and update the in-memory cache. Background-only so
    the request path never waits on the external API."""
    try:
        import aiohttp
        ids = "bitcoin,ethereum,ripple,cardano,solana,dogecoin,polkadot,chainlink,avalanche-2,litecoin"
        url = f"https://api.coingecko.com/api/v3/simple/price?ids={ids}&vs_currencies=usd&include_24hr_change=true&include_market_cap=true"
        async with aiohttp.ClientSession() as session:
            async with session.get(url, timeout=10) as resp:
                data = await resp.json()
        result = []
        mapping = {
            "bitcoin": "BTC", "ethereum": "ETH", "ripple": "XRP",
            "cardano": "ADA", "solana": "SOL", "dogecoin": "DOGE",
            "polkadot": "DOT", "chainlink": "LINK", "avalanche-2": "AVAX", "litecoin": "LTC"
        }
        for cg_id, symbol in mapping.items():
            d = data.get(cg_id, {})
            price = d.get("usd", 0)
            change_24h = d.get("usd_24hr_change", 0)
            mcap = d.get("usd_market_cap", 0)
            result.append({
                "symbol": symbol, "name": cg_id.replace("-2","").replace("-"," ").title(),
                "price": round(price, 2) if price < 1000 else round(price, 0),
                "change_24h": round(change_24h, 2) if change_24h else 0,
                "market_cap": mcap
            })
        with _crypto_cache_lock:
            _crypto_cache["data"] = result
            _crypto_cache["ts"] = time.time()
        return result
    except Exception as e:
        print(f"[Crypto] Error: {e}")
        return None


_crypto_refresh_task = None


@app.get("/api/crypto-prices")
async def get_crypto_prices():
    """Return live crypto prices from CoinGecko (free, no API key needed).

    P0.2: serve the cache immediately; refresh CoinGecko in the background so a
    cold request never waits on the external API.
    """
    global _crypto_refresh_task
    now = time.time()
    with _crypto_cache_lock:
        data = _crypto_cache["data"]
        fresh = data is not None and now - _crypto_cache["ts"] < 60
    if fresh:
        return data

    try:
        if _crypto_refresh_task is None or _crypto_refresh_task.done():
            _crypto_refresh_task = asyncio.create_task(_crypto_refresh_and_cache())
    except RuntimeError:
        pass

    return data or []

def _compute_rsi(closes, period=14):
    if len(closes) < period + 1:
        return None
    gains, losses = 0.0, 0.0
    for i in range(1, period + 1):
        diff = closes[i] - closes[i - 1]
        if diff >= 0:
            gains += diff
        else:
            losses -= diff
    if losses == 0:
        return 100.0
    avg_gain = gains / period
    avg_loss = losses / period
    rs = avg_gain / avg_loss
    rsi = 100 - (100 / (1 + rs))
    for i in range(period + 1, len(closes)):
        diff = closes[i] - closes[i - 1]
        gain = diff if diff > 0 else 0
        loss = -diff if diff < 0 else 0
        avg_gain = (avg_gain * (period - 1) + gain) / period
        avg_loss = (avg_loss * (period - 1) + loss) / period
        if avg_loss == 0:
            rsi = 100.0
        else:
            rs = avg_gain / avg_loss
            rsi = 100 - (100 / (1 + rs))
    return round(rsi, 1)

async def _thread_query(fn):
    """Run DB work on its OWN session inside a worker thread.

    A SQLAlchemy Session is NOT thread-safe, and the request's session must not be
    used from ``asyncio.to_thread``. Doing so could leave a connection checked out
    in an aborted transaction -- measured 2026-11-04: 50 of 51 connections idle in
    transaction, the app pool fully exhausted, and every request waiting (health
    took 19-30 s). This helper opens, rolls back and closes its own session.
    """
    def _inner():
        # SessionLocal is conventionally imported inside the function in this
        # module (module-level name is not bound), so import it here too.
        from database import SessionLocal
        session = SessionLocal()
        try:
            return fn(session)
        finally:
            try:
                session.rollback()
            except Exception:
                pass
            try:
                session.close()
            except Exception:
                pass
    return await asyncio.to_thread(_inner)


@app.get("/api/screener")
async def get_screener(
    search: Optional[str] = None,
    sector: Optional[str] = None,
    rsi_min: Optional[float] = None,
    rsi_max: Optional[float] = None,
    price_min: Optional[float] = None,
    price_max: Optional[float] = None,
    change_min: Optional[float] = None,
    change_max: Optional[float] = None,
    vol_ratio_min: Optional[float] = None,
    vol_ratio_max: Optional[float] = None,
    page: int = 1,
    page_size: int = 100,
    db: Session = Depends(get_db),
):
    """Return screener data with optional server-side filters and pagination.

    Priority for price data:
      1. AngelOne WS live ticks  (during market hours)
      2. yfinance batch fetch    (market hours fallback)
      3. StockData last close    (after market / weekend / no live data)

    Ticker universe: ALL stocks in stock_metadata (not just premium).
    If MOVER_TICKERS is empty (no premium flag set), fall back to all stocks.
    """
    try:
        # ── 1. Build ticker universe ────────────────────────────────────────
        if search:
            search_clean = search.strip().upper()
            from sqlalchemy import or_
            rows = await _thread_query(lambda s: s.query(models.StockMetadata.ticker).filter(
                or_(
                    models.StockMetadata.ticker.ilike(f"%{search_clean}%"),
                    models.StockMetadata.name.ilike(f"%{search_clean}%")
                )
            ).distinct().limit(200).all())
            stocks = list(dict.fromkeys([r[0] for r in rows]))
        elif sector and sector.lower() not in ('', 'all', 'any'):
            sec_clean = sector.strip()
            aliases = _get_sector_aliases(sec_clean)
            sec_tickers = []
            
            # Dynamic reload from sector_data.json if needed
            if not _SECTOR_MAP:
                _sec_path = os.path.join(os.path.dirname(__file__), "sector_data.json")
                if os.path.exists(_sec_path):
                    try:
                        with open(_sec_path, "r") as _sf:
                            _s_raw = json.load(_sf)
                        _SECTOR_MAP.update({k.upper(): v for k, v in _s_raw.items()})
                        for _tk, _sc in _SECTOR_MAP.items():
                            if _sc not in _sector_tickers: _sector_tickers[_sc] = []
                            _sector_tickers[_sc].append(_tk)
                    except Exception:
                        pass

            for k, v in _sector_tickers.items():
                if _is_sector_match(k, aliases):
                    sec_tickers.extend(v)
            
            from sqlalchemy import or_
            db_conditions = []
            for a in aliases:
                if not a:
                    continue
                if len(a) <= 3:
                    db_conditions.append(models.StockMetadata.sector == a)
                    db_conditions.append(models.StockMetadata.sector.ilike(f"{a} %"))
                    db_conditions.append(models.StockMetadata.sector.ilike(f"% {a}"))
                    db_conditions.append(models.StockMetadata.sector.ilike(f"% {a} %"))
                else:
                    db_conditions.append(models.StockMetadata.sector.ilike(f"%{a}%"))

            db_rows = await _thread_query(lambda s: s.query(models.StockMetadata.ticker).filter(
                or_(*db_conditions)
            ).distinct().all())
            db_sec_tickers = [r[0] for r in db_rows]

            map_tickers = []
            for tkr, s_name in _SECTOR_MAP.items():
                if _is_sector_match(s_name, aliases):
                    map_tickers.append(tkr)

            stocks = list(dict.fromkeys(sec_tickers + db_sec_tickers + map_tickers))
        else:
            # THE "No stocks found" ROOT CAUSE lives here.
            #
            # The old form was:
            #   SELECT DISTINCT ticker FROM stock_metadata
            #   WHERE ticker IN (SELECT DISTINCT ticker FROM candles WHERE timeframe='1D')
            #   ORDER BY ticker LIMIT 300
            # It materialises DISTINCT over EVERY 1D row and measured **17.96 s** against
            # the session's 30 s `statement_timeout`. Under any concurrent load it crossed
            # 30 s, PostgreSQL cancelled it, and the psycopg2 transaction stayed ABORTED —
            # after which every later query in the same session raised
            # `InFailedSqlTransaction`. `stocks` then fell back to the 30 hardcoded names,
            # the metadata/history lookups failed, and the page rendered
            # "No stocks match your scan criteria" with no filter applied.
            #
            # An EXISTS probe walks ix_candles_ticker_tf_ts per ticker instead:
            # measured **0.11 s** for the same 300 rows (5.25 s for all 5,303).
            try:
                from sqlalchemy import text as _sa_txt
                rows = await _thread_query(lambda s: s.execute(_sa_txt(
                    "SELECT m.ticker FROM stock_metadata m "
                    "WHERE EXISTS (SELECT 1 FROM candles c "
                    "              WHERE c.ticker = m.ticker "
                    "                AND c.timeframe = '1D' "
                    "                AND c.timestamp >= NOW() - INTERVAL '30 days') "
                    "ORDER BY m.ticker LIMIT 300"
                )).fetchall())
                stocks = list(dict.fromkeys([r[0] for r in rows]))
                if len(stocks) < 30:
                    rows_fallback = await _thread_query(lambda s: s.execute(_sa_txt("SELECT DISTINCT ticker FROM stock_metadata ORDER BY ticker LIMIT 300")).fetchall())
                    stocks = list(dict.fromkeys(stocks + [r[0] for r in rows_fallback]))
            except Exception as _uni_err:
                print(f"[Screener] universe query failed ({_uni_err}); rolling back")
                try:
                    db.rollback()
                except Exception:
                    pass
                stocks = []

        if not search and not sector and (not stocks or len(stocks) < 10):
            fallback = ['RELIANCE','TCS','HDFCBANK','INFY','ICICIBANK','SBIN',
                        'BHARTIARTL','ITC','WIPRO','LT','HINDUNILVR','MARUTI',
                        'DRREDDY','HCLTECH','AXISBANK','BAJFINANCE','KOTAKBANK',
                        'TITAN','ASIANPAINT','NTPC','SUNPHARMA','ULTRACEMCO',
                        'ONGC','POWERGRID','M&M','TATAMOTORS','TATASTEEL','JSWSTEEL',
                        'ADANIPORTS','GRASIM']
            for fb in fallback:
                if fb not in stocks:
                    stocks.append(fb)

        stocks = list(dict.fromkeys(stocks))

        # ── 2. Serve cached data if fresh (< 5 min) and NOT performing search or sector filter ──
        if not search and not sector:
            now_ts = time.time()
            with _screener_cache_lock:
                cached = _screener_cache.get("data")
                cached_ts = _screener_cache.get("ts", 0.0)
            if cached and (now_ts - cached_ts) < 300:
                return _apply_screener_filters(
                    cached, sector, rsi_min, rsi_max, price_min, price_max,
                    change_min, change_max, vol_ratio_min, vol_ratio_max, page, page_size
                )

        # ── 3. Fetch live prices (pass market_open=True so yfinance tries) ──
        market_open = is_market_open_now()
        # CHUNKED price fetch. `fetch_batch_live_data` caps a single call at 50
        # tickers ("[Live] Batch too large (300), truncating to 50"), so the screener
        # only ever had live prices for the first 50 of its 300-ticker universe. The
        # other 250 then depended entirely on the DB history fallback below — and
        # whenever that query failed, they were dropped and the page showed
        # "No stocks match your scan criteria" with no filters applied.
        prices = {}
        _BATCH = 50
        for _i in range(0, len(stocks), _BATCH):
            try:
                _part = await fetch_batch_live_data(stocks[_i:_i + _BATCH], market_open=market_open)
                if _part:
                    prices.update(_part)
            except Exception as _px_err:
                print(f"[Screener] price batch {_i} failed: {_px_err}")

        # ── 4. Fetch historical data from DB for RSI + avg volume ────────────
        from datetime import timedelta

        avg_vol_cache: dict = {}   # ticker → (avg_volume, closes_list)
        last_candle_cache: dict = {}  # ticker → last candles(1D) row (fallback price)
        last_day_vol: dict = {}    # ticker -> latest stored daily volume
        meta_by_ticker: dict = {}

        def _fetch_screener_db_data():
            from types import SimpleNamespace as _NS

            # Metadata for ticker names and sectors.
            #
            # ROLLBACK MATTERS HERE: a failed statement leaves the psycopg2 transaction
            # in the ABORTED state, and every later query on this session then raises
            # `InFailedSqlTransaction: current transaction is aborted`. That is exactly
            # what emptied the historical caches below and produced the "No stocks
            # found" pages. Rolling back keeps the rest of the request usable.
            try:
                m_rows = db.query(models.StockMetadata).filter(models.StockMetadata.ticker.in_(stocks)).all()
                for m in m_rows:
                    if m.ticker not in meta_by_ticker:
                        meta_by_ticker[m.ticker] = m
            except Exception as _meta_err:
                print(f"[Screener] metadata query failed ({_meta_err}); rolling back")
                try:
                    db.rollback()
                except Exception:
                    pass

            # 4a. Daily history for RSI + median volume.
            #
            # Only the newest 21 daily rows per ticker are needed, but this used to load
            # the whole 60-day window as ORM objects: measured 111,028 rows / 22.61 s for
            # a 3,151-ticker universe (1.29 s even for the 300-ticker default). A LATERAL
            # join walks ix_candles_ticker_tf_ts per ticker and returns 21 rows each —
            # measured 0.05 s for 300 tickers / 0.27 s for the full universe.
            cutoff = datetime.now(IST).date() - timedelta(days=60)
            cutoff_dt = datetime(cutoff.year, cutoff.month, cutoff.day)
            try:
                from sqlalchemy import text as _sa_text
                _hist_rows = db.execute(_sa_text("""
                    SELECT t.ticker, c.timestamp, c.open, c.close, c.volume
                    FROM unnest(:tick) AS t(ticker)
                    CROSS JOIN LATERAL (
                        SELECT timestamp, open, close, volume
                        FROM candles
                        WHERE ticker = t.ticker
                          AND timeframe = '1D'
                          AND close > 0
                          AND timestamp >= :cut
                        ORDER BY timestamp DESC
                        LIMIT 21
                    ) c
                    ORDER BY t.ticker, c.timestamp ASC
                """), {"tick": list(stocks), "cut": cutoff_dt}).fetchall()
            except Exception as _hist_err:
                print(f"[Screener] history query failed ({_hist_err}); rolling back")
                try:
                    db.rollback()
                except Exception:
                    pass
                _hist_rows = []

            grouped: dict = {}
            for r in _hist_rows:
                grouped.setdefault(r[0], []).append(r)      # already ascending by time

            for t, rows in grouped.items():
                closes = [float(x[3]) for x in rows if x[3] and x[3] > 0]
                volumes = [int(x[4]) for x in rows if x[4] and x[4] > 0]
                # MEDIAN, not mean. A handful of corrupt BACKFILL 1D rows carry
                # absurd volumes (HDFCLIFE 2026-10-06 = 8,754,133,922; YESBANK =
                # 24,973,353,469), and averaging turns those into an "average
                # volume" 100x-1000x too high, which silently breaks the
                # volume-ratio filter. The median ignores them.
                base = volumes[:-1] if len(volumes) > 1 else volumes
                if len(base) >= 5:
                    _sb = sorted(base)
                    _mid = len(_sb) // 2
                    avg_v = float(_sb[_mid]) if len(_sb) % 2 else (_sb[_mid - 1] + _sb[_mid]) / 2.0
                else:
                    avg_v = None
                avg_vol_cache[t] = (avg_v, closes)
                # Latest STORED daily volume: the live quote from the REST poller
                # and from the DB snapshot carries no volume, so without this the
                # screener reports volume 0 and vol_ratio falls back to 1.0.
                for x in reversed(rows):
                    if x[4] and x[4] > 0:
                        last_day_vol[t] = int(x[4])
                        break

            # 4b. Last candle for any ticker with no live price.
            # SimpleNamespace keeps the call site (`sd.close`, `sd.open`, `sd.volume`)
            # unchanged while avoiding ORM object construction.
            for t in stocks:
                if prices.get(t, {}).get("current_price"):
                    continue
                rows = grouped.get(t)
                if rows:
                    last = rows[-1]
                    last_candle_cache[t] = _NS(
                        close=float(last[3]),
                        open=float(last[2] or 0) or float(last[3]),
                        volume=int(last[4] or 0),
                        timestamp=last[1],
                    )


        await asyncio.to_thread(_fetch_screener_db_data)

        # ── 5. Build result rows ─────────────────────────────────────────────
        result = []
        seen_tickers = set()
        for ticker in stocks:
            if ticker in seen_tickers:
                continue
            seen_tickers.add(ticker)

            p = prices.get(ticker, {})
            cp = _safe_float(p.get("current_price") or p.get("current"))

            # Fallback: use last historical close from candles(1D)
            using_historical = False
            if cp == 0:
                sd = last_candle_cache.get(ticker)
                if sd and sd.close and sd.close > 0:
                    cp = float(sd.close)
                    using_historical = True
                    # Reconstruct change from open/prev_close in candle row
                    prev_c = float(sd.close)   # candles has no adj_close; use close
                    open_p = float(sd.open or sd.close)
                    # Use prior day close if available from candles
                    _, closes_hist = avg_vol_cache.get(ticker, (None, []))
                    if len(closes_hist) >= 2:
                        prev_c = closes_hist[-2]
                    p = {
                        "current_price": cp,
                        "prev_close": prev_c,
                        "open": open_p,
                        "volume": _safe_int(sd.volume),
                    }
                else:
                    continue  # truly no data at all

            prev_close = _safe_float(p.get("prev_close"))
            open_p     = _safe_float(p.get("open"))
            change     = round(cp - (prev_close if prev_close else open_p if open_p else cp), 2)
            change_pct = round((change / prev_close * 100), 2) if prev_close and prev_close != 0 else 0.0
            vol        = _safe_int(p.get("volume"))
            if vol <= 0:
                # The live quote carries no volume for the REST poller and for the
                # DB snapshot sources, which made the screener show volume 0 and
                # forced vol_ratio to 1.0 (so the volume-ratio filter never
                # matched). Fall back to the stored volume of the latest session.
                vol = last_day_vol.get(ticker, 0)

            clean_tkr  = ticker.upper().replace('.NS', '').replace('.BO', '')
            sm_obj     = meta_by_ticker.get(ticker) or meta_by_ticker.get(clean_tkr)
            meta       = STOCK_META.get(ticker, {}) or STOCK_META.get(clean_tkr, {})
            name       = (sm_obj.name if sm_obj and sm_obj.name else None) or meta.get("name") or ticker
            logo       = _safe_logo((sm_obj.logo if sm_obj and sm_obj.logo else None) or meta.get("logo", ""))
            raw_sec    = (sm_obj.sector if sm_obj and sm_obj.sector else None) or meta.get("sector") or _SECTOR_MAP.get(ticker) or _SECTOR_MAP.get(clean_tkr) or "Equities"
            item_sector = raw_sec if raw_sec and raw_sec != "Unknown" else "Equities"

            avg_v, closes = avg_vol_cache.get(ticker, (None, []))
            avg_vol = avg_v if avg_v is not None else (vol if vol > 0 else 0)

            vol_ratio = round(vol / avg_vol, 2) if avg_vol > 0 and vol > 0 else 1.0
            rsi = _compute_rsi(closes) if len(closes) >= 15 else None

            result.append({
                "ticker":      ticker,
                "name":        name,
                "logo":        logo,
                "sector":      item_sector,
                "price":       round(cp, 2),
                "change":      change,
                "change_pct":  change_pct,
                "volume":      vol,
                "avg_volume":  round(avg_vol, 1) if avg_vol else 0,
                "vol_ratio":   vol_ratio,
                "rsi":         rsi,
                "source":      "historical" if using_historical else p.get("source", "live"),
            })

        # Sort by absolute % change descending
        result.sort(key=lambda x: abs(x["change_pct"]), reverse=True)

        print(f"[Screener] Returning {len(result)} stocks "
              f"({sum(1 for r in result if r['source']=='historical')} from StockData fallback)")

        with _screener_cache_lock:
            _screener_cache["data"] = result
            _screener_cache["ts"]   = time.time()

        # ── 6. Apply server-side filters + pagination ────────────────────────
        return _apply_screener_filters(
            result, sector, rsi_min, rsi_max, price_min, price_max,
            change_min, change_max, vol_ratio_min, vol_ratio_max, page, page_size
        )

    except Exception as e:
        import traceback
        err_str = f"[Screener] Error: {e}\n{traceback.format_exc()}"
        print(err_str)
        try:
            with open("screener_error.log", "w") as f:
                f.write(err_str)
        except Exception:
            pass
        # Return stale cache rather than empty on error
        with _screener_cache_lock:
            stale = _screener_cache.get("data")
        if stale:
            return _apply_screener_filters(
                stale, sector, rsi_min, rsi_max, price_min, price_max,
                change_min, change_max, vol_ratio_min, vol_ratio_max, page, page_size
            )
        return {"total": 0, "page": 1, "page_size": page_size, "data": []}



@app.get("/api/time")
async def get_server_time(response: Response):
    """Server UTC clock. `server_time` = epoch seconds (TradingView getServerTime);
    `server_time_ms` = the same instant in milliseconds (the header clock of the new frontend uses it).
    Never cached: nginx would otherwise hand out a 10 s old time, or a stale one while the backend is down."""
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Accel-Expires"] = "0"
    now = time.time()
    return {"server_time": int(now), "server_time_ms": int(now * 1000)}

# Removed intentional /sentry-debug ZeroDivisionError — was polluting Sentry with noise


# ==================== STATIC FILES MOUNT ====================

from fastapi.staticfiles import StaticFiles

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FRONTEND_DIR = os.path.abspath(os.getenv("FRONTEND_DIR") or os.path.join(BASE_DIR, "frontend"))
# Repo layout (2026-12-12): <repo>/backend (this file), <repo>/frontend (served UI), <repo>/assets/logos.
# FRONTEND_DIR / LOGOS_DIR in backend/.env override these (production keeps its own paths).
LOGOS_DIR = os.path.abspath(os.getenv("LOGOS_DIR") or os.path.join(BASE_DIR, "assets", "logos"))

def _startup_backfill(tickers: list, now: datetime):
    """Background pre-warm yfinance cache for tickers (intraday not persisted to DB).
    Warms both index and stock tickers so first user chart load is instant."""
    from aggregator import snap_to_nse_session, fix_ohlc
    import yfinance as yf
    warm = [t for t in tickers if t]
    if not warm:
        return
    for ticker in warm:
        clean = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
        for interval in ("5m", "15m"):
            try:
                _fetch_yfinance_intraday(None, clean, interval, use_bg_semaphore=True)
            except Exception as e:
                print(f"[PreWarm] Error {clean} {interval}: {e}")


_INDEX_TICK_DIAG = frozenset((
    "MIDCAP", "MIDCPNIFTY", "SMALLCAP", "NIFTYSMLCAP100", "NIFTY", "NIFTY50",
    "BANKNIFTY", "NIFTYBANK", "SENSEX", "FINNIFTY", "NIFTY_FIN_SERVICE", "NIFTYFIN",
))
_INDEX_TICK_DIAG_LAST: dict = {}
_MIDCAP_TOKEN_DIAG: dict = {}


def _on_angel_tick(ticker: str, data: dict):
    """Called from AngelOne WS thread — buffers tick for async broadcast + feeds aggregator."""
    global _last_angel_tick_time
    _last_angel_tick_time = time.time()
    _last_angel_ts_per_ticker[ticker] = time.time()

    # ── DIAGNOSTIC (index only, no behaviour change) ─────────────────────────
    # A tick whose current_price and its own open disagree by more than 10 %
    # cannot describe one instrument. Measured 2026-10-27: MIDCAP carried
    # current_price ~16,4xx while open ~13,2xx (Nifty Midcap 50 vs Nifty Mid
    # Select) and produced 24 % five-minute candles. This logs the whole record
    # (throttled to once per ticker per minute) so the offending writer is
    # identifiable instead of guessed.
    try:
        if str(ticker).upper() in _INDEX_TICK_DIAG:
            _diag_cp = data.get("current_price") or data.get("current") or 0
            _diag_op = data.get("open") or 0
            if _diag_cp and _diag_op and abs(_diag_cp - _diag_op) / _diag_op > 0.10:
                _diag_now = time.time()
                if _diag_now - _INDEX_TICK_DIAG_LAST.get(ticker, 0) > 60:
                    _INDEX_TICK_DIAG_LAST[ticker] = _diag_now
                    print(f"[TickDiag] {ticker}: current_price={_diag_cp} but open={_diag_op} "
                          f"({abs(_diag_cp - _diag_op) / _diag_op * 100:.1f}% apart) "
                          f"source={data.get('_source')} _ts={data.get('_ts')} "
                          f"token={data.get('token')} prev_close={data.get('prev_close')} "
                          f"high={data.get('high')} low={data.get('low')}")
    except Exception:
        pass

    # ── DIAGNOSTIC: which WIRE TOKEN does a MIDCAP tick actually come from? ───
    # Pure logging, once every 30 s. `get_token('MIDCAP')` is 99926074 (NIFTY MID
    # SELECT, ~13,26x) while the corrupt bars carry Nifty Midcap 50 (~16,4xx,
    # token 99926014), and the tick record itself is self-consistent — so the only
    # remaining discriminator is the token on the wire. The one-time map dump
    # shows every token currently aliased to MIDCAP.
    try:
        if str(ticker).upper() == "MIDCAP":
            _md_now = time.time()
            if _md_now - _MIDCAP_TOKEN_DIAG.get("t", 0) > 30:
                _MIDCAP_TOKEN_DIAG["t"] = _md_now
                print(f"[TokenDiag] MIDCAP tick: token={data.get('token')} "
                      f"name={data.get('name')} price={data.get('current_price')} "
                      f"open={data.get('open')} source={data.get('_source')}")
                if not _MIDCAP_TOKEN_DIAG.get("map_dumped"):
                    _MIDCAP_TOKEN_DIAG["map_dumped"] = True
                    try:
                        _tm = getattr(angelone_service, "token_to_ticker_map", {}) or {}
                        _mapped = {str(t): str(n) for t, n in _tm.items()
                                   if str(n).upper() in ("MIDCAP", "MIDCPNIFTY")}
                        print(f"[TokenDiag] tokens mapped to MIDCAP: {_mapped}")
                        _subs = getattr(angelone_service, "subscribed_tokens", None)
                        if _subs:
                            print(f"[TokenDiag] MIDCAP/Midcap-50 tokens subscribed: "
                                  f"{[t for t in ('99926074', '99926014') if t in {str(x) for x in _subs}]}")
                    except Exception as _mx:
                        print(f"[TokenDiag] map dump failed: {_mx}")
    except Exception:
        pass

    # Session gate. A quote whose broker/exchange timestamp proves it belongs to
    # an EARLIER session must never be BUFFERED: `_angel_tick_buffer` is exactly
    # what _broadcast_angel_ticks pushes to every websocket client, and
    # republishing replayed snapshots kept a closed market visibly moving (ticker
    # strip, minichart, Top Gainers/Losers rows) long after the session ended.
    # It is still recorded in latest_ticks (the live-price readers apply this
    # same gate themselves) and is already excluded from candle formation, so
    # this closes the last ungated consumer without changing any other contract.
    #
    # On a NON-TRADING day (weekend/holiday) the broker's replayed packets often
    # carry no exchange timestamp at all, so per-tick staleness cannot be proven
    # and the predicate above would trust them. No quote received on such a day
    # can be a live price, so nothing is published at all.
    session_current = (
        is_trading_day_now()
        and _tick_is_current_session({"_exch_ts": data.get("_ts")}, is_market_open_now())
    )
    try:
        cp = data.get("current_price", 0)
        pc = data.get("prev_close", 0)
        change = round(cp - pc, 2) if pc else 0
        change_pct = round(((cp - pc) / pc) * 100, 2) if pc and pc != 0 else 0
        with _angel_tick_buffer_lock:
            tick_open = data.get("open")
            tick_high = data.get("high")
            tick_low = data.get("low")
            daily_volume = data.get("volume", 0)
            actual_tick_volume = data.get("tick_volume", 0)
            # An LTP-only packet carries no cumulative day volume. Keep the last
            # known value rather than publishing 0 (which the movers/live-price
            # readers would then show as "Volume: 0"). Bare dict read: the WS
            # caller already holds latest_ticks_lock (RLock), and a dict.get is
            # atomic, so no lock ordering changes.
            if not daily_volume:
                try:
                    _prev_vol = int((angelone_service.latest_ticks.get(ticker) or {}).get("volume", 0) or 0)
                except (TypeError, ValueError):
                    _prev_vol = 0
                if _prev_vol > 0:
                    daily_volume = _prev_vol
            tick_entry = {
                "current_price": cp,
                "current": cp,
                "prev_close": pc,
                "change": change,
                "change_pct": change_pct,
                "volume": daily_volume,
                # P2.4: preserve the tick's real provider and stamp a fresh
                # receive time. Hardcoding "_source": "angel_ws" and omitting
                # "_received_ts" here meant that after ANY tick the REST pollers'
                # own freshness guard ("existing._source == 'angel_ws' and
                # now - _received_ts < 2/5s") could never fire -- so an older REST
                # snapshot could overwrite a newer WS tick. With the metadata
                # intact, a WS tick correctly wins for its recency window while
                # REST->REST polling is unaffected (source stays rest_poller).
                "_source": data.get("_source") or "angel_ws",
                # Preserve the broker/exchange timestamp separately. `_ts` and
                # `_received_ts` are overwritten with server time below, which
                # previously made a stale replayed quote (broker sends an old
                # snapshot for some illiquid tokens) indistinguishable from a
                # live one. `_exch_ts` lets callers gate on the session the
                # quote actually belongs to.
                "_exch_ts": data.get("_ts"),
                "_received_ts": time.time(),
                "_ts": time.time(),
            }
            if tick_open is not None and tick_open > 0: tick_entry["open"] = tick_open
            if tick_high is not None and tick_high > 0: tick_entry["high"] = tick_high
            if tick_low is not None and tick_low > 0:  tick_entry["low"]  = tick_low
            if session_current:
                _angel_tick_buffer[ticker] = tick_entry

            # Mirror to index aliases so both NIFTY and NIFTY50 (and other index pairs) always receive the tick
            INDEX_MIRRORS = {
                "NIFTY": ["NIFTY50"],
                "NIFTY50": ["NIFTY"],
                "BANKNIFTY": ["NIFTYBANK"],
                "NIFTYBANK": ["BANKNIFTY"],
                "FINNIFTY": ["NIFTY_FIN_SERVICE", "NIFTYFIN"],
                "MIDCAP": ["MIDCPNIFTY"],
                "SMALLCAP": ["NIFTYSMLCAP100"],
            }
            if session_current and ticker in INDEX_MIRRORS:
                for alias in INDEX_MIRRORS[ticker]:
                    _angel_tick_buffer[alias] = dict(tick_entry)

        with angelone_service.latest_ticks_lock:
            angelone_service.latest_ticks[ticker] = dict(tick_entry)
            if ticker in INDEX_MIRRORS:
                for alias in INDEX_MIRRORS[ticker]:
                    angelone_service.latest_ticks[alias] = dict(tick_entry)

        # ── Feed tick into aggregator for candle formation ──────────────
        # Pass the broker timestamp (if available) for stale-tick detection.
        # A tick whose exchange timestamp proves it belongs to a PREVIOUS
        # session must not reach the aggregator: process_tick() coerces any
        # tick_ts older than 30s to "now", which is exactly how a replayed
        # stale snapshot became a bogus candle in the CURRENT bucket. The
        # helper only rejects a provably-stale timestamp and trusts missing/
        # invalid ones, so legitimate same-session delayed ticks still flow.
        tick_epoch = data.get("_ts", time.time())
        # PHASE 2B ISOLATION (contamination path C1a): a derivative tick must
        # never become an equity candle row -- and, through the 1D reconcilers,
        # never seed an equity daily row either.
        if cp > 0 and session_current and not instrument_class.is_derivative(ticker):
            candle_aggregator.process_tick(
                ticker, cp, actual_tick_volume, tick_ts=tick_epoch,
                day_open=tick_open, day_high=tick_high, day_low=tick_low,
                day_volume=daily_volume
            )
            _last_aggregator_feed_ts[ticker] = tick_epoch
            _monitoring["aggregator_ticks_processed"] += 1
    except Exception as e:
        print(f"[AngelTick] _on_angel_tick error for {ticker}: {e}")

async def _broadcast_angel_ticks():
    """Fast loop: flushes AngelOne WS tick buffer to dashboard clients every ~200ms.
    Uses a low-latency adaptive sleep: 200ms when ticks flow, 1s when idle.
    Instantly wakes when new ticks arrive (next loop iteration)."""
    while True:
        try:
            batch = None
            with _angel_tick_buffer_lock:
                if _angel_tick_buffer:
                    batch = dict(_angel_tick_buffer)
                    _angel_tick_buffer.clear()
            if batch:
                await manager.broadcast({
                    "type": "price_update",
                    "data": batch,
                    "ts": datetime.now(IST).isoformat()
                })
                await asyncio.sleep(0.05)  # 50ms while ticks flow (ultra responsive)
            else:
                await asyncio.sleep(0.05)  # 50ms when idle for near-instant wake on tick
        except Exception as e:
            print(f"[AngelTick] Broadcast error: {e}")
            await asyncio.sleep(0.1)

# ── Background-task registry (Batch 2: graceful shutdown) ──
# Every asyncio.create_task(...) call inside startup() is wrapped with
# _track_task() so shutdown can cancel + await ALL of them, not just the
# one task (_event_loop_probe_task) the previous shutdown handler knew
# about. A plain list is enough here -- workers=1 (gunicorn.conf.py) means
# there is exactly one process appending to it, all from the same event
# loop, so no lock is needed.
async def _option_candle_prefill():
    """Off-peak prefill of OPTION contract candles (in-process: owns the session).

    A standalone script cannot log in to the broker without stealing the app's
    session, so this runs INSIDE the app and feeds the same background warmer the
    chain page uses. Off-peak it stores the ATM band of both front expiries so
    that tomorrow every chart a visitor opens is a database read instead of a
    provider call from the (saturated) shared historical quota.

    Opt-in via OPTIONS_PREFILL_ON_START=1 so it can never surprise an operator.
    """
    import os as _os
    if (_os.getenv("OPTIONS_PREFILL_ON_START", "0") or "").strip().lower() not in ("1", "true", "yes", "on"):
        return
    await asyncio.sleep(120)                     # let startup settle first
    try:
        from aggregator import is_market_hour
        if is_market_hour(database.get_ist_now()):
            print("[OptionPrefill] market open: skipping (user charts own the quota)")
            return
        import option_warm
        strikes = int(_os.getenv("OPTIONS_PREFILL_STRIKES", "10"))
        total = 0
        for underlying in ("NIFTY", "BANKNIFTY"):
            try:
                added = await asyncio.to_thread(option_warm.enqueue_chain, underlying, strikes)
                total += added
                print(f"[OptionPrefill] {underlying}: queued {added} contracts (ATM +-{strikes})")
            except Exception as exc:
                print(f"[OptionPrefill] {underlying} failed: {exc}")
        print(f"[OptionPrefill] total queued: {total} (warmed in the background)")
    except Exception as exc:
        print(f"[OptionPrefill] error: {exc}")


async def _broadcast_option_chain():
    """Push live option premiums for the chain a visitor is looking at.

    Modelled on the reference implementation: the visible contracts are kept
    tick-live on the broker socket (mode 3, the only mode carrying open
    interest) and only the ones that MOVED are sent, at most 2.5 Hz, as
    ``[[token, ltp, oi], ...]``. The table patches those cells in place, so the
    chain no longer needs a REST re-fetch (1 optionGreek + 1-2 quote calls) just
    to make its prices tick.

    Costs nothing when nobody is watching: ``publish()`` returns None for an
    empty watch set and the loop simply sleeps.
    """
    import option_live_ws as _live_ws
    while True:
        try:
            frame = _live_ws.publish()
            if frame:
                await manager.broadcast({
                    "type": "option_chain_delta",
                    "data": frame,
                    "ts": datetime.now(IST).isoformat(),
                })
                await asyncio.sleep(0.2)
            else:
                await asyncio.sleep(0.25)
        except Exception as e:
            print(f"[OptionChainWS] Broadcast error: {e}")
            await asyncio.sleep(0.5)


_background_tasks: list = []


def _track_task(task: "asyncio.Task") -> "asyncio.Task":
    _background_tasks.append(task)
    return task


def _yf_daily_df_to_candle_rows(df, tkr: str) -> list:
    """Turn one yfinance daily-OHLCV DataFrame into the list-of-dicts shape
    _daily_prefill_all's _fetch_daily() inserts into `candles`.

    EVENT-LOOP-LAG fix (Category B, startup GIL contention): this used to be
    an inline `for idx, row in df.iterrows(): ...` loop. iterrows() boxes
    every row into a fresh Series object -- expensive, and this closure runs
    inside a 3-worker ThreadPoolExecutor at startup for potentially
    thousands of tickers, competing for the GIL with the event-loop thread
    the whole time. itertuples() reads each column's own array directly (no
    per-row Series), which is dramatically cheaper per row and correspondingly
    less GIL time taken from the event loop for the same work.

    Extracted to a module-level, pure (no I/O/DB) function specifically so
    this transformation's output can be unit-tested directly against the
    previous behavior -- see tests/test_daily_prefill_itertuples_equivalence.py.

    Semantic equivalence with the previous `row.get(col, 0) or 0` pattern is
    preserved deliberately, INCLUDING its existing quirks, not "improved":
      - A present-but-NaN OHLC value stays NaN (NaN is truthy, so `NaN or 0`
        evaluates to NaN, not 0) -- harmless in practice because the
        `o > 0 and h > 0 and l > 0 and c > 0` guard below excludes the row
        either way (NaN comparisons are always False).
      - A present-but-NaN Volume raises ValueError from int(NaN), which
        propagates out of this function exactly as it did out of the old
        iterrows loop -- callers that wrapped the old loop in a try/except
        (as _fetch_daily does) see identical failure behavior.
      - A genuinely missing column (yfinance always returns Open/High/Low/
        Close/Volume for a daily download in practice, so this is a
        defensive/theoretical case) is pre-filled with 0 before iterating,
        matching Series.get(col, 0)'s missing-column fallback -- itertuples()
        has no equivalent per-row default, so this must happen up front.
    """
    rows = []
    if df is None or df.empty:
        return rows
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)
    for _col in ("Open", "High", "Low", "Close", "Volume"):
        if _col not in df.columns:
            df[_col] = 0
    for t in df.itertuples(index=True):
        ts = t.Index.to_pydatetime() if hasattr(t.Index, 'to_pydatetime') else t.Index
        ts_naive = ts.replace(tzinfo=None) if (hasattr(ts, 'tzinfo') and ts.tzinfo) else ts
        o = float(t.Open or 0)
        h = float(t.High or 0)
        l = float(t.Low or 0)
        c = float(t.Close or 0)
        v = int(t.Volume or 0)
        if o > 0 and h > 0 and l > 0 and c > 0:
            rows.append({"t": tkr, "ts": ts_naive,
                         "o": o, "h": max(o, h, c), "l": min(o, l, c),
                         "c": c, "v": v, "src": "YFINANCE"})
    return rows


# ── Universe sync: keep stock_metadata in step with the broker's master ──────────
# THE BUG THIS FIXES (measured 2026-10-27): every writer of stock_metadata is a
# one-off seeder, and `load_instruments()` only downloads the broker master when the
# cache file is MISSING. The cache on this box was from 2026-10-11, so the master was
# frozen and every company listed afterwards was invisible -- not in /api/all-stocks,
# not in the screener, not in search. A fresh master holds 2,742 NSE -EQ symbols
# against 2,512 in that stale cache: 135 genuinely new listings (AASTHA, ADROITIND,
# ARCIL, ESDS, DHOOTTRANS, GAJA, ...), none of which had a single candle.
#
# Two traps found while building this, both measured, both guarded below:
#   1. NSE spells `BAJAJ-AUTO` where we store `BAJAJ_AUTO`. Comparing raw strings made
#      all 8 of the first batch of "new" symbols duplicates of stocks we already hold,
#      so comparison is normalised (`_universe_norm`).
#   2. Deactivating on the `-EQ` series alone would have flipped 831 NSE rows, 751 of
#      which have 5m candle data, because BE/BZ/SM are also tradable series. The live
#      set therefore spans every equity series, and deactivation is additionally
#      capped and gated on a complete master.
_UNIVERSE_EQUITY_SERIES = {"EQ", "SM", "BE", "BZ"}   # tradable NSE equity series
_UNIVERSE_JUNK = ("NSETEST", "INAV")                 # test rows / indicative-NAV rows

_MASTER_URL = ("https://margincalculator.angelbroking.com/OpenAPI_File/files/"
               "OpenAPIScripMaster.json")

_MASTER_DOWNLOAD_SNIPPET = r'''
import json, os, sys, tempfile, urllib.request
url = "https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json"
target = sys.argv[1]
raw = urllib.request.urlopen(url, timeout=240).read()
data = json.loads(raw)
if not isinstance(data, list) or len(data) < 50000:
    print("REJECT rows=%s" % (len(data) if isinstance(data, list) else "n/a"))
    sys.exit(3)
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(target) or ".", suffix=".tmp")
with os.fdopen(fd, "w", encoding="utf-8") as f:
    json.dump(data, f)
os.replace(tmp, target)
print("OK rows=%d bytes=%d" % (len(data), len(raw)))
'''


def _universe_norm(ticker: str) -> str:
    """Comparison key only -- `BAJAJ-AUTO` (NSE) and `BAJAJ_AUTO` (ours) are one stock."""
    return (ticker or "").strip().upper().replace("-", "_")


def _universe_is_junk(symbol: str) -> bool:
    s = (symbol or "").upper()
    return s.startswith("TEST") or any(j in s for j in _UNIVERSE_JUNK)


def _mem_available_mb() -> float:
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) / 1024.0
    except Exception:
        pass
    return 0.0


def _remote_master_meta() -> dict:
    """Last-Modified / total size of the remote scrip master, cheaply.

    HEAD is refused by this CDN (measured: HTTPError), which silently disabled the
    republish check and left listing-day symbols undetected. So: try HEAD, then a
    one-byte ranged GET, and read the total size out of Content-Range.
    """
    import urllib.request as _ur
    last = ""
    for mode in ("HEAD", "RANGE"):
        try:
            if mode == "HEAD":
                req = _ur.Request(_MASTER_URL, method="HEAD")
            else:
                req = _ur.Request(_MASTER_URL, method="GET")
                req.add_header("Range", "bytes=0-0")
            with _ur.urlopen(req, timeout=30) as r:
                cr = r.headers.get("Content-Range") or ""
                total = None
                if "/" in cr:
                    try:
                        total = int(cr.rsplit("/", 1)[1])
                    except Exception:
                        total = None
                if total is None:
                    try:
                        total = int(r.headers.get("Content-Length") or 0) or None
                    except Exception:
                        total = None
                return {"mode": mode, "last_modified": r.headers.get("Last-Modified"),
                        "total_bytes": total}
        except Exception as e:
            last = f"{mode}:{type(e).__name__}"
    return {"error": last or "unavailable"}


def _refresh_instrument_cache_if_stale(max_age_hours: float = 20.0) -> dict:
    """Download the broker master when the local cache is stale -- in a SUBPROCESS.

    `json.loads` of the ~38 MB master peaks at several hundred MB of RSS. On this
    913 MB box the service already holds one copy of the index, so doing it in-process
    risks an OOM kill (this instance has a history of them under startup load). The
    child frees its memory on exit and the cache is replaced atomically, so a failed
    download can never destroy a working cache.
    """
    out = {"refreshed": False, "reason": ""}
    try:
        cache_path = angelone_service._cache_path()
        need = False
        if os.path.exists(cache_path):
            age_h = (time.time() - os.path.getmtime(cache_path)) / 3600.0
            need = age_h >= max_age_hours
        else:
            age_h = -1.0
            need = True

        # A listing-day symbol is usually published by the broker in the morning, so
        # an age-only rule would miss it until the next day. Ask the CDN whether the
        # file changed (HEAD, a few hundred bytes) and only download the 38 MB when it
        # really did.
        meta = _remote_master_meta()
        out["remote"] = meta
        try:
            import email.utils as _eu
            if os.path.exists(cache_path):
                # Size is the strongest signal: adding a listing changes the file size
                # immediately, and it survives a CDN that refuses HEAD (which is exactly
                # how JPL, listed 2026-10-28, was missed -- HEAD returned HTTPError and
                # the code fell back to "cache is young, skip").
                local_size = os.path.getsize(cache_path)
                remote_size = meta.get("total_bytes")
                if remote_size and remote_size != local_size:
                    need = True
                    out["reason"] = f"master size changed ({local_size} -> {remote_size})"
                _lm = meta.get("last_modified")
                if not need and _lm and remote_size:
                    _rt = _eu.parsedate_to_datetime(_lm).timestamp()
                    if _rt > os.path.getmtime(cache_path) + 120:
                        need = True
                        out["reason"] = "broker republished the master"
        except Exception as _e:
            out["remote_check"] = f"{type(_e).__name__}"

        if not need:
            out["reason"] = out.get("reason") or f"cache fresh ({age_h:.1f}h old)"
            return out
        import subprocess
        proc = subprocess.run([sys.executable, "-c", _MASTER_DOWNLOAD_SNIPPET, cache_path],
                              capture_output=True, text=True, timeout=900)
        msg = (proc.stdout or "").strip() or ((proc.stderr or "").strip().splitlines() or [""])[-1][:200]
        if proc.returncode != 0:
            out["reason"] = f"download failed (rc={proc.returncode}): {msg}"
            print(f"[UniverseSync] {out['reason']} -- keeping the previous cache")
            return out
        out["refreshed"] = True
        out["reason"] = f"refreshed ({age_h:.1f}h old): {msg}"
        # Make the new tokens resolvable now -- but only with memory headroom to spare.
        avail = _mem_available_mb()
        if avail >= 300:
            try:
                angelone_service.load_instruments()
                out["index_reloaded"] = True
            except Exception as e:
                out["index_reloaded"] = f"failed: {e}"
        else:
            out["index_reloaded"] = (
                f"deferred ({avail:.0f} MB available) -- the next restart loads it")
        return out
    except Exception as e:
        out["reason"] = f"{type(e).__name__}: {e}"
        return out


# ── Logos + sectors for the universe ────────────────────────────────────────────
# LOGOS: /logos/<TICKER>.svg is served statically by nginx. When the file is absent
# nginx falls through to the SPA fallback and answers 200 with HTML, so the <img>
# receives markup it cannot decode and the page's onerror handler hides it -- the
# ticker shows a blank. Measured 2026-10-28: 5,447 files exist (4,999 genuinely
# distinct, i.e. real logos), but BONFIG, TONBO, AASTHA, ARCIL, ESDS, ZETWERK,
# BIRLATOTAL and SMT had none. We now generate a deterministic monogram instead of
# leaving a hole, and only ever write files that are missing -- a real logo is never
# overwritten.
_LOGO_PALETTE = ["#1f6feb", "#8957e5", "#da3633", "#1a7f37",
                 "#bf8700", "#0d67a8", "#a4307a", "#2d8a8a"]


def _data_revision() -> int:
    """Monotonic counter bumped whenever stock_metadata content changes.

    The stocks-version string only folds in COUNT/MAX(id)/active-count, so a
    name-only or sector-only update changes nothing and browsers keep their cached
    list -- exactly how 'JPL' stayed visible as a bare ticker after we filled in
    'Jio Platforms Limited'. This counter is the missing signal; it lives in a small
    file so it needs no schema change and is one cached read per request.
    """
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".data_revision")
    try:
        with open(path, "r", encoding="utf-8") as f:
            return int((f.read() or "0").strip() or 0)
    except Exception:
        return 0


def _bump_data_revision() -> int:
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".data_revision")
    try:
        cur = _data_revision() + 1
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(str(cur))
        os.replace(tmp, path)
        return cur
    except Exception as e:
        print(f"[Revision] bump failed: {e}")
        return _data_revision()


def _logo_svg(ticker: str) -> str:
    t = (ticker or "?").upper()
    alnum = [c for c in t if c.isalnum()] or ["?"]
    mono = alnum[0] + (alnum[1] if len(alnum) > 1 else "")
    h = 0
    for c in t:
        h = (h * 31 + ord(c)) % 1000003
    bg = _LOGO_PALETTE[h % len(_LOGO_PALETTE)]
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">'
            f'<rect width="40" height="40" rx="9" fill="{bg}"/>'
            '<text x="20" y="21" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="16" '
            'font-weight="700" fill="#ffffff" text-anchor="middle" '
            f'dominant-baseline="middle">{mono}</text></svg>')


def _logos_dir() -> str:
    return LOGOS_DIR


def _ensure_logo_files(tickers, cap: int = 5000) -> int:
    """Write a monogram SVG for every ticker that has no logo file. Never overwrites."""
    made = 0
    failed = 0
    try:
        d = _logos_dir()
        if not os.path.isdir(d):
            print(f"[Logos] directory not found ({d}); skipping")
            return 0
        for t in list(tickers)[:cap]:
            name = (t or "").strip().upper()
            if not name:
                continue
            path = os.path.join(d, f"{name}.svg")
            if os.path.exists(path):
                continue
            try:
                with open(path, "w", encoding="utf-8") as f:
                    f.write(_logo_svg(name))
                made += 1
            except Exception as e:
                # One bad filename must never abort the whole pass (it did once: a
                # single permission denial stopped thousands of logos behind it).
                failed += 1
                if failed <= 3:
                    print(f"[Logos] cannot write {name}.svg ({e}) -- continuing")
                continue
        print(f"[Logos] generated {made} monogram(s), {failed} could not be written")
    except Exception as e:
        print(f"[Logos] error: {e}")
    return made


# SECTORS: measured 2026-10-28 -- only 241 of 3,609 NSE rows carried a sector, so the
# screener's sector filter and the sector columns were empty for almost everything.
# yfinance reports a GICS-style sector; the app's vocabulary is its own, so the values
# are mapped onto the names the screener already offers.
_YF_SECTOR_MAP = {
    "technology": "IT",
    "healthcare": "Pharma",
    "consumer defensive": "FMCG",
    "consumer cyclical": "Consumer Durables",
    "basic materials": "Metal",
    "communication services": "Telecom",
    "real estate": "Realty",
    "financial services": "Financial Services",
    "energy": "Energy",
    "industrials": "Industrials",
    "utilities": "Utilities",
}


def _profile_for_ticker(ticker: str):
    """(sector, company_name) for one ticker; either may be None.

    The broker master only carries a short code as the name, so a newly inserted
    ticker used to show 'JPL' where every older row shows 'Jio Platforms Limited'.
    yfinance's longName fixes that.
    """
    try:
        import yfinance as _yf
        info = _yf.Ticker(f"{_yf_equity_symbol(ticker)}.NS").info or {}
        raw = (info.get("sector") or "").strip()
        sec = _YF_SECTOR_MAP.get(raw.lower(), raw) if raw else None
        nm = (info.get("longName") or info.get("shortName") or "").strip() or None
        return sec, nm
    except Exception:
        return None, None


def _sector_for_ticker(ticker: str) -> str:
    """Best-effort sector for one ticker. Returns '' when unknown."""
    return _profile_for_ticker(ticker)[0] or ""


def _enrich_sectors_once(limit: int = 400, workers: int = 4,
                         only_tickers=None) -> dict:
    """Fill `stock_metadata.sector` from yfinance for rows that have none.

    Only rows with an empty sector are touched, so a hand-curated value is never
    overwritten. Newest rows are preferred, which means a ticker added by the nightly
    universe sync gets its sector on the same run. Runs off the request path with a
    small thread pool; the network calls happen in the threads and every DB write is
    done here, in one session.
    """
    out = {"ok": False, "checked": 0, "filled": 0, "unknown": 0}
    try:
        from database import SessionLocal as _SL
        from sqlalchemy import text as _t
        db = _SL()
        try:
            if only_tickers:
                rows = db.execute(_t(
                    "SELECT id, ticker, name FROM stock_metadata WHERE exchange='NSE' "
                    "AND UPPER(ticker) = ANY(:tk)"), {"tk": [t.upper() for t in only_tickers]}
                ).fetchall()
            else:
                rows = db.execute(_t(
                    "SELECT id, ticker, name FROM stock_metadata WHERE exchange='NSE' "
                    "AND (sector IS NULL OR sector='' OR name IS NULL OR name='' "
                    "OR UPPER(name) = UPPER(ticker)) ORDER BY id DESC LIMIT :lim"
                ), {"lim": int(limit)}).fetchall()
            if not rows:
                out["ok"] = True
                return out
            if not only_tickers:
                # Skip anything that is not a live equity symbol (rights entitlements
                # such as SHAH-RE1, BAGMANE.RR, ATLPP.E1 have no yfinance page and
                # wasted an entire 40-row batch the first time this ran).
                _live = _universe_live_symbols()
                if _live:            # never filter against an empty set
                    rows = [r for r in rows if (r[1] or "").upper() in _live]
                if not rows:
                    out["ok"] = True
                    return out
            out["checked"] = len(rows)
            print(f"[Sectors] enriching {len(rows)} ticker(s)")

            results = {}
            try:
                from concurrent.futures import ThreadPoolExecutor
                with ThreadPoolExecutor(max_workers=max(1, workers)) as ex:
                    for (rid, tkr, _nm0), (sec, nm) in zip(rows, ex.map(lambda r: _profile_for_ticker(r[1]), rows)):
                        results[rid] = (tkr, sec, nm)
            except Exception as e:
                print(f"[Sectors] pool failed ({e}); falling back to sequential")
                for rid, tkr, _nm0 in rows:
                    _sec, _nm = _profile_for_ticker(tkr)
                    results[rid] = (tkr, _sec, _nm)

            for rid, (tkr, sec, nm) in results.items():
                if not sec and not nm:
                    out["unknown"] += 1
                    continue
                try:
                    if sec:
                        db.execute(_t("UPDATE stock_metadata SET sector=:s WHERE id=:i"),
                                   {"s": sec, "i": rid})
                        out["filled"] += 1
                    # Only replace a placeholder name (empty, or the bare ticker);
                    # a real company name is never overwritten.
                    if nm:
                        _res = db.execute(_t(
                            "UPDATE stock_metadata SET name=:n WHERE id=:i "
                            "AND (name IS NULL OR name='' OR UPPER(name)=UPPER(ticker))"
                        ), {"n": nm, "i": rid})
                        if (_res.rowcount or 0) > 0:
                            out["renamed"] = out.get("renamed", 0) + 1
                except Exception:
                    continue
            db.commit()
            if out["filled"] or out.get("renamed"):
                _bump_data_revision()
            out["ok"] = True
            print(f"[Sectors] filled={out['filled']} renamed={out.get('renamed', 0)} "
                  f"unknown={out['unknown']} of {out['checked']}")
            return out
        finally:
            db.close()
    except Exception as e:
        print(f"[Sectors] error: {e}")
        out["reason"] = str(e)
        return out


_UNIVERSE_LIVE_CACHE = {"ts": 0.0, "symbols": set()}


def _universe_live_symbols(max_age_sec: float = 3600.0) -> set:
    """Tickers the broker master lists in a tradable NSE equity series.

    Cached for an hour: this walks ~160k master rows and the yfinance sync calls it
    every 5 minutes.
    """
    now = time.time()
    if _UNIVERSE_LIVE_CACHE["symbols"] and (now - _UNIVERSE_LIVE_CACHE["ts"]) < max_age_sec:
        return _UNIVERSE_LIVE_CACHE["symbols"]
    live = set()
    try:
        if not getattr(angelone_service, "_instruments_loaded", False):
            angelone_service.load_instruments()
        for r in (getattr(angelone_service, "_instruments_rows", None) or []):
            if (r.get("exch_seg") or "").upper() != "NSE":
                continue
            sym = (r.get("symbol") or "").strip().upper()
            if "-" not in sym or _universe_is_junk(sym):
                continue
            tkr, series = sym.rsplit("-", 1)
            if series in _UNIVERSE_EQUITY_SERIES and tkr:
                live.add(tkr)
    except Exception:
        return set()
    _UNIVERSE_LIVE_CACHE["symbols"] = live
    _UNIVERSE_LIVE_CACHE["ts"] = now
    return live


def _sync_universe_once(dry_run: bool = False, backfill_cap: int = 200,
                        refresh_hours: float = 20.0) -> dict:
    """Reconcile `stock_metadata` with the broker's instrument master.

    Handles new listings (IPOs), SME listings, series changes and delistings.

    Safety rules, each one there because a naive version broke when measured:
      * never deletes a row -- a delisting must not erase its history;
      * deactivates ONLY when the master looks complete (>= 1500 equity symbols) and
        the batch would not flip more than 5% of the active NSE set, so one truncated
        download cannot wipe the universe;
      * matches on a normalised symbol so `BAJAJ-AUTO` / `BAJAJ_AUTO` are one stock;
      * skips test rows and indicative-NAV rows;
      * enqueues a 60-day 5m backfill for new NSE listings, capped per run so a large
        batch cannot swamp the provider quota or this 1 GB box.

    Returns a summary dict so a dry run is measurable.
    """
    out = {"ok": False, "live_nse": 0, "inserted": 0, "deactivated": 0,
           "deactivation_skipped": "", "queued_backfill": 0}
    try:
        if refresh_hours and refresh_hours < 1e6:
            out["cache_refresh"] = _refresh_instrument_cache_if_stale(refresh_hours)
        if not getattr(angelone_service, "_instruments_loaded", False):
            try:
                angelone_service.load_instruments()
            except Exception as e:
                print(f"[UniverseSync] master load error: {e}")
        rows = getattr(angelone_service, "_instruments_rows", None) or []
        if not rows:
            out["reason"] = "instrument master unavailable"
            print("[UniverseSync] skipped: instrument master unavailable (nothing changed)")
            return out

        live = {}   # NSE TICKER -> name, equity series only
        for r in rows:
            if (r.get("exch_seg") or "").upper() != "NSE":
                continue
            sym = (r.get("symbol") or "").strip().upper()
            if "-" not in sym or _universe_is_junk(sym):
                continue
            tkr, series = sym.rsplit("-", 1)
            if series not in _UNIVERSE_EQUITY_SERIES or not tkr:
                continue
            live.setdefault(tkr, (r.get("name") or "").strip() or tkr)

        out["live_nse"] = len(live)
        live_norm = {_universe_norm(t) for t in live}
        master_complete = len(live) >= 1500

        from database import SessionLocal as _SL
        from sqlalchemy import text as _t
        db = _SL()
        try:
            nse_rows = db.execute(_t(
                "SELECT ticker, is_active FROM stock_metadata WHERE exchange='NSE'"
            )).fetchall()
            existing_norm = {_universe_norm(r[0]) for r in nse_rows}
            active_ct = sum(1 for r in nse_rows if r[1])

            to_insert = [(t, n) for t, n in live.items()
                         if _universe_norm(t) not in existing_norm]
            # A symbol absent from the master is NOT proof it stopped trading --
            # measured 2026-10-27: all 10 candidates (AXISNIFTY, AXISGOLD, ...) had
            # 5m bars from the previous session, so the master simply spells them
            # differently. Require silence for 10 days before flipping the flag.
            recent = set()
            try:
                recent = {r[0].upper() for r in db.execute(_t("""
                    SELECT DISTINCT ticker FROM candles
                    WHERE timeframe='5m' AND timestamp >= NOW() - INTERVAL '10 days'
                """)).fetchall()}
            except Exception as e:
                print(f"[UniverseSync] recent-candle query failed ({e}); deactivation skipped")
                recent = None
            to_deactivate = [] if recent is None else [
                r[0] for r in nse_rows
                if r[1] and _universe_norm(r[0]) not in live_norm
                and (r[0] or "").upper() not in recent]

            out["inserted"] = len(to_insert)
            print(f"[UniverseSync] master equity series={len(live)} | metadata NSE={len(nse_rows)} "
                  f"(active {active_ct}) | new={len(to_insert)} | "
                  f"to_deactivate={len(to_deactivate)} | dry_run={dry_run}")

            if dry_run:
                print(f"[UniverseSync] DRY RUN would insert: "
                      f"{', '.join(t for t, _n in to_insert[:20]) or '(none)'}")
                if to_deactivate:
                    print(f"[UniverseSync] DRY RUN would deactivate: "
                          f"{', '.join(to_deactivate[:20])}")
                out["ok"] = True
                return out

            ins = 0
            for tkr, nm in to_insert:
                try:
                    db.execute(_t("""
                        INSERT INTO stock_metadata (ticker, name, exchange, is_active)
                        VALUES (:tk, :nm, 'NSE', true)
                        ON CONFLICT (ticker, exchange) DO NOTHING
                    """), {"tk": tkr, "nm": nm})
                    ins += 1
                except Exception:
                    continue
            db.commit()
            out["inserted"] = ins

            # Logos + sectors. A new ticker with no /logos/<T>.svg renders as a blank
            # box (nginx answers 200 with the SPA fallback, the <img> cannot decode it
            # and onerror hides it), and with no sector it is absent from every sector
            # filter. Both passes cover EVERY ticker, so a historical gap heals too.
            try:
                _all = [r[0] for r in db.execute(_t(
                    "SELECT ticker FROM stock_metadata WHERE exchange IN ('NSE','BSE')"
                )).fetchall()]
                _ensure_logo_files(_all)
            except Exception as _e:
                print(f"[UniverseSync] logo pass skipped: {_e}")
            try:
                if to_insert:
                    _enrich_sectors_once(workers=4,
                                         only_tickers=[t for t, _n in to_insert])
            except Exception as _e:
                print(f"[UniverseSync] sector pass skipped: {_e}")

            # Deactivate only on a complete master, and never in one huge sweep.
            cap = max(50, int(active_ct * 0.05))
            if not master_complete:
                out["deactivation_skipped"] = (
                    f"master looks partial ({len(live)} equity symbols)")
            elif len(to_deactivate) > cap:
                out["deactivation_skipped"] = (
                    f"{len(to_deactivate)} would flip, above the {cap} safety cap")
            elif to_deactivate:
                res = db.execute(_t("""
                    UPDATE stock_metadata SET is_active = false
                    WHERE exchange='NSE' AND is_active IS TRUE AND ticker = ANY(:dead)
                """), {"dead": to_deactivate})
                out["deactivated"] = res.rowcount or 0
                db.commit()
            if out["deactivation_skipped"]:
                print(f"[UniverseSync] deactivation skipped: {out['deactivation_skipped']}")

            # Give the brand-new listings some history (bounded).
            try:
                import backfill_jobs as _bj
                end_dt = datetime.combine(database.get_ist_now().date(), datetime.min.time())
                start_dt = end_dt - timedelta(days=60)
                for tkr, _nm in to_insert[:backfill_cap]:
                    try:
                        if _bj.enqueue(tkr, "5m", start_dt, end_dt, reason="new_listing"):
                            out["queued_backfill"] += 1
                    except Exception:
                        continue
                for tkr, _nm in to_insert[:backfill_cap]:
                    try:
                        _bj.enqueue(tkr, "1D", start_dt - timedelta(days=300), end_dt,
                                    reason="new_listing")
                    except Exception:
                        continue
            except Exception as e:
                print(f"[UniverseSync] backfill enqueue skipped: {e}")

            if out["inserted"] or out["deactivated"]:
                _bump_data_revision()
            out["ok"] = True
            print(f"[UniverseSync] DONE inserted={out['inserted']} "
                  f"deactivated={out['deactivated']} queued_backfill={out['queued_backfill']}")
            return out
        finally:
            db.close()
    except Exception as e:
        print(f"[UniverseSync] error: {e}")
        out["reason"] = str(e)
        return out


def _sync_yfinance_inactive_symbols() -> int:
    """Synchronous worker for the periodic yfinance-inactive-symbol sync.

    EVENT-LOOP-LAG fix (root cause #1, root-cause isolation phase): this
    loop used to run directly on the asyncio event loop inside
    _yfinance_inactive_sync() below, with no asyncio.to_thread -- an
    idle-control experiment (every other background job disabled) proved
    this loop ALONE causes a ~9.6s event-loop stall every time it fires.
    Extracted verbatim (same per-ticker .first()-then-update-or-insert
    logic, same commit/rollback/close shape) into this plain function so it
    can run via asyncio.to_thread with its OWN fresh session -- never a
    session shared with the event-loop thread.

    Batching was deliberately NOT applied to the per-ticker existence
    check/update: stock_metadata has real duplicate ticker rows in this
    database (7,821 rows for 5,543 distinct tickers -- the same ticker
    under NSE and BSE both exist as separate rows, matching the
    (ticker, exchange) unique constraint in models.py). The original
    `.filter(ticker == X).first()` touches exactly one arbitrary row per
    ticker; a bulk `UPDATE ... WHERE ticker IN (...)` would instead touch
    EVERY row matching that ticker, changing which rows get marked
    inactive. Preserving exact existing behavior takes priority over the
    (optional, per the investigation's own instructions) round-trip
    reduction here.

    Returns the number of symbols synced (0 if there was nothing to do).
    """
    inactive = yf_downloader.get_inactive_symbols()
    if not inactive:
        return 0
    from database import SessionLocal
    db_sync = SessionLocal()
    try:
        # Never deactivate something the broker master lists as trading. yfinance
        # does not know a company on its listing day, so without this guard every
        # new IPO would be flipped inactive here minutes after the nightly sync
        # activated it (measured: 342 new listings inserted 2026-10-27).
        _live = {t.replace('-', '_') for t in _universe_live_symbols()}
        for ticker, reason in inactive.items():
            if (ticker or '').upper().replace('-', '_') in _live:
                continue
            existing = db_sync.query(models.StockMetadata).filter(
                models.StockMetadata.ticker == ticker
            ).first()
            if existing:
                existing.is_active = False
            else:
                rec = models.StockMetadata(
                    ticker=ticker, name=f"[{reason}]", exchange="NSE",
                    is_active=False
                )
                db_sync.add(rec)
        db_sync.commit()
        yf_downloader.clear_inactive_symbols()
        return len(inactive)
    except Exception:
        db_sync.rollback()
        raise
    finally:
        db_sync.close()


def _sync_daily_base_price() -> int:
    """Synchronous worker for the daily-prefill base_price sync.

    EVENT-LOOP-LAG fix (root cause #2, root-cause isolation phase): this
    UPDATE...FROM(SELECT DISTINCT ON...) query used to run directly on the
    asyncio event loop inside _daily_prefill_all() below, with no
    asyncio.to_thread. EXPLAIN ANALYZE showed a parallel sequential scan
    over the whole `candles` table plus an external disk-based sort (no
    supporting index for this timeframe/ticker/timestamp access pattern) --
    measured ~3.06s of genuine execution time on this local dev DB alone;
    production's much larger candles table is plausibly worse. Observed
    causing 14.3s-16.7s event-loop stalls in the live app.

    Deliberately NOT paired with a new index in this phase -- the
    objective here is moving the blocking work off the event loop, not SQL
    optimization; an index has its own production write/storage cost that
    needs separate justification and measurement.

    Uses its OWN fresh session, never the caller's db_df (which stays
    owned by the event-loop-thread coroutine that calls this via
    asyncio.to_thread, and is never passed across the thread boundary).

    Returns elapsed milliseconds.
    """
    from database import SessionLocal
    from sqlalchemy import text as sa_text
    start = time.time()
    db = SessionLocal()
    try:
        db.execute(sa_text("""
            UPDATE stock_metadata sm
            SET base_price = latest.close
            FROM (
                SELECT DISTINCT ON (ticker) ticker, close
                FROM candles
                WHERE timeframe = '1D' AND close > 0
                ORDER BY ticker, timestamp DESC
            ) latest
            WHERE sm.ticker = latest.ticker;
        """))
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
    return round((time.time() - start) * 1000)


# ── Bounded index 1D backfill ──────────────────────────────────────────────
# The scheduled 1D jobs fetch thousands of tickers and die with
# "can't start new thread" before reaching the indices, and yfinance cannot
# fetch index symbols (^BSESN / ^NSEBANK / ^NSEI / ...). Fetch the indices'
# official daily candles directly from AngelOne (bounded: six tickers),
# falling back to the stored 5m aggregate only when AngelOne has no data.
_INDEX_LIST = ['NIFTY', 'SENSEX', 'BANKNIFTY', 'FINNIFTY', 'MIDCAP', 'SMALLCAP']


def _backfill_index_daily(days_back: int = 20) -> int:
    """Ensure the major indices have recent 1D candles. Returns rows inserted."""
    from database import SessionLocal
    from sqlalchemy import text as sa_text
    inserted = 0
    db = None
    try:
        today = database.get_ist_now().date()
        start_day = today - timedelta(days=days_back)
        start_dt = datetime.combine(start_day, datetime.min.time())
        db = SessionLocal()
        for tkr in _INDEX_LIST:
            have = {r[0] for r in db.execute(sa_text(
                "SELECT timestamp::date FROM candles "
                "WHERE ticker=:t AND timeframe='1D' AND close>0 AND timestamp >= :s"
            ), {"t": tkr, "s": start_dt}).fetchall()}

            rows = {}  # date -> (o, h, l, c, src, vol)
            # 1) AngelOne official daily candles
            try:
                if not historical_service.is_logged_in:
                    historical_service.login()
                if historical_service.is_logged_in:
                    candles = historical_service.get_historical_candles(
                        ticker=tkr, interval='ONE_DAY', from_date=start_day, to_date=today)
                    for ac in (candles or []):
                        ts_raw = ac.get('timestamp')
                        if not isinstance(ts_raw, datetime):
                            continue
                        d = ts_raw.date()
                        if d in have:
                            continue
                        o = float(ac.get('open', 0) or 0); h = float(ac.get('high', 0) or 0)
                        l = float(ac.get('low', 0) or 0);  c = float(ac.get('close', 0) or 0)
                        if o > 0 and c > 0:
                            rows[d] = (o, max(o, h, c), min(o, l, c), c, 'ANGELONE',
                                       int(ac.get('volume', 0) or 0))
            except Exception as e:
                print(f"[IndexDailyBackfill] AngelOne {tkr}: {e}")

            # 2) 5m-derived fallback ONLY if AngelOne gave nothing for this ticker
            if not rows:
                agg = db.execute(sa_text("""
                    SELECT timestamp::date AS d,
                           (array_agg(open  ORDER BY timestamp ASC))[1]  AS o,
                           max(high) AS h, min(low) AS l,
                           (array_agg(close ORDER BY timestamp DESC))[1] AS c,
                           coalesce(sum(volume), 0) AS v
                    FROM candles
                    WHERE ticker=:t AND timeframe='5m' AND close>0 AND timestamp >= :s
                    GROUP BY 1
                """), {"t": tkr, "s": start_dt}).fetchall()
                for d, o, h, l, c, v in agg:
                    if d in have or d in rows:
                        continue
                    try:
                        o = float(o); h = float(h); l = float(l); c = float(c); v = int(v or 0)
                    except Exception:
                        continue
                    if o > 0 and c > 0:
                        rows[d] = (o, max(o, h, c), min(o, l, c), c, 'BACKFILL', v)

            for d, (o, h, l, c, src, vol) in rows.items():
                db.execute(sa_text("""
                    INSERT INTO candles (ticker, timeframe, timestamp, open, high, low, close,
                                         volume, is_completed, data_source, is_backfilled)
                    VALUES (:t, '1D', :ts, :o, :h, :l, :c, :v, true, :src, false)
                    ON CONFLICT ON CONSTRAINT uix_candle_key DO NOTHING
                """), {"t": tkr, "ts": datetime(d.year, d.month, d.day),
                       "o": o, "h": h, "l": l, "c": c, "src": src, "v": vol})
                inserted += 1
            db.commit()
            print(f"[IndexDailyBackfill] {tkr}: +{len(rows)} 1D row(s)")
    except Exception as e:
        print(f"[IndexDailyBackfill] Error: {e}")
    finally:
        if db is not None:
            db.close()
    return inserted


def _session_coverage_min_bars(now_ist=None, floor: int = 3, cap: int = 70) -> int:
    """5m bars the *clock* says today's session should already have, times 0.9.

    This is what `_reconcile_daily_from_5m` compares against, and it is the reason a
    truncated series can no longer pass as a complete session. A fixed threshold
    cannot work: a 32-bar day at 11:50 is the whole session so far (and the daily
    *should* track it), while the same 32 bars at 15:25 mean the download stalled and
    the aggregate would understate the day's close, low and volume.

        clock   expected bars   gate
        09:30        3            3
        11:55       32           28
        15:25       74           66
        15:35+      75           67   (capped at 70)

    So a genuine mid-session day passes, and a series that lags the clock does not.
    """
    try:
        now = now_ist or database.get_ist_now()
        open_dt = now.replace(hour=9, minute=15, second=0, microsecond=0)
        close_dt = now.replace(hour=15, minute=30, second=0, microsecond=0)
        if now < open_dt:
            return floor
        spanned = (min(now, close_dt) - open_dt).total_seconds()
        expected = max(1, min(75, int(spanned // 300)))
        return int(max(floor, min(cap, expected * 0.9)))
    except Exception:
        return 3


def _reconcile_daily_from_5m(days_back: int = 1, min_bars: int = 70,
                             ticker: Optional[str] = None,
                             timeout_ms: Optional[int] = None) -> int:
    """Rewrite the 1D candle from our own stored 5m series -- for EVERY ticker.

    Why (measured 2026-10-28, verified against the exchange tick itself):

        ticker      tick H/L/C                 5m H/L/C                1D H/L/C (before)
        HUHTAMAKI   229.57 / 190.22 / 229.57   229.57 / 190.22 / 229.57  197.31 / 191.45 / 195.97
        20MICRONS   187.83 / 162.93 / 162.93   187.83 / 162.93 / 162.93  187.83 / 183.10 / 185.06
        URBAN       122.00 / 107.25 / 110.00   122.00 / 107.25 / 110.00  122.00 / 122.00 / 122.00
        NIFTY       22778.05 / 22497.70 / 22698.85   (matched)             (matched)

    The tick equals the 5m aggregate to the paisa, so the 5m series (which is built
    from those ticks) tracks the session correctly; the 1D row used to be written
    ONCE by the morning provider snapshot (data_source=BACKFILL) and never updated,
    so the daily candle froze at whatever the price was when that job ran.

    `min_bars` is a COMPLETENESS gate, not a sanity check: a full NSE 5m session is
    75 bars. It used to be 3 -- and both live call sites passed `3` explicitly, so
    three bars counted as a valid session and a half-downloaded morning overwrote the
    exchange daily (CUPID 2026-10-28: 32 of 75 bars, 09:15-11:50, giving close 315.75
    / low 309.35 instead of the real 314.55 / 309.00). Callers now pass the coverage
    that the clock implies (see `_session_coverage_min_bars`), so a series that is
    truncated relative to the session cannot be mistaken for a complete one.

    Why this is no longer index-only: an earlier attempt restricted itself to indices
    because the 5m series carried sporadic FOREIGN-INSTRUMENT bars (MIDCAP showed the
    Nifty Midcap-50 level ~16,4xx while the true index was ~13,2xx), and a statistical
    band around the median cannot separate a corrupt bar from a stock that genuinely
    trended. The discriminator below is not statistical -- it is sequential: a foreign
    bar is ISOLATED, i.e. its close jumps >8 % away from the bar before AND the bar
    after, whereas a real trend moves a few percent per 5-minute step. Measured on the
    two cases that used to break the median band:
      * MIDCAP 13,2xx -> 16,4xx -> 13,2xx : both jumps ~20-24 % -> dropped;
      * HUHTAMAKI 190 -> 229 over the session : every step is small -> kept, so the
        genuine +21 % day survives.

    Also drops bars whose own OHLC is impossible (high < max(open,close), etc.), and
    never downgrades a row that already came from the exchange: a 5m aggregate cannot
    carry the 15:30 closing-auction price, so an `ANGELONE` row always wins over it
    (see daily_provider_refresh.py). Safe to run repeatedly and mid-session.
    """
    from database import SessionLocal
    from sqlalchemy import text as sa_text
    n = 0
    db = None
    try:
        now_ist = database.get_ist_now()
        # Clamp: the window-function pass over ~30 days of 5m exceeds the 30 s
        # statement timeout (measured 2026-10-28). Only the recent sessions matter.
        days_back = max(0, min(int(days_back), 3))
        start = datetime.combine(now_ist.date() - timedelta(days=days_back), datetime.min.time())
        end = datetime.combine(now_ist.date(), datetime.max.time())
        db = SessionLocal()
        if timeout_ms:
            # Inside a chart request this must never WAIT on a row lock: the aggregator
            # flushes today's 1D row continuously, so the UPSERT below can sit behind
            # that transaction (measured 2026-10-29: one open in thirty took 18.3 s while
            # the other 29 were under 2 s). Bounded -> worst case is "serve the rows we
            # already have". int() keeps the literal safe; PG takes no bind params in SET.
            try:
                db.execute(sa_text("SET LOCAL lock_timeout = '%dms'" % int(timeout_ms)))
                db.execute(sa_text("SET LOCAL statement_timeout = '%dms'" % int(timeout_ms)))
            except Exception:
                pass

        # PHASE 2B ISOLATION (contamination path C3b): this pass DERIVES equity
        # 1D rows from 5m and would do the same for any option contract holding
        # 5m bars. The exclusion list comes from the authoritative classifier
        # (instrument master), never from a name pattern.
        #
        # PHASE 2B.1 (m3) -- two corrections to the first version:
        #  1. it now runs AFTER the SET LOCAL block above, so this scan is inside
        #     the same statement/lock budget as the reconcile it protects (it
        #     used to run before the timeouts were applied and could therefore
        #     outlive the caller's budget);
        #  2. a single-ticker run (the on-open repair) no longer scans the window
        #     at all: only that one ticker can be written, so the whole question
        #     collapses to one classifier call. That removes a DISTINCT-ticker
        #     pass over 1-3 days of 5m from the most frequently paid path.
        if ticker:
            _one = ticker.strip().upper()
            _deriv_excluded = [_one] if instrument_class.is_derivative(_one) else []
        else:
            try:
                _distinct_5m = db.execute(
                    sa_text(
                        "SELECT DISTINCT ticker FROM candles WHERE timeframe='5m' "
                        "AND timestamp >= :s AND timestamp <= :e"
                    ),
                    {"s": start, "e": end},
                ).fetchall()
                _deriv_excluded = [
                    r[0] for r in _distinct_5m if instrument_class.is_derivative(r[0])
                ]
            except Exception as _ic_err:
                # Never let options classification block the EQUITY reconcile.
                # Safe in practice: contamination path C1 already stops derivative
                # ticks from producing 5m rows in the first place.
                _deriv_excluded = []
                print(f"[DailyFrom5m] derivative exclusion skipped: {_ic_err}")
        res = db.execute(sa_text("""
            WITH bars AS (
                SELECT c.ticker,
                       date_trunc('day', c.timestamp) AS d,
                       c.timestamp, c.open, c.high, c.low, c.close, c.volume,
                       LAG(c.close)  OVER (PARTITION BY c.ticker, date_trunc('day', c.timestamp)
                                           ORDER BY c.timestamp) AS prev_c,
                       LEAD(c.close) OVER (PARTITION BY c.ticker, date_trunc('day', c.timestamp)
                                           ORDER BY c.timestamp) AS next_c
                FROM candles c
                WHERE c.timeframe = '5m'
                  AND c.timestamp >= :s AND c.timestamp <= :e
                  AND (:tkr IS NULL OR c.ticker = :tkr)
                  -- Never build a daily candle for a day the exchange did not trade. A stray
                  -- weekend/holiday 5m bar (the prefill has produced phantom 15:30 bars before)
                  -- would otherwise create a phantom 1D row.
                  AND EXTRACT(DOW FROM c.timestamp) NOT IN (0, 6)
                  AND to_char(date_trunc('day', c.timestamp), 'YYYY-MM-DD') <> ALL(:holidays)
                  AND c.open > 0 AND c.high > 0 AND c.low > 0 AND c.close > 0
                  AND c.high >= GREATEST(c.open, c.close) - 0.0001
                  AND c.low  <= LEAST(c.open, c.close)  + 0.0001
            ),
            clean AS (
                SELECT * FROM bars
                WHERE NOT (
                    COALESCE(ABS(close / NULLIF(prev_c, 0) - 1), 0) > 0.08
                AND COALESCE(ABS(next_c / NULLIF(close, 0) - 1), 0) > 0.08
                )
            ),
            agg AS (
                SELECT ticker, d, COUNT(*) AS bars,
                       (array_agg(open  ORDER BY timestamp ASC ))[1] AS o,
                       MAX(high) AS h,
                       MIN(low)  AS l,
                       (array_agg(close ORDER BY timestamp DESC))[1] AS cl,
                       COALESCE(SUM(volume), 0) AS v
                FROM clean
                GROUP BY ticker, d
            )
            INSERT INTO candles (ticker, timeframe, timestamp, open, high, low, close,
                                 volume, is_completed, data_source, is_backfilled)
            SELECT ticker, '1D', d, o, h, l, cl, v, true, '5M_AGG', false
            FROM agg
            WHERE bars >= CASE WHEN d::date >= CURRENT_DATE THEN :min_bars ELSE 50 END
              -- PHASE 2B ISOLATION (C3b): never build an equity 1D row for a
              -- derivative contract. NULL when nothing is excluded.
              AND (:excluded IS NULL OR ticker <> ALL(:excluded))
            ON CONFLICT ON CONSTRAINT uix_candle_key DO UPDATE
               SET open = EXCLUDED.open,
                   high = EXCLUDED.high,
                   low  = EXCLUDED.low,
                   close = EXCLUDED.close,
                   volume = EXCLUDED.volume,
                   is_completed = true,
                   data_source = '5M_AGG',
                   is_backfilled = false
             WHERE candles.data_source IS DISTINCT FROM 'ANGELONE'
        """), {"s": start, "e": end, "min_bars": int(min_bars),
               "tkr": (ticker.strip().upper() if ticker else None),
                 "excluded": (_deriv_excluded or None),
                 "holidays": sorted(d.isoformat() for d in NSE_HOLIDAYS)})
        db.commit()
        n = res.rowcount or 0
        if n:
            print(f"[DailyFrom5m] reconciled {n} 1D candle(s) from 5m")
    except Exception as e:
        print(f"[DailyFrom5m] reconcile error: {e}")
        if db is not None:
            try:
                db.rollback()
            except Exception:
                pass
    finally:
        if db is not None:
            try:
                db.close()
            except Exception:
                pass
    return n


def _reconcile_index_daily_from_tick(days_back: int = 0) -> int:
    """Set today's INDEX 1D candle from the exchange tick's own OHLC.

    Indices need this because their 5m series still occasionally carries bars from a
    different instrument (MIDCAP has been seen at the Nifty Midcap-50 level ~16,4xx
    while the true index sits at ~13,2xx), and a statistical repair cannot separate
    that from a genuine move: a range-based split destroyed legitimate rows when it
    was tried (HUHTAMAKI's real 190 -> 229 day was cut to L=213.86).

    The live tick already carries the exchange's OWN day open/high/low, verified equal
    to our 5m aggregate on clean names (NIFTY 22778.05 / 22497.70 / 22698.85). So for
    the index set there is nothing to infer -- copy the numbers. Requires a
    current-session tick and sane values, otherwise the row is left alone.
    """
    fixed = 0
    try:
        # Same calendar gate as _reconcile_daily_from_quote: writing an index daily
        # from a stale quote on a Saturday is not a correction, it is fabrication.
        if not is_trading_day_now():
            return 0
        prices = _get_all_market_prices()
        today = datetime.combine(database.get_ist_now().date(), datetime.min.time())
        from database import SessionLocal
        from sqlalchemy import text as sa_text
        db = SessionLocal()
        try:
            _ticks = getattr(angelone_service, "latest_ticks", {}) or {}
            for tk in _INDEX_LIST:
                p = prices.get(tk) or {}
                # Prefer the RAW broker tick: the derived price map can carry a high
                # built from our own candles, which for MIDCAP still contains bars from
                # the wrong instrument (16,478 vs the exchange's 13,371). The tick's
                # own open/high/low are the exchange's numbers.
                _tk_raw = _ticks.get(tk) or {}
                o = _safe_float(_tk_raw.get("open") or _tk_raw.get("day_open") or 0) \
                    or _safe_float(p.get("open", 0))
                h = _safe_float(_tk_raw.get("high") or _tk_raw.get("day_high") or 0) \
                    or _safe_float(p.get("high", 0))
                l = _safe_float(_tk_raw.get("low") or _tk_raw.get("day_low") or 0) \
                    or _safe_float(p.get("low", 0))
                c = _safe_float(_tk_raw.get("ltp") or _tk_raw.get("current_price")
                                or _tk_raw.get("current") or 0) \
                    or _safe_float(p.get("current", p.get("current_price", 0)))
                if not (o > 0 and h > 0 and l > 0 and c > 0):
                    continue
                if h < max(o, c) - 0.0001 or l > min(o, c) + 0.0001:
                    continue                       # inconsistent -> do not touch
                # While the session is live a stale baseline must never be used, but
                # after the close the tick still carries the finished session's OHLC --
                # which is exactly the row we want to write.
                if is_market_open_now() and not p.get("_live"):
                    continue
                db.execute(sa_text("""
                    UPDATE candles
                       SET open=:o, high=:h, low=:l, close=:c,
                           is_completed=true, data_source='ANGELONE'
                     WHERE timeframe='1D' AND ticker=:t AND timestamp=:d
                """), {"o": o, "h": h, "l": l, "c": c, "t": tk, "d": today})
                fixed += 1
            if fixed:
                db.commit()
                print(f"[IndexDaily] set {fixed} index daily candle(s) from the exchange tick")
        finally:
            db.close()
    except Exception as e:
        print(f"[IndexDaily] error: {e}")
    return fixed


def _reconcile_daily_from_quote(limit: int = 400) -> int:
    """Set TODAY's 1D candle from the exchange's own quote -- for ANY ticker we hold one for.

    Indices have done this since Session 63 because their 5m series can carry bars from a
    different instrument. The same argument applies to every stock, for a second and more
    general reason: our 5m series ends at the 15:25 bar while the official close is produced
    by the 15:30 call auction, so a daily aggregated from 5m closes on the wrong number.
    Measured 2026-10-28 after the close:

        CUPID   stored 316.00   exchange 314.55     (missing closing print)
        TCS     stored high 2479.00   exchange 2461.30   (foreign print inside a 5m bar)

    The live quote already carries the exchange's own day open/high/low/ltp/volume -- the
    same three numbers the chart header shows -- so there is nothing to infer: copy them.

    Only tickers with a RAW broker tick are touched; a baseline row read back out of our own
    database is not evidence about the exchange. A tick that is not from the current session,
    or whose OHLC is internally inconsistent, is skipped, so this can never write a stale or
    impossible daily. Rows written here are `ANGELONE`, which `_reconcile_daily_from_5m` will
    not downgrade.
    """
    fixed = 0
    try:
        _ticks = getattr(angelone_service, "latest_ticks", {}) or {}
        if not _ticks:
            return 0

        # NO SESSION ON A NON-TRADING DAY. The tick cache still holds the last
        # session's OHLC on a weekend/holiday, and this function stamps it onto
        # `today` -- which invented a daily candle for Saturday 2026-10-31 on 114
        # tickers (all volume 0, byte-identical to Friday's row). The per-tick
        # `_tick_is_current_session` gate cannot catch it when the REST poller
        # supplies a quote with no exchange timestamp, because staleness is then
        # unprovable. The calendar can: if today is not a trading day there is no
        # session to reconcile.
        if not is_trading_day_now():
            return 0

        market_open = is_market_open_now()
        today = datetime.combine(database.get_ist_now().date(), datetime.min.time())
        from database import SessionLocal
        from sqlalchemy import text as sa_text
        db = SessionLocal()
        try:
            for tk in list(_ticks.keys())[:max(1, int(limit))]:
                # PHASE 2B ISOLATION (contamination path C3a): never derive an
                # equity 1D row for an option/futures contract.
                if instrument_class.is_derivative(tk):
                    continue
                if tk in _INDEX_LIST:
                    continue          # handled by _reconcile_index_daily_from_tick
                raw = _ticks.get(tk) or {}
                if not isinstance(raw, dict):
                    continue
                if not _tick_is_current_session(raw, market_open):
                    continue
                o = _safe_float(raw.get("open") or raw.get("day_open") or 0)
                h = _safe_float(raw.get("high") or raw.get("day_high") or 0)
                l = _safe_float(raw.get("low") or raw.get("day_low") or 0)
                c = _safe_float(raw.get("ltp") or raw.get("current_price")
                                or raw.get("current") or 0)
                v = _safe_float(raw.get("volume") or raw.get("day_volume") or 0)
                if not (o > 0 and h > 0 and l > 0 and c > 0):
                    continue
                if h < max(o, c) - 0.01 or l > min(o, c) + 0.01:
                    continue                        # inconsistent -> do not touch
                db.execute(sa_text("""
                    INSERT INTO candles (ticker, timeframe, timestamp, open, high, low, close,
                                         volume, is_completed, data_source, is_backfilled)
                    VALUES (:t, '1D', :d, :o, :h, :l, :c, :v, true, 'ANGELONE', false)
                    ON CONFLICT ON CONSTRAINT uix_candle_key DO UPDATE
                       SET open = EXCLUDED.open,
                           high = EXCLUDED.high,
                           low = EXCLUDED.low,
                           close = EXCLUDED.close,
                           volume = GREATEST(EXCLUDED.volume, candles.volume),
                           is_completed = true,
                           data_source = 'ANGELONE',
                           is_backfilled = false
                """), {"t": tk, "d": today, "o": o, "h": h, "l": l, "c": c,
                       "v": int(max(0.0, v))})
                fixed += 1
            if fixed:
                db.commit()
                print(f"[QuoteDaily] set {fixed} daily candle(s) from the exchange quote")
        finally:
            db.close()
    except Exception as e:
        print(f"[QuoteDaily] error: {e}")
    return fixed


# --- on-open daily repair ------------------------------------------------------
# Opening a ticker already repairs its 5m (the `chart_open` enqueue in
# get_intraday_paginated). The daily had no equivalent: the day-level gap check in
# _stock_data_range_core only fires when a DAY is missing, and a derived or wrong
# close is not a missing day -- so CUPID served 316.00 instead of the exchange's
# 314.55 for as long as that row existed.
_daily_ondemand_lock = threading.Lock()
_daily_ondemand_inflight: set = set()
_DAILY_ONDEMAND_MAX_THREADS = 4


def _daily_recent_needs_exchange(ticker: str, db, days: int = 7) -> bool:
    """True when this ticker's recent 1D rows are missing or not from the exchange."""
    from sqlalchemy import text as sa_text
    start = datetime.combine(database.get_ist_now().date() - timedelta(days=days),
                             datetime.min.time())
    row = db.execute(sa_text("""
        SELECT COUNT(*) AS total,
               COUNT(*) FILTER (WHERE data_source = 'ANGELONE') AS from_exchange
          FROM candles
         WHERE ticker = :t AND timeframe = '1D' AND close > 0 AND timestamp >= :s
    """), {"t": ticker, "s": start}).fetchone()
    total = int(row[0] or 0) if row else 0
    from_exchange = int(row[1] or 0) if row else 0
    return total == 0 or from_exchange < total


def _spawn_daily_provider_refresh(ticker: str) -> bool:
    """Ask the exchange for this ticker's dailies, off the request path.

    A paced provider call blocks ~15 s, so it must never sit in a chart load. The
    in-flight set stops repeated opens of the same ticker from piling up, and the
    thread cap keeps the shared provider quota available for the 5m repair queue.
    """
    key = (ticker or "").strip().upper()
    if not key:
        return False
    with _daily_ondemand_lock:
        if key in _daily_ondemand_inflight or len(_daily_ondemand_inflight) >= _DAILY_ONDEMAND_MAX_THREADS:
            return False
        _daily_ondemand_inflight.add(key)

    def _run():
        try:
            import daily_provider_refresh as dpr
            r = dpr.refresh(limit=1, budget_seconds=60.0, days_back=7,
                            only_tickers=[key])
            if r.get("rows"):
                print(f"[ProviderDaily] on-open {key}: wrote {r['rows']} row(s)")
        except Exception as e:
            print(f"[ProviderDaily] on-open {key} error: {e}")
        finally:
            with _daily_ondemand_lock:
                _daily_ondemand_inflight.discard(key)

    try:
        threading.Thread(target=_run, daemon=True, name=f"dpr-{key}").start()
        return True
    except Exception:
        with _daily_ondemand_lock:
            _daily_ondemand_inflight.discard(key)
        return False


def _ensure_daily_on_open(ticker: str, db) -> None:
    """Repair this ticker's daily because its chart was opened. Never raises.

    1. rebuild from our own 5m immediately (free, DB only, coverage-gated);
    2. outside market hours, also ask the exchange in the background for the
       authoritative row. During the session the tick path already does this within
       ~2 minutes without spending any provider quota.
    """
    try:
        if not ticker or not _daily_recent_needs_exchange(ticker, db):
            return
        _reconcile_daily_from_5m(2, _session_coverage_min_bars(), ticker=ticker,
                                 timeout_ms=1500)
        if not is_market_open_now():
            _spawn_daily_provider_refresh(ticker)
    except Exception as e:
        print(f"[DailyOnOpen] {ticker}: {e}")


def _backfill_daily_from_5m(days_back: int = 10) -> int:
    """DB-only: aggregate stored 5m into 1D for any (ticker, day) missing a 1D row.

    Cheap, set-based, no network and no threads. Excludes the index list, which
    is handled by _backfill_index_daily (AngelOne's official OHLC is preferred
    over the 5m aggregate for indices).
    """
    from database import SessionLocal
    from sqlalchemy import text as sa_text
    n = 0
    db = None
    try:
        start = datetime.combine(
            database.get_ist_now().date() - timedelta(days=days_back), datetime.min.time())
        db = SessionLocal()
        res = db.execute(sa_text("""
            INSERT INTO candles (ticker, timeframe, timestamp, open, high, low, close,
                                 volume, is_completed, data_source, is_backfilled)
            SELECT c.ticker, '1D', date_trunc('day', c.timestamp),
                   (array_agg(c.open  ORDER BY c.timestamp ASC))[1],
                   max(c.high), min(c.low),
                   (array_agg(c.close ORDER BY c.timestamp DESC))[1],
                   coalesce(sum(c.volume), 0), true, 'BACKFILL', false
            FROM candles c
            WHERE c.timeframe='5m' AND c.close>0 AND c.open>0
              AND c.timestamp >= :s
              AND NOT (c.ticker = ANY(:idx))
              -- See _reconcile_daily_from_5m: no daily candle on a non-trading day.
              AND EXTRACT(DOW FROM c.timestamp) NOT IN (0, 6)
              AND to_char(date_trunc('day', c.timestamp), 'YYYY-MM-DD') <> ALL(:holidays)
              AND NOT EXISTS (
                  SELECT 1 FROM candles d
                  WHERE d.ticker = c.ticker AND d.timeframe='1D'
                    AND d.timestamp >= date_trunc('day', c.timestamp)
                    AND d.timestamp <  date_trunc('day', c.timestamp) + interval '1 day'
              )
            GROUP BY c.ticker, date_trunc('day', c.timestamp)
            ON CONFLICT ON CONSTRAINT uix_candle_key DO NOTHING
        """), {"s": start, "idx": list(_INDEX_LIST),
                  "holidays": sorted(d.isoformat() for d in NSE_HOLIDAYS)})
        db.commit()
        n = res.rowcount or 0
    except Exception as e:
        print(f"[DailyFrom5m] Error: {e}")
        if db is not None:
            try:
                db.rollback()
            except Exception:
                pass
    finally:
        if db is not None:
            db.close()
    print(f"[DailyFrom5m] Inserted {n} 1D candle(s) from 5m")
    return n


# A gap is only worth a provider request when a meaningful run of the session is
# absent. 6 x 5m = 30 minutes: comfortably above the isolated single-bucket holes
# an illiquid name legitimately has (a 5-minute window with no trade produces no
# candle), and far below a whole missing session (75 buckets).
_GAP_MIN_REPAIRABLE_BUCKETS = 6


def _absent_session_buckets(prev, cur) -> int:
    """Count the NSE session buckets the store should hold strictly between two
    stored bars.

    Calendar-correct, unlike a raw `cur - prev` day count: a weekend or a holiday
    contributes nothing. That is the fix for the old false positive --
    `1 Oct 15:25 -> 5 Oct 09:15` is 3d17h50m on the calendar, but 2 Oct was
    Gandhi Jayanti and 3-4 Oct the weekend, so the correct answer is 0 missing.
    """
    from backfill_jobs import session_buckets
    n = 0
    d = prev.date()
    while d <= cur.date():
        if is_trading_day(d, NSE_HOLIDAYS):
            for b in session_buckets(d):
                if prev < b < cur:
                    n += 1
        d += timedelta(days=1)
    return n


# The gap detector only needs RECENT history: it exists to pre-warm charts and to
# schedule repairs, and an older hole is still found by the exact full-window
# `has_missing` check whenever a user opens that ticker. Scanning all 65 days cost
# 38% of ALL database time (measured with pg_stat_statements: 10,041 calls, 73.6 ms
# each, 1.6M disk blocks) because the window function sorted every stored bar in the
# window on every sweep ticker and every chart open. ~10 sessions is enough.
_GAP_DETECTOR_WINDOW_DAYS = int(os.getenv("GAP_DETECTOR_WINDOW_DAYS", "14"))


def _max_absent_run(db, ticker: str, interval: str, floor) -> int:
    """Longest run of consecutive missing session buckets between stored bars.

    Consecutive stored bars bound a contiguous run by construction, so the largest
    per-pair count IS the largest run. One bounded, index-backed query: the SQL
    pre-filters to 12 hours or more, which is safely above any intraday jump (the
    session is at most 6h15m) and below the shortest overnight gap (17h50m) -- so a
    partially missing morning session is still seen -- and the calendar decision is
    made in Python.

    The scan is bounded to the most recent _GAP_DETECTOR_WINDOW_DAYS, which is what
    keeps this affordable (see the note above); the caller's wider `floor` still
    applies for anything that legitimately needs it.
    """
    from sqlalchemy import text as _sa_text
    from backfill_jobs import _as_dt
    try:
        _recent = database.get_ist_now() - timedelta(days=_GAP_DETECTOR_WINDOW_DAYS)
        _scan_floor = max(floor, _recent) if floor is not None else _recent
        rows = db.execute(_sa_text(
            "SELECT timestamp, prev FROM ("
            "  SELECT timestamp, lag(timestamp) OVER (ORDER BY timestamp) AS prev"
            "  FROM candles WHERE ticker=:t AND timeframe=:tf AND timestamp >= :floor"
            ") g WHERE prev IS NOT NULL AND timestamp - prev > interval '12 hours' "
            "ORDER BY timestamp DESC LIMIT 50"
        ), {"t": ticker, "tf": interval, "floor": _scan_floor}).fetchall()
    except Exception:
        return 0
    best = 0
    for cur, prev in rows:
        cur, prev = _as_dt(cur), _as_dt(prev)
        if cur is None or prev is None:
            continue
        n = _absent_session_buckets(prev, cur)
        if n > best:
            best = n
    return best


def _has_multiday_intraday_hole(db, ticker: str, interval: str, floor, days: int = 3,
                                min_buckets: int = _GAP_MIN_REPAIRABLE_BUCKETS) -> bool:
    """True when `min_buckets` consecutive expected session buckets are missing.

    Replaces the old raw-calendar test (`timestamp - prev > days`), which fired on
    every holiday-extended weekend and so enqueued a repair for nearly every
    ticker (verified: two >3-day jumps in the window were both purely holiday +
    weekend, and 8 jobs had already finished as no-ops). Counting NSE session
    buckets is calendar-correct and needs no extra provider calls.

    `days` is retained only for call-site compatibility; the decision is
    bucket-based. Callers pass `min_buckets=1` to repair ANY missing bucket
    on demand (a scattered 1-5 bucket gap must not be silently ignored).
    """
    return _max_absent_run(db, ticker, interval, floor) >= min_buckets


# ---- Background intraday gap sweep ---------------------------------------
# Fills multi-day intraday holes on its own, so a user opening a chart tomorrow
# gets the candles straight from the DB instead of waiting on a provider call.
# Every provider call is paced by historical_service._throttle_historical_call(),
# so this runs continuously without tripping Angel One's rate limit.
_gap_sweep_cursor = 0
_GAP_SWEEP_BATCH = 60            # tickers inspected per cycle
_GAP_SWEEP_INTERVAL_SEC = 300    # cycle period


def _sweep_intraday_gaps_once(batch: int = _GAP_SWEEP_BATCH) -> int:
    """Fill the tickers users just opened (priority), then a rotating batch."""
    global _gap_sweep_cursor
    from database import SessionLocal
    from sqlalchemy import text as _sa_text
    now = database.get_ist_now()
    filled = 0
    db = SessionLocal()
    try:
        # Priority: tickers a user is looking at right now.
        priority = sorted(_gap_sweep_queue)
        _gap_sweep_queue.clear()
        # Only real, active NSE instruments. Without this filter the sweep walked the
        # whole metadata table -- BSE-only listings, delisted names, and
        # mutual-fund/NCD unit codes like 11AGG -- and enqueued a repair for every
        # one of them. Measured: 1,161 of 1,344 permanent failures (86%) were those
        # symbols, so the worker spent most of its slots on tickers Angel One cannot
        # serve and real NSE names were repaired slowly.
        tickers = [r[0] for r in db.execute(_sa_text(
            "SELECT ticker FROM stock_metadata "
            "WHERE exchange = 'NSE' AND (is_active IS NULL OR is_active = TRUE) "
            "AND ticker ~ '^[A-Z]' ORDER BY ticker")).fetchall()]
        if priority:
            tickers = priority + [t for t in tickers if t not in set(priority)]
        if not tickers:
            return 0
        if _gap_sweep_cursor >= len(tickers):
            _gap_sweep_cursor = 0
        chunk = tickers[_gap_sweep_cursor:_gap_sweep_cursor + batch]
        _gap_sweep_cursor = (_gap_sweep_cursor + batch) % max(1, len(tickers))
        for raw in chunk:
            t = (raw or '').upper().replace('.NS', '').replace('.BO', '')
            if not t:
                continue
            newest = db.execute(_sa_text(
                "SELECT max(timestamp) FROM candles WHERE ticker=:t AND timeframe='5m'"
            ), {"t": t}).scalar()
            floor = now - timedelta(days=65)
            # 30-minute threshold (the default), NOT 1 bucket: the sweep covers the
            # whole universe, so it only spends quota on session-scale gaps. A
            # scattered 1-5 bucket gap stays recoverable on demand via the
            # chart-open path. Session-aware, so a holiday-extended weekend no
            # longer enqueues a job for nearly every ticker.
            if newest is not None and not _has_multiday_intraday_hole(db, t, '5m', floor):
                continue                      # nothing session-scale missing
            try:
                # Enqueue an EXACT-range job with session-stable bounds, so a
                # repeat pass reuses the open job instead of adding a duplicate
                # row. The leased worker computes the missing 5m buckets, fetches
                # only those, and counts a repair only after the persisted rows
                # are re-read and verified.
                import backfill_jobs as _bj
                _js, _je = _stable_job_range('5m', now)
                if _bj.enqueue(t, '5m', _js, _je, reason="sweep"):
                    filled += 1
            except Exception as e:
                print(f"[GapSweep] {t} enqueue failed: {e}")
    finally:
        db.close()
    return filled


async def _intraday_gap_sweep_loop():
    """Background: fill intraday holes so users rarely wait.

    A ticker a user just opened is handled on the next tick (~20s); the full
    rotating sweep runs every ~5 minutes. Every provider call is paced by
    historical_service._throttle_historical_call()."""
    await asyncio.sleep(180)   # let the startup jobs settle first
    tick = 0
    while True:
        try:
            priority = bool(_gap_sweep_queue)
            market_open = is_market_open_now()
            # Market hours belong to live prices and user-requested charts. Only
            # queued (user-opened) tickers are served then, in a tiny batch; the
            # full rotating sweep yields and waits for the close, so background
            # history never competes with user-facing traffic or the provider
            # quota. All of it still passes the shared rate limiter.
            if priority:
                n = await asyncio.to_thread(_sweep_intraday_gaps_once, 2)
            elif not market_open and tick % 15 == 0:
                n = await asyncio.to_thread(_sweep_intraday_gaps_once, _GAP_SWEEP_BATCH)
            else:
                n = 0
            if n:
                print(f"[GapSweep] filled {n} ticker(s) (market_open={market_open}, priority={priority})")
            tick += 1
        except Exception as e:
            print(f"[GapSweep] loop error: {e}")
        await asyncio.sleep(20)


_BG_EXECUTOR = None


def _bg_executor():
    """Dedicated pool for provider-bound background work."""
    global _BG_EXECUTOR
    if _BG_EXECUTOR is None:
        from concurrent.futures import ThreadPoolExecutor as _TPE
        _BG_EXECUTOR = _TPE(
            max_workers=max(1, int(os.getenv("BACKGROUND_THREADS", "3"))),
            thread_name_prefix="bg-hist",
        )
    return _BG_EXECUTOR


async def _run_in_bg(fn, *args):
    """Run provider-bound background work on its OWN pool, never the loop's.

    THE HANGS THIS FIXES. ``asyncio.to_thread`` uses the loop's default executor,
    which is only ``min(32, cpu+4)`` threads -- 6 on this 2-CPU box. Every one of
    those six was occupied by long-blocked provider work waiting inside
    ``historical_service._acquire_slot`` (the account-wide limiter): measured on
    production 2026-11-05 with py-spy,

        uvloop_0  intraday_prefill.run_prefill_session           -> _acquire_slot
        uvloop_1  backfill_weekly_monthly.run_controlled_batch   -> _acquire_slot
        uvloop_2  backfill_jobs.run_batch -> run_job             -> _acquire_slot

    so any request that needed a thread -- including /api/health -- queued behind
    them and took 10-20 s. Requests now always have threads available and the
    provider wait can only ever block background work.
    """
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(_bg_executor(), lambda: fn(*args))


async def _backfill_job_worker():
    """Execute leased exact-range repairs from the persistent job store.

    Market hours: one job at a time, so live prices and user charts own the
    provider quota. Outside hours: a small bounded batch. Every fetch inside a job
    still passes the shared account-wide limiter and cooldown, and a job is only
    marked complete after its persisted rows are re-read and verified.
    """
    import backfill_jobs as bj
    await asyncio.sleep(210)
    while True:
        market_open = False
        try:
            market_open = is_market_open_now()
            await asyncio.to_thread(bj.ensure_table)
            batch = 1 if market_open else int(os.getenv("BACKFILL_WORKER_BATCH", "4"))
            # COOLDOWN-AWARE CLAIMING. The historical API's cooldown is account-wide and
            # is hot whenever the prefill/sweep/worker together trip the broker's rate
            # limit. While it is hot, a background job cannot fetch anyway -- it is
            # claimed, refused by the cooldown check and re-queued ~20 s later, which is
            # how single jobs accumulated 72 attempts without a single candle. Only
            # user-triggered repairs (priority) bypass the cooldown, so only those are
            # claimed while it is hot.
            import historical_service as _hs_mod
            _cool = _hs_mod.rate_limit_backoff_remaining()
            # THE SESSION BELONGS TO THE USER. The historical API quota is
            # account-wide, so a background repair competes with the chart a person
            # is opening right now: with ~1,300 retry_wait jobs this is exactly what
            # made a contract chart return 503 (measured 2026-11-03: 36 rate-limit
            # hits in 30 minutes). While the market is open only user-triggered
            # (priority) repairs are claimed; the backlog drains after the close,
            # where the batch is larger anyway. Revert with
            # BACKFILL_PAUSE_MARKET_HOURS=0.
            _pause_bg = os.getenv("BACKFILL_PAUSE_MARKET_HOURS", "1") != "0"
            user_only = (_cool > 1) or (market_open and _pause_bg)

            # A HUNG PROVIDER CALL USED TO FREEZE THE WHOLE QUEUE. Measured
            # 2026-11-04 22:11: two jobs (TEJA, LIQUIDBETA) held leases and blocked
            # the worker from 21:59 onwards, so a user's priority repair (TATACAP,
            # front of the queue, due) was never claimed and its chart stayed on the
            # previous session. Reap expired leases every cycle and never await a
            # batch for longer than BACKFILL_BATCH_TIMEOUT_SEC; the abandoned thread
            # finishes or dies on its own and its lease expires.
            try:
                await asyncio.to_thread(bj.reap_stale)
            except Exception as _reap_err:
                print(f"[BackfillWorker] reap error: {_reap_err}")

            _batch_timeout = float(os.getenv("BACKFILL_BATCH_TIMEOUT_SEC", "120"))
            try:
                done = await asyncio.wait_for(
                    _run_in_bg(bj.run_batch, batch, None, user_only),
                    timeout=_batch_timeout)
            except asyncio.TimeoutError:
                print(f"[BackfillWorker] batch exceeded {_batch_timeout:.0f}s "
                      f"(provider stall) -- continuing so user repairs are not blocked")
                await asyncio.sleep(5)
                continue
            if done:
                print(f"[BackfillWorker] {len(done)} job(s) processed (market_open={market_open})")
            await asyncio.to_thread(bj.cleanup)
        except Exception as e:
            print(f"[BackfillWorker] error: {e}")
        await asyncio.sleep(20 if market_open else 15)


async def _daily_bar_refresh_loop():
    """Keep TODAY's 1D candle correct for the whole session.

    The 1D row used to be written ONCE (morning provider snapshot, data_source
    BACKFILL) and never touched again, so the daily chart's last bar froze at the
    price of that moment -- measured 2026-10-28: HUHTAMAKI 1D close 195.97 while the
    exchange tick closed at 229.57, and 324 of 583 tickers disagreed with their own
    5m series. Reconciling from our own 5m (which is built from those ticks) every two
    minutes keeps today's bar honest; the after-close pass settles it for good.
    """
    await asyncio.sleep(90)
    _last_provider_pass = 0.0
    while True:
        try:
            if is_market_open_now():
                # Time-aware completeness gate: a series that lags the clock (CUPID had
                # 32 of 74 bars at 15:25) must never be mistaken for a finished session.
                await asyncio.to_thread(_reconcile_daily_from_5m, 0,
                                        _session_coverage_min_bars())
                await asyncio.to_thread(_reconcile_index_daily_from_tick, 0)
                # The tick carries the exchange's running day OHLC, so it is both fresher
                # and more accurate than a 5m aggregate (no bar-boundary lag).
                await asyncio.to_thread(_reconcile_daily_from_quote)
            else:
                # After the close the daily must come from the exchange itself: our 5m
                # stops at the 15:25 bar while the official close is produced by the
                # 15:30 call auction, so an aggregate cannot carry the real close
                # (CUPID 2026-10-28: 316.00 stored vs 314.55 on the exchange). Ticks
                # first -- exact and free -- then ONE_DAY for the tickers nobody streams.
                now_ist = database.get_ist_now()
                hm = (now_ist.hour, now_ist.minute)
                # The tick still holds TODAY's finished OHLC, so the quote path is only
                # valid on the same calendar day as the session it describes -- never
                # overnight, where it would stamp yesterday's session onto today's row.
                if hm >= (15, 35):
                    await asyncio.to_thread(_reconcile_daily_from_quote)
                # ONE_DAY is keyed by the dates it returns, so it is safe outside the
                # session as well (including before the open). The overnight hours are
                # what let the universe converge instead of limping at a few hundred a
                # night, and the provider paces every call at ~15 s anyway.
                if hm >= (15, 35) or hm < (9, 10):
                    if time.monotonic() - _last_provider_pass >= 300:
                        _last_provider_pass = time.monotonic()
                        try:
                            import daily_provider_refresh as _dpr
                            # priority=False on purpose: the priority path bypasses the
                            # shared limiter and the broker then returns 0 rows for every
                            # call after the first (measured 2026-10-29). A paced call
                            # blocks ~15 s inside the thread and always returns data, so
                            # the budget -- not a tick count -- bounds the pass.
                            r = await asyncio.to_thread(_dpr.refresh, 60, 240.0, 3)
                            if r.get("rows"):
                                print(f"[ProviderDaily] wrote {r['rows']} 1D row(s) from "
                                      f"ONE_DAY ({r['tickers']}/{r['candidates']} "
                                      f"candidate(s), {r['elapsed']}s)")
                        except Exception as _pd_err:
                            print(f"[ProviderDaily] error: {_pd_err}")
                        # With the exchange's daily volume in place, fill 09:15 5m bars
                        # stored with volume 0 (Yahoo reports the opening bar as 0 for
                        # most NSE stocks). Only zero bars on well-covered days change;
                        # see opening_volume_repair.py for the rule.
                        try:
                            import opening_volume_repair as _ovr
                            _dates = _ovr.recent_session_dates(now_ist.date(),
                                                               include_today=hm >= (15, 35))
                            _ov = await asyncio.to_thread(_ovr.repair_dates, _dates)
                            if not _ov.get("ok"):
                                print(f"[OpeningVolume] error: {_ov.get('error')}")
                            elif _ov.get("bars"):
                                print(f"[OpeningVolume] filled {_ov['bars']} opening 5m bar(s), "
                                      f"{_ov['volume']} shares, per date {_ov['per_date']}")
                        except Exception as _ov_err:
                            print(f"[OpeningVolume] error: {_ov_err}")
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"[DailyFrom5m] live refresh error: {e}")
        await asyncio.sleep(120)


async def _index_daily_backfill_loop():
    """Index 1D backfill + DB-only 5m->1D pass: shortly after startup, then daily."""
    await asyncio.sleep(45)   # let AngelOne login / instrument load settle
    while True:
        try:
            n = await asyncio.to_thread(_backfill_index_daily)
            print(f"[IndexDailyBackfill] Done: {n} row(s) inserted")
        except Exception as e:
            print(f"[IndexDailyBackfill] loop error: {e}")
        try:
            m = await asyncio.to_thread(_backfill_daily_from_5m)
            print(f"[DailyFrom5m] Done: {m} row(s) inserted")
            try:
                await asyncio.to_thread(_reconcile_daily_from_5m, 1,
                                        _session_coverage_min_bars())
                await asyncio.to_thread(_reconcile_index_daily_from_tick, 1)
            except Exception as _rc_err:
                print(f"[DailyFrom5m] reconcile pass error: {_rc_err}")
        except Exception as e:
            print(f"[DailyFrom5m] loop error: {e}")
        now_ist = database.get_ist_now()
        nxt = now_ist.replace(hour=18, minute=35, second=0, microsecond=0)
        if now_ist >= nxt:
            nxt += timedelta(days=1)
        await asyncio.sleep(max(_INDEX_DAILY_BACKFILL_INTERVAL_S, (nxt - now_ist).total_seconds()))


@app.on_event("startup")
async def startup():
    """Load NSE holidays + start dashboard broadcast loops + subscribe AngelOne WS."""
    # REQUEST-PATH THREAD HEADROOM. asyncio.to_thread's default executor is
    # min(32, cpu+4) = 6 threads here. Background provider work used to consume
    # all of them, stalling /api/health for 10-20 s (see _run_in_bg). Those jobs
    # now have their own pool; this raises the default so bursts of legitimate
    # request-path work cannot starve either.
    try:
        from concurrent.futures import ThreadPoolExecutor as _TPE
        asyncio.get_running_loop().set_default_executor(_TPE(
            max_workers=max(4, int(os.getenv("ASYNCIO_THREADPOOL_SIZE", "16"))),
            thread_name_prefix="req",
        ))
        print(f"[Startup] asyncio thread pool -> "
              f"{max(4, int(os.getenv('ASYNCIO_THREADPOOL_SIZE', '16')))} threads")
    except Exception as _pool_err:
        print(f"[Startup] thread pool setup failed (non-fatal): {_pool_err}")
    # POST-LOAD MEMORY INVESTIGATION: every synchronous (`def`) FastAPI route
    # -- /api/stock-data/chart, /intraday, /api/all-stocks among the busiest
    # -- runs on a worker thread from AnyIO's default thread pool (Starlette's
    # run_in_threadpool), which defaults to up to 40 concurrent threads. Each
    # OS thread gets its own glibc malloc arena that is never released even
    # once idle, confirmed as the dominant driver of RSS growth under
    # combined API+WebSocket load (tracemalloc's own tracked-object view grew
    # far less than process RSS did across the same load). Capping this
    # alongside MALLOC_ARENA_MAX (Dockerfile) directly bounds peak concurrent
    # threads for sync routes -- pure config, no route/behavior change; sync
    # routes that would have queued behind thread #9 now simply wait longer
    # under very high concurrency instead of spawning thread #10-40, which is
    # an acceptable trade on a single-worker, memory-constrained deployment.
    import anyio.to_thread
    anyio.to_thread.current_default_thread_limiter().total_tokens = 64

    global viewed_ticker_mgr
    viewed_ticker_mgr = ViewedTickerManager(angelone_service, max_subscriptions=2000)
    threading.Thread(target=viewed_ticker_mgr._process_pending, daemon=True).start()

    # ALEMBIC-01: schema management (create_all() + the hand-rolled v005/v006/
    # v007 ALTER TABLE / CREATE INDEX blocks that used to live here) has moved
    # to Alembic migrations (backend/alembic/versions/). This block is now
    # read-only: it just reports the DB's current migration state so a
    # missing/behind-head schema is visible in the logs instead of silently
    # "working" via create_all() masking the gap. See
    # docs/architecture (or the Alembic README) for the stamp/upgrade
    # procedure -- this code deliberately never runs `alembic upgrade`
    # itself (no startup-time schema mutation).
    try:
        from database import SessionLocal
        from sqlalchemy import text as sa_text
        _rev_db = SessionLocal()
        try:
            current_rev = _rev_db.execute(sa_text("SELECT version_num FROM alembic_version")).scalar()
            print(f"[Startup] Alembic schema revision: {current_rev}")
        except Exception:
            print("[Startup] WARNING: alembic_version table not found -- this database has not been "
                  "stamped/migrated with Alembic yet. See backend/alembic/README or run "
                  "`alembic stamp head` (already-current DB) / `alembic upgrade head` (fresh DB).")
        finally:
            _rev_db.close()
    except Exception as e:
        print(f"[Startup] Alembic revision check failed (non-fatal): {e}")

    # ── Data seeding: premium tickers (was formerly bundled with the v005
    # schema migration above; this part is pure DATA, not schema, and still
    # needs to run every startup -- Alembic only owns table/column/index
    # creation, not ongoing data seeding/backfill) ──
    db_migrate = None
    try:
        from database import SessionLocal
        db_migrate = SessionLocal()
        from sqlalchemy import text as sa_text
        # Seed premium tickers only if none are flagged yet (avoids 213 UPDATEs on every restart)
        existing = db_migrate.execute(sa_text("SELECT COUNT(*) FROM stock_metadata WHERE is_premium = TRUE")).scalar()
        if existing == 0:
            premium_tickers = [
                'AAATECH','AARON','ABFRL','ABLBL','ADANIENT','ADANIPORTS','AEROFLEX','AKSHAR',
                'ALOKINDS','AMBUJACEM','ARSSBL','ARTEMISMED','ASIANPAINT','ATALREAL','AVL',
                'AXISBANK','AXISGOLD','AXITA','BAJAJHFL','BAJFINANCE','BANKNIFTY','BELRISE',
                'BHARTIARTL','BHARTIHEXA','BIOCON','CANFINHOME','CANHLIFE','CASTROLIND',
                'CENTURYPLY','CERA','COALINDIA','COLPAL','DCXINDIA','DGCONTENT','DIGIDRIVE',
                'DOMS','DPEL','DREDGECORP','DRREDDY','DWARKESH','ELECTCAST','EMBDL','ESCORTS',
                'ETERNAL','EXIDEIND','FABTECH','FEDERALBNK','FMCGIETF','GABRIEL','GAIL',
                'GATECH','GENCON','GILLETTE','GKENERGY','GMDCLTD','GMRAIRPORT','GODREJAGRO',
                'GOLDCASE','GRASIM','GREENPOWER','GRINDWELL','HBLENGINE','HCLTECH','HDFCBANK',
                'HDFCGOLD','HDFCLIQUID','HDFCMID150','HDFCPVTBAN','HINDALCO','HINDUNILVR',
                'HINDZINC','HOMEFIRST','HPAL','ICICIBANK','ICRA','IEX','INDUSTOWER','INFY',
                'INOXWIND','INTENTECH','IOC','IRCON','IRCTC','IREDA','IRFC','ITC','JAINREC',
                'JARO','JAYNECOIND','JINDWORLD','JISLJALEQS','JSWCEMENT','JSWSTEEL',
                'JUBLFOOD','JYOTISTRUC','KALAMANDIR','KOTAKBANK','KSHINTL','LANCORHOL',
                'LEMERITE','LICI','LINC','LIQUIDCASE','LLOYDSENGG','LT','LTF','LYKALABS',
                'M&MFIN','MAANALU','MANAKCOAT','MARKOLINES','MARUTI','METALIETF','MIDCAP',
                'MOIL','MRPL','MSUMI','MULTICAP','NATIONALUM','NAZARA','NDRAUTO','NEWGEN',
                'NHPC','NIFTY','NMDC','NOCIL','NORTHARC','NSLNISP','NTPC','NTPCGREEN','OIL',
                'OILIETF','ONGC','ORIENTCEM','PAISALO','PAR','PARADEEP','PCJEWELLER',
                'PINELABS','PIRAMALFIN','POCL','POWERGRID','PTCIL','PVTBANKADD','PWL',
                'QUINT','RAILTEL','RAYMOND','RBLBANK','RCF','RELIANCE','RELTD','RENUKA',
                'ROLEXRINGS','SAATVIKGL','SADBHAV','SAGILITY','SAIL','SAMMAANCAP','SANDUMA',
                'SBC','SBIN','SBISILVER','SCHAND','SENSEX','SETFGOLD','SHAILY','SHAKTIPUMP',
                'SHRIRAMFIN','SHYAMCENT','SILVERBEES','SJVN','SMALLCAP','SOUTHBANK',
                'SPECIALITY','STALLION','STEELXIND','SUNPHARMA','SURYAROSNI','SURYODAY',
                'SUTLEJTEX','TARIL','TATAELXSI','TATASTEEL','TCIEXP','TCS','TEXRAIL',
                'TIMETECHNO','TIMKEN','TIPSFILMS','TITAGARH','TITAN','TMCV','TMPV','TPHQ',
                'TRIDENT','UFO','UJJIVANSFB','ULTRACEMCO','ULTRAMAR','UNIONBANK','UNITDSPR',
                'UNITECH','URBANCO','VEDL','VIDYAWIRES','VINCOFE','VSTTILLERS','WALCHANNAG',
                'WIPRO','YESBANK','ZEEL','ZEEMEDIA'
            ]
            for i in range(0, len(premium_tickers), 500):
                chunk = premium_tickers[i:i+500]
                placeholders = ",".join(f":t{j}" for j in range(len(chunk)))
                params = {f"t{j}": t for j, t in enumerate(chunk)}
                db_migrate.execute(
                    sa_text(f"UPDATE stock_metadata SET is_premium = TRUE WHERE ticker IN ({placeholders})"),
                    params
                )
            db_migrate.commit()
            print(f"[Startup] Seeded {len(premium_tickers)} premium tickers")
    except Exception as e:
        if db_migrate: db_migrate.rollback()
        print(f"[Startup] Premium ticker seeding error: {e}")
    finally:
        if db_migrate: db_migrate.close()

    # ── Data seeding: sector map (was formerly bundled with the v006 schema
    # migration; the ALTER TABLE ADD COLUMN part is now in the Alembic
    # baseline -- this part is pure DATA (in-memory cache load + backfill)
    # and still needs to run every startup ──
    db_migrate2 = None
    try:
        from database import SessionLocal
        db_migrate2 = SessionLocal()
        from sqlalchemy import text as sa_text2

        # Load sector_data.json into memory
        sector_json_path = os.path.join(os.path.dirname(__file__), "sector_data.json")
        if os.path.exists(sector_json_path):
            with open(sector_json_path, "r") as f:
                raw_sector_map = json.load(f)
            _SECTOR_MAP.clear()
            _SECTOR_MAP.update({k.upper(): v for k, v in raw_sector_map.items()})
            # Build reverse map: sector -> list of tickers (for sector leaders fallback)
            _sector_tickers.clear()
            for tkr, sec in _SECTOR_MAP.items():
                if sec not in _sector_tickers:
                    _sector_tickers[sec] = []
                _sector_tickers[sec].append(tkr)
            print(f"[Startup] Loaded {len(_SECTOR_MAP)} sector mappings across {len(_sector_tickers)} sectors from sector_data.json")

            # Backfill sector column for rows where it's NULL only if needed
            null_count = db_migrate2.execute(sa_text2(
                "SELECT COUNT(*) FROM stock_metadata WHERE sector IS NULL"
            )).scalar()
            if null_count and null_count > 0:
                for ticker, sector in _SECTOR_MAP.items():
                    db_migrate2.execute(
                        sa_text2("UPDATE stock_metadata SET sector = :sector WHERE ticker = :ticker AND sector IS NULL"),
                        {"sector": sector, "ticker": ticker}
                    )
                db_migrate2.commit()
            updated = db_migrate2.execute(sa_text2(
                "SELECT COUNT(*) FROM stock_metadata WHERE sector IS NOT NULL"
            )).scalar()
            print(f"[Startup] Backfilled sector for stock_metadata ({updated} rows have sector)")
        else:
            print(f"[Startup] WARNING: sector_data.json not found at {sector_json_path}")

        # Load market_cap_data.json into _CAP_MAP
        cap_json_path = os.path.join(os.path.dirname(__file__), "market_cap_data.json")
        if os.path.exists(cap_json_path):
            with open(cap_json_path, "r") as f:
                raw_cap_data = json.load(f)
            _CAP_MAP.clear()
            for t in raw_cap_data.get("large", []):
                _CAP_MAP[t.upper()] = "large"
            for t in raw_cap_data.get("mid", []):
                _CAP_MAP[t.upper()] = "mid"
            for t in raw_cap_data.get("small", []):
                _CAP_MAP[t.upper()] = "small"
            print(f"[Startup] Loaded {len(_CAP_MAP)} market cap mappings (large: {len(raw_cap_data.get('large', []))}, mid: {len(raw_cap_data.get('mid', []))}, small: {len(raw_cap_data.get('small', []))})")
        else:
            print(f"[Startup] WARNING: market_cap_data.json not found at {cap_json_path}")
    except Exception as e:
        if db_migrate2: db_migrate2.rollback()
        print(f"[Startup] Sector map seeding error: {e}")
    finally:
        if db_migrate2: db_migrate2.close()

    # NOTE: the former "v007: performance indexes" block (raw CREATE INDEX
    # IF NOT EXISTS for ix_candle_ticker_tf_ts, ix_currentdaycandle_ticker_date,
    # ix_metadata_is_premium, ix_stock_data_ticker_date_desc) has been removed
    # from here -- all 4 are now formalized as real Index() declarations in
    # models.py (see the ALEMBIC-01 comments there) and created by the
    # Alembic baseline migration instead of on every process boot.

    # ── Refresh MOVER_TICKERS from DB (premium stocks + indices) ──
    try:
        from database import SessionLocal as Sess2
        from sqlalchemy import text as sa_text3
        sess2 = Sess2()
        rows = sess2.execute(sa_text3("SELECT ticker FROM stock_metadata WHERE is_premium = TRUE ORDER BY ticker")).fetchall()
        premium = [r[0] for r in rows]
        # Always include key indices and all mapped market-cap tickers (NIFTY 500)
        for idx in ['NIFTY','SENSEX','BANKNIFTY']:
            if idx not in premium:
                premium.append(idx)
        for tkr in _CAP_MAP.keys():
            if tkr not in premium:
                premium.append(tkr)
        MOVER_TICKERS.clear()
        MOVER_TICKERS.extend(premium)
        sess2.close()
        print(f"[Startup] Loaded {len(MOVER_TICKERS)} mover tickers (premium + NIFTY 500 + indices)")
    except Exception as e:
        print(f"[Startup] Could not load mover tickers from DB: {e}, using fallback")
        if not MOVER_TICKERS:
            MOVER_TICKERS.extend(['RELIANCE','TCS','HDFCBANK','INFY','ICICIBANK','SBIN','BHARTIARTL','ITC','WIPRO','LT','HINDUNILVR','MARUTI','DRREDDY','HCLTECH','AXISBANK','BAJFINANCE','KOTAKBANK','TITAN','ASIANPAINT','NTPC','SUNPHARMA','ULTRACEMCO','ONGC','POWERGRID','M&M','TATAMOTORS','TATASTEEL','JSWSTEEL','ADANIPORTS','GRASIM','NIFTY','SENSEX','BANKNIFTY'])

    # ── Load AngelOne instruments cache so token lookup works for ALL stocks ──
    # Without this, SME stocks (ACETEC, etc) and any ticker not in the ~2400
    # hardcoded tokens returns None from get_token(), making every historical
    # fallback silently skip them → "No chart data" for those stocks.
    try:
        # EVENT-LOOP-LAG-INVESTIGATION-ONLY test control (see ELL_DISABLE_RETENTION above).
        if os.getenv("ELL_DISABLE_INSTRUMENT_LOAD") == "1":
            print("[ELLInvestigation] AngelOne instrument load skipped via ELL_DISABLE_INSTRUMENT_LOAD")
        else:
            _track_task(asyncio.create_task(asyncio.to_thread(angelone_service.load_instruments)))
            print("[Startup] AngelOne instrument cache load spawned in background")
    except Exception as e:
        print(f"[Startup] AngelOne instruments load error: {e}")

    # ── Load ALL NSE tickers for AngelOne WS subscription (candle building) ──
    try:
        from database import SessionLocal as SessWs
        from sqlalchemy import text as sa_text_ws
        sess_ws = SessWs()
        rows_ws = sess_ws.execute(sa_text_ws(
            "SELECT ticker FROM stock_metadata WHERE exchange = 'NSE' AND (is_active IS NULL OR is_active = TRUE) ORDER BY ticker"
        )).fetchall()
        ALL_WS_TICKERS.clear()
        ALL_WS_TICKERS.extend([r[0] for r in rows_ws])
        sess_ws.close()
        print(f"[Startup] Loaded {len(ALL_WS_TICKERS)} tickers for AngelOne WS candle building")
    except Exception as e:
        print(f"[Startup] Could not load WS tickers: {e}")

    try:
        from database import SessionLocal
        db = SessionLocal()
        holidays = db.query(models.Holiday.date).all()
        new_set = set()
        for (h,) in holidays:
            new_set.add(h)
        with _holidays_lock:
            NSE_HOLIDAYS.clear()
            NSE_HOLIDAYS.update(new_set)
        # Share holidays with the aggregator
        candle_aggregator.set_holidays(NSE_HOLIDAYS)
        # Decision 4: nse_calendar is the calendar consulted by execution_engine,
        # trade_service, price_provider, and retention_service for real trading
        # decisions (order execution, AMO queueing) — it was never fed holidays
        # (verified: no load_holidays() call existed anywhere in the app), so on
        # an actual market holiday those consumers would have seen the market as
        # open. NSE_HOLIDAYS is now the single source for both it and the
        # aggregator. Also forward any special/shortened sessions registered on
        # nse_calendar so the aggregator honors them instead of silently
        # rejecting every tick outside the standard 09:15-15:30 window.
        nse_calendar.load_holidays(NSE_HOLIDAYS)
        candle_aggregator.set_special_sessions(nse_calendar.special_sessions_as_bounds())
        print(f"[Startup] Loaded {len(NSE_HOLIDAYS)} NSE holidays")

        # CAL-01: if table is empty (fresh install or never refreshed),
        # fetch the authoritative list from NSE so the calendar is never
        # blank.  Runs synchronously — startup completes before requests
        # are served, so a brief blocking fetch is acceptable here.
        if len(NSE_HOLIDAYS) < 10:
            print("[Startup] Holidays table has < 10 entries — auto-fetching from NSE...")
            try:
                import requests as _req
                _resp = _req.get(
                    "https://www.nseindia.com/api/holiday-master?type=trading",
                    timeout=10,
                    headers={"User-Agent": "Mozilla/5.0"},
                )
                if _resp.status_code == 200:
                    _data = _resp.json()
                    _added = 0
                    for _entry in _data.get("FO", []):
                        _d_str = _entry.get("tradingDate")
                        if _d_str:
                            try:
                                _d = datetime.strptime(_d_str, "%d-%b-%Y").date()
                            except ValueError:
                                _d = datetime.strptime(_d_str, "%Y-%m-%d").date()
                            _exists = db.query(models.Holiday).filter(
                                models.Holiday.date == _d
                            ).first()
                            if not _exists:
                                db.add(models.Holiday(
                                    date=_d,
                                    description=_entry.get("description", "NSE Holiday"),
                                ))
                                _added += 1
                    if _added:
                        db.commit()
                        _new_h = {h[0] for h in db.query(models.Holiday.date).all()}
                        with _holidays_lock:
                            NSE_HOLIDAYS.clear()
                            NSE_HOLIDAYS.update(_new_h)
                        candle_aggregator.set_holidays(NSE_HOLIDAYS)
                        nse_calendar.load_holidays(NSE_HOLIDAYS)
                        candle_aggregator.set_special_sessions(nse_calendar.special_sessions_as_bounds())
                    print(f"[Startup] Auto-seeded {_added} holidays ({len(NSE_HOLIDAYS)} total)")
                else:
                    print(f"[Startup] NSE holiday fetch returned HTTP {_resp.status_code}")
            except Exception as _e:
                print(f"[Startup] Holiday auto-fetch failed (non-fatal): {_e}")

        db.close()
    except Exception as e:
        print(f"[Startup] Could not load holidays: {e}")

    # ── Crash recovery: lazy (per-ticker, on first view) ───────────────
    # RecoveryService handles REST-based recovery on demand.
    # No bulk recovery at startup — recovers only viewed tickers.
    init_recovery_service()
    print(f"[Startup] Lazy recovery ready (recovers tickers on first view)")

    # ── Backfill: fetch recent intraday data for active tickers on startup ──
    db = None
    try:
        index_tickers = ["NIFTY", "SENSEX", "BANKNIFTY", "FINNIFTY", "MIDCAP", "SMALLCAP"]
        tickers = index_tickers
        if tickers:
            # Pre-warm core index candles in a background thread
            if os.getenv("ELL_DISABLE_STARTUP_BACKFILL") != "1":
                import threading as _th
                now = database.get_ist_now()
                bf = threading.Thread(target=_startup_backfill, args=(tickers, now), daemon=True)
                bf.start()
            else:
                print("[ELLInvestigation] Startup yfinance pre-warm backfill skipped via ELL_DISABLE_STARTUP_BACKFILL")
    except Exception as e:
        print(f"[Startup] Backfill trigger error: {e}")
    finally:
        if db: db.close()

    # ── Pre-populate yfinance failure cache for invalid/delisted tickers ──
    try:
        from database import SessionLocal
        from sqlalchemy import text as sa_text
        _db = SessionLocal()
        all_tickers = [r[0] for r in _db.execute(
            sa_text("SELECT ticker FROM stock_metadata")
        ).fetchall()]
        known_symbols = yf_downloader.get_known_symbols()
        if known_symbols:
            pre_marked = 0
            for tkr in all_tickers:
                is_valid, _ = yf_downloader.validate_symbol(tkr)
                if not is_valid:
                    yf_downloader._mark_failed(tkr, YFErrorClass.NOT_FOUND)
                    pre_marked += 1
            if pre_marked:
                print(f"[Startup] Pre-marked {pre_marked} tickers as failed (not in known NSE symbols)")
        _db.close()
    except Exception as e:
        print(f"[Startup] Failure cache pre-population error: {e}")

    # Pre-populate all-stocks cache so first request doesn't hit DB
    try:
        # Use the CANONICAL builder. The old code had its own copy that did NOT
        # de-duplicate NSE/BSE rows, so after every restart /api/all-stocks served
        # 8,282 entries (duplicate tickers, 1.9 MB) until the 60 s cache expired and
        # the real endpoint overwrote it with 5,743. One builder means the payload is
        # the same before and after a restart.
        from database import SessionLocal as _CacheSession
        _cache_db = _CacheSession()
        try:
            _as_payload = _build_all_stocks_payload(_cache_db)
        finally:
            try:
                _cache_db.close()
            except Exception:
                pass
        if _as_payload:
            _all_stocks_cache_bytes = _as_payload
            _all_stocks_cache_ts = time.time()
            print(f"[Startup] Pre-populated all-stocks cache ({len(_all_stocks_cache_bytes)} bytes)")
    except Exception as e:
        print(f"[Startup] Could not pre-populate all-stocks cache: {e}")

    # ── Option Chain (Phase 1): warm the NFO instrument index ──────────────
    # One background call at startup so the first /api/options request does not
    # pay the one-time index build (~0.33 s, +13 MB transient on the 37.7 MB
    # master). It runs via asyncio.to_thread, which uses the event loop's
    # DEFAULT ThreadPoolExecutor -- NOT AnyIO's pool, which is what FastAPI uses
    # for sync endpoints and what the thread-limiter above caps. That default
    # executor already exists by this point (load_instruments used it earlier in
    # startup), so no new thread pool, timer or worker is created. It never
    # raises: a missing master must not stop the application booting.
    # OPTIONS_WARM_MASTER=0 disables the preload (the API then builds the index
    # lazily on first use).
    if os.getenv("OPTIONS_WARM_MASTER", "1") != "0":
        try:
            import option_chain_service as _options_svc
            _track_task(
                asyncio.create_task(asyncio.to_thread(_options_svc.warm_master))
            )
            print("[Startup] Option instrument master warm-up spawned in background")
        except Exception as _e:
            print(f"[Startup] Option instrument warm-up skipped: {_e}")
    else:
        print("[Startup] Option instrument warm-up disabled via OPTIONS_WARM_MASTER=0")

    # Wire AngelOne real-time ticks to dashboard broadcast
    angelone_service.on_tick_callback = _on_angel_tick

    def _log_task_error(task):
        try:
            exc = task.exception()
            if exc:
                print(f"[Startup] Background task failed: {exc}")
        except asyncio.CancelledError:
            pass

    # Subscribe to AngelOne WebSocket + start multi-threaded poller for ALL stocks
    try:
        # EVENT-LOOP-LAG-INVESTIGATION-ONLY test control (see ELL_DISABLE_RETENTION
        # above): unset (the default) is exactly today's production behavior.
        # Skipping straight to login_ok=False reuses the EXISTING, already-shipped
        # "real login failed" code path below (subscribe/PricePoller/
        # CriticalIndexPoller all naturally skip) rather than adding a new one.
        if os.getenv("ELL_DISABLE_ANGELONE") == "1":
            print("[ELLInvestigation] AngelOne login/WS/subscribe skipped via ELL_DISABLE_ANGELONE")
            login_ok = False
        else:
            # Run login in thread to avoid blocking the event loop (1-3s HTTP call)
            login_ok = await asyncio.to_thread(angelone_service.login)
        if login_ok:
            # Subscribe only essential front-page tickers at startup (~20 core indices & top stocks).
            # All other tickers are subscribed on-demand via ViewedTickerManager when a user opens their page.
            CORE_STARTUP_TICKERS = list(dict.fromkeys(
                DASHBOARD_TICKERS + ['SBIN', 'ITC', 'LT', 'HINDUNILVR', 'BAJFINANCE', 'MARUTI', 'AXISBANK', 'KOTAKBANK', 'TITAN', 'SUNPHARMA', 'TATASTEEL', 'MIDCAP', 'SMALLCAP']
            ))
            startup_ws = CORE_STARTUP_TICKERS
            _track_task(asyncio.create_task(asyncio.to_thread(angelone_service.subscribe_tickers, startup_ws)))
            print(f"[Startup] Subscribed {len(startup_ws)} core tickers to AngelOne WS (on-demand for others)")

            # EVENT-LOOP-LAG-INVESTIGATION-ONLY test control: PricePoller and
            # CriticalIndexPoller aren't named workloads in the isolation
            # matrix (daily prefill / intraday prefill / retention) -- held
            # off, alongside dashboard-index-backfill above, so the A-G
            # experiments cleanly isolate just those 3 jobs' contribution.
            if os.getenv("ELL_DISABLE_OTHER_BG") != "1":
                active_tickers = CORE_STARTUP_TICKERS
                poller = PricePoller(angelone_service, tickers=active_tickers)
                poller_task = _track_task(asyncio.create_task(poller.start()))
                poller_task.add_done_callback(_log_task_error)
                print(f"[Startup] Multi-threaded price poller started for {len(active_tickers)} tickers")

                # ── Start CriticalIndexPoller ─ dedicated thread for NIFTY/SENSEX/BANKNIFTY/FINNIFTY ──
                # This thread polls only the 6 major indices every 1 second so they are NEVER stale.
                # It runs independently of the bulk PricePoller to avoid any delay from stock polling.
                critical_poller = CriticalIndexPoller(
                    angelone_service,
                    on_price_update=_on_angel_tick  # same callback → broadcast to dashboard WS
                )
                critical_poller.start()
                app.state.critical_poller = critical_poller
                print(f"[Startup] CriticalIndexPoller started — major indices now update every 1s")

                # Expose poller for stats endpoint
                app.state.price_poller = poller
            else:
                print("[ELLInvestigation] PricePoller/CriticalIndexPoller disabled via ELL_DISABLE_OTHER_BG")
    except Exception as e:
        print(f"[Startup] AngelOne WS/poller setup failed: {e}")

    # Start WS reconnection loop (checks every 15s normally, 30s when reconnecting)
    async def _ws_watchdog():
        _ws_was_ok = True
        while True:
            # When market is closed, sleep and skip watchdog / reconnect attempts
            if not is_market_open_now():
                await asyncio.sleep(60)
                continue

            # When a reconnect is already in-flight, back off so we don't
            # hammer AngelOne with overlapping connection attempts.
            reconnecting = getattr(angelone_service, '_ws_reconnecting', False)
            await asyncio.sleep(30 if reconnecting else 15)
            try:
                # Phase 15A: ensure_ws_connected() can do blocking work
                # (socket close + up to a 1s thread-join) inside
                # angelone_service._init_websocket() -- run it off the
                # single event loop thread so a reconnect attempt can't
                # stall every HTTP request and WS broadcast app-wide for
                # that window (this is a single-Gunicorn-worker deployment,
                # so there's no other thread serving requests meanwhile).
                ws_ok = await asyncio.to_thread(angelone_service.ensure_ws_connected)
                if ws_ok and not _ws_was_ok and is_market_open_now():
                    _monitoring["ws_reconnects"] += 1
                    print(f"[Watchdog] WS reconnected — checking stale tickers...")
                    now_ts = time.time()
                    stale = {t for t, ts in list(_last_angel_ts_per_ticker.items())
                             if now_ts - ts > 120}
                    if stale:
                        import concurrent.futures
                        stale_list = list(stale)[:100]
                        print(f"[Watchdog] Replaying {len(stale_list)} stale tickers (since last WS tick)...")
                        def _replay_worker(tkr):
                            try:
                                if _recovery_service is not None:
                                    # RT-05: a reconnect-detected stale ticker is a
                                    # fresh signal that recovery is needed right now,
                                    # even if this ticker was already recovered
                                    # earlier in the process lifetime (e.g. a second
                                    # WS drop the same day) -- re-arm it first so
                                    # recover_ticker()'s own one-shot guard doesn't
                                    # silently no-op.
                                    _recovery_service.mark_needs_recovery(tkr)
                                    _recovery_service.recover_ticker(tkr, candle_aggregator)
                                    _monitoring["ws_replay_count"] += 1
                            except Exception:
                                pass
                        def _run_replay_pool():
                            with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
                                list(pool.map(_replay_worker, stale_list))
                        # pool.map() blocks the calling thread until every
                        # worker finishes -- offload it too, same reasoning
                        # as the ensure_ws_connected() call above.
                        await asyncio.to_thread(_run_replay_pool)
                _ws_was_ok = ws_ok
                if ws_ok and _last_angel_tick_time > 0 and is_market_open_now():
                    age = time.time() - _last_angel_tick_time
                    if age > 10:
                        print(f"[Watchdog] WS connected but no ticks for {age:.0f}s (SDK internal retry handles reconnect)")
            except Exception as e:
                print(f"[Watchdog] WS reconnect error: {e}")

    watchdog_task = _track_task(asyncio.create_task(_ws_watchdog()))
    watchdog_task.add_done_callback(_log_task_error)

    # Periodic AngelOne auth refresh (every 30 min) to prevent token expiry
    async def _angel_auth_refresh():
        while True:
            await asyncio.sleep(1800)
            try:
                await angelone_service.ensure_connection()
            except Exception as e:
                print(f"[AuthRefresh] Error: {e}")

    auth_refresh_task = _track_task(asyncio.create_task(_angel_auth_refresh()))
    auth_refresh_task.add_done_callback(_log_task_error)

    # Start broadcast loops
    bc1 = _track_task(asyncio.create_task(_broadcast_dashboard()))
    bc2 = _track_task(asyncio.create_task(_broadcast_angel_ticks()))
    bc3 = _track_task(asyncio.create_task(_broadcast_option_chain()))
    opt_prefill = _track_task(asyncio.create_task(_option_candle_prefill()))
    bc1.add_done_callback(_log_task_error)
    bc2.add_done_callback(_log_task_error)

    # Movers snapshot: build once now, then keep it warm on a timer so
    # /api/market-movers never has to scan the whole tick cache in the request path.
    await asyncio.to_thread(_refresh_db_baseline_sync)
    await refresh_movers_snapshot()
    print("[Movers] Initial snapshot built")

    async def _movers_refresh_loop():
        last_db_refresh = time.time()
        while True:
            market_open = is_market_open_now()
            # If market is closed, sleep 60s. If open, refresh every 10s.
            sleep_sec = _MOVERS_REFRESH_SEC if market_open else 60
            await asyncio.sleep(sleep_sec)
            now_ts = time.time()
            should_refresh_db = False
            if not _db_baseline_prices:
                should_refresh_db = True
            # 900s while open, not 300s. During market hours _build_movers only
            # lists quotes carrying a live tick (p["_live"]), and
            # _get_all_market_prices replaces EVERY price field from that tick --
            # current/open/high/low/prev_close/change/change_pct/volume/prev_volume/
            # vol_surge/timestamp -- using the baseline only as a fallback. So the
            # baseline's own numbers are not what movers shows while trading; they
            # only matter for tickers with no live tick, and those are exactly the
            # tickers whose 1D candle is not moving either. Meanwhile the baseline
            # query is a 30-day scan of 1D rows (~50k rows / ~5,100 heap blocks,
            # cold-cache ~4.4s on this 128MB-buffer box), so refreshing it every
            # 5 minutes was paying that I/O for values that were immediately
            # overridden. 900s still cannot show a stale prev_close or day open:
            # the live ticks carry prev_close themselves, and the day's open is
            # fixed after 09:15.
            elif market_open and (now_ts - last_db_refresh >= 900):
                should_refresh_db = True
            elif (not market_open) and (now_ts - last_db_refresh >= 1800):
                should_refresh_db = True

            if should_refresh_db:
                await asyncio.to_thread(_refresh_db_baseline_sync)
                last_db_refresh = now_ts
            await refresh_movers_snapshot()
    movers_task = _track_task(asyncio.create_task(_movers_refresh_loop()))
    movers_task.add_done_callback(_log_task_error)

    # Periodic aggregator health monitor (every 5 min)
    async def _aggregator_health_monitor():
        while True:
            await asyncio.sleep(300)
            try:
                candle_aggregator.print_health()
            except Exception as e:
                print(f"[Aggregator] Health monitor error: {e}")
    hc = _track_task(asyncio.create_task(_aggregator_health_monitor()))
    hc.add_done_callback(_log_task_error)

    # REST poller → aggregator bridge: feeds aggregator from poller data
    # Runs every 2s on the event loop. The 'last_feed' timestamp deduplicates
    # so WS ticks (faster) and poller ticks (slower, 2s cycle) don't double-count.
    async def _poller_aggregator_bridge():
        while True:
            try:
                with angelone_service.latest_ticks_lock:
                    ticks = dict(angelone_service.latest_ticks)
                for tkr, td in ticks.items():
                    ts = td.get("_ts") or td.get("time", 0)
                    if not ts or ts <= _last_aggregator_feed_ts.get(tkr, 0):
                        continue
                    cp = td.get("current_price") or td.get("current", 0)
                    if cp > 0 and _tick_is_current_session(td, is_market_open_now()) \
                            and not instrument_class.is_derivative(tkr):
                        # `td["volume"]` is the CUMULATIVE day volume — pass it as
                        # day_volume so the aggregator adds only the delta (never
                        # the whole day's volume per poll). The session gate keeps
                        # a stale replayed quote (whose exchange timestamp proves
                        # it is from a previous session) from becoming a candle.
                        candle_aggregator.process_tick(tkr, cp, 0, tick_ts=ts, day_volume=td.get("volume", 0))
                        _last_aggregator_feed_ts[tkr] = ts
            except Exception:
                pass
            await asyncio.sleep(2.0)
    bridge = _track_task(asyncio.create_task(_poller_aggregator_bridge()))
    bridge.add_done_callback(_log_task_error)

    # Periodic subscription consistency audit (every 60s) - ADR-011
    # Repairs missing subscriptions immediately (subscribe-only).
    async def _subscription_audit():
        while True:
            await asyncio.sleep(60)
            try:
                if viewed_ticker_mgr:
                    viewed_ticker_mgr.audit_and_repair()
            except Exception as e:
                print(f"[SubscriptionAudit] Error: {e}")
    audit_task = _track_task(asyncio.create_task(_subscription_audit()))
    audit_task.add_done_callback(_log_task_error)

    # Periodic sync of yfinance inactive symbols to DB (every 5 minutes)
    # ── Universe sync: keep stock_metadata in step with the broker master ──────
    # New listings (IPOs), renames and delistings. Insert-only, and deactivation is
    # gated on a complete master download, so a bad night can never wipe the
    # universe. Runs shortly after startup and then daily at 08:00 IST (before the
    # open) -- deliberately not at 19:00/18:30 where the prefill and daily sync
    # already compete for the box.
    async def _universe_sync_loop():
        await asyncio.sleep(180)
        try:
            # Startup run: reconcile against the cache we already hold, but do NOT
            # download the 38 MB master here -- startup is exactly where this box has
            # been OOM-killed before. The nightly run refreshes it.
            await asyncio.to_thread(_sync_universe_once, False, 200, 0)
        except Exception as e:
            print(f"[UniverseSync] startup run error: {e}")
        while True:
            try:
                now_ist = database.get_ist_now()
                _hm = now_ist.hour * 60 + now_ist.minute
                if now_ist.weekday() < 5 and 480 <= _hm <= 630:
                    # 08:00-10:30 on a trading day: a company that debuts today is
                    # published by the broker this morning and must be in the universe
                    # BEFORE the 10:00 open, so poll (cheap HEAD inside) every 10 min.
                    await asyncio.sleep(600)
                else:
                    nxt = now_ist.replace(hour=8, minute=0, second=0, microsecond=0)
                    if now_ist >= nxt:
                        nxt = nxt + timedelta(days=1)
                    await asyncio.sleep(max(60, (nxt - now_ist).total_seconds()))
                await asyncio.to_thread(_sync_universe_once)
                # Backfill the historical sector gap a slice at a time (~3,000 rows
                # had none); bounded so it cannot dominate a nightly run.
                try:
                    await asyncio.to_thread(_enrich_sectors_once, 600, 4)
                except Exception as _e:
                    print(f"[UniverseSync] nightly sector pass failed: {_e}")
            except asyncio.CancelledError:
                raise
            except Exception as e:
                print(f"[UniverseSync] loop error: {e}")
                await asyncio.sleep(600)
    us_task = _track_task(asyncio.create_task(_universe_sync_loop()))
    us_task.add_done_callback(_log_task_error)
    _dbr_task = _track_task(asyncio.create_task(_daily_bar_refresh_loop()))
    _dbr_task.add_done_callback(_log_task_error)

    async def _yfinance_inactive_sync():
        while True:
            await asyncio.sleep(300)
            try:
                start = time.time()
                synced = await asyncio.to_thread(_sync_yfinance_inactive_symbols)
                if synced:
                    elapsed_ms = round((time.time() - start) * 1000)
                    print(f"[YFSync] Synced {synced} inactive symbols to DB in {elapsed_ms}ms")
            except Exception as e:
                print(f"[YFSync] Error syncing inactive symbols: {e}")
    yf_sync_task = _track_task(asyncio.create_task(_yfinance_inactive_sync()))
    yf_sync_task.add_done_callback(_log_task_error)

    # ── Daily market-close sync: at ~18:30 IST, fetch today's daily candle for all active tickers ──
    async def _daily_market_close_sync():
        """After market close (~18:30 IST), ensure every watched ticker has today's daily candle."""
        import yfinance as yf, pandas as pd, math
        from sqlalchemy import text as sa_text

        while True:
            now_ist = database.get_ist_now()
            target_hour, target_min = 18, 30
            next_run = now_ist.replace(hour=target_hour, minute=target_min, second=0, microsecond=0)
            if now_ist >= next_run:
                next_run += timedelta(days=1)
            delay = (next_run - now_ist).total_seconds()
            print(f"[DailySync] Next sync at {next_run.time()} IST (in {delay/3600:.1f}h)")
            await asyncio.sleep(delay)

            # Time to sync - skip weekends and holidays
            sync_now = database.get_ist_now()
            if sync_now.weekday() >= 5:
                print(f"[DailySync] Weekend, skipping")
                continue
            with _holidays_lock:
                if sync_now.date() in NSE_HOLIDAYS:
                    print(f"[DailySync] Holiday, skipping")
                    continue

            print(f"[DailySync] Starting daily sync...")
            # Cheap DB-only pass first: derive any missing 1D from stored 5m.
            try:
                await asyncio.to_thread(_backfill_daily_from_5m)
            except Exception as e:
                print(f"[DailySync] 5m pass error: {e}")
            # Then RE-derive the sessions we hold a complete 5m series for: the
            # provider BACKFILL above can disagree with our own ticks, and the
            # early 5m pass missed the closing bars (see _reconcile_daily_from_5m).
            try:
                await asyncio.to_thread(_reconcile_daily_from_5m)
            except Exception as e:
                print(f"[DailySync] reconcile error: {e}")
            db_sync = SessionLocal()
            try:
                rows = db_sync.execute(
                    sa_text("SELECT DISTINCT ticker FROM candles WHERE timeframe='1D'")
                ).fetchall()
                watched = {r[0] for r in rows}
                today = sync_now.date()

                # Check which watched tickers already have today's candle in candles(1D)
                today_start = datetime.combine(today, datetime.min.time())
                today_end = today_start + timedelta(days=1)
                existing = db_sync.execute(
                    sa_text("SELECT DISTINCT ticker FROM candles WHERE timeframe='1D' AND timestamp >= :s AND timestamp < :e"),
                    {"s": today_start, "e": today_end}
                ).fetchall()
                have_today = {r[0] for r in existing}
                missing = sorted(watched - have_today)

                # Bound the network work per run so the job always completes and
                # cannot exhaust the process thread limit (previously it fetched
                # ~7,800 tickers in one pass and died with "can't start new thread").
                _NET_CAP = 1200
                if len(missing) > _NET_CAP:
                    print(f"[DailySync] Capping network fetch to {_NET_CAP} of {len(missing)} missing")
                    missing = missing[:_NET_CAP]

                if not missing:
                    print(f"[DailySync] All {len(watched)} watched tickers already have today's candle")
                    continue

                # Filter out known-failed/invalid tickers
                filtered = []
                skipped = 0
                for tkr in missing:
                    if _is_yfinance_failed(tkr):
                        skipped += 1
                        continue
                    is_valid, _ = yf_downloader.validate_symbol(tkr)
                    if not is_valid:
                        _mark_yfinance_failed(tkr)
                        skipped += 1
                        continue
                    filtered.append(tkr)
                missing = filtered
                if skipped:
                    print(f"[DailySync] Skipped {skipped} failed tickers, fetching {len(missing)}...")
                if not missing:
                    print(f"[DailySync] All tickers already have today's candle (after filtering)")
                    continue
                print(f"[DailySync] Fetching today's candle for {len(missing)} tickers...")
                loop = asyncio.get_event_loop()
                def _run_sync(missing_list, today_date):
                    local_db = SessionLocal()
                    o, f = 0, 0
                    try:
                        for tkr in missing_list:
                            try:
                                df = _yf_bg_download(_yfinance_ticker(tkr), period='5d', interval='1d', timeout=8)
                                if df is not None and not df.empty:
                                    if isinstance(df.columns, pd.MultiIndex):
                                        df.columns = df.columns.get_level_values(0)
                                    last_row = df.iloc[-1]
                                    ts = last_row.name
                                    if hasattr(ts, 'to_pydatetime'):
                                        ts = ts.to_pydatetime()
                                    ts_naive = ts.replace(tzinfo=None) if ts.tzinfo else ts
                                    if ts_naive.date() == today_date:
                                        o_val = float(last_row.get('Open', 0) or 0)
                                        h_val = float(last_row.get('High', 0) or 0)
                                        l_val = float(last_row.get('Low', 0) or 0)
                                        c_val = float(last_row.get('Close', 0) or 0)
                                        v_val = int(last_row.get('Volume', 0) or 0)
                                        if o_val > 0 and h_val > 0 and l_val > 0 and c_val > 0:
                                            h_val = max(o_val, h_val, c_val); l_val = min(o_val, l_val, c_val)
                                            local_db.execute(sa_text("""
                                                INSERT INTO candles (ticker, timeframe, timestamp, open, high, low, close, volume, is_completed, data_source, is_backfilled)
                                                VALUES (:t, '1D', :ts, :o, :h, :l, :c, :v, true, 'YFINANCE', false)
                                                ON CONFLICT ON CONSTRAINT uix_candle_key DO NOTHING
                                            """), {"t": tkr, "ts": ts_naive, "o": o_val, "h": h_val, "l": l_val, "c": c_val, "v": v_val})
                                            local_db.commit()
                                            o += 1
                                            continue
                                    _mark_yfinance_failed(tkr)
                                    f += 1
                                else:
                                    _mark_yfinance_failed(tkr)
                                    f += 1
                            except Exception:
                                _mark_yfinance_failed(tkr)
                                f += 1
                            time.sleep(0.3)
                    finally:
                        local_db.close()
                    return o, f
                ok, fail = await loop.run_in_executor(_bg_executor(), _run_sync, missing, today)
                print(f"[DailySync] Done: {ok} added, {fail} skipped/failed")
            except Exception as e:
                print(f"[DailySync] Error: {e}")
            finally:
                db_sync.close()
    daily_sync = _track_task(asyncio.create_task(_daily_market_close_sync()))
    daily_sync.add_done_callback(_log_task_error)

    idx_daily = _track_task(asyncio.create_task(_index_daily_backfill_loop()))
    gap_sweep = _track_task(asyncio.create_task(_intraday_gap_sweep_loop()))
    job_worker = _track_task(asyncio.create_task(_backfill_job_worker()))
    idx_daily.add_done_callback(_log_task_error)

    # NOTE (Phase 15A audit): a second, independent nightly 1D→1W/1W→1M
    # compression job used to live here (`_retention_compress`, 19:30 IST,
    # raw unbounded INSERT...SELECT...GROUP BY over the whole candles table,
    # run directly on the event loop with no asyncio.to_thread offload).
    # Removed: RetentionService's Chain B (config/retention_policy.py,
    # after_days=730/1825) already performs the exact same 1D→1W and 1W→1M
    # conversion via `_retention_scheduler` below, through the properly
    # engineered engine (keyset-paginated batches, checksum-verified atomic
    # downgrade, asyncio.to_thread-offloaded). Two independent code paths
    # writing the same rows was wasted nightly full-table-scan work and an
    # unnecessary event-loop stall risk with zero functional benefit — this
    # one was the strictly worse of the two, not the one actually relied on.

    # ── Pre-warm yfinance cache at market open ──
    async def _yfinance_prewarm():
        """At ~09:00 IST (or on startup if market about to open / already open),
        pre-fill the in-memory yfinance cache for all watched tickers.
        This ensures chart loads are instant for the first viewer of the day.
        Only runs once per day — never repeats mid-session."""
        from database import SessionLocal
        from sqlalchemy import text as sa_text
        last_run_date = None
        await asyncio.sleep(10)  # let other startup tasks finish
        while True:
            now_ist = database.get_ist_now()
            # Skip if already ran today
            if last_run_date == now_ist.date():
                await asyncio.sleep(3600)
                continue
            target_hour, target_min = 9, 0
            next_run = now_ist.replace(hour=target_hour, minute=target_min, second=0, microsecond=0)
            if now_ist >= next_run:
                next_run += timedelta(days=1)
            delay = (next_run - now_ist).total_seconds()
            # On startup, if market is open or about to open, run immediately
            if now_ist.weekday() < 5:
                market_open = now_ist.replace(hour=9, minute=15, second=0, microsecond=0)
                market_close = now_ist.replace(hour=15, minute=30, second=0, microsecond=0)
                if market_open <= now_ist <= market_close:
                    print(f"[PreWarm] Market is open, starting pre-warm immediately")
                elif market_open - now_ist <= timedelta(hours=1) and now_ist < market_open:
                    print(f"[PreWarm] Market opening in {(market_open - now_ist).seconds//60}min, starting pre-warm")
                else:
                    print(f"[PreWarm] Next pre-warm at {next_run.time()} IST (in {delay/3600:.1f}h)")
                    await asyncio.sleep(delay)
                    continue
            else:
                await asyncio.sleep(delay)
                continue

            # Skip weekends/holidays
            sync_now = database.get_ist_now()
            if sync_now.weekday() >= 5:
                last_run_date = sync_now.date()
                await asyncio.sleep(3600)
                continue
            with _holidays_lock:
                if sync_now.date() in NSE_HOLIDAYS:
                    print(f"[PreWarm] Holiday, skipping")
                    last_run_date = sync_now.date()
                    await asyncio.sleep(3600)
                    continue

            print(f"[PreWarm] Starting pre-warm for core dashboard tickers...")
            db_pw = SessionLocal()
            try:
                watched_tickers = [
                    "NIFTY", "SENSEX", "BANKNIFTY", "FINNIFTY", "MIDCAP", "SMALLCAP",
                    "RELIANCE", "TCS", "HDFCBANK", "INFY", "ICICIBANK", "SBIN",
                    "BHARTIARTL", "ITC", "LT", "HINDUNILVR", "BAJFINANCE", "MARUTI",
                    "AXISBANK", "KOTAKBANK", "TITAN"
                ]

                import concurrent.futures
                def _pw_worker(tkr):
                    try:
                        _fetch_yfinance_intraday(None, tkr, "5m", use_bg_semaphore=True)
                    except Exception:
                        pass

                loop = asyncio.get_event_loop()
                _PREWARM_CHUNK = 10
                for i in range(0, len(watched_tickers), _PREWARM_CHUNK):
                    chunk = watched_tickers[i:i + _PREWARM_CHUNK]
                    def _run_chunk_pw(_chunk=chunk):
                        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
                            return list(pool.map(_pw_worker, _chunk))
                    await loop.run_in_executor(_bg_executor(), _run_chunk_pw)
                    if i + _PREWARM_CHUNK < len(watched_tickers):
                        await asyncio.sleep(0.5)
                last_run_date = sync_now.date()
                print(f"[PreWarm] Completed for {len(watched_tickers)} tickers")
            except Exception as e:
                print(f"[PreWarm] Error: {e}")
                await asyncio.sleep(60)
            finally:
                db_pw.close()

    prewarm_task = _track_task(asyncio.create_task(_yfinance_prewarm()))
    prewarm_task.add_done_callback(_log_task_error)

    # ── Startup: pre-populate yfinance failure cache for tickers with no recent data ──
    async def _prepopulate_failure_cache():
        await asyncio.sleep(5)
        try:
            from database import SessionLocal
            from sqlalchemy import text as sa_text
            db_fc = SessionLocal()
            try:
                cutoff = database.get_ist_now() - timedelta(days=45)

                # In a worker thread: this scan takes up to a minute against the
                # remote DB and, run inline, froze every request for that long
                # (2026-12-14: 59 s event-loop stall on each restart).
                def _scan():
                    return db_fc.execute(sa_text(
                        "SELECT DISTINCT ticker FROM stock_metadata WHERE ticker NOT IN "
                        "(SELECT DISTINCT ticker FROM candles WHERE timeframe='5m' AND timestamp >= :cutoff)",
                    ), {"cutoff": cutoff}).fetchall()

                rows = await asyncio.to_thread(_scan)
                stale = [r[0] for r in rows]
                for t in stale:
                    yf_downloader._mark_failed(t, YFErrorClass.NOT_FOUND)
                if stale:
                    print(f"[Startup] Pre-marked {len(stale)} tickers as inactive (no unified 5m candles in 45 days)")
            finally:
                db_fc.close()
        except Exception as e:
            print(f"[Startup] Failure cache pre-population error: {e}")
    _track_task(asyncio.create_task(_prepopulate_failure_cache()))

    # ── Startup: Prewarm market news from ScanX Google News RSS on boot ──
    async def _news_prewarm():
        await asyncio.sleep(2)
        try:
            print("[News Prewarm] Pre-fetching market news from ScanX on boot...")
            await news_search("market", limit=20)
            print("[News Prewarm] Market news pre-warmed successfully")
        except Exception as e:
            print(f"[News Prewarm] Error pre-warming news: {e}")
    _track_task(asyncio.create_task(_news_prewarm()))

    # ── Retention scheduler: run-once per NSE trading day, market-closed only ──
    def _retention_due_today() -> bool:
        """True when today is an NSE trading day AND today's retention cycle
        has not yet completed (fewer than all configured policy tiers —
        currently 6, spanning both the intraday and daily+ chains —
        terminal today). Tier count is read from the live policy below,
        not hardcoded, so this stays correct as rules are added/removed."""
        from database import SessionLocal
        from sqlalchemy import text as sa_text
        from exchange_calendar import nse_calendar
        from config import load_retention_policy

        today_ist = get_ist_now().date()       # NSE calendar decision
        if not nse_calendar.is_trading_day(today_ist):  # weekends/holidays -> never due
            return False

        today_local = database.get_ist_now().date()     # same basis as job start_time (engine uses datetime.now())
        start_dt = datetime.combine(today_local, datetime.min.time())
        end_dt = start_dt + timedelta(days=1)
        from retention_service import retention_job_type
        tiers = [retention_job_type(r["source_tf"], r["target_tf"], r.get("job_name"))
                 for r in load_retention_policy()["retention_policy"]]
        with SessionLocal() as db:
            done = db.execute(
                sa_text("SELECT COUNT(*) FROM retention_jobs "
                        "WHERE start_time >= :start_dt AND start_time < :end_dt "
                        "AND status IN ('COMPLETED','SKIPPED','PARTIAL') "
                        "AND job_type IN :tiers"),
                {"start_dt": start_dt, "end_dt": end_dt, "tiers": tuple(tiers)},
            ).scalar()
        return (done or 0) < len(tiers)

    _retention_cycle_running = False

    async def _retention_scheduler():
        """Poll loop: run the cycle ONCE per trading day, only while NSE closed.
        Idempotent across restarts (job journal in retention_jobs)."""
        nonlocal _retention_cycle_running
        while True:
            await asyncio.sleep(60)          # cheap poll (one lightweight query when idle)
            try:
                if _retention_cycle_running:
                    continue
                from aggregator import is_market_hour
                now = database.get_ist_now()
                if is_market_hour(now):
                    continue                 # never run while market open / close grace
                if not _retention_due_today():
                    await asyncio.sleep(300) # already completed today, rest for 5 minutes
                    continue                 # not a trading day, or already done today
                if _retention_service is not None:
                    print(f"[Retention] Due at {now.isoformat()} IST -> running cycle")
                    _retention_cycle_running = True
                    try:
                        await asyncio.to_thread(_retention_service.run_cycle)
                    finally:
                        _retention_cycle_running = False
                else:
                    print("[Retention] Service not initialized, skipping")
            except Exception as e:
                print(f"[Retention] Scheduler check failed: {e}")

    # EVENT-LOOP-LAG-INVESTIGATION-ONLY test control: unset (the default) is
    # exactly today's production behavior. Set only via docker-compose
    # environment overrides in the isolated local experiments for the
    # residual root-cause isolation phase -- never in real deployment config.
    if os.getenv("ELL_DISABLE_RETENTION") != "1":
        retention_task = _track_task(asyncio.create_task(_retention_scheduler()))
        retention_task.add_done_callback(_log_task_error)
    else:
        print("[ELLInvestigation] Retention scheduler disabled via ELL_DISABLE_RETENTION")

    # ── Daily pre-fill: ensure ALL 5,543 tickers have daily intraday_candles_5min ──
    async def _daily_prefill_all():
        """Run daily at 19:00 IST after market close. Fetches 1D candles from yfinance for tickers missing today's candle."""
        from database import SessionLocal
        from sqlalchemy import text as sa_text
        last_run_date = None
        while True:
            now_ist = database.get_ist_now()
            # Only run once per day, after market close at 19:00 IST
            target_hour, target_min = 19, 0
            next_run = now_ist.replace(hour=target_hour, minute=target_min, second=0, microsecond=0)
            if now_ist >= next_run:
                next_run += timedelta(days=1)
            delay = (next_run - now_ist).total_seconds()
            await asyncio.sleep(delay)
            # Skip if already ran today
            today = database.get_ist_now().date()
            if last_run_date == today:
                await asyncio.sleep(3600)
                continue

            print(f"[DailyPreFill] Checking all tickers for daily intraday_candles_5min...")
            # Cheap DB-only pass first: derive any missing 1D from stored 5m so the
            # expensive network fetch below only handles tickers with no 5m data.
            try:
                await asyncio.to_thread(_backfill_daily_from_5m)
            except Exception as e:
                print(f"[DailyPreFill] 5m pass error: {e}")
            # Same reconciliation as the 18:30 sync: prefer our own complete 5m
            # series over provider BACKFILL rows that contradict it.
            try:
                await asyncio.to_thread(_reconcile_daily_from_5m)
            except Exception as e:
                print(f"[DailyPreFill] reconcile error: {e}")
            _prefill_state["running"] = True
            _prefill_started_ts = time.time()
            _prefill_state["last_started_at"] = database.get_ist_now().isoformat()
            db_df = SessionLocal()
            try:
                before = time.time()
                # Get all tickers
                all_tickers = [r[0] for r in db_df.execute(
                    sa_text("SELECT ticker FROM stock_metadata")
                ).fetchall()]
                def _get_target_trading_day_bg(now_dt):
                    d = now_dt.date()
                    if d.weekday() < 5 and d not in NSE_HOLIDAYS and (now_dt.hour, now_dt.minute) >= (15, 30):
                        return d
                    cur = d - timedelta(days=1)
                    while cur.weekday() >= 5 or cur in NSE_HOLIDAYS:
                        cur -= timedelta(days=1)
                    return cur

                target_trading_day = _get_target_trading_day_bg(now_ist)
                t_start = datetime.combine(target_trading_day, datetime.min.time())
                t_end = t_start + timedelta(days=1)
                have_target = {r[0] for r in db_df.execute(
                    sa_text("""
                        SELECT DISTINCT ticker FROM candles
                        WHERE timeframe='1D' AND timestamp >= :s AND timestamp < :e AND close > 0 AND open > 0
                    """),
                    {"s": t_start, "e": t_end}
                ).fetchall()}
                missing = [t for t in all_tickers if t not in have_target]
                if not missing:
                    print(f"[DailyPreFill] All {len(all_tickers)} tickers already have daily candle up to {target_trading_day}")
                    last_run_date = today
                    continue
                # Filter out known-failed tickers (delisted/invalid) to avoid slow timeouts
                filtered = []
                skipped_failed = 0
                for t in missing:
                    if _is_yfinance_failed(t):
                        skipped_failed += 1
                        continue
                    is_valid, _ = yf_downloader.validate_symbol(t)
                    if not is_valid:
                        _mark_yfinance_failed(t)
                        skipped_failed += 1
                        continue
                    filtered.append(t)
                missing = filtered
                # Bound the network work per run so the job always completes and
                # cannot exhaust the process thread limit (previously it fetched
                # ~7,800 tickers and died with "can't start new thread"). The
                # remaining backlog is picked up on subsequent days.
                _NET_CAP = 1200
                if len(missing) > _NET_CAP:
                    print(f"[DailyPreFill] Capping network fetch to {_NET_CAP} of {len(missing)} missing")
                    missing = missing[:_NET_CAP]
                if skipped_failed:
                    print(f"[DailyPreFill] Skipped {skipped_failed} known-failed tickers, fetching {len(missing)} up to {target_trading_day}...")
                else:
                    print(f"[DailyPreFill] Fetching daily candles for {len(missing)} tickers up to {target_trading_day}...")
                if not missing:
                    last_run_date = today
                    continue
                import concurrent.futures, yfinance as yf, pandas as pd
                def _fetch_daily(tkr):
                    # Fetch 1 year so any gap (e.g. backend offline for days/weeks)
                    # is backfilled in one shot, not just today's candle.
                    local_db = None
                    try:
                        df = _yf_bg_download(_yfinance_ticker(tkr), period="1y", interval="1d", timeout=12)
                        rows = _yf_daily_df_to_candle_rows(df, tkr)
                        # Fallback to AngelOne if yfinance didn't return rows up to target_trading_day
                        has_target = any(r["ts"].date() == target_trading_day for r in rows)
                        if not has_target:
                            try:
                                if not historical_service.is_logged_in:
                                    historical_service.login()
                                if historical_service.is_logged_in:
                                    angel_candles = historical_service.get_historical_candles(
                                        ticker=tkr, interval='ONE_DAY',
                                        from_date=target_trading_day - timedelta(days=30),
                                        to_date=target_trading_day
                                    )
                                    if angel_candles:
                                        for ac in angel_candles:
                                            ts_raw = ac.get('timestamp')
                                            if isinstance(ts_raw, datetime):
                                                ts_naive = ts_raw.replace(tzinfo=None)
                                                o = float(ac.get('open', 0) or 0)
                                                h = float(ac.get('high', 0) or 0)
                                                l = float(ac.get('low', 0) or 0)
                                                c = float(ac.get('close', 0) or 0)
                                                v = int(ac.get('volume', 0) or 0)
                                                if o > 0 and c > 0:
                                                    rows.append({"t": tkr, "ts": datetime(ts_naive.year, ts_naive.month, ts_naive.day, 0, 0, 0),
                                                                 "o": o, "h": max(o, h, c), "l": min(o, l, c),
                                                                 "c": c, "v": v, "src": "ANGELONE"})
                            except Exception:
                                pass

                        if rows:
                            local_db = SessionLocal()
                            for p in rows:
                                local_db.execute(sa_text("""
                                    INSERT INTO candles (ticker, timeframe, timestamp, open, high, low, close, volume, is_completed, data_source, is_backfilled)
                                    VALUES (:t, '1D', :ts, :o, :h, :l, :c, :v, true, :src, false)
                                    ON CONFLICT ON CONSTRAINT uix_candle_key DO UPDATE
                                    SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low, close = EXCLUDED.close, volume = EXCLUDED.volume, is_completed = true, data_source = EXCLUDED.data_source
                                """), p)
                            local_db.commit()
                            return True
                        _mark_yfinance_failed(tkr)
                        return False
                    except Exception:
                        _mark_yfinance_failed(tkr)
                        if local_db is not None:
                            local_db.rollback()
                        return False
                    finally:
                        if local_db is not None:
                            local_db.close()
                # Chunked instead of one giant pool.map(): with thousands of tickers this
                # can run for 20-30+ minutes, and the 3 worker threads (JSON parsing,
                # df.iterrows(), dict construction) compete with the asyncio event loop
                # for the GIL the whole time. `await asyncio.sleep()` between chunks is a
                # genuine yield point so pending HTTP/WS requests get scheduled — same
                # tickers, same worker count, same per-ticker logic, just batched.
                loop = asyncio.get_event_loop()
                _PREFILL_CHUNK = 10
                # One reused pool for the whole run instead of a new
                # ThreadPoolExecutor per chunk -- creating thousands of short-lived
                # 3-thread pools was what exhausted the process thread limit.
                _prefill_pool = concurrent.futures.ThreadPoolExecutor(max_workers=3, thread_name_prefix="prefill")
                results = []
                try:
                    for i in range(0, len(missing), _PREFILL_CHUNK):
                        chunk = missing[i:i + _PREFILL_CHUNK]
                        def _run_chunk(_chunk=chunk):
                            return list(_prefill_pool.map(_fetch_daily, _chunk))
                        results.extend(await loop.run_in_executor(_bg_executor(), _run_chunk))
                        if i + _PREFILL_CHUNK < len(missing):
                            await asyncio.sleep(0.5)
                finally:
                    _prefill_pool.shutdown(wait=False)
                ok = sum(1 for r in results if r)
                fail = len(missing) - ok
                # Sync stock_metadata base_price with latest 1D close prices.
                # EVENT-LOOP-LAG fix (root cause #2): this query does a
                # parallel sequential scan + external disk sort over the
                # whole `candles` table (measured ~3s locally, worse in
                # production) -- moved off the event loop via
                # asyncio.to_thread, using its own fresh session (never
                # db_df, which stays owned by this coroutine/thread).
                try:
                    base_price_ms = await asyncio.to_thread(_sync_daily_base_price)
                    print(f"[DailyPreFill] base_price sync completed in {base_price_ms}ms")
                    global _all_stocks_cache_ts
                    # Mark STALE rather than empty: with stale-while-revalidate the next
                    # request keeps serving the previous list and one background thread
                    # rebuilds it, so no visitor waits for the rebuild.
                    _all_stocks_cache_ts = 0
                except Exception as _sync_err:
                    print(f"[DailyPreFill] base_price sync error: {_sync_err}")

                last_run_date = today
                elapsed = time.time() - before
                print(f"[DailyPreFill] Done: {ok} added, {fail} failed in {elapsed:.1f}s")
                _prefill_state["last_run_ok"] = True
            except Exception as e:
                print(f"[DailyPreFill] Error: {e}")
                _prefill_state["last_run_ok"] = False
            finally:
                db_df.close()
                _prefill_state["running"] = False
                _prefill_state["last_completed_at"] = database.get_ist_now().isoformat()
                _prefill_state["last_duration_sec"] = round(time.time() - _prefill_started_ts, 1)
    # EVENT-LOOP-LAG-INVESTIGATION-ONLY test control (see ELL_DISABLE_RETENTION above).
    if os.getenv("ELL_DISABLE_DAILY_PREFILL") != "1":
        prefill_task = _track_task(asyncio.create_task(_daily_prefill_all()))
        prefill_task.add_done_callback(_log_task_error)
    else:
        print("[ELLInvestigation] Daily 1D prefill disabled via ELL_DISABLE_DAILY_PREFILL")

    # ── 5m intraday prefill: fill missed candles once per market close ──────────
    # Runs at/after 16:30 IST each NSE trading day (1 hour after close grace).
    # Idempotent via ON CONFLICT ON CONSTRAINT uix_candle_key DO NOTHING so a
    # restart mid-run safely re-runs without duplicating any existing row.
    async def _intraday_prefill_scheduler():
        while True:
            await asyncio.sleep(60)
            try:
                from aggregator import is_market_hour
                from intraday_prefill import prefill_due_today, run_prefill_session
                now = database.get_ist_now()
                if is_market_hour(now):
                    continue  # never run during market hours or close grace
                # Wait until 16:30 IST before the first daily run
                if now.hour < 16 or (now.hour == 16 and now.minute < 30):
                    continue
                if not prefill_due_today():
                    continue
                session_date = now.date()
                print(f"[IntradayPrefill] Due at {now.isoformat()} -> running {session_date}")
                await _run_in_bg(run_prefill_session, session_date)
            except Exception as _e:
                print(f"[IntradayPrefill] Scheduler error: {_e}")

    # EVENT-LOOP-LAG-INVESTIGATION-ONLY test control (see ELL_DISABLE_RETENTION above).
    if os.getenv("ELL_DISABLE_INTRADAY_PREFILL") != "1":
        intraday_prefill_task = _track_task(asyncio.create_task(_intraday_prefill_scheduler()))
        intraday_prefill_task.add_done_callback(_log_task_error)
    else:
        print("[ELLInvestigation] 5m intraday prefill scheduler disabled via ELL_DISABLE_INTRADAY_PREFILL")

    # ── Startup recovery pipeline (runs once per boot, fully in background) ──────
    # Step 1 — Phantom cleanup:   delete any 15:30 IST candles (snap bug artifact)
    # Step 2 — Historical backfill: fill the Jul 6 → (today-7d) gap if >100 tickers
    #           are still missing 5m data (skips automatically once complete)
    # Step 3 — 7-day catchup:     fill any trading days missed during recent downtime
    async def _intraday_prefill_catchup():
        # EVENT-LOOP-LAG fix (Category B, startup GIL contention): this used
        # to sleep the same 30s as _daily_prefill_all above, so both jobs'
        # first (heaviest) run started at the exact same moment -- two
        # CPU-bound background threads (yfinance/pandas parsing here,
        # df.iterrows()-turned-itertuples() there) landing simultaneously
        # was a concrete, deterministic contributor to the measured startup
        # event-loop stalls. 75s keeps this comfortably clear of both that
        # 30s anchor and _dashboard_index_backfill's existing 120s one below,
        # while still running well within the same "settle after startup"
        # window the original 30s comment intended -- AngelOne login/
        # instrument load is long since done by 75s.
        await asyncio.sleep(75)   # let AngelOne login and instrument load settle; staggered off _daily_prefill_all's 30s start
        try:
            from intraday_prefill import (
                cleanup_phantom_slot_candles,
                needs_historical_backfill,
                run_historical_backfill,
                catchup_missed_sessions,
            )
            # Step 1: fast — delete phantom 15:30 candles (idempotent)
            await asyncio.to_thread(cleanup_phantom_slot_candles)
            # Steps 2 and 3 are HISTORICAL PREFILLS: thousands of provider calls and
            # heavy DB writes. On this 1 vCPU box they starve user-facing queries --
            # measured 2026-11-03: a deploy-restart at 19:33 started a 3,481-ticker
            # catchup and /api/screener answered 504 for minutes, while the app was
            # actually serving that same request in 0.1 s. They are repairs, so they
            # run only in the night window (23:00-06:00 IST); the nightly scheduler
            # covers the day.
            _now_ist = database.get_ist_now()
            _night = (_now_ist.hour >= 23 or _now_ist.hour < 6)
            if is_market_open_now() or not _night:
                print("[IntradayPrefill] deferring startup recovery (historical "
                      "backfill + catchup): market open, or outside the night window "
                      "23:00-06:00 IST, so user requests own the box.")
                return
            # Step 2: heavy — fill the Jul-Aug ingestion gap (skips if already done)
            if await asyncio.to_thread(needs_historical_backfill):
                await asyncio.to_thread(run_historical_backfill)
            # Step 3: fill any days missed during recent downtime (last 7 trading days)
            await asyncio.to_thread(catchup_missed_sessions, 7)
        except Exception as _e:
            print(f"[IntradayPrefill] Startup recovery error: {_e}")

    # EVENT-LOOP-LAG-INVESTIGATION-ONLY test control -- same flag as the
    # scheduler above; the matrix in the residual-lag investigation treats
    # "5m intraday prefill/catchup" as one combined workload.
    if os.getenv("ELL_DISABLE_INTRADAY_PREFILL") != "1":
        catchup_task = _track_task(asyncio.create_task(_intraday_prefill_catchup()))
        catchup_task.add_done_callback(_log_task_error)
    else:
        print("[ELLInvestigation] 5m intraday prefill catchup disabled via ELL_DISABLE_INTRADAY_PREFILL")

    # ── Dashboard index intraday backfill ─────────────────────────────────────
    # NIFTY/SENSEX/BANKNIFTY/FINNIFTY are indices not in stock_metadata, so
    # catchup_missed_sessions skips them. Runs at 120s — after the startup
    # catchup's initial AngelOne burst settles — to avoid rate-limit conflicts.
    # Uses run_prefill_session which has proper rate-gating between API calls.
    async def _dashboard_index_backfill():
        await asyncio.sleep(120)
        from intraday_prefill import _fetch_candles, _insert_candles, _rate_gate
        from historical_service import HistoricalDataService, _looks_rate_limited
        import database as _db_mod
        from exchange_calendar import nse_calendar
        DASHBOARD_INDICES = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'FINNIFTY', 'MIDCAP', 'SMALLCAP']
        _now = _db_mod.get_ist_now()

        def _do_index_backfill():
            svc = HistoricalDataService()
            if not svc.login():
                print("[DashboardIdx] AngelOne login failed, skipping")
                return
            # Fill the last 7 calendar days' worth of trading sessions
            for _days_back in range(7, 0, -1):
                _d = (_now - timedelta(days=_days_back)).date()
                if not nse_calendar.is_trading_day(_d):
                    continue
                for _idx in DASHBOARD_INDICES:
                    try:
                        _rate_gate()
                        candles = _fetch_candles(svc, _idx, _d)
                        if candles:
                            ins, ex = _insert_candles(_idx, candles)
                            if ins:
                                print(f"[DashboardIdx] {_idx} {_d}: +{ins} candles")
                    except Exception as _e:
                        print(f"[DashboardIdx] {_idx} {_d} error: {_e}")
                        if _looks_rate_limited(_e):
                            # The account-wide cooldown is already pausing every
                            # caller; walking the remaining days/indices now just
                            # burns the quota and keeps the account throttled, which
                            # is what starved the user-facing repair. Stop the batch.
                            print("[DashboardIdx] rate limited - stopping this batch")
                            return

        try:
            await asyncio.to_thread(_do_index_backfill)
            print("[DashboardIdx] Dashboard index backfill complete")
        except Exception as _e:
            print(f"[DashboardIdx] Backfill failed: {_e}")

    # EVENT-LOOP-LAG-INVESTIGATION-ONLY test control: dashboard-index
    # backfill isn't one of the 3 named workloads in the isolation matrix
    # (daily prefill / intraday prefill / retention) -- disabled alongside
    # PricePoller/CriticalIndexPoller below via the same flag so those
    # experiments cleanly isolate just the 3 named jobs.
    if os.getenv("ELL_DISABLE_OTHER_BG") != "1":
        idx_task = _track_task(asyncio.create_task(_dashboard_index_backfill()))
        idx_task.add_done_callback(_log_task_error)
    else:
        print("[ELLInvestigation] Dashboard index backfill disabled via ELL_DISABLE_OTHER_BG")

    # ── 1W / 1M tier backfill ─────────────────────────────────────────────────
    # Phase 2F: Controlled, resumable closed-market batch worker.
    # Runs 180s after boot, performs fast Phase 1 SQL aggregation once, then
    # processes missing 1W/1M tickers in small batches (5 tickers) during
    # market-closed hours only. Pauses when market is open or approaching open.
    _wm_backfill_running = False
    async def _weekly_monthly_backfill():
        nonlocal _wm_backfill_running
        if _wm_backfill_running:
            return
        _wm_backfill_running = True
        try:
            await asyncio.sleep(180)
            from backfill_weekly_monthly import (
                run_controlled_closed_backfill_batch,
                is_market_open_or_opening_soon,
                phase1_migrate_stock_data,
            )
            # Run Phase 1 SQL aggregation once at boot (fast, idempotent)
            try:
                await asyncio.to_thread(phase1_migrate_stock_data)
            except Exception as _p1e:
                print(f"[1W/1M Backfill] Phase 1 initial migration error: {_p1e}")

            print("[1W/1M Backfill] Background worker loop started — controlled closed-market mode")

            while True:
                try:
                    if is_market_open_or_opening_soon():
                        # Market open or opening soon: pause to protect CPU, DB, and network
                        await asyncio.sleep(900)
                        continue

                    res = await _run_in_bg(run_controlled_closed_backfill_batch, 5)
                    if res.get("status") == "complete":
                        # All tickers evaluated or covered — sleep 1 hour
                        print(f"[1W/1M Backfill] {res.get('message', 'Backfill complete')}. Sleeping 1 hour.")
                        await asyncio.sleep(3600)
                    elif res.get("status") == "paused_market_hours":
                        await asyncio.sleep(900)
                    elif res.get("status") == "auth_failed":
                        # Confirmed dead AngelOne session: nothing in the batch
                        # could be fetched. Back off instead of re-running on the
                        # 60s cadence -- the existing _angel_auth_refresh task
                        # re-logs-in every 30 min.
                        _backoff = res.get("retry_after", 1800)
                        print(f"[1W/1M Backfill] Auth failure -- backing off {_backoff}s.")
                        await asyncio.sleep(_backoff)
                    else:
                        tf = res.get("timeframe", "")
                        proc = res.get("processed", 0)
                        rem = res.get("remaining", 0)
                        print(f"[1W/1M Backfill] Batch completed: {proc} tickers for {tf} ({rem} remaining in queue). Next batch in 60s.")
                        await asyncio.sleep(60)

                except asyncio.CancelledError:
                    print("[1W/1M Backfill] Worker cancelled.")
                    break
                except Exception as _be:
                    print(f"[1W/1M Backfill] Batch error: {_be}. Retrying in 120s.")
                    await asyncio.sleep(120)

        except asyncio.CancelledError:
            pass
        except Exception as _e:
            print(f"[1W/1M Backfill] Startup loop error: {_e}")
        finally:
            _wm_backfill_running = False

    wm_task = _track_task(asyncio.create_task(_weekly_monthly_backfill()))
    wm_task.add_done_callback(_log_task_error)

    # ── TP/SL Execution Engine ─────────────────────────────────────────────────
    # Polls all PENDING orders every 2 s during market hours (09:15–15:30 IST)
    # and closes positions when TP or SL trigger prices are hit.
    # Must start AFTER all other startup tasks so AngelOne WS + aggregator are live.
    from execution_engine import start_execution_engine
    engine_task = _track_task(asyncio.create_task(start_execution_engine()))
    engine_task.add_done_callback(_log_task_error)
    print("[Startup] TP/SL Execution Engine wired — monitoring PENDING orders every 2s")

# ── Phase 14: event-loop lag probe lifecycle ──
@app.on_event("startup")
async def start_event_loop_probe():
    global _event_loop_probe_task
    # Guard against duplicate tasks: if this ever fired twice (e.g. a test
    # harness re-running startup handlers) a live task would just be
    # replaced without being cancelled, leaking one -- check first.
    if _event_loop_probe_task is None or _event_loop_probe_task.done():
        _event_loop_probe_task = asyncio.create_task(_event_loop_lag_probe())
        print("[Monitor] Event loop lag probe started")


_shutdown_started = False  # idempotency guard -- see shutdown_flush() docstring


async def _close_all_client_websockets() -> int:
    """Send a real close frame (1001 'going away') to every open dashboard
    and user WebSocket instead of letting the process exit drop them
    silently -- frontends see a clean close and can reconnect immediately
    rather than waiting out their own read-timeout. Best-effort per
    connection: one stuck socket must never block closing the rest."""
    closed = 0
    for ws in list(manager.active_connections.values()):
        try:
            await asyncio.wait_for(ws.close(code=1001), timeout=2)
            closed += 1
        except Exception:
            pass
    for conns in list(user_ws_manager.active_connections.values()):
        for ws in list(conns):
            try:
                await asyncio.wait_for(ws.close(code=1001), timeout=2)
                closed += 1
            except Exception:
                pass
    return closed


@app.on_event("shutdown")
async def shutdown_flush():
    """Production-grade graceful shutdown (Batch 2 of the pre-AWS hardening
    pass). The previous version of this handler only knew about ONE
    background task (_event_loop_probe_task) out of ~22 spawned at startup,
    never closed client WebSocket connections, and never disposed the
    SQLAlchemy engine -- every restart was an uncoordinated teardown.

    Order matters and mirrors dependency direction (consumers before the
    resources they depend on):
      1. Cancel + await every tracked background task (retention, prefill,
         broadcast loops, etc.) so nothing new happens while the rest of
         shutdown proceeds.
      2. Stop the AngelOne broker feed -- no new ticks once we start
         tearing down candle state.
      3. Flush in-flight candle aggregation to DB (must happen before the
         engine is disposed in step 5).
      4. Close client-facing WebSocket connections with a real close frame.
      5. Dispose the SQLAlchemy engine, releasing every pooled connection.

    Idempotent (a second call is a no-op) and every phase is independently
    time-boxed so one stuck task/socket can't make shutdown hang past
    Gunicorn's graceful_timeout=30 (gunicorn.conf.py) -- worst case here is
    ~10s (tasks) + ~8s (websockets) plus the fixed steps, comfortably inside
    that budget.
    """
    global _shutdown_started
    if _shutdown_started:
        print("[Shutdown] Already shut down, ignoring duplicate shutdown event")
        return
    _shutdown_started = True

    user_ws_count = sum(len(c) for c in user_ws_manager.active_connections.values())
    print(f"[Shutdown] Starting graceful shutdown: {len(_background_tasks)} tracked background "
          f"task(s), {len(manager.active_connections)} dashboard WS, {user_ws_count} user WS")

    # 1. Cancel + await every tracked background task (bounded wait).
    pending = [t for t in _background_tasks if t is not None and not t.done()]
    for t in pending:
        t.cancel()
    if pending:
        try:
            await asyncio.wait_for(asyncio.gather(*pending, return_exceptions=True), timeout=10)
        except asyncio.TimeoutError:
            still_running = sum(1 for t in pending if not t.done())
            print(f"[Shutdown] {still_running} background task(s) did not stop within 10s -- proceeding anyway")

    # Event-loop lag probe (Phase 14) keeps its own handle/guard, unchanged.
    if _event_loop_probe_task is not None and not _event_loop_probe_task.done():
        _event_loop_probe_task.cancel()
        try:
            await _event_loop_probe_task
        except asyncio.CancelledError:
            pass
        print("[Monitor] Event loop lag probe stopped")

    # 2. Stop the AngelOne broker feed so no new ticks arrive mid-teardown.
    # SMOKE-01 fix: a real production smoke test caught two bugs here.
    # (a) SmartWebSocketV2 has no .close() method (confirmed via
    #     dir(SmartWebSocketV2) against the actual installed package -- the
    #     real method is close_connection()); the wrong name raised an
    #     AttributeError every time.
    # (b) that AttributeError was inside the SAME try as logout(), so the
    #     single except swallowed it and logout() never ran at all -- each
    #     step now gets its own try/except so one failing doesn't skip the
    #     other.
    try:
        if angelone_service.sws:
            angelone_service.sws.close_connection()
    except Exception as e:
        print(f"[Shutdown] AngelOne WS close failed (non-fatal): {e}")
    try:
        angelone_service.logout()
        print("[Shutdown] AngelOne session closed")
    except Exception as e:
        print(f"[Shutdown] AngelOne logout failed (non-fatal): {e}")

    # 3. Flush any in-flight candle aggregation before the engine goes away.
    print("[Shutdown] Flushing forming intraday_candles_5min...")
    try:
        candle_aggregator.flush_all_forming()
        print("[Shutdown] Flush complete")
    except Exception as e:
        print(f"[Shutdown] Candle flush failed: {e}")

    # 4. Close client-facing WebSocket connections with a real close frame.
    try:
        closed = await asyncio.wait_for(_close_all_client_websockets(), timeout=8)
        print(f"[Shutdown] Closed {closed} client WebSocket connection(s)")
    except asyncio.TimeoutError:
        print("[Shutdown] Closing client WebSockets timed out -- proceeding anyway")

    # 5. Dispose the SQLAlchemy engine -- releases every pooled connection.
    try:
        database.engine.dispose()
        print("[Shutdown] Database engine disposed")
    except Exception as e:
        print(f"[Shutdown] Engine dispose failed: {e}")

    print("[Shutdown] Graceful shutdown complete")

import atexit
atexit.register(lambda: candle_aggregator.flush_all_forming())

# ==================== NEW SERVICE INITIALIZATION ====================

_recovery_service = None
_retention_service = None
_chart_service = None
_validation_service = None


def init_recovery_service():
    global _recovery_service, _chart_service, _retention_service, _validation_service
    from database import SessionLocal
    _recovery_service = RecoveryService(
        db_session_factory=SessionLocal,
        historical_service=historical_service,
        yf_downloader=yf_downloader,
    )
    _retention_service = RetentionService(
        db_session_factory=SessionLocal,
        resample_svc=CandleResampler,
    )
    _chart_service = ChartService(
        live_mgr=live_timeframe_manager,
        cache=candle_cache,
        resample_svc=CandleResampler,
        db_session_factory=SessionLocal,
        candle_aggregator=candle_aggregator,
    )
    _validation_service = ValidationService(
        db_session_factory=SessionLocal,
        resample_svc=CandleResampler,
        exchange_calendar=nse_calendar,
    )
    candle_cache._live_mgr = live_timeframe_manager

    monitor.register("aggregator", lambda: monitor.get_aggregator_health(candle_aggregator))
    monitor.register("recovery", lambda: monitor.get_recovery_health(_recovery_service))
    monitor.register("timeframe_manager", lambda: monitor.get_timeframe_manager_health(live_timeframe_manager))
    monitor.register("cache", lambda: monitor.get_cache_health(candle_cache))
    monitor.register("retention", lambda: monitor.get_retention_health(_retention_service))
    monitor.register("event_bus", lambda: monitor.get_event_bus_health())
    monitor.register("exchange_calendar", lambda: {"status": "healthy"})


# ==================== MONITORING ENDPOINT ====================

@app.get("/api/monitoring/candle-system")
def get_candle_system_health(current_user: models.User = Depends(auth.require_admin)):
    """Health status for all candle system components."""
    return monitor.get_health()


# ==================== VALIDATION ENDPOINT ====================

@app.get("/api/validation/run")
def run_validation(ticker: str = Query(...), timeframe: str = Query("5m"),
                   db: Session = Depends(get_db),
                   current_user: models.User = Depends(auth.require_admin)):
    """Run all validation checks for a given ticker/timeframe."""
    from models import Candle
    clean = ticker.strip().upper().replace('.NS', '').replace('.BO', '')
    intraday_candles_5min = db.query(Candle).filter(
        Candle.ticker == clean,
        Candle.timeframe == timeframe,
        Candle.is_completed == True,
    ).order_by(Candle.timestamp.desc()).limit(500).all()
    candle_dicts = [{
        "timestamp": c.timestamp,
        "open": c.open, "high": c.high, "low": c.low,
        "close": c.close, "volume": c.volume,
        "time": int(c.timestamp.timestamp()) if hasattr(c.timestamp, 'timestamp') else 0,
    } for c in intraday_candles_5min]
    results = _validation_service.run_all(candle_dicts, timeframe)
    return _validation_service.generate_report(results)


# ==================== WIRE EVENT BUS + RECOVERY HOOK ====================

@app.on_event("startup")
async def wire_event_bus_and_recovery():
    loop = asyncio.get_event_loop()
    event_bus.set_loop(loop)

    if viewed_ticker_mgr is not None:
        original_view = viewed_ticker_mgr.view

        def patched_view(ticker: str):
            original_view(ticker)
            if _recovery_service is not None and _recovery_service.needs_recovery(ticker):
                _recovery_service.enqueue_recovery(ticker, candle_aggregator)

        viewed_ticker_mgr.view = patched_view
        print("[Recovery] Patched ViewedTickerManager.view with lazy recovery")

# ── Warm the market-news cache at startup so dashboard loads news instantly ──
@app.on_event("startup")
async def warmup_market_news_cache():
    async def _warm():
        await asyncio.sleep(4)  # let other startup tasks settle first
        try:
            await news_search("market", limit=20)
            print("[Startup] Market news cache warmed.")
        except Exception as e:
            print(f"[Startup] News warmup failed (non-fatal): {e}")
    _track_task(asyncio.create_task(_warm()))


from fastapi.responses import FileResponse

@app.get("/logos/{filename}")
async def get_stock_logo(filename: str):
    file_path = os.path.join(LOGOS_DIR, filename)
    if os.path.isfile(file_path):
        # P2.2: real logos were served without a Cache-Control header, so the
        # browser had no freshness information and re-requested every logo on
        # every page load (a "logo request cascade"). The generated-fallback
        # branch below already sets max-age=86400; match it so real logos are
        # served from the browser cache too.
        return FileResponse(file_path, headers={"Cache-Control": "public, max-age=86400"})
    
    # Generate dynamic fallback SVG avatar with 200 OK so console never shows 404 errors
    ticker = os.path.splitext(filename)[0].upper()
    initials = ticker[:2] if len(ticker) >= 2 else ticker
    colors = ['#4f46e5', '#089981', '#2563eb', '#7c3aed', '#db2777', '#ea580c', '#059669', '#d97706', '#475569']
    h = sum(ord(c) for c in ticker)
    bg = colors[h % len(colors)]
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><circle cx="16" cy="16" r="16" fill="{bg}"/><text x="16" y="21" font-family="-apple-system, BlinkMacSystemFont, \'Segoe UI\', Roboto, sans-serif" font-size="13" font-weight="700" fill="#ffffff" text-anchor="middle">{initials}</text></svg>'
    return Response(content=svg, media_type="image/svg+xml", headers={"Cache-Control": "public, max-age=86400"})

app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")

