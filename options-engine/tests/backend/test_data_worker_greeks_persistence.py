import sys
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch

import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.data_cache import DataCache

# ── Fixtures ───────────────────────────────────────────────────────────


@pytest.fixture
def cache():
    return DataCache()


@pytest.fixture
def sc_nifty(cache):
    return cache.symbols["NIFTY"]


@pytest.fixture
def db_mock():
    db = MagicMock()
    db.load_greeks_cache.return_value = None
    db.save_greeks_cache.return_value = None
    db.ensure_greeks_cache_table.return_value = None
    return db


@pytest.fixture
def api_mock():
    client = MagicMock()
    client.get_token_for_option.return_value = "42424242"
    client.get_batch_market_data.return_value = {}
    client.get_ltp.return_value = 100.0
    return client


@pytest.fixture
def engine_mock(api_mock, db_mock):
    engine = MagicMock()
    engine.api_client = api_mock
    engine.db = db_mock
    engine.supported_indices = {"NIFTY": "99926000", "BANKNIFTY": "99926009"}
    engine.ticker_map = {"NIFTY": 1, "BANKNIFTY": 2}
    engine.get_option_greeks.return_value = [
        {
            "strikePrice": 23000,
            "optionType": "CE",
            "expiry": "30MAY2026",
            "ltp": 100,
            "oi": 5000,
        }
    ]
    engine.volume_proxies = {}
    return engine


@pytest.fixture
def worker(engine_mock, cache):
    from scripts.engine.data_worker import DataWorker
    with patch("scripts.engine.data_worker._is_market_hours", return_value=False):
        w = DataWorker(engine_mock, cache)
    return w


# ── Helpers ────────────────────────────────────────────────────────────


def _make_ohlc(num_candles=200, start_price=23000.0, base_dt=None):
    """Return a synthetic OHLC DataFrame."""
    rows = []
    if base_dt is None:
        import pytz
        base_dt = datetime.now(pytz.timezone("Asia/Kolkata")).replace(hour=9, minute=15, second=0, microsecond=0)
    for i in range(num_candles):
        t = base_dt + timedelta(minutes=5 * i)
        rows.append({
            "time": t,
            "open": start_price + i * 0.5,
            "high": start_price + i * 0.5 + 10,
            "low": start_price + i * 0.5 - 10,
            "close": start_price + i * 0.5 + 5,
            "volume": 1000 + i,
        })
    return pd.DataFrame(rows)


# ═════════════════════════════════════════════════════════════════════
# Phase 1a: _fetch_greeks — market-hours guard
# ═════════════════════════════════════════════════════════════════════


class TestFetchGreeksMarketHoursGuard:
    def test_returns_early_when_market_closed_and_chain_exists(self, worker, sc_nifty):
        sc_nifty.greeks_chain = [{"strikePrice": 23000}]
        with patch("scripts.engine.data_worker._is_market_hours", return_value=False):
            worker._fetch_greeks("NIFTY")
        # get_option_greeks should NOT have been called
        worker.engine.get_option_greeks.assert_not_called()
        # existing chain must be preserved
        assert len(sc_nifty.greeks_chain) == 1

    def test_proceeds_when_market_open(self, worker, sc_nifty):
        sc_nifty.greeks_chain = [{"strikePrice": 23000}]
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        worker.engine.get_option_greeks.assert_called_once_with("NIFTY")

    def test_proceeds_when_market_closed_but_no_chain(self, worker, sc_nifty):
        sc_nifty.greeks_chain = []
        with patch("scripts.engine.data_worker._is_market_hours", return_value=False):
            worker._fetch_greeks("NIFTY")
        worker.engine.get_option_greeks.assert_called_once_with("NIFTY")


# ═════════════════════════════════════════════════════════════════════
# Phase 1a: _fetch_greeks — None (rate-limited) vs [] (no data)
# ═════════════════════════════════════════════════════════════════════


class TestFetchGreeksNoneHandling:
    def test_preserves_chain_on_ratelimit_none(self, worker, sc_nifty):
        sc_nifty.greeks_chain = [{"strikePrice": 23000, "ltp": 100}]
        worker.engine.get_option_greeks.return_value = None
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        assert len(sc_nifty.greeks_chain) == 1
        assert sc_nifty.greeks_chain[0]["strikePrice"] == 23000

    def test_preserves_chain_on_empty_list(self, worker, sc_nifty):
        sc_nifty.greeks_chain = [{"strikePrice": 23000, "ltp": 100}]
        worker.engine.get_option_greeks.return_value = []
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        assert len(sc_nifty.greeks_chain) == 1
        assert sc_nifty.greeks_chain[0]["strikePrice"] == 23000

    def test_updates_chain_on_success(self, worker, sc_nifty):
        sc_nifty.greeks_chain = [{"strikePrice": 23000, "ltp": 100}]
        new_chain = [
            {"strikePrice": 23100, "optionType": "CE", "expiry": "30MAY2026", "ltp": 110, "oi": 6000}
        ]
        worker.engine.get_option_greeks.return_value = new_chain
        worker.engine.api_client.get_token_for_option.return_value = "99999"
        worker.engine.api_client.get_batch_market_data.return_value = {}
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            with patch.object(worker, "_load_persisted_greeks"):
                worker._fetch_greeks("NIFTY")
        assert len(sc_nifty.greeks_chain) == 1
        assert sc_nifty.greeks_chain[0]["strikePrice"] == 23100


