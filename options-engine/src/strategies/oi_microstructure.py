"""
Option Chain Microstructure Engine
Transforms raw option chain data into institutional positioning intelligence.
5 sub-engines, zero API calls — operates purely on greeks_chain data.
"""

import time

import pandas as pd

from ..utils.logger import setup_logger

logger = setup_logger("oi_microstructure")


class OptionChainMicrostructureEngine:
    """
    Analyzes the option chain for OI concentration, buildup interpretation,
    strike migration, liquidity pockets, and OI walls.

    History is tracked internally for velocity/migration computation.
    """

    def __init__(self, history_window: int = 5):
        self.history_window = history_window
        self.oi_history: dict[str, list[float]] = {}
        self.strike_created_at: dict[str, float] = {}
        self.spot_price_history: list[float] = []

    def analyze(self, option_chain: list[dict], spot_price: float) -> dict:
        """
        Run all 5 sub-engines and return consolidated microstructure output.

        Args:
            option_chain: List of option contracts with strikePrice, optionType,
                          oi, oi_change, volume, bid, ask, impliedVolatility.
            spot_price: Current underlying price.

        Returns:
            Dict with all microstructure fields.
        """
        if not option_chain or not spot_price:
            return {}

        df = pd.DataFrame(option_chain)
        if df.empty:
            return {}

        oi_col = next((c for c in ["oi", "openInterest", "open_interest"] if c in df.columns), None)
        if not oi_col:
            return {}

        self._update_spot_history(spot_price)

        concentration = self._compute_oi_concentration(df, oi_col)
        buildup = self._compute_buildup_interpretation(df, oi_col, spot_price)
        migration = self._compute_strike_migration(df, oi_col)
        liquidity = self._detect_liquidity_pockets(df)
        walls = self._detect_oi_walls(df, oi_col, spot_price)
        positioning = self._compute_positioning_state(concentration, walls, migration)

        self._update_oi_history(df, oi_col)

        result = {
            "max_call_oi_strike": concentration["max_call_oi_strike"],
            "max_put_oi_strike": concentration["max_put_oi_strike"],
            "call_put_ratio": concentration["call_put_ratio"],
            "concentration_pct": concentration["concentration_pct"],
            "buildup_interpretation": buildup["interpretation"],
            "migration_direction": migration["direction"],
            "migration_velocity": migration["velocity"],
            "liquidity_pockets": liquidity["pockets"],
            "call_walls": walls["call_walls"],
            "put_walls": walls["put_walls"],
            "positioning_state": positioning,
            "net_oi_flow": positioning.get("net_oi_flow", "NEUTRAL"),
        }
        return result

    def _compute_oi_concentration(self, df: pd.DataFrame, oi_col: str) -> dict:
        """
        1. OI CONCENTRATION ENGINE
        Identifies max OI strikes and computes CP ratio and concentration.
        """
        try:
            ce = df[df["optionType"] == "CE"]
            pe = df[df["optionType"] == "PE"]

            call_oi_series = pd.to_numeric(ce[oi_col], errors="coerce").fillna(0)
            put_oi_series = pd.to_numeric(pe[oi_col], errors="coerce").fillna(0)

            total_call_oi = call_oi_series.sum()
            total_put_oi = put_oi_series.sum()
            call_put_ratio = total_put_oi / total_call_oi if total_call_oi > 0 else 0

            mean_call_oi = total_call_oi / max(len(call_oi_series), 1)
            mean_put_oi = total_put_oi / max(len(put_oi_series), 1)

            max_call_idx = (
                call_oi_series.idxmax()
                if not call_oi_series.empty and call_oi_series.max() > 0
                else None
            )
            max_put_idx = (
                put_oi_series.idxmax()
                if not put_oi_series.empty and put_oi_series.max() > 0
                else None
            )

            max_call_oi_strike = (
                int(float(ce.loc[max_call_idx, "strikePrice"])) if max_call_idx is not None else 0
            )
            max_put_oi_strike = (
                int(float(pe.loc[max_put_idx, "strikePrice"])) if max_put_idx is not None else 0
            )

            max_call_oi = call_oi_series.max() if max_call_idx is not None else 0
            max_put_oi = put_oi_series.max() if max_put_idx is not None else 0
            max_oi = max(max_call_oi, max_put_oi)
            total_oi = total_call_oi + total_put_oi
            concentration_pct = (max_oi / total_oi * 100) if total_oi > 0 else 0

            return {
                "max_call_oi_strike": max_call_oi_strike,
                "max_put_oi_strike": max_put_oi_strike,
                "max_call_oi": max_call_oi,
                "max_put_oi": max_put_oi,
                "mean_call_oi": round(mean_call_oi, 1),
                "mean_put_oi": round(mean_put_oi, 1),
                "call_put_ratio": round(call_put_ratio, 2),
                "concentration_pct": round(concentration_pct, 1),
                "total_call_oi": total_call_oi,
                "total_put_oi": total_put_oi,
            }
        except Exception as e:
            logger.debug(f"OI concentration error: {e}")
            return {
                "max_call_oi_strike": 0,
                "max_put_oi_strike": 0,
                "max_call_oi": 0,
                "max_put_oi": 0,
                "call_put_ratio": 0,
                "concentration_pct": 0,
            }

    def _compute_buildup_interpretation(
        self, df: pd.DataFrame, oi_col: str, spot_price: float
    ) -> dict:
        """
        2. OI BUILDUP INTERPRETER
        Uses price direction and OI change to classify institutional activity.
        """
        try:
            if len(self.spot_price_history) < 2:
                return {"interpretation": "INITIALIZING"}

            prev_price = self.spot_price_history[-2]
            price_direction = spot_price - prev_price
            price_up = price_direction > 0
            price_down = price_direction < 0

            oi_change_col = next(
                (c for c in ["oi_change", "changeinOpenInterest"] if c in df.columns), None
            )
            if not oi_change_col or oi_change_col not in df.columns:
                # Fallback: use cached OI history to derive delta when oi_change column missing
                if self.oi_history:
                    oi_values = pd.to_numeric(df[oi_col], errors="coerce").fillna(0)
                    current_total_oi = oi_values.sum()
                    last_total_oi = sum(
                        hist[-1] for hist in self.oi_history.values() if hist
                    ) if self.oi_history else 0
                    oi_increasing = current_total_oi > last_total_oi * 1.01
                else:
                    return {"interpretation": "INITIALIZING"}

            oi_changes = pd.to_numeric(df[oi_change_col], errors="coerce").fillna(0)
            total_oi_increase = (oi_changes > 0).sum()
            total_oi_decrease = (oi_changes < 0).sum()
            if total_oi_increase == 0 and total_oi_decrease == 0:
                return {"interpretation": "STABLE"}
            oi_increasing = total_oi_increase > total_oi_decrease

            if price_up and oi_increasing:
                interpretation = "FRESH_BUY"
            elif price_down and oi_increasing:
                interpretation = "FRESH_SELL"
            elif price_up and not oi_increasing:
                interpretation = "PROFIT_BOOKING"
            elif price_down and not oi_increasing:
                interpretation = "COVERING"
            else:
                interpretation = "NEUTRAL"

            return {"interpretation": interpretation}
        except Exception as e:
            logger.debug(f"OI buildup error: {e}")
            return {"interpretation": "NEUTRAL"}

    def _compute_strike_migration(self, df: pd.DataFrame, oi_col: str) -> dict:
        """
        3. STRIKE MIGRATION TRACKER
        Compares current max-OI strikes against historical to detect directional shift.
        """
        try:
            ce = df[df["optionType"] == "CE"]
            pe = df[df["optionType"] == "PE"]

            call_oi_series = pd.to_numeric(ce[oi_col], errors="coerce").fillna(0)
            put_oi_series = pd.to_numeric(pe[oi_col], errors="coerce").fillna(0)

            current_max_call_key = None
            current_max_put_key = None

            max_call_idx = (
                call_oi_series.idxmax()
                if not call_oi_series.empty and call_oi_series.max() > 0
                else None
            )
            if max_call_idx is not None:
                current_max_call_key = f"{int(float(ce.loc[max_call_idx, 'strikePrice']))}_CE"

            max_put_idx = (
                put_oi_series.idxmax()
                if not put_oi_series.empty and put_oi_series.max() > 0
                else None
            )
            if max_put_idx is not None:
                current_max_put_key = f"{int(float(pe.loc[max_put_idx, 'strikePrice']))}_PE"

            if not current_max_call_key:
                return {"direction": "STABLE", "velocity": 0.0}
            if current_max_call_key not in self.oi_history:
                # Bootstrap new strike: seed with current OI and return INITIALIZING
                if current_max_call_key in self.oi_history:
                    pass
                else:
                    current_call_oi = float(call_oi_series.max()) if not call_oi_series.empty else 0
                    self.oi_history[current_max_call_key] = [current_call_oi]
                if current_max_put_key and current_max_put_key not in self.oi_history:
                    current_put_oi = float(put_oi_series.max()) if not put_oi_series.empty else 0
                    self.oi_history[current_max_put_key] = [current_put_oi]
                return {"direction": "INITIALIZING", "velocity": 0.0}

            call_hist = self.oi_history[current_max_call_key]
            if len(call_hist) < 2:
                return {"direction": "INITIALIZING", "velocity": 0.0}

            call_vel = (call_hist[-1] - call_hist[-2]) / call_hist[-2] if call_hist[-2] > 0 else 0
            put_vel = 0.0
            if current_max_put_key and current_max_put_key in self.oi_history:
                put_hist = self.oi_history[current_max_put_key]
                if len(put_hist) >= 2:
                    put_vel = (
                        (put_hist[-1] - put_hist[-2]) / put_hist[-2] if put_hist[-2] > 0 else 0
                    )

            velocity = round(float(call_vel - put_vel), 4)

            if velocity > 0.01:
                direction = "BULLISH"
            elif velocity < -0.01:
                direction = "BEARISH"
            else:
                direction = "STABLE"

            return {"direction": direction, "velocity": abs(velocity)}
        except Exception as e:
            logger.debug(f"Strike migration error: {e}")
            return {"direction": "STABLE", "velocity": 0.0}

    def _detect_liquidity_pockets(self, df: pd.DataFrame) -> dict:
        """
        4. LIQUIDITY POCKET DETECTOR
        Identifies strikes with low volume or wide bid-ask spreads.
        """
        try:
            volume_col = next((c for c in ["volume", "tradeVolume"] if c in df.columns), None)
            pockets = []

            for strike in df["strikePrice"].unique():
                strike_df = df[df["strikePrice"] == strike]
                if strike_df.empty:
                    continue

                low_liquidity = False

                if volume_col:
                    vol_series = pd.to_numeric(strike_df[volume_col], errors="coerce").fillna(0)
                    if vol_series.sum() < 10:
                        low_liquidity = True

                if "bid" in df.columns and "ask" in df.columns:
                    for _, row in strike_df.iterrows():
                        bid = float(row.get("bid", 0))
                        ask = float(row.get("ask", 0))
                        ltp = float(row.get("ltp", 0))
                        if ltp > 0 and ask > bid:
                            spread_pct = (ask - bid) / ltp * 100
                            if spread_pct > 0.5:
                                low_liquidity = True

                if low_liquidity:
                    pockets.append(int(strike))

            return {"pockets": sorted(set(pockets))}
        except Exception as e:
            logger.debug(f"Liquidity pocket error: {e}")
            return {"pockets": []}

    def _detect_oi_walls(self, df: pd.DataFrame, oi_col: str, spot_price: float) -> dict:
        """
        5. OI WALL DETECTOR
        Finds strikes with OI > 1.5x average as call/put walls.
        """
        try:
            ce = df[df["optionType"] == "CE"]
            pe = df[df["optionType"] == "PE"]

            call_oi_series = pd.to_numeric(ce[oi_col], errors="coerce").fillna(0)
            put_oi_series = pd.to_numeric(pe[oi_col], errors="coerce").fillna(0)

            call_avg_oi = call_oi_series.mean() if not call_oi_series.empty else 0
            put_avg_oi = put_oi_series.mean() if not put_oi_series.empty else 0

            call_walls = []
            if call_avg_oi > 0:
                threshold = call_avg_oi * 1.5
                for _, row in ce.iterrows():
                    oi_val = float(row.get(oi_col, 0))
                    if oi_val > threshold:
                        strike = int(float(row["strikePrice"]))
                        call_walls.append(
                            {
                                "strike": strike,
                                "oi": int(oi_val),
                                "distance_from_spot": abs(strike - spot_price),
                            }
                        )

            put_walls = []
            if put_avg_oi > 0:
                threshold = put_avg_oi * 1.5
                for _, row in pe.iterrows():
                    oi_val = float(row.get(oi_col, 0))
                    if oi_val > threshold:
                        strike = int(float(row["strikePrice"]))
                        put_walls.append(
                            {
                                "strike": strike,
                                "oi": int(oi_val),
                                "distance_from_spot": abs(strike - spot_price),
                            }
                        )

            call_walls.sort(key=lambda x: x["distance_from_spot"])
            put_walls.sort(key=lambda x: x["distance_from_spot"])

            return {"call_walls": call_walls[:10], "put_walls": put_walls[:10]}
        except Exception as e:
            logger.debug(f"OI walls error: {e}")
            return {"call_walls": [], "put_walls": []}

    def _compute_positioning_state(self, concentration: dict, walls: dict, migration: dict) -> dict:
        """
        Classifies the overall positioning state from concentration, walls, and migration.
        """
        try:
            max_call_oi = concentration.get("max_call_oi", 0)
            max_put_oi = concentration.get("max_put_oi", 0)
            mean_call_oi = max(concentration.get("mean_call_oi", 1), 1)
            mean_put_oi = max(concentration.get("mean_put_oi", 1), 1)

            call_pressure = (
                "HEAVY"
                if max_call_oi > mean_call_oi * 5
                else "NORMAL"
                if max_call_oi > mean_call_oi * 2
                else "LIGHT"
            )
            put_support = (
                "STRONG"
                if max_put_oi > mean_put_oi * 4
                else "NORMAL"
                if max_put_oi > mean_put_oi * 2
                else "WEAK"
            )

            mig_dir = migration.get("direction", "STABLE")
            oi_migration_map = {"BULLISH": "UPWARD", "BEARISH": "DOWNWARD", "STABLE": "NEUTRAL"}
            oi_migration = oi_migration_map.get(mig_dir, "NEUTRAL")

            conc_pct = concentration.get("concentration_pct", 0)
            concentration_label = "HIGH" if conc_pct > 30 else "MEDIUM" if conc_pct > 15 else "LOW"

            total_call_oi = concentration.get("total_call_oi", 0)
            total_put_oi = concentration.get("total_put_oi", 0)
            net_oi_flow = "BULLISH" if total_put_oi > total_call_oi * 1.15 else "BEARISH" if total_call_oi > total_put_oi * 1.15 else "NEUTRAL"

            return {
                "call_pressure": call_pressure,
                "put_support": put_support,
                "oi_migration": oi_migration,
                "concentration": concentration_label,
                "net_oi_flow": net_oi_flow,
            }
        except Exception as e:
            logger.debug(f"Positioning state error: {e}")
            return {
                "call_pressure": "NORMAL",
                "put_support": "NORMAL",
                "oi_migration": "NEUTRAL",
                "concentration": "MEDIUM",
                "net_oi_flow": "NEUTRAL",
            }

    def _update_spot_history(self, spot_price: float):
        """Track spot price for price direction detection."""
        self.spot_price_history.append(spot_price)
        if len(self.spot_price_history) > self.history_window:
            self.spot_price_history.pop(0)

    def _update_oi_history(self, df: pd.DataFrame, oi_col: str):
        """Store OI values for velocity/migration computation on next cycle."""
        current_time = time.time()
        current_strikes = set()

        for _, row in df.iterrows():
            key = f"{int(float(row['strikePrice']))}_{row['optionType']}"
            current_strikes.add(key)

            if key not in self.oi_history:
                self.oi_history[key] = []
                self.strike_created_at[key] = current_time

            self.oi_history[key].append(float(row[oi_col]))
            if len(self.oi_history[key]) > self.history_window:
                self.oi_history[key].pop(0)

        expired = [
            k
            for k in list(self.oi_history.keys())
            if k not in current_strikes
            and current_time - self.strike_created_at.get(k, current_time) > 43200
        ]
        for k in expired:
            del self.oi_history[k]
            self.strike_created_at.pop(k, None)
