import threading
from datetime import datetime, timedelta

import pandas as pd
import pytz

from src.utils.logger import setup_logger

logger = setup_logger("signal_engine", level="DEBUG")

SUPPORTED_SYMBOLS = ["NIFTY", "BANKNIFTY"]


class SymbolCache:
    def __init__(self):
        self.ohlc = pd.DataFrame()
        self.ohlc_15m = pd.DataFrame()
        self.ohlc_1h = pd.DataFrame()
        self.greeks_chain = []
        self.options_ohlc = {}
        self.options_smc = {}
        self.latest_signal = {}
        self.latest_smc = {}
        self.last_smc_run_time = None
        self.token_map = {}
        self.live_prices = {}
        self.last_fetch_time = {"nifty_5m": None, "greeks": None, "options": None}
        self.focused_token = None
        self.manual_focused_token = None
        self.spot_ltp = 0.0
        self.daily_high = 0.0
        self.daily_low = float("inf")
        self.daily_date = None
        self.oi_microstructure = {}
        self.decision_logs = []
        self.greeks_status = "INITIALIZING"
        # ── Chain freshness state machine (2026-11-02) ────────────────────
        # UNKNOWN  → no chain ever loaded
        # LIVE     → fetched within CHAIN_DEGRADED_SECS
        # DEGRADED → older than CHAIN_DEGRADED_SECS, still usable for analytics
        # FROZEN   → older than CHAIN_FROZEN_SECS (no new fills allowed)
        # EXPIRED  → the chain's own expiry is in the past (never tradable)
        # CLOSED   → market closed with a valid cached chain
        self.chain_state = "UNKNOWN"
        self.chain_state_reason = None
        self.chain_state_changed_at = None
        self.chain_failures = 0
        self.chain_fetched_at = None      # naive local clock (same clock as last_fetch_time)
        self.chain_expiry = None          # e.g. "03NOV2026"
        self.chain_last_error = None
        self.spot_updated_at = None       # last real index tick
        self.batch_ts = None              # last REST batch injection (NOT a websocket ts)
        # Phase 1 (2026-11-03): O(1) contract lookups, rebuilt whenever the
        # chain is replaced. Every LTP read used to scan the whole chain.
        self.chain_by_key: dict = {}      # (strike:int, 'CE'|'PE') -> entry
        self.chain_by_token: dict = {}    # token:str -> entry

        self.thesis_option_ltp = 0.0
        self.last_close = 0.0
        self.latest_trace_id = None
        self._otel_ctx = None  # OpenTelemetry context for cross-thread trace linking
        self.bar_start_volume = 0  # Cumulative day volume at the start of the current bar (Fix 2: per-bar delta)
        self.eife_data = {}
        self.eife_history = []
        self.eife_engine = None
        self._last_gex = {}  # raw compute_all_gex() output incl. gamma_flip — feeds trade_orchestrator


