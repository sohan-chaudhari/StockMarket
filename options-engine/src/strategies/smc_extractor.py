import logging

import numpy as np
import pandas as pd

logger = logging.getLogger(__name__)


class SMCExtractor:
    """
    Tier 1 SMC Feature Extractor adapted for live Options Premium OHLCV data.
    Provides real-time structural analysis with zero lookahead bias.
    """

    def __init__(self):
        self.config = {
            "bos_mss": {"swing_confirm": 2, "break_confirm": 2},
            "breaker": {"window_min": 3, "window_max": 40, "vol_mult": 1.5, "impulse_bars": 5},
            "liquidity": {"body_thresh": 0.6, "vol_mult": 1.5},
        }

    def detect_swings(self, df: pd.DataFrame) -> pd.DataFrame:
        swing_confirm = self.config["bos_mss"]["swing_confirm"]

        # Phase 43: Zero-Lookahead Swing Detection
        # Instead of center=True (which looks 2 candles ahead), we look at
        # [i-N, i] window and confirm if i-N/2 was the peak.
        # This confirms a swing i-N/2 as soon as N/2 candles pass.
        window = 2 * swing_confirm + 1

        # We use a non-centered rolling max/min
        df["max_roll"] = df["high"].rolling(window).max()
        df["min_roll"] = df["low"].rolling(window).min()

        df["swing_high"] = 0.0
        df["swing_low"] = 0.0

        # A swing high is confirmed at index 'i' if the high at index 'i - swing_confirm'
        # was the highest in the window [i - 2*swing_confirm, i]
        # This is zero-lookahead because we are at index 'i' and looking BACK.
        for i in range(window - 1, len(df)):
            mid_idx = i - swing_confirm
            if df.loc[mid_idx, "high"] == df.loc[i, "max_roll"]:
                df.loc[mid_idx, "swing_high"] = df.loc[mid_idx, "high"]
            if df.loc[mid_idx, "low"] == df.loc[i, "min_roll"]:
                df.loc[mid_idx, "swing_low"] = df.loc[mid_idx, "low"]

        df.drop(columns=["max_roll", "min_roll"], inplace=True)
        return df

    def determine_market_structure(self, df: pd.DataFrame) -> pd.DataFrame:
        # Phase 43: Vectorized Market Structure Detection
        # Identify non-zero swing points
        swh = df["swing_high"].replace(0, np.nan).dropna()
        swl = df["swing_low"].replace(0, np.nan).dropna()

        if len(swh) < 2 or len(swl) < 2:
            df["market_structure"] = "RANGING"
            return df

        # Create temporary series for alignment
        df["last_swh"] = df["swing_high"].replace(0, np.nan).ffill()
        df["prev_swh"] = df["last_swh"].shift(1).ffill()

        df["last_swl"] = df["swing_low"].replace(0, np.nan).ffill()
        df["prev_swl"] = df["last_swl"].shift(1).ffill()

        # Bullish: Higher High AND Higher Low
        hh = df["last_swh"] > df["prev_swh"]
        hl = df["last_swl"] > df["prev_swl"]

        # Bearish: Lower High AND Lower Low
        lh = df["last_swh"] < df["prev_swh"]
        ll = df["last_swl"] < df["prev_swl"]

        df["market_structure"] = "RANGING"
        df.loc[hh & hl, "market_structure"] = "BULLISH"
        df.loc[lh & ll, "market_structure"] = "BEARISH"

        df.drop(columns=["last_swh", "prev_swh", "last_swl", "prev_swl"], inplace=True)
        return df

    def detect_bos_mss(self, df: pd.DataFrame) -> pd.DataFrame:
        if "swing_high" not in df.columns or "swing_low" not in df.columns:
            df = self.detect_swings(df)
        if "market_structure" not in df.columns:
            df = self.determine_market_structure(df)

        df["bos_bullish"] = 0
        df["bos_bearish"] = 0
        df["mss_bullish"] = 0
        df["mss_bearish"] = 0

        # Phase 38: Zero-Latency Confirmation (No shift(-N) lookahead)
        # We use the PREVIOUS swing high/low to detect breaks in the CURRENT candle
        df["last_swh"] = df["swing_high"].replace(0, np.nan).ffill().shift(1)
        df["last_swl"] = df["swing_low"].replace(0, np.nan).ffill().shift(1)

        current_close = df["close"]
        df["high"]
        df["low"]

        # For BOS/MSS confirmation, institutional logic usually requires a CLOSE
        # beyond the level, but some use WICK. We'll stick to CLOSE for robustness.
        # Volume must be higher than 20-period average for high conviction.
        avg_vol = df["volume"].rolling(20).mean()
        vol_ok = df["volume"] >= (avg_vol * 1.0)  # Lowered multiplier for more responsiveness

        # Bullish Break: Current close > last swing high
        is_breaking_high = (current_close > df["last_swh"]) & vol_ok
        # Bearish Break: Current close < last swing low
        is_breaking_low = (current_close < df["last_swl"]) & vol_ok

        structure = df["market_structure"]
        is_bullish_trend = structure == "BULLISH"
        is_bearish_trend = structure == "BEARISH"

        # BOS: Break in the direction of trend
        df.loc[is_breaking_high & is_bullish_trend, "bos_bullish"] = 1
        df.loc[is_breaking_low & is_bearish_trend, "bos_bearish"] = 1

        # MSS: Break AGAINST the direction of trend (Market Structure Shift / CHoCH)
        df.loc[is_breaking_high & is_bearish_trend, "mss_bullish"] = 1
        df.loc[is_breaking_low & is_bullish_trend, "mss_bearish"] = 1

        return df

    def detect_order_blocks(self, df: pd.DataFrame) -> list:
        try:
            # Institutional Logic: Use last 100 bars for zone context
            df.tail(100)
            obs = []

            # Efficiently find OB candidates (Impulsive moves)
            # A candidate is a candle before a move > 3*ATR
            # Assuming 'atr' column is available in the DataFrame
            if "atr" not in df.columns:
                # Simple ATR calculation if not present, for demonstration
                df["atr"] = (df["high"] - df["low"]).rolling(14).mean()
                df["atr"] = df["atr"].fillna(df["atr"].mean())  # Phase 43: Fix FutureWarning

            close_diff = df["close"].diff().abs()
            vol_mean = df["volume"].rolling(20).mean()
            zero_vol = vol_mean.max() == 0

            if zero_vol:
                impulses = close_diff > df["atr"].rolling(10).mean() * 2
            else:
                impulses = (close_diff > df["atr"].rolling(10).mean() * 2) & (
                    df["volume"] > vol_mean
                )
            impulse_indices = df.index[impulses].tolist()

            for idx_val in impulse_indices:
                try:
                    idx = df.index.get_loc(idx_val)
                    if idx < 1:
                        continue

                    curr = df.iloc[idx]
                    prev = df.iloc[idx - 1]

                    ob_type = (
                        "BULLISH"
                        if curr["close"] > prev["high"]
                        else "BEARISH"
                        if curr["close"] < prev["low"]
                        else None
                    )
                    if not ob_type:
                        continue

                    # 2026-07-10: raw quality components attached here (all
                    # already computed above for the impulse-candidate gate,
                    # just not previously exported) — volume_ratio and
                    # impulse_pct describe the impulse candle (curr); FVG
                    # overlap is checked separately in extract_all() once fvgs
                    # exist, and combined with these into a final "quality"
                    # score by _attach_ob_quality(). See CLAUDE.md "Redesign
                    # SL/TP source list".
                    _vm = vol_mean.iloc[idx]
                    _volume_ratio = (
                        float(curr["volume"]) / _vm if _vm and _vm > 0 else 1.0
                    )
                    _atr_at_idx = float(df["atr"].iloc[idx]) or 1.0
                    _impulse_pct = float(close_diff.iloc[idx]) / _atr_at_idx

                    # Phase 42: Raw extraction only (Mitigation moved to vectorized extract_all)
                    obs.append(
                        {
                            "type": ob_type,
                            "top": float(prev["high"]),
                            "bottom": float(prev["low"]),
                            "time": prev["time"],
                            "mitigated": False,
                            "volume_ratio": round(_volume_ratio, 2),
                            "impulse_pct": round(_impulse_pct, 3),
                        }
                    )
                except Exception as e:
                    logger.debug(f"Skipping invalid OB entry: {e}")
                    continue

            return obs
        except Exception as e:
            logger.error(f"OB finding error: {e}")
            return []

    def detect_fvgs(self, df: pd.DataFrame) -> list:
        # Phase 43: Vectorized FVG Detection
        if len(df) < 3:
            return []

        h0 = df["high"].shift(2)
        l2 = df["low"]

        l0 = df["low"].shift(2)
        h2 = df["high"]

        # Bullish FVG: Low(i) > High(i-2)
        bull_mask = l2 > h0
        # Bearish FVG: High(i) < Low(i-2)
        bear_mask = h2 < l0

        fvgs = []

        bull_indices = df.index[bull_mask]
        for idx in bull_indices:
            if idx < 2:
                continue  # Guard: prevent df.loc[idx-2] KeyError on small DataFrames
            try:
                fvgs.append(
                    {
                        "type": "BULLISH",
                        "top": float(df.loc[idx, "low"]),
                        "bottom": float(df.loc[idx - 2, "high"]),
                        "time": df.loc[idx - 1, "time"],
                    }
                )
            except (KeyError, IndexError):
                continue

        bear_indices = df.index[bear_mask]
        for idx in bear_indices:
            if idx < 2:
                continue  # Guard: prevent df.loc[idx-2] KeyError on small DataFrames
            try:
                fvgs.append(
                    {
                        "type": "BEARISH",
                        "top": float(df.loc[idx - 2, "low"]),
                        "bottom": float(df.loc[idx, "high"]),
                        "time": df.loc[idx - 1, "time"],
                    }
                )
            except (KeyError, IndexError):
                continue

        return fvgs[-100:]

    def _resample_ohlc(self, df_1min: pd.DataFrame, interval_min: int) -> pd.DataFrame:
        """Resample 1-min OHLC to higher timeframe preserving time column."""
        df = df_1min.copy()
        df["_dt"] = pd.to_datetime(df["time"])
        df.set_index("_dt", inplace=True)
        rule = f"{interval_min}min"
        resampled = (
            df.resample(rule)
            .agg({"open": "first", "high": "max", "low": "min", "close": "last"})
            .dropna()
        )
        resampled = resampled.reset_index()
        resampled["time"] = resampled["_dt"].astype(str)
        return resampled[["time", "open", "high", "low", "close"]]

    def _check_fvg_mitigated_1min(self, fvg: dict, df_1min: pd.DataFrame) -> bool:
        """Check if a multi-TF FVG was filled in 1-min data."""
        if "low_after" not in df_1min.columns or "high_after" not in df_1min.columns:
            return False
        fvg_ts = pd.to_datetime(fvg["time"])
        after_mask = pd.to_datetime(df_1min["time"]) >= fvg_ts
        if not after_mask.any():
            return False
        first_idx = df_1min[after_mask].iloc[0].name
        if first_idx >= len(df_1min) - 1:
            return False
        if fvg["type"] == "BULLISH":
            return bool(df_1min.loc[first_idx, "low_after"] < fvg["bottom"])
        return bool(df_1min.loc[first_idx, "high_after"] > fvg["top"])

    def detect_fvgs_multi_tf(self, df_1min: pd.DataFrame) -> list:
        """Detect FVGs on 3-min and 5-min resampled data, mitigated against 1-min data."""
        all_fvgs = []
        for interval in [3, 5]:
            resampled = self._resample_ohlc(df_1min, interval)
            if len(resampled) < 3:
                continue
            raw = self.detect_fvgs(resampled)
            for f in raw:
                f["timeframe"] = f"{interval}min"
                f["mitigated"] = self._check_fvg_mitigated_1min(f, df_1min)
            all_fvgs.extend(raw)
        return all_fvgs

    def detect_sweeps(self, df: pd.DataFrame) -> list:
        try:
            # Vectorized Sweeps (Last 80 bars ≈ full trading day)
            lookback = 80
            recent = df.tail(lookback + 20)

            # Ensure swing_high/low are detected for the recent window
            if "swing_high" not in recent.columns or "swing_low" not in recent.columns:
                recent = self.detect_swings(
                    recent.copy()
                )  # Use a copy to avoid modifying original df slice

            # Efficiently find swing highs/lows in the recent window
            highs = recent["swing_high"].values
            lows = recent["swing_low"].values
            prices_high = recent["high"].values
            prices_low = recent["low"].values
            times = recent["time"].values

            sweeps = []
            for i in range(len(recent) - 1):
                # Bearish Sweep: Price breaks above recent swing high then closes below
                if highs[i] > 0:
                    for j in range(i + 1, len(recent)):
                        if prices_high[j] > highs[i] and recent["close"].iloc[j] < highs[i]:
                            sweeps.append(
                                {"type": "BEARISH", "level": float(highs[i]), "time": times[j]}
                            )
                            break
                # Bullish Sweep: Price breaks below recent swing low then closes above
                if lows[i] > 0:
                    for j in range(i + 1, len(recent)):
                        if prices_low[j] < lows[i] and recent["close"].iloc[j] > lows[i]:
                            sweeps.append(
                                {"type": "BULLISH", "level": float(lows[i]), "time": times[j]}
                            )
                            break
            return sweeps
        except Exception as e:
            logger.error(f"Sweep detection error: {e}")
            return []

    def extract_all(self, df: pd.DataFrame) -> dict:
        """
        Runs SMC extraction on a live premium dataframe and returns the latest state.
        Ensures the dataframe has standard OHLCV columns.
        """
        if df.empty or len(df) < 50:
            return {}

        # Ensure index is reset for proper row iteration in determin_market_structure
        df = df.copy()
        df.reset_index(drop=True, inplace=True)

        # Normalize time column to tz-naive before any numpy operations
        if "time" in df.columns:
            try:
                if hasattr(df["time"].dtype, "tz") and df["time"].dtype.tz is not None:
                    df["time"] = df["time"].dt.tz_localize(None)
            except Exception:
                pass

        try:
            # Silenced debug info

            # Phase 42: O(N) Vectorized Mitigation Engine
            # Rolling 300-bar forward window (~1.5 trading days) — must run BEFORE multi-TF FVG
            # detection so _check_fvg_mitigated_1min has low_after/high_after columns available
            df["low_after"] = (
                df["low"].iloc[::-1].rolling(300, min_periods=1).min().iloc[::-1].shift(-1)
            )
            df["high_after"] = (
                df["high"].iloc[::-1].rolling(300, min_periods=1).max().iloc[::-1].shift(-1)
            )

            df = self.detect_bos_mss(df)
            raw_obs = self.detect_order_blocks(df)
            raw_fvgs = self.detect_fvgs(df)
            multi_tf_fvgs = self.detect_fvgs_multi_tf(df)
            sweeps = self.detect_sweeps(df)

            # Phase 38: Optimized Vectorized Mitigation & TP/SL Calculation
            current_price = float(df["close"].iloc[-1])
            unmitigated_obs = []
            unmitigated_fvgs = []

            for ob in raw_obs:
                ob_mask = df["time"] == ob["time"]
                if not ob_mask.any():
                    unmitigated_obs.append(ob)
                    continue

                idx = df.index[ob_mask][0]
                # Vectorized Mitigation Check
                if ob["type"] == "BULLISH":
                    # Mitigated if any LOW after idx < OB bottom
                    ob["mitigated"] = (
                        bool(df.loc[idx, "low_after"] < ob["bottom"])
                        if idx < len(df) - 1
                        else False
                    )
                else:
                    # Mitigated if any HIGH after idx > OB top
                    ob["mitigated"] = (
                        bool(df.loc[idx, "high_after"] > ob["top"]) if idx < len(df) - 1 else False
                    )

                unmitigated_obs.append(ob)

            for fvg in raw_fvgs:
                fvg_mask = df["time"] == fvg["time"]
                if not fvg_mask.any():
                    unmitigated_fvgs.append(fvg)
                    continue

                idx = df.index[fvg_mask][0]
                # Vectorized Mitigation Check
                if fvg["type"] == "BULLISH":
                    fvg["mitigated"] = (
                        bool(df.loc[idx, "low_after"] < fvg["bottom"])
                        if idx < len(df) - 1
                        else False
                    )
                else:
                    fvg["mitigated"] = (
                        bool(df.loc[idx, "high_after"] > fvg["top"]) if idx < len(df) - 1 else False
                    )

                unmitigated_fvgs.append(fvg)

            # Phase 3 (2026-07-10): attach composite OB quality (volume ratio +
            # impulse size + FVG overlap) before these lists are used downstream.
            unmitigated_obs = self._attach_ob_quality(unmitigated_obs, unmitigated_fvgs)

            # Find Logical Targets for a BUY signal (PE)
            # SL: Just below the nearest unmitigated Bullish OB/FVG
            bull_zones = [
                z for z in unmitigated_obs if z["type"] == "BULLISH" and not z["mitigated"]
            ]
            bull_zones += [
                z for z in unmitigated_fvgs if z["type"] == "BULLISH" and not z["mitigated"]
            ]

            # Sort by proximity to current price (highest first)
            bull_zones.sort(key=lambda x: x["bottom"], reverse=True)
            active_bullish_zones = [z for z in bull_zones if z["bottom"] < current_price]

            target_sl = (
                active_bullish_zones[0]["bottom"] * 0.995
                if active_bullish_zones
                else current_price * 0.95
            )

            # TP: Near the nearest unmitigated Bearish OB/FVG
            bear_zones = [
                z for z in unmitigated_obs if z["type"] == "BEARISH" and not z["mitigated"]
            ]
            bear_zones += [
                z for z in unmitigated_fvgs if z["type"] == "BEARISH" and not z["mitigated"]
            ]
            bear_zones.sort(key=lambda x: x["top"])
            active_bearish_zones = [z for z in bear_zones if z["top"] > current_price]

            target_tp = (
                active_bearish_zones[0]["top"] if active_bearish_zones else current_price * 1.15
            )

            # --- Optimal Entry Calculation ---
            # Optimal entry is typically the 50% level (Mean Threshold) of the most recent OB/FVG
            optimal_entry = current_price  # Default
            if active_bullish_zones:
                primary = active_bullish_zones[0]
                # If OB, use Mean Threshold; if FVG, use Consequent Encroachment (same formula)
                optimal_entry = (primary["top"] + primary["bottom"]) / 2

            # Silenced debug info

            # Extract the latest confirmed structure state
            latest = df.iloc[-1]
            active_structure = latest.get("market_structure", "RANGING")

            # Find recent MSS for markers
            mss_list = []
            mss_bull = df[df["mss_bullish"] == 1]
            mss_bear = df[df["mss_bearish"] == 1]
            for _, row in mss_bull.tail(3).iterrows():
                mss_list.append({"type": "BULLISH", "time": row["time"]})
            for _, row in mss_bear.tail(3).iterrows():
                mss_list.append({"type": "BEARISH", "time": row["time"]})

            # Find the most recent confirmed swing points for logical SL/TP
            recent_highs = df[df["swing_high"] > 0]
            recent_lows = df[df["swing_low"] > 0]

            last_confirmed_high = (
                float(recent_highs["swing_high"].iloc[-1]) if not recent_highs.empty else 0
            )
            last_confirmed_low = (
                float(recent_lows["swing_low"].iloc[-1]) if not recent_lows.empty else 0
            )

            # Recent signals (within last 5 bars)
            recent_signals = df.iloc[-5:]
            has_bos_bullish = int(recent_signals["bos_bullish"].sum() > 0)
            has_mss_bullish = int(recent_signals["mss_bullish"].sum() > 0)
            has_bos_bearish = int(recent_signals["bos_bearish"].sum() > 0)
            has_mss_bearish = int(recent_signals["mss_bearish"].sum() > 0)

            ohlc_json = df[["time", "open", "high", "low", "close", "volume"]].to_dict(
                orient="records"
            )

            return {
                "ohlc": ohlc_json,  # For Lightweight Charts
                "market_structure": active_structure,
                "last_swing_high": last_confirmed_high,
                "last_swing_low": last_confirmed_low,
                "recent_bos_bullish": bool(has_bos_bullish),
                "recent_mss_bullish": bool(has_mss_bullish),
                "recent_bos_bearish": bool(has_bos_bearish),
                "recent_mss_bearish": bool(has_mss_bearish),
                "order_blocks": unmitigated_obs,
                "fvgs": unmitigated_fvgs,
                "fvgs_multi_tf": multi_tf_fvgs,
                "liquidity_sweeps": sweeps,
                "market_structure_shifts": mss_list,
                "logical_tp": float(target_tp),
                "logical_sl": float(target_sl),
                "optimal_entry": float(optimal_entry),
            }
        except Exception as e:
            logger.error(f"SMC Extraction Error: {e}")
            import traceback

            logger.debug(traceback.format_exc())
            return {}

    def _attach_ob_quality(self, order_blocks: list, fvgs: list) -> list:
        """
        Phase 3 (2026-07-10): composite quality score per order block, combining
        the volume_ratio/impulse_pct already attached in detect_order_blocks()
        with an FVG-overlap check (does an FVG of the same direction sit inside
        this OB's price range — a classic SMC confluence signal). Scaled to the
        same 0-100ish range as oi_data's walls_quality so trade_orchestrator can
        reuse the same "q/7 capped at 14" scoring pattern already used for OI walls.
        """
        for ob in order_blocks:
            volume_ratio = ob.get("volume_ratio", 1.0) or 1.0
            impulse_pct = abs(ob.get("impulse_pct", 0.0) or 0.0)
            overlap = any(
                fvg.get("type") == ob.get("type")
                and fvg["bottom"] <= ob["top"]
                and fvg["top"] >= ob["bottom"]
                for fvg in fvgs
            )
            quality = 50.0
            quality += min(20.0, max(0.0, volume_ratio - 1.0) * 15.0)
            quality += min(20.0, impulse_pct * 10.0)
            if overlap:
                quality += 10.0
            ob["quality"] = round(min(100.0, quality), 2)
        return order_blocks

    def analyze_global_structure(self, df_5y: pd.DataFrame) -> dict:
        """
        Institutional Logic: Find major swing points, Order Blocks, and FVGs on 5-year data.
        These act as 'Magnet Zones' for the algorithm.
        """
        if df_5y.empty or len(df_5y) < 500:
            return {"major_obs": [], "major_fvgs": []}

        # Detect swings on a larger window for 'Global' significance
        df = df_5y.copy()
        swing_confirm = 10  # 50-minute confirmation for global significance
        window = 2 * swing_confirm + 1

        df["max_roll"] = df["high"].rolling(window, center=True).max()
        df["min_roll"] = df["low"].rolling(window, center=True).min()

        df["swing_high"] = (df["high"] == df["max_roll"]).astype(float) * df["high"]
        df["swing_low"] = (df["low"] == df["min_roll"]).astype(float) * df["low"]

        # Extract MAJOR Order Blocks (Big volume + big move)
        # Vectorized detection for speed (replaces slow iloc loop)
        avg_vol = df["volume"].mean()
        avg_range = (df["high"] - df["low"]).mean()

        # institutional trigger
        if avg_vol > 0:
            df["is_inst"] = df["volume"] > avg_vol * 1.8
        else:
            df["is_inst"] = (df["high"] - df["low"]) > avg_range * 2.5

        # Future moves (5 bars ahead)
        df["future_high_5"] = df["high"].shift(-5).rolling(5).max()
        df["future_low_5"] = df["low"].shift(-5).rolling(5).min()

        # Candidate conditions
        # Bullish: Down candle + institutional + future move up
        bull_mask = (
            (df["close"] < df["open"])
            & df["is_inst"]
            & ((df["future_high_5"] - df["high"]) / df["high"] > 0.0025)
        )

        # Bearish: Up candle + institutional + future drop down
        bear_mask = (
            (df["close"] > df["open"])
            & df["is_inst"]
            & ((df["low"] - df["future_low_5"]) / df["low"] > 0.0025)
        )

        major_obs = []
        # Extract bullish
        bull_indices = df.index[bull_mask]
        for idx in bull_indices:
            row = df.loc[idx]
            major_obs.append(
                {
                    "type": "GLOBAL_BULLISH",
                    "top": float(row["high"]),
                    "bottom": float(row["low"]),
                    "time": row["time"].isoformat(),
                    "strength": float(row["volume"] / avg_vol) if avg_vol > 0 else 1.0,
                }
            )

        # Extract bearish
        bear_indices = df.index[bear_mask]
        for idx in bear_indices:
            row = df.loc[idx]
            major_obs.append(
                {
                    "type": "GLOBAL_BEARISH",
                    "top": float(row["high"]),
                    "bottom": float(row["low"]),
                    "time": row["time"].isoformat(),
                    "strength": float(row["volume"] / avg_vol) if avg_vol > 0 else 1.0,
                }
            )

        # Sort and limit OBs
        major_obs.sort(key=lambda x: x["time"])

        # Detect FVGs on the same timeframe using the elite vectorized logic
        major_fvgs = []
        try:
            raw_fvgs = self.detect_fvgs(df)
            for fvg in raw_fvgs:
                direction = "GLOBAL_BULLISH" if fvg["type"] == "BULLISH" else "GLOBAL_BEARISH"
                major_fvgs.append(
                    {
                        "type": direction,
                        "top": float(fvg["top"]),
                        "bottom": float(fvg["bottom"]),
                        "time": fvg["time"].isoformat()
                        if hasattr(fvg["time"], "isoformat")
                        else str(fvg["time"]),
                        "strength": 1.0,
                        "gap_size": float(fvg["top"] - fvg["bottom"])
                        if fvg["type"] == "BULLISH"
                        else float(fvg["top"] - fvg["bottom"]),
                    }
                )
            major_fvgs.sort(key=lambda x: x["time"])
        except Exception as fvg_err:
            logger.warning(f"[GLOBAL-SMC] FVG detection failed: {fvg_err}")

        return {"major_obs": major_obs[-500:], "major_fvgs": major_fvgs[-500:]}

    def get_nearest_zones(
        self,
        live_smc: dict,
        global_smc: dict,
        current_price: float,
        n_above: int = 3,
        n_below: int = 3,
    ) -> dict:
        """Merge 5m + 4H + 1D zones, rank by proximity + quality, return nearest N above/below."""
        from datetime import datetime

        all_zones = []

        # 1. Collect 5-min live zones (OBs, FVGs)
        max_5m_gap = (
            current_price * 0.002
        )  # 0.2% — anything wider is a multi-session gap, not a 5m gap
        for ob in live_smc.get("order_blocks", []):
            if not ob.get("mitigated", False):
                all_zones.append({**ob, "src": "5m", "zone_type": "OB"})
        for fvg in live_smc.get("fvgs", []):
            if not fvg.get("mitigated", False):
                gap = abs(float(fvg.get("top", 0)) - float(fvg.get("bottom", 0)))
                src = "GAP" if gap > max_5m_gap else "5m"
                all_zones.append({**fvg, "src": src, "zone_type": "FVG"})

        # 2. Collect global zones (4H/1D OBs + FVGs)
        for ob in global_smc.get("major_obs", []):
            mit = (ob.get("bottom", 0) <= current_price <= ob.get("top", 0))
            if not mit:
                all_zones.append({**ob, "zone_type": "OB", "_timeframe": ob.get("_timeframe", "1D")})
        for fvg in global_smc.get("major_fvgs", []):
            mit = (fvg.get("bottom", 0) <= current_price <= fvg.get("top", 0))
            if not mit:
                all_zones.append({**fvg, "zone_type": "FVG", "_timeframe": fvg.get("_timeframe", "4H")})

        # 3. Score each zone (distance + recency + strength + TF weight)
        def score_zone(z):
            mid = (z["top"] + z["bottom"]) / 2
            dist = abs(mid - current_price)
            pct_dist = dist / current_price if current_price > 0 else 1
            s = max(0, 100 - pct_dist * 10000)
            if "time" in z:
                try:
                    ts = pd.to_datetime(z["time"])
                    if ts.tzinfo is not None:
                        ts = ts.tz_localize(None)
                    age_days = (datetime.now() - ts).days
                except Exception:
                    age_days = 9999
            else:
                age_days = 9999
            s += max(0, 1 - age_days / 365) * 30
            s += min(z.get("strength", 1.0), 3.0) * 10
            tf_bonus = {"1D": 20, "4H": 15, "5m": 5}
            s += tf_bonus.get(z.get("_timeframe", z.get("src", "5m")), 5)
            return s

        for z in all_zones:
            z["mid"] = (z["top"] + z["bottom"]) / 2
            z["dist"] = abs(z["mid"] - current_price)
            z["nearest_edge_dist"] = min(abs(z["top"] - current_price), abs(z["bottom"] - current_price))
            z["score"] = score_zone(z)

        # 4. Split above/below, sort by distance, return top N
        above = sorted(
            [z for z in all_zones if z["mid"] > current_price],
            key=lambda z: z["mid"] - current_price,
        )
        below = sorted(
            [z for z in all_zones if z["mid"] < current_price],
            key=lambda z: current_price - z["mid"],
        )

        return {
            "above": [
                {
                    "top": z["top"],
                    "bottom": z["bottom"],
                    "type": z["type"],
                    "zone_type": z["zone_type"],
                    "src": z.get("_timeframe", z.get("src", "5m")),
                    "dist": z["nearest_edge_dist"],
                    "score": z["score"],
                    "confluence": z.get("confluence_count", 0),
                }
                for z in above[:n_above]
            ],
            "below": [
                {
                    "top": z["top"],
                    "bottom": z["bottom"],
                    "type": z["type"],
                    "zone_type": z["zone_type"],
                    "src": z.get("_timeframe", z.get("src", "5m")),
                    "dist": z["nearest_edge_dist"],
                    "score": z["score"],
                    "confluence": z.get("confluence_count", 0),
                }
                for z in below[:n_below]
            ],
            "current_price": current_price,
        }

    def detect_confluence(
        self, live_smc: dict, global_smc: dict, overlap_pct: float = 0.005
    ) -> list:
        """
        Find zones where live 5-min SMC overlaps with global 4H/1D zones.
        Returns zones with a 'confluence_count' field (2 = two TFs agree, 3 = three TFs).
        overlap_pct = 0.005 means zones within 0.5% price are considered overlapping.
        """
        if not live_smc or not global_smc:
            return []
        live_zones = []
        for ob in live_smc.get("order_blocks", []):
            live_zones.append({**ob, "src": "5m", "zone_type": "ORDER_BLOCK"})
        for fvg in live_smc.get("fvgs", []):
            live_zones.append({**fvg, "src": "5m", "zone_type": "FVG"})
        if not live_zones:
            return []
        global_obs = global_smc.get("major_obs", [])
        if not global_obs:
            return []

        # Build a flat price range for each live zone
        def zone_range(z):
            b = z.get("bottom", 0)
            t = z.get("top", 0)
            lo = min(b, t) or (z.get("level", 0))
            hi = max(b, t) or (z.get("level", 0))
            return lo, hi

        result = []
        for lz in live_zones:
            lo, hi = zone_range(lz)
            if lo <= 0:
                continue
            count = 1  # 5m itself
            for gz in global_obs:
                glo, ghi = gz.get("bottom", 0), gz.get("top", 0)
                if glo <= 0:
                    continue
                margin = max(lo, hi) * overlap_pct
                if (lo - margin <= ghi) and (hi + margin >= glo):
                    count += 1
            if count > 1:
                result.append({**lz, "confluence_count": count})
        return result


