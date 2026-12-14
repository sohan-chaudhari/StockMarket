"""
Strike Selector Logic
Finds the best option strike based on Delta and Liquidity.
Target Delta range: 0.3 to 0.5 (ATM to slightly OTM).
"""

from ..utils.logger import setup_logger

logger = setup_logger("strike_selector")


class StrikeSelector:
    def __init__(self, target_delta_min: float = 0.5, target_delta_max: float = 0.65):
        self.target_delta_min = target_delta_min
        self.target_delta_max = target_delta_max

    def select_strike(self, option_chain: list[dict], option_type: str) -> dict | None:
        """
        Selects the best strike from the option chain based on delta and volume.

        Args:
            option_chain: List of dictionaries containing greeks and market data for each strike.
            option_type: 'CE' or 'PE'

        Returns:
            Dictionary with strike details or None if no match found.
        """
        try:
            if not option_chain:
                logger.warning("Empty option chain provided")
                return None

            # Filter by option type and delta range
            candidates = []
            for item in option_chain:
                if item.get("optionType") != option_type:
                    continue

                delta = abs(float(item.get("delta", 0)))
                if self.target_delta_min <= delta <= self.target_delta_max:
                    candidates.append(item)

            if not candidates:
                logger.warning(
                    f"No {option_type} strikes found in delta range {self.target_delta_min}-{self.target_delta_max}"
                )
                return None

            # Sort by volume or OI to find most liquid strike
            # If multiple candidates exist, prefer the one closest to middle of target delta (e.g. 0.4)
            # or just the highest volume one.
            selected = sorted(
                candidates, key=lambda x: int(float(x.get("tradeVolume", 0))), reverse=True
            )[0]

            logger.info(
                f"Selected {option_type} strike: {selected.get('strikePrice')} | Delta: {selected.get('delta')} | Vol: {selected.get('tradeVolume')}"
            )
            return selected

        except Exception as e:
            logger.error(f"Error selecting strike: {e}")
            return None

    def get_nearest_expiry(self, instruments: list[dict], script_name: str = "NIFTY") -> str | None:
        """
        Helper to find the nearest weekly expiry date for a given script.
        """
        # This logic will likely move to a common utility or API service
        pass
