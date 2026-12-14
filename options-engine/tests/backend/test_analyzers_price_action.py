import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from src.strategies.analyzers.price_action import compute_price_score_adjustment


def _make_df(close_values, high_values=None, low_values=None):
    n = len(close_values)
    high = high_values or [c * 1.01 for c in close_values]
    low = low_values or [c * 0.99 for c in close_values]
    df = pd.DataFrame({
        "open": [c * 0.995 for c in close_values],
        "high": high,
        "low": low,
        "close": close_values,
    })
    df.index = pd.date_range("2026-05-27 09:15", periods=n, freq="5min", tz="Asia/Kolkata")
    return df


def test_bullish_aligned_gets_boost():
    df = _make_df([20000 + i * 10 for i in range(30)])
    current_price = df["close"].iloc[-1]
    adj, pros, cons = compute_price_score_adjustment(df, current_price, "BULLISH_TRENDING")
    assert adj == 10
    assert "Price aligned" in pros


def test_bullish_overextended_boost_cancelled():
    df = _make_df([20000 + i * 60 for i in range(30)])
    current_price = df["close"].iloc[-1]
    adj, pros, cons = compute_price_score_adjustment(df, current_price, "BULLISH_TRENDING")
    assert adj == 0
    assert any("Overextended" in c for c in cons)


def test_bullish_below_twap_ema_stress():
    # Uptrend then a sharp drop — current price well below TWAP and EMA20
    values = [20000 + i * 15 for i in range(25)] + [19900]
    df = _make_df(values)
    current_price = 19900
    adj, pros, cons = compute_price_score_adjustment(df, current_price, "BULLISH_TRENDING")
    assert adj == -5
    assert any("Price Action Stress" in c for c in cons)


def test_bearish_aligned_gets_boost():
    df = _make_df([21000 - i * 10 for i in range(30)])
    current_price = df["close"].iloc[-1]
    adj, pros, cons = compute_price_score_adjustment(df, current_price, "BEARISH_TRENDING")
    assert adj == 10
    assert "Price aligned" in pros


def test_bearish_overextended_boost_cancelled():
    df = _make_df([21000 - i * 60 for i in range(30)])
    current_price = df["close"].iloc[-1]
    adj, pros, cons = compute_price_score_adjustment(df, current_price, "BEARISH_TRENDING")
    assert adj == 0
    assert any("Overextended" in c for c in cons)


def test_bearish_above_twap_ema_stress():
    # Downtrend then a sharp spike — current price well above TWAP and EMA20
    values = [20000 - i * 15 for i in range(25)] + [20300]
    df = _make_df(values)
    current_price = 20300
    adj, pros, cons = compute_price_score_adjustment(df, current_price, "BEARISH_TRENDING")
    assert adj == -5
    assert any("Price Action Stress" in c for c in cons)


def test_short_dataframe_returns_zero():
    df = _make_df([20000] * 5)
    adj, pros, cons = compute_price_score_adjustment(df, 20000, "BULLISH")
    assert adj == 0
    assert pros == []
    assert cons == []
