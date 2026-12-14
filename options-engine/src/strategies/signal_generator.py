"""
Signal Generator Logic
Orchestrates Market Regime, IV Rank, and Option Chain analysis to generate trade signals.
"""

import copy
import statistics
from datetime import datetime
from math import exp

import pandas as pd
import pytz

from ..utils.logger import setup_logger
from .institutional_flow import InstitutionalFlowScorer
from .iv_rank import IVRankService
from .market_regime import MarketRegimeDetector
from .oi_scanner import OptionChainScanner
from .smc_extractor import SMCExtractor
from .spread_selector import SpreadSelector
from .theta_scorer import ThetaScorer
from .trend_momentum import TrendMomentumCalculator

# ── Tuesday Decay Projector (active) ────────────────────────────────
try:
    from ..core.tuesday_decay_projector import TuesdayDecayProjector
except ImportError:
    TuesdayDecayProjector = None


_FV_AVAILABLE = False

try:
    from ..core.gamma_scalping_detector import GammaScalpingDetector
    from ..core.weighted_pcr_calculator import WeightedPCRCalculator

    # IntradayVolatilityBands removed — replaced by KeyMarketInsightsCard (SMC-based levels)
    from .entry_optimizer import EntryOptimizer

    _INST_FEATURES_AVAILABLE = True
except ImportError:
    _INST_FEATURES_AVAILABLE = False
    EntryOptimizer = None

logger = setup_logger("signal_generator", level="DEBUG")

from .analyzers.exit_builder import compute_exit_strategy
from .analyzers.trade_orchestrator import compute_trade_structure
from .analyzers.range_position import calculate_discount_zone
from .analyzers.mtf_aligner import calculate_mtf_alignment
from .analyzers.price_action import compute_price_score_adjustment
from .analyzers.regime_scorer import calculate_regime_score
from .analyzers.session_analyzer import detect_session_context
from .analyzers.smc_scorer import calculate_smc_alignment
from .analyzers.strike_scorer import compute_theta_sell_strikes
from .generators.base_scorer import (
    calculate_adaptive_threshold,
    calculate_exhaustion,
    calculate_hysteresis_status,
    calculate_risk_reward,
    calculate_smc_quality,
    calculate_vix_context,
    check_iv_with_structure_override,
)
from .generators.enrichment import enrich_with_fair_value
from .generators.market_story import calculate_entry_prices, create_market_story, extract_key_levels
from .generators.trade_classifier import (
    FLOW_SCORE_MAX,
    OI_SCORE_MAX,
    SignalTier,
    apply_adx_downgrade,
    check_oi_flow_floor,
    classify_signal_tier,
    select_trade_type,
)
from .utils.option_lookup import lookup_option_data as _lookup_option_data


_NGE_THRESHOLD = 100.0  # calibrate after first run; watch "[NGE] raw=" debug logs


def _compute_nge(greeks_chain: list) -> tuple[float, str]:
    """
    Net Gamma Exposure = Σ[gamma_call × OI_call − gamma_put × OI_put]
    Negative → dealers short-gamma → hedging amplifies moves → MOMENTUM
    Positive → dealers long-gamma  → hedging dampens  moves → MEAN_REV
    """
    nge = 0.0
    for opt in (greeks_chain or []):
        gamma = float(opt.get("gamma") or 0)
        oi    = float(
            opt.get("oi") or opt.get("opnInterest") or opt.get("openInterest") or 0
        )
        sign  = 1.0 if str(opt.get("optionType", "")).upper() == "CE" else -1.0
        nge  += sign * gamma * oi
    logger.debug("[NGE] raw=%.4f threshold=%.1f", nge, _NGE_THRESHOLD)
    if nge < -_NGE_THRESHOLD:
        return nge, "MOMENTUM"
    if nge > _NGE_THRESHOLD:
        return nge, "MEAN_REV"
    return nge, "NEUTRAL"


