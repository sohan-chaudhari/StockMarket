import os
import sys

import pandas as pd
import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from src.strategies.analyzers.range_position import calculate_discount_zone


def _df(highs, lows, closes):
    return pd.DataFrame({"high": highs, "low": lows, "close": closes})


def test_at_range_low_is_zero():
    df = _df([110] * 20, [90] * 20, [90] * 19 + [90])
    assert calculate_discount_zone(df) == pytest.approx(0.0, abs=0.01)


def test_at_range_high_is_one():
    df = _df([110] * 20, [90] * 20, [90] * 19 + [110])
    assert calculate_discount_zone(df) == pytest.approx(1.0, abs=0.01)


def test_at_midpoint_is_half():
    df = _df([110] * 20, [90] * 20, [90] * 19 + [100])
    assert calculate_discount_zone(df) == pytest.approx(0.5, abs=0.01)


def test_none_when_too_little_data():
    df = _df([110] * 3, [90] * 3, [100] * 3)
    assert calculate_discount_zone(df) is None


def test_none_when_empty():
    assert calculate_discount_zone(pd.DataFrame()) is None
    assert calculate_discount_zone(None) is None


def test_none_when_range_is_degenerate():
    df = _df([100] * 20, [100] * 20, [100] * 20)
    assert calculate_discount_zone(df) is None


def test_only_uses_the_trailing_window():
    # 190 bars far away, last 10 bars form a tight range near 100 — window=10
    # should only look at the tail, not the whole history.
    highs = [500] * 190 + [101] * 10
    lows = [400] * 190 + [99] * 10
    closes = [450] * 190 + [99] * 9 + [100]
    df = _df(highs, lows, closes)
    result = calculate_discount_zone(df, window=10)
    assert result == pytest.approx(0.5, abs=0.05)
