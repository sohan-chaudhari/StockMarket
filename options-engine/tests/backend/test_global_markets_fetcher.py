"""
Unit tests for GlobalMarketsFetcher._fetch_with_retry
Tests the NaN row dropping, defensive column iteration, and change guard.
"""

import numpy as np
import pandas as pd
import pytest
from unittest.mock import patch

from src.data.global_markets_fetcher import GlobalMarketsFetcher


def _make_multiindex_df(data_rows, ticker="^GSPC"):
    """Build a MultiIndex DataFrame simulating yfinance output for a single ticker."""
    columns = pd.MultiIndex.from_tuples([
        ("Open", ticker), ("High", ticker), ("Low", ticker),
        ("Close", ticker), ("Volume", ticker),
    ])
    dates = pd.date_range("2026-06-08", periods=len(data_rows), freq="D")
    return pd.DataFrame(data_rows, index=dates, columns=columns)


def _make_flat_df(data_rows):
    """Build a flat-Index DataFrame (older yfinance format)."""
    columns = ["Open", "High", "Low", "Close", "Volume"]
    dates = pd.date_range("2026-06-08", periods=len(data_rows), freq="D")
    return pd.DataFrame(data_rows, index=dates, columns=columns)


# ── Normal MultiIndex (no NaN) ──────────────────────────────────────────────

def test_normal_multiindex():
    """MultiIndex with all valid rows — prices and change are parsed."""
    rows = [
        [5000.0, 5020.0, 4980.0, 5010.0, 1_000_000],
        [5020.0, 5050.0, 5010.0, 5040.0, 1_100_000],
    ]
    df = _make_multiindex_df(rows)

    with patch("yfinance.download", return_value=df):
        result = GlobalMarketsFetcher()._fetch_with_retry("sp500", "^GSPC")

    assert result is not None
    assert result["close"] == 5040.0
    assert result["open"] == 5020.0
    # change = ((5040 - 5010) / 5010) * 100 ≈ 0.6 (fetcher rounds to 2 d.p.)
    assert result["change"] == 0.6


# ── NaN trailing row (MultiIndex) ────────────────────────────────────────────

def test_nan_trailing_row():
    """Last row has NaN Close — should be dropped; valid row at index -2 used."""
    rows = [
        [5000.0, 5020.0, 4980.0, 5010.0, 1_000_000],
        [5020.0, 5050.0, 5010.0, 5040.0, 1_100_000],
        [np.nan, np.nan, np.nan, np.nan, 1_200_000],  # today, not closed
    ]
    df = _make_multiindex_df(rows)

    with patch("yfinance.download", return_value=df):
        result = GlobalMarketsFetcher()._fetch_with_retry("sp500", "^GSPC")

    assert result is not None
    assert result["close"] == 5040.0  # from row -2 (the last valid row)
    assert result["change"] == 0.6


def test_multiple_nan_trailers():
    """Multiple trailing NaN rows — all dropped, penultimate valid row used."""
    rows = [
        [5000.0, 5020.0, 4980.0, 5010.0, 1_000_000],
        [5020.0, 5050.0, 5010.0, 5040.0, 1_100_000],
        [np.nan, np.nan, np.nan, np.nan, 1_200_000],
        [np.nan, np.nan, np.nan, np.nan, 1_300_000],
    ]
    df = _make_multiindex_df(rows)

    with patch("yfinance.download", return_value=df):
        result = GlobalMarketsFetcher()._fetch_with_retry("sp500", "^GSPC")

    assert result is not None
    assert result["close"] == 5040.0


# ── All NaN rows ────────────────────────────────────────────────────────────

def test_all_nan_rows():
    """All rows have NaN Close — ValueError re-raised after retries exhausted."""
    rows = [
        [np.nan, np.nan, np.nan, np.nan, 1_000_000],
        [np.nan, np.nan, np.nan, np.nan, 1_100_000],
    ]
    df = _make_multiindex_df(rows)

    with patch("yfinance.download", return_value=df):
        with pytest.raises(ValueError, match="No valid candles"):
            GlobalMarketsFetcher()._fetch_with_retry("sp500", "^GSPC")


# ── Flat columns (no MultiIndex) ────────────────────────────────────────────

def test_flat_columns():
    """Flat Index (older yfinance format) — prices parsed correctly."""
    rows = [
        [5000.0, 5020.0, 4980.0, 5010.0, 1_000_000],
        [5020.0, 5050.0, 5010.0, 5040.0, 1_100_000],
    ]
    df = _make_flat_df(rows)

    with patch("yfinance.download", return_value=df):
        result = GlobalMarketsFetcher()._fetch_with_retry("sp500", "^GSPC")

    assert result is not None
    assert result["close"] == 5040.0
    assert result["change"] == 0.6


def test_flat_columns_nan_trailer():
    """Flat Index with trailing NaN row — dropped; valid close used."""
    rows = [
        [5000.0, 5020.0, 4980.0, 5010.0, 1_000_000],
        [5020.0, 5050.0, 5010.0, 5040.0, 1_100_000],
        [np.nan, np.nan, np.nan, np.nan, 1_200_000],
    ]
    df = _make_flat_df(rows)

    with patch("yfinance.download", return_value=df):
        result = GlobalMarketsFetcher()._fetch_with_retry("sp500", "^GSPC")

    assert result is not None
    assert result["close"] == 5040.0


# ── Single valid row after drop ─────────────────────────────────────────────

def test_single_valid_after_drop():
    """After dropping NaN rows, only 1 valid row remains — close parsed, change=0."""
    rows = [
        [5000.0, 5020.0, 4980.0, 5010.0, 1_000_000],
        [np.nan, np.nan, np.nan, np.nan, 1_100_000],
    ]
    df = _make_multiindex_df(rows)

    with patch("yfinance.download", return_value=df):
        result = GlobalMarketsFetcher()._fetch_with_retry("sp500", "^GSPC")

    assert result is not None
    assert result["close"] == 5010.0
    assert result["change"] == 0.0  # no prev_close available


# ── Change guard: close=0, prev_close>0 ─────────────────────────────────────

def test_change_guard():
    """
    If close is 0 but prev_close > 0 (parsing edge case),
    change should be 0.0, NOT -100%.
    """
    rows = [
        [5000.0, 5020.0, 4980.0, 5070.0, 1_000_000],
        [np.nan, np.nan, np.nan, 0.0, 1_100_000],
    ]
    df = _make_multiindex_df(rows)

    with patch("yfinance.download", return_value=df):
        result = GlobalMarketsFetcher()._fetch_with_retry("sp500", "^GSPC")

    assert result is not None
    assert result["close"] == 0.0
    assert result["change"] == 0.0, f"Expected 0.0, got {result['change']} (would be -100%)"


# ── Empty DataFrame ─────────────────────────────────────────────────────────

def test_empty_data():
    """Empty DataFrame — ValueError re-raised after retries exhausted."""
    df = _make_multiindex_df([])

    with patch("yfinance.download", return_value=df):
        with pytest.raises(ValueError, match="No data returned"):
            GlobalMarketsFetcher()._fetch_with_retry("sp500", "^GSPC")