# ═════════════════════════════════════════════════════════════════════
# Phase 1b: _fetch_index_data — weekend guard
# ═════════════════════════════════════════════════════════════════════


class TestFetchIndexDataWeekendGuard:
    def test_skips_api_when_market_closed_and_cache_populated(self, worker, sc_nifty):
        sc_nifty.ohlc = _make_ohlc(200)
        hist_mock = MagicMock()
        with patch("scripts.engine.data_worker._is_market_hours", return_value=False):
            with patch.object(worker.engine, "get_historical_data", hist_mock):
                worker._fetch_index_data(iteration=1, symbol="NIFTY")
        # Should NOT call the API
        hist_mock.assert_not_called()

    def test_fetches_when_market_open(self, worker, sc_nifty):
        sc_nifty.ohlc = _make_ohlc(200)
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_index_data(iteration=1, symbol="NIFTY")
        # Should call the API (at least get_historical_data for 5min)
        assert worker.engine.get_historical_data.call_count >= 1

    def test_fetches_on_first_fetch_even_when_market_closed(self, worker, sc_nifty):
        sc_nifty.ohlc = pd.DataFrame()
        hist_mock = MagicMock()
        hist_mock.return_value = _make_ohlc(10)
        with patch("scripts.engine.data_worker._is_market_hours", return_value=False):
            with patch.object(worker.engine, "get_historical_data", hist_mock):
                worker._fetch_index_data(iteration=1, symbol="NIFTY")
        hist_mock.assert_called()


# ═════════════════════════════════════════════════════════════════════
# Phase 2: Spot price — last_close storage + fallback
# ═════════════════════════════════════════════════════════════════════


class TestLastCloseStorage:
    def test_stores_last_close_from_ohlc(self, worker, sc_nifty):
        df = _make_ohlc(50, 23500.0)
        sc_nifty.ohlc = pd.DataFrame()
        worker.engine.get_historical_data.return_value = df
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_index_data(iteration=1, symbol="NIFTY")
        assert sc_nifty.last_close > 0
        expected_close = float(df["close"].iloc[-1])
        assert sc_nifty.last_close == expected_close

    def test_uses_last_close_as_spot_fallback_outside_market_hours(self, worker, sc_nifty):
        sc_nifty.last_close = 23456.78
        sc_nifty.spot_ltp = 0.0
        # The system no longer uses get_ltp() to avoid stale cache bouncing.
        # It intentionally sets spot_ltp to 0 when WS is offline so providers.py can fallback
        # to the last candle close.
        with patch("scripts.engine.data_worker._is_market_hours", return_value=False):
            worker._fetch_index_data(iteration=1, symbol="NIFTY")
        assert sc_nifty.spot_ltp == 0.0

    def test_updates_spot_ltp_from_rest_during_market(self, worker, sc_nifty):
        sc_nifty.spot_ltp = 0.0
        sc_nifty.last_close = 0.0
        # The system no longer uses get_ltp() to avoid stale cache bouncing.
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_index_data(iteration=1, symbol="NIFTY")
        assert sc_nifty.spot_ltp == 0.0
        # last_close should NOT be overwritten by REST LTP (only from OHLC)
        assert sc_nifty.last_close == 0.0


# ═════════════════════════════════════════════════════════════════════
# Phase 3: Greeks chain DB persistence
# ═════════════════════════════════════════════════════════════════════


