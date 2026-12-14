"""
Discount/Premium zone detection — added 2026-07-10 as part of the SL/TP
source-list redesign (see CLAUDE.md "Redesign SL/TP source list").

Classic SMC idea: buying in the cheaper (discount) half of a recent trading
range has better risk/reward than chasing into the richer (premium) half,
and vice versa for shorts. No equivalent existed anywhere in this repo
before this file (the only near-relative was an unrelated ad hoc fallback
inside signal_generator.py's structure-quality calculation, which only fires
when SMC structure quality is exactly 0 and isn't reusable as a general
utility).
"""

import pandas as pd


def calculate_discount_zone(df: pd.DataFrame, window: int = 100) -> float | None:
    """
    Return the current close's position within the rolling [window]-bar
    high/low range, as a 0.0-1.0 fraction (0 = at the range low / deepest
    discount, 1 = at the range high / richest premium, 0.5 = equilibrium).

    Returns None if there isn't enough data to form a meaningful range.
    """
    if df is None or df.empty or len(df) < 10:
        return None
    lookback = df.tail(window)
    range_high = float(lookback["high"].max())
    range_low = float(lookback["low"].min())
    if range_high <= range_low:
        return None
    current_close = float(df["close"].iloc[-1])
    fib_level = (current_close - range_low) / (range_high - range_low)
    return max(0.0, min(1.0, fib_level))
