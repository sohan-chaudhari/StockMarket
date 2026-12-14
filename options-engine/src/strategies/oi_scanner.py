"""
Option Chain Scanner
Analyzes Open Interest (OI) data to detect market sentiment and institutional activity.
"""

import numpy as np
import pandas as pd

from ..utils.logger import setup_logger

logger = setup_logger("oi_scanner")


class OptionChainScanner:
    def __init__(self, window_size: int = 10):
        self.window_size = window_size
        self.oi_history = {}  # Key: strike_type (e.g., '25000_CE'), Value: List of OI values
        # FIX #10: Track creation time for expired entries cleanup
        self.strike_created_at = {}  # Track when each strike was first seen

    def scan(self, option_chain: list[dict]) -> dict:
        """
        Performs a full scan of the option chain.

        Args:
            option_chain: List of dictionaries containing greeks and market data for each strike.

        Returns:
            Dictionary with PCR, Walls, and Velocity metrics.
        """
        try:
            if not option_chain:
                return {}

            df = pd.DataFrame(option_chain)

            if df.empty:
                logger.warning("Option chain DataFrame is empty after creation.")
                return {}

            # Dynamically find the OI column
            oi_col = None
            for col in ["oi", "openInterest", "open_interest", "tradeVolume", "vol"]:
                if col in df.columns:
                    oi_col = col
                    break

            if not oi_col:
                logger.warning("No OI or Volume field found in option chain.")
                return {}

            # 1. PCR (Put-Call Ratio) - SAFE CONVERSION
            try:
                total_call_oi = pd.to_numeric(
                    df[df["optionType"] == "CE"][oi_col], errors="coerce"
                ).sum()
                total_put_oi = pd.to_numeric(
                    df[df["optionType"] == "PE"][oi_col], errors="coerce"
                ).sum()
            except Exception as e:
                logger.warning(f"Error converting OI values to numeric: {e}")
                total_call_oi = 0
                total_put_oi = 0

            pcr = total_put_oi / total_call_oi if total_call_oi > 0 else 0

            # 2. Market Walls - SAFE DETECTION
            ce_df = df[df["optionType"] == "CE"]
            pe_df = df[df["optionType"] == "PE"]

            # FIX #16: Safe idxmax with validation and type safety
            try:
                ce_numeric = (
                    pd.to_numeric(ce_df[oi_col], errors="coerce")
                    .replace([np.inf, -np.inf], 0)
                    .fillna(0)
                )
                call_wall_idx = (
                    ce_numeric.idxmax() if not ce_numeric.empty and ce_numeric.max() > 0 else None
                )
                call_wall_strike = (
                    ce_df.loc[call_wall_idx]["strikePrice"] if call_wall_idx is not None else 0
                )
            except (ValueError, KeyError, TypeError) as e:
                logger.debug(f"Call wall detection error: {e}")
                call_wall_strike = 0

            try:
                pe_numeric = (
                    pd.to_numeric(pe_df[oi_col], errors="coerce")
                    .replace([np.inf, -np.inf], 0)
                    .fillna(0)
                )
                put_wall_idx = (
                    pe_numeric.idxmax() if not pe_numeric.empty and pe_numeric.max() > 0 else None
                )
                put_wall_strike = (
                    pe_df.loc[put_wall_idx]["strikePrice"] if put_wall_idx is not None else 0
                )
            except (ValueError, KeyError, TypeError) as e:
                logger.debug(f"Put wall detection error: {e}")
                put_wall_strike = 0

            # 3. Update History for Velocity
            self._update_history(df)

            # 4. Calculate Velocity/Spikes for the ATM and nearby strikes
            call_accel = self.get_oi_acceleration(call_wall_strike, "CE")
            put_accel = self.get_oi_acceleration(put_wall_strike, "PE")

            # Phase 11 Refinement 4: OI Velocity Acceleration
            # Override standard PCR sentiment if acceleration strongly diverges
            accel_diff = put_accel - call_accel

            if accel_diff > 0.03:  # Put writing accelerating 3% faster than call writing
                sentiment = "STRONG_BULLISH"
            elif accel_diff < -0.03:  # Call writing accelerating 3% faster
                sentiment = "STRONG_BEARISH"
            else:
                sentiment = "BULLISH" if pcr > 1.2 else "BEARISH" if pcr < 0.7 else "NEUTRAL"

            # 5. Calculate OI Walls Quality (Concentration Metric for Theta) - SAFE
            try:
                call_wall_oi = 0
                put_wall_oi = 0

                if call_wall_idx is not None and call_wall_idx in ce_df.index:
                    call_wall_oi = float(
                        pd.to_numeric(ce_df.loc[call_wall_idx][oi_col], errors="coerce") or 0
                    )

                if put_wall_idx is not None and put_wall_idx in pe_df.index:
                    put_wall_oi = float(
                        pd.to_numeric(pe_df.loc[put_wall_idx][oi_col], errors="coerce") or 0
                    )

                total_call_oi = pd.to_numeric(ce_df[oi_col], errors="coerce").sum()
                total_put_oi = pd.to_numeric(pe_df[oi_col], errors="coerce").sum()

                call_concentration = (
                    (call_wall_oi / total_call_oi * 100) if total_call_oi > 0 else 0
                )
                put_concentration = (put_wall_oi / total_put_oi * 100) if total_put_oi > 0 else 0

                # Use minimum of two walls (weakest wall determines setup quality)
                walls_quality = (
                    min(call_concentration, put_concentration)
                    if call_concentration > 0 and put_concentration > 0
                    else 50
                )
            except (ValueError, KeyError, TypeError):
                walls_quality = 50  # Default if calculation fails
                logger.debug("walls_quality calculation failed, using default 50")

            return {
                "pcr": round(pcr, 2),
                "call_wall": float(call_wall_strike),
                "put_wall": float(put_wall_strike),
                "call_accel": round(call_accel, 4),
                "put_accel": round(put_accel, 4),
                "sentiment": sentiment,
                "walls_quality": round(walls_quality, 1),
            }

        except Exception as e:
            logger.error(f"Error scanning option chain: {e}")
            return {}

    def _update_history(self, df: pd.DataFrame):
        """Stores historical OI for velocity calculations"""
        import time

        # Find correct column
        oi_col = next(
            (
                c
                for c in ["oi", "openInterest", "open_interest", "tradeVolume", "vol"]
                if c in df.columns
            ),
            None,
        )
        if not oi_col:
            return

        current_time = time.time()
        current_strikes = set()  # Track active strikes in this scan

        for _, row in df.iterrows():
            key = f"{row['strikePrice']}_{row['optionType']}"
            current_strikes.add(key)

            if key not in self.oi_history:
                self.oi_history[key] = []
                self.strike_created_at[key] = current_time

            self.oi_history[key].append(float(row[oi_col]))

            # Keep only last N samples
            if len(self.oi_history[key]) > self.window_size:
                self.oi_history[key].pop(0)

        # FIX #10: Remove expired/old strikes that haven't appeared in 12 hours (stale option chain)
        expired_keys = []
        for key in list(self.oi_history.keys()):
            if key not in current_strikes:
                if current_time - self.strike_created_at.get(key, current_time) > 43200:  # 12 hours
                    expired_keys.append(key)

        for key in expired_keys:
            del self.oi_history[key]
            if key in self.strike_created_at:
                del self.strike_created_at[key]

        if expired_keys:
            logger.debug(f"Cleaned {len(expired_keys)} expired OI history entries")

    def get_oi_velocity(self, strike, option_type: str) -> float:
        """Returns the rate of change of OI for a specific strike"""
        key = f"{strike}_{option_type}"
        history = self.oi_history.get(key, [])
        if len(history) < 2:
            return 0.0

        # Simple velocity: (Current - Last) / Last
        return (history[-1] - history[-2]) / history[-2] if history[-2] > 0 else 0.0

    def get_oi_acceleration(self, strike, option_type: str) -> float:
        """
        Returns the second derivative (acceleration) of OI.
        Positive means OI build-up is speeding up.
        """
        key = f"{strike}_{option_type}"
        history = self.oi_history.get(key, [])
        if len(history) < 3:
            return 0.0

        vel_1 = (history[-1] - history[-2]) / history[-2] if history[-2] > 0 else 0.0
        vel_2 = (history[-2] - history[-3]) / history[-3] if history[-3] > 0 else 0.0

        return vel_1 - vel_2

    def get_oi_change_pct(self, strike: float, option_type: str, lookback: int = 3) -> float:
        """
        Returns the percentage change in OI for a specific strike/type.
        Used for detecting wall collapses mid-trade.
        """
        key = f"{strike}_{option_type}"
        history = self.oi_history.get(key, [])
        if len(history) < lookback + 1:
            return 0.0

        current_oi = history[-1]
        prior_oi = history[-(lookback + 1)]

        if prior_oi <= 0:
            return 0.0

        return (current_oi - prior_oi) / prior_oi * 100

    def detect_spike(self, strike: float, option_type: str, threshold: float = 2.5) -> bool:
        """
        Detects if current OI change is a 'spike' using Z-score.
        Threshold 2.5 = 98.8% confidence of anomalous activity.
        """
        key = f"{strike}_{option_type}"
        history = self.oi_history.get(key, [])
        if len(history) < 5:  # Need at least some history for Std Dev
            return False

        # Calculate daily/period changes
        changes = np.diff(history)
        current_change = changes[-1]

        mean_change = np.mean(changes[:-1])
        std_change = np.std(changes[:-1])

        if std_change == 0:
            return False

        z_score = (current_change - mean_change) / std_change

        if z_score > threshold:
            logger.info(f"!!! OI SPIKE DETECTED at {key} | Z-Score: {z_score:.2f}")
            return True
        return False