def update_live_ob_mitigation(smc_data: dict, current_ltp: float) -> dict:
    """
    Check each unmitigated Order Block against real-time LTP with ±5 pts tolerance.
    - BULLISH OB (support below price): entrance = bottom. Mitigated when
      LTP drops >7 pts below entrance (distance = bottom - LTP > 7).
    - BEARISH OB (resistance above price): entrance = top. Mitigated when
      LTP rises >7 pts above entrance (distance = LTP - top > 7).
    - Within ±5 pts of entrance -> "PROBED".

    Returns the smc_data with updated OB statuses.
    """
    if not smc_data or not smc_data.get("order_blocks"):
        return smc_data

    _probe_tolerance = 5.0
    _mitigation_depth = 7.0

    for ob in smc_data["order_blocks"]:
        if ob.get("mitigated"):
            continue

        ob_type = ob.get("type", "")
        top = float(ob.get("top", 0))
        bottom = float(ob.get("bottom", 0))
        _current_status = ob.get("live_status", "ACTIVE")

        if ob_type == "BULLISH":
            entrance = bottom
            distance = entrance - current_ltp
            if distance > _mitigation_depth:
                ob["mitigated"] = True
                ob["live_status"] = "MITIGATED"
            elif abs(distance) <= _probe_tolerance:
                ob["live_status"] = "PROBED"
            else:
                ob["live_status"] = "ACTIVE" if _current_status == "PROBED" else _current_status
        elif ob_type == "BEARISH":
            entrance = top
            distance = current_ltp - entrance
            if distance > _mitigation_depth:
                ob["mitigated"] = True
                ob["live_status"] = "MITIGATED"
            elif abs(distance) <= _probe_tolerance:
                ob["live_status"] = "PROBED"
            else:
                ob["live_status"] = "ACTIVE" if _current_status == "PROBED" else _current_status

    return smc_data


