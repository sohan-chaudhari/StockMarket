"""
Momentum Adjustment — ADX-based premium modifier.
==================================================
Strong trending markets (ADX > 25) create directional demand;
options aligned with the trend trade at a premium.

Return: multiplier (float) around 1.0 (e.g. 1.08 = +8%)
"""


class MomentumAdjustment:
    """ADX-driven fair value adjustment (±2–8%)."""

    THRESHOLDS = {
        "very_strong": 40,
        "strong": 25,
        "ranging": 20,
    }

    def calculate_adjustment(
        self,
        adx: float,
        option_type: str,
        trend_direction: str,  # 'UP', 'DOWN', 'NEUTRAL'
    ) -> dict:
        """
        Args:
            adx:             Current ADX value (0-100)
            option_type:     'CE' or 'PE'
            trend_direction: 'UP', 'DOWN', or 'NEUTRAL'

        Returns dict with multiplier, adjustment_pct, reasoning,
                adx_value, trend_classification.
        """
        multiplier = 1.0
        reasoning = ""
        aligned = self._aligned(option_type, trend_direction)

        if adx >= self.THRESHOLDS["very_strong"]:
            if aligned:
                multiplier = 1.08
                reasoning = f"Very strong trend (ADX {adx:.1f}) aligned with {option_type}"
            else:
                multiplier = 0.96
                reasoning = f"Very strong trend (ADX {adx:.1f}) AGAINST {option_type}"

        elif adx >= self.THRESHOLDS["strong"]:
            if aligned:
                multiplier = 1.05
                reasoning = f"Strong trend (ADX {adx:.1f}) aligned with {option_type}"
            else:
                multiplier = 0.98
                reasoning = f"Strong trend (ADX {adx:.1f}) against {option_type}"

        else:
            multiplier = 1.0
            reasoning = f"Ranging market (ADX {adx:.1f}) — no momentum premium"

        return {
            "multiplier": multiplier,
            "adjustment_pct": round((multiplier - 1.0) * 100, 2),
            "reasoning": reasoning,
            "adx_value": adx,
            "trend_classification": self._classify(adx),
        }

    # ── helpers ─────────────────────────────────────────────────

    @staticmethod
    def _aligned(option_type: str, trend: str) -> bool:
        return (option_type == "PE" and trend == "DOWN") or (option_type == "CE" and trend == "UP")

    @staticmethod
    def _classify(adx: float) -> str:
        if adx >= 40:
            return "VERY_STRONG_TREND"
        if adx >= 25:
            return "STRONG_TREND"
        if adx >= 20:
            return "WEAK_TREND"
        return "RANGING"
