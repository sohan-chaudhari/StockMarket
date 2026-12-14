import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

# Add src to path
sys.path.insert(0, str(Path(__file__).parent.parent))

from src.api.angelone_client import get_angel_client
from src.database.db_manager import get_db_manager
from src.utils.logger import setup_logger

logger = setup_logger("historical_importer")


def import_5y_history(symbol: str, interval: str = "FIVE_MINUTE"):
    """
    Fetches and stores 5 years of historical OHLC data.
    """
    client = get_angel_client()
    if not client.is_connected:
        if not client.login():
            logger.error("Failed to login to AngelOne")
            return

    db = get_db_manager()

    # Token Mapping
    indices = {"NIFTY": "99926000", "BANKNIFTY": "99926009"}
    token = indices.get(symbol)
    if not token:
        logger.error(f"Unsupported symbol: {symbol}")
        return

    logger.info(f"Starting 5-year import for {symbol} ({interval})")

    # AngelOne max 3000 candles per request.
    # For 5m, 3000 candles is ~20 days.
    # We'll fetch in 15-day chunks to be safe.
    end_date = datetime.now()
    start_date = end_date - timedelta(days=365 * 5)

    current_end = end_date
    chunk_days = 20

    total_rows = 0

    while current_end > start_date:
        current_start = current_end - timedelta(days=chunk_days)

        from_date_str = current_start.strftime("%Y-%m-%d %H:%M")
        to_date_str = current_end.strftime("%Y-%m-%d %H:%M")

        logger.info(f"Fetching {symbol} from {from_date_str} to {to_date_str}...")

        try:
            res = client.smart_api.getCandleData(
                {
                    "exchange": "NSE",
                    "symboltoken": token,
                    "interval": interval,
                    "fromdate": from_date_str,
                    "todate": to_date_str,
                }
            )

            if res.get("status") and res.get("data"):
                data = res["data"]
                if not data:
                    logger.warning(f"No data for chunk {from_date_str} to {to_date_str}")
                else:
                    # Prepare for DB
                    rows = []
                    for d in data:
                        # [time, open, high, low, close, volume]
                        rows.append(
                            (
                                symbol,
                                d[0],  # Already localized string from API
                                float(d[1]),
                                float(d[2]),
                                float(d[3]),
                                float(d[4]),
                                int(d[5]),
                            )
                        )

                    # Batch Insert
                    db.execute_many(
                        """
                        INSERT INTO market_data (symbol, timestamp, open, high, low, close, volume)
                        VALUES (%s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (symbol, timestamp) DO UPDATE SET
                            open = EXCLUDED.open,
                            high = EXCLUDED.high,
                            low = EXCLUDED.low,
                            close = EXCLUDED.close,
                            volume = EXCLUDED.volume
                    """,
                        rows,
                    )

                    total_rows += len(rows)
                    logger.info(f"Successfully imported {len(rows)} rows. Total: {total_rows}")

            else:
                msg = res.get("message", "Unknown Error")
                logger.error(f"API Error for chunk: {msg}")
                if "Too many requests" in msg:
                    logger.warning("Rate limit hit. Sleeping 10s...")
                    time.sleep(10)
                    continue  # Retry same chunk

            # Update pointers for next chunk
            current_end = current_start
            time.sleep(1.0)  # Compliance gap

        except Exception as e:
            logger.error(f"Loop Exception: {e}")
            time.sleep(5)

    logger.info(f"Import Complete for {symbol}! Total rows: {total_rows}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python scripts/import_historical_5y.py <SYMBOL>")
        sys.exit(1)

    symbol = sys.argv[1].upper()
    import_5y_history(symbol)