class SignalGenerator:
    def __init__(
        self,
        regime_detector: MarketRegimeDetector,
        iv_service: IVRankService,
        oi_scanner: OptionChainScanner = None,
        angelone_client=None,
    ):
        self.regime_detector = regime_detector
        self.iv_service = iv_service
        self.oi_scanner = oi_scanner
        self.angelone_client = angelone_client
        self.theta_scorer = ThetaScorer()
        self.spread_selector = SpreadSelector()
        self.smc_extractor = SMCExtractor()
        self.inst_flow_scorer = InstitutionalFlowScorer()
        self.trend_momentum_calc = TrendMomentumCalculator()  # ★ NEW: Trend momentum tracker
        self.min_adx = 25
        self.max_iv_rank = 50
        self.aggression_level = 0.5  # Institutional default
        self.base_threshold = 60
        self.last_trade_time = pd.Timestamp.now()
        # C1/C2: per-strike hysteresis/debounce state (key: (strike, type) →
        # value) — matches the same cross-strike-pollution protection already
        # used by _smoothed_score/_prev_cycle_score below. 2026-07-10: these
        # were flat scalars despite the block being labeled "per-strike
        # signal" and running inside a loop over up to 10 strikes/cycle
        # (top 5 CE + top 5 PE by volume) — whichever strike processed last
        # each cycle silently overwrote the debounce state for every other
        # strike, since "last" changes cycle-to-cycle as volume ranking
        # shifts. E2 below (_pending_signal/_pending_cycles) is correctly a
        # flat scalar — it runs once per cycle on the single already-selected
        # top_signal, not inside the per-strike loop.
        self._prev_signal_direction = {}
        self._direction_pending = {}
        self._direction_pend_count = {}
        self._pending_signal = None
        self._pending_cycles = 0
        # C3/E3: Score EMA smoothing (per-strike dict — prevents cross-strike score pollution)
        self._smoothed_score = {}  # key: (strike, type) → float
        # FIX #8: Theta/Directional hysteresis — track previous tier for deadband
        self._previous_tier = None
        # E1: Score velocity clamp (per-strike dict)
        self._prev_cycle_score = {}  # key: (strike, type) → float
        # Strike-index hysteresis to prevent CE 23400 ↔ CE 23500 oscillation
        self._last_selected_strike = None  # {strike, type} of previous top_opp
        # Issue 5: Preserve exit_strategy/entry_prices/key_levels across signal changes
        self._prev_exit_strategy = None
        self._prev_entry_prices = None
        self._prev_key_levels = None
        # Fix A: Trade type stabilization — require 2 consecutive cycles before flip
        self._prev_trade_type = None
        self._trade_type_stable_count = 0
        # ADX strength hysteresis: deadband around MODERATE/WEAK boundary
        self._stable_trend_strength = None
        # ── Trade Lifecycle State Machine ──────────────────────
        self._trade_state = 'IDLE'  # IDLE | ACTIVE | FADING | COMPLETE | RESET
        self._frozen = None  # {exit_strategy, entry_spot, entry_ltp, signal_key, timestamp}
        # ★ FIX #FV_OI_CHANGE: Track previous OI for real oi_change_pct calculation
        self._prev_oi_snapshot = {}  # {(strike, type): oi_value}

        # ── Per-symbol state isolation ────────────────────────────────────
        # This generator is a single long-lived instance shared across
        # NIFTY/BANKNIFTY/FINNIFTY — signal_engine.py's _process_cycle() calls
        # analyze_market() for every symbol in rotation through the same
        # self.generator. Every attribute above this point is genuine
        # cross-cycle "memory" for the hysteresis/stabilization/lifecycle
        # mechanisms in analyze_market(); without isolation it gets clobbered
        # the instant a different symbol's cycle runs next, silently
        # disabling all of it for multi-symbol operation. analyze_market()
        # checks the correct symbol's state in/out around the unchanged body
        # (renamed _analyze_market_impl) via _checkout_symbol_state /
        # _checkin_symbol_state below — see CLAUDE.md 2026-07-09 entry.
        self._STATEFUL_ATTRS = (
            "_prev_signal_direction", "_direction_pending", "_direction_pend_count",
            "_pending_signal", "_pending_cycles",
            "_smoothed_score", "_previous_tier", "_prev_cycle_score",
            "_last_selected_strike", "_prev_exit_strategy", "_prev_entry_prices",
            "_prev_key_levels", "_prev_trade_type", "_trade_type_stable_count",
            "_stable_trend_strength", "_trade_state", "_frozen", "_prev_oi_snapshot",
        )
        self._initial_state_snapshot = {
            attr: copy.deepcopy(getattr(self, attr)) for attr in self._STATEFUL_ATTRS
        }
        self._per_symbol_state = {}

        # ── Fair Value Engine (DISABLED) ─────────────────────────
        self._fv_engine = None
        # ── Tuesday Decay Projector (active) ─────────────────────
        self._td_projector = TuesdayDecayProjector() if TuesdayDecayProjector else None

        # ── Institutional Features (optional, fails gracefully) ──
        # Fix: volatility_bands disabled — replaced by KeyMarketInsightsCard (SMC-based levels)
        self._volatility_bands = None
        if _INST_FEATURES_AVAILABLE:
            self._weighted_pcr_calculator = WeightedPCRCalculator()
            self._gamma_detector = GammaScalpingDetector()
            self._entry_optimizer = EntryOptimizer()
        else:
            self._weighted_pcr_calculator = None
            self._gamma_detector = None
            self._entry_optimizer = None

    def _checkout_symbol_state(self, symbol: str) -> None:
        """
        Load `symbol`'s hysteresis/stabilization/lifecycle memory onto self
        (see _STATEFUL_ATTRS) so _analyze_market_impl operates on the right
        symbol's state. Paired with _checkin_symbol_state; see the
        per-symbol-state-isolation note in __init__.
        """
        if symbol not in self._per_symbol_state:
            self._per_symbol_state[symbol] = copy.deepcopy(self._initial_state_snapshot)
        for attr in self._STATEFUL_ATTRS:
            setattr(self, attr, self._per_symbol_state[symbol][attr])

    def _checkin_symbol_state(self, symbol: str) -> None:
        """Persist self's current hysteresis/lifecycle memory back to `symbol`
        before another symbol's cycle can run and overwrite it."""
        self._per_symbol_state[symbol] = {
            attr: getattr(self, attr) for attr in self._STATEFUL_ATTRS
        }

    def analyze_market(
        self,
        ohlc_df: pd.DataFrame,
        current_vix: float,
        vix_history: pd.DataFrame,
        option_chain: list,
        active_symbol: str = "NIFTY",
        df_15m: pd.DataFrame = None,
        df_1h: pd.DataFrame = None,
        global_smc: dict = None,
        fii_data: dict = None,
        reversal_signal=None,
        event_alerts: list = None,
        current_spot_ws: float = None,
        gift_nifty_ltp: float = None,
        smc_data: dict = None,
        daily_high: float = None,
        daily_low: float = None,
        focus_token: int = None,
        gift_nifty_premium: float = None,
        gift_nifty_premium_history: list = None,
        futures_oi_pattern: dict = None,
        futures_oi_ready: bool = False,
        # 2026-07-10: intraday/daily RSI computed from intraday_candles_5m by
        # the caller (signal_engine.py has DB access; this generator doesn't) —
        # threaded through to compute_trade_structure()'s new RSI modifiers.
        rsi: float = None,
        daily_rsi: float = None,
    ) -> dict:
        """
        Thin per-symbol-state wrapper around _analyze_market_impl (the
        original analyze_market body, unchanged). Checks out `active_symbol`'s
        hysteresis/stabilization/lifecycle memory before running and checks
        it back in afterward, so the shared generator instance doesn't
        clobber one symbol's state with another's — see __init__.
        """
        self._checkout_symbol_state(active_symbol)
        try:
            return self._analyze_market_impl(
                ohlc_df, current_vix, vix_history, option_chain,
                active_symbol=active_symbol, df_15m=df_15m, df_1h=df_1h,
                global_smc=global_smc, fii_data=fii_data,
                reversal_signal=reversal_signal, event_alerts=event_alerts,
                current_spot_ws=current_spot_ws, gift_nifty_ltp=gift_nifty_ltp,
                smc_data=smc_data, daily_high=daily_high, daily_low=daily_low,
                focus_token=focus_token, gift_nifty_premium=gift_nifty_premium,
                gift_nifty_premium_history=gift_nifty_premium_history,
                futures_oi_pattern=futures_oi_pattern,
                futures_oi_ready=futures_oi_ready,
                rsi=rsi, daily_rsi=daily_rsi,
            )
        finally:
            self._checkin_symbol_state(active_symbol)

    def _analyze_market_impl(
        self,
        ohlc_df: pd.DataFrame,
        current_vix: float,
        vix_history: pd.DataFrame,
        option_chain: list,
        active_symbol: str = "NIFTY",
        df_15m: pd.DataFrame = None,
        df_1h: pd.DataFrame = None,
        global_smc: dict = None,
        fii_data: dict = None,
        # ═══════════════════════════════════════════════════════
        # PHASE 2: Global Markets Analytics Integration
        # ═══════════════════════════════════════════════════════
        reversal_signal=None,
        event_alerts: list = None,
        # ★ FIX #FV_WS_PRICE: Direct WS spot LTP (always freshest)
        current_spot_ws: float = None,
        # ★ FIX #FV_WS_FUTURES: GIFT NIFTY futures WS price for Black-Scholes
        gift_nifty_ltp: float = None,
        # Phase 43: Pre-computed SMC data (avoids recompute every 30s cycle)
        smc_data: dict = None,
        # Tick-based daily range (more precise than 5-min candles)
        daily_high: float = None,
        daily_low: float = None,
        # Focused token for thesis framework: when set, use this option
        # as top_opp instead of the algorithm's pick
        focus_token: int = None,
        # Futures signal parameters
        gift_nifty_premium: float = None,
        gift_nifty_premium_history: list = None,
        futures_oi_pattern: dict = None,
        futures_oi_ready: bool = False,  # True once ≥2 history entries exist (≥4 min after startup)
        rsi: float = None,
        daily_rsi: float = None,
    ) -> dict:
        """
        Analyzes market conditions using a weighted scoring system (0-100).
        Phase 11.3: Multi-Strike Granular Scoring Architecture
        """
        try:
            pros = []
            cons = []

            # Calculate days_to_expiry from option chain expiry date
            days_to_expiry = None
            if option_chain and len(option_chain) > 0:
                expiry_str = option_chain[0].get("expiry", "")
                if expiry_str:
                    try:
                        expiry_date = pd.to_datetime(expiry_str).date()
                        today = pd.Timestamp.now().date()
                        days_to_expiry = (expiry_date - today).days
                        if days_to_expiry < 0:
                            days_to_expiry = 0  # Expired or same-day expiry
                    except Exception as e:
                        logger.debug(f"Could not parse expiry date: {expiry_str}, {e}")

            # Prune stale entries from cross-cycle caches (prevent unbounded growth)
            if option_chain:
                _current_keys = {
                    (float(o.get("strikePrice", 0)), o.get("optionType", ""))
                    for o in option_chain if o.get("strikePrice")
                }
                for _d in (self._prev_cycle_score, self._smoothed_score, self._prev_oi_snapshot):
                    for _k in list(_d.keys()):
                        if _k not in _current_keys:
                            _d.pop(_k, None)

            session_context = detect_session_context()

            # 0. Live SMC Analysis (Phase 5: WebSocket Integration)
            if ohlc_df.empty:
                return {"signal": "NO_SIGNAL", "error": "Empty OHLC"}
            if smc_data is None:
                smc_data = self.smc_extractor.extract_all(ohlc_df)

            _smc_align = calculate_smc_alignment(smc_data)
            smc_alignment_ce = _smc_align["smc_alignment_ce"]
            smc_alignment_pe = _smc_align["smc_alignment_pe"]

            # --- Phase 27: Calculate Structure Quality (0-100) with Magnet Zones ---
            # 2026-11-02: ONE current price. The live WS spot is authoritative
            # when present; the last 5-minute candle close is only a fallback
            # (it lags by up to the bar length and is what previously let
            # targets/invalidity be computed against a stale index level).
            _candle_close = float(ohlc_df["close"].iloc[-1]) if not ohlc_df.empty else 0.0
            _ws_spot = float(current_spot_ws) if current_spot_ws and float(current_spot_ws) > 0 else 0.0
            current_price = _ws_spot if _ws_spot > 0 else _candle_close
            _spot_source = "WS_SPOT" if _ws_spot > 0 else "CANDLE_CLOSE"

            # 2026-07-10: get_nearest_zones() was computed by SMCExtractor but never
            # called anywhere in the live pipeline, so smc_data["nearest_zones"] was
            # always absent/{} — silently disabling the SMC_OB/SMC_FVG candidate
            # sources in trade_orchestrator.py's SL/TP selection (they read
            # smc_data.get("nearest_zones", {}) and always got nothing). Wiring it in
            # here makes those sources fire for the first time. See CLAUDE.md.
            if "nearest_zones" not in smc_data or not smc_data.get("nearest_zones"):
                try:
                    smc_data["nearest_zones"] = self.smc_extractor.get_nearest_zones(
                        smc_data, global_smc or {}, float(current_price)
                    )
                except Exception as e:
                    logger.debug(f"[SMC] get_nearest_zones failed: {e}")

            structure_quality = calculate_smc_quality(
                smc_data, global_smc=global_smc, current_price=current_price
            )
            if structure_quality == 0 and len(ohlc_df) > 3:
                recent_high = ohlc_df["high"].iloc[-min(20, len(ohlc_df)):].max()
                recent_low = ohlc_df["low"].iloc[-min(20, len(ohlc_df)):].min()
                if recent_high > recent_low:
                    pos = (current_price - recent_low) / (recent_high - recent_low)
                    if pos < 0.2 or pos > 0.8:
                        structure_quality = 40
                    elif pos < 0.35 or pos > 0.65:
                        structure_quality = 25
                    else:
                        structure_quality = 15

            # 1. Market Regime (Weight: 35 pts) - NOW WITH HYBRID ADX
            regime_data = self.regime_detector.detect_regime(ohlc_df, timeframe_label="5m")
            regime = regime_data.get("regime", "UNKNOWN")
            adx_15m = regime_data.get("adx_15m", 0)  # NEW: 15m ADX
            adx_5m = regime_data.get("adx_5m", 0)  # NEW: 5m ADX
            trend_strength = regime_data.get("trend_strength", "NONE")  # NEW: For trade type
            # ADX strength hysteresis: deadband around MODERATE/WEAK boundary
            # Prevents DIRECTIONAL↔THETA flip-flop when ADX oscillates around 20-22
            if self._stable_trend_strength is None:
                self._stable_trend_strength = trend_strength
            else:
                if self._stable_trend_strength in ("WEAK", "NONE") and trend_strength in (
                    "MODERATE",
                    "SHARP",
                    "VERY_SHARP",
                ):
                    if adx_15m > 24:
                        self._stable_trend_strength = trend_strength
                elif self._stable_trend_strength in (
                    "MODERATE",
                    "SHARP",
                    "VERY_SHARP",
                ) and trend_strength in ("WEAK", "NONE"):
                    if adx_15m < 20:
                        self._stable_trend_strength = trend_strength
                elif self._stable_trend_strength in (
                    "MODERATE",
                    "SHARP",
                    "VERY_SHARP",
                ) and trend_strength in ("SHARP", "VERY_SHARP", "MODERATE"):
                    self._stable_trend_strength = trend_strength
            trend_strength = self._stable_trend_strength
            adx = adx_15m  # For backward compatibility
            is_confirmed = regime_data.get("is_confirmed", False)  # NEW: Both ADX confirmed?

            regime_score, reg_pros, reg_cons = calculate_regime_score(adx, regime, is_confirmed)
            pros.extend(reg_pros)
            cons.extend(reg_cons)
            _regime_score_before_nge = regime_score  # saved so UI can show NGE's actual impact

            nge_raw, nge_regime = _compute_nge(option_chain)
            if nge_regime == "MOMENTUM":
                regime_score = min(35, round(regime_score * 1.15))
                pros.append("NGE MOMENTUM → regime ×1.15 (dealers short-gamma)")
            elif nge_regime == "MEAN_REV":
                regime_score = max(0, round(regime_score * 0.85))
                cons.append("NGE MEAN_REV → regime ×0.85 (dealers long-gamma, dampened)")

            # 2. IV Rank (Weight: 30 pts)
            iv_series = (
                vix_history["close"] if isinstance(vix_history, pd.DataFrame) else vix_history
            )
            iv_data = self.iv_service.calculate_rank(current_vix, iv_series)
            iv_rank = iv_data.get("iv_rank", 100)

            # --- Phase 22: Intelligent IV Guard (Context-Aware) ---
            iv_result = check_iv_with_structure_override(
                iv_rank=iv_rank,
                structure_quality=structure_quality,
                signal_strength=regime_score,
                adx=adx,
                vix=current_vix,
            )

            # Apply IV adjustment to base logic and log context
            iv_adjustment = iv_result["adjustment"]
            iv_context = iv_result["iv_context"]
            pros.append(f"IV Context: {iv_context} ({iv_result['reasoning']})")

            # B4: IV score — only penalize ranks above 40 (was penalizing all ranks)
            iv_score = max(0, 30 - (max(iv_rank - 40, 0) * 0.3))

            # 3. Global OI Scanner Data (For Spread/Theta logic)
            oi_data = {}
            if self.oi_scanner and option_chain:
                oi_data = self.oi_scanner.scan(option_chain)

            # --- Phase 22: Theta Opportunity Score (Dynamic) ---
            theta_result = self.theta_scorer.calculate_theta_opportunity_score(
                vix=current_vix,
                adx=adx,
                iv_rank=iv_rank,
                oi_walls_quality=oi_data.get("walls_quality", 70) if oi_data else 0,
            )
            theta_score = theta_result["theta_score"]

            price_score_adjustment, price_pros, price_cons = compute_price_score_adjustment(
                ohlc_df, current_price, regime
            )
            pros.extend(price_pros)
            cons.extend(price_cons)

            mtf_score_adjustment, mtf_pros, mtf_cons = calculate_mtf_alignment(
                regime, df_15m, df_1h, self.regime_detector
            )
            pros.extend(mtf_pros)
            cons.extend(mtf_cons)

            # 4. Multi-Strike Scoring Phase 11.3 & Phase 22 Adaptive Logic
            # --- Phase 22: Calculate Adaptive Threshold ---
            days_since_last_trade = (pd.Timestamp.now() - self.last_trade_time).days
            threshold_data = calculate_adaptive_threshold(
                current_vix, days_since_last_trade, pd.Timestamp.now(), self.base_threshold
            )
            entry_threshold = threshold_data["threshold"]

            # --- Phase 50: Institutional Flow (5th Pillar, 0-25 pts) ---
            # Determine preliminary direction from regime for flow scoring
            prelim_direction = (
                "BUY_CE" if "BULLISH" in regime else "BUY_PE" if "BEARISH" in regime else "NEUTRAL"
            )
            inst_flow_result = self.inst_flow_scorer.score(
                fii_data or {},
                direction=prelim_direction,
                futures_oi_pattern=futures_oi_pattern,
                symbol=active_symbol,
            )
            inst_flow_pts = inst_flow_result.get("score", 0)
            if inst_flow_pts > 0:
                pros.append(f"Inst Flow: +{inst_flow_pts}")
            elif fii_data:
                cons.append(f"Inst Flow: {inst_flow_result['flow_alignment']} no boost")

            # Basis signal: compute z-score once here, apply direction-dependent bonus per-strike
            _basis_bz = None
            basis_zscore = None
            basis_pts = 0
            _basis_hist = gift_nifty_premium_history or []
            if len(_basis_hist) >= 10:
                _mu = statistics.mean(_basis_hist[-20:])
                _sd = (statistics.stdev(_basis_hist[-20:]) if len(_basis_hist[-20:]) > 1 else 0) or 1.0
                _basis_bz = ((gift_nifty_premium or 0) - _mu) / _sd
                basis_zscore = round(_basis_bz, 2)
                _is_bullish_prelim = "CE" in prelim_direction
                if   _basis_bz >  1.5 and _is_bullish_prelim:  basis_pts = 5
                elif _basis_bz < -1.5 and not _is_bullish_prelim: basis_pts = 5
                elif _basis_bz < -1.5 and _is_bullish_prelim:  basis_pts = -5

            eval_score = 0  # default when no option chain — prevents UnboundLocalError
            strike_opportunities = []
            if option_chain:
                spot = (
                    float(option_chain[0].get("spot_price", current_price))
                    if option_chain
                    else current_price
                )

                ce_strikes = [
                    o
                    for o in option_chain
                    if o.get("optionType") == "CE"
                    and abs(float(o["strikePrice"]) - spot) <= (spot * 0.05)
                ]
                pe_strikes = [
                    o
                    for o in option_chain
                    if o.get("optionType") == "PE"
                    and abs(float(o["strikePrice"]) - spot) <= (spot * 0.05)
                ]

                top_ce = sorted(
                    ce_strikes, key=lambda x: int(float(x.get("tradeVolume", 0))), reverse=True
                )[:5]
                top_pe = sorted(
                    pe_strikes, key=lambda x: int(float(x.get("tradeVolume", 0))), reverse=True
                )[:5]

                theta_sell_strikes = compute_theta_sell_strikes(
                    theta_score, theta_result, regime, option_chain, oi_data,
                    self.spread_selector, atr=regime_data.get("atr_value", 0),
                )

                # ═════════════════════════════════════════════════════
                # PHASE 2: Calculate Global Markets Analytics Bonuses
                # (BEFORE STRIKE LOOP - applied once, not per-strike)
                # ═════════════════════════════════════════════════════
                phase2_bonus = 0

                # Reversal Signal - System-level risk
                if reversal_signal and reversal_signal.should_signal:
                    if reversal_signal.reversal_probability > 0.70:
                        phase2_bonus -= 10
                        cons.append(
                            f"⚠️ HIGH reversal risk ({reversal_signal.reversal_probability:.0%})"
                        )
                    elif reversal_signal.reversal_probability > 0.50:
                        phase2_bonus -= 5
                        cons.append(
                            f"Moderate reversal risk ({reversal_signal.reversal_probability:.0%})"
                        )

                # Event Alerts - Risk-Off Override (system-level)
                if event_alerts:
                    high_severity_events = [e for e in event_alerts if e.severity == "HIGH"]
                    if high_severity_events:
                        phase2_bonus -= 15
                        cons.append(f"🚨 {len(high_severity_events)} CRITICAL market event(s)")
                    elif len(event_alerts) > 0:
                        phase2_bonus -= 5
                        cons.append(f"⚠️ {len(event_alerts)} market event(s) detected")

                if phase2_bonus != 0:
                    logger.debug(f"Phase 2 Analytics Bonus: {phase2_bonus:+d}")
                # ═════════════════════════════════════════════════════

                _cons_flagged = set()
                for group, required_regime, signal_name in [
                    (top_ce, "BULLISH", "BUY_CE"),
                    (top_pe, "BEARISH", "BUY_PE"),
                ]:
                    for opt in group:
                        strike = float(opt["strikePrice"])
                        delta = float(opt.get("delta", 0))
                        # 2026-11-02: `ltp` first. `lastPrice` is the broker's
                        # own field on some feeds and is never updated by the
                        # WS/REST pipeline, so preferring it would price every
                        # signal off a stale value.
                        ltp = float(opt.get("ltp", opt.get("lastPrice", 0)) or 0)
                        if ltp <= 0:
                            _ba_bid = float(
                                opt.get("bidprice", opt.get("bid", opt.get("best_bid", 0)))
                            )
                            _ba_ask = float(
                                opt.get("askPrice", opt.get("ask", opt.get("best_ask", 0)))
                            )
                            if _ba_bid > 0 and _ba_ask > 0 and _ba_ask > _ba_bid:
                                ltp = round((_ba_bid + _ba_ask) / 2, 2)
                        trade_vol = float(opt.get("tradeVolume", 0))
                        opt_type = opt["optionType"]
                        local_opt_oi = float(
                            opt.get("oi", opt.get("opnInterest", opt.get("openInterest", 0)))
                        )

                        opposite_type = "PE" if opt_type == "CE" else "CE"
                        opp_opt = next(
                            (
                                x
                                for x in option_chain
                                if float(x["strikePrice"]) == strike
                                and x["optionType"] == opposite_type
                            ),
                            None,
                        )
                        local_opp_oi = (
                            float(
                                opp_opt.get(
                                    "oi", opp_opt.get("opnInterest", opp_opt.get("openInterest", 0))
                                )
                            )
                            if opp_opt
                            else 0
                        )

                        local_call_oi = local_opt_oi if opt_type == "CE" else local_opp_oi
                        local_put_oi = local_opt_oi if opt_type == "PE" else local_opp_oi

                        # B8: Sigmoid-based OI scoring (smooth, no hard 1.2x cliff)
                        if opt_type == "CE":
                            ratio = local_put_oi / max(local_call_oi, 1)
                        else:
                            ratio = local_call_oi / max(local_put_oi, 1)
                        local_oi_score_raw = 30.0 / (1.0 + exp(-8.0 * (ratio - 0.85)))
                        local_oi_score = min(30, max(0, local_oi_score_raw))

                        global_sentiment_boost = 0
                        global_sentiment = "NEUTRAL"
                        if getattr(self, "oi_scanner", None) and oi_data:
                            global_sentiment = oi_data.get("sentiment", "NEUTRAL")
                            if (
                                (required_regime in global_sentiment)
                                or (required_regime == "BULLISH" and "BULL" in global_sentiment)
                                or (required_regime == "BEARISH" and "BEAR" in global_sentiment)
                            ):
                                global_sentiment_boost = 5

                        # A9: Simplified regime match — legacy TRENDING_UP/TRENDING_DOWN names no longer used
                        is_regime_match = required_regime in regime

                        total_oi_score = local_oi_score + global_sentiment_boost

                        # --- Phase 22 Base Score
                        # Add SMC Alignment Boost (Phase 40: Core weighting)
                        smc_boost = smc_alignment_ce if opt_type == "CE" else smc_alignment_pe

                        # B9: Filter inst_flow_pts by strike direction (proportional on conflict)
                        # Bullish regime → CE strikes get flow boost, PE strikes get 30%
                        # Bearish regime → PE strikes get flow boost, CE strikes get 30%
                        _flow_match = (required_regime == "BULLISH" and "BULLISH" in regime) or (
                            required_regime == "BEARISH" and "BEARISH" in regime
                        )
                        _flow_for_strike = inst_flow_pts if _flow_match else inst_flow_pts * 0.30

                        # Calculate base score components (now includes 5th pillar: institutional flow)
                        base_score_components = (
                            regime_score
                            + iv_score
                            + total_oi_score
                            + price_score_adjustment
                            + mtf_score_adjustment
                            + _flow_for_strike
                        )

                        # ===FIX #1: Confidence Stuck at 90% ===
                        # NOTE: iv_score already incorporates IV quality (0-30 points)
                        # iv_adjustment from check_iv_with_structure_override is ONLY for:
                        #   - SNIPER_MODE: +10 (high IV with elite structure)
                        #   - PROCEED_REDUCED: -10 (high IV with moderate setup)
                        #   - REJECT: -30 (high IV with weak setup)
                        # Adding iv_adjustment directly was DOUBLE-COUNTING IV quality!
                        # Solution: Use iv_adjustment ONLY as a penalty/bonus modifier, not as addition

                        # B7: Apply IV context-based multiplier (isolate regime to avoid guard stacking)
                        non_regime = base_score_components - regime_score
                        if iv_context == "HIGH_IV_DANGEROUS":
                            eval_score = (
                                regime_score + non_regime * 0.85
                            )  # B3: 15% penalty (was 30%)
                        elif iv_context == "HIGH_IV_OPPORTUNITY":
                            eval_score = regime_score + non_regime * 1.15
                        elif iv_context == "HIGH_IV_MODERATE":
                            eval_score = base_score_components
                        else:
                            # NORMAL or LOW_IV: Use base as-is
                            eval_score = base_score_components

                        # Add SMC boost only (not iv_adjustment)
                        eval_score = eval_score + smc_boost

                        # Basis signal: Futures premium z-score adjusts eval score by direction
                        if _basis_bz is not None:
                            if   _basis_bz >  1.5 and required_regime == "BULLISH": eval_score += 5
                            elif _basis_bz < -1.5 and required_regime == "BEARISH": eval_score += 5
                            elif _basis_bz < -1.5 and required_regime == "BULLISH": eval_score -= 5

                        # Fix C9: Apply phase2_bonus only to strikes matching the flow direction
                        _bonus = (
                            phase2_bonus
                            if (
                                (required_regime == "BULLISH" and "BULLISH" in regime)
                                or (required_regime == "BEARISH" and "BEARISH" in regime)
                            )
                            else 0
                        )
                        eval_score = eval_score + _bonus

                        # Regime alignment penalty: strikes opposing the market regime lose conviction
                        _regime_opposes = (
                            required_regime == "BULLISH" and "BEARISH" in regime
                        ) or (required_regime == "BEARISH" and "BULLISH" in regime)
                        if _regime_opposes:
                            eval_score -= 15
                            if "regime_opp" not in _cons_flagged:
                                cons.append("Regime opposition penalty -15")
                                _cons_flagged.add("regime_opp")

                        # D1: Contrarian OI penalty — when OI sentiment opposes regime direction
                        _oi_opposes = (
                            required_regime == "BULLISH" and "BEAR" in global_sentiment
                        ) or (required_regime == "BEARISH" and "BULL" in global_sentiment)
                        if _oi_opposes and base_score_components > 50:
                            eval_score -= 10
                            if "oi_opp" not in _cons_flagged:
                                cons.append("OI opp regime -10")
                                _cons_flagged.add("oi_opp")
                        # B7: In trending markets, OI acceleration flips sentiment
                        # Strong trend + rising OI on that side = confirmation, not support
                        if adx > 35 and "TRENDING" in regime:
                            if "CALL" in global_sentiment and "BEARISH" in regime:
                                eval_score -= 5
                            elif "PUT" in global_sentiment and "BULLISH" in regime:
                                eval_score -= 5

                        # E5: Score diversity index — penalize narrow-conviction setups
                        _comp = {
                            "regime": regime_score,
                            "iv": iv_score,
                            "oi": total_oi_score,
                            "price": price_score_adjustment,
                            "mtf": mtf_score_adjustment,
                            "flow": _flow_for_strike,
                        }
                        _comp_sum = sum(abs(v) for v in _comp.values())
                        if _comp_sum > 0:
                            _sorted = sorted([abs(v) for v in _comp.values()], reverse=True)
                            _max_pct = _sorted[0] / _comp_sum * 100
                            _top2_pct = (
                                (_sorted[0] + _sorted[1]) / _comp_sum * 100
                                if len(_sorted) >= 2
                                else 100
                            )
                            if _max_pct > 50:
                                eval_score *= 0.90
                                if "diversity" not in _cons_flagged:
                                    cons.append(f"Diversity: single comp {_max_pct:.0f}%")
                                    _cons_flagged.add("diversity")
                            elif _top2_pct > 75:
                                eval_score *= 0.95
                                if "diversity" not in _cons_flagged:
                                    cons.append(f"Diversity: top-2 {_top2_pct:.0f}%")
                                    _cons_flagged.add("diversity")

                        # E4: Choppy market penalty
                        _chop = regime_data.get("chop_count", 0)
                        if _chop >= 4:
                            eval_score *= 0.80
                            if "choppy" not in _cons_flagged:
                                cons.append(f"Choppy: {_chop} flips -20%")
                                _cons_flagged.add("choppy")
                        elif _chop >= 3:
                            eval_score *= 0.90
                            if "choppy" not in _cons_flagged:
                                cons.append(f"Choppy: {_chop} flips -10%")
                                _cons_flagged.add("choppy")

                        # E7: Time-of-day reliability weight
                        if session_context == "CLOSE":
                            eval_score *= 0.95
                        elif session_context == "PRE_MARKET":
                            eval_score *= 0.90

                        # E1: Score velocity clamp (±20 max change per cycle) — per-strike
                        _stk = (strike, opt_type)
                        _prev = self._prev_cycle_score.get(_stk, 0)
                        if _prev > 0:
                            _delta = eval_score - _prev
                            if _delta > 20:
                                eval_score = _prev + 20
                            elif _delta < -20:
                                eval_score = _prev - 20
                        self._prev_cycle_score[_stk] = eval_score

                        # C3/E3: Score EMA smoothing (80% current + 20% history) — per-strike
                        _smooth = self._smoothed_score.get(_stk, 0.0)
                        if abs(_smooth) < 1e-9:
                            self._smoothed_score[_stk] = eval_score
                        else:
                            self._smoothed_score[_stk] = 0.80 * eval_score + 0.20 * _smooth
                        eval_score = self._smoothed_score[_stk]

                        total_confidence = max(
                            0, min(100, eval_score)
                        )  # cap at 100 — absolute score, not relative ranking

                        # E5: Score velocity gate — reject entry when conviction is decelerating
                        # AND the signal is close to the entry threshold. _prev is the raw
                        # pre-EMA score from last cycle (can exceed 100); total_confidence is
                        # post-EMA capped at 100. Guard: only block when total_confidence is
                        # within 10pts of entry_threshold — prevents false-firing when the raw
                        # score happened to spike above 100 last cycle (e.g. _prev=111) and
                        # total_confidence reads as 100 (genuinely max strength, not declining).
                        if (
                            _prev >= entry_threshold
                            and total_confidence < _prev - 5
                            and total_confidence < entry_threshold + 10
                        ):
                            logger.debug(
                                "[VELOCITY GATE] %s %d%s score %.1f→%.1f (decelerating, skip)",
                                active_symbol, strike, opt_type, _prev, total_confidence,
                            )
                            per_strike_signal = "WAIT"
                            continue

                        # C1: Hysteresis deadband + C2: Direction-change debounce for per-strike signal
                        _prev_dir = self._prev_signal_direction.get(_stk)
                        if is_regime_match and total_confidence >= entry_threshold:
                            _candidate = "BUY_CE" if opt_type == "CE" else "BUY_PE"
                            if (
                                _prev_dir in [None, "NO_SIGNAL"]
                                or _prev_dir == _candidate
                            ):
                                # New signal or same direction: pass through
                                per_strike_signal = _candidate
                                self._prev_signal_direction[_stk] = _candidate
                                self._direction_pending[_stk] = None
                                self._direction_pend_count[_stk] = 0
                            else:
                                # Direction change: require 8pt buffer + 2-cycle confirmation
                                if total_confidence >= entry_threshold + 8:
                                    if self._direction_pending.get(_stk) == _candidate:
                                        self._direction_pend_count[_stk] = self._direction_pend_count.get(_stk, 0) + 1
                                        if (
                                            self._direction_pend_count[_stk] >= 3
                                        ):  # C2: 3-cycle debounce (was 2)
                                            per_strike_signal = _candidate
                                            self._prev_signal_direction[_stk] = _candidate
                                            self._direction_pending[_stk] = None
                                            self._direction_pend_count[_stk] = 0
                                        else:
                                            per_strike_signal = "WAIT"
                                    else:
                                        self._direction_pending[_stk] = _candidate
                                        self._direction_pend_count[_stk] = 1
                                        per_strike_signal = "WAIT"
                                else:
                                    per_strike_signal = "WAIT"
                        elif theta_score > 30 and (int(strike), opt_type) in theta_sell_strikes:
                            # This specific strike is targeted for selling by the theta engine
                            self._prev_signal_direction[_stk] = None
                            self._direction_pending[_stk] = None
                            self._direction_pend_count[_stk] = 0
                            per_strike_signal = "THETA_CE" if opt_type == "CE" else "THETA_PE"
                        elif theta_score > 30:
                            self._prev_signal_direction[_stk] = None
                            self._direction_pending[_stk] = None
                            self._direction_pend_count[_stk] = 0
                            per_strike_signal = "\u0398FARM"
                        else:
                            self._prev_signal_direction[_stk] = None
                            self._direction_pending[_stk] = None
                            self._direction_pend_count[_stk] = 0
                            per_strike_signal = "WAIT"

                        # 2026-11-02: removed the "index-aware paise→rupees"
                        # rescale (ltp > 0.30 * spot → /100). It silently
                        # corrupted legitimately deep-ITM premiums (a NIFTY
                        # 15000 CE at spot 24,000 is ₹9,000 = 37% of spot) and
                        # could not distinguish a cheap premium from paise.
                        # Unit conversion now happens once, at the WS boundary,
                        # against a known-rupee reference (price_formatter).

                        # Extract bid/ask with multiple possible field names from different data sources
                        _bid_orig = float(
                            opt.get("bidprice", opt.get("bid", opt.get("best_bid", 0)))
                        )
                        _ask_orig = float(
                            opt.get("askPrice", opt.get("ask", opt.get("best_ask", 0)))
                        )
                        _bid_price = _bid_orig
                        _ask_price = _ask_orig
                        # Fallback: estimate from LTP if bid/ask not available
                        if _bid_price <= 0 and ltp > 0:
                            _bid_price = ltp * 0.97
                        if _ask_price <= 0 and ltp > 0:
                            _ask_price = ltp * 1.03

                        # Derived sentiment from OI ratio (informational field)
                        # CE: ratio=put/call → high ratio = bullish (support)
                        # PE: ratio=call/put → high ratio = bearish (resistance)
                        if opt_type == "CE":
                            _oi_sentiment = (
                                "BULLISH"
                                if ratio > 1.2
                                else "BEARISH"
                                if ratio < 0.7
                                else "NEUTRAL"
                            )
                        else:
                            _oi_sentiment = (
                                "BEARISH"
                                if ratio > 1.2
                                else "BULLISH"
                                if ratio < 0.7
                                else "NEUTRAL"
                            )
                        # D3: Volume floor — zero-volume strikes can't generate BUY (allow if genuine bid-ask exists = liquid)
                        if per_strike_signal in ("BUY_CE", "BUY_PE") and trade_vol <= 0:
                            if not (_bid_orig > 0 and _ask_orig > 0 and _ask_orig > _bid_orig):
                                per_strike_signal = "WAIT"
                        # D4: Score freshness guard — LTP=0 means no trade data available
                        if ltp <= 0 and per_strike_signal in (
                            "BUY_CE",
                            "BUY_PE",
                            "THETA_CE",
                            "THETA_PE",
                        ):
                            per_strike_signal = "WAIT"

                        # 2026-11-02/03: a premium must be demonstrably current
                        # to rank. DataWorker labels every contract with
                        # ltp_source (BATCH/WS/DB/CARRY_FORWARD/MISSING) and its
                        # age; a disk-restored or stale carried value forces WAIT
                        # instead of opening a position on yesterday's price.
                        _ltp_age = opt.get("ltp_age_secs")
                        _ltp_src = opt.get("ltp_source")
                        _price_stale = (
                            _ltp_src in ("DB", "MISSING")
                            or (_ltp_age is not None and float(_ltp_age) > 300)
                        )
                        if (_price_stale
                                and per_strike_signal in ("BUY_CE", "BUY_PE", "THETA_CE", "THETA_PE")):
                            per_strike_signal = "WAIT"
                        strike_opportunities.append(
                            {
                                "strike": strike,
                                "type": opt_type,
                                "token": str(opt.get("token", opt.get("symboltoken", ""))),
                                "delta": round(delta, 4),
                                "ltp": ltp,
                                "ltp_source": opt.get("ltp_source"),
                                "ltp_age_secs": opt.get("ltp_age_secs"),
                                "bidprice": round(_bid_price, 2),
                                "askprice": round(_ask_price, 2),
                                "volume": trade_vol,
                                "iv": float(opt.get("impliedVolatility", opt.get("iv", 0))),
                                "gamma": float(opt.get("gamma", 0)),
                                "theta": float(opt.get("theta", 0)),
                                "vega": float(opt.get("vega", 0)),
                                "local_call_oi": local_call_oi,
                                "local_put_oi": local_put_oi,
                                "local_sentiment": _oi_sentiment,
                                "total_oi_score": total_oi_score,
                                "flow_score": round(_flow_for_strike, 1),
                                "global_sentiment": global_sentiment,
                                "confidence": round(total_confidence, 1),
                                "base_score": round(base_score_components, 1),
                                "signal": per_strike_signal,  # Action column in the matrix
                            }
                        )

            # Sort opportunities by confidence for ranking (already 0-100 from cap)
            strike_opportunities = sorted(
                strike_opportunities, key=lambda x: x["confidence"], reverse=True
            )

            # D2: Filter out strikes with negligible OI support
            _top1_before_d2 = strike_opportunities[0] if strike_opportunities else None

            strike_opportunities = [s for s in strike_opportunities if s["total_oi_score"] >= 2]

            if _top1_before_d2 and _top1_before_d2 not in strike_opportunities:
                strike_opportunities.insert(0, _top1_before_d2)

            # D2: Minimum premium filter
            strike_opportunities = [s for s in strike_opportunities if s["ltp"] >= 0.50]

            # ---- Phase 22: 3-Tier Classification ----
            top_opp = strike_opportunities[0] if strike_opportunities else None

            # 2026-11-02: hysteresis must not survive an expiry rollover. The
            # stored strike belongs to the old contract series; preferring it
            # after the chain moved to a new expiry keeps the model anchored to
            # a strike that no longer trades.
            _chain_expiry = (option_chain[0].get("expiry") or option_chain[0].get("expiry_date")) \
                if option_chain else None
            _prev_sel = self._last_selected_strike
            if _prev_sel is not None and _chain_expiry is not None \
                    and _prev_sel.get("expiry") not in (None, _chain_expiry):
                logger.info(
                    "[HYSTERESIS] expiry changed %s -> %s — resetting previous strike %s",
                    _prev_sel.get("expiry"), _chain_expiry, _prev_sel.get("strike"),
                )
                self._last_selected_strike = None
                self._prev_exit_strategy = None
                _prev_sel = None

            # Strike-index hysteresis: if top-2 scores within 2 pts, prefer previous strike
            if top_opp and len(strike_opportunities) >= 2 and _prev_sel:
                _top_score = strike_opportunities[0].get("confidence", 0)
                _next_score = strike_opportunities[1].get("confidence", 0)
                if (_top_score - _next_score) < 2.0:
                    for s in strike_opportunities[:2]:
                        if (
                            s["strike"] == _prev_sel["strike"]
                            and s["type"] == _prev_sel["type"]
                        ):
                            top_opp = s
                            break
            if top_opp:
                _new_strike_key = {
                    "strike": top_opp["strike"], "type": top_opp["type"],
                    "expiry": _chain_expiry,
                }
                if (
                    self._last_selected_strike is None
                    or _new_strike_key["strike"] != self._last_selected_strike["strike"]
                    or _new_strike_key["type"]   != self._last_selected_strike["type"]
                ):
                    # Strike changed — discard previous exit_strategy to prevent cross-strike
                    # TP/SL contamination via _prev_exit_strategy injection below.
                    self._prev_exit_strategy = None
                self._last_selected_strike = _new_strike_key
            else:
                self._last_selected_strike = None
                self._prev_exit_strategy    = None

            # E6: Direction confidence band — check opposite-side score gap
            # Only consider opposite-side candidates with a regime-aligned BUY signal.
            # Strikes with signal="WAIT" (no regime match, passive OI) should NOT
            # block the active direction — their confidence is inflated by shared
            # regime_score and sigmoid saturation, not by real directional conviction.
            if top_opp:
                _opp_type = "PE" if top_opp["type"] == "CE" else "CE"
                _opp_candidates = [
                    s
                    for s in strike_opportunities
                    if s["type"] == _opp_type and s["signal"] in ("BUY_CE", "BUY_PE")
                ]
                if _opp_candidates:
                    _top_opposite = _opp_candidates[0]
                    _score_gap = abs(top_opp["confidence"] - _top_opposite["confidence"])
                    if _score_gap < 10:
                        cons.append(
                            f"Direction band: {_opp_type} score {_top_opposite['confidence']:.0f} vs {top_opp['type']} {top_opp['confidence']:.0f} (gap {_score_gap:.0f} < 10)"
                        )
                        top_opp = None  # no clear conviction

            tier_result = classify_signal_tier(
                base_score=top_opp["confidence"] if top_opp else 0,
                structure_quality=structure_quality,
                theta_score=theta_score,
                iv_context=iv_context,
                adx=adx,
                vix=current_vix,
                previous_tier=self._previous_tier,
            )
            self._previous_tier = tier_result.get("tier") if tier_result else SignalTier.NO_TRADE

            # Determine Top Signal            # --- 🎯 Elite Selection ---
            top_signal = "NO_SIGNAL"
            spread_details = None
            action_steps = []
            symbol = active_symbol if active_symbol else "NIFTY"
            atr = regime_data.get("atr_value", 0)

            tier = tier_result["tier"] if tier_result else SignalTier.NO_TRADE

            # D3: Require at least 2 of 3 (regime, OI, price) agreement
            if top_opp and tier and tier in [SignalTier.SNIPER, SignalTier.STANDARD]:
                _regime_ok = regime_score >= 15
                _oi_ok = top_opp.get("total_oi_score", 0) >= 10
                _price_ok = price_score_adjustment >= 0
                _agreements = sum([_regime_ok, _oi_ok, _price_ok])
                if _agreements < 2:
                    cons.append(
                        f"Quality filter: insufficient agreement ({_agreements}/3 pillar agreement)"
                    )
                    tier = SignalTier.NO_TRADE

            # D4: Confidence divergence check — downgrade tier if inflated
            if top_opp and tier in [SignalTier.SNIPER, SignalTier.STANDARD]:
                _base = abs(top_opp.get("base_score", 1))
                _conf = abs(top_opp.get("confidence", 0))
                if _base > 0 and _conf > 0:
                    _divergence = abs(_conf - _base) / _base
                    if _divergence > 0.30:
                        cons.append(
                            f"Quality filter: confidence ({_conf:.0f}) diverged {_divergence:.0%} from base ({_base:.0f})"
                        )
                        if tier == SignalTier.SNIPER:
                            tier = SignalTier.STANDARD

            # NEW LOGIC: Use Trade Type Selector based on Hybrid ADX
            trade_type_decision = None
            _is_stabilizing = False
            _raw_trade_type = None
            # Exposed to signal_engine.py's paper-trading dispatch so it can tell
            # "one cycle from clearing" apart from "cycle 1 of 10" before deciding
            # whether to inject a regime-based direction — see CLAUDE.md 2026-07-09.
            _stabilization_near_confirm = False
            # 2026-07-15: OI/Flow individual-pillar hard floor (DIRECTIONAL only —
            # see the gate right before `top_signal = "BUY_CE"/"BUY_PE"` below).
            # None when not blocked; "LOW OI"/"LOW FLOW"/"LOW OI & LOW FLOW" when
            # blocked. Exposed to the frontend so the score stays visible but the
            # trade badge shows the real reason instead of a plain "TRADE".
            _oi_flow_block_reason = None

            if (
                tier in [SignalTier.SNIPER, SignalTier.STANDARD]
                and top_opp["confidence"] >= entry_threshold
            ):
                # Apply trade type logic to refine signal
                trade_type_decision = select_trade_type(
                    regime_direction=regime,
                    adx_strength=trend_strength,  # From Hybrid ADX
                    snipe_score=top_opp["confidence"],
                )

                # E6: ADX minimum gate — DIRECTIONAL trades require ADX ≥ 25.
                # Below ADX 25, "trend" is actually chop. The trade_classifier can
                # still label it DIRECTIONAL at ADX 18-24 due to MTF alignment, but
                # a directional entry in borderline chop produces false breakouts.
                # Downgrade to THETA so the system still considers premium decay
                # plays without taking aggressive delta exposure.
                # 2026-07-14: now mutates trade_type_decision itself (via
                # apply_adx_downgrade), not just a local variable — this dict's
                # own "trade_type"/"strike_distance" fields feed
                # result["trade_type"]/result["strike_distance"] further below,
                # which is what the frontend's top-level badge reads. Previously
                # that stayed stale at "DIRECTIONAL"/the original strike_distance
                # after this downgrade, showing a "DIRECTIONAL · 1SD_2SD" badge
                # on a signal that was correctly dispatched and labeled "Theta
                # Harvest" everywhere else.
                if trade_type_decision["trade_type"] == "DIRECTIONAL" and adx_15m < 25:
                    logger.debug(
                        "[ADX GATE] ADX %.1f < 25 — downgrading DIRECTIONAL → THETA for %s %d%s",
                        adx_15m, symbol, top_opp["strike"], top_opp["type"],
                    )
                    trade_type_decision = apply_adx_downgrade(trade_type_decision)

                _raw_trade_type = trade_type_decision["trade_type"]

                # Fix A: Trade type stabilization — require 2 consecutive same-type cycles
                if _raw_trade_type != "HOLD":
                    if self._prev_trade_type == _raw_trade_type:
                        self._trade_type_stable_count += 1
                    else:
                        self._trade_type_stable_count = 1
                    _required_stable = 5 if _raw_trade_type == "THETA" else 2
                    if self._trade_type_stable_count < _required_stable:
                        _is_stabilizing = True
                        if self._trade_type_stable_count == _required_stable - 1:
                            _stabilization_near_confirm = True
                else:
                    self._trade_type_stable_count = 0
                self._prev_trade_type = _raw_trade_type

                # Determine signal based on RAW trade type (before stabilization HOLD)
                if _raw_trade_type == "DIRECTIONAL":
                    # 2026-07-15: OI/Flow individual-pillar hard floor. E5's
                    # "diversity" penalty (a soft, proportional concentration
                    # check further above) can't tell "Regime+IV dominate
                    # because OI/Flow are legitimately quiet" apart from
                    # "OI/Flow are near-zero and nobody is actually positioned
                    # this way" -- a real case was observed live (OI 1/30,
                    # Flow 5/38, top-2 concentration only 89.7%, so E5's
                    # >75% trigger applied a mere 5% haircut) where the
                    # smoothed score still cleared the entry threshold despite
                    # essentially zero positioning/flow confirmation. This is
                    # a genuine, independent floor per pillar -- not a
                    # replacement for E5. DIRECTIONAL only: THETA legitimately
                    # runs with low OI/Flow since dealers are hedged/sold on
                    # both sides of a premium-selling structure.
                    _oi_val = top_opp.get("total_oi_score", 0) or 0
                    _flow_val = top_opp.get("flow_score", 0) or 0
                    _oi_flow_block_reason = check_oi_flow_floor(_oi_val, _flow_val)
                    if _oi_flow_block_reason:
                        top_signal = "NO_SIGNAL"
                        cons.append(
                            f"{_oi_flow_block_reason}: OI {_oi_val:.1f}/{OI_SCORE_MAX:.0f}, "
                            f"Flow {_flow_val:.1f}/{FLOW_SCORE_MAX:.0f} — blocking DIRECTIONAL "
                            f"entry despite {top_opp['confidence']:.0f} coherence score"
                        )
                    else:
                        top_signal = "BUY_CE" if top_opp["type"] == "CE" else "BUY_PE"
                        action_steps.append(
                            f"DIRECTIONAL ENTRY [{tier.value}]: {top_signal} {symbol} {top_opp['strike']} @ Rs. {top_opp['ltp']:.2f} "
                            f"(ATM/1SD - Capture price move)"
                        )
                        pros.append(
                            f"DIRECTIONAL {trade_type_decision['strike_distance']} ({trade_type_decision['reasoning']})"
                        )
                elif _raw_trade_type == "THETA":
                    # Convert to theta sell signal
                    top_signal = f"THETA_{top_opp['type']}"
                    action_steps.append(
                        f"THETA ENTRY [{tier.value}]: {top_signal} {symbol} {top_opp['strike']} "
                        f"(2-3SD OTM - Collect decay)"
                    )
                    pros.append(
                        f"THETA {trade_type_decision['strike_distance']} ({trade_type_decision['reasoning']})"
                    )
                else:
                    # Genuine HOLD from select_trade_type — don't enter
                    top_signal = "NO_SIGNAL"
                    cons.append(f"Trade Type Decision: HOLD ({trade_type_decision['reasoning']})")

                if top_signal != "NO_SIGNAL":
                    pros.append(
                        f"Tier: {tier.value} ({top_opp['confidence']:.0f} | ADX {adx_15m:.0f}/{adx_5m:.0f})"
                    )

            # Bypass E2 + stabilization for very high confidence signals (≥ 95)
            _high_conf = (
                top_signal in ("BUY_CE", "BUY_PE", "THETA_CE", "THETA_PE")
                and top_opp is not None
                and top_opp.get("confidence", 0) >= 95
            )

            # Exposed to signal_engine.py's paper-trading dispatch — see
            # _stabilization_near_confirm above for the same reasoning.
            _e2_confirm_next_direction = None

            # E2: Consecutive confirmation — require 2 cycles with same direction
            if not _high_conf:
                _pre_e2_signal = top_signal
                if top_signal in ("BUY_CE", "BUY_PE", "THETA_CE", "THETA_PE"):
                    if top_signal == self._pending_signal:
                        if self._pending_cycles == 0:
                            self._pending_cycles = 1
                            top_signal = "NO_SIGNAL"
                        else:
                            self._pending_cycles += 1
                            if self._pending_cycles >= 2:
                                pass
                            else:
                                top_signal = "NO_SIGNAL"
                    else:
                        self._pending_signal = top_signal
                        self._pending_cycles = 1
                        top_signal = "NO_SIGNAL"
                elif _pre_e2_signal == "NO_SIGNAL":
                    if self._pending_signal is not None and self._pending_cycles == 1:
                        self._pending_cycles = 0
                    else:
                        self._pending_signal = None
                        self._pending_cycles = 0

                if (top_signal == "NO_SIGNAL"
                        and _pre_e2_signal in ("BUY_CE", "BUY_PE", "THETA_CE", "THETA_PE")
                        and self._pending_signal == _pre_e2_signal
                        and self._pending_cycles == 1):
                    _e2_confirm_next_direction = _pre_e2_signal

            # ★ FIX: Apply stabilization HOLD override AFTER E2 (decouples E2 from stabilization)
            if _is_stabilizing and top_signal != "NO_SIGNAL" and not _high_conf:
                top_signal = "NO_SIGNAL"
                cons.append(
                    f"Trade Type Decision: HOLD (stabilizing {_raw_trade_type} {self._trade_type_stable_count}/10)"
                )
            if _high_conf:
                pros.append(f"High confidence bypass (≥{top_opp.get('confidence', 0):.0f})")

            # ── THETA TIER handling (independent of E2 chain) ──
            if (
                tier == SignalTier.THETA
                and theta_result.get("recommendation")
                and not top_signal.startswith("THETA_")
            ):
                rec = theta_result["recommendation"]
                # Try to select strikes
                if option_chain:
                    if rec == "STRANGLE" or rec == "WIDE_STRANGLE":
                        spread_details = self.spread_selector.select_strangle(
                            option_chain,
                            oi_data.get("call_wall", 0),
                            oi_data.get("put_wall", 0),
                            atr=atr,
                        )
                    elif rec == "CREDIT_SPREAD":
                        target_type = "BULL_PUT" if "BULLISH" in regime else "BEAR_CALL"
                        wall = (
                            oi_data.get("put_wall", 0)
                            if target_type == "BULL_PUT"
                            else oi_data.get("call_wall", 0)
                        )
                        spread_details = self.spread_selector.select_credit_spread(
                            option_chain, target_type, wall, atr=atr
                        )

                # FIX #8: Regime override — suppress THETA_CE theta in BULLISH trend
                if spread_details:
                    _raw_signal = f"THETA_{rec}" if "THETA_" not in rec else rec
                    if "BULLISH" in regime and adx_15m > 25 and "_CE" in _raw_signal:
                        cons.append("Regime override: suppressing THETA_CE theta during bullish trend")
                        logger.info("Theta THETA_CE suppressed by bullish regime override")
                    else:
                        top_signal = _raw_signal
                        action_steps.append(f"THETA HARVEST [{tier.value}]: {top_signal}")
                        logger.info(
                            f"✓ THETA spread signal: {top_signal} @ theta_score {theta_score:.1f}"
                        )

            # ★ FIX: Create THETA signal even without formal recommendation
            if (
                tier == SignalTier.THETA
                and theta_score > 30
                and not theta_result.get("recommendation")
                and not top_signal.startswith("THETA_")
            ):
                # Fallback: Generate THETA signal from top_opp when theta tier is active
                if top_opp is not None:
                    _raw_fallback = f"THETA_{top_opp['type']}"
                    # FIX #8: Regime override — suppress THETA_CE theta in BULLISH trend
                    if "BULLISH" in regime and adx_15m > 25 and "_CE" in _raw_fallback:
                        cons.append("Regime override: suppressing THETA_CE theta fallback during bullish trend")
                        logger.info("Theta THETA_CE fallback suppressed by bullish regime override")
                    else:
                        top_signal = _raw_fallback
                    action_steps.append(
                        f"THETA COLLECTION [{tier.value}]: {top_signal} {symbol} {top_opp['strike']} "
                        f"(Fallback - Collect decay despite constraints)"
                    )
                    pros.append(
                        f"Theta Score: {theta_score:.1f} (Recommendation suppressed, using fallback)"
                    )
                    pros.append(
                        f"Hybrid ADX Detected: WEAK/MODERATE trend (ADX {adx_15m:.1f}) ideal for theta"
                    )
                    logger.info(
                        f"✓ THETA fallback signal: {top_signal} @ theta_score {theta_score:.1f}"
                    )
                else:
                    reason = (
                        "regime"
                        if adx > 28
                        else "iv_rank"
                        if iv_rank < 50
                        else "oi_walls"
                        if oi_data.get("walls_quality", 70) < 50
                        else "unknown"
                    )
                    walls_q = oi_data.get("walls_quality", 70)
                    logger.debug(
                        f"THETA tier active but no top_opp to create signal. Suppressed by {reason}: "
                        f"adx={adx:.1f}, iv_rank={iv_rank:.1f}, walls_quality={walls_q:.1f}"
                    )

            if theta_score > 30:
                pros.append(f"Theta Edge (Score: {theta_score}): {theta_result['reasoning']}")

            # ── CONSISTENCY FIX: Reconcile matrix signals with overall directive ──
            if top_signal.startswith("THETA_"):
                for opp in strike_opportunities:
                    if opp["signal"] in ("BUY_CE", "BUY_PE"):
                        opp["signal"] = "WAIT"
            elif top_signal.startswith("BUY_"):
                for opp in strike_opportunities:
                    if opp["signal"] in ("THETA_CE", "THETA_PE"):
                        opp["signal"] = "WAIT"

            # Step 11.2: Explicit Strike Extraction for downstream consumers
            ce_strike = None
            pe_strike = None
            ts = "ATM"
            if "STRANGLE" in top_signal and spread_details:
                ce_strike = int(float(spread_details["call_leg"]["strikePrice"]))
                pe_strike = int(float(spread_details["put_leg"]["strikePrice"]))
                ts = f"{ce_strike} CE | {pe_strike} PE"
            elif "SPREAD" in top_signal and spread_details:
                ts = f"SELL {int(float(spread_details['sell_leg']['strikePrice']))} / BUY {int(float(spread_details['buy_leg']['strikePrice']))} {spread_details['sell_leg']['optionType']}"
            elif top_opp is not None:
                ts = f"{top_opp['strike']} {top_opp['type']}"

            if tier == SignalTier.THETA:
                eval_score = theta_score
            elif tier in [SignalTier.SNIPER, SignalTier.STANDARD]:
                eval_score = top_opp["confidence"] if top_opp is not None else 0
            else:  # NO_TRADE
                eval_score = max(theta_score, top_opp["confidence"] if top_opp is not None else 0)
            # --- 🛡️ Trade Structure Orchestrator ---
            _trade_struct = {}
            struct_sl = 0
            try:
                # 2026-07-10: discount/premium zone computed here from the
                # already-in-scope ohlc_df — no new plumbing needed (unlike
                # rsi/daily_rsi, which need DB access this generator doesn't
                # have, so those come in as caller-supplied params instead).
                _discount_zone = calculate_discount_zone(ohlc_df)
                _trade_struct = compute_trade_structure(
                    signal_type=top_signal,
                    entry_spot=float(ohlc_df["close"].iloc[-1]) if not ohlc_df.empty else 0,
                    entry_price=top_opp.get("ltp", 0) if top_opp is not None else 0,
                    entry_delta=top_opp.get("delta", 0.35) if top_opp else 0.35,
                    smc_data=smc_data,
                    global_smc=global_smc or {},
                    oi_data=oi_data or {},
                    microstructure=getattr(self, '_microstructure_cache', {}),
                    gex_data=getattr(self, '_gex_cache', {}),
                    regime_data=regime_data,
                    eife_data=getattr(self, '_eife_cache', {}),
                    iv_context=iv_context,
                    vix=current_vix,
                    today_open=_today_open if '_today_open' in dir() else None,
                    today_high=_today_high if '_today_high' in dir() else None,
                    today_low=_today_low if '_today_low' in dir() else None,
                    prev_close=float(ohlc_df["close"].iloc[-1]) if not ohlc_df.empty else None,
                    lot_size=75,
                    mtf_alignment=mtf_score_adjustment,
                    discount_zone=_discount_zone,
                    rsi=rsi,
                    daily_rsi=daily_rsi,
                )
                struct_sl = _trade_struct.get("stop_loss", {}).get("index_level", 0) or 0
            except Exception as e:
                logger.error(f"Trade structure orchestrator failed: {e}", exc_info=True)
                _trade_struct = {}

            # --- 💎 TRANSPARENCY SYSTEM: RICH PAYLOAD GENERATION ---
            signal_id = f"SIG_{datetime.now().strftime('%Y%m%d_%H%M%S')}"

            # Extract trade_type and strike_distance from trade_type_decision
            if trade_type_decision:
                trade_type = trade_type_decision["trade_type"]
                strike_distance = trade_type_decision["strike_distance"]
            else:
                # Default if no trade_type_decision was made
                trade_type = "HOLD"
                strike_distance = "1SD"

            if top_signal in ("NO_SIGNAL", "NO_TRADE"):
                trade_type = "HOLD"
                strike_distance = "--"

            # 1. Entry Plan (3-Layer Breakdown)
            entry_price = top_opp["ltp"] if top_opp is not None else 0
            entry_plan = {
                "total_investment": f"₹{int(entry_price * 250)}",  # Mocked for display
                "layer_breakdown": [
                    {
                        "layer": 1,
                        "timing": "IMMEDIATE",
                        "allocation": "40%",
                        "target_price": f"₹{entry_price:.2f}",
                        "trigger_condition": "IMMEDIATE",
                        "status": "PENDING",
                        "instruction": "✅ Active: Triggered by SMC alignment",
                    },
                    {
                        "layer": 2,
                        "timing": "Wait for pullback",
                        "allocation": "40%",
                        "trigger_condition": "Pullback to OB level",
                        "status": "PENDING",
                        "instruction": "⏳ Waiting for pullback to add layer 2",
                    },
                    {
                        "layer": 3,
                        "timing": "Momentum follow",
                        "allocation": "20%",
                        "trigger_condition": "Entry up 10%+",
                        "status": "PENDING",
                        "instruction": "⏸️ Trigger if trend accelerates",
                    },
                ],
            }

            # 2. Dynamic Stop Loss info — DUAL: Structural NIFTY index level + Option Premium SL
            # Option premium SL = entry_premium - (nifty_index_risk_pts * delta)
            entry_delta = top_opp.get("delta", 0.35) if top_opp else 0.35
            current_nifty = ohlc_df["close"].iloc[-1]
            sl_info = _trade_struct.get("stop_loss", {})
            if not sl_info.get("premium_level"):
                sl_info = {
                    "structural_sl_nifty": round(struct_sl, 2) if struct_sl > 0 else 0,
                    "premium_sl": 0,
                    "current_level": "35% Hard Stop",
                    "premium_level": "N/A",
                    "type": "INITIAL_SL (Fallback)",
                    "will_move_to": "Breakeven after Layer 2 fills",
                    "oi_override": "",
                    "instruction": "Fallback SL — trade structure not available",
                }

            # 3. OI Health
            wall_strike = (
                oi_data.get("put_wall", 0) if "CE" in top_signal else oi_data.get("call_wall", 0)
            )
            oi_health = {
                "wall_strike": f"{wall_strike}",
                "current_oi": "Monitoring...",  # Engine will fill actuals
                "status": "SAFE",
                "alert": None,
            }

            # Pre-compute VIX history list for context
            _vix_history_list = []
            try:
                if isinstance(vix_history, pd.DataFrame) and "close" in vix_history.columns:
                    _vix_history_list = vix_history["close"].dropna().tolist()
            except Exception:
                logger.debug("Could not pre-compute VIX history", exc_info=True)

            # Pre-compute today's price stats (filtered to today only, not full multi-day df)
            _now_ist_for_range = datetime.now(pytz.timezone("Asia/Kolkata"))
            _market_open_today = _now_ist_for_range.replace(hour=9, minute=15, second=0, microsecond=0)
            if _now_ist_for_range < _market_open_today:
                _candles_since_open = 0
            else:
                _candles_since_open = int((_now_ist_for_range - _market_open_today).total_seconds() / 300)
            _today_df = ohlc_df.tail(max(1, _candles_since_open + 3))
            try:
                if not ohlc_df.empty:
                    if pd.api.types.is_datetime64_any_dtype(ohlc_df.index):
                        idx_tz = ohlc_df.index.tz
                        _now_normalized = (
                            pd.Timestamp.now(tz=idx_tz).normalize()
                            if idx_tz
                            else pd.Timestamp.now().normalize()
                        )
                        _filtered = ohlc_df[ohlc_df.index.normalize() == _now_normalized]
                    elif "time" in ohlc_df.columns:
                        _ts = pd.to_datetime(ohlc_df["time"])
                        if _ts.dt.tz is None:
                            _ts = _ts.dt.tz_localize("Asia/Kolkata")
                        _now_normalized = pd.Timestamp.now(tz="Asia/Kolkata").normalize()
                        _filtered = ohlc_df[_ts.dt.normalize() == _now_normalized]
                    if not _filtered.empty:
                        _today_df = _filtered
            except Exception:
                logger.debug("Could not filter today's data", exc_info=True)

            logger.debug(
                f"[TODAY_RANGE] _today_df rows={len(_today_df)} high={_today_df['high'].max() if not _today_df.empty else 'N/A'} low={_today_df['low'].min() if not _today_df.empty else 'N/A'}"
            )

            # Merge 5-min candle range with tick-based range (tick values restart at process start)
            _candle_high = float(_today_df["high"].max()) if not _today_df.empty else 0
            _candle_low = float(_today_df["low"].min()) if not _today_df.empty else 0
            if daily_high is not None and daily_low is not None and daily_low < float("inf"):
                _today_high = max(_candle_high, daily_high)
                _today_low = min(_candle_low, daily_low)
            else:
                _today_high = _candle_high
                _today_low = _candle_low

            # Pre-compute today's open (first candle's open of today's session)
            _today_open = 0
            try:
                if not _today_df.empty:
                    _today_open = float(_today_df["open"].iloc[0])
                    if _today_open <= 0 and len(_today_df) > 1:
                        _today_open = float(_today_df["open"].iloc[1])
            except Exception:
                logger.debug("Could not determine today's open", exc_info=True)
                _today_open = 0

            # Pre-compute trend momentum ONCE to avoid duplicate appends
            _trend_momentum = self.trend_momentum_calc.calculate_momentum(adx_15m)

            result = {
                "signal_id": signal_id,
                "timestamp": str(pd.Timestamp.now()),
                "status": "ACTIVE" if top_signal != "NO_SIGNAL" else "NO_TRADE",
                "signal": top_signal,
                "tier": tier.value,
                "direction": ts if (top_opp and top_opp.get("type")) else "INITIALIZING",  # e.g. "23300 PE"
                "confidence": {
                    "score": round(eval_score, 1),
                    "structure_quality": structure_quality,
                    "reasoning": f"Institutional setup: {tier.value} conviction matched.",
                },
                "entry_plan": entry_plan,
                "stop_loss": sl_info,
                "oi_health": oi_health,
                "target_strike": ts,
                "ce_strike": ce_strike,
                "pe_strike": pe_strike,
                "action_steps": action_steps,
                "total_score": round(eval_score, 1),
                "structure_sl": struct_sl,
                "theta_score": theta_score,
                "theta_recommendation": theta_result.get("recommendation"),
                # ★ NEW: Include Hybrid ADX metrics for frontend panel
                "hybrid_adx": {
                    "adx_15m": round(adx_15m, 1),
                    "adx_5m": round(adx_5m, 1),
                    "trend_strength": trend_strength,
                    "is_confirmed": is_confirmed,
                },
                "trade_type": trade_type,
                "raw_trade_type": _raw_trade_type or trade_type,
                "strike_distance": strike_distance,
                # None unless the 2026-07-15 OI/Flow floor blocked a
                # DIRECTIONAL entry this cycle — see the gate above. Frontend
                # shows this in place of the generic TRADE/SKIP badge so the
                # coherence score stays visible but the real reason is clear.
                "oi_flow_block_reason": _oi_flow_block_reason,
                "regime_details": {
                    "regime": regime,
                    "adx_value": regime_data.get("adx_15m", 0),
                    "atr_value": regime_data.get("atr_value", 0),
                },
                "breakdown": {
                    "regime": round(regime_score, 1),
                    "regime_name": regime,
                    "base_score": round(top_opp["base_score"] if top_opp is not None else 0, 1),
                    "iv_adj": round(iv_adjustment, 1),
                    "iv_context": iv_context,
                    "structure_quality": structure_quality,
                    "iv_score": round(iv_score, 1),
                    "price_score": round(price_score_adjustment, 1),
                    "mtf_score": round(mtf_score_adjustment, 1),
                    "theta": theta_score,
                    "oi_score": round(top_opp["total_oi_score"] if top_opp is not None else 0, 1),
                    "atr_value": round(regime_data.get("atr_value", 0), 2),
                    "inst_flow": round(inst_flow_pts, 1),
                    "volatility_bands": {},  # Will be populated if available
                    "nge_regime": nge_regime,
                    "nge_raw": round(nge_raw, 4),
                    "regime_score_raw": _regime_score_before_nge,
                    "futures_oi_pattern": inst_flow_result.get("futures_oi_pattern", "NEUTRAL"),
                    "futures_oi_pts": inst_flow_result.get("futures_oi_pts", 0),
                    "futures_oi_ready": futures_oi_ready,
                    "basis_zscore": basis_zscore,
                    "basis_pts": basis_pts,
                },
                "institutional_flow": inst_flow_result,  # Full 5th pillar data for UI card
                "pros": pros + [theta_result.get("reasoning", "")],
                "cons": cons,
                "index_smc": smc_data,
                "oi_details": oi_data,
                "strike_opportunities": strike_opportunities,
                "top_opportunity": top_opp,
                # 2026-11-02: what the model actually priced against, so Model
                # State can show the age/source instead of implying liveness.
                "price_provenance": {
                    "spot": round(float(current_price), 2) if current_price else None,
                    "spot_source": locals().get("_spot_source", "UNKNOWN"),
                    "candle_close": round(float(locals().get("_candle_close", 0) or 0), 2) or None,
                    "entry_price": round(float(top_opp.get("ltp", 0) or 0), 2) if top_opp else None,
                    "entry_price_source": (top_opp or {}).get("ltp_source"),
                    "entry_price_age_secs": (top_opp or {}).get("ltp_age_secs"),
                },
                # ★ PHASE 2-8: ENHANCED MARKET ANALYSIS FEATURES ★
                # These fields power the new Market Analysis Panel
                # PHASE 2: Trend Momentum
                "trend_momentum": _trend_momentum,
                # PHASE 3: Hysteresis Status
                "hysteresis_status": calculate_hysteresis_status(adx_15m, is_confirmed, getattr(self.regime_detector, "trend_switch_count", 0)),
                # Confirmation-proximity hints for signal_engine.py's paper-trading
                # dispatch bypass — non-None/True only when Layer 1 is exactly one
                # cycle from clearing E2/stabilization on its own. See CLAUDE.md
                # 2026-07-09 "closed the dispatch bypass" entry.
                "_e2_confirm_next_direction": _e2_confirm_next_direction,
                "_stabilization_near_confirm": _stabilization_near_confirm,
                # PHASE 4: Risk-Reward Analysis
                "risk_reward": calculate_risk_reward(
                    entry_price=top_opp.get("ltp", 0) if top_opp is not None else 0,
                    target=entry_price * 1.02
                    if "CE" in str(top_signal)
                    else entry_price * 0.98,  # Synthetic 2% move
                    stop_loss=entry_price * 0.965
                    if "CE" in str(top_signal)
                    else entry_price * 1.035,  # Synthetic 3.5% stop
                    trend_strength=trend_strength,
                ),
                # PHASE 5: Exhaustion Warning
                "exhaustion": calculate_exhaustion(adx_15m, regime_direction=regime),
                # PHASE 7: VIX Context (enhanced with percentile + trend + trading guide)
                "vix_context": calculate_vix_context(
                    current_vix=current_vix,
                    implied_move=regime_data.get("atr_value", 100),
                    chosen_strike_distance=strike_distance,
                    vix_history=_vix_history_list,
                ),
                # PHASE 8: Market Story Narrator (enhanced with today's context)
                "market_story": create_market_story(
                    regime=regime,
                    trend_strength=trend_strength,
                    adx_15m=adx_15m,
                    trend_momentum=_trend_momentum,
                    trade_type=trade_type,
                    current_price=float(ohlc_df["close"].iloc[-1]) if not ohlc_df.empty else 0,
                    today_open=_today_open,
                    today_high=_today_high,
                    today_low=_today_low,
                    session_context=session_context,
                ),
                # ── Tuesday Decay Projection (Phase: FV Integration) ─
                "tuesday_decay_projection": None,
                "trade_structure": _trade_struct,
#                 "trade_structure": _trade_struct,  # removed duplicate
            }

            # ── LIVE DATA GUARD: No synthetic analysis without live option prices ──
            # Pre-market (before 9:15) the Greeks chain is empty and top_opp has ltp=0.
            # Only run price-dependent analysis when real data is flowing.
            has_live_prices = bool(option_chain) or (top_opp and float(top_opp.get("ltp", 0)) > 0)
            spot_ref = (
                float(current_spot_ws)
                if current_spot_ws and current_spot_ws > 0
                else (float(ohlc_df["close"].iloc[-1]) if not ohlc_df.empty else 0)
            )

            if has_live_prices:
                # ── Enrich with Fair Value if engine available ───────
                if self._td_projector:
                    fv_top_opp = dict(top_opp) if top_opp else None
                    if fv_top_opp:
                        if not fv_top_opp.get("spot") or float(fv_top_opp.get("spot", 0)) == 0:
                            fv_top_opp["spot"] = spot_ref
                    if fv_top_opp:
                        try:
                            logger.debug("Running Tuesday Decay Projection...")
                            current_spot_price = spot_ref
                            result = enrich_with_fair_value(self._td_projector, self.angelone_client,
                                result,
                                fv_top_opp,
                                regime_data,
                                fii_data or {},
                                current_vix,
                                option_chain,
                                active_symbol,
                                current_spot=current_spot_price,
                                gift_nifty_ltp=gift_nifty_ltp,
                            )
                        except Exception as _td_err:
                            logger.warning(
                                f"Tuesday Decay enrichment failed (non-fatal): {_td_err}"
                            )

                # --- Phase 35: Expected Move Calculator Integration ---
                entry_spot = spot_ref
                {
                    "entry_spot": entry_spot,
                    "current_spot": entry_spot,
                    "atr_14": regime_data.get("atr_value", 150),
                }

                signal_for_em = top_signal
                if top_signal == "NO_SIGNAL":
                    signal_for_em = "BUY_CE" if "BULLISH" in regime else "BUY_PE"

                # Issue 8: key_levels always populated when live prices exist
                result["key_levels"] = extract_key_levels(
                    spot_price=entry_spot, smc_data=smc_data, oi_data=oi_data
                )

                if top_opp is not None and top_signal not in ("NO_SIGNAL", "WAIT") and top_opp.get("type"):
                    # ★ FIX #FV_WS_PRICE: Look up entry premium from chain (WS source)
                    _em_data = _lookup_option_data(
                        top_opp["strike"],
                        top_opp["type"],
                        option_chain,
                        current_vix,
                        spot_price=spot_ref,
                    )
                    _em_premium = _em_data["ltp"] if _em_data else top_opp.get("ltp", 0)
                    {
                        "direction": signal_for_em,
                        "entry_premium": _em_premium,
                        "entry_spot": entry_spot,
                        "delta": abs(top_opp.get("delta", 0.5)),
                        "gamma": abs(top_opp.get("gamma", 0.01)),
                        "theta": top_opp.get("theta", -0.5),
                    }

                    # ═══════════════════════════════════════════════════════════════
                    # ENTRY PRICES: 3-tier entry (optimal, chase, pullback)
                    # ═══════════════════════════════════════════════════════════════
                    _entry_ltp = float(top_opp.get("ltp", 0))
                    if spread_details:
                        _entry_ltp = spread_details.get("total_credit", spread_details.get("net_credit", _entry_ltp))
                    _entry_bid = float(top_opp.get("bidprice", 0))
                    _entry_ask = float(top_opp.get("askprice", 0))
                    _entry_delta = abs(float(top_opp.get("delta", 0.35)))
                    _entry_atr = float(regime_data.get("atr_value", 150))

                    # If a focused token is set (user selected a specific strike in thesis
                    # framework), use that option's live data for the exit strategy instead
                    # of the algorithm's top_opp. The signal classification (which strike to
                    # trade) remains algorithm-driven — only the thesis display adapts.
                    _focused_strike = None
                    _focused_type = None
                    if focus_token is not None and option_chain:
                        _focus_str = str(focus_token)
                        for _opt in option_chain:
                            if str(_opt.get("token", "")) == _focus_str:
                                if _opt.get("optionType", "") == top_opp.get("type", ""):
                                    _focused_strike = float(_opt.get("strikePrice", 0))
                                    _focused_type = _opt.get("optionType", "")
                                    _focused_ltp = float(_opt.get("ltp", _entry_ltp))
                                    if _focused_ltp > 0:
                                        _entry_ltp = _focused_ltp
                                        _entry_delta = abs(float(_opt.get("delta", _entry_delta)))
                                        _entry_bid = float(_opt.get("bidprice", _entry_bid))
                                        _entry_ask = float(_opt.get("askprice", _entry_ask))
                                break
                    _entry_momentum = _trend_momentum
                    _entry_prices = {}
                    if _entry_ltp > 0:
                        _entry_prices = calculate_entry_prices(
                            signal_direction=top_signal,
                            current_ltp=_entry_ltp,
                            bid=_entry_bid,
                            ask=_entry_ask,
                            oi_data=oi_data,
                            atr=_entry_atr,
                            delta=_entry_delta,
                            trend_momentum=_entry_momentum,
                            spot_price=entry_spot,
                        )
                    result["entry_prices"] = _entry_prices

                    result["trade_structure"] = _trade_struct
                    ts = _trade_struct
                    _top_strike = _focused_strike if _focused_strike else int(float(top_opp.get("strike", 0)))
                    _top_type = _focused_type if _focused_type else top_opp.get("type", "PE")
                    _signal_key = f"{top_signal}|{trade_type}|{_top_strike}|{_top_type}"

                    # ── Trade Lifecycle State Machine ─────────────────────────
                    if self._trade_state in ("ACTIVE", "FADING"):
                        if self._frozen and self._frozen["signal_key"] != _signal_key:
                            self._trade_state = "RESET"
                            self._frozen = None

                    if self._trade_state in ("ACTIVE", "FADING"):
                        _es = copy.deepcopy(self._frozen["exit_strategy"])
                        _ltp_live = _entry_ltp
                        _ltp_frozen = self._frozen["entry_ltp"]
                        if _ltp_frozen > 0 and _ltp_live > 0:
                            _es["current_pnl_pct"] = round((_ltp_live - _ltp_frozen) / _ltp_frozen * 100, 1)
                        _es["signal_fire_ltp"] = _ltp_live
                        _t1 = _es.get("targets", [{}])[0].get("price", 0)
                        if _t1 > _ltp_frozen > 0:
                            _p = (_ltp_live - _ltp_frozen) / (_t1 - _ltp_frozen) * 100
                            _es["progress_to_target"] = round(max(0, min(100, _p)), 1)
                        _sl = _es.get("stop_loss", 0)
                        if _sl > 0:
                            if (top_signal.startswith("BUY_") and _ltp_live <= _sl) or                                (top_signal.startswith("THETA_") and _ltp_live >= _sl):
                                self._trade_state = "COMPLETE"
                                _es["status"] = "SL_HIT"
                        _all_achieved = True
                        for _t in _es.get("targets", []):
                            if _t.get("status", "PENDING") != "ACHIEVED":
                                if (top_signal.startswith("BUY_") and _ltp_live >= _t.get("price", 0)) or                                    (top_signal.startswith("THETA_") and _ltp_live <= _t.get("price", 0)):
                                    _t["status"] = "ACHIEVED"
                            if _t.get("status", "PENDING") != "ACHIEVED":
                                _all_achieved = False
                        _es["all_targets_achieved"] = _all_achieved
                        if _all_achieved:
                            _es["progress_to_target"] = 100.0
                            self._trade_state = "COMPLETE"
                            _es["status"] = "ALL_ACHIEVED"
                        if self._trade_state == "ACTIVE" and _es.get("targets", [{}])[0].get("status") == "ACHIEVED":
                            self._trade_state = "FADING"
                        result["exit_strategy"] = _es

                    if self._trade_state not in ("ACTIVE", "FADING"):
                        _has_valid = _trade_struct.get("entry_price", 0) > 0 and len(_trade_struct.get("targets", [])) >= 2
                        if _has_valid:
                            result["exit_strategy"] = {
                                "entry_price": ts.get("entry_price", 0),
                                "signal_fire_ltp": ts.get("entry_price", 0),
                                "target_price": ts.get("target_price", 0),
                                "target_source": ts.get("target_source", "NONE"),
                                "stop_loss": ts.get("stop_loss_price", 0),
                                "invalidity_level": ts.get("stop_loss_price", 0),
                                "invalidity_index_level": ts.get("invalidity_index_level", 0),
                                "invalidity_source": ts.get("invalidity_source", ""),
                                "expected_gain_pct": ts.get("expected_gain_pct", 0),
                                "rr_ratio": ts.get("rr_ratio", 0),
                                "targets": [{**t, "status": "PENDING"} for t in ts.get("targets", [])],
                                "trailing_sl": 0, "trail_distance": 0,
                                "current_pnl_pct": 0, "progress_to_target": 0,
                                "fvg_targets": [], "fvg_nifty_zone": "N/A",
                                "conditions": [], "premium_sl": _trade_struct.get("stop_loss", {}).get("premium_level", 0),
                                "probability_pct": 50,
                                "status": "ACTIVE",
                            }
                            if _entry_ltp > 0:
                                self._trade_state = "ACTIVE"
                                self._frozen = {
                                    "exit_strategy": copy.deepcopy(result["exit_strategy"]),
                                    "entry_spot": entry_spot,
                                    "entry_ltp": _entry_ltp,
                                    "signal_key": _signal_key,
                                    "timestamp": datetime.now().isoformat(),
                                }
                        else:
                            result["exit_strategy"] = {
                                "entry_price": 0, "signal_fire_ltp": 0,
                                "target_price": 0, "targets": [],
                                "target_source": "NONE",
                                "trailing_sl": 0, "trail_distance": 0,
                                "stop_loss": 0, "expected_gain_pct": 0,
                                "premium_sl": _trade_struct.get("stop_loss", {}).get("premium_level", 0),
                                "probability_pct": 50, "rr_ratio": 0,
                                "current_pnl_pct": None, "progress_to_target": 0,
                                "conditions": [], "fvg_targets": [], "fvg_nifty_zone": "N/A",
                                "status": "NO_TRADE",
                            }
                            self._trade_state = "IDLE"
                            self._frozen = None# ── Build Option Chain Dict (Keyed by Strike for PCR/Gamma calculations) ───
            # Ensure entry_spot is always assigned (may be unset if has_live_prices was False)
            try:
                _ = entry_spot
            except NameError:
                entry_spot = float(ohlc_df["close"].iloc[-1]) if not ohlc_df.empty else 0
            option_chain_dict = {}
            if option_chain and len(option_chain) > 0:
                for opt in option_chain:
                    try:
                        strike = float(opt.get("strikePrice", 0))
                        opt_type = opt.get("optionType", "CE")  # PE or CE
                        oi = float(opt.get("oi", opt.get("openInterest", 0)))

                        if strike not in option_chain_dict:
                            option_chain_dict[strike] = {"PE": {"oi": 0}, "CE": {"oi": 0}}

                        if opt_type in ["PE", "PUT"]:
                            option_chain_dict[strike]["PE"]["oi"] = oi
                        elif opt_type in ["CE", "CALL"]:
                            option_chain_dict[strike]["CE"]["oi"] = oi
                    except (ValueError, TypeError):
                        continue

            # ── Weighted PCR Calculation (Institutional Sentiment) ───
            weighted_pcr_data = {}
            if self._weighted_pcr_calculator is not None:
                try:
                    # Find actual ATM strike (closest to spot price)
                    # entry_spot is NIFTY price (e.g., 22713.1), not an actual strike
                    # Available strikes are e.g., [22700, 22750, 23000, ...]
                    if option_chain_dict:
                        closest_strike = min(
                            option_chain_dict.keys(), key=lambda x: abs(x - entry_spot)
                        )
                    else:
                        closest_strike = entry_spot

                    logger.info(
                        f"🔗 Calling PCR Calculator: option_chain_dict keys={list(option_chain_dict.keys())[:5] if option_chain_dict else 'EMPTY'}, closest_strike={closest_strike}"
                    )
                    weighted_pcr_result = self._weighted_pcr_calculator.calculate_weighted_pcr(
                        option_chain=option_chain_dict,
                        atm_strike=closest_strike,  # ✅ Use actual strike, not spot price
                    )
                    if weighted_pcr_result:
                        weighted_pcr_data = {
                            "weighted_pcr": weighted_pcr_result.get("weighted_pcr", 1.0),
                            "raw_pcr": weighted_pcr_result.get("raw_pcr", 1.0),
                            "skew_direction": weighted_pcr_result.get("skew_direction", "NEUTRAL"),
                            "put_weighted_oi": weighted_pcr_result.get("put_weighted_oi", 0),
                            "call_weighted_oi": weighted_pcr_result.get("call_weighted_oi", 0),
                            "atm_put_oi": weighted_pcr_result.get("atm_put_oi", 0),
                            "atm_call_oi": weighted_pcr_result.get("atm_call_oi", 0),
                            "interpretation": weighted_pcr_result.get("interpretation", ""),
                        }
                        result["breakdown"]["weighted_pcr"] = weighted_pcr_data
                except Exception as e:
                    logger.debug(f"Weighted PCR calculation failed: {e}")

            # ── Gamma Scalping Detection Integration ───
            if self._gamma_detector is not None and days_to_expiry is not None:
                try:
                    gamma_zone = self._gamma_detector.detect_gamma_zone(
                        current_spot=entry_spot,
                        option_chain=option_chain_dict,
                        days_to_expiry=days_to_expiry,
                    )
                    if gamma_zone:
                        result["gamma_scalping"] = gamma_zone
                        result["scalping_opportunity"] = True
                except Exception as e:
                    logger.debug(f"Gamma scalping detection failed: {e}")

            # ── Entry Readiness (advisory RR from trade structure) ───
            _entry_ltp_val = 0
            try:
                _entry_ltp_val = _entry_ltp or 0
            except NameError:
                pass
            _ts_sl = _trade_struct.get("stop_loss", {}).get("premium_level", 0) or 0 if isinstance(_trade_struct, dict) else 0
            _ts_tgts = _trade_struct.get("targets", []) if isinstance(_trade_struct, dict) else []
            _ts_t1 = _ts_tgts[0].get("premium_level", 0) if len(_ts_tgts) > 0 else (_trade_struct.get("target_price", 0) if isinstance(_trade_struct, dict) else 0)
            _risk = abs(_entry_ltp_val - _ts_sl) if _ts_sl > 0 else 0
            _reward = abs(_ts_t1 - _entry_ltp_val) if _ts_t1 > 0 else 0
            _rr = round(_reward / _risk, 2) if _risk > 0 else 0
            entry_rec = {
                "entry_recommendation": "TRADE" if _rr >= 1.2 else "SKIP",
                "risk_reward_ratio": _rr,
                "confidence_score": min(100, int(min(_rr, 5.0) / 5.0 * 100)),
                "reasoning": [f"Risk/Reward: {_rr:.2f}:1 (need >1.2:1)" if _rr < 1.2 else f"Risk/Reward: {_rr:.2f}:1 sufficient"],
            }
            if entry_rec:
                result["breakdown"]["entry_recommendation"] = entry_rec
                logger.debug(f"Entry readiness: {entry_rec['entry_recommendation']} (RR: {_rr:.2f})")

            # Issue 5: Preserve exit_strategy/entry_prices/key_levels across signal changes
            if result.get("exit_strategy"):
                # Only keep as previous if the current strategy is valid
                _es = result["exit_strategy"]
                _entry = _es.get("entry_price", 1)
                if (
                    _es.get("probability_pct", 0) >= 30
                    and _es.get("rr_ratio", 0) < 20
                    and _es.get("target_price", 0) / max(_entry, 1) < 5
                ):
                    self._prev_exit_strategy = result["exit_strategy"]
            elif self._prev_exit_strategy:
                result["exit_strategy"] = self._prev_exit_strategy

            if result.get("entry_prices"):
                self._prev_entry_prices = result["entry_prices"]
            elif self._prev_entry_prices:
                result["entry_prices"] = self._prev_entry_prices

            if result.get("key_levels"):
                self._prev_key_levels = result["key_levels"]
            elif self._prev_key_levels:
                result["key_levels"] = self._prev_key_levels

            if top_signal != "NO_SIGNAL":
                logger.info(
                    f"HYBRID SIGNAL {top_signal} | Snipe: {result['total_score']:.1f} | Theta: {theta_score:.1f}"
                )
            else:
                logger.debug(
                    f"No entry | Best Snipe: {result['total_score']:.1f} | Theta: {theta_score:.1f}"
                )

            return result

        except Exception as e:
            logger.error(f"Error in signal generation: {e}")

            import traceback
            logger.debug(traceback.format_exc())
            return {"signal": "ERROR", "error": str(e)}




