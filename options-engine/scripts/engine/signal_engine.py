import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

import copy
import threading
import time
from datetime import datetime, timedelta

import pandas as pd
import pytz

from scripts.engine.backfill_service import run_eod_backfill
from scripts.engine.data_cache import SUPPORTED_SYMBOLS, DataCache
from scripts.engine import tracing
from scripts.engine.data_worker import DataWorker
from scripts.engine.global_markets_poller import start_global_markets_poller
from scripts.engine.global_smc_service import compute_global_smc
from scripts.engine.greeks_fetcher import fetch_option_greeks, fetch_option_greeks_ex
from scripts.engine.historical_fetcher import fetch_historical_data
from scripts.engine.phase2_analytics import run_phase2_analytics
from scripts.engine.token_utils import resolve_gift_nifty_token
from scripts.engine.volume_proxy import merge_bees_volume
from src.database.db_manager import get_db_manager
from src.execution.alpha_metrics_tracker import AlphaMetricsTracker
from src.strategies.event_detector import GlobalEventDetectorModule
from src.strategies.exit_trigger import ExitTriggerService
from src.strategies.iv_rank import IVRankService
from src.strategies.market_regime import MarketRegimeDetector
from src.strategies.oi_microstructure import OptionChainMicrostructureEngine
from src.strategies.oi_scanner import OptionChainScanner
from src.strategies.position_sizer import PositionSizer
from src.strategies.reversal_detector import ReversalDetectorModule
from src.strategies.risk_manager import RiskManager
from src.strategies.analyzers.exit_builder import compute_premium_invalidity
from src.strategies.analyzers.rsi_from_history import compute_daily_rsi, compute_intraday_rsi
from src.strategies.signal_generator import SignalGenerator
from src.strategies.smc_extractor import update_live_fvg_mitigation, update_live_ob_mitigation
from src.strategies.strike_selector import StrikeSelector
from src.utils.logger import setup_logger
from src.utils.telegram_notifier import TelegramNotifier
from src.utils.time_utils import last_complete_trading_day_cutoff

logger = setup_logger("signal_engine", level="DEBUG")


def resolve_paper_dispatch_signal(result: dict, symbol: str = "") -> dict | None:
    """
    Given one cycle's analyze_market() result, decide what (if anything)
    should be dispatched to the paper-trading engine's on_signal_received().
    Returns the (possibly regime-injected) result dict to dispatch, or None
    to skip this cycle. Pure function, no side effects — unit testable
    without the rest of the cycle's dependencies.

    Fires only when there's a DIRECTIONAL raw trade intent with score >= 60.
    If signal_generator's own top-level signal is already directional,
    dispatches it as-is. If it's suppressed (NO_SIGNAL/NO_TRADE) by E2
    two-cycle confirmation or Fix-A trade-type stabilization, only injects a
    regime-based direction when Layer 1 itself is exactly one cycle from
    clearing on its own (_e2_confirm_next_direction /
    _stabilization_near_confirm, set in signal_generator.py) — not as an
    unconditional substitute for that confirmation. Previously this injected
    on ANY suppressed signal regardless of how far from confirming it was.
    See CLAUDE.md 2026-07-09 "closed the dispatch bypass" entry.

    2026-07-15: also unconditionally blocks when signal_generator.py's
    OI/Flow hard floor set result["oi_flow_block_reason"] — checked before
    the E2/stabilization injection logic specifically so that a coincidental
    "one cycle from confirming" state can never bypass this floor. The floor
    reason is about positioning/flow quality, not confirmation timing, so it
    must win regardless of what E2/stabilization say.
    """
    _pt_top = result.get("top_opportunity")
    _pt_score = float(max(result.get("total_score", 0) or 0, result.get("theta_score", 0) or 0))
    _pt_raw_type = result.get("raw_trade_type", "")
    if not (_pt_top and _pt_score >= 60 and _pt_raw_type == "DIRECTIONAL"):
        return None
    if result.get("oi_flow_block_reason"):
        return None

    if result.get("signal") not in ("NO_SIGNAL", "NO_TRADE", "", None):
        return result

    _e2_dir = result.get("_e2_confirm_next_direction")
    _e2_dir_buy = _e2_dir if _e2_dir in ("BUY_CE", "BUY_PE") else None
    _stabilization_near = bool(result.get("_stabilization_near_confirm"))
    if not _e2_dir_buy and not _stabilization_near:
        return None

    # Stabilization suppressing signal — inject from REGIME (never from top_opp.type,
    # which oscillates and causes false flips when CE momentarily scores higher in a
    # BEARISH regime or vice-versa). Prefer E2's own pending direction when it told us
    # exactly which one is one cycle from confirming.
    _regime = str(
        result.get("regime_details", {}).get("regime", "")
        or result.get("regime", "")
        or result.get("breakdown", {}).get("regime_name", "")
        or ""
    )
    if _e2_dir_buy:
        _injected_dir = _e2_dir_buy
    elif "BEARISH" in _regime:
        _injected_dir = "BUY_PE"
    elif "BULLISH" in _regime:
        _injected_dir = "BUY_CE"
    else:
        _injected_dir = None  # SIDEWAYS/CHOPPY — skip dispatch; risk of false flip

    if not _injected_dir:
        return None

    # Guard: top_opportunity must match the injected direction. If the signal
    # engine selected a PE opportunity in a BULLISH regime (or CE in BEARISH),
    # the direction and option_type would mismatch, placing the wrong trade.
    _expected_opt = "PE" if _injected_dir == "BUY_PE" else "CE"
    _top_opt_type = str((_pt_top or {}).get("type", "")).upper()
    if _top_opt_type and _top_opt_type != _expected_opt:
        logger.debug(
            "[PAPER] Regime injection skipped for %s: top_opp type=%s mismatches injected direction=%s",
            symbol, _top_opt_type, _injected_dir,
        )
        return None

    _pt_result = dict(result)
    _pt_result["signal"] = _injected_dir
    _pt_result["trade_type"] = "DIRECTIONAL"
    return _pt_result


def resolve_theta_dispatch_signal(result: dict) -> dict | None:
    """
    THETA-tier counterpart to resolve_paper_dispatch_signal() (2026-07-13,
    Phase 3 of the DIRECTIONAL/THETA normalization plan) — decides whether a
    THETA-classified signal should dispatch to the paper-trading engine's
    short-position execution path (built in Phase 2).

    Gated on theta_score >= 40 — the same tier-entry bar trade_classifier.py
    already uses to classify a cycle as THETA in the first place — not the
    DIRECTIONAL-only score >= 60 gate resolve_paper_dispatch_signal() uses.
    This is a separate, parallel gate: DIRECTIONAL dispatch is untouched.

    Deliberately single-leg only: fires only for signal in ("THETA_CE",
    "THETA_PE"). Dual-leg strangle/spread signals (THETA_STRANGLE,
    THETA_WIDE_STRANGLE, THETA_CREDIT_SPREAD) are explicitly NOT dispatched
    here — that requires atomic two-order creation and a linked-leg-exit
    product decision neither of which exist yet; deferred to a later,
    separately-scoped phase (see the plan's Phase 4).
    """
    if not result.get("top_opportunity"):
        return None
    if result.get("raw_trade_type", "") != "THETA":
        return None
    if float(result.get("theta_score", 0) or 0) < 20:
        return None
    if result.get("signal") not in ("THETA_CE", "THETA_PE"):
        return None
    return result


