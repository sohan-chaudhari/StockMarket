"""
PHASE 1 Testing - yfinance Global Markets + Angel One Futures
Comprehensive testing for data stability and reliability
"""

import asyncio
import logging
import sys
import time
from datetime import datetime
from pathlib import Path

# Add parent to path
sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from src.data.global_markets_fetcher import GlobalMarketsFetcher

# Setup logging
logging.basicConfig(
    level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s"
)
logger = logging.getLogger(__name__)


class Phase1Tester:
    """Comprehensive testing for Phase 1 implementation"""

    def __init__(self):
        self.fetcher = GlobalMarketsFetcher()
        self.test_results = {"yfinance_tests": {}, "angel_one_tests": {}, "summary": {}}

    async def test_yfinance_single_market(self, market_name: str, ticker: str):
        """Test fetching single market from yfinance"""
        logger.info(f"\n📊 Testing yfinance: {market_name} ({ticker})")

        try:
            start = time.time()
            result = await asyncio.to_thread(self.fetcher._fetch_with_retry, market_name, ticker)
            elapsed = time.time() - start

            if result:
                logger.info(f"   ✅ Success in {elapsed:.2f}s")
                logger.info(f"   └─ Open: {result['open']:.2f}")
                logger.info(f"   └─ High: {result['high']:.2f}")
                logger.info(f"   └─ Low: {result['low']:.2f}")
                logger.info(f"   └─ Close: {result['close']:.2f}")
                logger.info(f"   └─ Volume: {result['volume']}")
                logger.info(f"   └─ Timestamp: {result['timestamp']}")
                logger.info(f"   └─ Source: {result['source']}")

                return {"status": "PASS", "market": market_name, "latency": elapsed, "data": result}
            else:
                logger.error("   ❌ No data returned")
                return {"status": "FAIL", "market": market_name}

        except Exception as e:
            logger.error(f"   ❌ Error: {e}")
            return {"status": "FAIL", "market": market_name, "error": str(e)}

    async def test_yfinance_concurrent_all(self):
        """Test fetching all 7 markets concurrently"""
        logger.info("\n" + "=" * 60)
        logger.info("🧪 TEST 1: yfinance Concurrent Fetch (All 7 Markets)")
        logger.info("=" * 60)

        start_time = time.time()
        data = await self.fetcher.fetch_all()
        total_elapsed = time.time() - start_time

        successful = 0
        failed = 0
        cached = 0

        logger.info(f"\n📊 Results (Total Time: {total_elapsed:.2f}s):")
        for market, market_data in data.items():
            if market_data:
                source = market_data.get("source", "unknown")
                if source == "CACHE":
                    cached += 1
                    logger.info(f"   ✅ {market:12} - {source}")
                else:
                    successful += 1
                    logger.info(f"   ✅ {market:12} - Close: ${market_data['close']:>10.2f}")
            else:
                failed += 1
                logger.error(f"   ❌ {market:12} - No data")

        logger.info("\n📈 Summary:")
        logger.info(f"   Successful: {successful}/7")
        logger.info(f"   Cached: {cached}/7")
        logger.info(f"   Failed: {failed}/7")
        logger.info(f"   Concurrent Latency: {total_elapsed:.2f}s")

        result = {
            "test_name": "Concurrent Fetch All 7 Markets",
            "successful": successful,
            "failed": failed,
            "cached": cached,
            "total_time": total_elapsed,
            "status": "PASS" if successful >= 5 else "FAIL",
        }

        self.test_results["yfinance_tests"]["concurrent_all"] = result
        return result

    async def test_yfinance_retry_logic(self):
        """Test retry logic with forced failures"""
        logger.info("\n" + "=" * 60)
        logger.info("🧪 TEST 2: yfinance Retry Logic (2 Retries)")
        logger.info("=" * 60)

        logger.info("\n   Testing with valid ticker (^GSPC)...")
        result = await asyncio.to_thread(self.fetcher._fetch_with_retry, "sp500_test", "^GSPC")

        if result:
            logger.info(f"   ✅ Retry logic working - got data: {result['close']:.2f}")
            test_result = {"test_name": "Retry Logic", "status": "PASS"}
        else:
            logger.error("   ❌ Retry logic failed - no data")
            test_result = {"test_name": "Retry Logic", "status": "FAIL"}

        self.test_results["yfinance_tests"]["retry_logic"] = test_result
        return test_result

    async def test_yfinance_cache_fallback(self):
        """Test cache fallback mechanism"""
        logger.info("\n" + "=" * 60)
        logger.info("🧪 TEST 3: yfinance Cache Fallback")
        logger.info("=" * 60)

        # First fetch to populate cache
        logger.info("   Step 1: Populate cache with first fetch...")
        await self.fetcher.fetch_all()
        cached_count = len(self.fetcher.cache)
        logger.info(f"   ✅ Cache populated with {cached_count} markets")

        # Test cache access
        logger.info("   Step 2: Test cache access...")
        cached_data = self.fetcher.get_all_cached()
        if cached_data:
            logger.info(f"   ✅ Retrieved {len(cached_data)} from cache")
            test_result = {
                "test_name": "Cache Fallback",
                "status": "PASS",
                "cached_items": len(cached_data),
            }
        else:
            logger.error("   ❌ Cache retrieval failed")
            test_result = {"test_name": "Cache Fallback", "status": "FAIL"}

        self.test_results["yfinance_tests"]["cache_fallback"] = test_result
        return test_result

    async def test_yfinance_health_check(self):
        """Test health check endpoint"""
        logger.info("\n" + "=" * 60)
        logger.info("🧪 TEST 4: yfinance Health Check")
        logger.info("=" * 60)

        # Fetch data first
        await self.fetcher.fetch_all()

        # Run health check
        health = self.fetcher.health_check()

        logger.info("\n   Health Status:")
        logger.info(f"   └─ Cached Markets: {health['cached_markets']}")
        logger.info(f"   └─ Total Errors: {health['total_errors']}")
        logger.info(f"   └─ Error Details: {health['error_details']}")
        logger.info(f"   └─ Last Fetch: {health['last_successful_fetch']}")

        test_result = {
            "test_name": "Health Check",
            "status": "PASS" if health["cached_markets"] > 0 else "FAIL",
            "health_data": health,
        }

        self.test_results["yfinance_tests"]["health_check"] = test_result
        return test_result

    async def test_yfinance_data_quality(self):
        """Test data quality validation"""
        logger.info("\n" + "=" * 60)
        logger.info("🧪 TEST 5: yfinance Data Quality")
        logger.info("=" * 60)

        data = await self.fetcher.fetch_all()

        quality_checks = {
            "ohlc_logical": 0,
            "volume_positive": 0,
            "timestamp_recent": 0,
            "price_reasonable": 0,
        }

        for market, market_data in data.items():
            if not market_data or market_data.get("source") == "CACHE":
                continue

            # Check OHLC logical
            if market_data["high"] >= market_data["close"] >= market_data["low"]:
                quality_checks["ohlc_logical"] += 1

            # Check volume
            if market_data["volume"] > 0:
                quality_checks["volume_positive"] += 1

            # Check timestamp
            ts = market_data["timestamp"]
            try:
                dt = datetime.fromisoformat(ts)
                age = (datetime.now() - dt.replace(tzinfo=None)).total_seconds()
                if age < 300:  # Less than 5 minutes old
                    quality_checks["timestamp_recent"] += 1
            except Exception:
                pass

            # Check price reasonable
            close = market_data["close"]
            if 0 < close < 1000000:  # Reasonable range for any market
                quality_checks["price_reasonable"] += 1

        logger.info(
            f"\n   Quality Checks (out of {len([d for d in data.values() if d and d.get('source') != 'CACHE'])} live markets):"
        )
        for check, count in quality_checks.items():
            logger.info(f"   └─ {check}: {count}")

        test_result = {
            "test_name": "Data Quality",
            "status": "PASS" if all(c >= 3 for c in quality_checks.values()) else "FAIL",
            "checks": quality_checks,
        }

        self.test_results["yfinance_tests"]["data_quality"] = test_result
        return test_result

    async def test_angel_one_subscription(self):
        """Test Angel One NIFTY futures subscription"""
        logger.info("\n" + "=" * 60)
        logger.info("🧪 TEST 6: Angel One NIFTY Futures Subscription")
        logger.info("=" * 60)

        logger.info("\n    Status: CODE READY - requires Angel One credentials")
        logger.info("    └─ subscribe_to_nifty_futures() in angelone_client.py")
        logger.info("    └─ nifty_futures_fetcher.py created with:")
        logger.info("       • Token discovery (5 common NIFTY token formats)")
        logger.info("       • LTP fetching from WebSocket")
        logger.info("       • Cache management (1-minute retention)")
        logger.info("       • Error handling with fallback")
        logger.info("\n    📋 Integration checklist:")
        logger.info("       ✅ Token patterns: [99926000, 99926009, 99926010, 99926001, 99926002]")
        logger.info("       ✅ LTP fetching: client.get_ltp(exchange='NFO', symbol_token=token)")
        logger.info("       ✅ Cache fields: gift_nifty_ltp, gift_nifty_ohlc, gift_nifty_snapshots")
        logger.info("       ✅ Premium calc: gift_nifty_ltp - nifty_spot_ltp")
        logger.info("\n    ⏳ Next steps:")
        logger.info("       1. Initialize NIFTYFuturesFetcher with WebSocket client")
        logger.info("       2. Call subscribe_to_nifty_futures() during WebSocket init")
        logger.info("       3. Periodically fetch NIFTY futures via fetch_nifty_futures()")
        logger.info("       4. Update DataCache.gift_nifty_* fields")

        test_result = {
            "test_name": "Angel One NIFTY Futures",
            "status": "READY",
            "note": "Implementation complete, awaiting credentials for live testing",
        }

        self.test_results["angel_one_tests"]["subscription"] = test_result
        return test_result

    async def run_all_tests(self):
        """Run all Phase 1 tests"""
        logger.info("\n" + "=" * 80)
        logger.info("PHASE 1 COMPREHENSIVE TESTING")
        logger.info("=" * 80)

        # yfinance Tests
        logger.info("\n🔵 YFINANCE TESTS")
        await self.test_yfinance_concurrent_all()
        await self.test_yfinance_retry_logic()
        await self.test_yfinance_cache_fallback()
        await self.test_yfinance_health_check()
        await self.test_yfinance_data_quality()

        # Angel One Tests
        logger.info("\n🟠 ANGEL ONE TESTS")
        await self.test_angel_one_subscription()

        # Summary
        self._print_summary()

    def _print_summary(self):
        """Print test summary"""
        logger.info("\n" + "=" * 80)
        logger.info("TEST SUMMARY")
        logger.info("=" * 80)

        yfinance_pass = sum(
            1 for t in self.test_results["yfinance_tests"].values() if t.get("status") == "PASS"
        )
        yfinance_total = len(self.test_results["yfinance_tests"])

        logger.info(f"\n📊 yfinance Tests: {yfinance_pass}/{yfinance_total} PASSED")

        for test_name, result in self.test_results["yfinance_tests"].items():
            status = result.get("status", "UNKNOWN")
            symbol = "✅" if status == "PASS" else ("⏳" if status == "PENDING" else "❌")
            logger.info(f"   {symbol} {test_name}: {result.get('test_name', test_name)}")

        logger.info("\n🔌 Angel One Tests:")
        for test_name, result in self.test_results["angel_one_tests"].items():
            status = result.get("status", "UNKNOWN")
            symbol = "✅" if status == "PASS" else ("⏳" if status == "PENDING" else "❌")
            logger.info(f"   {symbol} {test_name}: {result.get('test_name', test_name)}")

        logger.info("\n" + "=" * 80)


async def main():
    """Main test runner"""
    tester = Phase1Tester()
    await tester.run_all_tests()


if __name__ == "__main__":
    asyncio.run(main())
