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


class VolumeRepopulator:
    def __init__(self):
        self.api = get_angel_client()
        self.db = get_db_manager()
        # Mapping Index Ticker ID to its ETF Volume Source
        self.volume_map = {
            1: {"symbol": "NIFTYBEES-EQ", "token": "10576", "name": "NIFTY"},
            2: {"symbol": "BANKBEES-EQ", "token": "11439", "name": "BANKNIFTY"},
        }

    def login(self):
        if not self.api.login():
            logger.error("Failed to login to AngelOne")
            return False
        return True

    def repair_ticker(self, ticker_id, years=5):
        source = self.volume_map[ticker_id]
        logger.info(
            f"🚀 Repairing Volume for {source['name']} using {source['symbol']} ({years} years)"
        )

        end_date = datetime.now()
        start_date = end_date - timedelta(days=365 * years)

        chunk_days = 30
        current_start = start_date

        while current_start < end_date:
            current_end = min(current_start + timedelta(days=chunk_days), end_date)
            from_str = current_start.strftime("%Y-%m-%d 09:15")
            to_str = current_end.strftime("%Y-%m-%d 15:30")

            logger.info(f"Syncing volume: {from_str} to {to_str}...")
            try:
                data = self.api.get_historical_data(
                    exchange="NSE",
                    symbol_token=source["token"],
                    interval="FIVE_MINUTE",
                    from_date=from_str,
                    to_date=to_str,
                )

                if data:
                    self._update_db_volume(ticker_id, data)
                else:
                    logger.warning(f"No volume data for {source['symbol']} in range {from_str}")

                time.sleep(1.0)
            except Exception as e:
                logger.error(f"Error: {e}")
                time.sleep(5)

            current_start = current_end + timedelta(minutes=1)

    def _update_db_volume(self, ticker_id, data):
        rows = []
        for d in data:
            # d[0] is timestamp, d[5] is volume
            rows.append((int(d[5]), ticker_id, d[0]))

        # Batch update existing rows
        query = """
            UPDATE intraday_candles_5m
            SET volume = %s
            WHERE ticker_id = %s AND time = %s
        """

        with self.db.get_connection() as conn:
            with conn.cursor() as cur:
                execute_batch(cur, query, rows, page_size=1000)
        logger.info(f"Updated {len(rows)} volume records.")

    def run(self, years=5):
        if not self.login():
            return
        for tid in self.volume_map:
            self.repair_ticker(tid, years=years)
        logger.info("✅ VOLUME REPAIR COMPLETE")


if __name__ == "__main__":
    rep = VolumeRepopulator()
    # Default to 5 years but can be limited for testing
    rep.run(years=5)
