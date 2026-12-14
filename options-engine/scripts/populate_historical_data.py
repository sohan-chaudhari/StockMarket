import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

import logging
import time
from datetime import datetime, timedelta

from psycopg2.extras import execute_batch

from src.api.angelone_client import get_angel_client
from src.database.db_manager import get_db_manager

logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")
logger = logging.getLogger(__name__)


class HistoricalDataPopulator:
    def __init__(self):
        self.api = get_angel_client()
        self.db = get_db_manager()
        self.indices = {
            "NIFTY": {"token": "99926000", "id": 1},
            "BANKNIFTY": {"token": "99926009", "id": 2},
        }

    def login(self):
        if not self.api.login():
            logger.error("Failed to login to AngelOne")
            return False
        return True

    def sync_range(self, symbol, start_date, end_date):
        ticker_id = self.indices[symbol]["id"]
        token = self.indices[symbol]["token"]

        # Max chunk size for AngelOne is usually 30 days for 5m candles
        chunk_days = 30
        current_start = start_date

        while current_start < end_date:
            current_end = min(current_start + timedelta(days=chunk_days), end_date)

            from_str = current_start.strftime("%Y-%m-%d 09:15")
            to_str = current_end.strftime("%Y-%m-%d 15:30")

            logger.info(f"Fetching {symbol} from {from_str} to {to_str}...")

            try:
                # Fetch data
                data = self.api.get_historical_data(
                    exchange="NSE",
                    symbol_token=token,
                    interval="FIVE_MINUTE",
                    from_date=from_str,
                    to_date=to_str,
                )

                if data:
                    self._save_to_db(ticker_id, data)
                    logger.info(f"✅ Saved {len(data)} candles for {symbol}")
                else:
                    logger.warning(f"No data returned for {symbol} in range {from_str} - {to_str}")

                # Rate limiting to avoid 429
                time.sleep(1.5)

            except Exception as e:
                logger.error(f"Error fetching data for {symbol}: {e}")
                time.sleep(5)  # Cooldown on error

            current_start = current_end + timedelta(minutes=1)

    def _save_to_db(self, ticker_id, data):
        """High-performance bulk insert with optimized types."""
        rows = []
        for d in data:
            # AngelOne returns [timestamp, O, H, L, C, V]
            # Format: '2021-03-15T09:15:00+05:30'
            rows.append(
                (
                    d[0],  # timestamp
                    ticker_id,
                    float(d[1]),  # open
                    float(d[2]),  # high
                    float(d[3]),  # low
                    float(d[4]),  # close
                    int(d[5]),  # volume
                )
            )

        query = """
            INSERT INTO intraday_candles_5m (time, ticker_id, open, high, low, close, volume)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (ticker_id, time) DO UPDATE SET
                open = EXCLUDED.open,
                high = EXCLUDED.high,
                low = EXCLUDED.low,
                close = EXCLUDED.close,
                volume = EXCLUDED.volume
        """

        with self.db.get_connection() as conn:
            with conn.cursor() as cur:
                execute_batch(cur, query, rows, page_size=1000)

    def run_full_population(self, years=5):
        if not self.login():
            return

        end_date = datetime.now()
        start_date = end_date - timedelta(days=365 * years)

        # Start from a clean boundary (e.g., 2021-01-01) if you want, but relative is fine
        logger.info(f"--- STARTING MASSIVE POPULATION ({years} YEARS) ---")

        for symbol in self.indices:
            logger.info(f"🚀 Processing Symbol: {symbol}")
            self.sync_range(symbol, start_date, end_date)

        logger.info("--- POPULATION COMPLETE ---")


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--test", action="store_true")
    parser.add_argument("--years", type=int, default=5)
    args = parser.parse_args()

    populator = HistoricalDataPopulator()

    if args.test:
        if populator.login():
            logger.info("--- RUNNING 7-DAY TEST SYNC (NIFTY) ---")
            populator.sync_range("NIFTY", datetime.now() - timedelta(days=7), datetime.now())
    else:
        populator.run_full_population(years=args.years)
