"""
AngelOne SmartAPI Client - DEVELOPMENT ONLY (NO ORDER EXECUTION)

This client is for ALGORITHM DEVELOPMENT and BACKTESTING only.
Order execution methods are disabled/removed.

Required API Access:
- ✅ Market Data Feeds (Quote, Greeks, LTP, OI, WebSocket)
- ✅ Historical Data (OHLC candles for backtesting)
- ❌ Trading APIs (NOT needed - no order execution)
"""

import logging
import threading
import time
from collections.abc import Callable

import pybreaker
import pytz
import requests
from SmartApi import SmartConnect
from SmartApi.smartWebSocketV2 import SmartWebSocketV2

from scripts.engine.circuit_breaker import (
    greeks_cb,
    historical_data_cb,
    login_cb,
    ltp_cb,
    market_data_cb,
)

# FIX #PF-1: Import standardized price formatter
from ..utils.price_formatter import convert_paise_to_rupees
from ..utils.scrip_master import get_scrip_master

logger = logging.getLogger(__name__)


def _patch_smartapi_session(smart_api):
    """Monkey-patch SmartAPI to use connection-pooled session with keep-alive.

    The library has two bugs:
    1. __init__ overwrites self.reqsession with the 'requests' module (line 142)
       instead of keeping the Session it just created
    2. _request() uses bare requests.request() (line 210) instead of the session

    This patch installs a proper Session and intercepts _request to use it.
    """
    pool = requests.adapters.HTTPAdapter(pool_connections=10, pool_maxsize=10, max_retries=2)
    session = requests.Session()
    session.mount("https://", pool)
    session.mount("http://", pool)

    orig_request = smart_api._request

    def _patched_request(route, method, parameters=None):
        _original_requests_request = requests.request
        def _timeout_request(method, url, **kwargs):
            kwargs.setdefault('timeout', 10)
            return session.request(method, url, **kwargs)
        requests.request = _timeout_request
        try:
            return orig_request(route, method, parameters)
        finally:
            requests.request = _original_requests_request

    smart_api._request = _patched_request
    smart_api.reqsession = session


