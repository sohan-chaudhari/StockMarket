import asyncio
import time

from src.data.global_markets_fetcher import GlobalMarketsFetcher
from src.utils.logger import setup_logger

logger = setup_logger("global_markets_poller", level="DEBUG")


def start_global_markets_poller(cache):

    fetcher = GlobalMarketsFetcher()
    logger.info("✅ Global Markets Fetcher initialized")

    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)

    try:
        while True:
            try:
                data = loop.run_until_complete(fetcher.fetch_all())

                for market, values in data.items():
                    if values and "open" in values and "close" in values:
                        open_price = values["open"]
                        close_price = values["close"]
                        if open_price > 0:
                            change_pct = ((close_price - open_price) / open_price) * 100
                            values["change"] = change_pct
                        else:
                            values["change"] = 0
                    elif values:
                        values["change"] = 0

                with cache.lock:
                    cache.global_markets = data

                logger.debug(
                    f"📊 Global Markets Updated: S&P {data.get('sp500', {}).get('close', 0):.0f}, "
                    f"NASDAQ {data.get('nasdaq', {}).get('close', 0):.0f}, "
                    f"Dow {data.get('dow', {}).get('close', 0):.0f}, "
                    f"Brent ${data.get('brent', {}).get('close', 0):.2f}"
                )

            except Exception as e:
                logger.warning(f"Global markets fetch failed: {e}")

            time.sleep(60)

    finally:
        try:
            loop.close()
            logger.info("✅ Global Markets Fetcher event loop closed gracefully")
        except Exception as e:
            logger.debug(f"Event loop cleanup: {e}")
