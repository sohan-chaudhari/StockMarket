"""
Intraday Volatility Bands Calculator.

Calculates expected price range for next 1 hour using:
1. Realized volatility (10-period log returns)
2. VWAP (Volume Weighted Average Price)
3. Bollinger squeeze (volatility contraction signal)

Purpose: Identify optimal entry points (band extremes) via mean reversion.
Returns entry price suggestions when price reaches band extremes.
"""

import numpy as np
import pandas as pd


class IntradayVolatilityBands:
    """
    Calculate hourly volatility bands for entry timing optimization.

    Logic:
    - Upper band = Mean reversion SHORT opportunity (price bounces down)
    - Lower band = Mean reversion LONG opportunity (price bounces up)
    - Bands contract during low vol (Bollinger squeeze = breakout imminent)
    - Suggests entry when price reaches band extremes (opposite direction)
    """

    def __init__(self):
        self.lookback_candles = 20  # For Bollinger Band calculation
        self.squeeze_threshold = 0.5  # Band width % threshold for squeeze detection
        self.atm_threshold = 0.02  # 2% threshold for "at upper/lower" detection

    def calculate_bands(
        self, current_price: float, candle_data: pd.DataFrame, direction: str
    ) -> dict:
        """
        Calculate intraday volatility bands for next 1 hour.

        Args:
            current_price: Current spot/futures price (rupees)
            candle_data: DataFrame with columns ['close', 'volume', 'high', 'low']
                         Should have at least 20 candles (5-min or 1-min)
            direction: 'BULLISH' or 'BEARISH' (from signal generator)

        Returns:
            {
                'upper_band': int,  # Upper band (rounded to 0 decimals)
                'lower_band': int,  # Lower band (rounded)
                'vwap': float,      # Volume-weighted average price
                'current_position': str,  # 'AT_UPPER', 'AT_LOWER', or 'NEUTRAL'
                'suggested_entry': int,   # Entry price suggestion
                'reasoning': str,    # Detailed reasoning for suggestion
                'band_width_pct': float,  # Band width as % of rolling mean
                'squeeze_detected': bool, # True if bands very tight (<0.5%)
                'hourly_vol_pct': float,  # Hourly volatility %
                'bollinger_upper': int,   # Bollinger upper band (2 std dev)
                'bollinger_lower': int,   # Bollinger lower band
            }
        """

        if candle_data.empty:
            return {
                "upper_band": current_price * 1.02,
                "lower_band": current_price * 0.98,
                "current": current_price,
                "vwap": current_price,
                "squeeze_detected": False,
                "current_position": "NEUTRAL",
                "suggested_entry": int(current_price),
                "reasoning": "Insufficient data for volatility bands",
                "band_width_pct": 0,
                "hourly_vol_pct": 0,
            }

        # ═══════════════════════════════════════════════════════
        # STEP 1: Calculate VWAP (Volume Weighted Average Price)
        # ═══════════════════════════════════════════════════════

        if candle_data["volume"].sum() == 0:
            vwap = current_price
        else:
            vwap = (candle_data["close"] * candle_data["volume"]).sum() / candle_data[
                "volume"
            ].sum()

        # ═══════════════════════════════════════════════════════
        # STEP 2: Calculate Realized Volatility (log returns based)
        # ═══════════════════════════════════════════════════════

        # Log returns (percent change)
        log_returns = np.log(candle_data["close"] / candle_data["close"].shift(1))

        # Standard deviation of returns (realized vol)
        realized_vol_raw = log_returns.std()

        # Annualize (252 trading days * 78 5-min candles per day = 19656 candles/year)
        realized_vol_annual = realized_vol_raw * np.sqrt(252 * 78)

        # Convert to hourly (78 5-min candles = 1 trading day, 1 hour = ~12 candles)
        hourly_vol_pct = realized_vol_annual / np.sqrt(78)

        # Cap extreme volatility to avoid unrealistic bands
        hourly_vol_pct = min(max(hourly_vol_pct, 0.005), 0.15)  # 0.5% to 15%

        # ═══════════════════════════════════════════════════════
        # STEP 3: Calculate Bollinger Bands (20-period, 2 std dev)
        # ═══════════════════════════════════════════════════════

        if len(candle_data) >= self.lookback_candles:
            rolling_mean = (
                candle_data["close"].rolling(window=self.lookback_candles).mean().iloc[-1]
            )
            rolling_std = candle_data["close"].rolling(window=self.lookback_candles).std().iloc[-1]

            bollinger_upper = rolling_mean + (2 * rolling_std)
            bollinger_lower = rolling_mean - (2 * rolling_std)

            # Band width (as % of price)
            band_width_pct = ((bollinger_upper - bollinger_lower) / rolling_mean) * 100
        else:
            rolling_mean = candle_data["close"].mean()
            rolling_std = candle_data["close"].std()
            bollinger_upper = rolling_mean + (2 * rolling_std)
            bollinger_lower = rolling_mean - (2 * rolling_std)
            band_width_pct = ((bollinger_upper - bollinger_lower) / rolling_mean) * 100

        # ═══════════════════════════════════════════════════════
        # STEP 4: Combine VWAP + Realized Vol for Hourly Bands
        # ═══════════════════════════════════════════════════════

        # Hourly expected range around VWAP
        hourly_range = current_price * hourly_vol_pct

        upper_band = vwap + hourly_range
        lower_band = vwap - hourly_range

        # ═══════════════════════════════════════════════════════
        # STEP 5: Detect Bollinger Squeeze
        # ═══════════════════════════════════════════════════════

        squeeze_detected = band_width_pct < self.squeeze_threshold

        # ═══════════════════════════════════════════════════════
        # STEP 6: Determine Current Position Relative to Bands
        # ═══════════════════════════════════════════════════════

        upper_threshold = upper_band * (1 - self.atm_threshold)
        lower_threshold = lower_band * (1 + self.atm_threshold)

        if current_price >= upper_threshold:
            current_position = "AT_UPPER"
        elif current_price <= lower_threshold:
            current_position = "AT_LOWER"
        else:
            current_position = "NEUTRAL"

        # ═══════════════════════════════════════════════════════
        # STEP 7: Suggest Entry Based on Mean Reversion Logic
        # ═══════════════════════════════════════════════════════

        suggested_entry = None
        reasoning = ""

        if direction == "BEARISH":
            # For bearish signals, optimal SHORT entry is at upper band (mean reversion)
            if current_position == "AT_UPPER":
                suggested_entry = int(current_price)
                reasoning = f"Price at upper band (₹{int(upper_band)}) — IDEAL SHORT entry (mean reversion from extremes)"
            else:
                suggested_entry = int(upper_band)
                reason_dist = int(upper_band - current_price)
                reasoning = f"Wait for price to reach upper band (₹{int(upper_band)}, +{reason_dist} pts) for optimal SHORT entry"

        elif direction == "BULLISH":
            # For bullish signals, optimal LONG entry is at lower band (mean reversion)
            if current_position == "AT_LOWER":
                suggested_entry = int(current_price)
                reasoning = f"Price at lower band (₹{int(lower_band)}) — IDEAL LONG entry (mean reversion from extremes)"
            else:
                suggested_entry = int(lower_band)
                reason_dist = int(current_price - lower_band)
                reasoning = f"Wait for price to dip to lower band (₹{int(lower_band)}, -{reason_dist} pts) for optimal LONG entry"

        # Special case: Bollinger squeeze detected
        if squeeze_detected:
            reasoning += f" ⚠️ Bollinger squeeze detected ({band_width_pct:.2f}% band width) — BREAKOUT imminent!"

        # ═══════════════════════════════════════════════════════
        # RETURN RESULT
        # ═══════════════════════════════════════════════════════

        return {
            "upper_band": int(round(upper_band, 0)),
            "lower_band": int(round(lower_band, 0)),
            "vwap": round(vwap, 1),
            "current_position": current_position,
            "suggested_entry": suggested_entry,
            "reasoning": reasoning,
            "band_width_pct": round(band_width_pct, 2),
            "squeeze_detected": squeeze_detected,
            "hourly_vol_pct": round(hourly_vol_pct * 100, 2),
            "bollinger_upper": int(round(bollinger_upper, 0)),
            "bollinger_lower": int(round(bollinger_lower, 0)),
        }
