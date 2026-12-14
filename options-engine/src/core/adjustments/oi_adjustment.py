"""
OI Adjustment — Open-Interest concentration & velocity modifier.
================================================================
High OI at a strike signals many sellers → premium compressed.
Rapidly rising OI signals demand building → premium elevated.

Return: multiplier (float) around 1.0
"""


class OIAdjustment:
    """OI-based fair value adjustment."""

    DAMPENING = 0.25  # controls compression strength (ratio^(-DAMPENING))

    def calculate_adjustment(
        self,
        strike_oi: int,
        avg_oi_nearby: float,  # avg OI of ±3 strikes
        oi_change_pct: float,  # % change in last 30 min
        option_type: str,
    ) -> dict:
        """
        Args:
            strike_oi:      Current OI at this specific strike
            avg_oi_nearby:  Average OI of nearby ±3 strikes
            oi_change_pct:  OI % change in last 30 minutes
            option_type:    'CE' or 'PE'

        Returns dict with multiplier, adjustment_pct, reasoning,
                oi_ratio, oi_classification, oi_velocity.
        """
        oi_ratio = (strike_oi / avg_oi_nearby) if avg_oi_nearby > 0 else 1.0
        multiplier = 1.0
        parts = []

        # ── Component 1: OI concentration ───────────────────────
        if oi_ratio > 1.5:
            oi_mult = oi_ratio ** (-self.DAMPENING)
            parts.append(f"High OI ({strike_oi:,} vs avg {avg_oi_nearby:,.0f}) = compression")
        elif oi_ratio < 0.7:
            oi_mult = 1.0 + (1.0 - oi_ratio) * 0.05
            parts.append(
                f"Low OI ({strike_oi:,} vs avg {avg_oi_nearby:,.0f}) = illiquidity premium"
            )
        else:
            oi_mult = oi_ratio ** (-self.DAMPENING)
            parts.append("Normal OI distribution")

        multiplier *= oi_mult

        # ── Component 2: OI velocity ─────────────────────────────
        if abs(oi_change_pct) > 10:
            if oi_change_pct > 0:
                multiplier *= 1.02
                parts.append(f"OI rising {oi_change_pct:+.1f}% — building position")
            else:
                multiplier *= 0.99
                parts.append(f"OI falling {oi_change_pct:+.1f}% — unwinding")

        return {
            "multiplier": round(multiplier, 4),
            "adjustment_pct": round((multiplier - 1.0) * 100, 2),
            "reasoning": " | ".join(parts),
            "oi_ratio": round(oi_ratio, 2),
            "oi_classification": self._classify(oi_ratio),
            "oi_velocity": oi_change_pct,
        }

    @staticmethod
    def _classify(oi_ratio: float) -> str:
        if oi_ratio > 2.0:
            return "VERY_HIGH"
        if oi_ratio > 1.5:
            return "HIGH"
        if oi_ratio > 0.7:
            return "NORMAL"
        return "LOW"