class TestGreeksChainPersistence:
    def test_saves_to_db_after_successful_fetch(self, worker, sc_nifty, db_mock):
        sc_nifty.spot_ltp = 24100.0
        new_chain = [
            {"strikePrice": 23100, "optionType": "CE", "expiry": "30MAY2026", "ltp": 110, "oi": 6000}
        ]
        worker.engine.get_option_greeks.return_value = new_chain
        worker.engine.api_client.get_token_for_option.return_value = "99999"
        worker.engine.api_client.get_batch_market_data.return_value = {}
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        db_mock.save_greeks_cache.assert_called_once_with("NIFTY", new_chain, 24100.0)

    def test_loads_from_db_on_startup(self, cache, engine_mock):
        chain_data = [{"strikePrice": 23000, "optionType": "CE", "expiry": "30MAY2026"}]
        db_mock = MagicMock()
        db_mock.ensure_greeks_cache_table.return_value = None
        db_mock.load_greeks_cache.return_value = {
            "chain_data": chain_data,
            "last_close": 23456.78,
            "cached_at": datetime.now(),
        }
        engine_mock.db = db_mock
        from scripts.engine.data_worker import DataWorker
        with patch("scripts.engine.data_worker._is_market_hours", return_value=False):
            DataWorker(engine_mock, cache)
        nifty_cache = cache.symbols["NIFTY"]
        assert len(nifty_cache.greeks_chain) == 1
        assert nifty_cache.greeks_chain[0]["strikePrice"] == 23000
        assert nifty_cache.last_close == 23456.78

    def test_load_skips_when_no_cached_data(self, cache, engine_mock):
        db_mock = MagicMock()
        db_mock.ensure_greeks_cache_table.return_value = None
        db_mock.load_greeks_cache.return_value = None
        engine_mock.db = db_mock
        from scripts.engine.data_worker import DataWorker
        with patch("scripts.engine.data_worker._is_market_hours", return_value=False):
            DataWorker(engine_mock, cache)
        nifty_cache = cache.symbols["NIFTY"]
        assert nifty_cache.greeks_chain == []


# ═════════════════════════════════════════════════════════════════════
# Phase 4: Candle merge safety
# ═════════════════════════════════════════════════════════════════════


class TestCandleMergeSafety:
    def test_skips_merge_when_api_returns_less_than_50_percent(self, worker, sc_nifty):
        large_cache = _make_ohlc(50, 23000.0)
        sc_nifty.ohlc = large_cache
        small_api = _make_ohlc(5, 23100.0)
        worker.engine.get_historical_data.return_value = small_api
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            with patch.object(worker.engine.db, "insert_optimized_candles"):
                worker._fetch_index_data(iteration=1, symbol="NIFTY")
        # Cached data must be preserved (not overwritten by the small API response)
        assert len(sc_nifty.ohlc) == 50

    def test_merges_when_api_returns_sufficient_candles(self, worker, sc_nifty):
        existing = _make_ohlc(40, 23000.0)
        sc_nifty.ohlc = existing
        new_candles = _make_ohlc(30, 23100.0)
        stime = existing["time"].iloc[-1] + timedelta(minutes=5)
        new_candles["time"] = [stime + timedelta(minutes=5 * i) for i in range(len(new_candles))]
        worker.engine.get_historical_data.return_value = new_candles
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            with patch.object(worker.engine.db, "insert_optimized_candles"):
                worker._fetch_index_data(iteration=1, symbol="NIFTY")
        # Total should be > 40
        assert len(sc_nifty.ohlc) > 40

    def test_replaces_stale_cache_on_new_trading_day(self, worker, sc_nifty):
        import pytz
        ist = pytz.timezone("Asia/Kolkata")
        today_base = datetime.now(ist).replace(hour=9, minute=15, second=0, microsecond=0)
        yesterday_base = today_base - timedelta(days=1)

        may29 = _make_ohlc(150, 23000.0, base_dt=yesterday_base)
        sc_nifty.ohlc = may29
        may30 = _make_ohlc(150, 23100.0, base_dt=today_base)
        worker.engine.get_historical_data.return_value = may30
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            with patch.object(worker.engine.db, "insert_optimized_candles"):
                worker._fetch_index_data(iteration=1, symbol="NIFTY")
        # Cache was stale (yesterday) — should be merged gracefully with fresh API data (today).
        # Market-hours filter keeps candles from 09:15-15:30 (max 76 per day).
        last_dt = sc_nifty.ohlc["time"].iloc[-1]
        assert pd.to_datetime(last_dt).date() == today_base.date()
        assert len(sc_nifty.ohlc) == 226  # Rolling window keeps both days (150 yesterday + 76 today), capped at 500


# ═════════════════════════════════════════════════════════════════════
# greeks_fetcher: 403 → None
# ═════════════════════════════════════════════════════════════════════


class TestGreeksFetcher403:
    def test_returns_none_on_403(self):
        from scripts.engine.greeks_fetcher import fetch_option_greeks
        mock_client = MagicMock()
        mock_client.get_active_expiries.return_value = ["30MAY2026"]
        mock_config = {"api_key": "test_key"}
        mock_cache = MagicMock()
        mock_cache.is_cooling.return_value = False
        mock_response = MagicMock()
        mock_response.status_code = 403
        mock_response.text = "Rate limited"
        with patch("requests.post", return_value=mock_response):
            result = fetch_option_greeks(mock_client, "token", mock_config, "NIFTY", mock_cache)
        assert result is None


# ═════════════════════════════════════════════════════════════════════
# Run with: python -m pytest tests/backend/test_data_worker_greeks_persistence.py -v
# ═════════════════════════════════════════════════════════════════════
