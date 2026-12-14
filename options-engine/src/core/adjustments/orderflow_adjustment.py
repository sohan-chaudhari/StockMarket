"""
Order Flow Adjustment — Market depth imbalance modifier.
========================================================
Uses 5-level SmartAPI depth to detect supply/demand pressure.
This is an OPTIONAL input — skipped gracefully if depth is absent.

Return: multiplier (float) around 1.0
"""


class OrderFlowAdjustment:
    """Market-depth order-flow imbalance adjustment."""

    def calculate_adjustment(self, depth_data: dict[str, list[dict]]) -> dict:
        """
        Args:
            depth_data: SmartAPI market depth dict:
                {
                  'buy':  [{'price': x, 'quantity': y, 'orders': z}, ...],  # 5 levels
                  'sell': [{'price': x, 'quantity': y, 'orders': z}, ...]
                }

        Returns dict with multiplier, adjustment_pct, reasoning,
                imbalance_pct, total_bid_qty, total_ask_qty, classification.
        """
        buy_levels = depth_data.get("buy", [])
        sell_levels = depth_data.get("sell", [])

        total_bid = sum(lv.get("quantity", 0) for lv in buy_levels)
        total_ask = sum(lv.get("quantity", 0) for lv in sell_levels)

        if total_bid + total_ask == 0:
            return {
                "multiplier": 1.0,
                "adjustment_pct": 0,
                "reasoning": "No depth data available",
                "imbalance_pct": 0,
                "total_bid_qty": 0,
                "total_ask_qty": 0,
                "classification": "NO_DATA",
            }

        imbalance = (total_bid - total_ask) / (total_bid + total_ask)
        imbalance_pct = imbalance * 100

        if imbalance > 0.25:
            multiplier = 1.03
            reasoning = f"Strong buying pressure ({imbalance_pct:+.1f}% imbalance)"
        elif imbalance > 0.15:
            multiplier = 1.02
            reasoning = f"Moderate buying pressure ({imbalance_pct:+.1f}%)"
        elif imbalance > 0.05:
            multiplier = 1.01
            reasoning = f"Slight buying pressure ({imbalance_pct:+.1f}%)"
        elif imbalance < -0.25:
            multiplier = 0.97
            reasoning = f"Strong selling pressure ({imbalance_pct:+.1f}% imbalance)"
        elif imbalance < -0.15:
            multiplier = 0.98
            reasoning = f"Moderate selling pressure ({imbalance_pct:+.1f}%)"
        elif imbalance < -0.05:
            multiplier = 0.99
            reasoning = f"Slight selling pressure ({imbalance_pct:+.1f}%)"
        else:
            multiplier = 1.0
            reasoning = f"Balanced order flow ({imbalance_pct:+.1f}%)"

        return {
            "multiplier": round(multiplier, 4),
            "adjustment_pct": round((multiplier - 1.0) * 100, 2),
            "reasoning": reasoning,
            "imbalance_pct": round(imbalance_pct, 1),
            "total_bid_qty": total_bid,
            "total_ask_qty": total_ask,
            "classification": self._classify(imbalance),
        }

    @staticmethod
    def _classify(imbalance: float) -> str:
        if imbalance > 0.25:
            return "STRONG_BUY_PRESSURE"
        if imbalance > 0.15:
            return "MODERATE_BUY_PRESSURE"
        if imbalance > 0.05:
            return "SLIGHT_BUY_PRESSURE"
        if imbalance < -0.25:
            return "STRONG_SELL_PRESSURE"
        if imbalance < -0.15:
            return "MODERATE_SELL_PRESSURE"
        if imbalance < -0.05:
            return "SLIGHT_SELL_PRESSURE"
        return "BALANCED"
