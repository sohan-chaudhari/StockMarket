"""
Position Sizing Logic
Calculates the number of lots to trade based on account risk and capital.
"""

import math

from ..utils.logger import setup_logger

logger = setup_logger("position_sizer")


class PositionSizer:
    def __init__(
        self, capital: float = 100000.0, risk_per_trade_pct: float = 2.0, lot_size: int = 25
    ):
        self.capital = capital
        self.risk_per_trade_pct = risk_per_trade_pct
        self.lot_size = lot_size

    def calculate_lots(self, entry_price: float, sl_price: float = 0.0) -> int:
        """
        Calculates the number of lots to trade.

        Args:
            entry_price: The premium at which the option is bought.
            sl_price: The stop loss premium. If 0, assumes 100% risk of premium.

        Returns:
            Number of lots (integer).
        """
        try:
            # Absolute risk in currency
            risk_amount = self.capital * (self.risk_per_trade_pct / 100)

            # Risk per contract
            if sl_price > 0 and sl_price < entry_price:
                risk_per_contract = entry_price - sl_price
            else:
                # Default to full premium risk if SL not provided or invalid
                risk_per_contract = entry_price

            if risk_per_contract <= 0:
                logger.warning("Risk per contract is zero or negative. Check SL.")
                return 0

            # Total quantity allowed
            total_qty = risk_amount / risk_per_contract

            # Convert to lots
            lots = math.floor(total_qty / self.lot_size)

            # Minimum 0 lots, enforce at least 1 if capital allows and risk is small?
            # Better to be conservative.

            logger.info(
                f"Risk Amount: {risk_amount} | Risk/Contract: {risk_per_contract} | Calculated Lots: {lots}"
            )
            return max(0, lots)

        except Exception as e:
            logger.error(f"Error calculating lots: {e}")
            return 0

    def update_capital(self, new_capital: float):
        self.capital = new_capital
        logger.info(f"Capital updated to: {self.capital}")