class AngelOneClient:
    """AngelOne SmartAPI client with WebSocket support"""

    def __init__(self, config_path: str = "config/config.yaml"):
        from src.utils.config import load_config
        config = load_config(config_path)

        self.config = config["angelone"]
        self.symbols_config = config["trading"]["symbols"]

        self.smart_api = None
        self.websocket = None
        self.auth_token = None
        self.feed_token = None
        self.is_connected = False
        self.ws_connected = False
        self.on_tick_callback = None

        # Phase 39: Persistence & Reconnect
        self.active_subscriptions = set()  # (token, exchange)
        self.ws_lock = threading.Lock()
        self.reconnect_thread = None
        self.stop_reconnect = False
        self._reconnecting = False
        self.last_tick_time = time.time()

        # IST timezone
        self.ist = pytz.timezone("Asia/Kolkata")

        # Instrument master for token lookups
        self.scrip_master = get_scrip_master()

        # PHASE 1: NIFTY Futures tracking
        self.nifty_futures_token = None

        # Session expiry tracking for proactive token refresh
        self._session_started_at = 0.0

    def _ensure_session(self):
        """Re-login if the current auth token is approaching expiry (~50 min)."""
        started = getattr(self, '_session_started_at', 0.0)
        if started == 0.0:
            return
        elapsed = time.time() - started
        if elapsed > 3000:  # 50 minutes
            logger.info("Session token expiring soon, refreshing...")
            self.login()
            self._session_started_at = time.time()

    # ── Single source of truth for the live broker session ────────────────
    # Before 2026-11-02 the engine captured `smart_api` and `auth_token` once
    # in SignalEngine.__init__ and reused those references forever.  Every
    # login() (proactive 50-min refresh, WS reconnect, recovery) replaces
    # BOTH objects, so the engine was left holding a dead SmartConnect
    # instance and an invalidated JWT: getCandleData returned AG8001
    # "Invalid Token" (~924 times on 2026-11-02 alone) and the optionGreek
    # POST returned HTTP 200 with status=null, which made the whole market
    # data pipeline freeze behind "preserving cached chain".
    #
    # Callers must always ask the client for the *current* handle/token
    # instead of caching either.  These accessors are deliberately cheap
    # (no I/O); _ensure_session() only performs a login when the token is
    # actually near expiry.
    def get_api(self):
        """Return the live SmartConnect handle (never a stale copy)."""
        self._ensure_session()
        return self.smart_api

    def get_auth_token(self):
        """Return the live JWT string (never a stale copy)."""
        self._ensure_session()
        return self.auth_token

    def login(self) -> bool:
        """
        Authenticate with AngelOne SmartAPI

        Returns:
            True if successful
        """
        try:
            logger.info("Logging in to AngelOne SmartAPI...")

            self.smart_api = SmartConnect(api_key=self.config["api_key"])
            _patch_smartapi_session(self.smart_api)

            # Generate session
            data = login_cb.call(
                lambda: self.smart_api.generateSession(
                    clientCode=self.config["client_id"],
                    password=self.config["password"],
                    totp=self._generate_totp(),
                )
            )

            if data["status"]:
                self.auth_token = data["data"]["jwtToken"]
                self.feed_token = login_cb.call(lambda: self.smart_api.getfeedToken())
                self.is_connected = True
                self._session_started_at = time.time()
                logger.info("✅ AngelOne login successful")
                return True
            else:
                logger.error(f"❌ AngelOne login failed: {data['message']}")
                self.is_connected = False
                return False

        except pybreaker.CircuitBreakerError:
            logger.warning("⏸️ AngelOne login circuit breaker is open, skipping login")
            self.is_connected = False
            return False
        except Exception as e:
            logger.error(f"❌ AngelOne login error: {e}")
            self.is_connected = False
            return False

    def _generate_totp(self) -> str:
        """Generate TOTP for 2FA authentication"""
        import pyotp

        # Sanitize secret: remove spaces and newlines if pasted from app/website
        totp_secret = self.config["totp_secret"].replace(" ", "").replace("\n", "").strip()

        # Add padding if needed (Base32 requires length multiple of 8)
        missing_padding = len(totp_secret) % 8
        if missing_padding != 0:
            totp_secret += "=" * (8 - missing_padding)

        try:
            totp = pyotp.TOTP(totp_secret)
            return totp.now()
        except Exception as e:
            logger.error("Error generating TOTP: %s", e)
            logger.error("TOTP secret length: %d", len(totp_secret))
            logger.error("Check if TOTP secret in config.yaml has invalid characters")
            raise e

    def init_websocket(self, on_tick_callback: Callable):
        """
        Initialize and connect WebSocket feed

        Args:
            on_tick_callback: Callback function(tick_data)
        """
        # Always force fresh login for WebSocket inits (RECONNECT RESILIENCE)
        self.login()

        # Close any stale WebSocket before creating a new one (prevents 429 "Connection Limit Exceeded")
        try:
            if self.websocket:
                self.websocket.close_connection()
        except Exception:
            pass
        self.ws_connected = False

        self.on_tick_callback = on_tick_callback

        try:
            logger.info("Initializing AngelOne WebSocket V2...")
            self.websocket = SmartWebSocketV2(
                self.auth_token, self.config["api_key"], self.config["client_id"], self.feed_token
            )
            # Disable SDK's internal retry loop to delegate reconnection solely to ReconnectMonitor
            self.websocket.MAX_RETRY_ATTEMPT = 0

            def on_data(wsapp, msg):
                self.last_tick_time = time.time()
                if isinstance(msg, dict):
                    _t = msg.get("token") or msg.get("tk")
                    _p = msg.get("last_traded_price") or msg.get("ltp") or msg.get("lp")
                    if _t is not None:
                        logger.debug(f"[WB-FEED] on_data token={_t} ltp={_p}")
                if self.on_tick_callback:
                    self.on_tick_callback(msg)

            def on_open(wsapp):
                logger.info("✅ AngelOne WebSocket Connected")
                self.ws_connected = True
                self.last_tick_time = time.time()

            def on_error(wsapp, error):
                logger.error(f"❌ AngelOne WebSocket Error: {error}")
                self.ws_connected = False

            def on_close(wsapp, *args):
                logger.warning("⚠️ AngelOne WebSocket Closed")
                self.ws_connected = False

            self.websocket.on_data = on_data
            self.websocket.on_open = on_open
            self.websocket.on_error = on_error
            self.websocket.on_close = on_close

            # Patch _on_open to always fire our callback (SDK skips it on reconnect via RESUBSCRIBE_FLAG)
            _sdk_on_open = self.websocket._on_open
            def _patched_on_open(wsapp):
                _sdk_on_open(wsapp)
                on_open(wsapp)
            self.websocket._on_open = _patched_on_open

            # Patch _on_close to accept extra args from modern websocket lib (ws, code, reason → ws)
            # Without this fix, the SDK's _on_close crashes with TypeError, triggering _on_error → reconnect loop
            _sdk_on_close = self.websocket._on_close
            def _patched_on_close(wsapp, *args):
                _sdk_on_close(wsapp)
                on_close(wsapp, *args)
            self.websocket._on_close = _patched_on_close

            # Start daemon heartbeat sender (sends "ping" every 25s)
            if not getattr(self, '_hb_started', False):
                self._hb_started = True
                def _send_hb():
                    while True:
                        time.sleep(25)
                        if self.ws_connected and self.websocket and hasattr(self.websocket, 'wsapp') and self.websocket.wsapp:
                            try:
                                self.websocket.wsapp.send("ping")
                            except Exception:
                                pass
                threading.Thread(target=_send_hb, daemon=True).start()

            # Run in background
            threading.Thread(target=self.websocket.connect, daemon=True).start()

            # Start reconnect monitor if not already running
            if not self.reconnect_thread:
                self.stop_reconnect = False
                self.reconnect_thread = threading.Thread(
                    target=self._reconnect_monitor, daemon=True
                )
                self.reconnect_thread.start()

        except Exception as e:
            logger.error(f"Failed to initialize WebSocket: {e}")

    def _reconnect_monitor(self):
        """Background thread to ensure WebSocket stays alive with exponential backoff"""
        backoff = 10
        while not self.stop_reconnect:
            time.sleep(backoff)
            try:
                if not self.is_connected:
                    ok = self.login()
                    if not ok:
                        backoff = min(backoff * 2, 300)
                        continue
                
                if self.is_connected and self.ws_connected:
                    # Check if connection is silently dead (no ticks for >60s during market hours)
                    from datetime import datetime
                    import pytz
                    now_tz = datetime.now(pytz.timezone("Asia/Kolkata"))
                    is_market_open = now_tz.weekday() < 5 and (
                        (now_tz.hour == 9 and now_tz.minute >= 15) or 
                        (9 < now_tz.hour < 15) or 
                        (now_tz.hour == 15 and now_tz.minute <= 30)
                    )
                    
                    if is_market_open and self.active_subscriptions and (time.time() - getattr(self, "last_tick_time", time.time()) > 60):
                        logger.warning("ReconnectMonitor: No ticks received for >60s during market hours. Forcing reconnect.")
                        self.ws_connected = False
                        
                if self.is_connected and not self.ws_connected:
                    if getattr(self, '_reconnecting', False):
                        logger.debug("ReconnectMonitor: reconnect already in progress, skipping")
                        continue
                    self._reconnecting = True
                    logger.warning(f"ReconnectMonitor: WebSocket disconnected. Backoff={backoff}s. Attempting recovery...")
                    # Bug #9 fix: always re-login before reconnecting so stale JWTs are
                    # refreshed.  JWT tokens expire after hours; if is_connected was left
                    # True (because only ws_connected was cleared on WS close) the old
                    # code would reuse the expired token, causing init_websocket to fail.
                    ok = self.login()
                    if ok:
                        self.init_websocket(self.on_tick_callback)
                    else:
                        logger.warning("ReconnectMonitor: Re-login failed, skipping WS reconnect")
                        self._reconnecting = False
                        backoff = min(backoff * 2, 300)
                        continue
                    # Wait up to 20s with 1s polls for WS to connect
                    _waited = 0
                    while _waited < 20:
                        time.sleep(1)
                        _waited += 1
                        if self.ws_connected:
                            break
                    if self.ws_connected:
                        with self.ws_lock:
                            subs = list(self.active_subscriptions)
                            by_ex_mode = {}
                            for item in subs:
                                if len(item) == 3:
                                    tok, ex, md = item
                                else:
                                    tok, ex = item
                                    md = 2  # default mode
                                key = (ex, md)
                                if key not in by_ex_mode:
                                    by_ex_mode[key] = []
                                by_ex_mode[key].append(tok)
                            for (ex, md), tokens in by_ex_mode.items():
                                self.subscribe_tokens(tokens, ex, track=False, mode=md)
                        logger.info(f"ReconnectMonitor: Resubscribed to {len(subs)} tokens in {_waited}s.")
                        backoff = 10
                    else:
                        logger.warning(f"ReconnectMonitor: WS still not connected after {_waited}s. Backoff={backoff}s.")
                        backoff = min(backoff * 2, 300)
                    self._reconnecting = False
                else:
                    backoff = 10
            except Exception as e:
                logger.error(f"ReconnectMonitor recovery error: {e}")
                self._reconnecting = False
                backoff = min(backoff * 2, 300)

    def subscribe_tokens(self, tokens: list[str], exchange: str = "NFO", track: bool = True, mode: int = 2):
        """
        Subscribe to market data for specific tokens

        Args:
            tokens: List of symbol tokens
            exchange: Exchange to subscribe to (NSE, NFO, etc.)
            track: If True, adds to persistence list for auto-reconnect
            mode: Subscription mode (1: LTP, 2: Quote, 3: SnapQuote)
        """
        # Phase 39: Track for persistence
        if track:
            with self.ws_lock:
                for t in tokens:
                    self.active_subscriptions.add((str(t), exchange, mode))

        # Phase 21: Robust Retry Loop for Race Condition
        max_wait = 10.0
        start_wait = time.time()
        while not self.ws_connected and (time.time() - start_wait) < max_wait:
            time.sleep(0.5)

        if not self.websocket or not self.ws_connected:
            logger.warning(
                f"WebSocket not connected after {max_wait}s, subscription for {tokens[:3]}... failed"
            )
            return

        try:
            # Map human readable to API exchange codes
            exchange_map = {"NSE": 1, "NFO": 2, "BSE": 3, "BFO": 4, "MCX": 5, "NCDEX": 7}

            ex_code = exchange_map.get(exchange.upper(), 1)

            # 2026-11-03: was f"sub_{int(time.time())}" — one-second resolution, so
            # a chunked subscribe (50 tokens × 4 calls in the same second) reused
            # the SAME correlation id. The broker treats that as one request and
            # only the first chunk actually streamed (measured: 6 of 163 chain
            # contracts ticking). Unique per call, monotonic.
            _corr = getattr(self, "_sub_seq", 0) + 1
            self._sub_seq = _corr
            correlation_id = f"sub_{int(time.time() * 1000)}_{_corr}"
            # mode 1: LTP, 2: Quote, 3: SnapQuote
            subscription_params = {
                "correlationId": correlation_id,
                "action": 1,  # 1: Subscribe, 0: Unsubscribe
                "params": {"mode": mode, "tokenList": [{"exchangeType": ex_code, "tokens": tokens}]},
            }

            self.websocket.subscribe(correlation_id, mode, subscription_params["params"]["tokenList"])
            logger.debug(f"Subscribed to {len(tokens)} tokens on {exchange} in mode {mode}")

        except Exception as e:
            logger.error(f"Error subscribing to tokens: {e}")

    def unsubscribe_tokens(self, tokens: list[str], exchange: str = "NFO", mode: int = 2):
        """Unsubscribe tokens from the websocket feed.

        Used to keep the real-time strike window (ATM ±7) within AngelOne's
        per-session token budget as spot moves through the session.
        """
        if not tokens:
            return
        try:
            with self.ws_lock:
                for t in tokens:
                    self.active_subscriptions.discard((str(t), exchange, mode))
                    self.active_subscriptions.discard((str(t), exchange))
            if not self.websocket or not self.ws_connected:
                return
            exchange_map = {"NSE": 1, "NFO": 2, "BSE": 3, "BFO": 4, "MCX": 5, "NCDEX": 7}
            ex_code = exchange_map.get(exchange.upper(), 1)
            correlation_id = f"unsub_{int(time.time() * 1000)}_{len(tokens)}"
            self.websocket.unsubscribe(
                correlation_id, mode, [{"exchangeType": ex_code, "tokens": tokens}]
            )
            logger.debug("Unsubscribed %d tokens on %s", len(tokens), exchange)
        except Exception as e:
            logger.debug("Error unsubscribing tokens: %s", e)

    def subscribe_to_nifty_futures(self):
        """PHASE 1: Subscribe to NIFTY futures for GIFT NIFTY tracking
        Gets active month NIFTY futures token and subscribes
        """
        try:
            logger.info("🎯 Subscribing to NIFTY Futures (GIFT NIFTY)...")

            # NIFTY futures token (current month expiry)
            # Format: NFO:NIFTY##-EXPIRY-SERIAL! or similar
            # We'll try common patterns
            nifty_futures_tokens = [
                "99926009",  # Common NIFTY futures token format
                "99926010",  # Alternative
                "99926000",  # Another common token
            ]

            # Try to find the correct token
            for token in nifty_futures_tokens:
                try:
                    self.subscribe_tokens([token], exchange="NFO", track=True)
                    logger.info(f"✅ NIFTY Futures subscription attempt: Token {token}")
                    self.nifty_futures_token = token
                    return True
                except Exception as e:
                    logger.debug(f"Token {token} failed: {e}")
                    continue

            logger.warning("⚠️  NIFTY Futures token not found in common patterns")
            return False

        except Exception as e:
            logger.error(f"❌ NIFTY Futures subscription failed: {e}")
            return False

    def get_ltp(self, exchange: str, symbol_token: str) -> float | None:
        """
        Get Last Traded Price

        Args:
            exchange: Exchange code (NSE, NFO, etc.)
            symbol_token: Symbol token

        Returns:
            LTP or None
        """
        if not symbol_token:
            return None

        self._ensure_session()
        try:
            data = ltp_cb.call(lambda: self.smart_api.ltpData(exchange, symbol_token, symbol_token))
            if data["status"]:
                return float(data["data"]["ltp"])
            return None
        except pybreaker.CircuitBreakerError:
            logger.warning("⏸️ LTP circuit breaker is open, skipping LTP fetch")
            return None
        except Exception as e:
            msg = str(e).lower()
            if "access denied" in msg or "rate" in msg or "too many" in msg:
                logger.debug(f"AngelOne LTP Rate Limit: {e}")
            else:
                logger.error(f"Error getting LTP: {e}")
            return None

    def get_option_greeks(self, symbol: str, expiry: str) -> list[dict] | None:
        """
        Get option Greeks from AngelOne API (PRIMARY DATA SOURCE)
        ...
            ]
        """
        self._ensure_session()
        try:
            import requests

            url = (
                "https://apiconnect.angelone.in/rest/secure/angelbroking/marketData/v1/optionGreek"
            )

            headers = {
                "Authorization": f"Bearer {self.auth_token}"
                if not str(self.auth_token).startswith("Bearer")
                else self.auth_token,
                "Content-Type": "application/json",
                "Accept": "application/json",
                "X-UserType": "USER",
                "X-SourceID": "WEB",
                "X-ClientLocalIP": "192.168.1.1",
                "X-ClientPublicIP": "106.193.147.98",
                "X-MACAddress": "00:00:00:00:00:00",
                "X-PrivateKey": self.config["api_key"],
            }

            payload = {"name": symbol, "expirydate": expiry}

            response = greeks_cb.call(
                lambda: requests.post(url, json=payload, headers=headers, timeout=15)
            )

            if response.status_code == 200:
                data = response.json()

                if data.get("status") and data.get("data"):
                    greeks_data = data.get("data", [])
                    logger.info(f"Fetched {len(greeks_data)} option contracts from AngelOne")
                    return greeks_data
                else:
                    # 2026-11-02: AngelOne answers HTTP 200 with
                    # {"status": null, "message": "Invalid Token"} when the JWT
                    # has been invalidated.  Log it as an auth failure rather
                    # than a generic API error so it is greppable/alertable.
                    _msg = str(data.get("message") or "")
                    if "invalid token" in _msg.lower():
                        logger.error(
                            "AngelOne Greeks AUTH FAILED (HTTP 200, status=%r): %s",
                            data.get("status"), _msg,
                        )
                    else:
                        logger.error(f"AngelOne Greeks API error: {data.get('message')}")
                    return None
            else:
                logger.error(f"AngelOne Greeks HTTP {response.status_code}: {response.text[:100]}")
                return None

        except pybreaker.CircuitBreakerError:
            logger.warning("⏸️ Greeks circuit breaker is open, skipping Greeks fetch")
            return None
        except Exception as e:
            logger.error(f"Error fetching option Greeks from AngelOne: {e}")
            return None

    def get_token_for_option(
        self, symbol: str, expiry: str, strike: float, option_type: str
    ) -> str | None:
        """
        Get instrument token for a specific option contract using ScripMaster.

        Args:
            symbol: Underlying symbol (e.g., 'NIFTY')
            expiry: Expiry in format '19FEB2026'
            strike: Strike price
            option_type: 'CE' or 'PE'
        """
        return self.scrip_master.get_token(symbol, expiry, strike, option_type)

    def get_active_expiries(self, symbol: str) -> list[str]:
        """Get active expiry dates for a symbol from ScripMaster."""
        return self.scrip_master.get_active_expiries(symbol)

    def get_quote(self, exchange: str, symbol_token: str) -> dict | None:
        """
        Get full quote data including OI, volume, depth (PRIMARY for OI data!)

        Args:
            exchange: Exchange code (NSE, NFO, BSE, etc.)
            symbol_token: Symbol token for the contract

        Returns:
            Quote data dict with OI, OI change, depth, and full market data
        """
        self._ensure_session()
        try:
            params = {"mode": "FULL", "exchangeTokens": {exchange: [symbol_token]}}

            data = market_data_cb.call(lambda: self.smart_api.getMarketData(params))

            if data["status"] and "data" in data:
                quotes = data["data"].get("fetched", [])
                if quotes:
                    quote = quotes[0]

                    structured_quote = {
                        "ltp": float(quote.get("ltp", 0)),
                        "open": float(quote.get("open", 0)),
                        "high": float(quote.get("high", 0)),
                        "low": float(quote.get("low", 0)),
                        "close": float(quote.get("close", 0)),
                        "oi": int(
                            float(quote.get("opnInterest", quote.get("oi", 0)))
                        ),  # FIX: Handle "2559633.00" format
                        "oi_change": int(float(quote.get("oichange", 0))),
                        "volume": int(float(quote.get("volume", quote.get("tradeVolume", 0)))),
                        "best_bid": float(quote.get("bidprice", 0)),
                        "best_ask": float(quote.get("askprice", 0)),
                        "bid_qty": int(float(quote.get("bidqty", 0))),
                        "ask_qty": int(float(quote.get("askqty", 0))),
                        "net_change": float(quote.get("netchange", quote.get("netChange", 0))),
                        "pct_change": float(
                            quote.get("percentchange", quote.get("percentChange", 0))
                        ),
                        "depth": quote.get("depth", {}),
                    }

                    return structured_quote

            logger.error(f"Quote fetch failed: {data.get('message')}")
            return None

        except pybreaker.CircuitBreakerError:
            logger.warning("⏸️ Market data circuit breaker is open, skipping quote fetch")
            return None
        except Exception as e:
            logger.error(f"Error getting quote: {e}")
            return None

    def get_batch_market_data(
        self, exchange: str, tokens: list[str], apply_paise_conversion: bool = True
    ) -> dict[str, dict[str, float]]:
        """
        Get both LTP and Open Interest for multiple tokens in a single API call (max 50 per call).
        Batches are fetched in parallel via ThreadPoolExecutor for lower latency.
        Returns a dictionary mapping token -> {ltp: float, oi: float}.

        apply_paise_conversion: the paise/rupee heuristic (threshold=500) is
        calibrated for option/equity premiums, which can genuinely be paise-
        scaled. Index futures (FUTIDX) quote directly in rupees/index-points
        and are always > 500, so applying it there unconditionally divides a
        correct price by 100 (confirmed live: NIFTY futures_oi_history.price
        stuck at ~242 all session vs the real ~24,200 level). Callers fetching
        FUTIDX tokens (see data_worker.py::_fetch_futures_oi) must pass False.
        """
        market_data: dict[str, dict[str, float]] = {}
        if not tokens:
            return market_data

        from concurrent.futures import ThreadPoolExecutor, as_completed

        def _fetch_batch(batch_tokens):
            result = {}
            try:
                self._ensure_session()
                # Phase 5: one process-wide bucket paces every REST call.
                try:
                    from scripts.engine.rate_limiter import angelone_limiter
                    angelone_limiter.acquire()
                except Exception:
                    pass
                try:
                    data = self.smart_api.getMarketData("FULL", {exchange: batch_tokens})
                except TypeError:
                    data = self.smart_api.getMarketData(
                        {"mode": "FULL", "exchangeTokens": {exchange: batch_tokens}}
                    )

                if data and data.get("status") and "data" in data:
                    for quote in data["data"].get("fetched", []):
                        token = quote.get("symbolToken")
                        if token is not None:
                            ltp = float(quote.get("ltp", 0))
                            oi = float(quote.get("opnInterest", quote.get("oi", 0)))
                            if ltp > 100:
                                logger.debug(f"BATCH_QUOTE: token={token}, ltp={ltp}, oi={oi}")
                            if apply_paise_conversion:
                                ltp = convert_paise_to_rupees(ltp)
                            result[str(token)] = {
                                "ltp": ltp,
                                "oi": oi,
                                "oi_change": float(quote.get("oichange", 0)),
                                "volume": float(quote.get("tradeVolume", quote.get("volume", 0))),
                                "bid": float(quote.get("bidprice", 0)),
                                "ask": float(quote.get("askprice", 0)),
                                "best_bid": float(quote.get("bidprice", 0)),
                                "best_ask": float(quote.get("askprice", 0)),
                            }
                else:
                    logger.warning(f"Batch market data fetch returned no data: {data}")
            except Exception as e:
                msg = str(e).lower()
                if "access denied" in msg or "rate" in msg or "too many" in msg:
                    logger.debug(f"AngelOne Batch Rate Limit: {e}")
                else:
                    logger.error(f"Error fetching batch market data: {e}")
            return result

        batches = [tokens[i : i + 50] for i in range(0, len(tokens), 50)]
        from scripts.engine.fetch_metrics import fetch_metrics
        fetch_metrics.incr_rest("batch", tokens=len(tokens))
        for b in batches:
            # Phase 5: the shared limiter paces the requests; the old fixed
            # 0.5 s sleep between batches was pure latency (and still bursty
            # when another job fetched at the same moment).
            market_data.update(_fetch_batch(b))

        return market_data

    def get_batch_oi(self, exchange: str, tokens: list[str]) -> dict[str, float]:
        """
        Get Open Interest for multiple tokens in a single API call (max 50 per call).
        Returns a dictionary mapping token -> OI.
        """
        data = self.get_batch_market_data(exchange, tokens)
        return {token: val["oi"] for token, val in data.items()}

    def get_option_chain(self, symbol: str, expiry: str) -> dict | None:
        """
        Get option chain data for a symbol (DEPRECATED - use get_option_greeks instead)

        NOTE: AngelOne provides comprehensive Greeks API. This method redirects to that.
        For Open Interest (OI) data, use NSE fetcher as AngelOne doesn't provide OI.

        Args:
            symbol: NIFTY, BANKNIFTY, FINNIFTY
            expiry: Expiry date in DD-MMM-YYYY format (e.g., "28-FEB-2024")

        Returns:
            Option chain data dict or None
        """
        try:
            # Convert expiry format: "28-FEB-2024" -> "28FEB2024"
            expiry_formatted = expiry.replace("-", "").upper()

            greeks_data = self.get_option_greeks(symbol, expiry_formatted)

            if greeks_data:
                logger.info(f"✅ Retrieved option Greeks for {symbol} {expiry}")
                return {"data": greeks_data, "source": "angelone_greeks"}

            logger.warning("Option Greeks fetch failed, consider using NSE for OI data")
            return None

        except Exception as e:
            logger.error(f"Error getting option chain: {e}")
            return None

    def get_historical_data(
        self,
        exchange: str,
        symbol_token: str,
        interval: str = "THREE_MINUTE",
        from_date: str = None,
        to_date: str = None,
    ) -> list[dict] | None:
        """
        Get historical OHLCV data

        Args:
            exchange: Exchange code
            symbol_token: Symbol token
            interval: Candle interval (ONE_MINUTE, THREE_MINUTE, etc.)
            from_date: Start date (YYYY-MM-DD HH:MM)
            to_date: End date (YYYY-MM-DD HH:MM)

        Returns:
            List of OHLCV candles
        """
        self._ensure_session()
        try:
            params = {
                "exchange": exchange,
                "symboltoken": symbol_token,
                "interval": interval,
                "fromdate": from_date,
                "todate": to_date,
            }

            data = historical_data_cb.call(lambda: self.smart_api.getCandleData(params))

            if data["status"]:
                return data["data"]
            else:
                logger.error(f"Historical data fetch failed: {data['message']}")
                return None

        except pybreaker.CircuitBreakerError:
            logger.warning("⏸️ Historical data circuit breaker is open, skipping fetch")
            return None
        except Exception as e:
            logger.error(f"Error getting historical data: {e}")
            return None

    def place_order(
        self,
        variety,
        tradingsymbol,
        symboltoken,
        transactiontype,
        exchange,
        ordertype,
        producttype,
        duration,
        price,
        quantity,
        **kwargs,
    ) -> dict:
        """
        Mock Order Placement for Institutional Logic Testing.
        """
        logger.warning(f"ORDER MOCK: {transactiontype} {quantity} {tradingsymbol} @ {price}")
        return {
            "status": True,
            "message": "SUCCESS",
            "data": {"orderid": f"MOCK_{int(time.time())}"},
        }

    def cancel_order(self, order_id: str, variety: str = "NORMAL") -> dict:
        """Mock Order Cancellation"""
        logger.warning(f"ORDER CANCEL MOCK: {order_id}")
        return {"status": True, "message": "CANCELLED"}

    def logout(self):
        """Logout and cleanup"""
        try:
            if self.smart_api:
                self.smart_api.terminateSession(self.config["client_id"])
                logger.info("Logged out from AngelOne SmartAPI")

            if self.websocket:
                self.websocket.close_connection()

            self.is_connected = False

        except Exception as e:
            logger.error(f"Error during logout: {e}")


# Singleton instance
_angel_client = None


def get_angel_client(config_path: str = "config/config.yaml") -> AngelOneClient:
    """Get singleton AngelOne client instance"""
    global _angel_client
    if _angel_client is None:
        _angel_client = AngelOneClient(config_path)
    return _angel_client


# Compatibility alias for SmartAPIClient
SmartAPIClient = AngelOneClient
