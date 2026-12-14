"""
Trend Momentum Calculator
Tracks ADX acceleration/deceleration to identify trend momentum changes
"""

# Handle imports
try:
    from ..utils.logger import setup_logger
except ImportError:
    from utils.logger import setup_logger

logger = setup_logger("trend_momentum")


class TrendMomentumCalculator:
    """
    Calculates trend momentum by comparing ADX across last 5 candles.
    Detects ACCELERATING, STABLE, or DECELERATING trends.
    """

    def __init__(self, lookback_candles: int = 5):
        self.lookback_candles = lookback_candles
        self.adx_history = []  # Keep last 5 ADX values

    def update_history(self, current_adx: float) -> None:
        """Update ADX history, keep only last N candles"""
        self.adx_history.append(current_adx)
        if len(self.adx_history) > self.lookback_candles:
            self.adx_history.pop(0)

    def calculate_momentum(
        self, current_adx: float, adx_history: list[float] | None = None
    ) -> dict:
        """
        Calculate momentum from ADX values.
        Auto-tracks ADX history: appends current_adx to rolling window.

        Returns:
        {
            "direction": "ACCELERATING" | "STABLE" | "DECELERATING" | "BUILDING",
            "momentum_pct": float,  # % change from oldest to newest
            "last_5_candles": [list of ADX values],
            "interpretation": str,
            "confidence": str  # HIGH / MEDIUM / LOW
        }
        """
        try:
            # Auto-track: append current ADX to rolling history
            self.adx_history.append(current_adx)
            if len(self.adx_history) > self.lookback_candles:
                self.adx_history.pop(0)

            # Use provided history or internal history
            if adx_history is None:
                adx_history = self.adx_history

            # If only 1 data point, return BUILDING (not "Insufficient data")
            if len(adx_history) < 2:
                return {
                    "direction": "BUILDING",
                    "momentum_pct": 100.0,
                    "last_5_candles": adx_history,
                    "interpretation": f"Trend forming (ADX={current_adx:.1f}). Need more candles to establish momentum.",
                    "confidence": "LOW",
                }

            # Calculate % change from oldest to newest
            oldest_adx = adx_history[0]
            newest_adx = adx_history[-1]

            # Avoid division by zero
            if oldest_adx == 0:
                momentum_pct = 0.0
            else:
                momentum_pct = ((newest_adx - oldest_adx) / oldest_adx) * 100

            # Classify direction
            # Thresholds: ±10% is the change threshold
            if momentum_pct > 10:
                direction = "ACCELERATING"
                confidence = "HIGH" if momentum_pct > 20 else "MEDIUM"
            elif momentum_pct < -10:
                direction = "DECELERATING"
                confidence = "HIGH" if momentum_pct < -20 else "MEDIUM"
            else:
                direction = "STABLE"
                confidence = "HIGH" if abs(momentum_pct) < 5 else "MEDIUM"

            # Build interpretation
            if direction == "ACCELERATING":
                interpretation = f"Conviction rising (ADX {oldest_adx:.1f} → {newest_adx:.1f}). Strength increasing ↗️"
            elif direction == "DECELERATING":
                interpretation = f"Conviction fading (ADX {oldest_adx:.1f} → {newest_adx:.1f}). Strength decreasing ↘️"
            else:
                interpretation = (
                    f"Trend stable (ADX oscillating around {newest_adx:.1f}). No clear acceleration"
                )

            return {
                "direction": direction,
                "momentum_pct": round(momentum_pct, 1),
                "last_5_candles": [round(x, 1) for x in adx_history],
                "interpretation": interpretation,
                "confidence": confidence,
            }

        except Exception as e:
            logger.error(f"Error calculating trend momentum: {e}")
            return {
                "direction": "STABLE",
                "momentum_pct": 0.0,
                "last_5_candles": [],
                "interpretation": f"Error: {str(e)}",
                "confidence": "LOW",
            }

    def classify_by_adx(self, adx_15m: float) -> dict[str, str]:
        """
        Classify trend strength classification.
        Returns trend name and change potential.
        """
        if adx_15m > 45:
            return {
                "level": "VERY_SHARP",
                "change_potential": "CLIMAX RISK - may reverse",
                "emoji": "⚠️",
            }
        elif adx_15m > 30:
            return {
                "level": "SHARP",
                "change_potential": "Strong - may accelerate further",
                "emoji": "📈",
            }
        elif adx_15m > 22:
            return {
                "level": "MODERATE",
                "change_potential": "Building - can still accelerate",
                "emoji": "↗️",
            }
        elif adx_15m > 18:
            return {
                "level": "WEAK",
                "change_potential": "Forming - needs confirmation",
                "emoji": "🔄",
            }
        else:
            return {"level": "NONE", "change_potential": "No trend - range-bound", "emoji": "↔️"}
