import logging

import pandas as pd

logger = logging.getLogger(__name__)


class ExitTriggerService:
    """
    Monitors technical indicators and market regime to trigger early exits.
    """

    def __init__(self, rsi_period: int = 14):
        self.rsi_period = rsi_period

    def calculate_rsi(self, series: pd.Series) -> float:
        """Standard RSI calculation."""
        if len(series) < self.rsi_period + 1:
            return 50.0  # Neutral

        delta = series.diff()
        gain = (delta.where(delta > 0, 0)).rolling(window=self.rsi_period).mean()
        loss = (-delta.where(delta < 0, 0)).rolling(window=self.rsi_period).mean()

        rs = gain / loss
        rsi = 100 - (100 / (1 + rs))
        return rsi.iloc[-1]

    def check_early_exit(
        self, trade_type: str, nifty_df: pd.DataFrame, current_regime: str
    ) -> dict:
        """
        Evaluate if a trade should be closed early based on reversal indicators.

        Returns:
            Dict with 'exit_signal' and 'reason'.
        """
        try:
            # 1. Trend Reversal Exit
            # If we hold CE and regime becomes BEARISH, or PE and regime becomes BULLISH
            if trade_type == "CE" and "BEARISH" in current_regime:
                return {
                    "exit_signal": True,
                    "reason": f"Trend Reversal: {current_regime} detected for CE trade",
                }

            if trade_type == "PE" and "BULLISH" in current_regime:
                return {
                    "exit_signal": True,
                    "reason": f"Trend Reversal: {current_regime} detected for PE trade",
                }

            # 2. RSI Overextended Exit
            # Exit CE if RSI > 75 (Overbought)
            # Exit PE if RSI < 25 (Oversold)
            if not nifty_df.empty:
                rsi = self.calculate_rsi(nifty_df["close"])

                if trade_type == "CE" and rsi > 75:
                    return {
                        "exit_signal": True,
                        "reason": f"Overbought RSI ({rsi:.1f}) for CE trade",
                    }

                if trade_type == "PE" and rsi < 25:
                    return {"exit_signal": True, "reason": f"Oversold RSI ({rsi:.1f}) for PE trade"}

            return {"exit_signal": False, "reason": "Hold"}

        except Exception as e:
            logger.error(f"Error checking early exit: {e}")
            return {"exit_signal": False, "reason": "Error"}
