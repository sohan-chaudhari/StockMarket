"""LEVERAGE feed: the engine's market data from the LEVERAGE backend, no broker login.

Selected with ENGINE_FEED=leverage. It stands in for AngelOneClient: the
engine keeps its own tick handling, candle building and analytics, but every
price comes from the LEVERAGE backend (which holds the one AngelOne session):

  * index spot   POST /api/live-prices          -> synthetic WS ticks (paise)
  * option chain GET  /api/options/chain        -> optionGreek-shaped contracts
                                                   + batch market data by token
  * expiries     GET  /api/options/expiries     -> "15DEC2026" strings

Index ticks are only delivered during the NSE session (09:15-15:30 IST, weekdays),
so post-close quotes never reach a 5-minute bar. Option ticks are delivered
for subscribed tokens after every chain refresh so per-contract prices stay
current between the engine's own chain fetches.

Things that need AngelOne directly are not available in this mode and return
empty: historical candles (the engine reads index candles from the workspace
DB), futures/GIFT NIFTY quotes, multi-expiry Greeks.
"""
from __future__ import annotations

import os
import threading
import time
from datetime import date, datetime, timedelta

import pytz
import requests

from ..utils.logger import setup_logger

logger = setup_logger(__name__)

IST = pytz.timezone("Asia/Kolkata")

INDEX_TOKENS = {"NIFTY": "99926000", "BANKNIFTY": "99926009"}
TOKEN_TO_INDEX = {v: k for k, v in INDEX_TOKENS.items()}

SPOT_POLL_SECS = float(os.environ.get("LEVERAGE_FEED_SPOT_SECS", "1"))
CHAIN_TTL_SECS = float(os.environ.get("LEVERAGE_FEED_CHAIN_SECS", "20"))
# Same window as the Options page, so both share the backend's chain cache.
CHAIN_WINDOW = int(os.environ.get("LEVERAGE_FEED_CHAIN_WINDOW", "30"))
HTTP_TIMEOUT = 8


def feed_enabled() -> bool:
    return os.environ.get("ENGINE_FEED", "").strip().lower() == "leverage"


def _backend_url() -> str:
    return os.environ.get("LEVERAGE_BACKEND_URL", "http://127.0.0.1:8000").rstrip("/")


def in_session(now: datetime | None = None) -> bool:
    now = now or datetime.now(IST)
    if now.weekday() >= 5:
        return False
    t = now.hour * 60 + now.minute
    return 9 * 60 + 15 <= t < 15 * 60 + 30


def to_angel_expiry(iso: str) -> str:
    """'2026-12-15' -> '15DEC2026' (the optionGreek / scrip master format)."""
    return datetime.strptime(iso, "%Y-%m-%d").strftime("%d%b%Y").upper()


def from_angel_expiry(s: str) -> str:
    return datetime.strptime(s.strip().upper(), "%d%b%Y").strftime("%Y-%m-%d")


def _num(v, default=0.0):
    try:
        f = float(v)
        return f if f == f else default
    except (TypeError, ValueError):
        return default


def chain_to_contracts(payload: dict, symbol: str) -> list[dict]:
    """Backend chain payload -> list shaped like AngelOne's optionGreek data."""
    exp = to_angel_expiry(payload["expiry"])
    out = []
    for row in payload.get("strikes") or []:
        strike = _num(row.get("strike"))
        if strike <= 0:
            continue
        for side, ot in (("ce", "CE"), ("pe", "PE")):
            leg = row.get(side) or {}
            if not leg.get("token"):
                continue
            g = leg.get("greeks") or {}
            out.append({
                "name": symbol,
                "expiry": exp,
                "strikePrice": "%.6f" % strike,
                "optionType": ot,
                "delta": str(_num(leg.get("delta", g.get("delta")))),
                "gamma": str(_num(leg.get("gamma", g.get("gamma")))),
                "theta": str(_num(leg.get("theta", g.get("theta")))),
                "vega": str(_num(leg.get("vega", g.get("vega")))),
                "impliedVolatility": str(_num(leg.get("iv"))),
                "tradeVolume": str(_num(leg.get("volume"))),
                "token": str(leg["token"]),
            })
    return out


def chain_market_data(payload: dict) -> dict[str, dict]:
    """token -> {ltp, oi, volume, bid, ask, oi_change} from a backend chain payload."""
    md = {}
    for row in payload.get("strikes") or []:
        for side in ("ce", "pe"):
            leg = row.get(side) or {}
            tok = leg.get("token")
            if not tok or _num(leg.get("ltp")) <= 0:
                continue
            md[str(tok)] = {
                "ltp": _num(leg.get("ltp")),
                "oi": int(_num(leg.get("oi"))),
                "volume": int(_num(leg.get("volume"))),
                "bid": _num(leg.get("bid")),
                "ask": _num(leg.get("ask")),
                "oi_change": 0,  # backend oi_change is per-fetch, not since open
                "close": _num(leg.get("prev_close")),
            }
    return md


