"""
Market Regime Detection Module
Classifies market state (Trending/Ranging) using ADX and VIX.
"""

import numpy as np
import pandas as pd

from ..utils.logger import setup_logger

logger = setup_logger("market_regime")


class MarketRegimeDetector:
    def __init__(self, adx_period: int = 14, adx_threshold: int = 25):
        self.adx_period = adx_period
        self.adx_threshold = adx_threshold

        # HYBRID ADX SETTINGS (Phase: Trend Capture Optimization)
        self.adx_15m_period = 7  # Fast 15m detection (vs old 14)
        self.adx_5m_period = 5  # Ultra-fast 5m confirmation
        self.adx_15m_threshold = 18  # Lower threshold for weak trend capture
        self.adx_5m_threshold = (
            16  # 5m confirmation threshold (more lenient for single confirmation)
        )

        # HYSTERESIS SETTINGS (Phase 1-2: Prevent ADX Boundary Oscillation)
        # Prevents signal flipping when ADX oscillates around threshold
        self.last_trend_strength = None
        self.hysteresis_margin = 2.0  # ADX points (e.g., 45±2 = safe zone)
        self.trend_switch_count = 0
        self.require_consecutive_confirms = (
            2  # Require 2 identical classifications before accepting switch
        )

        # E4: Choppy market detection — track regime direction flips
        self.direction_change_times = []  # timestamps of direction changes

    def _calculate_adx(self, df: pd.DataFrame, period: int = None) -> pd.DataFrame:
        """Manual ADX calculation using Wilder's Smoothing with configurable period"""
        if period is None:
            period = self.adx_period

        high = df["high"]
        low = df["low"]
        close = df["close"]

        # 1. Calculate TR
        current_high = high
        current_low = low
        prev_close = close.shift(1)

        tr1 = current_high - current_low
        tr2 = abs(current_high - prev_close)
        tr3 = abs(current_low - prev_close)

        tr = pd.concat([tr1, tr2, tr3], axis=1).max(axis=1)
        tr = tr.fillna(0)

        # 2. Calculate Directional Movement
        up_move = high - high.shift(1)
        down_move = low.shift(1) - low
        up_move = up_move.fillna(0)
        down_move = down_move.fillna(0)

        plus_dm = np.where((up_move > down_move) & (up_move > 0), up_move, 0.0)
        minus_dm = np.where((down_move > up_move) & (down_move > 0), down_move, 0.0)

        plus_dm = pd.Series(plus_dm, index=df.index)
        minus_dm = pd.Series(minus_dm, index=df.index)

        # 3. Smooth TR, +DM, -DM (Wilder's Smoothing)
        # First value is simple SMA, subsequent are smoothed
        alpha = 1 / period

        tr_smooth = tr.ewm(alpha=alpha, adjust=False).mean()
        plus_dm_smooth = plus_dm.ewm(alpha=alpha, adjust=False).mean()
        minus_dm_smooth = minus_dm.ewm(alpha=alpha, adjust=False).mean()

        # 4. Calculate DI
        plus_di = 100 * (plus_dm_smooth / tr_smooth)
        minus_di = 100 * (minus_dm_smooth / tr_smooth)

        # 5. Calculate DX and ADX
        sum_di = plus_di + minus_di
        dx = 100 * abs(plus_di - minus_di) / sum_di.replace(0, np.nan)
        dx = dx.fillna(0)

        adx = dx.ewm(alpha=alpha, adjust=False).mean()

        return pd.DataFrame(
            {"ADX": adx, "PLUS_DI": plus_di, "MINUS_DI": minus_di, "ATR": tr_smooth}, index=df.index
        )

    def _calculate_adx_original(self, df: pd.DataFrame) -> pd.DataFrame:
        """Original ADX calculation (kept for backward compatibility)"""
        high = df["high"]
        low = df["low"]
        close = df["close"]

        # 1. Calculate TR
        current_high = high
        current_low = low
        prev_close = close.shift(1)

        tr1 = current_high - current_low
        tr2 = abs(current_high - prev_close)
        tr3 = abs(current_low - prev_close)

        tr = pd.concat([tr1, tr2, tr3], axis=1).max(axis=1)
        tr = tr.fillna(0)

        # 2. Calculate Directional Movement
        up_move = high - high.shift(1)
        down_move = low.shift(1) - low
        up_move = up_move.fillna(0)
        down_move = down_move.fillna(0)

        plus_dm = np.where((up_move > down_move) & (up_move > 0), up_move, 0.0)
        minus_dm = np.where((down_move > up_move) & (down_move > 0), down_move, 0.0)

        plus_dm = pd.Series(plus_dm, index=df.index)
        minus_dm = pd.Series(minus_dm, index=df.index)

        # 3. Smooth TR, +DM, -DM (Wilder's Smoothing)
        # First value is simple SMA, subsequent are smoothed
        alpha = 1 / self.adx_period

        tr_smooth = tr.ewm(alpha=alpha, adjust=False).mean()
        plus_dm_smooth = plus_dm.ewm(alpha=alpha, adjust=False).mean()
        minus_dm_smooth = minus_dm.ewm(alpha=alpha, adjust=False).mean()

        # 4. Calculate DI
        plus_di = 100 * (plus_dm_smooth / tr_smooth)
        minus_di = 100 * (minus_dm_smooth / tr_smooth)

        # 5. Calculate DX and ADX
        sum_di = plus_di + minus_di
        dx = 100 * abs(plus_di - minus_di) / sum_di.replace(0, np.nan)
        dx = dx.fillna(0)

        adx = dx.ewm(alpha=alpha, adjust=False).mean()

        return pd.DataFrame(
            {"ADX": adx, "PLUS_DI": plus_di, "MINUS_DI": minus_di, "ATR": tr_smooth}, index=df.index
        )

    def detect_regime(self, df: pd.DataFrame, timeframe_label: str = "") -> dict[str, str]:
        """
        Detects current market regime using HYBRID ADX (Phase: Trend Capture Optimization)

        NEW LOGIC:
        - For PRIMARY (15m): Use ADX(7,7) with threshold 20
        - For CONFIRMATION (5m): Use ADX(5,5) with threshold 18
        - Both must agree for STRONG signal

        Returns trend strength in addition to direction for trade-type decision
        """
        try:
            # Validate input dataframe
            required_cols = ["high", "low", "close"]
            if not all(col in df.columns for col in required_cols):
                logger.error(f"Missing required columns: {required_cols}")
                return {"regime": "ERROR", "strength": "NONE", "adx_15m": 0, "adx_5m": 0}

            min_bars = max(self.adx_15m_period, self.adx_5m_period) + 2
            if len(df) < min_bars:
                logger.warning(f"Insufficient data: {len(df)} rows (need > {min_bars})")
                return {"regime": "UNKNOWN", "strength": "NONE", "adx_15m": 0, "adx_5m": 0}

            # HYBRID: Calculate both 15m and 5m ADX values
            adx_data_15m = self._calculate_adx(df, period=self.adx_15m_period)
            adx_data_5m = self._calculate_adx(df, period=self.adx_5m_period)

            # Get latest values
            adx_15m = float(adx_data_15m["ADX"].iloc[-1])
            plus_di_15m = float(adx_data_15m["PLUS_DI"].iloc[-1])
            minus_di_15m = float(adx_data_15m["MINUS_DI"].iloc[-1])
            atr_15m = float(adx_data_15m["ATR"].iloc[-1])

            adx_5m = float(adx_data_5m["ADX"].iloc[-1])
            plus_di_5m = float(adx_data_5m["PLUS_DI"].iloc[-1])
            minus_di_5m = float(adx_data_5m["MINUS_DI"].iloc[-1])

            # Guard against NaN propagation
            if any(np.isnan(v) for v in (adx_15m, plus_di_15m, minus_di_15m, adx_5m, plus_di_5m, minus_di_5m)):
                return {"regime": "RANGING", "trend_strength": "NONE", "confidence": 0, "adx_15m": 0, "adx_5m": 0, "atr_value": 0, "details": {}}

            # HYBRID LOGIC: Determine regime and strength
            regime = "RANGING"
            trend_strength = "NONE"
            confidence = 0

            # Check if BOTH timeframes confirm trend
            is_15m_trending = adx_15m >= self.adx_15m_threshold
            is_5m_trending = adx_5m >= self.adx_5m_threshold

            if is_15m_trending and is_5m_trending:
                # DUAL CONFIRMATION = Strong signal
                confidence = 95
                if plus_di_15m > minus_di_15m:
                    regime = "TRENDING_BULLISH"
                    trend_strength = "SHARP" if adx_15m > 26 else "MODERATE"
                else:
                    regime = "TRENDING_BEARISH"
                    trend_strength = "SHARP" if adx_15m > 26 else "MODERATE"

            elif is_15m_trending or is_5m_trending:
                # SINGLE CONFIRMATION = Forming trend
                confidence = 60
                if plus_di_15m > minus_di_15m or plus_di_5m > minus_di_5m:
                    regime = "TRENDING_BULLISH"
                    trend_strength = "WEAK"
                else:
                    regime = "TRENDING_BEARISH"
                    trend_strength = "WEAK"

            else:
                # NO CONFIRMATION = Ranging
                confidence = 0
                trend_strength = "NONE"
                regime = "RANGING"

            # Additional strength classification based on ADX values (REFINED THRESHOLDS)
            if adx_15m > 45:
                trend_strength = "VERY_SHARP"  # Parabolic/climax moves
            elif adx_15m > 30:
                trend_strength = "SHARP"  # Strong directional moves
            elif adx_15m > 22:
                trend_strength = "MODERATE"  # Normal trend (theta flexible)
            elif adx_15m > 18 and trend_strength != "NONE":
                trend_strength = "WEAK"  # Weak but real trend
            elif trend_strength == "NONE":
                pass  # Keep NONE for ranging
            else:
                trend_strength = "NONE"  # Default ranging

            # ★ NEW: HYSTERESIS ANTI-OSCILLATION (Phase 1-2)
            # Prevents signal flipping when ADX oscillates around thresholds
            # Only accept trend strength change if sufficiently confident
            if self.last_trend_strength and trend_strength != self.last_trend_strength:
                # Calculate if we're in a danger zone (near threshold)
                is_near_very_sharp_boundary = 43.0 <= adx_15m <= 47.0  # ±2 of 45
                is_near_sharp_boundary = 28.0 <= adx_15m <= 32.0  # ±2 of 30
                is_near_moderate_boundary = 20.0 <= adx_15m <= 24.0  # ±2 of 22

                if (
                    is_near_very_sharp_boundary
                    or is_near_sharp_boundary
                    or is_near_moderate_boundary
                ):
                    # In danger zone: increment counter but don't switch yet
                    self.trend_switch_count += 1
                    if self.trend_switch_count < self.require_consecutive_confirms:
                        # Not yet ready, keep previous
                        logger.debug(
                            f"🔄 Trend switch candidate: {self.last_trend_strength} → {trend_strength} "
                            f"(ADX={adx_15m:.1f}, near boundary). Confirmation: {self.trend_switch_count}/{self.require_consecutive_confirms}"
                        )
                        trend_strength = self.last_trend_strength  # Keep previous
                    else:
                        # Got enough confirmations, allow switch
                        logger.info(
                            f"✅ Trend confirmed after {self.trend_switch_count} attempts: "
                            f"{self.last_trend_strength} → {trend_strength} (ADX={adx_15m:.1f})"
                        )
                        self.trend_switch_count = 0  # Reset counter
                else:
                    # Safe zone (far from boundary): Accept switch immediately
                    self.trend_switch_count = 0
            else:
                # No change, reset counter
                self.trend_switch_count = 0

            self.last_trend_strength = trend_strength

            # E4: Track regime direction flips for choppy market detection
            if hasattr(self, "direction_change_times"):
                _now = pd.Timestamp.now()
                if not hasattr(self, "_last_direction"):
                    self._last_direction = regime
                elif regime != self._last_direction and regime != "RANGING":
                    self.direction_change_times.append(_now)
                    self._last_direction = regime
                    # Prune entries older than 30 minutes
                    self.direction_change_times = [
                        t for t in self.direction_change_times if (_now - t).total_seconds() < 1800
                    ]

            tf_prefix = f" [{timeframe_label}]" if timeframe_label else ""
            logger.info(
                f"Market Regime{tf_prefix}: {regime} | Strength: {trend_strength} | "
                f"ADX(15m)={adx_15m:.1f} ADX(5m)={adx_5m:.1f} | Confidence: {confidence}%"
            )

            return {
                "regime": regime,
                "adx_15m": round(adx_15m, 2),
                "adx_5m": round(adx_5m, 2),
                "trend_strength": trend_strength,  # NEW: Used for trade-type decision
                "plus_di_15m": round(plus_di_15m, 2),
                "minus_di_15m": round(minus_di_15m, 2),
                "plus_di_5m": round(plus_di_5m, 2),
                "minus_di_5m": round(minus_di_5m, 2),
                "atr_value": round(atr_15m, 2),
                "confidence": confidence,
                "is_confirmed": is_15m_trending and is_5m_trending,
                "chop_count": len(self.direction_change_times)
                if hasattr(self, "direction_change_times")
                else 0,
                "timestamp": str(df.index[-1]) if not df.index.empty else "N/A",
            }

        except Exception as e:
            logger.error(f"Error detecting market regime: {e}")
            import traceback

            logger.debug(traceback.format_exc())
            return {"regime": "ERROR", "strength": "NONE", "adx_15m": 0, "adx_5m": 0}
