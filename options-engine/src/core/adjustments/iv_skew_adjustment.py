"""
IV Skew Adjustment — Implied Volatility richness + moneyness smile.
===================================================================
Two components:
  1. IV percentile: current IV vs 252-day average (rich or cheap)
  2. Moneyness skew: OTM options traded richer than BS predicts (fear premium)

Return: multiplier (float) around 1.0
"""


class IVSkewAdjustment:
    """IV richness and volatility-smile adjustment."""

    def calculate_adjustment(
        self,
        current_iv: float,  # Current IV at strike (%)
        historical_iv_avg: float,  # 252-day average IV (%)
        strike: float,
        spot: float,
        option_type: str,
    ) -> dict:
        """
        Args:
            current_iv:        IV at this strike in % (e.g. 22.5)
            historical_iv_avg: 252-day average IV in % (e.g. 20.0)
            strike:            Strike price
            spot:              Current spot/futures price
            option_type:       'CE' or 'PE'

        Returns dict with multiplier, adjustment_pct, reasoning,
                iv_ratio, iv_percentile, moneyness, iv_classification.
        """
        iv_ratio = (current_iv / historical_iv_avg) if historical_iv_avg > 0 else 1.0
        parts = []
        multiplier = 1.0

        # ── Component 1: IV percentile (rich / cheap) ────────────
        if iv_ratio > 1.20:
            iv_mult = 0.95
            parts.append(
                f"IV very elevated ({current_iv:.1f}% vs avg {historical_iv_avg:.1f}%) = rich premium"
            )
        elif iv_ratio > 1.10:
            iv_mult = 0.975
            parts.append(
                f"IV elevated ({current_iv:.1f}% vs avg {historical_iv_avg:.1f}%) = moderate richness"
            )
        elif iv_ratio < 0.85:
            iv_mult = 1.03
            parts.append(
                f"IV depressed ({current_iv:.1f}% vs avg {historical_iv_avg:.1f}%) = cheap premium"
            )
        elif iv_ratio < 0.90:
            iv_mult = 1.015
            parts.append(f"IV slightly low ({current_iv:.1f}% vs avg {historical_iv_avg:.1f}%)")
        else:
            iv_mult = 1.0
            parts.append(f"IV normal ({current_iv:.1f}% vs avg {historical_iv_avg:.1f}%)")

        multiplier *= iv_mult

        # ── Component 2: Moneyness skew (volatility smile) ───────
        moneyness = (spot - strike) if option_type == "PE" else (strike - spot)
        # Negative moneyness = OTM for the relevant direction

        if moneyness < -200:
            smile_mult = 1.12 if option_type == "PE" else 1.06
            parts.append(f"Deep OTM skew ({'+12%' if option_type == 'PE' else '+6%'})")
        elif moneyness < -100:
            smile_mult = 1.06 if option_type == "PE" else 1.03
            parts.append(f"OTM skew ({'+6%' if option_type == 'PE' else '+3%'})")
        else:
            smile_mult = 1.0
            parts.append("ATM/ITM — no skew adj")

        multiplier *= smile_mult
        iv_percentile = (
            ((current_iv - historical_iv_avg) / historical_iv_avg) * 100
            if historical_iv_avg > 0
            else 0
        )

        return {
            "multiplier": round(multiplier, 4),
            "adjustment_pct": round((multiplier - 1.0) * 100, 2),
            "reasoning": " | ".join(parts),
            "iv_ratio": round(iv_ratio, 2),
            "iv_percentile": round(iv_percentile, 1),
            "moneyness": round(moneyness, 0),
            "iv_classification": self._classify(iv_ratio),
        }

    @staticmethod
    def _classify(iv_ratio: float) -> str:
        if iv_ratio > 1.20:
            return "VERY_RICH"
        if iv_ratio > 1.10:
            return "RICH"
        if iv_ratio < 0.85:
            return "VERY_CHEAP"
        if iv_ratio < 0.90:
            return "CHEAP"
        return "FAIR"
