"""
Risk Management Logic
Manages active trade exits, trailing stop losses, and profit targets.
"""

from ..utils.logger import setup_logger

logger = setup_logger("risk_manager")


class RiskManager:
    def __init__(self, trailing_sl_pct: float = 20.0, take_profit_pct: float = 50.0):
        self.trailing_sl_pct = trailing_sl_pct
        self.take_profit_pct = take_profit_pct
        self.milestones_reached = set()

    def update_parameters(self, regime: str):
        """Update TP/SL based on market regime."""
        if "TRENDING" in regime:
            # Let winners run more in trending markets
            self.take_profit_pct = 60.0
            self.trailing_sl_pct = 15.0
            logger.info("RiskManager: Set TRENDING parameters (TP: 60%, Trail: 15%)")
        else:
            # Tighter targets for ranging/sideways markets
            self.take_profit_pct = 30.0
            self.trailing_sl_pct = 10.0
            logger.info("RiskManager: Set RANGING parameters (TP: 30%, Trail: 10%)")

    def check_exit(
        self,
        entry_price: float,
        current_price: float,
        max_price_reached: float,
        atr: float = 0.0,
        logical_sl: float = 0.0,  # Phase 3 SMC
        logical_tp: float = float("inf"),  # Phase 3 SMC
        filled_layers: list[dict] | None = None,
        oi_drop_pct: float = 0.0,
    ) -> dict:
        """
        Checks if the trade should be closed based on Elite 3-Tier SL or OI Override.
        """
        try:
            # 0. Priority 1: OI Wall Collapse Override
            if oi_drop_pct < -15:
                return {
                    "exit_signal": True,
                    "reason": f"OI_REVERSAL_SMART_MONEY_EXITING ({oi_drop_pct:.1f}% drop)",
                }

            # 1. SMC Logical TP (Institutional Liquidity Target)
            if logical_tp < float("inf") and current_price >= logical_tp:
                return {
                    "exit_signal": True,
                    "reason": f"SMC Logical TP hit (Target: {logical_tp:.2f})",
                }

            # 2. Elite 3-Tier SL Logic
            if filled_layers:
                elite_sl = self.calculate_elite_sl(
                    filled_layers, logical_sl, current_price, max_price_reached
                )
                if current_price <= elite_sl["level"]:
                    return {
                        "exit_signal": True,
                        "reason": f"ELITE {elite_sl['type']} hit: {elite_sl['reasoning']}",
                    }

                # If we are in Tier 3 (Trailing mode), we might want to check take profit too
                avg_entry = sum(layer["price"] * (layer.get("weight", 0.33)) for layer in filled_layers) / sum(
                    layer.get("weight", 0.33) for layer in filled_layers
                )
                pnl_pct = ((current_price - avg_entry) / avg_entry) * 100
            else:
                # Fallback to standard % based logic for simple trades
                pnl_pct = ((current_price - entry_price) / entry_price) * 100
                if pnl_pct <= -25.0:
                    return {"exit_signal": True, "reason": f"Hard SL hit ({pnl_pct:.2f}%)"}

            # 3. Take Profit (Standard)
            if pnl_pct >= self.take_profit_pct:
                return {"exit_signal": True, "reason": f"Take Profit reached ({pnl_pct:.2f}%)"}

            return {"exit_signal": False, "reason": "Hold"}

        except Exception as e:
            logger.error(f"Error checking exit: {e}")
            return {"exit_signal": False, "reason": "Error"}

    def calculate_elite_sl(self, layers, structure_sl, current_price, max_price_reached) -> dict:
        """
        Implements the 3-Tier institutional stop-loss logic.
        """
        try:
            # Tier 1: Initial Entry (40% filled)
            if len(layers) == 1:
                entry = layers[0]["price"]
                percentage_sl = entry * 0.65  # 35% hard stop
                sl_level = max(structure_sl, percentage_sl)
                return {
                    "level": sl_level,
                    "type": "INITIAL_SL",
                    "reasoning": f"Layer 1: Support {structure_sl:.1f} vs 35% {percentage_sl:.1f}",
                }

            # Tier 2: Pullback Entry (80% filled)
            elif len(layers) == 2:
                l1_entry = layers[0]["price"]
                return {
                    "level": l1_entry,
                    "type": "BREAKEVEN_SL",
                    "reasoning": f"Layer 2 filled. SL moved to Layer 1 entry: {l1_entry:.1f}",
                }

            # Tier 3: Confirmation Entry (100% filled)
            else:
                total_w = sum(layer.get("weight", 1) for layer in layers)
                avg_entry = (
                    sum(layer["price"] * layer.get("weight", 1) for layer in layers) / total_w
                    if total_w > 0
                    else layers[0]["price"]
                )

                # Persistence: If we EVER hit +30%, we stay in trailing mode
                if max_price_reached > avg_entry * 1.3:
                    trail_level = max_price_reached * 0.8
                    return {
                        "level": trail_level,
                        "type": "TRAILING_SL",
                        "reasoning": f"Tier 3: Profit milestone (+30%) hit. Trailing 20% below high ({trail_level:.1f})",
                    }
                else:
                    return {
                        "level": avg_entry,
                        "type": "BREAKEVEN_SL",
                        "reasoning": f"Tier 3: Holding breakeven at avg {avg_entry:.1f}",
                    }
        except Exception as e:
            logger.error(f"Error in calculate_elite_sl: {e}")
            return {"level": 0, "type": "ERROR", "reasoning": str(e)}