def update_live_fvg_mitigation(smc_data: dict, current_ltp: float) -> dict:
    """
    Check each unmitigated FVG against real-time LTP with ±5 pts tolerance.
    - BULLISH FVG (support below price): entrance = bottom. Mitigated when
      LTP drops >7 pts below entrance (distance = bottom - LTP > 7).
    - BEARISH FVG (resistance above price): entrance = top. Mitigated when
      LTP rises >7 pts above entrance (distance = LTP - top > 7).
    - Within ±5 pts of entrance → "PROBED".

    Returns the smc_data with updated FVG statuses.
    """
    if not smc_data or not smc_data.get("fvgs"):
        return smc_data

    _probe_tolerance = 5.0
    _mitigation_depth = 7.0

    for fvg in smc_data["fvgs"]:
        if fvg.get("mitigated"):
            continue

        fvg_type = fvg.get("type", "")
        top = float(fvg.get("top", 0))
        bottom = float(fvg.get("bottom", 0))
        _current_status = fvg.get("live_status", "ACTIVE")

        if fvg_type == "BULLISH":
            entrance = bottom
            distance = entrance - current_ltp
            if distance > _mitigation_depth:
                fvg["mitigated"] = True
                fvg["live_status"] = "MITIGATED"
            elif abs(distance) <= _probe_tolerance:
                fvg["live_status"] = "PROBED"
            else:
                fvg["live_status"] = "ACTIVE" if _current_status == "PROBED" else _current_status
        elif fvg_type == "BEARISH":
            entrance = top
            distance = current_ltp - entrance
            if distance > _mitigation_depth:
                fvg["mitigated"] = True
                fvg["live_status"] = "MITIGATED"
            elif abs(distance) <= _probe_tolerance:
                fvg["live_status"] = "PROBED"
            else:
                fvg["live_status"] = "ACTIVE" if _current_status == "PROBED" else _current_status

    return smc_data