class SignalEngine:
    def __init__(self):
        self.api_client = self._init_api()
        # 2026-11-02: `api` and `auth_token` used to be copied here once.
        # login() replaces both on every refresh/reconnect, so those copies
        # became stale and silently broke every candle + greeks call.
        # They are now properties that always read the live client; the
        # `_*_override` slots exist only so tests can inject fakes.
        self._api_override = None
        self._auth_token_override = None
        # Reason for the most recent greeks fetch ("ok", "auth_failed", ...).
        # Set by get_option_greeks(); read by DataWorker._fetch_greeks() so a
        # token failure is distinguishable from a rate limit.
        self.last_greeks_reason = None

        # Tokens mapping [Phase 10] — only NIFTY and BANKNIFTY
        self.supported_indices = {
            "NIFTY": "99926000",
            "BANKNIFTY": "99926009",
        }
        self.vix_token = "99926017"  # VIX is global

        # ═══════════════════════════════════════════════════════════════════
        # PHASE 1: GIFT NIFTY (Futures) Token for Premium Analysis
        # ═══════════════════════════════════════════════════════════════════
        # GIFT NIFTY = NIFTY Futures traded on NSE (not SGX Nifty)
        # Token fetched dynamically from API on first use, cached thereafter
        self.gift_nifty_token = None  # Lazy-loaded on first use

        # Phase 32: Volume Proxies (BEES Strategy)
        self.volume_proxies = {
            "99926000": "10576",  # NIFTY -> NIFTYBEES-EQ
            "99926009": "11439",  # BANKNIFTY -> BANKBEES-EQ
        }

        # Main Config for sizing
        try:
            from src.utils.config import load_config
            self.cfg = load_config()
            if not self.cfg:
                self.cfg = {}
        except FileNotFoundError:
            logger.warning("config/config.yaml not found - using empty config defaults")
            self.cfg = {}
        except Exception as e:
            logger.error(f"Failed to load config: {e} - using empty config defaults")
            self.cfg = {}

        # Initialize NSE Fetcher for True OI Data
        from src.data.nse_fetcher import get_nse_fetcher

        self.nse_fetcher = get_nse_fetcher()

        # Strategy Modules
        self.regime_detector = MarketRegimeDetector()
        self.iv_service = IVRankService()
        self.oi_scanner = OptionChainScanner(window_size=20)
        self.oi_microstructure_engine = OptionChainMicrostructureEngine(history_window=5)
        self.generator = SignalGenerator(
            self.regime_detector, self.iv_service, self.oi_scanner, self.api_client
        )

        # Utilities (Phase 11.3)
        self.db = get_db_manager()
        self.strike_selector = StrikeSelector(target_delta_min=0.3, target_delta_max=0.5)
        # 2026-07-10: RSI (intraday + daily) for the SL/TP RSI-confirmation
        # modifiers in trade_orchestrator.py. Computed from intraday_candles_5m
        # (real 5+ year 5-min history) — throttled per-symbol since it barely
        # changes within a single ~10s cycle and a DB query every cycle would
        # be wasteful. symbol -> (computed_at, rsi, daily_rsi).
        self._rsi_cache: dict[str, tuple] = {}
        self._RSI_CACHE_TTL_SECS = 60

        capital = float(self.cfg.get("trading", {}).get("capital", 100000.0))
        risk_pct = float(self.cfg.get("trading", {}).get("risk_per_trade", 2.0))

        self.position_sizer = PositionSizer(capital=capital, risk_per_trade_pct=risk_pct)
        self.risk_manager = RiskManager(trailing_sl_pct=15.0, take_profit_pct=50.0)
        self.exit_trigger = ExitTriggerService()

        # Phase 24: Institutional Alpha Integration
        self.alpha_tracker = AlphaMetricsTracker()

        # Phase 27: Elite Notifications
        bot_token = self.cfg.get("telegram", {}).get("bot_token")
        chat_id = self.cfg.get("telegram", {}).get("chat_id")
        self.notifier = TelegramNotifier(bot_token, chat_id)

        # ═════════════════════════════════════════════════════════════════════
        # PHASE 2: Initialize Global Markets Analytics Modules
        # ═════════════════════════════════════════════════════════════════════
        try:
            self.reversal_detector = ReversalDetectorModule()
            self.event_detector = GlobalEventDetectorModule()
            logger.info("✅ Phase 2 Analytics Modules Initialized Successfully")
        except Exception as e:
            logger.error(f"⚠️ Phase 2 modules failed to initialize: {e}")
            # Graceful degradation - set to None for safety checks
            self.reversal_detector = None
            self.event_detector = None

        # Phase 33: Transparency System Infrastructure
        # Async Data Management
        self.cache = DataCache()
        self.worker = DataWorker(self, self.cache)

        # Phase 28: Massive Data Population & Optimized Schema
        self.ticker_map = {"NIFTY": 1, "BANKNIFTY": 2}
        for sym in self.supported_indices:
            self._startup_backfill(sym, self.supported_indices[sym])
            if not self.cache.symbols[sym].ohlc.empty:
                try:
                    last_ts = self.cache.symbols[sym].ohlc["time"].iloc[-1]
                    last_dt = (
                        datetime.utcfromtimestamp(last_ts)
                        if isinstance(last_ts, (int, float))
                        else pd.to_datetime(last_ts).to_pydatetime().replace(tzinfo=None)
                    )
                    today_start = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
                    if last_dt < today_start:
                        logger.info(f"[CACHE-FRESH] {sym}: Last candle {last_dt.isoformat()} stale. Triggering immediate fetch.")
                        self.worker._fetch_index_data(0, symbol=sym)
                except Exception as e:
                    logger.warning(f"[CACHE-FRESH] Error for {sym}: {e}")
        # Prime greeks chain for all symbols in background (avoids cold-start wait)
        for _sym in SUPPORTED_SYMBOLS:
            _sc = self.cache.symbols.get(_sym)
            if _sc and not _sc.greeks_chain:
                threading.Thread(
                    target=self.worker._fetch_greeks,
                    args=(_sym,),
                    daemon=True,
                ).start()
        self.global_smc = {"NIFTY": {}, "BANKNIFTY": {}}
        self._global_smc_ready = False
        for _sym in SUPPORTED_SYMBOLS:
            threading.Thread(target=self._compute_or_load_global_smc, args=(_sym,), daemon=True).start()
        self._eod_backfill_done = False

        self.current_regime = "UNKNOWN"
        self._last_archive_key = {}
        self._last_archive_time = {}
        self.last_batch_fetch = datetime.min
        self._consecutive_no_signal = {}
        self._last_chain_guard_log = {}

        self.scheduler = None
        self.scheduler_enabled = True

    # ── live broker session (never cached) ────────────────────────────────
    # 2026-11-02: `api` and `auth_token` used to be copied once in __init__.
    # login() replaces both on every refresh/reconnect, so those copies became
    # stale and silently broke every candle + greeks call (AG8001). They are
    # now properties that always read the live client; the `_*_override` slots
    # exist only so tests can inject fakes.
    @property
    def api(self):
        if self._api_override is not None:
            return self._api_override
        if self.api_client is None:
            return None
        return self.api_client.get_api()

    @api.setter
    def api(self, value):
        self._api_override = value

    @property
    def auth_token(self):
        if self._auth_token_override is not None:
            return self._auth_token_override
        if self.api_client is None:
            return None
        return self.api_client.get_auth_token()

    @auth_token.setter
    def auth_token(self, value):
        self._auth_token_override = value

    def _init_scheduler(self, config_override: dict | None = None):
        """Create the APScheduler for background jobs.

        Config is read from ``self.cfg["scheduler"]`` or *config_override*.
        The scheduler is **not started** here — :meth:`run` starts it.
        """
        from scripts.engine.job_registry import create_scheduler
        cfg = config_override if config_override is not None else self.cfg.get("scheduler", {})
        self.scheduler = create_scheduler(self, cfg)

    def _startup_backfill(self, symbol="NIFTY", token=None, switch_version=None):
        """Phase 28: Institutional Backfill - Optimized Schema Integration."""
        target_symbol = symbol
        target_token = token if token else self.supported_indices.get(symbol)
        if not target_token:
            logger.error(f"No token found for symbol {symbol}")
            return
        ticker_id = self.ticker_map.get(target_symbol, 1)

        def _check_version():
            if switch_version is not None:
                if self._switching_version != switch_version:
                    logger.info(f"Backfill aborted for {target_symbol}: superseded by newer switch")
                    return False
            return True

        cutoff_ist = last_complete_trading_day_cutoff()
        logger.info(
            f"Starting Elite Alpha Backfill for {target_symbol} (ID: {ticker_id}) — cutoff: {cutoff_ist.strftime('%Y-%m-%d %H:%M')} IST..."
        )
        try:
            # 1. Priming the Cache (In-Memory Live) - Load last 1000 candles for immediate analysis
            prime_df = self.db.get_optimized_ohlc(
                ticker_id, cutoff_ist - timedelta(days=30), cutoff_ist
            )
            if hasattr(prime_df, "empty") and not prime_df.empty:
                with self.cache.lock:
                    self.cache.symbols[target_symbol].ohlc = prime_df.tail(1500)
                logger.info(
                    f"Cache Primed: Loaded {len(self.cache.symbols[target_symbol].ohlc)} candles for {target_symbol}"
                )
            else:
                logger.warning(
                    f"Cache Priming: NO historical data found in DB for {target_symbol} (ticker_id={ticker_id})"
                )

            # Helper: fetch NIFTYBEES volume and merge into rows (see volume_proxy.py)

            # FIX #11: Check if superseded by newer switch
            if not _check_version():
                return

            # 2. Full backfill if DB has < 100 candles (new symbol or sparse data)
            if prime_df.empty or len(prime_df) < 100:
                logger.info(
                    f"Full backfill needed for {target_symbol} — < 100 candles in DB. Fetching 30 days from API..."
                )
                to_date = cutoff_ist.strftime("%Y-%m-%d %H:%M")
                from_date = (cutoff_ist - timedelta(days=30)).strftime("%Y-%m-%d %H:%M")
                df_data = self.api_client.get_historical_data(
                    exchange="NSE",
                    symbol_token=target_token,
                    interval="FIVE_MINUTE",
                    from_date=from_date,
                    to_date=to_date,
                )
                if df_data is not None and not df_data.empty:
                    rows = []
                    for d in df_data:
                        try:
                            rows.append(
                                (
                                    d[0],
                                    ticker_id,
                                    float(d[1]),
                                    float(d[2]),
                                    float(d[3]),
                                    float(d[4]),
                                    int(d[5]),
                                )
                            )
                        except (IndexError, ValueError):
                            continue
                    if rows:
                        rows = merge_bees_volume(self.api_client, self.volume_proxies, target_token, rows, from_date, to_date)
                        self.db.insert_optimized_candles(ticker_id, rows)
                        logger.info(
                            f"Full backfill complete: Inserted {len(rows)} candles for {target_symbol}"
                        )
                        # Re-prime cache from DB after insert
                        prime_df = self.db.get_optimized_ohlc(
                            ticker_id, cutoff_ist - timedelta(days=30), cutoff_ist
                        )
                if hasattr(prime_df, "empty") and not prime_df.empty:
                    with self.cache.lock:
                        self.cache.symbols[target_symbol].ohlc = prime_df.tail(1500)
                else:
                    logger.warning(
                        f"Full backfill: API returned no data for {target_symbol} (weekend or API limit)"
                    )
            else:
                logger.info(
                    f"Alpha Backfill: {target_symbol} has {len(prime_df)} candles — checking gaps only."
                )

            # FIX #11: Check if superseded by newer switch
            if not _check_version():
                return

            # Gap sync (run always if not already doing full backfill)
            if len(prime_df) >= 100:
                # 2026-11-03: check only the recent window and only refetch when
                # a *block* of bars is missing. Isolated tail holes (e.g. a bar
                # the REST merge never saw on one day) are not worth a 30-day
                # refetch — that refetch on every startup is what kept the
                # historical-data circuit breaker opening.
                gaps = self.db.check_optimized_gaps(ticker_id, days=5)
                _GAP_REFETCH_THRESHOLD = 40  # ≈ half a session
                if len(gaps) > _GAP_REFETCH_THRESHOLD:
                    logger.info(f"Syncing {len(gaps)} missing bars for {target_symbol}...")
                    to_date = cutoff_ist.strftime("%Y-%m-%d %H:%M")
                    from_date = (cutoff_ist - timedelta(days=5)).strftime("%Y-%m-%d %H:%M")
                    df_gap = self.api_client.get_historical_data(
                        exchange="NSE",
                        symbol_token=target_token,
                        interval="FIVE_MINUTE",
                        from_date=from_date,
                        to_date=to_date,
                    )
                    if df_gap is not None and (
                        hasattr(df_gap, "empty")
                        and not df_gap.empty
                        or isinstance(df_gap, list)
                        and df_gap
                    ):
                        rows = []
                        for d in df_gap:
                            try:
                                rows.append(
                                    (
                                        d[0],
                                        ticker_id,
                                        float(d[1]),
                                        float(d[2]),
                                        float(d[3]),
                                        float(d[4]),
                                        int(d[5]),
                                    )
                                )
                            except (IndexError, ValueError):
                                continue
                        if rows:
                            rows = merge_bees_volume(self.api_client, self.volume_proxies, target_token, rows, from_date, to_date)
                            self.db.insert_optimized_candles(ticker_id, rows)
                            logger.info(
                                f"Gap sync complete: Synced {len(rows)} candles for {target_symbol}"
                            )
                else:
                    logger.info(
                        f"Gap check: {target_symbol} has {len(gaps)} isolated missing "
                        f"bar(s) in the last 5 days — below the refetch threshold, skipping."
                    )

            # 3. Global SMC is now computed asynchronously in _compute_or_load_global_smc
            # (called from __init__ in a background thread)

        except Exception as e:
            logger.error(f"Elite Backfill Failed for {target_symbol}: {e}")

    def _eod_backfill(self):
        for sym, tok in self.supported_indices.items():
            try:
                run_eod_backfill(
                    self.api_client, self.db, self.cache,
                    sym, tok, self.ticker_map, self.volume_proxies,
                    lambda s=sym: self._compute_or_load_global_smc(s)
                )
            except Exception as e:
                logger.error(f"EOD backfill failed for {sym}: {e}")

    def _compute_or_load_global_smc(self, symbol="NIFTY", token=None):
        target_token = token if token else self.supported_indices.get(symbol)
        if not target_token:
            return
        existing = self.global_smc.get(symbol, {})
        result = compute_global_smc(
            self.db, self.generator, self.ticker_map,
            symbol, target_token, existing
        )
        self.global_smc[symbol] = result

    def _init_api(self):
        from src.api.angelone_client import get_angel_client
        import os

        # ENGINE_FEED=leverage: market data comes from the LEVERAGE backend
        # (which holds the AngelOne session); no broker login here.
        from src.api.leverage_feed_client import feed_enabled, LeverageFeedClient
        if feed_enabled():
            logger.warning("[LEVERAGE-FEED] ENGINE_FEED=leverage — using the LEVERAGE backend, no AngelOne login")
            return LeverageFeedClient()

        # WEEKEND_MODE bypass: when set, skip AngelOne login. The diagnostic
        # (inject_index_tick + SSE) doesn't need a live broker connection.
        # All real-WS tick paths are also blocked in data_worker when
        # DEBUG_INJECT=1, so a None api_client is safe.
        if os.environ.get("WEEKEND_MODE") == "1":
            try:
                from src.utils.logger import setup_logger
                _log = setup_logger(__name__)
                _log.warning("[WEEKEND_MODE] Skipping AngelOne login (bypass enabled)")
            except Exception:
                print("[WEEKEND_MODE] Skipping AngelOne login (bypass enabled)")
            return None

        client = get_angel_client()
        if not client.is_connected:
            if not client.login():
                raise Exception("Failed to login to AngelOne")
        return client



    # OLD get_gift_nifty_token() METHOD REMOVED - SEE LINE 1310 FOR NEW VERSION

    def get_historical_data(self, token, interval, days, retry_offset_days=0, exchange="NSE", skip_cooldown=False):
        return fetch_historical_data(
            self.api, self.cache, self.worker,
            token, interval, days, retry_offset_days, exchange, skip_cooldown
        )

    def get_option_greeks(self, symbol="NIFTY"):
        """Fetch the nearest-expiry option chain.

        Returns a list of contracts (possibly empty) or None on a transient
        failure.  Also records the classified reason on `self.last_greeks_reason`
        so DataWorker can tell an invalid JWT apart from a rate limit and can
        trigger a re-login instead of silently serving a frozen chain.
        """
        from scripts.engine.greeks_fetcher import fetch_option_greeks_ex

        if hasattr(self.api_client, "fetch_option_greeks"):   # LEVERAGE feed
            contracts, reason = self.api_client.fetch_option_greeks(symbol)
            self.last_greeks_reason = reason
            if reason not in ("ok", "empty", "no_expiries"):
                logger.warning("[GREEKS] %s feed fetch failed: reason=%s", symbol, reason)
            return contracts

        contracts, reason = fetch_option_greeks_ex(
            self.api_client, self.auth_token, self.api_client.config,
            symbol, self.cache,
        )
        self.last_greeks_reason = reason
        if reason not in ("ok", "empty", "no_expiries"):
            logger.warning(
                "[GREEKS] %s fetch failed: reason=%s", symbol, reason
            )
        return contracts

    def get_multi_expiry_greeks(self, symbol="NIFTY"):
        from scripts.engine.vol_surface_fetcher import fetch_multi_expiry_greeks
        return fetch_multi_expiry_greeks(
            self.api_client, self.auth_token, self.api_client.config,
            symbol, self.cache
        )

    def get_ltp(self, exchange, token):
        try:
            return self.api_client.get_ltp(exchange, token) or 0.0
        except Exception:
            return 0.0

    def get_gift_nifty_token(self):
        if self.gift_nifty_token:
            return self.gift_nifty_token
        token = resolve_gift_nifty_token(self.api_client)
        if token:
            self.gift_nifty_token = token
        return token

    def run(self):
        logger.info("=" * 60)
        logger.info("OPTIMIZED SIGNAL ENGINE v2.5: ACTIVE")
        logger.info("=" * 60)
        self.worker.start()
        logger.info("ScripMaster initialized and ready for token resolution")

        # Initial VIX fetch to warm up the cache before scheduler starts
        logger.debug("Warming up VIX cache on startup (non-blocking)...")
        vix_warmup_thread = threading.Thread(target=self.worker._fetch_vix, daemon=True)
        vix_warmup_thread.start()
        vix_warmup_thread.join(timeout=5.0)
        if vix_warmup_thread.is_alive():
            logger.warning("VIX warmup timed out after 5s - proceeding anyway")

        # Start APScheduler for all background jobs
        if self.scheduler_enabled and self.scheduler:
            self.scheduler.start()
            logger.info(
                f"APScheduler started with {len(self.scheduler.get_jobs())} background jobs"
            )
        elif not self.scheduler_enabled:
            # Fallback: original global markets poller thread
            logger.info("APScheduler disabled — starting global markets poller thread")
            global_markets_thread = threading.Thread(
                target=start_global_markets_poller, args=(self.cache,), daemon=True
            )
            global_markets_thread.start()

        # Keep the main thread alive so the scheduler can fire its jobs.
        # The scheduler runs its own daemon thread pool internally.
        try:
            while True:
                time.sleep(5)
        except KeyboardInterrupt:
            logger.info("Engine Shutdown requested.")
            self.worker.running = False
            if self.scheduler:
                self.scheduler.shutdown(wait=False)
            try:
                self.db.close_all_connections()
            except Exception:
                pass

    def _print_heartbeat(self):
        ist = pytz.timezone("Asia/Kolkata")
        now_dt = datetime.now(ist)
        with self.cache.lock:
            vix = float(self.cache.vix_ohlc["close"].iloc[-1]) if not self.cache.vix_ohlc.empty else 0
            cooling_hist = self.cache.is_cooling("historical")
            cooling_greeks = self.cache.is_cooling("greeks")
        api_status = "COOL" if (cooling_hist or cooling_greeks) else "LIVE"

        parts = []
        for _sym in SUPPORTED_SYMBOLS:
            sc = self.cache.symbols[_sym]
            ltp = sc.spot_ltp or 0
            last_tick = getattr(self.worker, f"last_index_tick_{_sym}", now_dt - timedelta(minutes=1))
            if hasattr(last_tick, 'tzinfo') and last_tick.tzinfo is None:
                last_tick = ist.localize(last_tick)
            tick_status = "OK" if (now_dt - last_tick).total_seconds() < 10 else "STALE"
            parts.append(f"{_sym}: {ltp} ({tick_status})")
        sys.stdout.write(
            f"\r[{now_dt.strftime('%H:%M:%S')}] {' | '.join(parts)} | VIX: {vix} | API: {api_status} "
        )
        sys.stdout.flush()

    def _process_cycle(self):
        for _sym in SUPPORTED_SYMBOLS:
            self.cache._current_symbol = _sym
            sc = self.cache.symbols[_sym]
            try:
                with tracing.span(f"process_cycle_{_sym}"):
                    self._process_cycle_for_symbol(_sym, sc)
            except Exception as e:
                logger.error(f"Process cycle failed for {_sym}: {e}")

    def _get_rsi_cached(self, symbol: str) -> tuple:
        """Throttled intraday/daily RSI for the trade_orchestrator RSI
        modifiers — recomputed at most once per _RSI_CACHE_TTL_SECS since it
        barely moves within a single ~10s cycle. Returns (rsi, daily_rsi),
        both float('nan')-free (rsi_from_history already neutral-defaults)."""
        now = time.time()
        cached = self._rsi_cache.get(symbol)
        if cached and (now - cached[0]) < self._RSI_CACHE_TTL_SECS:
            return cached[1], cached[2]
        try:
            rsi = compute_intraday_rsi(self.db, symbol)
            daily_rsi = compute_daily_rsi(self.db, symbol)
        except Exception as e:
            logger.debug(f"[RSI] cache refresh failed for {symbol}: {e}")
            rsi, daily_rsi = (cached[1], cached[2]) if cached else (50.0, 50.0)
        self._rsi_cache[symbol] = (now, rsi, daily_rsi)
        return rsi, daily_rsi

    def _process_cycle_for_symbol(self, symbol, sc):

        with self.cache.lock:
            nifty_df = sc.ohlc.copy()
            nifty_15m = sc.ohlc_15m.copy()
            nifty_1h = sc.ohlc_1h.copy()
            vix_df = self.cache.vix_ohlc.copy()
            # R1 FIX: Shallow list copy under lock — expensive deepcopy moved outside
            # to avoid blocking /api/status and other endpoints for 1-3 seconds.
            greeks_ref = list(self.cache.greeks_chain) if self.cache.greeks_chain else []
            greeks_len = len(greeks_ref)

        # ── CHAIN GUARD (2026-11-03, I1) ──────────────────────────────────
        # On 2026-11-03 the 09:15 cycle ranked the chain restored from disk
        # (yesterday's premiums) against the live spot, producing
        # "BUY_CE 23300CE @ ₹98" while the real premium was >₹200. The paper
        # engine's fill gate refused the trade, but the signal was still
        # displayed as live. Never produce an actionable signal from a chain
        # that is not demonstrably current.
        if greeks_len:
            from scripts.engine import chain_state as _chain_state
            from scripts.engine.job_registry import _is_market_hours as _mh

            if _mh():
                _blocked, _why = _chain_state.blocks_signal_generation(sc, market_open=True)
                if _blocked:
                    _now_ts = time.time()
                    _last_guard = self._last_chain_guard_log.get(symbol, 0.0)
                    if _now_ts - _last_guard > 60:
                        self._last_chain_guard_log[symbol] = _now_ts
                        logger.warning(
                            "[CHAIN-GUARD] %s signal cycle skipped — %s "
                            "(no actionable signal from a stale chain)",
                            symbol, _why,
                        )
                    return

            # 2026-11-03 (Phase 1): a shallow per-contract copy is enough — the
            # chain entries hold scalars only — and it is ~100x cheaper than the
            # deepcopy that ran here every 10 s for every symbol.
            greeks_chain = [dict(o) for o in greeks_ref] if greeks_ref else []

        # Diagnostics: Warn on empty chain during market hours
        if greeks_len == 0:
            now_hour = datetime.now(pytz.timezone("Asia/Kolkata")).hour
            is_market_hours = 9 <= now_hour <= 15
            if is_market_hours:
                logger.warning(
                    f"⚠️ Greeks chain EMPTY during market hours ({now_hour}:00 IST). "
                    f"Spot={self.cache.nifty_spot_ltp:.0f} | "
                    f"Greeks status={self.cache.greeks_status} | "
                    f"Last fetch={self.cache.last_fetch_time.get('greeks', 'never')}"
                )
        else:
            logger.debug(f"Greeks chain OK: {greeks_len} contracts")

        if nifty_df.empty:
            return

        if vix_df.empty:
            # Use cached VIX if available, only default to 15.0 as last resort
            if not self.cache.vix_ohlc.empty:
                with self.cache.lock:
                    vix_df = self.cache.vix_ohlc.copy()
                logger.debug("Using cached VIX data from previous fetch")
            else:
                logger.warning(
                    "⚠ VIX data empty and no cache available. Using neutral VIX=15.0 (signals may be 0.0)"
                )
                vix_df = pd.DataFrame([{"close": 15.0}])

        current_vix = vix_df["close"].iloc[-1]
        vix_history = vix_df["close"]

        # Calculate live GIFT NIFTY premium every cycle for continuous analysis
        with self.cache.lock:
            nifty_sc = self.cache.symbols.get("NIFTY")
            current_nifty_price = nifty_sc.spot_ltp if nifty_sc else 0
            current_gift_price = self.cache.gift_nifty_ltp or 0
        if current_gift_price > 0 and current_nifty_price > 0:
            live_premium = current_gift_price - current_nifty_price
            with self.cache.lock:
                self.cache.gift_nifty_premium = live_premium
                self.cache.gift_nifty_premium_history.append(live_premium)
                if len(self.cache.gift_nifty_premium_history) > 100:
                    self.cache.gift_nifty_premium_history = self.cache.gift_nifty_premium_history[-100:]
            logger.debug(
                f"📊 Live GIFT Premium: ₹{live_premium:+.0f} (GIFT={current_gift_price:,.0f} - Spot={current_nifty_price:,.0f})"
            )

        # ═════════════════════════════════════════════════════════════════════
        # PHASE 2: GLOBAL MARKETS ANALYTICS
        # ═════════════════════════════════════════════════════════════════════
        reversal_signal, event_alerts = run_phase2_analytics(
            self.cache, self.reversal_detector, self.event_detector, current_vix
        )

        # ═════════════════════════════════════════════════════════════════════

        # Conditional SMC computation: only run on new 5-min candle completion
        latest_candle_time = nifty_df["time"].iloc[-1] if not nifty_df.empty else None
        with self.cache.lock:
            cached_smc = self.cache.latest_smc
            _should_run_smc = False
            if latest_candle_time is not None:
                if self.cache.last_smc_run_time is None:
                    _should_run_smc = True
                else:
                    _lct = pd.to_datetime(latest_candle_time)
                    _lrt = pd.to_datetime(self.cache.last_smc_run_time)
                    if _lct.tz is not None: _lct = _lct.tz_localize(None)
                    if _lrt.tz is not None: _lrt = _lrt.tz_localize(None)
                    _should_run_smc = _lct > _lrt
                    
            if _should_run_smc:
                with tracing.span(f"smc_compute_{symbol}"):
                    try:
                        fresh_smc = self.generator.smc_extractor.extract_all(nifty_df)
                        try:
                            global_smc_data = self.global_smc.get(symbol, {})
                            if global_smc_data:
                                fresh_smc["confluence_zones"] = (
                                    self.generator.smc_extractor.detect_confluence(
                                        fresh_smc, global_smc_data
                                    )
                                )
                        except Exception as conf_err:
                            logger.error(f"[SMC-CONFLUENCE] detect_confluence failed: {conf_err}")
                        self.cache.latest_smc = fresh_smc
                        self.cache.last_smc_run_time = latest_candle_time
                        cached_smc = fresh_smc
                    except Exception as smc_err:
                        logger.error(
                            f"[SMC-EXTRACT] extract_all failed at candle {latest_candle_time}: {smc_err}"
                        )
                        fresh_smc = None
                    if fresh_smc is not None:
                        try:
                            self.db.ensure_smc_zones_table()
                            ticker_id = self.ticker_map.get(self.cache._current_symbol, 1)
                            for ob in fresh_smc.get("order_blocks", []):
                                self.db.upsert_smc_zone(
                                    ticker_id,
                                    {
                                        "zone_type": "ORDER_BLOCK",
                                        "direction": ob["type"],
                                        "top": ob["top"],
                                        "bottom": ob["bottom"],
                                        "strength": 1.0,
                                        "timeframe": "5m",
                                        "mitigated": ob.get("mitigated", False),
                                    },
                                )
                            for fvg in fresh_smc.get("fvgs", []):
                                self.db.upsert_smc_zone(
                                    ticker_id,
                                    {
                                        "zone_type": "FVG",
                                        "direction": fvg["type"],
                                        "top": fvg["top"],
                                        "bottom": fvg["bottom"],
                                        "strength": 1.0,
                                        "timeframe": "5m",
                                        "mitigated": fvg.get("mitigated", False),
                                    },
                                )
                            for sw in fresh_smc.get("liquidity_sweeps", []):
                                self.db.upsert_smc_zone(
                                    ticker_id,
                                    {
                                        "zone_type": "SWEEP",
                                        "direction": sw["type"],
                                        "top": sw.get("level", 0),
                                        "bottom": sw.get("level", 0),
                                        "strength": 1.0,
                                        "timeframe": "5m",
                                        "mitigated": False,
                                    },
                                )
                            self.db.clear_mitigated_zones(ticker_id, older_than_days=7)
                        except Exception as zone_err:
                            logger.error(
                                f"[SMC-ZONES] Persist/upsert error at candle {latest_candle_time}: {zone_err}"
                            )
                    logger.debug(f"[SMC-CACHE] Fresh compute on candle {latest_candle_time}")

        # Snapshot cache values under lock for thread safety
        with self.cache.lock:
            _spot_ltp = self.cache.nifty_spot_ltp
            _gift_ltp = self.cache.gift_nifty_ltp
            _daily_high = self.cache.nifty_daily_high if self.cache.nifty_daily_high > 0 else None
            _daily_low = self.cache.nifty_daily_low if self.cache.nifty_daily_low < float("inf") else None
            _gift_premium      = self.cache.gift_nifty_premium
            _gift_premium_hist = list(self.cache.gift_nifty_premium_history)
            _futures_oi_pattern = dict(self.cache.futures_oi_pattern)
            _futures_oi_ready   = any(
                len(h) >= 2 for h in self.cache.futures_oi_history.values()
            )

        # FIX #5: Live FVG/OB mitigation check against real-time LTP every cycle
        if cached_smc and _spot_ltp and _spot_ltp > 0:
            try:
                cached_smc = update_live_fvg_mitigation(cached_smc, _spot_ltp)
            except Exception as fvg_err:
                logger.error(f"[FVG-LIVE] update_live_fvg_mitigation failed: {fvg_err}")
            try:
                cached_smc = update_live_ob_mitigation(cached_smc, _spot_ltp)
            except Exception as ob_err:
                logger.error(f"[OB-LIVE] update_live_ob_mitigation failed: {ob_err}")
            with self.cache.lock:
                self.cache.latest_smc = cached_smc

        # Compute nearest zones every cycle (independent of SMC recompute — handles global_smc race)
        global_smc_data = self.global_smc.get(symbol, {})
        if cached_smc is not None and global_smc_data:
            try:
                current_spot = (
                    _spot_ltp
                    or (nifty_df["close"].iloc[-1] if not nifty_df.empty else 0)
                    or 0
                )
                if current_spot > 0:
                    cached_smc["nearest_zones"] = self.generator.smc_extractor.get_nearest_zones(
                        cached_smc, global_smc_data, current_spot
                    )
            except Exception as near_err:
                logger.error(f"[SMC-NEAREST] get_nearest_zones failed: {near_err}")

        # Cache for Trade Orchestrator
        self.generator._microstructure_cache = getattr(sc, 'oi_microstructure', {})
        self.generator._gex_cache = getattr(sc, '_last_gex', {})
        self.generator._eife_cache = getattr(sc, 'eife_data', {})
        _rsi, _daily_rsi = self._get_rsi_cached(symbol)
        with tracing.span(f"signal_gen_{symbol}"):
            result = self.generator.analyze_market(
                nifty_df,
                current_vix,
                vix_history,
                option_chain=greeks_chain,
                active_symbol=self.cache._current_symbol,
                df_15m=nifty_15m,
                rsi=_rsi,
                daily_rsi=_daily_rsi,
                df_1h=nifty_1h,
                fii_data=self.cache.fii_data,
                global_smc=global_smc_data,
                smc_data=cached_smc,
                reversal_signal=reversal_signal,
                event_alerts=event_alerts,
                current_spot_ws=_spot_ltp,
                gift_nifty_ltp=_gift_ltp,
                daily_high=_daily_high,
                daily_low=_daily_low,
                focus_token=getattr(sc, 'manual_focused_token', None),
                gift_nifty_premium=_gift_premium,
                gift_nifty_premium_history=_gift_premium_hist,
                futures_oi_pattern=_futures_oi_pattern,
                futures_oi_ready=_futures_oi_ready,
        )

        if result.get("signal") == "ERROR":
            logger.error(f"SignalGenerator Error: {result.get('error')}")
            return

        try:
            # Phase 40: LINK discovered opportunities to immediate WebSocket subscription
            if result.get("strike_opportunities"):
                opp_tokens = []
                for opp in result["strike_opportunities"]:
                    if opp.get("token"):
                        opp_tokens.append(str(opp["token"]))
                if opp_tokens:
                    self.worker.set_target_tokens(opp_tokens)

            # Inject real LTPs and format Action Steps before archiving/caching
            target_tokens_for_smc = []
            if (
                getattr(self, "api_client", None)
                and result.get("strike_opportunities")
                and self.cache.greeks_chain
            ):
                expiry = self.cache.greeks_chain[0].get("expiry")
                if expiry:
                    # Phase 18: Batch LTP Resolution
                    missing_tokens = []
                    for opp in result["strike_opportunities"]:
                        t = self.api_client.get_token_for_option(
                            self.cache._current_symbol, expiry, opp["strike"], opp["type"]
                        )
                        if t:
                            opp["token"] = str(t)
                            if str(t) not in self.cache.options_ohlc:
                                missing_tokens.append(str(t))

                    # Collect target tokens for background SMC worker
                    target_tokens_for_smc = [
                        opp["token"] for opp in result["strike_opportunities"] if opp.get("token")
                    ]

                    if target_tokens_for_smc:
                        logger.debug(
                            f"Found {len(target_tokens_for_smc)} target tokens for SMC. Setting worker..."
                        )
                        self.worker.set_target_tokens(target_tokens_for_smc[:10])

                    # Sync logic with top opportunity
                    if result.get("top_opportunity"):
                        for opp in result["strike_opportunities"]:
                            if (
                                opp["strike"] == result["top_opportunity"]["strike"]
                                and opp["type"] == result["top_opportunity"]["type"]
                            ):
                                result["top_opportunity"]["ltp"] = opp["ltp"]
                                with self.cache.lock:
                                    self.cache.thesis_option_ltp = float(opp.get("ltp", 0))
                                symbol = self.cache._current_symbol if self.cache._current_symbol else "NIFTY"
                                if result.get("action_steps") and "BUY " in result["action_steps"][0]:
                                    result["action_steps"] = [
                                        f"BUY {symbol} {int(opp['strike'])} {opp['type']} @ Rs. {opp['ltp']:.2f}"
                                    ]

                    # Sync logic with spread prices
                    if result.get("spread_details"):
                        for leg_key in ["call_leg", "put_leg", "buy_leg", "sell_leg"]:
                            if leg_key in result["spread_details"]:
                                leg = result["spread_details"][leg_key]
                                cache_key = f"{expiry}_{leg['strikePrice']}_{leg['optionType']}"
                                with self.cache.lock:
                                    token = self.cache.token_map.get(cache_key)
                                if not token:
                                    token = self.api_client.get_token_for_option(
                                        self.cache._current_symbol,
                                        expiry,
                                        float(leg["strikePrice"]),
                                        leg["optionType"],
                                    )
                                    if token:
                                        with self.cache.lock:
                                            self.cache.token_map[cache_key] = token

                                if token:
                                    live_ltp = self.get_ltp("NFO", token)
                                    if live_ltp and live_ltp > 0:
                                        leg["lastPrice"] = live_ltp

                        spr = result["spread_details"]
                        symbol = self.cache._current_symbol if self.cache._current_symbol else "NIFTY"
                        if "call_leg" in spr and "put_leg" in spr:
                            spr["net_credit"] = float(spr["call_leg"].get("lastPrice", 0)) + float(
                                spr["put_leg"].get("lastPrice", 0)
                            )
                            if result.get("action_steps"):
                                result["action_steps"] = [
                                    f"STEP 1: SELL {symbol} {int(float(spr['call_leg']['strikePrice']))} CE @ Rs. {float(spr['call_leg'].get('lastPrice', 0)):.2f}",
                                    f"STEP 2: SELL {symbol} {int(float(spr['put_leg']['strikePrice']))} PE @ Rs. {float(spr['put_leg'].get('lastPrice', 0)):.2f}",
                                ]
                        elif "sell_leg" in spr and "buy_leg" in spr:
                            spr["net_credit"] = max(
                                0,
                                float(spr["sell_leg"].get("lastPrice", 0))
                                - float(spr["buy_leg"].get("lastPrice", 0)),
                            )
                            if result.get("action_steps"):
                                opt_type = spr["sell_leg"]["optionType"]
                                result["action_steps"] = [
                                    f"STEP 1: SELL {symbol} {int(float(spr['sell_leg']['strikePrice']))} {opt_type} @ Rs. {float(spr['sell_leg'].get('lastPrice', 0)):.2f}",
                                    f"STEP 2: BUY {symbol} {int(float(spr['buy_leg']['strikePrice']))} {opt_type} @ Rs. {float(spr['buy_leg'].get('lastPrice', 0)):.2f}",
                                ]
        except Exception as e:
            logger.warning(f"Post-processing failed after signal generation, saving signal regardless: {e}")

        # Store in cache for dashboard - FIX #3: Signal Persistence
        # Only update latest_signal if actionable or if previous signal is stale (>5 min)
        snipe_score_for_cache = result.get("total_score", 0)
        theta_score_for_cache = result.get("theta_score", 0)
        is_actionable_for_cache = snipe_score_for_cache >= 60 or theta_score_for_cache >= 30

        with self.cache.lock:
            should_update_signal = False

            # C1: Cache hysteresis — prevent rapid signal flips in dashboard
            _new_signal = result.get("signal", "NO_SIGNAL")
            _old_signal = (
                self.cache.latest_signal.get("signal", "NO_SIGNAL")
                if self.cache.latest_signal
                else None
            )
            _new_score = snipe_score_for_cache
            _old_score = (
                self.cache.latest_signal.get("total_score", 0) if self.cache.latest_signal else 0
            )

            # 2026-11-03 (I6): the NO_SIGNAL counter is per-symbol. It used to be
            # one engine-level scalar, so a BANKNIFTY cycle reset NIFTY's count
            # and "2 consecutive NO_SIGNAL cycles" could take minutes, keeping a
            # stale signal preserved on screen.
            _no_sig = self._consecutive_no_signal.get(symbol, 0)

            if _new_signal == _old_signal and _old_signal not in (None, "NO_SIGNAL"):
                should_update_signal = True
                _no_sig = 0
            elif _new_signal != _old_signal and _new_signal not in (None, "NO_SIGNAL"):
                should_update_signal = True
                _no_sig = 0
            elif _new_signal == "NO_SIGNAL" and _old_signal and _old_signal != "NO_SIGNAL":
                _no_sig += 1
                if _no_sig >= 2:
                    should_update_signal = True
                    _no_sig = 0
            elif not self.cache.latest_signal or _old_signal in (None, "NO_SIGNAL"):
                should_update_signal = True
                _no_sig = 0
            elif is_actionable_for_cache and not _old_signal:
                should_update_signal = True
                _no_sig = 0
            else:
                # Check if previous signal is stale (> 5 minutes old)
                prev_timestamp = self.cache.latest_signal.get("timestamp", "")
                if prev_timestamp:
                    try:
                        prev_time = pd.Timestamp(prev_timestamp)
                        if prev_time.tz is not None: prev_time = prev_time.tz_localize(None)
                        now_time = pd.Timestamp.now()
                        if (now_time - prev_time).total_seconds() > 300:
                            should_update_signal = True
                            _no_sig = 0
                    except Exception:
                        pass
            self._consecutive_no_signal[symbol] = _no_sig

            if should_update_signal:
                # Preserve entry_prices/key_levels across signal changes (layout context).
                # exit_strategy is intentionally excluded: it is strike-specific and must
                # never be inherited from a prior cycle for a different strike — doing so
                # injects wrong TP/SL values via _calc_tp_sl_from_analytics.
                _old_signal_data = (
                    dict(self.cache.latest_signal) if self.cache.latest_signal else {}
                )
                for _field in ("entry_prices", "key_levels"):
                    if _old_signal_data.get(_field) and not result.get(_field):
                        result[_field] = __import__("copy").deepcopy(_old_signal_data[_field])
                self.cache.latest_signal = result
                logger.info(
                    f"💚 Latest signal UPDATED: {result.get('signal')} (score: {snipe_score_for_cache:.1f})"
                )
            else:
                logger.debug(
                    f"💜 Latest signal PRESERVED: {self.cache.latest_signal.get('signal')} (age: {(pd.Timestamp.now() - pd.Timestamp(self.cache.latest_signal.get('timestamp', ''))).total_seconds():.0f}s)"
                )

            # ═══════════════════════════════════════════════════════════
            # ALWAYS update analytics data (Phase 2 + Tuesday Decay) even if signal doesn't change
            # This ensures real-time data like decay projections are always current
            # ═══════════════════════════════════════════════════════════

            if reversal_signal:
                self.cache.latest_signal["reversal_signal"] = reversal_signal.to_dict()
            if event_alerts:
                self.cache.latest_signal["event_alerts"] = [evt.to_dict() for evt in event_alerts]

            # ★ Always update decay projection even if signal is NO_SIGNAL
            # This ensures the Tuesday Decay Projector results appear in the dashboard every cycle
            if "tuesday_decay_projection" in result and result["tuesday_decay_projection"]:
                self.cache.latest_signal["tuesday_decay_projection"] = result[
                    "tuesday_decay_projection"
                ]

            # ★ Stamp every cycle so routes_signals can distinguish "engine alive" from
            # "signal unchanged". latest_signal["timestamp"] = signal-generation time (HH:MM:SS,
            # only updated when signal changes). latest_signal["last_cycle_at"] = ISO timestamp
            # updated unconditionally so the stale-signal check uses cycle aliveness, not
            # signal change frequency.
            if self.cache.latest_signal is not None:
                self.cache.latest_signal["last_cycle_at"] = pd.Timestamp.now().isoformat()
            # ═══════════════════════════════════════════════════════════

            # ALWAYS log decision history (don't skip)
            self.cache.decision_logs.insert(
                0,
                {
                    "timestamp": pd.Timestamp.now().strftime("%H:%M:%S"),
                    "signal": result.get("signal", "UNKNOWN"),
                    "score": result.get("total_score", 0),
                    "theta_score": result.get("theta_score", 0),
                    "pros": result.get("pros", [])[:3],
                    "cons": result.get("cons", [])[:3],
                    "was_cached": not should_update_signal,  # Track if from cache
                },
            )
            self.cache.decision_logs = self.cache.decision_logs[:50]  # Keep last 50 (was 20)

            # ═══════════════════════════════════════════════════════════
            # Invalidity recalculation: when LTP hits invalidity, recalculate
            # ═══════════════════════════════════════════════════════════
            try:
                _sig = self.cache.latest_signal
                _exit_strat = _sig.get("exit_strategy", {}) if _sig else {}
                _inv_level = _exit_strat.get("invalidity_level", 0)
                _active_signal = _sig.get("signal", "") if _sig else ""
                if (_inv_level > 0 and _active_signal
                        and _active_signal.startswith(("BUY_", "THETA_"))):
                    _opp = result.get("top_opportunity", {})
                    _current_ltp = float(_opp.get("ltp", 0)) if _opp else 0
                    if _current_ltp > 0 and _current_ltp <= _inv_level:
                        _sc = self.cache.symbols.get(symbol)
                        _new_inv = compute_premium_invalidity(
                            signal_type=_active_signal,
                            entry_price=_exit_strat.get("entry_price", _current_ltp),
                            entry_delta=abs(float(_opp.get("delta", 0.5))),
                            entry_spot=_sig.get("entry_spot", _sc.spot_ltp if _sc else 0),
                            smc_data=_sig.get("index_smc", {}),
                            oi_data=_sig.get("oi_details", {}),
                            entry_atr=float(_sig.get("regime_details", {}).get("atr_value", 50)),
                        )
                        if _new_inv["valid"]:
                            _exit_strat["invalidity_level"] = _new_inv["invalidity_level"]
                            _exit_strat["invalidity_index_level"] = _new_inv["invalidity_index_level"]
                            _exit_strat["invalidity_source"] = _new_inv["invalidity_source"]
                            _exit_strat["invalidity_recalibrated"] = True
                            _exit_strat["stop_loss"] = _new_inv["invalidity_level"]
                            logger.info(
                                f"[INVALIDITY] Recalculated for {_active_signal}: "
                                f"₹{_inv_level:.1f} → ₹{_new_inv['invalidity_level']:.1f} "
                                f"(source: {_new_inv['invalidity_source']})"
                            )
                        else:
                            _exit_strat["invalidity_level"] = 0
                            _exit_strat["invalidity_index_level"] = 0
                            _exit_strat["invalidity_source"] = "INVALIDATED"
                            _sig["status"] = "INVALIDATED"
                            logger.info(
                                f"[INVALIDITY] {_active_signal} INVALIDATED — "
                                f"no valid SL level found after recalculation"
                            )
            except Exception as _inv_e:
                logger.debug(f"[INVALIDITY] Recalculation pass failed (non-critical): {_inv_e}")

        # Sync regime to RiskManager
        regime = result.get("regime_details", {}).get("regime", "UNKNOWN")
        if regime != self.current_regime:
            self.current_regime = regime
            self.risk_manager.update_parameters(regime)

        # Log Institutional Features
        if result.get("gamma_scalping"):
            gs = result["gamma_scalping"]
            logger.info(
                f"⚡ Gamma Scalping Zone: Strike={gs.get('gamma_peak_strike', 'N/A')} | Probability={gs.get('probability', 'N/A')} | Opportunity={gs.get('scalping_opportunity', False)}"
            )

        if result.get("institutional_flow"):
            inst = result["institutional_flow"]
            logger.info(
                f"🏛️ Institutional Flow: {inst.get('flow_alignment', 'NEUTRAL')} | Score={inst.get('score', 0)}/30 | FII Net={inst.get('fii_net', 'N/A')}"
            )

        if result.get("breakdown", {}).get("weighted_pcr"):
            wpcr = result["breakdown"]["weighted_pcr"]
            atm_put = wpcr.get("atm_put_oi", 0)
            atm_call = wpcr.get("atm_call_oi", 0)
            # Format as integer without commas for clarity (commas were confusing in logs)
            atm_put_str = str(int(atm_put)) if atm_put > 0 else "0"
            atm_call_str = str(int(atm_call)) if atm_call > 0 else "0"
            logger.debug(
                f"🎚️ Weighted PCR: {wpcr.get('weighted_pcr', 'N/A')} | Skew={wpcr.get('skew_direction', 'N/A')} | ATM P/C={atm_put_str}/{atm_call_str}"
            )

        # Paper Trading Auto-Execution — see resolve_paper_dispatch_signal() above
        # for the full gating logic (score/type gate, E2/stabilization confirmation
        # proximity, regime-injection direction guard).
        logger.debug(
            "[PAPER-GATE] %s signal=%s raw_trade_type=%s total_score=%.1f theta_score=%.1f top_opp=%s",
            symbol, result.get("signal"), result.get("raw_trade_type"),
            float(result.get("total_score", 0) or 0), float(result.get("theta_score", 0) or 0),
            bool(result.get("top_opportunity")),
        )
        try:
            _pt_result = resolve_paper_dispatch_signal(result, symbol)
            if _pt_result is None:
                # Separate, parallel gate for THETA (premium-selling) signals —
                # see resolve_theta_dispatch_signal() above. Never both: a cycle
                # is either DIRECTIONAL or THETA, not both, so there is no
                # double-dispatch risk here.
                _pt_result = resolve_theta_dispatch_signal(result)
            if _pt_result is not None:
                from scripts.server.paper_trading_engine import get_paper_engine
                get_paper_engine().on_signal_received(symbol, _pt_result)
        except Exception as _pt_err:
            # 2026-07-14: resolve_paper_dispatch_signal()/resolve_theta_dispatch_signal()
            # itself used to sit outside this try — an exception there would
            # propagate uncaught instead of logging. Widened to cover both
            # resolve calls, and log the full traceback (was just str(err)),
            # since a silent one-line error here previously made a real
            # logging-config bug (see paper_trading_engine.py's logger.setLevel
            # fix, same date) very hard to diagnose.
            import traceback
            logger.error("[PAPER] auto-execution dispatch error: %s\n%s", _pt_err, traceback.format_exc())

        # Save historical archive and send telegram (Phase 11.3)
        snipe_score = result.get("total_score", 0)
        theta_score = result.get("theta_score", 0)
        is_actionable = snipe_score >= 60 or theta_score >= 30
        logger.info(
            f"Signal evaluation: action={result.get('signal')}, snipe={snipe_score:.1f}, theta={theta_score:.1f}, actionable={is_actionable}"
        )

        if is_actionable and result.get("signal") != "NO_SIGNAL":
            # Determine Strike String for Logging/Telegram
            strike_str = result.get("target_strike", "ATM")
            premium_price = 0
            if strike_str == "ATM":
                top_opp = result.get("top_opportunity")
                spr = result.get("spread_details")
                premium_price = 0

                if top_opp:
                    strike_str = f"{int(top_opp['strike'])} {top_opp['type']}"
                    premium_price = float(top_opp.get("ltp", 0))
                elif spr and "call_leg" in spr and "put_leg" in spr:
                    # Strangle
                    c_strike = int(float(spr["call_leg"]["strikePrice"]))
                    p_strike = int(float(spr["put_leg"]["strikePrice"]))
                    strike_str = f"{c_strike}CE / {p_strike}PE"
                    premium_price = float(spr.get("net_credit", 0))
                elif spr and "sell_leg" in spr:
                    # Spread
                    s_strike = int(float(spr["sell_leg"]["strikePrice"]))
                    otype = spr["sell_leg"]["optionType"]
                    strike_str = f"{s_strike}{otype} SPREAD"
                    premium_price = float(spr.get("net_credit", 0))
            else:
                # Use premium from top_opp if available
                top_opp = result.get("top_opportunity")
                spr = result.get("spread_details")
                if top_opp:
                    premium_price = float(top_opp.get("ltp", 0))
                elif spr:
                    premium_price = float(spr.get("net_credit", spr.get("total_credit", 0)))

            logger.info(f">>> ACTIONABLE SIGNAL FOUND: {result.get('signal')} ({strike_str}) <<<")
            result["target_strike"] = strike_str  # Sync for Telegram/Archive
            reasoning = "\n".join(result.get("pros", []))

            try:
                # 1. Archive to PostgreSQL — DEDUPLICATED per signal per day
                archive_key = (
                    f"{result.get('signal')}|{strike_str}|{datetime.now().strftime('%Y-%m-%d')}"
                )

                if archive_key != self._last_archive_key.get(symbol):
                    eval_score = float(
                        max(result.get("total_score", 0), result.get("theta_score", 0))
                    )
                    logger.info(
                        f"Archiving signal to DB: {result.get('signal')} at score {eval_score}"
                    )
                    self.db.insert_signal_archive(
                        {
                            # 2026-11-03 (I8): the column is TIMESTAMPTZ; a naive
                            # pd.Timestamp.now() (host = UTC) was interpreted as
                            # IST by the session (pinned Asia/Kolkata) and stored
                            # 5h30m early, so archive rows fell outside a
                            # `now() - interval` window. Stamp an aware IST time.
                            "timestamp": pd.Timestamp.now(tz="Asia/Kolkata"),
                            "regime": result.get("regime_details", {}).get("regime", "UNKNOWN"),
                            "target_strike": strike_str,
                            "signal_direction": result["signal"],
                            "premium_price": float(premium_price),
                            "total_score": eval_score,
                            "adx_value": float(
                                result.get("regime_details", {}).get("adx_value", 0)
                            ),
                            "pcr_value": float(result.get("oi_details", {}).get("pcr", 0)),
                            "reasoning": reasoning,
                        }
                    )
                    self._last_archive_key[symbol] = archive_key
                    self._last_archive_time[symbol] = datetime.now()
                    logger.info("Signal archived successfully")

                    # 2. Telegram Broadcast — only fires on fresh archive
                    logger.info("Broadcasting signal to Telegram...")
                    self.notifier.broadcast_signal(result)
                else:
                    time_since_last = (datetime.now() - self._last_archive_time.get(symbol, datetime.min)).total_seconds()
                    logger.debug(
                        f"Signal archive dedup: skipping repeat archive for {archive_key} ({time_since_last:.0f}s since last)"
                    )
            except Exception as e:
                logger.error(f"Error archiving signal / telegram: {e}")
                import traceback

                logger.debug(traceback.format_exc())

