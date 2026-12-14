import logging

import pandas as pd

logger = logging.getLogger("price_action")


def compute_price_score_adjustment(
    ohlc_df: pd.DataFrame,
    current_price: float,
    regime: str,
) -> tuple:
    price_score_adjustment = 0
    pros = []
    cons = []

    if len(ohlc_df) < 20:
        return price_score_adjustment, pros, cons

    ema_20 = ohlc_df["close"].ewm(span=20, adjust=False).mean().iloc[-1]

    if not pd.api.types.is_datetime64_any_dtype(ohlc_df.index):
        try:
            ohlc_df.index = pd.to_datetime(ohlc_df.index)
        except (pd.errors.ParserError, TypeError) as e:
            logger.warning(f"Timezone conversion failed (non-fatal): {e}")
        except Exception as e:
            logger.error(f"Unexpected error in timezone conversion: {e}")

    if pd.api.types.is_datetime64_any_dtype(ohlc_df.index):
        idx_tz = ohlc_df.index.tz
        if idx_tz is not None:
            today = pd.Timestamp.now(tz=idx_tz).normalize()
        else:
            today = pd.Timestamp.now().normalize()
        today_df = ohlc_df[ohlc_df.index.normalize() == today]
        if today_df.empty:
            today_df = ohlc_df.tail(75)
    else:
        today_df = ohlc_df.tail(75)

    if not today_df.empty:
        typical_price = (today_df["high"] + today_df["low"] + today_df["close"]) / 3
        twap = typical_price.mean()
    else:
        twap = current_price

    if "BULLISH" in regime:
        if current_price < twap and current_price < ema_20:
            price_score_adjustment = -5
            cons.append(
                f"Price Action Stress: Below TWAP ({twap:.1f}) & EMA20 ({ema_20:.1f})"
            )
        elif current_price > twap and current_price > ema_20:
            price_score_adjustment = 10
            dist_ema = (current_price - ema_20) / ema_20 * 100
            if dist_ema > 2.5:
                price_score_adjustment = 0
                cons.append(f"Overextended: EMA gap {dist_ema:.1f}%")
            else:
                pros.append("Price aligned")
    elif "BEARISH" in regime:
        if current_price > twap and current_price > ema_20:
            price_score_adjustment = -5
            cons.append(
                f"Price Action Stress: Above TWAP ({twap:.1f}) & EMA20 ({ema_20:.1f})"
            )
        elif current_price < twap and current_price < ema_20:
            price_score_adjustment = 10
            dist_ema = (ema_20 - current_price) / ema_20 * 100
            if dist_ema > 2.5:
                price_score_adjustment = 0
                cons.append(f"Overextended: EMA gap {dist_ema:.1f}%")
            else:
                pros.append("Price aligned")

    return price_score_adjustment, pros, cons