class LeverageFeedClient:
    """Duck-typed replacement for AngelOneClient (see module docstring)."""

    def __init__(self, session: requests.Session | None = None):
        self.base = _backend_url()
        self.http = session or requests.Session()
        self.config = {"api_key": "", "client_id": "leverage-feed"}
        self.is_connected = True
        self.ws_connected = False
        self.auth_token = "leverage-feed"
        self.on_tick_callback = None
        self._lock = threading.Lock()
        self._subscribed: set[str] = set()
        self._chains: dict[str, tuple[float, dict]] = {}   # symbol -> (fetched, payload)
        self._md: dict[str, dict] = {}                      # option token -> market data
        self._expiries: dict[str, tuple[float, list[str]]] = {}
        self._last_spot: dict[str, float] = {}
        self._stop = threading.Event()
        self._thread = None
        try:
            from ..utils.scrip_master import get_scrip_master
            self.scrip_master = get_scrip_master()   # public file, no login
        except Exception as e:  # pragma: no cover - network dependent
            logger.warning("[LEVERAGE-FEED] scrip master unavailable: %s", e)
            self.scrip_master = None

    # ── session API the engine calls ──────────────────────────────────
    def login(self) -> bool:
        return True

    def logout(self):
        self._stop.set()

    def get_api(self):
        return None

    def get_auth_token(self):
        return self.auth_token

    # ── HTTP helpers ──────────────────────────────────────────────────
    def _get(self, path: str, **params):
        r = self.http.get(self.base + path, params=params, timeout=HTTP_TIMEOUT)
        r.raise_for_status()
        return r.json()

    def _post(self, path: str, body: dict):
        r = self.http.post(self.base + path, json=body, timeout=HTTP_TIMEOUT)
        r.raise_for_status()
        return r.json()

    # ── expiries / tokens ─────────────────────────────────────────────
    def get_active_expiries(self, symbol: str) -> list[str]:
        cached = self._expiries.get(symbol)
        if cached and time.time() - cached[0] < 600:
            return cached[1]
        try:
            data = self._get("/api/options/expiries", underlying=symbol)
            today = datetime.now(IST).date()
            iso = [e for e in data.get("expiries") or [] if date.fromisoformat(e) >= today]
            out = [to_angel_expiry(e) for e in iso]
        except Exception as e:
            logger.warning("[LEVERAGE-FEED] expiries %s failed: %s", symbol, e)
            return cached[1] if cached else []
        self._expiries[symbol] = (time.time(), out)
        return out

    def get_token_for_option(self, symbol, expiry, strike, option_type):
        payload = self._chain_payload(symbol, allow_fetch=False)
        if payload:
            for c in chain_to_contracts(payload, symbol):
                if (c["expiry"] == str(expiry).upper() and c["optionType"] == option_type
                        and abs(float(c["strikePrice"]) - float(strike)) < 0.01):
                    return c["token"]
        if self.scrip_master is not None:
            try:
                return self.scrip_master.get_token(symbol, expiry, strike, option_type)
            except Exception:
                return None
        return None

    # ── chain ─────────────────────────────────────────────────────────
    def _chain_payload(self, symbol: str, allow_fetch: bool = True):
        with self._lock:
            cached = self._chains.get(symbol)
        if cached and (not allow_fetch or time.time() - cached[0] < CHAIN_TTL_SECS):
            return cached[1]
        if not allow_fetch:
            return None
        expiries = self.get_active_expiries(symbol)
        if not expiries:
            return cached[1] if cached else None
        try:
            payload = self._get("/api/options/chain", underlying=symbol,
                                expiry=from_angel_expiry(expiries[0]), window=CHAIN_WINDOW)
        except Exception as e:
            logger.warning("[LEVERAGE-FEED] chain %s failed: %s", symbol, e)
            return cached[1] if cached else None
        md = chain_market_data(payload)
        with self._lock:
            self._chains[symbol] = (time.time(), payload)
            self._md.update(md)
        return payload

    def fetch_option_greeks(self, symbol: str):
        """(contracts, reason) like greeks_fetcher.fetch_option_greeks_ex."""
        payload = self._chain_payload(symbol)
        if payload is None:
            return None, "transport_error"
        if payload.get("is_expired"):
            return [], "empty"
        contracts = chain_to_contracts(payload, symbol)
        return (contracts, "ok") if contracts else ([], "empty")

    def get_batch_market_data(self, exchange, tokens, apply_paise_conversion=False):
        with self._lock:
            out = {str(t): dict(self._md[str(t)]) for t in tokens if str(t) in self._md}
        missing = {str(t) for t in tokens} - set(out)
        if missing and str(exchange).upper() == "NFO":
            out.update(self._futures_quotes(missing))
        return out

    def _futures_quotes(self, tokens) -> dict:
        """Near-month NIFTY/BANKNIFTY futures from the backend (`/api/options/futures`,
        one paced AngelOne call per 20 s there). Only tokens that ARE those
        contracts are answered; anything else stays missing, as before."""
        out = {}
        for und in ("NIFTY", "BANKNIFTY"):
            try:
                q = self._get("/api/options/futures", underlying=und)
            except Exception as exc:
                logger.debug("[LEVERAGE-FEED] futures %s: %s", und, exc)
                continue
            tok = str((q or {}).get("token") or "")
            if tok in tokens and q.get("ltp"):
                out[tok] = {"ltp": float(q["ltp"]), "oi": int(q.get("oi") or 0),
                            "volume": int(q.get("volume") or 0), "close": q.get("prev_close")}
        return out

    def get_ltp(self, exchange, token):
        token = str(token)
        if token in TOKEN_TO_INDEX:
            return self._last_spot.get(TOKEN_TO_INDEX[token], 0.0)
        with self._lock:
            return (self._md.get(token) or {}).get("ltp", 0.0)

    def get_historical_data(self, *args, **kwargs):
        return None   # index candles come from the workspace DB

    # ── "websocket": a polling thread that emits ticks ────────────────
    def init_websocket(self, on_tick_callback):
        self.on_tick_callback = on_tick_callback
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="leverage-feed", daemon=True)
        self._thread.start()
        self.ws_connected = True
        logger.info("[LEVERAGE-FEED] started (backend %s, spot every %ss, chain every %ss)",
                    self.base, SPOT_POLL_SECS, CHAIN_TTL_SECS)

    def subscribe_tokens(self, tokens, exchange="NSE", mode=1, track=True, **_):
        with self._lock:
            self._subscribed.update(str(t) for t in tokens)
        return True

    def unsubscribe_tokens(self, tokens, exchange="NSE", mode=1, **_):
        with self._lock:
            self._subscribed.difference_update(str(t) for t in tokens)
        return True

    def _emit(self, ticks: list[dict]):
        if ticks and self.on_tick_callback:
            try:
                self.on_tick_callback(ticks)
            except Exception as e:
                logger.debug("[LEVERAGE-FEED] tick callback failed: %s", e)

    def poll_spot_once(self, force: bool = False) -> list[dict]:
        """Fetch index spot and emit index ticks (session hours only unless force)."""
        now = datetime.now(IST)
        if not force and not in_session(now):
            return []
        data = self._post("/api/live-prices", {"tickers": list(INDEX_TOKENS)})
        ticks = []
        ts_ms = int(now.timestamp() * 1000)
        for sym, tok in INDEX_TOKENS.items():
            q = data.get(sym) or {}
            px = _num(q.get("current_price") or q.get("current"))
            if px <= 0:
                continue
            self._last_spot[sym] = px
            ticks.append({"token": tok, "ltp": round(px * 100), "exchange_timestamp": ts_ms, "v": 0})
        self._emit(ticks)
        return ticks

    def option_ticks(self) -> list[dict]:
        ts_ms = int(datetime.now(IST).timestamp() * 1000)
        with self._lock:
            subs = [t for t in self._subscribed if t in self._md]
            return [{
                "token": t, "ltp": round(self._md[t]["ltp"] * 100), "exchange_timestamp": ts_ms,
                "oi": self._md[t]["oi"], "v": self._md[t]["volume"],
                "bid": self._md[t]["bid"], "ask": self._md[t]["ask"],
            } for t in subs]

    def _run(self):
        last_chain = 0.0
        while not self._stop.is_set():
            t0 = time.time()
            try:
                self.poll_spot_once()
            except Exception as e:
                logger.debug("[LEVERAGE-FEED] spot poll failed: %s", e)
            if in_session() and t0 - last_chain >= CHAIN_TTL_SECS:
                last_chain = t0
                for sym in INDEX_TOKENS:
                    try:
                        self._chain_payload(sym)
                    except Exception as e:
                        logger.debug("[LEVERAGE-FEED] chain poll %s failed: %s", sym, e)
                self._emit(self.option_ticks())
            self._stop.wait(max(0.2, SPOT_POLL_SECS - (time.time() - t0)))
