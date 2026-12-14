"""
Spread Adjustment — Bid-ask liquidity modifier.
===============================================
Wide spreads signal market-maker uncertainty or low liquidity.
This adds an effective premium to the fair value for entry cost.

Also computes recommended_entry price based on spread width.

Return: multiplier (float) around 1.0
"""


class SpreadAdjustment:
    """Bid-ask spread liquidity adjustment."""

    THRESHOLDS = {
        "very_wide": 8.0,
        "wide": 5.0,
        "normal": 2.0,
    }

    def calculate_adjustment(self, bid: float, ask: float, ltp: float) -> dict:
        """
        Args:
            bid: Best bid price
            ask: Best ask price
            ltp: Last traded price

        Returns dict with multiplier, adjustment_pct, reasoning,
                spread_pct, classification, bid, ask, mid_price,
                recommended_entry.
        """
        mid_price = (bid + ask) / 2
        spread = ask - bid
        spread_pct = (spread / mid_price) * 100 if mid_price > 0 else 0

        if spread_pct >= self.THRESHOLDS["very_wide"]:
            multiplier = 1.03
            reasoning = f"Very wide spread ({spread_pct:.1f}%) = illiquidity premium"
        elif spread_pct >= self.THRESHOLDS["wide"]:
            multiplier = 1.02
            reasoning = f"Wide spread ({spread_pct:.1f}%) = moderate premium"
        elif spread_pct >= self.THRESHOLDS["normal"]:
            multiplier = 1.01
            reasoning = f"Normal spread ({spread_pct:.1f}%)"
        else:
            multiplier = 1.0
            reasoning = f"Tight spread ({spread_pct:.1f}%) = liquid market"

        # Recommended entry adjusts toward ask for wide spreads
        if spread_pct > 5:
            rec = mid_price + spread * 0.20
        elif spread_pct > 2:
            rec = mid_price + spread * 0.10
        else:
            rec = mid_price

        return {
            "multiplier": round(multiplier, 4),
            "adjustment_pct": round((multiplier - 1.0) * 100, 2),
            "reasoning": reasoning,
            "spread_pct": round(spread_pct, 2),
            "spread_classification": self._classify(spread_pct),
            "bid": bid,
            "ask": ask,
            "mid_price": round(mid_price, 2),
            "recommended_entry": round(rec, 2),
        }

    @staticmethod
    def _classify(spread_pct: float) -> str:
        if spread_pct >= 8:
            return "VERY_WIDE"
        if spread_pct >= 5:
            return "WIDE"
        if spread_pct >= 2:
            return "NORMAL"
        return "TIGHT"
