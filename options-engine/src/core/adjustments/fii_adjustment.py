"""
FII Adjustment — Institutional futures-positioning modifier.
============================================================
FII index futures net position (₹cr) reflects directional bias.
Options aligned with strong institutional positioning trade at premium.

Return: multiplier (float) around 1.0
"""


class FIIAdjustment:
    """FII futures-net ₹cr bias adjustment."""

    THRESHOLDS = {
        "very_strong": 800,
        "strong": 400,
        "moderate": 100,
    }

    def calculate_adjustment(
        self,
        fii_futures_net: float,  # ₹ crores — positive = long, negative = short
        option_type: str,  # 'CE' or 'PE'
    ) -> dict:
        """
        Args:
            fii_futures_net: FII net index futures position in ₹ crores
            option_type:     'CE' (call) or 'PE' (put)

        Returns dict with multiplier, adjustment_pct, reasoning,
                fii_position, fii_bias, strength.
        """
        fii_bias = (
            "BEARISH" if fii_futures_net < 0 else ("BULLISH" if fii_futures_net > 0 else "NEUTRAL")
        )
        abs_pos = abs(fii_futures_net)
        aligned = self._aligned(option_type, fii_bias)
        multiplier = 1.0
        reasoning = ""

        if abs_pos >= self.THRESHOLDS["very_strong"]:
            if aligned:
                multiplier = round(1 + abs_pos / 10000, 4)  # +8.2% for ₹820cr
                reasoning = f"FII very strong {fii_bias} (₹{abs_pos:.0f}cr) → {option_type} premium elevated"
            else:
                multiplier = round(1 - abs_pos / 15000, 4)
                reasoning = f"FII {fii_bias} (₹{abs_pos:.0f}cr) conflicts with {option_type}"

        elif abs_pos >= self.THRESHOLDS["strong"]:
            if aligned:
                multiplier = round(1 + abs_pos / 15000, 4)  # +4% for ₹600cr
                reasoning = f"FII strong {fii_bias} (₹{abs_pos:.0f}cr) → {option_type} aligned"
            else:
                multiplier = round(1 - abs_pos / 20000, 4)
                reasoning = f"FII {fii_bias} (₹{abs_pos:.0f}cr) weak conflict with {option_type}"

        elif abs_pos >= self.THRESHOLDS["moderate"]:
            if aligned:
                multiplier = round(1 + abs_pos / 20000, 4)  # +1.5% for ₹300cr
                reasoning = (
                    f"FII moderate {fii_bias} (₹{abs_pos:.0f}cr) → slight {option_type} premium"
                )
            else:
                multiplier = 1.0
                reasoning = f"FII moderate {fii_bias} (₹{abs_pos:.0f}cr) — neutral impact"

        else:
            multiplier = 1.0
            reasoning = f"FII neutral (₹{abs_pos:.0f}cr) — no bias"

        # Ensure multiplier never goes below 0.85 (safety clamp)
        multiplier = max(0.85, multiplier)

        return {
            "multiplier": multiplier,
            "adjustment_pct": round((multiplier - 1.0) * 100, 2),
            "reasoning": reasoning,
            "fii_position": fii_futures_net,
            "fii_bias": fii_bias,
            "strength": self._strength(abs_pos),
        }

    # ── helpers ─────────────────────────────────────────────────

    @staticmethod
    def _aligned(option_type: str, bias: str) -> bool:
        return (option_type == "PE" and bias == "BEARISH") or (
            option_type == "CE" and bias == "BULLISH"
        )

    @staticmethod
    def _strength(abs_pos: float) -> str:
        if abs_pos >= 800:
            return "VERY_STRONG"
        if abs_pos >= 400:
            return "STRONG"
        if abs_pos >= 100:
            return "MODERATE"
        return "WEAK"
