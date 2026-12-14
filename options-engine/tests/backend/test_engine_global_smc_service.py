import sys
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import MagicMock

import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.global_smc_service import compute_global_smc

SYMBOL = "NIFTY"
TOKEN = "99926000"
NOW = datetime.now(timezone.utc)


def _make_ohlc_df(n=100):
    times = pd.date_range("2026-01-01 09:15", periods=n, freq="15min", tz="Asia/Kolkata")
    return pd.DataFrame({
        "time": times,
        "open": [20000 + i * 2 for i in range(n)],
        "high": [20050 + i * 2 for i in range(n)],
        "low": [19950 + i * 2 for i in range(n)],
        "close": [20010 + i * 2 for i in range(n)],
        "volume": [5000 + i * 10 for i in range(n)],
    })


@pytest.fixture
def mock_db():
    db = MagicMock()
    db.get_latest_candle_time.return_value = NOW
    db.get_global_smc_cache.return_value = None
    db.ensure_global_smc_table.return_value = None
    return db


@pytest.fixture
def mock_generator():
    gen = MagicMock()
    gen.smc_extractor.analyze_global_structure.return_value = {
        "major_obs": [{"time": "2026-05-27T10:00", "type": "supply", "strength": 5}],
        "major_fvgs": [],
    }
    return gen


@pytest.fixture
def ticker_map():
    return {}


def test_returns_empty_when_no_active_symbol(mock_db, mock_generator, ticker_map):
    result = compute_global_smc(mock_db, mock_generator, ticker_map, None, None, [])
    assert result == {"major_obs": [], "major_fvgs": []}


def test_returns_empty_when_latest_candle_none(mock_db, mock_generator, ticker_map):
    mock_db.get_latest_candle_time.return_value = None
    result = compute_global_smc(mock_db, mock_generator, ticker_map, SYMBOL, TOKEN, [])
    assert result == {}


def test_uses_cached_data_when_fresh(mock_db, mock_generator, ticker_map):
    cached_data = {
        "major_obs": [{"time": "2026-05-27T10:00", "type": "supply", "strength": 5}],
        "major_fvgs": [],
    }
    mock_db.get_global_smc_cache.return_value = {
        "last_candle_time": NOW,
        "smc_data": cached_data,
    }
    df = _make_ohlc_df(600)
    mock_db.get_optimized_ohlc.return_value = df
    result = compute_global_smc(mock_db, mock_generator, ticker_map, SYMBOL, TOKEN, [])
    assert SYMBOL not in result
    assert result.get("major_obs", [])  # merged result


def test_computes_when_no_cache(mock_db, mock_generator, ticker_map):
    mock_db.get_optimized_ohlc.return_value = _make_ohlc_df(600)
    result = compute_global_smc(mock_db, mock_generator, ticker_map, SYMBOL, TOKEN, [])
    assert result.get("major_obs", [])  # merged result
    assert result.get("major_fvgs", []) is not None


def test_insufficient_data_returns_empty_structure(mock_db, mock_generator, ticker_map):
    mock_db.get_optimized_ohlc.return_value = _make_ohlc_df(10)
    result = compute_global_smc(mock_db, mock_generator, ticker_map, SYMBOL, TOKEN, [])
    assert result == {"major_obs": [], "major_fvgs": []}


def test_handles_exception_generates_empty(mock_db, mock_generator, ticker_map):
    mock_db.get_optimized_ohlc.side_effect = ValueError("DB error")
    result = compute_global_smc(mock_db, mock_generator, ticker_map, SYMBOL, TOKEN, [])
    assert result == {}
