"""
IV Rank Service
Calculates Implied Volatility (IV) Rank and Percentile.
Requires historical IV data (approx 1 year preferred, but works with available data).
"""

import pandas as pd

from ..utils.logger import setup_logger

logger = setup_logger("iv_rank")


class IVRankService:
    def __init__(self, period_days: int = 252):
        self.period_days = period_days  # Trading days in a year

    def calculate_rank(self, current_iv: float, historical_iv_series) -> dict[str, float]:
        """
        Calculates IV Rank and IV Percentile
        """
        try:
            import numpy as np

            # Robustness: Handle if historical_iv_series is a DataFrame, List, Dict, or numpy array
            if isinstance(historical_iv_series, pd.DataFrame):
                historical_iv_series = historical_iv_series["close"]
            elif isinstance(historical_iv_series, np.ndarray):
                historical_iv_series = pd.Series(historical_iv_series)
            elif isinstance(historical_iv_series, list):
                historical_iv_series = pd.Series(historical_iv_series)
            elif isinstance(historical_iv_series, dict):
                # If they pass a dict, try to find values
                historical_iv_series = pd.Series(list(historical_iv_series.values()))

            if historical_iv_series is None or (
                isinstance(historical_iv_series, (pd.Series, pd.DataFrame))
                and historical_iv_series.empty
            ):
                logger.warning("No historical IV data provided for rank calculation")
                return self._empty_result(current_iv)

            # Filter for lookback period
            data = historical_iv_series.tail(self.period_days)

            min_iv = data.min()
            max_iv = data.max()

            if min_iv == max_iv:
                logger.warning("Min IV equals Max IV (flat data)")
                return self._empty_result(current_iv)

            # IV Rank Formula: (Current - Min) / (Max - Min) * 100
            iv_rank = ((current_iv - min_iv) / (max_iv - min_iv)) * 100

            # IV Percentile: % of days where historical IV < Current IV
            iv_percentile = (data < current_iv).mean() * 100

            return {
                "current_iv": round(current_iv, 2),
                "iv_rank": round(iv_rank, 2),
                "iv_percentile": round(iv_percentile, 2),
                "min_iv": round(min_iv, 2),
                "max_iv": round(max_iv, 2),
                "is_high": bool(iv_rank > 50),
                "is_low": bool(iv_rank < 30),
            }

        except Exception as e:
            logger.error(f"Error calculating IV Rank: {e}")
            return self._empty_result(current_iv)

    def _empty_result(self, current_iv: float):
        # Return neutral IV rank (50) instead of 0 for flat data
        # This allows theta generation to continue during low-volatility periods
        return {
            "current_iv": round(current_iv, 2),
            "iv_rank": 50.0,  # Neutral rank, not 0 - allows signal generation in flat markets
            "iv_percentile": 50.0,
            "min_iv": 0.0,
            "max_iv": 0.0,
            "is_high": False,
            "is_low": False,
        }