class DataCache:
    """Thread-safe cache with granular cooldowns for market data.

    Per-symbol state lives in ``self.symbols[sym]`` (a :class:`SymbolCache`).
    The engine sets ``_current_symbol`` before a processing cycle, then proxy
    properties (``nifty_ohlc``, ``greeks_chain``, …) automatically resolve to
    the correct symbol's cache so the existing 600-line processing loop works
    without changes.
    """

    def __init__(self):
        self.symbols = {sym: SymbolCache() for sym in SUPPORTED_SYMBOLS}
        self._current_symbol = "NIFTY"
        self.vix_ohlc = pd.DataFrame()
        self.lock = threading.RLock()
        self.cooldowns = {"historical": datetime.now(), "greeks": datetime.now()}
        self.dashboard_state = {}
        self.fii_data = None
        self.last_fii_fetch = None
        self.previous_fii_data = None
        self.previous_vix_close = 0.0
        self.gift_nifty_prev_close = 0.0
        self.next_day_prediction = {}
        self.last_trade_time = datetime.now()
        self.gift_nifty_ltp = None
        self.gift_nifty_ohlc = pd.DataFrame()
        self.gift_nifty_premium = None
        self.gift_nifty_premium_history = []
        self.gift_nifty_snapshots = {
            "18:30": None, "22:00": None, "06:00": None, "08:45": None,
        }
        self.gift_nifty_last_update = None
        self.gift_nifty_data_quality = "OK"
        self.gift_nifty_source = "WEBSOCKET"
        self.global_markets = {}
        self.global_markets_last_update = None
        self.global_markets_quality = "OK"
        self.live_prices_update_count = 0
        # Per-symbol SSE events: only the stream for that symbol wakes on its ticks.
        # Keeping the legacy shared event for backwards-compat with health checks.
        self._sse_event = threading.Event()
        self._sse_events = {sym: threading.Event() for sym in SUPPORTED_SYMBOLS}
        self._sse_listeners = {sym: set() for sym in SUPPORTED_SYMBOLS}
        self.focus_version = 0
        # Futures OI rolling snapshots — populated by DataWorker._fetch_futures_oi every 120s
        self.futures_oi_history: dict = {"nifty": [], "banknifty": []}  # [{oi, price, ts}, ...]
        self.futures_oi_pattern: dict = {"nifty": "NEUTRAL", "banknifty": "NEUTRAL"}
        self.futures_oi_pts:     dict = {"nifty": 0, "banknifty": 0}

    # ── Proxy properties ──────────────────────────────────────────
    # These let the existing engine code access per-symbol cache fields
    # via the old names (self.cache.nifty_ohlc, …) without rewriting it.

    @property
    def _sc(self):
        return self.symbols[self._current_symbol]

    @property
    def nifty_ohlc(self):
        return self._sc.ohlc

    @nifty_ohlc.setter
    def nifty_ohlc(self, value):
        self._sc.ohlc = value

    @property
    def nifty_15m(self):
        return self._sc.ohlc_15m

    @nifty_15m.setter
    def nifty_15m(self, value):
        self._sc.ohlc_15m = value

    @property
    def nifty_1h(self):
        return self._sc.ohlc_1h

    @nifty_1h.setter
    def nifty_1h(self, value):
        self._sc.ohlc_1h = value

    @property
    def greeks_chain(self):
        return self._sc.greeks_chain

    @greeks_chain.setter
    def greeks_chain(self, value):
        self._sc.greeks_chain = value

    @property
    def latest_signal(self):
        return self._sc.latest_signal

    @latest_signal.setter
    def latest_signal(self, value):
        self._sc.latest_signal = value

    @property
    def latest_smc(self):
        return self._sc.latest_smc

    @latest_smc.setter
    def latest_smc(self, value):
        self._sc.latest_smc = value

    @property
    def nifty_spot_ltp(self):
        return self._sc.spot_ltp

    @nifty_spot_ltp.setter
    def nifty_spot_ltp(self, value):
        self._sc.spot_ltp = value

    @property
    def nifty_daily_high(self):
        return self._sc.daily_high

    @nifty_daily_high.setter
    def nifty_daily_high(self, value):
        self._sc.daily_high = value

    @property
    def nifty_daily_low(self):
        return self._sc.daily_low

    @nifty_daily_low.setter
    def nifty_daily_low(self, value):
        self._sc.daily_low = value

    @property
    def nifty_daily_date(self):
        return self._sc.daily_date

    @nifty_daily_date.setter
    def nifty_daily_date(self, value):
        self._sc.daily_date = value

    @property
    def options_ohlc(self):
        return self._sc.options_ohlc

    @options_ohlc.setter
    def options_ohlc(self, value):
        self._sc.options_ohlc = value

    @property
    def options_smc(self):
        return self._sc.options_smc

    @options_smc.setter
    def options_smc(self, value):
        self._sc.options_smc = value

    @property
    def focused_token(self):
        return self._sc.focused_token

    @focused_token.setter
    def focused_token(self, value):
        self._sc.focused_token = value

    @property
    def manual_focused_token(self):
        return self._sc.manual_focused_token

    @manual_focused_token.setter
    def manual_focused_token(self, value):
        self._sc.manual_focused_token = value

    @property
    def token_map(self):
        return self._sc.token_map

    @token_map.setter
    def token_map(self, value):
        self._sc.token_map = value

    @property
    def live_prices(self):
        return self._sc.live_prices

    @live_prices.setter
    def live_prices(self, value):
        self._sc.live_prices = value

    @property
    def decision_logs(self):
        return self._sc.decision_logs

    @decision_logs.setter
    def decision_logs(self, value):
        self._sc.decision_logs = value

    @property
    def greeks_status(self):
        return self._sc.greeks_status

    @greeks_status.setter
    def greeks_status(self, value):
        self._sc.greeks_status = value

    @property
    def thesis_option_ltp(self):
        return self._sc.thesis_option_ltp

    @thesis_option_ltp.setter
    def thesis_option_ltp(self, value):
        self._sc.thesis_option_ltp = value

    @property
    def oi_microstructure(self):
        return self._sc.oi_microstructure

    @oi_microstructure.setter
    def oi_microstructure(self, value):
        self._sc.oi_microstructure = value

    @property
    def eife_data(self):
        return self._sc.eife_data

    @eife_data.setter
    def eife_data(self, value):
        self._sc.eife_data = value

    @property
    def last_smc_run_time(self):
        return self._sc.last_smc_run_time

    @last_smc_run_time.setter
    def last_smc_run_time(self, value):
        self._sc.last_smc_run_time = value

    @property
    def last_fetch_time(self):
        return self._sc.last_fetch_time

    @last_fetch_time.setter
    def last_fetch_time(self, value):
        self._sc.last_fetch_time = value

    # ── Cooldown helpers ──────────────────────────────────────────

    def set_cooldown(self, category: str, seconds: int = 20):
        with self.lock:
            self.cooldowns[category] = pd.Timestamp.now() + timedelta(seconds=seconds)
            logger.warning(f"!!! {category.upper()} API RATE LIMIT: COOLING DOWN ({seconds}s) !!!")

    def is_cooling(self, category: str):
        with self.lock:
            return pd.Timestamp.now() < self.cooldowns.get(category, pd.Timestamp.min)

    def register_sse_listener(self, symbol: str) -> threading.Event:
        """Register a client-specific SSE trigger event to support multiple concurrent clients."""
        ev = threading.Event()
        with self.lock:
            if hasattr(self, "_sse_listeners") and symbol in self._sse_listeners:
                self._sse_listeners[symbol].add(ev)
        return ev

    def unregister_sse_listener(self, symbol: str, ev: threading.Event):
        """Unregister a client-specific SSE trigger event on client disconnect."""
        with self.lock:
            if hasattr(self, "_sse_listeners") and symbol in self._sse_listeners:
                self._sse_listeners[symbol].discard(ev)

    def set_sse_event(self, symbol: str):
        """Fire the SSE event for *symbol*, dynamic active listeners, and legacy event."""
        with self.lock:
            # Wake up all dynamic listeners for this symbol
            if hasattr(self, "_sse_listeners") and symbol in self._sse_listeners:
                for ev in list(self._sse_listeners[symbol]):
                    ev.set()

            # Legacy fallback
            ev = self._sse_events.get(symbol)
            if ev is not None:
                ev.set()
            # Keep legacy shared event in sync for health checks
            self._sse_event.set()

    # ── Live candle update ────────────────────────────────────────

    def update_live_candle(self, token: str, price: float, volume: int = 0, is_index: bool = False, symbol: str = "NIFTY", trace_id: str = None, tick_time=None):
        """Update OHLC with this tick. Returns (updated: bool, is_new_bar: bool)."""
        with self.lock:
            sc = self.symbols.get(symbol)
            if not sc:
                return False, False
            df = None
            if is_index:
                df = sc.ohlc
            else:
                df = sc.options_ohlc.get(token)

            # 2026-11-03 (P5): bootstrap a tick-built candle series for option
            # contracts. Until now `options_ohlc[token]` only existed if the
            # historical REST fetch had succeeded — and that endpoint is
            # chronically rate-limited, which left the SMC cache empty for most
            # of the session. With a seeded frame every subscription builds its
            # own 5m bars from the ticks we already receive.
            if not is_index and (df is None or df.empty):
                if df is None:
                    df = pd.DataFrame(columns=["time", "open", "high", "low", "close", "volume", "trace_id"])
                    sc.options_ohlc[token] = df
                ist_seed = pytz.timezone("Asia/Kolkata")
                now_seed = datetime.now(ist_seed)
                _hm = now_seed.hour * 60 + now_seed.minute
                if now_seed.weekday() >= 5 or _hm < 555 or _hm > 930:
                    return False, False
                bar_start = now_seed.replace(
                    minute=(now_seed.minute // 5) * 5, second=0, microsecond=0
                ).replace(tzinfo=None)
                first_bar = pd.DataFrame([{
                    "time": bar_start,
                    "open": price,
                    "high": price,
                    "low": price,
                    "close": price,
                    "volume": int(volume or 0),
                    "trace_id": trace_id,
                }])
                sc.options_ohlc[token] = first_bar
                sc.bar_start_volume = int(volume or 0)
                return True, True

            if df is None or df.empty:
                return False, False

            # Ensure time column is tz-naive datetime64 (runs only once on cold start/db load)
            if not pd.api.types.is_datetime64_any_dtype(df["time"]):
                df = df.copy()
                converted = pd.to_datetime(df["time"])
                if hasattr(converted.dtype, 'tz') and converted.dtype.tz is not None:
                    converted = converted.dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)
                df["time"] = converted
                if is_index:
                    sc.ohlc = df
                else:
                    sc.options_ohlc[token] = df
            elif hasattr(df["time"].dtype, 'tz') and df["time"].dtype.tz is not None:
                df = df.copy()
                df["time"] = df["time"].dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)
                if is_index:
                    sc.ohlc = df
                else:
                    sc.options_ohlc[token] = df

            # Defensive: ensure trace_id column exists (REST-merged frames don't have it)
            if "trace_id" not in df.columns:
                df = df.copy()
                df["trace_id"] = None
                if is_index:
                    sc.ohlc = df
                else:
                    sc.options_ohlc[token] = df

            # Use the tick's trace_id if provided; fall back to the symbol's latest_trace_id
            if trace_id is None:
                trace_id = sc.latest_trace_id

            ist = pytz.timezone("Asia/Kolkata")

            # Use exchange tick_time when available; fall back to arrival time.
            # This ensures delayed/out-of-order ticks land in the correct candle bin.
            if tick_time is not None and isinstance(tick_time, datetime):
                current_time = tick_time.astimezone(ist) if tick_time.tzinfo else ist.localize(tick_time)
            else:
                current_time = datetime.now(ist)

            # Skip pre-market index candles before 09:15 IST on trading days
            if is_index and current_time.weekday() < 5 and (current_time.hour < 9 or (current_time.hour == 9 and current_time.minute < 15)):
                return False, False


            boundary = 5
            new_timestamp = current_time.replace(
                minute=(current_time.minute // boundary) * boundary, second=0, microsecond=0
            )
            new_timestamp = new_timestamp.replace(tzinfo=None)

            last_time = df["time"].iloc[-1]

            # ── Branch 1: new tick belongs to a FUTURE bar (normal case) ──
            if new_timestamp > last_time:
                # ── Guard: skip candle creation outside market hours ──
                _hm = new_timestamp.hour * 60 + new_timestamp.minute
                if new_timestamp.weekday() >= 5 or _hm < 555 or _hm > 930:
                    return False, False
                open_price = price if price > 0 else (df["close"].iloc[-1] if len(df) > 0 else price)
                bar_vol = 0
                if volume > 0:
                    if sc.bar_start_volume > 0 and volume > sc.bar_start_volume:
                        bar_vol = volume - sc.bar_start_volume
                    else:
                        bar_vol = volume

                new_row_data = {
                    "time": new_timestamp,
                    "open": open_price,
                    "high": open_price,
                    "low": open_price,
                    "close": price,
                    "volume": bar_vol,
                    "trace_id": trace_id,
                }
                sc.bar_start_volume = volume if volume > 0 else 0
                logger.debug(
                    f"[CANDLE-NEW-BAR] {symbol} open={open_price} "
                    f"(source=first_tick) "
                    f"first_tick={price} ts={new_timestamp}"
                )
                new_row_df = pd.DataFrame([new_row_data])
                df = pd.concat([df, new_row_df], ignore_index=True)
                if len(df) > 1500:
                    df = df.iloc[-1500:].reset_index(drop=True)
                if is_index:
                    sc.ohlc = df
                else:
                    sc.options_ohlc[token] = df
                logger.debug(
                    f"[CANDLE-NEW-BAR] {symbol} new bar opened at {new_timestamp} "
                    f"price={price} (prev_last={last_time})"
                )
                return True, True

            # ── Branch 2: tick belongs to a HISTORICAL bar (out-of-order / delayed tick) ──
            if new_timestamp < last_time:
                # Search for a matching row by exact timestamp
                match_idx = df.index[df["time"] == new_timestamp]
                if len(match_idx) == 0:
                    # Row has been purged from in-memory cache — safe to drop
                    logger.debug(
                        f"[CANDLE-OOO-DROP] {symbol} ts={new_timestamp} not in cache "
                        f"(purged). price={price} tick_time={tick_time}"
                    )
                    return False, False
                row_pos = match_idx[0]
                close_c = df.columns.get_loc("close")
                high_c = df.columns.get_loc("high")
                low_c = df.columns.get_loc("low")
                vol_c = df.columns.get_loc("volume")
                trace_c = df.columns.get_loc("trace_id")
                df.iat[row_pos, close_c] = price
                if price > df.iat[row_pos, high_c]:
                    df.iat[row_pos, high_c] = price
                if price < df.iat[row_pos, low_c]:
                    df.iat[row_pos, low_c] = price
                if volume > 0:
                    _existing_vol = df.iat[row_pos, vol_c] or 0
                    df.iat[row_pos, vol_c] = max(_existing_vol, volume)
                if trace_id is not None:
                    df.iat[row_pos, trace_c] = trace_id
                if is_index:
                    sc.ohlc = df
                else:
                    sc.options_ohlc[token] = df
                logger.debug(
                    f"[CANDLE-OOO-UPDATE] {symbol} ts={new_timestamp} "
                    f"price={price} (out-of-order, updated historical bar)"
                )
                return True, False

            # ── Branch 3: tick belongs to the CURRENT bar (normal update) ──
            last_pos = len(df) - 1
            close_c = df.columns.get_loc("close")
            high_c = df.columns.get_loc("high")
            low_c = df.columns.get_loc("low")
            vol_c = df.columns.get_loc("volume")
            trace_c = df.columns.get_loc("trace_id")
            _old_close = df.iat[last_pos, close_c]
            df.iat[last_pos, close_c] = price
            if price > df.iat[last_pos, high_c]:
                df.iat[last_pos, high_c] = price
            if price < df.iat[last_pos, low_c]:
                df.iat[last_pos, low_c] = price
            if volume > 0:
                if sc.bar_start_volume == 0:
                    sc.bar_start_volume = volume
                elif volume > sc.bar_start_volume:
                    _delta = volume - sc.bar_start_volume
                    _existing_vol = df.iat[last_pos, vol_c] or 0
                    df.iat[last_pos, vol_c] = _existing_vol + _delta
                    sc.bar_start_volume = volume
            if trace_id is not None:
                df.iat[last_pos, trace_c] = trace_id
            if is_index:
                sc.ohlc = df
            else:
                sc.options_ohlc[token] = df
            return True, False
