import queue
import threading
import time
import os
import gc
import random
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta

import pandas as pd
import pytz

from scripts.engine.data_cache import SUPPORTED_SYMBOLS
from scripts.engine.job_registry import _is_market_hours
from src.utils.logger import setup_logger
from src.utils.price_formatter import normalise_ws_tick
from src.utils.time_utils import last_complete_trading_day_cutoff

from . import tracing
from . import chain_state
from .fetch_metrics import fetch_metrics

logger = setup_logger("signal_engine", level="DEBUG")

# 2026-11-03: per-tick trace logs. The whole near-month chain now streams
# (~130 ticks/s), so unconditional per-tick DEBUG logging produced 10 MB of
# logs every ~2 minutes and rotated away all diagnostics within ~30 minutes.
# Set WS_TRACE=1 in the environment to turn them back on for a debugging run.
_WS_TRACE = os.environ.get("WS_TRACE", "").strip().lower() in ("1", "true", "yes", "on")


class DataWorker:
    """Background thread to fetch data from API asynchronously"""

    def __init__(self, engine, cache):
        self.engine = engine
        self.cache = cache
        self.running = False
        self.thread = None
        # 2026-11-03: option tokens currently subscribed on the websocket.
        # Phase 2 subscribes the WHOLE near-month chain; Phase 3 puts the ATM ±7
        # band in mode 3 (SnapQuote → live OI + depth) and everything else in
        # mode 2 (Quote → LTP/volume). Mode per token is tracked so a strike
        # crossing the band boundary is re-subscribed, not duplicated.
        self._option_tokens: dict[str, set[str]] = {}
        self._option_modes: dict[str, dict[str, int]] = {}
        # 2026-11-03 (P1): last stale-token SMC rotation per symbol (rate limiting).
        self._last_stale_smc: dict[str, float] = {}
        self.target_tokens = set()
        self.tick_queue = queue.Queue()
        self._smc_queue = queue.Queue()
        from src.strategies.smc_extractor import SMCExtractor

        self.smc_engine = SMCExtractor()
        self.last_smc_update = {}
        self.last_historical_call = datetime.min
        self.historical_lock = threading.Lock()
        self.iteration = 0
        self._greeks_chain_version = 0
        # 2026-07-10 fix: these were single shared ints compared against the
        # one shared _greeks_chain_version counter, but _compute_microstructure
        # / _compute_eife are each called once per symbol (via *_all() loops)
        # against that SAME shared version number in the same pass. Whichever
        # symbol ran first (always NIFTY, per SUPPORTED_SYMBOLS order) claimed
        # the shared flag, silently starving every symbol processed after it
        # (BANKNIFTY) — its compute was skipped on every single cycle. Now
        # tracked per-symbol so each symbol computes independently.
        self._last_microstructure_version = {}
        self.eife_engine = None
        self._last_eife_version = {}
        self._token_to_symbol = {}
        # 2026-07-10 fix: these were single shared attributes, but
        # _compute_eife() is called once per symbol per pass (via
        # _compute_eife_all()) with no chain refresh in between — so by the
        # time each symbol's turn comes, this held the OTHER symbol's chain,
        # not this symbol's own previous cycle. annotate_chain_with_buildup()
        # keys by broker token, which never overlaps between NIFTY and
        # BANKNIFTY, so oi_change was always the raw absolute OI (not a real
        # delta), ltp_change was always forced to 0.0, and oi_buildup was
        # mathematically guaranteed to always classify as NEUTRAL — for every
        # strike, both symbols, permanently. Confirmed real consumers:
        # chain_analytics.py and routes_analytics.py both surface oi_buildup
        # to the Chain Analytics dashboard. Now tracked per-symbol.
        self._prev_eife_chain = {}
        self._prev_eife_spot = {}
        self._token_to_chain_idx = {}
        # Load persisted Greeks chain from DB on startup
        self._load_persisted_greeks()
        self._init_eife_state()
        self._init_analytics_state()
        self.proxy_volumes = {}
        self.proxy_lock = threading.Lock()
        self._banknifty_fut_token = None   # Lazy-resolved near-month BANKNIFTY Futures token
        self._last_fut_oi_nifty_ts = 0.0   # Throttle: last snapshot time for NIFTY Futures OI
        # Phase 5 (2026-11-03): the REST market-data batch is now a reconciliation
        # path (LTP/OI stream over the websocket), so it runs every 300 s rather
        # than every 180 s chain cycle.
        self._last_batch_ts: dict[str, float] = {}

        # VIX rate limit backoff state
        self._vix_rate_limit_count = 0
        self._vix_last_rate_limit_time = None
        self._last_successful_vix_df = pd.DataFrame()

        from src.data.global_markets_fetcher import GlobalMarketsFetcher

        self.markets_fetcher = GlobalMarketsFetcher()
        self.last_markets_fetch = datetime.min
        self.last_snapshot_check = datetime.min

        # Per-symbol last index tick time
        ist = pytz.timezone("Asia/Kolkata")
        for sym in SUPPORTED_SYMBOLS:
            setattr(self, f"last_index_tick_{sym}", datetime(2000, 1, 1, tzinfo=ist))

        self._fetch_idx_counter = 0
        logger.info("✅ Phase 2: Global Markets Fetcher initialized")

    def _load_persisted_greeks(self):
        """Load the persisted Greeks chain from DB on startup.

        2026-11-02: also restores the chain's own fetch time and expiry so the
        freshness state machine knows how old it is. Previously the chain was
        loaded with no timestamp at all, which meant `chain_age` was None and
        the paper engine's staleness gate could not fire on the first cycle
        after a restart.
        """
        try:
            db = self.engine.db
            db.ensure_greeks_cache_table()
            for sym in SUPPORTED_SYMBOLS:
                cached = db.load_greeks_cache(sym)
                if cached and cached.get("chain_data"):
                    sc = self.cache.symbols.get(sym)
                    if sc:
                        with self.cache.lock:
                            sc.greeks_chain = cached["chain_data"]
                        if cached.get("last_close", 0.0) > 0:
                            sc.last_close = cached["last_close"]
                            if sc.spot_ltp == 0.0 and not _is_market_hours():
                                sc.spot_ltp = cached["last_close"]

                        # Restore the chain's age from greeks_cache.cached_at.
                        cached_at = cached.get("cached_at")
                        if isinstance(cached_at, datetime):
                            if cached_at.tzinfo is not None:
                                cached_at = cached_at.astimezone().replace(tzinfo=None)
                            sc.chain_fetched_at = cached_at
                            sc.last_fetch_time["greeks"] = cached_at
                        expiry_raw = None
                        for item in sc.greeks_chain:
                            expiry_raw = item.get("expiry") or item.get("expiry_date")
                            if expiry_raw:
                                break
                        sc.chain_expiry = str(expiry_raw) if expiry_raw else None

                        # 2026-11-03 (I4): stamp every restored contract with its
                        # provenance and age. Without this the first cycle of the
                        # day had no way to tell that its premiums came from
                        # disk, so the stale-premium guards could not fire and a
                        # 23300CE @ ₹98 (yesterday) was ranked against the live
                        # spot at open.
                        _restored_age = chain_state.chain_age_secs(sc)
                        for _item in sc.greeks_chain:
                            if not _item.get("ltp"):
                                continue
                            _item.setdefault("ltp_source", "DB")
                            _item["ltp_age_secs"] = (
                                None if _restored_age is None else round(_restored_age, 1)
                            )
                            if cached_at is not None:
                                _item.setdefault("batch_ts", cached_at)

                        chain_state.apply_state(
                            sc,
                            chain_state.compute_state(sc, market_open=_is_market_hours()),
                            "restored_from_db",
                        )
                        logger.info(
                            "✅ Loaded %d contracts from persisted greeks_cache (%s), "
                            "last_close=%.2f, state=%s age=%s",
                            len(cached["chain_data"]), sym,
                            cached.get("last_close", 0.0), sc.chain_state,
                            chain_state._fmt_age(sc),
                        )
        except Exception as e:
            logger.warning(f"Could not load persisted greeks cache: {e}")

    def start(self):
        self.running = True
        self.thread = threading.Thread(target=self._worker_loop, daemon=True)
        self.thread.start()
        # Dedicated daemon thread for SMC extraction — runs on bar close only
        self._smc_thread = threading.Thread(target=self._smc_worker, daemon=True)
        self._smc_thread.start()
        logger.info("BackgroundWorker: Started")

    def stop(self):
        self.running = False
        if self.thread:
            self.thread.join()
        if hasattr(self.engine, "api_client") and hasattr(self.engine.api_client, "logout"):
            self.engine.api_client.logout()

    def _enqueue_tick(self, tick_data):
        """Enqueue incoming raw WebSocket tick immediately without processing"""
        self.tick_queue.put(tick_data)

    def _on_tick(self, tick_data):
        """Handle incoming WebSocket ticks"""
        # 2026-11-03: the whole near-month chain now streams (~130 ticks/s), and
        # these per-tick DEBUG lines were 90%+ of logs/trading.log (10 MB every
        # ~2 minutes, so nothing older than ~30 min survived). Trace them only
        # when explicitly requested: WS_TRACE=1.
        if _WS_TRACE:
            if isinstance(tick_data, list):
                logger.debug("[WB-TICK] ENTRY list len=%d", len(tick_data))
            elif isinstance(tick_data, dict):
                logger.debug("[WB-TICK] ENTRY single keys=%s", list(tick_data.keys())[:4])
            else:
                logger.debug("[WB-TICK] ENTRY type=%s", type(tick_data).__name__)
        try:
            if isinstance(tick_data, list):
                ticks = tick_data
            else:
                ticks = [tick_data]

            _t0 = time.perf_counter()
            _n_index = 0
            _n_option = 0

            if not hasattr(self, "_tick_count"):
                self._tick_count = 0
            self._tick_count += 1
            if self._tick_count <= 5:
                logger.debug(f"[TRACE:D1] _on_tick ENTRY — tick_count={self._tick_count} type={type(tick_data).__name__} tokens_in_batch={len(ticks)}")

            vix_tok = str(self.engine.vix_token)
            gift_tok = str(self.engine.get_gift_nifty_token() or "")

            for tick in ticks:
                # Per-tick state — must be initialized unconditionally so downstream
                # code (SMC update block) always has a defined value even when early
                # branches are skipped (e.g. unresolved option token).
                _log_ts_update = False
                _log_price_change = False
                _log_new_token = False
                _strike_val = ""
                _opt_type_val = ""
                updated = False  # will be set True by update_live_candle on success
                is_new_bar = False  # will be set True on candle close

                token = tick.get("token") or tick.get("tk") or tick.get("subscription_token")
                price = tick.get("last_traded_price") or tick.get("ltp") or tick.get("lp")

                if not token or price is None:
                    logger.debug(f"⚠️ Skipped tick (no token or price): {tick}")
                    continue

                token_str = str(token)

                if self._tick_count <= 5:
                    logger.info(f"   Token check: incoming={token_str}")

                volume = int(
                    tick.get("v", 0) or tick.get("last_traded_quantity", 0)
                )

                # Bug #6 fix: type-safe comparison — tokens may arrive as int or str
                if token_str in {str(v) for v in self.engine.volume_proxies.values()}:
                    with self.proxy_lock:
                        self.proxy_volumes[token_str] = volume
                    return

                # Raw WS price: AngelOne sends paise. Conversion happens below,
                # once we know which instrument this token is, so a known-rupee
                # reference can disambiguate cheap option premiums (< ₹5).
                raw_price = float(price)

                # Extract exchange timestamp for candle-bin assignment.
                # Delayed ticks use the exchange time so they land in the correct
                # historical bar instead of corrupting the current live candle.
                exch_ts = tick.get("exchange_timestamp") or tick.get("ts") or tick.get("exch_ts")
                tick_time = None
                if exch_ts is not None:
                    try:
                        if isinstance(exch_ts, (int, float)):
                            tick_time = datetime.fromtimestamp(exch_ts / 1000, tz=pytz.timezone("Asia/Kolkata"))
                        elif isinstance(exch_ts, str):
                            tick_time = datetime.strptime(exch_ts, "%Y-%m-%d %H:%M:%S").replace(tzinfo=pytz.timezone("Asia/Kolkata"))
                    except Exception:
                        tick_time = None

                # Determine symbol for this tick
                tick_symbol = None
                is_index_tick = False
                for sym, tok in self.engine.supported_indices.items():
                    if token_str == str(tok):
                        tick_symbol = sym
                        is_index_tick = True
                        if self._tick_count <= 3:
                            logger.debug(f"[TRACE:D2] INDEX TICK MATCHED — token={token_str} symbol={sym}")
                        break

                is_gift_tick = gift_tok and token_str == str(gift_tok)
                is_vix_tick = token_str == vix_tok

                if is_gift_tick or is_vix_tick:
                    tick_symbol = None

                # Resolve unknown tokens via _token_to_symbol (option tokens)
                if tick_symbol is None and not is_gift_tick and not is_vix_tick:
                    tick_symbol = self._token_to_symbol.get(token_str)

                sc = self.cache.symbols.get(tick_symbol) if tick_symbol else None

                # ── Unit normalisation (2026-11-02) ────────────────────────
                # Convert the paise tick against a known-rupee reference for
                # the same instrument. Without this, any premium below ₹5 was
                # left un-scaled (450 paise → ₹450 instead of ₹4.50).
                reference = None
                if is_index_tick and sc is not None:
                    reference = sc.spot_ltp or sc.last_close or None
                elif is_gift_tick:
                    reference = self.cache.gift_nifty_ltp
                elif is_vix_tick:
                    try:
                        if not self.cache.vix_ohlc.empty:
                            reference = float(self.cache.vix_ohlc["close"].iloc[-1])
                    except Exception:
                        reference = None
                elif tick_symbol and sc is not None:
                    try:
                        _idx = self._token_to_chain_idx.get(tick_symbol, {}).get(token_str)
                        if _idx is not None and _idx < len(sc.greeks_chain):
                            _ref_ltp = float(sc.greeks_chain[_idx].get("ltp") or 0)
                            reference = _ref_ltp if _ref_ltp > 0 else None
                        if reference is None:
                            _lp = sc.live_prices.get(token_str) or {}
                            reference = _lp.get("ltp")
                    except Exception:
                        reference = None

                price = normalise_ws_tick(raw_price, reference)

                # ── Index tick sanity guard (2026-11-03) ────────────────────
                # A stale/previous-close snapshot tick (e.g. NIFTY 23,440.8 =
                # yesterday's close while spot was 23,629) used to create five
                # flat 5m candles in a row, which then poisoned today's range,
                # the intraday vol bands and the chart. Reject an index tick
                # that jumps more than 3% from the current spot; the feed
                # resumes with the next real tick.
                if is_index_tick and sc is not None and price and price > 0:
                    _prev_spot = float(sc.spot_ltp or 0)
                    if _prev_spot > 0 and abs(price - _prev_spot) / _prev_spot > 0.03:
                        fetch_metrics.incr_rejected_tick("index_jump")
                        if _WS_TRACE:
                            logger.warning(
                                "[INDEX-TICK-REJECT] %s price=%s vs spot=%s (%.1f%%)",
                                tick_symbol, price, _prev_spot,
                                (price - _prev_spot) / _prev_spot * 100,
                            )
                        continue

                # Index tick: atomic spot_ltp + daily range + heartbeat + candle update
                if is_index_tick and sc is not None:
                    _n_index += 1
                    with (tracing.span(f"index_tick_{tick_symbol}",
                                       {"token": token_str, "price": price,
                                        "symbol": tick_symbol, "is_index": True})):
                        trace_id = tracing.get_trace_id()
                        if not trace_id:
                            trace_counter = getattr(self, "_trace_counter", 0) + 1
                            setattr(self, "_trace_counter", trace_counter)
                            trace_id = f"tr_{trace_counter}_{int(time.time() * 1000) % 100000}"
                        sc.latest_trace_id = trace_id
                        if _WS_TRACE:
                            logger.debug("[BACKEND_RECV] token=%s price=%s trace_id=%s",
                                         token_str, price, trace_id)
                            logger.debug("[WB-INDEX] MATCHED sym=%s token=%s price=%s",
                                         tick_symbol, token_str, price)

                        ist = pytz.timezone("Asia/Kolkata")
                        setattr(self, f"last_index_tick_{tick_symbol}", datetime.now(ist))

                        # Fix: do not fetch proxy volume for live index ticks.
                        # Volume is only merged for gap fill and database entries.
                        volume = 0

                        candle_symbol = tick_symbol
                        with self.cache.lock:
                            sc.spot_ltp = price
                            if _WS_TRACE:
                                logger.debug("[WB-INDEX] spot_ltp=%s sym=%s", sc.spot_ltp, tick_symbol)
                            _today = pd.Timestamp.now(tz="Asia/Kolkata").date()
                            if sc.daily_date != _today:
                                sc.daily_high = price
                                sc.daily_low = price
                                sc.daily_date = _today
                            else:
                                if price > sc.daily_high:
                                    sc.daily_high = price
                                if price < sc.daily_low:
                                    sc.daily_low = price
                            updated, is_new_bar = self.cache.update_live_candle(
                                token_str, price, volume=volume,
                                is_index=True, symbol=candle_symbol,
                                tick_time=tick_time,
                            )
                        if self._tick_count <= 3:
                            logger.debug(f"[TRACE:D3] spot_ltp UPDATED — symbol={tick_symbol} price_rupees={price} spot_ltp={sc.spot_ltp}")

                        # Store OTEL context so SSE push creates a child span in this trace
                        sc._otel_ctx = tracing.store_context()

                # GIFT NIFTY tick (= NIFTY near-month Futures)
                if is_gift_tick:
                    if price > 1000:
                        with self.cache.lock:
                            self.cache.gift_nifty_ltp = price
                            self.cache.gift_nifty_last_update = datetime.now()
                            self.cache.gift_nifty_data_quality = "OK"
                            nifty_sc = self.cache.symbols.get("NIFTY")
                            spot_price = nifty_sc.spot_ltp if nifty_sc else 0
                            if spot_price > 0:
                                premium = price - spot_price
                                if abs(premium) < spot_price * 0.05:
                                    self.cache.gift_nifty_premium = premium
                                    logger.debug(
                                        f"📊 GIFT Premium: {premium:+.0f} "
                                        f"(GIFT={price:,.0f} - Spot={spot_price:,.0f})"
                                    )

                        # Capture NIFTY Futures OI from WebSocket tick (throttled to 120s).
                        # The REST batch API often returns oi=0 for Futures tokens, making
                        # the WebSocket stream the only reliable OI source.
                        _now_ts = time.time()
                        if _now_ts - self._last_fut_oi_nifty_ts >= 120 and _is_market_hours():
                            _fut_oi = int(float(
                                tick.get("oi") or tick.get("open_interest")
                                or tick.get("opnInterest") or 0
                            ))
                            if _fut_oi > 0:
                                self._last_fut_oi_nifty_ts = _now_ts
                                with self.cache.lock:
                                    _hist = self.cache.futures_oi_history.get("nifty", [])
                                    _hist.append({"oi": _fut_oi, "price": price, "ts": _now_ts})
                                    # Prune to 30-min rolling window
                                    self.cache.futures_oi_history["nifty"] = [
                                        h for h in _hist
                                        if _now_ts - h["ts"] <= self._FUT_OI_WINDOW_SECS + 30
                                    ]
                                    _hist = self.cache.futures_oi_history["nifty"]
                                    if len(_hist) >= 2:
                                        _oldest = _hist[0]
                                        _d_oi    = _fut_oi - _oldest["oi"]
                                        _d_price = price   - _oldest["price"]
                                        if   _d_price > 0 and _d_oi > 0: _pat = "LONG_BUILDUP"
                                        elif _d_price < 0 and _d_oi > 0: _pat = "SHORT_BUILDUP"
                                        elif _d_price > 0 and _d_oi < 0: _pat = "SHORT_COVERING"
                                        elif _d_price < 0 and _d_oi < 0: _pat = "LONG_UNWINDING"
                                        else:                              _pat = "NEUTRAL"
                                        self.cache.futures_oi_pattern["nifty"] = _pat
                                        logger.info(
                                            "[FUT OI WS] NIFTY → %s  ΔOI=%+d  ΔPrice=%+.1f  entries=%d",
                                            _pat, _d_oi, _d_price, len(_hist),
                                        )
                            else:
                                logger.debug(
                                    "[FUT OI WS] NIFTY tick oi=%s (zero/None) — skipping snapshot",
                                    tick.get("oi"),
                                )
                    else:
                        logger.warning(
                            f"GIFT price {price} < 1000 after conversion - token mismatch?"
                        )

                # Option price capture from WebSocket
                if not is_index_tick and not is_vix_tick and not is_gift_tick and sc is not None:
                    _n_option += 1
                    if self._tick_count <= 3:
                        logger.debug(f"[TRACE:D5] OPTION TICK — token={token_str} price_rupees={price} symbol={tick_symbol}")
                    try:
                        # Phase 3: mode 3 (SnapQuote) carries OI + depth for the
                        # ATM ±7 band. Only write a bid/ask when the tick really
                        # has one — the old code fabricated price*0.99/1.01.
                        _bid = tick.get("bid") if tick.get("bid") is not None else tick.get("best_bid")
                        _ask = tick.get("ask") if tick.get("ask") is not None else tick.get("best_ask")
                        _depth = tick.get("depth") if isinstance(tick.get("depth"), dict) else {}
                        if _bid is None:
                            _buys = _depth.get("buy") or []
                            if _buys:
                                _bid = _buys[0].get("price")
                        if _ask is None:
                            _sells = _depth.get("sell") or []
                            if _sells:
                                _ask = _sells[0].get("price")
                        _oi_raw = (tick.get("oi") if tick.get("oi") is not None
                                   else tick.get("open_interest") if tick.get("open_interest") is not None
                                   else tick.get("opnInterest"))

                        with self.cache.lock:
                            sc.live_prices[token_str] = {
                                "ltp": price,
                                "ts": datetime.now(pytz.timezone("Asia/Kolkata")),
                                "bid": float(_bid) if _bid is not None else 0.0,
                                "ask": float(_ask) if _ask is not None else 0.0,
                                "oi": int(float(_oi_raw)) if _oi_raw is not None else None,
                            }

                            if sc.greeks_chain:
                                price_updated = False
                                _log_ts_update = False
                                _log_price_change = False
                                _strike_val = ""
                                _opt_type_val = ""
                                chain_idx = self._token_to_chain_idx.get(tick_symbol, {}).get(token_str)
                                if chain_idx is not None and chain_idx < len(sc.greeks_chain):
                                    opt = sc.greeks_chain[chain_idx]
                                    old_ltp = float(opt.get("ltp", 0))
                                    opt["ltp"] = price
                                    # Coverage metric: how many distinct contracts
                                    # actually stream (2026-11-03).
                                    fetch_metrics.note_option_tick(token_str, time.time())
                                    if _bid is not None:
                                        try:
                                            opt["bid"] = float(_bid)
                                        except (TypeError, ValueError):
                                            pass
                                    if _ask is not None:
                                        try:
                                            opt["ask"] = float(_ask)
                                        except (TypeError, ValueError):
                                            pass
                                    if _oi_raw is not None:
                                        try:
                                            opt["oi"] = int(float(_oi_raw))
                                            opt["oi_source"] = "WS"
                                        except (TypeError, ValueError):
                                            pass
                                    opt["websocket_ts"] = datetime.now(
                                        pytz.timezone("Asia/Kolkata")
                                    )
                                    # 2026-11-03 (I5): a tick makes this the live
                                    # source, regardless of what the last REST
                                    # injection labelled it.
                                    opt["ltp_source"] = "WS"
                                    opt["ltp_age_secs"] = 0
                                    opt["websocket_updated"] = True

                                    # Collect log flags (will log outside lock)
                                    _log_ts_update = chain_idx < 3 or chain_idx % 50 == 0
                                    _log_price_change = old_ltp > 0 and abs(price - old_ltp) > 1
                                    _strike_val = opt.get("strikePrice", "?")
                                    _opt_type_val = opt.get("optionType", "?")
                                    price_updated = True

                                _log_new_token = not price_updated and len(sc.greeks_chain) < 500
                    except Exception as e:
                        logger.debug(
                            f"[WEBSOCKET] Option price capture failed (non-critical): {e}"
                        )

                # Logging outside the lock (per-tick → gated behind WS_TRACE=1)
                if _WS_TRACE and _log_ts_update:
                    logger.debug(
                        f"[WEBSOCKET→TS] Updated token {token_str}: "
                        f"websocket_ts now set"
                    )
                if _WS_TRACE and _log_price_change:
                    logger.debug(
                        f"[WEBSOCKET→CHAIN] {_strike_val}{_opt_type_val}: "
                        f"₹{old_ltp:.2f} → ₹{price:.2f} "
                        f"(+{((price - old_ltp) / old_ltp) * 100:.1f}%)"
                    )
                if _WS_TRACE and _log_new_token:
                    logger.debug(
                        f"[WEBSOCKET] New option token {token_str} @ ₹{price:.2f}"
                    )

                # Bug A fix: only call update_live_candle for option ticks when
                # tick_symbol is resolved. Unresolved ticks (tick_symbol=None / sc=None)
                # were previously falling through with candle_symbol defaulting to "NIFTY",
                # creating spurious index candles with option-premium prices (e.g. ₹191).
                if not is_index_tick and tick_symbol is not None and sc is not None:
                    updated, is_new_bar = self.cache.update_live_candle(
                        token_str, price, volume=volume,
                        is_index=False, symbol=tick_symbol,
                        tick_time=tick_time,
                    )
                    if self._tick_count <= 3:
                        logger.debug(f"[TRACE:D6] update_live_candle CALLED — token={token_str} is_index=False symbol={tick_symbol} updated={updated}")

                # SMC extraction only on bar close (every 5 min), not every tick.
                # SMC zones only change on candle close — running on live ticks
                # wastes CPU and creates 100-200ms bursts that delay SSE scheduling.
                if is_new_bar and sc is not None:
                    focused = sc.focused_token
                    if is_index_tick or token_str == str(focused):
                        df = None
                        with self.cache.lock:
                            if is_index_tick:
                                df = sc.ohlc.copy()
                            elif token_str in sc.options_ohlc:
                                df = sc.options_ohlc[token_str].copy()
                        if df is not None and not df.empty:
                            self._smc_queue.put((token_str, df, is_index_tick, sc, tick_symbol))

                # Forward tick to PositionManager (paper engine fast-path runs here).
                # Must run BEFORE set_sse_event so SSE clients read already-updated state.
                try:
                    if (
                        hasattr(self.engine, "_on_position_tick_callback")
                        and self.engine._on_position_tick_callback
                    ):
                        symbol = tick.get("symbol") or tick.get("symbolname")
                        position_tick = {
                            "symbol": symbol,
                            "token": token_str,
                            "price_rupees": price,
                            "timestamp": datetime.now(),
                        }
                        self.engine._on_position_tick_callback(position_tick)
                        if self._tick_count <= 3:
                            logger.debug(f"[TRACE:D7] Position tick FORWARDED — token={token_str} price={price}")
                except Exception as e:
                    logger.error(f"[TRACE:D7] Position tick ERROR: {e}")

                # Fire SSE event AFTER position tick so clients see updated state.
                # Only fire when tick_symbol is positively identified to avoid
                # waking the wrong symbol's SSE stream.
                if is_index_tick and tick_symbol:
                    self.cache.set_sse_event(tick_symbol)
                elif tick_symbol and sc is not None and sc.focused_token and str(sc.focused_token) == token_str:
                    self.cache.set_sse_event(tick_symbol)

            # Phase 0 instrumentation (2026-11-03): throughput/latency per batch.
            fetch_metrics.observe_tick_batch(
                len(ticks), (time.perf_counter() - _t0) * 1000.0,
                index=_n_index, option=_n_option,
                other=max(0, len(ticks) - _n_index - _n_option),
                in_session=_is_market_hours(),
            )

        except Exception as e:
            logger.error(f"Worker Tick Error: {e}")
            import traceback as tb
            logger.error(tb.format_exc())

    def _smc_worker(self):
        """Dedicated thread: drains _smc_queue and runs SMC extraction on bar close.

        SMC zones (order blocks, FVGs, swing structures) only change when a
        5-minute candle closes. Running extract_all on every tick is wasteful
        and creates CPU bursts that delay SSE scheduling. Offloading to a
        separate daemon thread keeps the tick thread lean.
        """
        while self.running:
            try:
                token_str, df, is_index, sc, tick_symbol = self._smc_queue.get(timeout=1)
                if df is None or df.empty:
                    continue
                try:
                    new_smc = self.smc_engine.extract_all(df)
                    with self.cache.lock:
                        if not is_index:
                            sc.options_smc[token_str] = new_smc
                        else:
                            sc.latest_smc = new_smc
                except Exception as e:
                    logger.error(f"[SMC-WORKER] Extract error {token_str}: {e}")
            except queue.Empty:
                continue
            except Exception as e:
                logger.error(f"[SMC-WORKER] Loop error: {e}")
                time.sleep(1)

    def set_target_tokens(self, tokens: list):
        """Phase 3: Update the list of option tokens to track."""
        new_tokens = set(tokens)
        added = new_tokens - self.target_tokens
        self.target_tokens = new_tokens

        if added and hasattr(self.engine.api_client, "subscribe_tokens"):
            self.engine.api_client.subscribe_tokens(list(added), "NFO")

    def _worker_loop(self):
        logger.info("Background DataWorker initialized.")
        smc_engine = self.smc_engine

        # Initialize WebSocket
        if hasattr(self.engine.api_client, "init_websocket"):
            logger.debug("[TRACE:D9] Calling init_websocket with _enqueue_tick callback")
            self.engine.api_client.init_websocket(self._enqueue_tick)
            # Poll for WebSocket connection (up to 15s) before subscribing
            for _i in range(30):
                if self.engine.api_client.ws_connected:
                    break
                time.sleep(0.5)
            self._compute_eife_all()
            logger.debug(
                f"[TRACE:D10] WebSocket Status after init — "
                f"ws_connected={self.engine.api_client.ws_connected}"
            )

            # Subscribe to both NIFTY and BANKNIFTY index tokens in mode 1 (LTP) for lower latency
            for sym, tok in self.engine.supported_indices.items():
                logger.debug(f"[TRACE:D11] Subscribing to {sym} SPOT — token={tok} exchange=NSE in mode 1")
                self.engine.api_client.subscribe_tokens([tok], "NSE", mode=1)

            # Subscribe to GIFT NIFTY Futures in mode 2 (Quote)
            logger.debug("[TRACE:D11] Starting GIFT NIFTY subscription attempt...")
            gift_nifty_token = self.engine.get_gift_nifty_token()
            if gift_nifty_token:
                logger.debug(f"[TRACE:D11] Subscribing to GIFT NIFTY — token={gift_nifty_token} exchange=NFO in mode 2")
                self.engine.api_client.subscribe_tokens([gift_nifty_token], "NFO", mode=2)
            else:
                logger.error("[TRACE:D11] GIFT token resolution FAILED - No token returned!")

        last_periodic_time = 0.0
        while self.running:
            try:
                # 1. Batch-drain ALL queued ticks at once. This prevents queue
                # backlog during the 5s maintenance block — ticks are never starved.
                processed = 0
                while not self.tick_queue.empty():
                    try:
                        tick_data = self.tick_queue.get_nowait()
                        self._on_tick(tick_data)
                        self.tick_queue.task_done()
                        processed += 1
                    except queue.Empty:
                        break
                if processed == 0:
                    # No queued ticks: wait briefly for the next one
                    try:
                        tick_data = self.tick_queue.get(timeout=0.01)
                        self._on_tick(tick_data)
                        self.tick_queue.task_done()
                    except queue.Empty:
                        pass

                # 2. Lightweight maintenance check every 5 seconds.
                # REST API calls (greeks, index data, microstructure) are handled
                # by the BackgroundScheduler (see job_registry.py), NOT here.
                # This keeps the tick-processing loop lean and non-blocking.
                now = time.time()
                if now - last_periodic_time >= 5.0:
                    last_periodic_time = now
                    # Phase 0 (2026-11-03): queue telemetry + a hard backpressure
                    # guard. If a tick burst ever outruns the worker (e.g. after
                    # widening the WS subscription), drop the oldest quarter
                    # rather than letting memory and latency grow without bound.
                    _dropped = 0
                    _depth = self.tick_queue.qsize()
                    if _depth > 20000:
                        _dropped = _depth // 4
                        for _ in range(_dropped):
                            try:
                                self.tick_queue.get_nowait()
                            except queue.Empty:
                                break
                        logger.warning(
                            "[TICK-Q] depth=%d exceeded 20000 — dropped %d oldest ticks",
                            _depth, _dropped,
                        )
                    fetch_metrics.observe_queue(self.tick_queue.qsize(), dropped=_dropped)

                    gc.collect()

                    # Ensure focused token is subscribed on WebSocket
                    for sym in SUPPORTED_SYMBOLS:
                        sc = self.cache.symbols.get(sym)
                        if sc and sc.focused_token and sc.focused_token not in self.target_tokens:
                            if hasattr(self.engine.api_client, "subscribe_tokens"):
                                self.engine.api_client.subscribe_tokens([sc.focused_token], "NFO", mode=2)
                                self.target_tokens.add(sc.focused_token)

                    # Periodic check: re-subscribe index tokens (debounced — once per 60s)
                    if hasattr(self.engine.api_client, "ws_connected") and self.engine.api_client.ws_connected:
                        for _sym, _tok in self.engine.supported_indices.items():
                            _last = getattr(self, f"_last_resub_{_sym}", 0)
                            if now - _last >= 60:
                                setattr(self, f"_last_resub_{_sym}", now)
                                self.engine.api_client.subscribe_tokens([_tok], "NSE", mode=1)
                                logger.debug(f"Re-subscribed {_sym} index token {_tok} to NSE in mode 1")

                    # GIFT NIFTY snapshot capture
                    if (
                        datetime.now() - self.last_snapshot_check
                    ).total_seconds() > 5:
                        self._capture_gift_nifty_snapshot()
                        self.last_snapshot_check = datetime.now()

            except Exception as e:
                logger.error(f"Worker Loop Error: {e}")
                time.sleep(1.0)

    def _fetch_options_data(self, smc_engine, symbol="NIFTY"):
        """Phase 3: Fetch OHLCV for target option strikes and run SMC.

        2026-11-03 (P1): the focused strike was refetched every 60 s and one
        stale token every cycle, each pulling 30 days of 5m candles over REST.
        SMC is built on 5m bars, so sub-bar polling bought nothing except
        historical-API pressure — the `historical_data` breaker opened most of
        the session and /api/ready sat at 503. Now: focused at most once per
        5m bar, and a stale token only when the focused one was not due.
        """
        timeframe = "FIVE_MINUTE"

        sc = self.cache.symbols.get(symbol)
        if not sc:
            return

        focused = sc.focused_token
        now = datetime.now()
        BAR_SECS = 300  # one 5m bar

        tokens_to_sync_now = []
        if focused and focused in self.target_tokens:
            last_upd = sc.last_fetch_time.get(f"opt_{focused}")
            if not last_upd or (now - last_upd).total_seconds() >= BAR_SECS:
                tokens_to_sync_now.append(focused)

        # Rotation only when the focused token was not due this cycle, and at most
        # once per 15 min per symbol. Picking one stale token every 120s cycle was
        # the single biggest source of historical-API calls (≈1/min) and kept the
        # broker's rate-limit breaker tripping; non-focused tokens now also build
        # their SMC from tick-built bars (P5), so the rotation is a backstop.
        if not tokens_to_sync_now:
            _stale_map = getattr(self, "_last_stale_smc", None)
            if _stale_map is None:
                _stale_map = {}
                self._last_stale_smc = _stale_map
            _last_stale = _stale_map.get(symbol, 0.0)
            if time.time() - _last_stale >= 900:
                stale_tokens = []
                for token in list(self.target_tokens):
                    if token == focused:
                        continue
                    last_upd = sc.last_fetch_time.get(f"opt_{token}")
                    if not last_upd or (now - last_upd).total_seconds() >= 900:
                        stale_tokens.append(token)
                if stale_tokens:
                    stale_tokens.sort(
                        key=lambda t: sc.last_fetch_time.get(f"opt_{t}", datetime.min)
                    )
                    _stale_map[symbol] = time.time()
                    tokens_to_sync_now.extend(stale_tokens[:1])

        if tokens_to_sync_now:
            for t in tokens_to_sync_now:
                self._sync_single_option(t, timeframe, smc_engine, symbol)
                time.sleep(1.0)

    def _sync_single_option(self, token, timeframe, smc_engine, symbol="NIFTY"):
        """Helper to fetch and process a single option's SMC."""
        sc = self.cache.symbols.get(symbol)
        if not sc:
            return
        try:
            # 2026-11-03 (P2): a full 30-day pull is only needed the first time a
            # token is analysed. Refreshes only care about the recent zones, so
            # 5 days (~375 bars) cuts both the broker payload and the extraction
            # cost (~760 ms -> ~200 ms) without losing any tradeable structure.
            _days = 30 if token not in sc.options_ohlc else 5
            fetch_metrics.incr_rest("smc")
            df = self.engine.get_historical_data(token, timeframe, _days, exchange="NFO")

            # 2026-11-03 (P5): the historical endpoint is chronically rate-limited
            # (it is why the breaker kept opening). Fall back to the tick-built
            # 5m bars we now keep for every subscribed contract, so SMC keeps
            # producing instead of silently going empty.
            if df is None or df.empty:
                local = sc.options_ohlc.get(token)
                if local is None or len(local) < 20:
                    return
                df = local.copy()

            # 2026-11-03 (P1): extraction is ~760 ms on 30 days of 5m bars. If the
            # latest bar is the one we already extracted, the features cannot have
            # changed — reuse them and skip the GIL-holding recompute.
            try:
                _last_bar = str(df["time"].iloc[-1])
            except Exception:
                _last_bar = None
            if token in sc.options_smc and _last_bar is not None \
                    and sc.last_fetch_time.get(f"smcbar_{token}") == _last_bar:
                fetch_metrics.incr_smc_cache_hit()
                with self.cache.lock:
                    sc.options_ohlc[token] = df
                    sc.last_fetch_time[f"opt_{token}"] = datetime.now()
                return

            import time as _t
            _t0 = _t.perf_counter()
            smc_features = smc_engine.extract_all(df)
            fetch_metrics.observe_smc_compute((_t.perf_counter() - _t0) * 1000.0)
            with self.cache.lock:
                sc.options_ohlc[token] = df
                sc.options_smc[token] = smc_features
                sc.last_fetch_time[f"opt_{token}"] = datetime.now()
                if _last_bar is not None:
                    sc.last_fetch_time[f"smcbar_{token}"] = _last_bar
        except Exception as e:
            logger.error(f"Error syncing option token {token} ({symbol}): {e}")

    def _backfill_missing_contracts(self, symbol: str, sc, chain: list,
                                    band: int = 15) -> int:
        """Add near-ATM option contracts the broker omitted for this expiry.

        AngelOne's optionGreek response for the near expiry is asymmetric (on
        2026-11-03: 48 CE from 23350 up, 94 PE from 20050 up), so the CE
        premium/OI columns were blank for every strike below the CE window. The
        scrip master has every strike, so build the missing near-ATM ones as
        stubs and let the batch market-data call price them.
        """
        api_client = getattr(self.engine, "api_client", None)
        if api_client is None or not chain:
            return 0
        # A real near-expiry chain has dozens of contracts; a tiny one is a test
        # fixture or a failed fetch — never pad those.
        if len(chain) < 20:
            return 0
        spot = float(getattr(sc, "spot_ltp", 0) or 0) or float(getattr(sc, "last_close", 0) or 0)
        if spot <= 0:
            return 0

        existing = set()
        strikes = set()
        for c in chain:
            try:
                k = int(float(c.get("strikePrice", 0) or 0))
            except (TypeError, ValueError):
                continue
            if k <= 0:
                continue
            existing.add((k, str(c.get("optionType", "")).upper()))
            strikes.add(k)
        if not existing:
            return 0

        expiry = chain[0].get("expiry") or chain[0].get("expiry_date")
        if not expiry:
            return 0

        # Strike step: median gap of the strikes we do have (50 for NIFTY, 100
        # for BANKNIFTY) — measured, not hard-coded.
        ordered = sorted(strikes)
        gaps = [b - a for a, b in zip(ordered, ordered[1:]) if b > a]
        step = min(gaps) if gaps else (100 if symbol == "BANKNIFTY" else 50)
        if step <= 0:
            return 0

        atm = round(spot / step) * step
        added = 0
        for k in range(atm - band * step, atm + band * step + 1, step):
            for opt_type in ("CE", "PE"):
                if (k, opt_type) in existing:
                    continue
                try:
                    token = api_client.get_token_for_option(symbol, expiry, k, opt_type)
                except Exception:
                    token = None
                # Only a real broker token (string / int) may be added — a mock or
                # a None must never inject a phantom contract into the chain.
                if not isinstance(token, (str, int)) or isinstance(token, bool):
                    continue
                if not str(token).strip():
                    continue
                chain.append({
                    "strikePrice": float(k),
                    "optionType": opt_type,
                    "expiry": expiry,
                    "token": str(token),
                    "name": symbol,
                    "ltp": None,
                    "oi": 0,
                    "ltp_source": "MISSING",
                    "ltp_age_secs": None,
                })
                existing.add((k, opt_type))
                added += 1
        return added

    def _persist_live_candles(self):
        """Upsert today's closed 5m index bars built from websocket ticks.

        2026-11-03: `_fetch_index_data` was the only writer of
        `intraday_candles_5m`. When AngelOne rate-limited the historical API the
        breaker stayed open, so the DB kept only the bars fetched before the
        limit (2026-11-03: 09:15–09:30) — and every chart reload after that
        silently lost the rest of the session's candles. The live bars already
        exist in `sc.ohlc` (tick-built), so persist them every minute as a
        path that does not depend on the REST historical endpoint.
        """
        if not _is_market_hours():
            return
        ist = pytz.timezone("Asia/Kolkata")
        now_ist = datetime.now(ist).replace(tzinfo=None)
        cur_bar = now_ist.replace(
            minute=(now_ist.minute // 5) * 5, second=0, microsecond=0
        )
        for symbol in SUPPORTED_SYMBOLS:
            sc = self.cache.symbols.get(symbol)
            if sc is None:
                continue
            ticker_id = self.engine.ticker_map.get(symbol, 1)
            try:
                with self.cache.lock:
                    df = sc.ohlc
                    if df is None or df.empty or len(df) < 2:
                        continue
                    # Whole current session, not just the last few bars: the
                    # exchange REST merge has been observed writing a different
                    # session's prices onto today's timestamps, so re-asserting
                    # every tick-built bar each minute self-heals the DB.
                    recent = df.tail(100).copy()
                recent["time"] = pd.to_datetime(recent["time"])
                if recent["time"].dt.tz is not None:
                    recent["time"] = (
                        recent["time"].dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)
                    )
                closed = recent[(recent["time"] < cur_bar) &
                                (recent["time"] >= now_ist.replace(hour=9, minute=15,
                                                                   second=0, microsecond=0))]
                if closed.empty:
                    continue
                rows = [
                    (
                        ist.localize(row["time"]),
                        ticker_id,
                        float(row["open"]),
                        float(row["high"]),
                        float(row["low"]),
                        float(row["close"]),
                        int(float(row.get("volume", 0) or 0)),
                    )
                    for _, row in closed.iterrows()
                ]
                self.engine.db.insert_optimized_candles(ticker_id, rows)
                logger.debug(
                    "[LIVE-CANDLE-PERSIST] %s: upserted %d closed bars (last %s)",
                    symbol, len(rows), closed["time"].iloc[-1],
                )
            except Exception as exc:
                logger.debug("[LIVE-CANDLE-PERSIST] %s failed: %s", symbol, exc)

    def _fetch_index_data(self, iteration=None, symbol="NIFTY"):
        """WS-only mode: no REST API calls. Loads historical from DB, gap-fills, keeps SSE alive."""
        sc = self.cache.symbols.get(symbol)
        if not sc:
            return

        token = self.engine.supported_indices.get(symbol)
        if not token:
            logger.warning(f"No token found for symbol {symbol}")
            return

        ticker_id = self.engine.ticker_map.get(symbol, 1)

        # Fallback: load historical data from DB when cache is empty
        if sc.ohlc.empty:
            try:
                db_candles = self.engine.db.get_optimized_ohlc(
                    ticker_id,
                    datetime.now() - timedelta(days=90),
                    datetime.now(),
                    limit=15000,
                )
                if not db_candles.empty:
                    if "timestamp" in db_candles.columns:
                        db_candles = db_candles.rename(columns={"timestamp": "time"})
                    db_candles["time"] = pd.to_datetime(db_candles["time"])
                    if db_candles["time"].dt.tz is not None:
                        db_candles["time"] = db_candles["time"].dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)
                    sc.ohlc = db_candles
                    logger.info(
                        f"[{symbol}] Loaded {len(db_candles)} historical candles from DB"
                    )
                    if len(sc.ohlc) > 1:
                        _times = pd.to_datetime(sc.ohlc["time"])
                        _gaps = _times.diff().dt.total_seconds()
                        _gap_indices = _gaps[_gaps > 310].index
                        _fill_rows = []
                        for _idx in _gap_indices:
                            if _idx > 0:
                                _gap_start = _times.iloc[_idx - 1] + pd.Timedelta(minutes=5)
                                _gap_end = _times.iloc[_idx]
                                _fill_times = pd.date_range(
                                    start=_gap_start,
                                    end=_gap_end - pd.Timedelta(minutes=5),
                                    freq="5min",
                                )
                                _prev_close = sc.ohlc.iloc[_idx - 1]["close"]
                                for _ft in _fill_times:
                                    _fill_rows.append({
                                        "time": _ft,
                                        "open": _prev_close,
                                        "high": _prev_close,
                                        "low": _prev_close,
                                        "close": _prev_close,
                                        "volume": 0,
                                    })
                        if _fill_rows:
                            _fill_df = pd.DataFrame(_fill_rows)
                            sc.ohlc = pd.concat(
                                [sc.ohlc, _fill_df], ignore_index=True
                            ).sort_values("time").tail(1500)
                            logger.debug(
                                f"[TRACE:D12] Gap-fill (DB load) — symbol={symbol} filled={len(_fill_rows)} gap_indices={len(_gap_indices)}"
                            )
            except Exception as db_err:
                logger.error(
                    f"[{symbol}] Failed to load historical candles from DB: {db_err}"
                )

        # Unconditional gap-fill: runs every 30s to fill gaps in DB-loaded candles
        if not sc.ohlc.empty and len(sc.ohlc) > 1:
            now_s = datetime.now().timestamp()
            last_gap_fill = getattr(self, f"_last_gap_fill_{symbol}", 0)
            if now_s - last_gap_fill >= 30:
                setattr(self, f"_last_gap_fill_{symbol}", now_s)
                with self.cache.lock:
                    try:
                        _times_arr = pd.to_datetime(sc.ohlc["time"])
                        _gaps_arr = _times_arr.diff().dt.total_seconds()
                        _gap_positions = [pos for pos, gap in enumerate(_gaps_arr) if pos > 0 and gap > 310]
                        if _gap_positions:
                            _fill_rows = []
                            for pos in _gap_positions:
                                try:
                                    _gap_start = _times_arr.iloc[pos - 1] + pd.Timedelta(minutes=5)
                                    _gap_end = _times_arr.iloc[pos]
                                    _raw_fill_times = pd.date_range(
                                        start=_gap_start,
                                        end=_gap_end - pd.Timedelta(minutes=5),
                                        freq="5min",
                                    )
                                    _fill_times = _raw_fill_times[
                                        (_raw_fill_times.dayofweek < 5) &
                                        (_raw_fill_times.hour * 60 + _raw_fill_times.minute >= 9 * 60 + 15) &
                                        (_raw_fill_times.hour * 60 + _raw_fill_times.minute <= 15 * 60 + 30)
                                    ]
                                    _prev_close = sc.ohlc.iloc[pos - 1]["close"]
                                    for _ft in _fill_times:
                                        _fill_rows.append({
                                            "time": _ft,
                                            "open": _prev_close,
                                            "high": _prev_close,
                                            "low": _prev_close,
                                            "close": _prev_close,
                                            "volume": 0,
                                        })
                                except Exception as _gap_err:
                                    logger.debug(f"[{symbol}] Gap-fill row skipped: {_gap_err}")
                            if _fill_rows:
                                _fill_df = pd.DataFrame(_fill_rows)
                                sc.ohlc = pd.concat(
                                    [sc.ohlc, _fill_df], ignore_index=True
                                ).sort_values("time").tail(1500)
                                logger.debug(
                                    f"[TRACE:D12] Gap-fill (unconditional) — symbol={symbol} filled={len(_fill_rows)}"
                                )
                    except Exception as gf_err:
                        logger.debug(
                            f"[{symbol}] Gap-fill pass failed (non-critical): {gf_err}"
                        )
        # REST candle merge: fetch today's exchange candles during market hours.
        # Previously this only ran when sc.ohlc was EMPTY, so after loading
        # historical data from DB, today's intraday bars were never fetched —
        # leaving only 1 candle for today (the current WS live bar).
        # Fix: run every 5 minutes during market hours to merge closed bars.
        rest_key = f"rest_ohlc_merge_{symbol}"
        _now_ist = datetime.now(pytz.timezone("Asia/Kolkata"))
        _in_market_hours = _is_market_hours()

        # Rate-limit: REST candle merge every 5 minutes (Phase 5: was 120 s; the
        # websocket live bar is the intraday source, REST only closes gaps).
        _last_rest_fetch = getattr(self, f"_last_rest_fetch_{symbol}", 0)
        _rest_fetch_due = (time.time() - _last_rest_fetch) >= 300  # 300s

        first_fetch = sc.ohlc.empty
        try:
            _today_missing = not first_fetch and pd.to_datetime(sc.ohlc["time"].iloc[-1]).date() < _now_ist.date()
        except Exception:
            _today_missing = False
        should_fetch = first_fetch or _today_missing or (_in_market_hours and _rest_fetch_due)

        if should_fetch and not self.cache.is_cooling(rest_key):
            try:
                tok = self.engine.supported_indices.get(symbol)
                if tok:
                    # 2026-11-03: skip_cooldown was hard-coded True here, which
                    # defeated the rate-limit cooldown set by
                    # historical_fetcher whenever AngelOne answered "exceeding
                    # access rate" — every 120 s this job poked the API again and
                    # re-opened the breaker. Only a cold start (no candles yet)
                    # is allowed to bypass the cooldown.
                    rest_df = self.engine.get_historical_data(
                        tok, "FIVE_MINUTE", 2, exchange="NSE",
                        skip_cooldown=first_fetch,
                    )
                    # Merge BEES volume for real trading volume
                    _bees_token = self.engine.volume_proxies.get(tok)
                    if _bees_token:
                        _bees_df = self.engine.get_historical_data(_bees_token, "FIVE_MINUTE", 2, exchange="NSE")
                        if _bees_df is not None and not _bees_df.empty:
                            _bees_df["time"] = pd.to_datetime(_bees_df["time"])
                            if _bees_df["time"].dt.tz is not None:
                                _bees_df["time"] = _bees_df["time"].dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)
                            _bees_vol = dict(zip(_bees_df["time"].astype(str), _bees_df["volume"]))
                            rest_df["volume"] = rest_df["time"].astype(str).map(_bees_vol).fillna(0).astype(int)
                    if rest_df is not None and not rest_df.empty:
                        if "timestamp" in rest_df.columns:
                            rest_df = rest_df.rename(columns={"timestamp": "time"})
                        rest_df["time"] = pd.to_datetime(rest_df["time"])
                        if rest_df["time"].dt.tz is not None:
                            rest_df["time"] = rest_df["time"].dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)
                        rest_df = rest_df.sort_values("time")
                        # Keep only market-hours candles (REST API only returns trading days)
                        rest_df = rest_df[
                            (rest_df["time"].dt.hour * 60 + rest_df["time"].dt.minute >= 9 * 60 + 15) &
                            (rest_df["time"].dt.hour * 60 + rest_df["time"].dt.minute <= 15 * 60 + 30)
                        ]
                        # 2026-11-03: AngelOne answers AB1012 ("To datetime can't
                        # be greater than current datetime") when its clock lags,
                        # and historical_fetcher then retreats a day — silently
                        # returning the *previous* session. While the market is
                        # open only today's bars may be merged/inserted.
                        if _in_market_hours:
                            _today_ist = _now_ist.date()
                            _before_rows = len(rest_df)
                            rest_df = rest_df[rest_df["time"].dt.date == _today_ist]
                            if _before_rows and rest_df.empty:
                                logger.info(
                                    "[REST-MERGE] %s: exchange candles are not from today "
                                    "(API clock lag / AB1012 retreat) — keeping tick-built bars",
                                    symbol,
                                )
                        if not rest_df.empty:
                            try:
                                _now_ts = _now_ist.replace(tzinfo=None)
                                _current_bar_start = _now_ts.replace(
                                    minute=(_now_ts.minute // 5) * 5,
                                    second=0, microsecond=0
                                )
                                closed_df = rest_df[rest_df["time"] < _current_bar_start]
                                # 2026-11-03: never let a REST frame overwrite a
                                # live bar whose close disagrees materially. The
                                # exchange call has returned a *previous* session
                                # on today's timestamps (NIFTY 23,440.8 =
                                # yesterday's close vs 23,632 live), which wiped
                                # five tick-built 5m bars and poisoned today's
                                # range + vol bands. >0.5 % disagreement = keep ours.
                                if not closed_df.empty:
                                    try:
                                        with self.cache.lock:
                                            _live = sc.ohlc.copy() if sc.ohlc is not None else None
                                        if _live is not None and not _live.empty:
                                            _live["time"] = pd.to_datetime(_live["time"])
                                            if _live["time"].dt.tz is not None:
                                                _live["time"] = (
                                                    _live["time"].dt.tz_convert("Asia/Kolkata")
                                                    .dt.tz_localize(None)
                                                )
                                            _live_close = dict(zip(_live["time"], _live["close"]))
                                            _keep = []
                                            for _, _r in closed_df.iterrows():
                                                _ref = _live_close.get(_r["time"])
                                                if (_ref is None or not _ref
                                                        or abs(float(_r["close"]) - float(_ref))
                                                        / float(_ref) <= 0.005):
                                                    _keep.append(_r)
                                            if len(_keep) != len(closed_df):
                                                logger.warning(
                                                    "[REST-MERGE] %s: dropped %d REST bars that "
                                                    "disagreed >0.5%% with the live tick bars",
                                                    symbol, len(closed_df) - len(_keep),
                                                )
                                            closed_df = pd.DataFrame(_keep)
                                    except Exception as _cmp_err:
                                        logger.debug("[REST-MERGE] close-guard skipped: %s", _cmp_err)
                                if not closed_df.empty:
                                    db_rows = [
                                        (
                                            pytz.timezone("Asia/Kolkata").localize(row["time"]),
                                            ticker_id,
                                            float(row["open"]),
                                            float(row["high"]),
                                            float(row["low"]),
                                            float(row["close"]),
                                            int(float(row.get("volume", 0) or 0)),
                                        )
                                        for _, row in closed_df.iterrows()
                                    ]
                                    self.engine.db.insert_optimized_candles(ticker_id, db_rows)
                                    logger.info(
                                        f"[REST-MERGE] {symbol}: inserted {len(db_rows)} closed bars into DB"
                                    )
                            except Exception as db_err:
                                logger.info(f"[REST-MERGE] {symbol} DB insert error (non-critical): {db_err}")

                            with self.cache.lock:
                                existing = sc.ohlc
                                if not existing.empty:
                                    existing["time"] = pd.to_datetime(existing["time"])
                                    if existing["time"].dt.tz is not None:
                                        existing["time"] = existing["time"].dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)
                                    # Skip only the single last timestamp from existing (WS live candle)
                                    last_exist_time = existing["time"].iloc[-1]
                                    rest_to_merge = rest_df[rest_df["time"] != last_exist_time]
                                    if not rest_to_merge.empty:
                                        _b4 = existing.head(5)[["time", "open", "high", "low", "close"]].copy()
                                        _b4["time"] = _b4["time"].dt.strftime("%H:%M")
                                        _b4_rows = _b4.to_string(index=False).replace("\n", " | ")
                                        _r4 = rest_to_merge.head(3)[["time", "open", "high", "low", "close"]].copy()
                                        _r4["time"] = _r4["time"].dt.strftime("%H:%M")
                                        _r4_rows = _r4.to_string(index=False).replace("\n", " | ")
                                        logger.info(
                                            f"[REST-MERGE] {symbol}: existing({len(existing)}) first_5=[{_b4_rows}]"
                                        )
                                        logger.info(
                                            f"[REST-MERGE-TRACE] {symbol}: REST first_3=[{_r4_rows}]"
                                        )
                                        # Detect full WS → REST overwrite before merge
                                        _overlap = existing[existing["time"].isin(rest_to_merge["time"])]
                                        if not _overlap.empty:
                                            _overlap_times = _overlap["time"].dt.strftime("%H:%M").tolist()
                                            _merged_check = rest_to_merge[rest_to_merge["time"].isin(_overlap["time"])]
                                            _ohc_changes = []
                                            for _, _erow in _overlap.iterrows():
                                                _rrow = _merged_check[_merged_check["time"] == _erow["time"]]
                                                if not _rrow.empty:
                                                    _rrow = _rrow.iloc[0]
                                                    _diffs = []
                                                    for _col in ["open", "high", "low", "close"]:
                                                        if float(_erow[_col]) != float(_rrow[_col]):
                                                            _diffs.append(f"{_col}:{float(_erow[_col]):.1f}->{float(_rrow[_col]):.1f}")
                                                    if _diffs:
                                                        _ohc_changes.append(f"{_erow['time'].strftime('%H:%M')}({','.join(_diffs)})")
                                            logger.info(
                                                f"[REST-MERGE-OVERWRITE] {symbol}: WS candles overwritten by REST — "
                                                f"overlap_count={len(_overlap)} "
                                                f"overlap_times={_overlap_times[:10]} "
                                                f"changed_candles={_ohc_changes[:5]}"
                                            )
                                        else:
                                            logger.info(
                                                f"[REST-MERGE-OVERWRITE] {symbol}: NO overlap — REST only adds new timestamps"
                                            )
                                        merged = pd.concat([existing, rest_to_merge], ignore_index=True)
                                        merged = merged.drop_duplicates(subset="time", keep="last")
                                        merged = merged.sort_values("time").tail(1500).reset_index(drop=True)
                                        _a4 = merged.head(5)[["time", "open", "high", "low", "close"]].copy()
                                        _a4["time"] = _a4["time"].dt.strftime("%H:%M")
                                        _a4_rows = _a4.to_string(index=False).replace("\n", " | ")
                                        sc.ohlc = merged
                                        sc.last_close = float(merged["close"].iloc[-1])
                                        logger.info(
                                            f"[REST-MERGE-TRACE] {symbol}: merged first_5=[{_a4_rows}] (existing={len(existing)}+rest={len(rest_to_merge)})"
                                        )
                                        logger.info(
                                            f"[REST-MERGE] {symbol}: merged {len(rest_to_merge)} exchange candles "
                                            f"(total={len(sc.ohlc)})"
                                        )
                                        # Detect first-candle open overwrite
                                        if not existing.empty and not merged.empty:
                                            _eo = float(existing["open"].iloc[0])
                                            _mo = float(merged["open"].iloc[0])
                                            if _eo != _mo:
                                                logger.warning(
                                                    f"[REST-MERGE-OVERWRITE] {symbol} FIRST CANDLE OPEN changed "
                                                    f"{_eo} -> {_mo} (existing_time={existing['time'].iloc[0]})"
                                                )
                                else:
                                    sc.ohlc = rest_df
                                    sc.last_close = float(rest_df["close"].iloc[-1])
                                    logger.info(f"[REST-MERGE] {symbol}: loaded {len(rest_df)} exchange candles from API")

                            # Record successful fetch time
                            setattr(self, f"_last_rest_fetch_{symbol}", time.time())
                            setattr(self, f"_rest_retried_{symbol}", False)

            except Exception as rest_err:
                err_msg = str(rest_err)
                if "AB1019" in err_msg or "429" in err_msg or "rate" in err_msg.lower():
                    _rest_retried = getattr(self, f"_rest_retried_{symbol}", False)
                    if not _rest_retried:
                        setattr(self, f"_rest_retried_{symbol}", True)
                        logger.info(
                            f"[REST-MERGE] {symbol}: rate-limited, will retry next cycle"
                        )
                    else:
                        self.cache.set_cooldown(rest_key, 60)
                        logger.warning(
                            f"[REST-MERGE] {symbol} RATE LIMITED (retry failed) — "
                            f"cooling down for 60s"
                        )
                    # DB fallback: when REST is rate-limited, reload today's candles from DB.
                    # REST inserts closed bars to DB on success; DB may have newer candles
                    # than sc.ohlc (e.g., from a prior successful REST call).
                    try:
                        _db_today = self.engine.db.get_optimized_ohlc(
                            ticker_id,
                            datetime.now() - timedelta(days=1),
                            datetime.now(),
                            limit=5000,
                        )
                        if not _db_today.empty:
                            if "timestamp" in _db_today.columns:
                                _db_today = _db_today.rename(columns={"timestamp": "time"})
                            _db_today["time"] = pd.to_datetime(_db_today["time"])
                            if _db_today["time"].dt.tz is not None:
                                _db_today["time"] = _db_today["time"].dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)
                            # Filter to today IST only
                            _ist_now = datetime.now(pytz.timezone("Asia/Kolkata"))
                            _today_date = _ist_now.date()
                            _db_today = _db_today[
                                pd.to_datetime(_db_today["time"]).dt.date == _today_date
                            ]
                            _db_today = _db_today[
                                (_db_today["time"].dt.hour * 60 + _db_today["time"].dt.minute >= 9 * 60 + 15) &
                                (_db_today["time"].dt.hour * 60 + _db_today["time"].dt.minute <= 15 * 60 + 30)
                            ]
                            if not _db_today.empty:
                                with self.cache.lock:
                                    _existing = sc.ohlc
                                    if not _existing.empty:
                                        # Preserve the current live WS bar (last row)
                                        _live_bar = _existing.iloc[[-1]].copy()
                                        _live_time = pd.to_datetime(_live_bar["time"].iloc[0])
                                        _db_no_live = _db_today[pd.to_datetime(_db_today["time"]) != _live_time]
                                        if not _db_no_live.empty:
                                            _merged_db = pd.concat([_db_no_live, _live_bar], ignore_index=True)
                                            _merged_db = _merged_db.drop_duplicates(subset="time", keep="last")
                                            _merged_db = _merged_db.sort_values("time").reset_index(drop=True)
                                            sc.ohlc = _merged_db
                                            logger.info(
                                                f"[DB-FALLBACK] {symbol}: refreshed {len(_db_no_live)} closed bars from DB "
                                                f"(rate-limit fallback, total={len(_merged_db)})"
                                            )
                                    else:
                                        sc.ohlc = _db_today.sort_values("time").reset_index(drop=True)
                                        logger.info(
                                            f"[DB-FALLBACK] {symbol}: loaded {len(_db_today)} bars from DB (no existing cache)"
                                        )
                    except Exception as _db_fb_err:
                        logger.debug(f"[DB-FALLBACK] {symbol} DB fallback failed (non-critical): {_db_fb_err}")
                else:
                    logger.debug(f"[REST-MERGE] {symbol} fetch error (non-critical): {err_msg[:120]}")
        elif not _in_market_hours and not first_fetch:
            # Outside market hours with populated cache: clear cooldown so we're ready at open
            self.cache.cooldowns.pop(rest_key, None)

        # Keep a rolling window of 500 candles for SMC extraction context.
        # The SMC extractor requires >= 50 candles (smc_extractor.py:335) and
        # needs multi-session history to find BOS/MSS/OB/FVG patterns. A single
        # trading session often lacks enough structural history.
        # The frontend builds its own OHLC from individual SSE candle events
        # (signalStore.js:7-83), so this does not affect the chart display.
        if not sc.ohlc.empty:
            _pre_count = len(sc.ohlc)
            sc.ohlc = sc.ohlc.tail(5000).reset_index(drop=True)
            _post_count = len(sc.ohlc)
            if _pre_count != _post_count:
                logger.info(
                    f"[OHLC-TRIM] {symbol} capped at 5000 candles "
                    f"(dropped {_pre_count - _post_count} old candles)"
                )

        # SPOT-FALLBACK: Zero spot_ltp only when WS is truly stale.
        # Bug B fix: threshold increased from 30s → 90s. NIFTY spot index can
        # have 30–60 s gaps when price is flat (AngelOne only pushes on change).
        # A 30 s threshold caused spot_ltp to be zeroed mid-session, making
        # the SSE stream emit price=0 which the frontend's guard (price > 0)
        # dropped — visually freezing the price display.
        # We also never zero a non-zero spot_ltp; only clear when truly stale.
        _stale_threshold = timedelta(seconds=90)
        _now = datetime.now(pytz.timezone("Asia/Kolkata"))
        last_tick_attr = f"last_index_tick_{symbol}"
        _last_tick = getattr(self, last_tick_attr, None)
        _truly_stale = (
            _last_tick is None
            or (_now - _last_tick) > _stale_threshold
        )
        if _truly_stale and sc.spot_ltp == 0:
            # Already zero and stale — leave as 0 (no further action needed)
            pass
        elif _truly_stale and sc.spot_ltp > 0:
            logger.warning(
                f"[SPOT-STALE] {symbol} last tick {(_now - _last_tick).total_seconds():.0f}s ago — "
                f"spot_ltp={sc.spot_ltp} preserved (WS may have paused)"
            )
            # Do NOT zero: keep the last known price so SSE keeps streaming
            # real data. The price just hasn't changed for > 90s.

        # LIVE-CACHE snapshot: print every 30s for phone cross-check
        if symbol == "NIFTY":
            _nifty_sc = self.cache.symbols.get("NIFTY")
            _bnifty_sc = self.cache.symbols.get("BANKNIFTY")
            _n_ltp = f"{_nifty_sc.spot_ltp:.2f}" if _nifty_sc else "N/A"
            _b_ltp = f"{_bnifty_sc.spot_ltp:.2f}" if _bnifty_sc else "N/A"
            _n_age = getattr(self, "last_index_tick_NIFTY", None)
            _b_age = getattr(self, "last_index_tick_BANKNIFTY", None)
            _n_sec = f"{(datetime.now(pytz.timezone('Asia/Kolkata')) - _n_age).total_seconds():.0f}s" if _n_age else "?"
            _b_sec = f"{(datetime.now(pytz.timezone('Asia/Kolkata')) - _b_age).total_seconds():.0f}s" if _b_age else "?"
            logger.info(f"[CACHE-SNAP] NIFTY={_n_ltp} last_tick={_n_sec} ago | BANKNIFTY={_b_ltp} last_tick={_b_sec} ago")

    def _fetch_vix(self):
        import yfinance as yf
        import pandas as pd
        try:
            data = yf.download("^INDIAVIX", period="5d", interval="1d", progress=False, timeout=15)
            if data is not None and len(data) > 0:
                close = data["Close"].iloc[-1]
                if isinstance(close, pd.Series):
                    close = close.iloc[-1]
                df = pd.DataFrame([{"close": float(close), "time": data.index[-1]}])
                self._last_successful_vix_df = df.copy()
                with self.cache.lock:
                    self.cache.vix_ohlc = df
                logger.info(f"VIX: yfinance ^INDIAVIX = {float(close):.2f}")
            else:
                raise ValueError("yfinance returned empty DataFrame")
        except Exception as e:
            logger.debug(f"VIX yfinance failed: {e}")
            if getattr(self, "_last_successful_vix_df", None) is not None:
                last_val = float(self._last_successful_vix_df["close"].iloc[-1])
                logger.warning(f"VIX using cached: {last_val:.2f}")
                with self.cache.lock:
                    self.cache.vix_ohlc = self._last_successful_vix_df.copy()
            else:
                fallback = pd.DataFrame([{"close": 15.0}])
                self._last_successful_vix_df = fallback.copy()
                with self.cache.lock:
                    self.cache.vix_ohlc = fallback
                logger.info("VIX using fallback: 15.0")

    def _apply_vix_rate_limit_backoff(self):
        if not hasattr(self, "_vix_rate_limit_count"):
            self._vix_rate_limit_count = 0
            self._vix_last_rate_limit_time = None

        now = datetime.now()
        if (
            self._vix_last_rate_limit_time
            and (now - self._vix_last_rate_limit_time).total_seconds() > 300
        ):
            self._vix_rate_limit_count = 0

        self._vix_rate_limit_count += 1
        self._vix_last_rate_limit_time = now

        backoff_seconds = min(30 * (2 ** (self._vix_rate_limit_count - 1)), 120)

        logger.warning(
            f"📊 VIX Rate Limit #{self._vix_rate_limit_count}: "
            f"Waiting {backoff_seconds}s before retry"
        )
        self.cache.set_cooldown("vix_fetch", backoff_seconds)

    def _record_vix_fetch_success(self):
        if hasattr(self, "_vix_rate_limit_count"):
            if self._vix_rate_limit_count > 0:
                logger.info(
                    f"✓ VIX Rate limit recovered after {self._vix_rate_limit_count} attempts"
                )
            self._vix_rate_limit_count = 0

    def _capture_gift_nifty_snapshot(self):
        now = datetime.now(pytz.timezone("Asia/Kolkata"))
        current_time = now.strftime("%H:%M")

        snapshot_times = {
            "18:30": {"label": "NSE_CLOSE", "window_mins": 30},
            "22:00": {"label": "US_OPEN", "window_mins": 30},
            "06:00": {"label": "ASIA_LOCKED", "window_mins": 30},
            "08:45": {"label": "PRE_MARKET", "window_mins": 30},
        }

        time_match = False
        target_time = None
        for snap_time, snap_config in snapshot_times.items():
            snap_hour, snap_minute = map(int, snap_time.split(":"))
            curr_hour, curr_minute = map(int, current_time.split(":"))

            time_diff_mins = (curr_hour * 60 + curr_minute) - (snap_hour * 60 + snap_minute)

            window = snap_config["window_mins"]
            if abs(time_diff_mins) <= window:
                time_match = True
                target_time = snap_time
                break

        if not time_match:
            return

        try:
            with self.cache.lock:
                existing_snapshot = self.cache.gift_nifty_snapshots.get(target_time)
                if existing_snapshot and existing_snapshot.get("timestamp"):
                    last_snapshot_time = existing_snapshot.get("timestamp")
                    if isinstance(last_snapshot_time, datetime):
                        if (now - last_snapshot_time).total_seconds() < 120:
                            logger.debug(
                                f"Snapshot {snapshot_times[target_time]['label']} "
                                f"already captured recently, skipping"
                            )
                            return

                gift_ltp = self.cache.gift_nifty_ltp or 0
                nifty_sc = self.cache.symbols.get("NIFTY")
                spot_ltp = nifty_sc.spot_ltp if nifty_sc else 0

                snapshot_data = {
                    "gift_price": gift_ltp,
                    "spot_price": spot_ltp,
                    "premium": gift_ltp - spot_ltp if (gift_ltp and spot_ltp) else 0,
                    "timestamp": now,
                    "label": snapshot_times[target_time]["label"],
                }

                self.cache.gift_nifty_snapshots[target_time] = snapshot_data
                if target_time == "08:45" and gift_ltp > 0:
                    self.cache.gift_nifty_prev_close = gift_ltp
                logger.info(
                    f"📸 Snapshot {snapshot_times[target_time]['label']} @ {target_time}: "
                    f"GIFT={gift_ltp:,.0f} | Spot={spot_ltp:,.0f} "
                    f"| Premium={snapshot_data['premium']:+.0f}"
                )
        except Exception as e:
            logger.debug(f"Snapshot capture error (non-critical): {e}")

    def _fetch_fii_dii_data(self):
        try:
            last_fii = self.cache.last_fii_fetch
            fii_stale = (
                last_fii is None or (datetime.now() - last_fii).total_seconds() > 3600
            )
            if not fii_stale:
                return
            fii_result = self.engine.nse_fetcher.fetch_fii_dii_data()
            if not fii_result:
                logger.debug("FII/DII fetch returned None — using previous cache or neutral score")
                return
            with self.cache.lock:
                self.cache.fii_data = fii_result
                self.cache.last_fii_fetch = datetime.now()
            fii_net = fii_result.get("cash", {}).get("fii_net", 0)
            dii_net = fii_result.get("cash", {}).get("dii_net", 0)
            fut_cr = fii_result.get("fii_index_futures_cr", 0)
            logger.info(
                f"FII/DII (StockEdge): FII Cash Rs{fii_net:.0f}cr | "
                f"DII Cash Rs{dii_net:.0f}cr | FII Fut Rs{fut_cr:.0f}cr"
            )
            try:
                ist_today = datetime.now(pytz.timezone("Asia/Kolkata")).date()
                self.engine.db.save_fii_dii_daily(
                    ist_today, fii_net, dii_net, fut_cr, fii_result.get("options_oi"),
                    fii_index_options_cr=fii_result.get("fii_index_options_cr"),
                    fii_stock_futures_cr=fii_result.get("fii_stock_futures_cr"),
                    fii_stock_options_cr=fii_result.get("fii_stock_options_cr"),
                )
            except Exception as e:
                logger.debug(f"[ANALYTICS] FII/DII persist failed: {e}")
            try:
                from src.strategies.next_day_predictor import NextDayPredictor
                predictor = NextDayPredictor()
                oi_data = {}
                with self.cache.lock:
                    from src.strategies.oi_scanner import OptionChainScanner
                    nifty_sc = self.cache.symbols.get("NIFTY")
                    greeks_chain = nifty_sc.greeks_chain if nifty_sc else []
                    if greeks_chain:
                        scanner = OptionChainScanner()
                        oi_data = scanner.scan(greeks_chain)
                    vix_close = (
                        self.cache.vix_ohlc["close"].iloc[-1]
                        if not self.cache.vix_ohlc.empty
                        else 15.0
                    )
                pred = predictor.predict(
                    snapshot=fii_result,
                    oi_data=oi_data,
                    vix_today=vix_close,
                    vix_yesterday=self.cache.previous_vix_close,
                    prev_snapshot=self.cache.previous_fii_data,
                )
                with self.cache.lock:
                    self.cache.next_day_prediction = pred
                    self.cache.previous_fii_data = fii_result
                    self.cache.previous_vix_close = vix_close
                logger.info(
                    f"Next-Day Forecast: {pred['direction']} "
                    f"{pred['probability']}% ({pred['confidence']})"
                )
            except Exception as pred_err:
                logger.debug(f"Next-day predictor skipped: {pred_err}")
        except Exception as e:
            logger.debug(f"FII/DII refresh skipped (non-critical): {e}")

    def _fetch_global_markets(self):
        try:
            markets_data = self.markets_fetcher.fetch_all_sync()
            with self.cache.lock:
                self.cache.global_markets = markets_data or {}
                self.cache.global_markets_last_update = datetime.now()
                self.cache.global_markets_quality = "OK" if markets_data else "STALE"
            logger.debug(f"Global markets updated: {len(markets_data or {})} indices")
        except Exception as e:
            logger.debug(f"Global markets fetch error (non-critical): {e}")
            with self.cache.lock:
                self.cache.global_markets_quality = "ERROR"

    # ── Scheduler-friendly wrappers (process ALL symbols) ──────────
    def _fetch_historical_all(self):
        """Sequential index + options fetch. Replaces both old jobs.
        Peak: < 2 calls/sec, well under AngelOne 3/sec limit."""
        for _sym in SUPPORTED_SYMBOLS:
            self._fetch_index_data(symbol=_sym)
            time.sleep(1.0)
        for _sym in SUPPORTED_SYMBOLS:
            self._fetch_options_data(self.smc_engine, symbol=_sym)
            time.sleep(1.0)

    def _fetch_greeks_all(self):
        import time
        for _sym in SUPPORTED_SYMBOLS:
            _t0 = time.perf_counter()
            self._fetch_greeks(symbol=_sym)
            fetch_metrics.set_greeks_fetch_ms((time.perf_counter() - _t0) * 1000.0)
            time.sleep(0.5)
        self._compute_eife_all()

    _FUT_OI_WINDOW_SECS = 1800  # 30-minute rolling window for buildup pattern

    def _fetch_futures_oi(self) -> None:
        """Fetch near-month NIFTY/BANKNIFTY Futures OI every 120s.
        Compares current OI to 30-min-ago OI to classify institutional buildup pattern.
        """
        if not _is_market_hours():
            return
        try:
            tokens_for_fetch: dict[str, str] = {}

            # NIFTY FUT token — already lazily resolved by engine
            nifty_token = self.engine.get_gift_nifty_token()
            if nifty_token:
                tokens_for_fetch["nifty"] = str(nifty_token)

            # BANKNIFTY FUT token — resolve once from ScripMaster
            if not self._banknifty_fut_token:
                try:
                    sc_df = self.engine.api_client.scrip_master.df
                    if sc_df is not None and not sc_df.empty:
                        mask = (
                            (sc_df["name"] == "BANKNIFTY")
                            & (sc_df["instrumenttype"] == "FUTIDX")
                        )
                        bn = sc_df[mask].copy()
                        bn["expiry_date"] = pd.to_datetime(
                            bn["expiry"], format="%d%b%Y", errors="coerce"
                        )
                        bn = bn.dropna(subset=["expiry_date"]).sort_values("expiry_date")
                        if not bn.empty:
                            self._banknifty_fut_token = str(bn.iloc[0]["token"])
                            logger.info("[FUT OI] BANKNIFTY token resolved: %s", self._banknifty_fut_token)
                except Exception as _te:
                    logger.debug("[FUT OI] BANKNIFTY token resolve failed: %s", _te)

            if self._banknifty_fut_token:
                tokens_for_fetch["banknifty"] = self._banknifty_fut_token

            if not tokens_for_fetch:
                return

            now_ts = time.time()
            token_to_symbol = {v: k for k, v in tokens_for_fetch.items()}
            # API call OUTSIDE the lock — never hold the lock during I/O
            from scripts.engine.fetch_metrics import fetch_metrics
            fetch_metrics.incr_rest("futures_oi")
            market_data = self.engine.api_client.get_batch_market_data(
                "NFO", list(tokens_for_fetch.values()), apply_paise_conversion=False
            )

            for token_str, data in (market_data or {}).items():
                symbol = token_to_symbol.get(token_str)
                if not symbol:
                    continue
                oi    = int(data.get("oi") or 0)
                price = float(data.get("ltp") or 0)
                logger.info(
                    "[FUT OI REST] %s token=%s oi=%d price=%.1f",
                    symbol, token_str, oi, price,
                )
                if not (oi and price):
                    logger.warning(
                        "[FUT OI REST] %s skipped — oi=%d price=%.1f (zero from batch API; WebSocket path is primary)",
                        symbol, oi, price,
                    )
                    continue

                # Hold lock while reading + writing history and pattern
                pattern = None
                with self.cache.lock:
                    hist = self.cache.futures_oi_history[symbol]
                    hist.append({"oi": oi, "price": price, "ts": now_ts})
                    self.cache.futures_oi_history[symbol] = [
                        h for h in hist
                        if now_ts - h["ts"] <= self._FUT_OI_WINDOW_SECS + 30
                    ]

                    if len(self.cache.futures_oi_history[symbol]) >= 2:
                        oldest = self.cache.futures_oi_history[symbol][0]
                        d_oi    = oi    - oldest["oi"]
                        d_price = price - oldest["price"]

                        if   d_price > 0 and d_oi > 0:  pattern = "LONG_BUILDUP"
                        elif d_price < 0 and d_oi > 0:  pattern = "SHORT_BUILDUP"
                        elif d_price > 0 and d_oi < 0:  pattern = "SHORT_COVERING"
                        elif d_price < 0 and d_oi < 0:  pattern = "LONG_UNWINDING"
                        else:                             pattern = "NEUTRAL"

                        self.cache.futures_oi_pattern[symbol] = pattern

                if pattern is None:
                    continue

                logger.info(
                    "[FUT OI] %s → %s  ΔOI=%+d  ΔPrice=%+.1f",
                    symbol.upper(), pattern, d_oi, d_price,
                )
                # DB I/O outside the lock — never hold the lock during I/O.
                try:
                    self.engine.db.save_futures_oi_snapshot(symbol.upper(), oi, price, pattern)
                except Exception as _pe:
                    logger.debug("[FUT OI] persist failed: %s", _pe)

        except Exception:
            logger.exception("[FUT OI] fetch failed")

    def _compute_microstructure_all(self):
        for _sym in SUPPORTED_SYMBOLS:
            self._compute_microstructure(symbol=_sym)

    def _compute_microstructure(self, symbol="NIFTY"):
        """Run OI Microstructure analysis on the latest greeks_chain for a symbol."""
        sc = self.cache.symbols.get(symbol)
        if not sc:
            return
        if self._greeks_chain_version == self._last_microstructure_version.get(symbol, -1):
            return
        try:
            with self.cache.lock:
                chain = list(sc.greeks_chain) if sc.greeks_chain else []
                spot = sc.spot_ltp or 0
            if chain and spot > 0:
                sample_keys = list(chain[0].keys()) if chain else []
                has_oi = "oi" in sample_keys
                logger.debug(
                    f"[OI-MICRO-{symbol}] chain={len(chain)} spot={spot:.0f} "
                    f"has_oi={has_oi} first_oi={chain[0].get('oi', 'N/A')}"
                )
                result = self.engine.oi_microstructure_engine.analyze(chain, spot)
                logger.debug(
                    f"[OI-MICRO-{symbol}] result empty={not bool(result)} "
                    f"keys={list(result.keys())}"
                )
                with self.cache.lock:
                    sc.oi_microstructure = result
                    self._last_microstructure_version[symbol] = self._greeks_chain_version
            else:
                logger.debug(f"[OI-MICRO-{symbol}] SKIPPED: chain={bool(chain)} spot={spot}")
        except Exception as e:
            logger.error(f"[OI-MICRO-{symbol}] Compute error: {e}")

    def _init_eife_state(self):
        try:
            db = self.engine.db
            db.ensure_eife_table()
            for sym in SUPPORTED_SYMBOLS:
                sc = self.cache.symbols.get(sym)
                if not sc:
                    continue
                state = db.load_eife_rolling_state(sym)
                if state:
                    if not self.eife_engine:
                        from scripts.engine.eife_engine import EIFEEngine
                        self.eife_engine = EIFEEngine()
                    self.eife_engine._load_rolling_state(state)
                    logger.info(f"[EIFE] Restored rolling state for {sym}")
                try:
                    sc.flow_history = db.load_eife_flow_history(sym, 300)
                    logger.info(f"[EIFE] Loaded {len(sc.flow_history)} flow history entries for {sym}")
                except Exception as e:
                    logger.warning(f"[EIFE] Flow history load failed for {sym}: {e}")
                    sc.flow_history = []
        except Exception as e:
            logger.warning(f"[EIFE] State init failed: {e}")

    def _init_analytics_state(self):
        try:
            self.engine.db.ensure_analytics_tables()
            from scripts.engine.strategy_templates_seed import STRATEGY_TEMPLATES
            self.engine.db.seed_strategy_templates(STRATEGY_TEMPLATES)
        except Exception as e:
            logger.warning(f"[ANALYTICS] Table init failed: {e}")

    def _compute_eife_all(self):
        for _sym in SUPPORTED_SYMBOLS:
            self._compute_eife(symbol=_sym)

    def _compute_eife(self, symbol="NIFTY"):
        sc = self.cache.symbols.get(symbol)
        if not sc: return
        _last_eife_v = self._last_eife_version.get(symbol, -1)
        if self._greeks_chain_version == _last_eife_v and _last_eife_v >= 0: return
        try:
            with self.cache.lock:
                chain = list(sc.greeks_chain) if sc.greeks_chain else []
                spot = sc.spot_ltp or 0
                microstructure = dict(sc.oi_microstructure) if sc.oi_microstructure else {}
                _prev_chain_for_symbol = self._prev_eife_chain.get(symbol)
                prev_chain = list(_prev_chain_for_symbol) if _prev_chain_for_symbol else []
                prev_spot = self._prev_eife_spot.get(symbol, 0)
            if not chain or spot <= 0: return
            if prev_chain:
                from scripts.engine.oi_buildup import annotate_chain_with_buildup
                annotate_chain_with_buildup(chain, prev_chain)
                # The chain dicts are mutated in place (same objects referenced
                # by sc.greeks_chain), but the persisted greeks_cache snapshot
                # is only re-saved by the separate _fetch_greeks job — without
                # this, oi_change/ltp_change/oi_buildup only ever exist
                # in-memory and are lost on restart until two more cycles pass.
                try:
                    self.engine.db.save_greeks_cache(symbol, chain, sc.last_close or 0.0)
                except Exception as e:
                    logger.debug(f"[ANALYTICS] greeks_cache re-save after buildup annotation failed: {e}")

            regime = None; atr_5m = 50.0
            with self.cache.lock:
                if sc.latest_signal:
                    regime = sc.latest_signal.get("regime_details", {}).get("regime")
                    atr_5m = sc.latest_signal.get("breakdown", {}).get("atr_value", 50.0)
            if not self.eife_engine:
                from scripts.engine.eife_engine import EIFEEngine
                self.eife_engine = EIFEEngine()
            self.eife_engine.db = self.engine.db
            from scripts.engine.gex_engine import compute_all_gex, compute_all_vex_dex
            from scripts.engine.flow_engine import compute_all_flow
            from scripts.engine.expected_move_engine import compute_expected_move
            from scripts.engine.liquidity_engine import compute_liquidity_heatmap
            gex_data = compute_all_gex(chain, spot, symbol)
            flow_data = compute_all_flow(chain, prev_chain or None, spot, prev_spot or None, microstructure, atr_5m=atr_5m)
            vex_dex_data = compute_all_vex_dex(chain, spot, symbol)
            exp = chain[0].get("expiry", "") if chain else ""
            move_data = compute_expected_move(chain, spot, exp)
            liquidity_data = compute_liquidity_heatmap(chain, spot)
            result = self.eife_engine.compute_all_eife(
                symbol=symbol, chain=chain, spot=spot,
                gex_data=gex_data, flow_data=flow_data,
                microstructure=microstructure,
                regime=regime, atr_5m=atr_5m,
            )
            with self.cache.lock:
                sc.eife_data = result
                sc.eife_engine = self.eife_engine
                sc._last_gex = gex_data
                sc._last_flow = flow_data
                sc._last_vex_dex = vex_dex_data
                sc._last_expected_move = move_data
                sc._last_liquidity = liquidity_data
                self._last_eife_version[symbol] = self._greeks_chain_version
            # Note: EIFEEngine.compute_all_eife() (called above) already persists
            # its own result via self.eife_engine.db.save_eife_snapshot() — that
            # db reference was assigned correctly a few lines up. A second,
            # redundant call used to live here as `self.db.save_eife_snapshot(...)`,
            # but DataWorker has no `self.db` attribute (only self.engine.db), so
            # it always raised AttributeError and was silently swallowed by a
            # bare except — dead code that looked like a second save but never
            # ran. Removed 2026-07-09 rather than "fixed", since fixing it would
            # have written every eife snapshot twice.
            try:
                self.engine.db.save_gex_snapshot(symbol, gex_data)
                self.engine.db.save_flow_snapshot(symbol, flow_data)
                self.engine.db.save_vex_dex_snapshot(symbol, vex_dex_data)
                self.engine.db.save_expected_move_snapshot(symbol, move_data)
                self.engine.db.save_liquidity_snapshot(symbol, liquidity_data)
                # Raw spot-price tick — added 2026-07-09 so future entry/exit
                # timing hypotheses can be backtested against real price action
                # instead of reasoned about from code alone (market_data had zero
                # rows despite existing in the base schema). See CLAUDE.md.
                self.engine.db.save_market_data_snapshot(symbol, spot)
                atm_iv = (flow_data.get("iv_skew") or {}).get("atm_iv")
                if atm_iv:
                    vix_val = None
                    if not self.cache.vix_ohlc.empty:
                        vix_val = float(self.cache.vix_ohlc["close"].iloc[-1])
                    ist_today = datetime.now(pytz.timezone("Asia/Kolkata")).date()
                    self.engine.db.save_iv_daily(symbol, ist_today, atm_iv, vix_val)
                from scripts.engine.chain_analytics import near_atm_oi_snapshot_rows
                oi_rows = near_atm_oi_snapshot_rows(chain, spot, symbol)
                self.engine.db.save_strike_oi_batch(oi_rows)
            except Exception as e:
                logger.debug(f"[ANALYTICS] Snapshot persist failed for {symbol}: {e}")
            fh = result.get("rolling_stats", {})
            snap = {"time": result.get("computed_at"),"pcr": fh.get("pcr_zscore",0),"netOi": fh.get("net_delta_oi_zscore",0),"ifs": result.get("ifs",0),"spot": sc.spot_ltp or 0}
            if not hasattr(sc, "flow_history"): sc.flow_history = []
            sc.flow_history.append(snap)
            if len(sc.flow_history) > 300: sc.flow_history = sc.flow_history[-300:]
            self._prev_eife_spot[symbol] = spot
            self._prev_eife_chain[symbol] = chain
            logger.info(f"[EIFE-{symbol}] IFS={result['ifs']:+.1f} Signal={result['signal']} Conf={result['confidence']:.0f}%")
        except Exception as e:
            logger.error(f"[EIFE-{symbol}] Compute error: {e}")
            import traceback; logger.error(traceback.format_exc())

    def _compute_vol_surface_all(self):
        for _sym in SUPPORTED_SYMBOLS:
            self._compute_vol_surface(symbol=_sym)

    def _inject_market_data(self, symbol: str, chain: list[dict]) -> None:
        """Mutates `chain` in place, adding real ltp/oi/oi_change/volume via
        a batch market-data call — the same enrichment _fetch_greeks() does
        for the near-month chain, factored out so _compute_vol_surface can
        apply it to each of the (few, 30-min-cadence) multi-expiry chains
        too. Without this, non-near-month contracts only carry whatever the
        raw Greeks API returns (IV/Greeks), never real OI/LTP."""
        try:
            tokens = []
            token_to_idx = {}
            for idx, contract in enumerate(chain):
                strike = float(contract.get("strikePrice", 0))
                opt_type = contract.get("optionType", "")
                expiry = contract.get("expiry", "")
                if strike > 0 and opt_type and expiry:
                    token = self.engine.api_client.get_token_for_option(symbol, expiry, strike, opt_type)
                    if token:
                        token_str = str(token)
                        tokens.append(token_str)
                        token_to_idx[token_str] = idx
                        chain[idx]["token"] = token_str
            if not tokens:
                return
            # apply_paise_conversion=False: same reasoning as the futures-OI
            # fetch below -- AngelOne's getMarketData already returns option
            # LTP in plain rupees (confirmed live: deep-ITM premiums were
            # landing at ~1% of real intrinsic value, an exact division-by-100
            # signature, since the >500 paise-detection heuristic misfires on
            # any real premium above ₹500, which deep ITM strikes routinely
            # exceed). No genuinely-paise-scaled option data has ever been
            # observed from this feed.
            market_data = self.engine.api_client.get_batch_market_data("NFO", tokens, apply_paise_conversion=False)
            for token_str, market_info in (market_data or {}).items():
                if token_str in token_to_idx:
                    idx = token_to_idx[token_str]
                    chain[idx]["ltp"] = market_info.get("ltp", 0)
                    chain[idx]["oi"] = market_info.get("oi", 0)
                    chain[idx]["oi_change"] = market_info.get("oi_change", 0)
                    chain[idx]["volume"] = market_info.get("volume", 0)
        except Exception as e:
            logger.debug(f"[VOL-SURFACE-{symbol}] Market-data injection failed for one expiry: {e}")

    def _compute_vol_surface(self, symbol="NIFTY"):
        """Slow (30 min), market-hours-only job: fetch a handful of upcoming
        expiries and build the strike x expiry IV surface + term structure.
        Deliberately separate from the 180s single-expiry Greeks fetch used
        for live trading — see vol_surface_fetcher.py docstring.

        Also caches the raw per-expiry chains (with real OI/LTP injected)
        on sc._multi_expiry_chains for the Multi-Expiry OI toggle — reuses
        this same 30-min fetch rather than triggering extra broker calls.
        Freshness is therefore bounded by this job's cadence (up to 30 min
        stale), unlike the near-month chain which refreshes every 180s;
        the API surfaces this via a fetched_at timestamp so the frontend
        can show it honestly rather than implying live-tick freshness."""
        sc = self.cache.symbols.get(symbol)
        if not sc:
            return
        try:
            chains_by_expiry = self.engine.get_multi_expiry_greeks(symbol)
            if not chains_by_expiry:
                logger.debug(f"[VOL-SURFACE-{symbol}] No expiry chains returned, skipping")
                return
            spot = sc.spot_ltp or 0

            for expiry_str, chain in chains_by_expiry.items():
                if chain:
                    self._inject_market_data(symbol, chain)

            from scripts.engine.vol_surface_engine import compute_vol_surface
            result = compute_vol_surface(chains_by_expiry, spot)
            with self.cache.lock:
                sc._last_vol_surface = result
                sc._multi_expiry_chains = chains_by_expiry
                sc._multi_expiry_fetched_at = datetime.now(pytz.timezone("Asia/Kolkata")).isoformat()
            try:
                self.engine.db.save_vol_surface_snapshot(symbol, result["surface"], result["term_structure"])
            except Exception as e:
                logger.debug(f"[VOL-SURFACE-{symbol}] Persist failed: {e}")
            logger.info(f"[VOL-SURFACE-{symbol}] {len(result['surface'])} points across {len(result['term_structure'])} expiries")
        except Exception as e:
            logger.error(f"[VOL-SURFACE-{symbol}] Compute error: {e}")
            import traceback; logger.error(traceback.format_exc())

    def _fetch_chain_with_heal(self, symbol: str):
        """Fetch the chain; on an auth failure re-login + refresh and retry once.

        Returns (chain|None, reason).  This is the piece that turns a dead JWT
        from a permanent freeze into a self-healing retry.
        """
        chain = self.engine.get_option_greeks(symbol)
        reason = getattr(self.engine, "last_greeks_reason", None)
        if not isinstance(reason, str):
            reason = "ok" if chain else "transport_error"
        if reason == "ok" and not chain:
            reason = "empty"
        if reason not in chain_state.AUTH_REASONS:
            return chain, reason

        logger.error(
            "[GREEKS] %s auth failure (%s) — forcing re-login + scrip-master refresh, "
            "then retrying once", symbol, reason,
        )
        try:
            client = getattr(self.engine, "api_client", None)
            if client is not None and hasattr(client, "login"):
                client.login()
            sm = getattr(client, "scrip_master", None)
            if sm is not None and hasattr(sm, "refresh"):
                sm.refresh()
        except Exception as exc:  # never let recovery break the cycle
            logger.error("[GREEKS] self-heal failed for %s: %s", symbol, exc)

        chain = self.engine.get_option_greeks(symbol)
        reason2 = getattr(self.engine, "last_greeks_reason", None)
        if not isinstance(reason2, str):
            reason2 = "ok" if chain else "transport_error"
        if reason2 == "ok" and chain:
            logger.info("[GREEKS] %s recovered after re-login (%d contracts)", symbol, len(chain))
        else:
            logger.error("[GREEKS] %s still failing after re-login (reason=%s)", symbol, reason2)
        return chain, reason2

    def _carry_forward_missing(self, symbol: str, chain: list, prev_chain: list, covered: set) -> int:
        """Fill contracts the batch call did not cover from the previous cycle.

        Before 2026-11-02 a token missing from the batch response was simply
        left without a price (and every downstream `float(x or 0)` turned that
        into 0), which silently dropped strikes out of the signal ranking and
        zeroed their OI in GEX/PCR/walls.  Now the previous value is carried
        forward with an explicit age, and only for a bounded window.
        """
        prev = {}
        now = datetime.now()
        # 2026-11-03 (I3): if a previous entry has no per-entry timestamp, fall
        # back to the age of the chain it came from. An unknown age must be
        # treated as old, never as fresh — that is how yesterday's premium was
        # carried into today's chain.
        from src.utils import clock as _clock

        _sc = self.cache.symbols.get(symbol)
        _fallback_age = chain_state.chain_age_secs(_sc) if _sc is not None else None
        for item in prev_chain:
            try:
                key = (int(float(item.get("strikePrice", 0) or 0)),
                       str(item.get("optionType", "")).upper())
            except (TypeError, ValueError):
                continue
            ltp = float(item.get("ltp") or 0)
            if ltp <= 0:
                continue
            ts = item.get("batch_ts") or item.get("websocket_ts")
            ts_dt = _clock.parse_dt(ts)
            age = None if ts_dt is None else _clock.age_secs(ts_dt, now)
            if age is None:
                age = _fallback_age
            prev[key] = {
                "ltp": ltp,
                "oi": item.get("oi"),
                "oi_change": item.get("oi_change"),
                "volume": item.get("volume"),
                "age": age,
            }

        carried = 0
        now_ist = datetime.now(pytz.timezone("Asia/Kolkata"))
        for item in chain:
            try:
                key = (int(float(item.get("strikePrice", 0) or 0)),
                       str(item.get("optionType", "")).upper())
            except (TypeError, ValueError):
                continue
            ltp = item.get("ltp")
            if ltp is not None and float(ltp) > 0:
                item["ltp_source"] = "BATCH"
                item["ltp_age_secs"] = 0
                item.setdefault("batch_ts", now_ist)
                continue

            source = prev.get(key)
            if source is not None:
                age = source["age"]
                # An unknown age is treated as stale (see the fallback above).
                if age is not None and age <= chain_state.CHAIN_CARRY_FORWARD_SECS:
                    item["ltp"] = source["ltp"]
                    if source.get("oi") is not None:
                        item.setdefault("oi", source["oi"])
                    if source.get("oi_change") is not None:
                        item.setdefault("oi_change", source["oi_change"])
                    if source.get("volume") is not None:
                        item.setdefault("volume", source["volume"])
                    item["ltp_source"] = "CARRY_FORWARD"
                    item["ltp_age_secs"] = None if age is None else round(age, 1)
                    carried += 1
                    continue

            item["ltp_source"] = "MISSING"
            item["ltp_age_secs"] = None
            if "ltp" in item and not item.get("ltp"):
                item.pop("ltp", None)

        if carried:
            logger.info(
                "[GREEKS] %s carried forward %d/%d contract prices missing from the "
                "batch response (age <= %ds)", symbol, carried, len(chain),
                chain_state.CHAIN_CARRY_FORWARD_SECS,
            )
        return carried

    def _refresh_focused_token(self, symbol: str, sc, chain: list) -> None:
        """Keep the real-time WS subscription on the current ATM contract.

        `focused_token` used to be chosen once and never revisited, so after a
        spot move or an expiry rollover the WS feed kept streaming a contract
        that was no longer ATM (or no longer exists), while the rest of the
        chain was REST-only.
        """
        if not chain or not sc.spot_ltp or sc.spot_ltp <= 0:
            return

        strikes = sorted({int(float(c.get("strikePrice", 0) or 0)) for c in chain
                          if c.get("strikePrice")})
        strikes = [s for s in strikes if s > 0]
        if not strikes:
            return
        atm_strike = min(strikes, key=lambda s: abs(s - sc.spot_ltp))

        current = next(
            (c for c in chain if str(c.get("token", "")) == str(sc.focused_token or "")),
            None,
        )
        # The nearest strike *is* the ATM by definition; switching only when it
        # differs gives natural hysteresis (the change happens at the midpoint
        # between two strikes), so spot oscillating around one strike does not
        # cause subscribe/unsubscribe churn.
        current_strike = None
        if current is not None:
            try:
                current_strike = int(float(current.get("strikePrice", 0) or 0))
            except (TypeError, ValueError):
                current_strike = None
        needs_switch = current_strike != atm_strike
        if not needs_switch:
            return

        new_entry = next(
            (c for c in chain if int(float(c.get("strikePrice", 0) or 0)) == atm_strike),
            None,
        )
        new_token = str(new_entry.get("token", "") or "") if new_entry else ""
        if not new_token:
            return

        old_token = sc.focused_token
        sc.focused_token = new_token
        try:
            if hasattr(self.engine.api_client, "unsubscribe_tokens") and old_token:
                self.engine.api_client.unsubscribe_tokens([old_token])
        except Exception:
            pass
        try:
            if hasattr(self.engine.api_client, "subscribe_tokens"):
                self.engine.api_client.subscribe_tokens([new_token], "NFO", mode=2)
        except Exception as exc:
            logger.debug("[%s] focused re-subscribe failed: %s", symbol, exc)
        logger.info(
            "[%s] focused option moved: %s -> %s (ATM strike %d, spot %.1f)",
            symbol, old_token, new_token, atm_strike, sc.spot_ltp,
        )

    def _sync_option_subscriptions(self, symbol: str, sc, chain: list, band_width: int = 7) -> None:
        """Keep the near-month option chain subscribed on the websocket.

        Phase 2 (2026-11-03): the whole near-month chain is subscribed (mode 2),
        not just the ATM ±7 window. One websocket connection carries hundreds of
        tokens, so every strike's LTP is *pushed*; the 180 s REST batch becomes a
        reconciliation path instead of the price source. Only the delta is sent
        as spot/expiry move, so steady-state traffic is a few messages per session.

        This is also what makes the fill-consensus gate almost never fire: both
        sides of the comparison come from the same tick.

        2026-11-03 (I22): mode 2 (Quote) only pushes when the contract actually
        trades, so ITM/OTM rows sat frozen for 30 s at a time while the ATM band
        moved every second. SnapQuote (mode 3) sends a per-second snapshot
        regardless of trades, so the chain is now subscribed at mode 3 — but the
        broker honours only ~200 SnapQuote tokens per connection across ALL
        symbols (measured: BANKNIFTY 196/198 ticking, NIFTY starved at 6/167 when
        both were subscribed). The budget is therefore per symbol, nearest
        strikes first, with everything beyond it on Quote (mode 2).
        """
        MAX_SNAP_TOKENS = int(os.environ.get("SNAP_TOKENS_PER_SYMBOL", "85"))
        # 2026-11-03 (I23): this bookkeeping used to be one global set/dict, so
        # the second symbol's sync treated every first-symbol token as "not
        # wanted" and unsubscribed it. NIFTY was left with only the ATM
        # contracts (re-subscribed by _refresh_focused_token) while BANKNIFTY
        # held the whole feed — the reported "ATM moves, ITM/OTM frozen".
        _sub_tokens = self._option_tokens.setdefault(symbol, set())
        _sub_modes = self._option_modes.setdefault(symbol, {})
        wanted: dict[str, int] = {}
        spot = getattr(sc, "spot_ltp", 0) or 0
        band_strikes = self._band_strikes(chain, spot, band_width)
        _ranked = []
        for c in chain:
            tok = str(c.get("token", "") or "")
            if not tok:
                continue
            try:
                k = int(float(c.get("strikePrice", 0) or 0))
            except (TypeError, ValueError):
                continue
            _ranked.append((abs(k - spot) if spot > 0 else 0, tok, k))
        _ranked.sort()
        for _rank, (_dist, tok, k) in enumerate(_ranked):
            # Nearest MAX_SNAP_TOKENS contracts get SnapQuote; anything beyond
            # (only huge chains) falls back to Quote.
            wanted[tok] = 3 if (_rank < MAX_SNAP_TOKENS or k in band_strikes) else 2
        if not wanted:
            return

        to_add = [t for t, m in wanted.items() if _sub_modes.get(t) is None]
        to_drop = [t for t in _sub_modes if t not in wanted]
        to_change = [t for t, m in wanted.items()
                     if _sub_modes.get(t) is not None and _sub_modes[t] != m]

        client = self.engine.api_client

        def _subscribe(tokens_by_mode: dict[int, list[str]]) -> None:
            for mode, tokens in tokens_by_mode.items():
                for i in range(0, len(tokens), 50):
                    chunk = tokens[i:i + 50]
                    try:
                        client.subscribe_tokens(chunk, "NFO", track=True, mode=mode)
                    except Exception as exc:
                        logger.warning("[%s] option feed subscribe failed (%d tokens, mode %d): %s",
                                       symbol, len(chunk), mode, exc)
                        return

        if (to_add or to_change) and hasattr(client, "subscribe_tokens"):
            # A mode change must drop the old subscription first, otherwise the
            # token delivers both Quote and SnapQuote ticks.
            if to_change and hasattr(client, "unsubscribe_tokens"):
                _old: dict[int, list[str]] = {}
                for t in to_change:
                    _old.setdefault(_sub_modes.get(t, 2), []).append(t)
                for mode, tokens in _old.items():
                    try:
                        client.unsubscribe_tokens(tokens, "NFO", mode=mode)
                    except Exception as exc:
                        logger.debug("[%s] mode-change unsubscribe failed: %s", symbol, exc)
            adds: dict[int, list[str]] = {}
            for t in to_add:
                adds.setdefault(wanted[t], []).append(t)
            for t in to_change:
                adds.setdefault(wanted[t], []).append(t)
            _subscribe(adds)
            _sub_tokens |= set(to_add) | set(to_change)
            for t in to_add + to_change:
                _sub_modes[t] = wanted[t]

        if to_drop and hasattr(client, "unsubscribe_tokens"):
            try:
                by_mode: dict[int, list[str]] = {}
                for t in to_drop:
                    by_mode.setdefault(_sub_modes.get(t, 2), []).append(t)
                for mode, tokens in by_mode.items():
                    client.unsubscribe_tokens(tokens, "NFO", mode=mode)
                for t in to_drop:
                    _sub_modes.pop(t, None)
                _sub_tokens -= set(to_drop)
            except Exception as exc:
                logger.debug("[%s] option feed unsubscribe failed: %s", symbol, exc)

        if to_add or to_drop or to_change:
            spot = getattr(sc, "spot_ltp", 0) or 0
            _mode3 = sum(1 for m in _sub_modes.values() if m == 3)
            logger.info(
                "[%s] option feed: %d/%d contracts streaming (+%d/-%d/~%d) — "
                "%d/%d tokens at mode 3 (live quote+OI), spot %.1f",
                symbol, len(_sub_tokens), len(wanted),
                len(to_add), len(to_drop), len(to_change),
                _mode3, len(_sub_tokens), spot,
            )

    @staticmethod
    def _band_strikes(chain: list, spot: float, width: int = 7) -> set[int]:
        """ATM ±width strike set (the window the GEX/OI pages display)."""
        if not chain or not spot or spot <= 0:
            return set()
        strikes = sorted({int(float(c.get("strikePrice", 0) or 0)) for c in chain
                          if c.get("strikePrice")})
        strikes = [s for s in strikes if s > 0]
        if not strikes:
            return set()
        atm_idx = min(range(len(strikes)), key=lambda i: abs(strikes[i] - spot))
        return set(strikes[max(0, atm_idx - width): atm_idx + width + 1])

    def _fetch_greeks(self, symbol="NIFTY"):
        """Fetch the nearest-expiry chain, inject live LTP/OI, record freshness.

        2026-11-02 rewrite. The previous version kept the old chain on ANY
        failure with no age, no expiry check and no recovery path — that is how
        an expired chain survived for days (Aug 2026) and how a dead JWT froze
        every analytic for half a session (2026-11-02). It now:
          * classifies the failure and self-heals auth errors (re-login + retry)
          * records an explicit chain state (LIVE/DEGRADED/FROZEN/EXPIRED/CLOSED)
          * carries forward per-contract prices missing from the batch response
            instead of zeroing them
          * keeps `websocket_ts` meaning "a real tick arrived" (REST no longer
            stamps it) and tracks the batch age separately
          * re-evaluates the WS-focused contract as spot / expiry move
        """
        sc = self.cache.symbols.get(symbol)
        if not sc:
            return

        market_open = _is_market_hours()

        # Weekend/holiday guard: preserve the chain, but record that the market
        # is closed rather than leaving a stale LIVE/UNKNOWN state behind.
        if not market_open and sc.greeks_chain:
            chain_state.apply_state(
                sc, chain_state.compute_state(sc, market_open=False), "market_closed",
            )
            logger.debug(
                "[%s] Skipping greeks fetch — outside market hours, using cached chain "
                "(%d contracts, state=%s)",
                symbol, len(sc.greeks_chain), sc.chain_state,
            )
            return

        prev_chain = list(sc.greeks_chain) if sc.greeks_chain else []

        try:
            chain, reason = self._fetch_chain_with_heal(symbol)

            if not chain:
                _, new_state = chain_state.record_failure(
                    sc, reason, market_open=market_open,
                )
                logger.warning(
                    "[GREEKS] %s fetch failed (reason=%s) — keeping previous chain "
                    "(%d contracts); state=%s age=%s failures=%d",
                    symbol, reason, len(sc.greeks_chain), new_state,
                    chain_state._fmt_age(sc), sc.chain_failures,
                )
                return

            logger.debug(
                "📊 Processing %d contracts from Greeks API (%s)", len(chain), symbol
            )

            tokens = []
            token_to_idx = {}
            for idx, contract in enumerate(chain):
                try:
                    strike = float(contract.get("strikePrice", 0))
                except (TypeError, ValueError):
                    continue
                opt_type = contract.get("optionType", "")
                expiry = contract.get("expiry", "")
                if strike > 0 and opt_type and expiry:
                    token = self.engine.api_client.get_token_for_option(
                        symbol, expiry, strike, opt_type
                    )
                    if token:
                        token_str = str(token)
                        tokens.append(token_str)
                        token_to_idx[token_str] = idx
                        chain[idx]["token"] = token_str

            logger.debug(
                "✅ Mapped %d/%d contracts to tokens (%s)", len(tokens), len(chain), symbol
            )

            # 2026-11-03 (I18): AngelOne's optionGreek response is asymmetric for
            # the near expiry — on 03NOV it returned 48 CE (23350+) and 94 PE
            # (20050+), so the CE premium/OI columns were blank for every strike
            # below 23350. Add the missing near-ATM contracts as stubs (token
            # from the scrip master); the batch LTP call below then fills their
            # price/OI. Greeks stay empty for them (the endpoint does not publish
            # them) — honest "—" instead of a missing row.
            try:
                _added = self._backfill_missing_contracts(symbol, sc, chain)
                if _added:
                    logger.info(
                        "[CHAIN-FILL] %s: added %d broker-omitted contracts",
                        symbol, _added,
                    )
                    # Re-index so the batch LTP call below prices the new stubs.
                    tokens = []
                    token_to_idx = {}
                    for _i, _c in enumerate(chain):
                        _tk = _c.get("token")
                        if _tk:
                            tokens.append(str(_tk))
                            token_to_idx[str(_tk)] = _i
            except Exception as _bf_err:
                logger.debug("[CHAIN-FILL] %s skipped: %s", symbol, _bf_err)
            # 2026-11-03 (I9): the near-expiry chain is asymmetric on expiry day
            # (03NOV2026: 48 CE from 23350 up, 88 PE from 20050 up). Log the
            # window so a shrinking chain is visible instead of silent.
            try:
                _ce = [int(float(c.get("strikePrice", 0))) for c in chain
                       if c.get("optionType") == "CE"]
                _pe = [int(float(c.get("strikePrice", 0))) for c in chain
                       if c.get("optionType") == "PE"]
                logger.info(
                    "[CHAIN-WINDOW] %s: CE %d (%s–%s) | PE %d (%s–%s)",
                    symbol, len(_ce), min(_ce) if _ce else "-", max(_ce) if _ce else "-",
                    len(_pe), min(_pe) if _pe else "-", max(_pe) if _pe else "-",
                )
            except Exception:
                pass

            covered: set[str] = set()
            _now_ts = time.time()
            _batch_due = (_now_ts - self._last_batch_ts.get(symbol, 0.0)) >= 300.0
            if hasattr(self.engine.api_client, "fetch_option_greeks"):
                _batch_due = True   # LEVERAGE feed: batch data is local, no broker call
            if tokens and _batch_due:
                # apply_paise_conversion=False: AngelOne's getMarketData already
                # returns option LTP in rupees; the >500 paise heuristic corrupts
                # deep-ITM premiums (confirmed live, ~1% of real intrinsic value).
                market_data = self.engine.api_client.get_batch_market_data("NFO", tokens, apply_paise_conversion=False)
                self._last_batch_ts[symbol] = _now_ts
                logger.debug(
                    "✅ Batch API returned LTP/OI for %d tokens (%s)",
                    len(market_data), symbol,
                )
                for token_str, market_info in (market_data or {}).items():
                    idx = token_to_idx.get(token_str)
                    if idx is None:
                        continue
                    covered.add(token_str)
                    chain[idx]["ltp"] = market_info.get("ltp", 0)
                    chain[idx]["oi"] = market_info.get("oi", 0)
                    chain[idx]["oi_change"] = market_info.get("oi_change", 0)
                    chain[idx]["volume"] = market_info.get("volume", 0)
                    chain[idx]["bid"] = market_info.get("bid", market_info.get("best_bid", 0))
                    chain[idx]["ask"] = market_info.get("ask", market_info.get("best_ask", 0))
            elif tokens:
                logger.debug(
                    "[GREEKS] %s REST batch reconcile skipped (%.0fs since last; "
                    "websocket feed is the live source)",
                    symbol, _now_ts - self._last_batch_ts.get(symbol, 0.0),
                )

            # Contracts the batch did not cover: carry the previous value with
            # an explicit age instead of leaving them price-less (→ 0).
            self._carry_forward_missing(symbol, chain, prev_chain, covered)

        except Exception as e:
            logger.error("❌ _fetch_greeks(%s) failed: %s", symbol, e)
            import traceback
            logger.error(traceback.format_exc())
            chain_state.record_failure(sc, "exception", market_open=market_open)
            return

        if not chain:
            chain_state.record_failure(sc, "empty", market_open=market_open)
            with self.cache.lock:
                logger.warning("⚠️ Greeks chain is empty after processing (%s)", symbol)
            return

        # Update token-to-symbol mapping for WebSocket option ticks
        with self.cache.lock:
            for opt in chain:
                opt_token = str(opt.get("token", ""))
                if opt_token:
                    self._token_to_symbol[opt_token] = symbol

        with self.cache.lock:
            old_chain = prev_chain
            now_ist = datetime.now(pytz.timezone("Asia/Kolkata"))

            # ── Preserve genuine websocket freshness across the REST rebuild ──
            # Only a real tick may set websocket_ts. The previous implementation
            # stamped every entry with "now" after each REST fetch, which made
            # the freshness field meaningless and defeated the staleness checks.
            ws_ts_map = {}
            ws_ltp_map = {}
            for old_item in old_chain:
                try:
                    key = (int(float(old_item.get("strikePrice", 0) or 0)),
                           str(old_item.get("optionType", "")).upper())
                except (TypeError, ValueError):
                    continue
                ws_ts = old_item.get("websocket_ts")
                if not ws_ts:
                    continue
                ts_dt = None
                if isinstance(ws_ts, datetime):
                    ts_dt = ws_ts
                elif isinstance(ws_ts, str):
                    for fmt in (
                        lambda s: datetime.fromisoformat(s),
                        lambda s: datetime.fromisoformat(s.rsplit("+", 1)[0]),
                        lambda s: datetime.fromisoformat(s.rsplit("-", 1)[0])
                        if "-" in s[10:]
                        else None,
                    ):
                        try:
                            ts_dt = fmt(ws_ts)
                            if ts_dt is not None:
                                break
                        except (ValueError, TypeError):
                            continue
                if ts_dt is not None:
                    ws_ts_map[key] = ws_ts
                    if ts_dt.tzinfo is None:
                        ts_dt = ts_dt.replace(tzinfo=pytz.timezone("Asia/Kolkata"))
                    age = (now_ist - ts_dt).total_seconds()
                    if age < 45.0 and float(old_item.get("ltp", 0) or 0) > 0:
                        ws_ltp_map[key] = float(old_item.get("ltp", 0))

            ws_preserved = 0
            ws_ltp_restored_count = 0
            for new_item in chain:
                try:
                    key = (int(float(new_item.get("strikePrice", 0) or 0)),
                           str(new_item.get("optionType", "")).upper())
                except (TypeError, ValueError):
                    continue
                if key in ws_ts_map:
                    new_item["websocket_ts"] = ws_ts_map[key]
                    ws_preserved += 1
                # A fresh websocket tick is newer than any carried-forward value,
                # so it overrides both MISSING and CARRY_FORWARD entries.
                if key in ws_ltp_map and new_item.get("ltp_source") in ("MISSING", "CARRY_FORWARD"):
                    new_item["ltp"] = ws_ltp_map[key]
                    new_item["ltp_source"] = "WS"
                    new_item["ltp_age_secs"] = 0
                    ws_ltp_restored_count += 1

            sc.greeks_chain = chain
            sc.batch_ts = now_ist
            # Phase 1: O(1) contract indexes (see SymbolCache.chain_by_key).
            sc.chain_by_key = {}
            sc.chain_by_token = {}
            for _opt in chain:
                try:
                    _k = (int(float(_opt.get("strikePrice", 0) or 0)),
                          str(_opt.get("optionType", "")).upper())
                except (TypeError, ValueError):
                    continue
                sc.chain_by_key[_k] = _opt
                _tok = str(_opt.get("token", "") or "")
                if _tok:
                    sc.chain_by_token[_tok] = _opt
            self._token_to_chain_idx[symbol] = {
                str(opt.get("token", "")): idx
                for idx, opt in enumerate(chain)
                if opt.get("token")
            }

            # Keep the real-time subscription on the actual ATM contract.
            self._refresh_focused_token(symbol, sc, chain)

            # …and keep the whole near-month option chain streaming so TP/SL
            # checks for every strike run on real ticks, not a 180s-old batch.
            self._sync_option_subscriptions(symbol, sc, chain)

            # Store last_close from spot price if available
            if sc.spot_ltp > 0:
                sc.last_close = sc.spot_ltp
            sc.last_fetch_time["greeks"] = datetime.now()
            self._greeks_chain_version += 1

        # State machine: freshness + expiry + recovery logging (outside the lock)
        expiry_raw = None
        for opt in chain:
            expiry_raw = opt.get("expiry") or opt.get("expiry_date")
            if expiry_raw:
                break
        _, new_state = chain_state.record_success(
            sc, fetched_at=sc.last_fetch_time["greeks"],
            expiry=expiry_raw, market_open=market_open,
        )

        logger.debug(
            "[TRACE:D8] WS LTP MERGE — symbol=%s old_chain=%d new_chain=%d "
            "ws_ts_preserved=%d ws_ltp_restored_count=%d state=%s",
            symbol, len(old_chain), len(chain), ws_preserved, ws_ltp_restored_count, new_state,
        )

        # Persist to DB outside the lock
        try:
            self.engine.db.save_greeks_cache(symbol, chain, sc.last_close)
        except Exception as db_err:
            logger.warning("Could not persist greeks cache to DB (%s): %s", symbol, db_err)

        logger.debug(
            "✅ Updated greeks_chain cache (%s): %d contracts (state=%s)",
            symbol, len(chain), new_state,
        )

