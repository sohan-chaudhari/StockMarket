"""
Global Markets Fetcher - PHASE 1
Fetch 7 major global indices from yfinance concurrently
No external dependencies on NSE (yfinance only)
"""

import asyncio
import logging
import time
from datetime import datetime

import pandas as pd
import yfinance as yf

logger = logging.getLogger(__name__)


class GlobalMarketsFetcher:
    """
    Fetch global market prices from yfinance API
    Concurrent fetching of all 7 markets
    Auto-retry + cache fallback for reliability
    """

    SYMBOLS = {
        "sp500": "^GSPC",  # S&P 500 US equity index
        "nasdaq": "^IXIC",  # Nasdaq 100 (IT sector proxy)
        "dow": "^DJI",  # Dow Jones (broad market)
        "hang_seng": "^HSI",  # Hang Seng (China + Asia)
        "nikkei": "^N225",  # Nikkei (Japan sentiment)
        "brent": "BZ=F",  # Brent crude oil (European reference, inflation indicator)
        "dxy": "UUP",  # Invesco USD Index ETF (dollar strength proxy - FII flow indicator)
    }

    def __init__(self):
        self.cache = {}
        self.last_update = {}
        self.error_count = {}
        self.max_retries = 2
        self.last_successful_fetch = None

        logger.info("✅ GlobalMarketsFetcher initialized")
        logger.info(f"   Symbols: {list(self.SYMBOLS.keys())}")

    async def fetch_all(self) -> dict[str, dict]:
        """
        Fetch all markets sequentially (more reliable than concurrent for yfinance)
        yfinance rate-limits concurrent requests, so sequential is better
        Returns dict with latest OHLC for each market
        """
        try:
            logger.debug("📊 Fetching global markets...")
            start_time = time.time()

            # Fetch markets sequentially (yfinance prefers this)
            data = {}
            successful_count = 0
            failed_markets = []

            for name, ticker in self.SYMBOLS.items():
                try:
                    result = await asyncio.to_thread(self._fetch_with_retry, name, ticker)

                    if result:
                        data[name] = result
                        self.cache[name] = result
                        self.last_update[name] = datetime.now()
                        self.error_count[name] = 0  # Reset on success
                        successful_count += 1
                    else:
                        logger.warning(f"⚠️  {name} fetch failed: None returned")
                        self.error_count[name] = self.error_count.get(name, 0) + 1
                        failed_markets.append(name)

                        if name in self.cache:
                            logger.warning(
                                f"   ↪ Using cached {name} (age: {self._get_cache_age(name)}s old)"
                            )
                            data[name] = self.cache[name]
                            data[name]["source"] = "CACHE"
                        else:
                            data[name] = None

                except Exception as e:
                    logger.warning(f"⚠️  {name} fetch failed: {e}")
                    self.error_count[name] = self.error_count.get(name, 0) + 1
                    failed_markets.append(name)

                    if name in self.cache:
                        logger.warning(
                            f"   ↪ Using cached {name} (age: {self._get_cache_age(name)}s old)"
                        )
                        data[name] = self.cache[name]
                        data[name]["source"] = "CACHE"
                    else:
                        data[name] = None

            elapsed = time.time() - start_time

            # Validate minimum data
            if successful_count < 5:
                logger.warning(
                    f"⚠️  Only {successful_count}/7 markets available (failed: {', '.join(failed_markets)})"
                )
            else:
                logger.info(
                    f"✅ Global markets fetched: {successful_count}/7 successful in {elapsed:.2f}s"
                )

            self.last_successful_fetch = datetime.now()
            return data

        except Exception as e:
            logger.error(f"❌ Global markets fetch failed: {e}")
            return self.cache

    def _fetch_with_retry(self, name: str, ticker: str) -> dict | None:
        """Fetch single market with retries - use daily data for reliability"""
        for attempt in range(self.max_retries):
            try:
                # Use daily data (more reliable, always available)
                data = yf.download(
                    ticker,
                    period="5d",  # Get last 5 days
                    interval="1d",  # Daily candles (always available)
                    progress=False,
                    timeout=10,
                )

                if data is None or len(data) == 0:
                    raise ValueError(f"No data returned for {ticker}")

                # Drop rows where Close is NaN (yfinance appends incomplete current-day rows)
                is_multi = isinstance(data.columns, pd.MultiIndex)
                close_col = ("Close", ticker) if is_multi else "Close"

                if close_col in data.columns:
                    data = data.dropna(subset=[close_col])
                else:
                    data = data.dropna()

                if data.empty:
                    raise ValueError(f"No valid candles with non-NaN Close for {ticker}")

                # Get latest candle (most recent day with valid close)
                latest = data.iloc[-1]

                # yfinance returns Series with MultiIndex tuples: (column_name, ticker)
                # Extract OHLCV by iterating through the Series
                ohlcv = {"open": 0.0, "high": 0.0, "low": 0.0, "close": 0.0, "volume": 0}

                for key, value in latest.items():
                    if is_multi:
                        if isinstance(key, tuple) and len(key) == 2:
                            col_name, col_ticker = key
                        else:
                            continue
                        if col_ticker != ticker:
                            continue
                    else:
                        col_name = key

                    try:
                        if col_name == "Open":
                            ohlcv["open"] = float(value) if not pd.isna(value) else 0.0
                        elif col_name == "High":
                            ohlcv["high"] = float(value) if not pd.isna(value) else 0.0
                        elif col_name == "Low":
                            ohlcv["low"] = float(value) if not pd.isna(value) else 0.0
                        elif col_name == "Close":
                            ohlcv["close"] = float(value) if not pd.isna(value) else 0.0
                        elif col_name == "Volume":
                            ohlcv["volume"] = (
                                int(value) if (not pd.isna(value) and value > 0) else 0
                            )
                    except (ValueError, TypeError) as e:
                        logger.debug(f"Error parsing {col_name}={value}: {e}")

                # Compute close-to-close change from last 2 daily candles
                prev_close = 0.0
                if len(data) >= 2:
                    try:
                        _c = data["Close"]
                        if isinstance(_c, pd.DataFrame) and ticker in _c.columns:
                            _prev = _c[ticker].iloc[-2]
                        else:
                            _prev = _c.iloc[-2]
                        prev_close = float(_prev) if not pd.isna(_prev) else 0.0
                    except (ValueError, TypeError, IndexError, KeyError):
                        prev_close = 0.0
                change_pct = 0.0
                if prev_close > 0 and ohlcv["close"] > 0:
                    change_pct = ((ohlcv["close"] - prev_close) / prev_close) * 100

                logger.debug(
                    f"[{name}] Fetched: Close={ohlcv['close']} Open={ohlcv['open']} High={ohlcv['high']} Low={ohlcv['low']} Volume={ohlcv['volume']} Change={change_pct:.2f}%"
                )

                result = {
                    "open": ohlcv["open"],
                    "high": ohlcv["high"],
                    "low": ohlcv["low"],
                    "close": ohlcv["close"],
                    "volume": ohlcv["volume"],
                    "change": round(change_pct, 2),
                    "timestamp": data.index[-1].isoformat(),
                    "source": "yfinance",
                    "interval": "daily",
                }

                return result

            except Exception:
                if attempt < self.max_retries - 1:
                    logger.debug(f"Retry {attempt + 1}/{self.max_retries} for {name}...")
                    time.sleep(1)  # Wait before retry
                else:
                    raise

        return None

    def get_cached(self, market: str) -> dict | None:
        """Get last known good value for market"""
        return self.cache.get(market)

    def _get_cache_age(self, market: str) -> int:
        """How old is cached data? (in seconds)"""
        if market not in self.last_update:
            return None

        age = (datetime.now() - self.last_update[market]).total_seconds()
        return int(age)

    def get_all_cached(self) -> dict:
        """Get all cached data (for fallback scenarios)"""
        return self.cache.copy()

    def fetch_all_sync(self) -> dict[str, dict]:
        """Synchronous version - no asyncio, calls _fetch_with_retry directly."""
        data = {}
        for name, ticker in self.SYMBOLS.items():
            try:
                result = self._fetch_with_retry(name, ticker)
                if result:
                    data[name] = result
                    self.cache[name] = result
                    self.last_update[name] = datetime.now()
                    self.error_count[name] = 0
                else:
                    self.error_count[name] = self.error_count.get(name, 0) + 1
                    if name in self.cache:
                        data[name] = self.cache[name]
                        data[name]["source"] = "CACHE"
            except Exception as e:
                logger.warning(f"Warning: {name} fetch failed: {e}")
                self.error_count[name] = self.error_count.get(name, 0) + 1
                if name in self.cache:
                    data[name] = self.cache[name]
                    data[name]["source"] = "CACHE"
        self.last_successful_fetch = datetime.now()
        return data

    def health_check(self) -> dict:
        """Check fetcher health"""
        return {
            "cached_markets": len(self.cache),
            "total_errors": sum(self.error_count.values()),
            "error_details": self.error_count.copy(),
            "cache_ages": {name: self._get_cache_age(name) for name in self.cache.keys()},
            "last_successful_fetch": self.last_successful_fetch.isoformat()
            if self.last_successful_fetch
            else None,
        }
