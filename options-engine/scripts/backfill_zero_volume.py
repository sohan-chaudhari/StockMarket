"""
Backfill volume=0 candles with ETF proxy volume for a given ticker.

Strategy:
  - Query zero-volume timestamps grouped by date
  - Fetch proxy ETF 5-min data from AngelOne API for the affected range
  - UPDATE by 5-min window: WHERE time >= ts AND time < ts + 5min
  - Only touches rows WHERE volume = 0
  - COMMIT at end (all-or-nothing), re-run is idempotent

Usage:
  cd C:\\Leverage\\Options\v1
  python scripts/backfill_zero_volume.py --ticker-id 1 --proxy-token 10576 --label NIFTY
  python scripts/backfill_zero_volume.py --ticker-id 2 --proxy-token 11439 --label BANKNIFTY
"""

import argparse
import logging
import os
import sys

import psycopg2
import psycopg2.extras

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from src.api.angelone_client import AngelOneClient

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-8s | %(message)s",
    handlers=[
        logging.StreamHandler(),
        logging.FileHandler("logs/backfill_zero_volume.log", encoding="utf-8"),
    ],
)
logger = logging.getLogger(__name__)


from src.utils.config import load_config


def get_affected_dates(cur, ticker_id):
    cur.execute(
        """
        SELECT MIN(time::date) AS first_date, MAX(time::date) AS last_date,
               COUNT(*) AS total_zero
        FROM intraday_candles_5m
        WHERE ticker_id = %s AND volume = 0 AND time >= '2026-03-01'
    """,
        (ticker_id,),
    )
    return cur.fetchone()


def main():
    parser = argparse.ArgumentParser(
        description="Backfill zero-volume candles with ETF proxy volume"
    )
    parser.add_argument(
        "--ticker-id",
        type=int,
        required=True,
        help="DB ticker_id (e.g. 1 for NIFTY, 2 for BANKNIFTY)",
    )
    parser.add_argument(
        "--proxy-token",
        type=str,
        required=True,
        help="AngelOne token for proxy ETF (e.g. 10576 for NIFTYBEES, 11439 for BANKBEES)",
    )
    parser.add_argument(
        "--label", type=str, default="ticker", help="Human-readable label for logging"
    )
    args = parser.parse_args()

    ticker_id = args.ticker_id
    proxy_token = args.proxy_token
    label = args.label

    logger.info("=" * 60)
    logger.info(
        f"ZERO-VOLUME BACKFILL STARTED — {label} (ticker_id={ticker_id}, proxy={proxy_token})"
    )
    logger.info("=" * 60)

    # 1. Load config
    config = load_config()
    db_cfg = config["database"]

    # 2. Connect to DB
    logger.info(f"Connecting to database {db_cfg['database']}...")
    conn = psycopg2.connect(
        host=db_cfg["host"],
        port=db_cfg["port"],
        database=db_cfg["database"],
        user=db_cfg["user"],
        password=db_cfg["password"],
    )
    conn.autocommit = False
    cur = conn.cursor(cursor_factory=psycopg2.extras.DictCursor)

    try:
        # 3. Query affected date range
        row = get_affected_dates(cur, ticker_id)
        if not row or row["total_zero"] == 0:
            logger.info(f"No zero-volume candles found for {label}. Nothing to do.")
            return

        first_date = row["first_date"]
        last_date = row["last_date"]
        total_zero = row["total_zero"]
        logger.info(f"Found {total_zero} zero-volume candles from {first_date} to {last_date}")

        # 4. Login to AngelOne
        logger.info("Logging into AngelOne...")
        client = AngelOneClient("config/config.yaml")
        if not client.login():
            logger.error("AngelOne login failed. Aborting.")
            sys.exit(1)
        logger.info("AngelOne login successful")

        # 5. Fetch proxy ETF 5-min data for the full range
        from_date = f"{first_date} 09:15"
        to_date = f"{last_date} 15:30"
        logger.info(f"Fetching proxy ETF {proxy_token} 5-min data from {from_date} to {to_date}...")

        df_bees = client.get_historical_data(
            exchange="NSE",
            symbol_token=proxy_token,
            interval="FIVE_MINUTE",
            from_date=from_date,
            to_date=to_date,
        )

        if not df_bees:
            logger.error(f"Proxy ETF fetch returned no data for {label}. Aborting.")
            sys.exit(1)

        candle_count = len(df_bees)
        logger.info(f"Fetched {candle_count} proxy ETF candles")

        # 6. UPDATE each zero-volume row using 5-min window matching
        updated = 0
        skipped_no_match = 0
        skipped_zero_vol = 0

        for row_idx, candle in enumerate(df_bees):
            if len(candle) < 6:
                skipped_no_match += 1
                continue

            ts = candle[0]
            vol = int(candle[5])

            if vol <= 0:
                skipped_zero_vol += 1
                continue

            cur.execute(
                """
                UPDATE intraday_candles_5m
                SET volume = %s
                WHERE ticker_id = %s
                  AND time >= %s::timestamptz
                  AND time < %s::timestamptz + interval '5 minutes'
                  AND volume = 0
            """,
                (vol, ticker_id, ts, ts),
            )

            if cur.rowcount > 0:
                updated += cur.rowcount

            if (row_idx + 1) % 500 == 0:
                logger.info(
                    f"  Progress: {row_idx + 1}/{candle_count} candles processed, {updated} rows updated so far"
                )

        # 7. COMMIT
        conn.commit()

        # 8. Verify result
        row = get_affected_dates(cur, ticker_id)
        remaining = row["total_zero"] if row else 0

        logger.info("=" * 60)
        logger.info(f"BACKFILL COMPLETE — {label}")
        logger.info(f"  Proxy ETF candles processed: {candle_count}")
        logger.info(f"  DB rows updated:             {updated}")
        logger.info(f"  Skipped (no DB match):       {skipped_no_match}")
        logger.info(f"  Skipped (proxy vol = 0):     {skipped_zero_vol}")
        logger.info(f"  Remaining zero-volume:       {remaining}")

    except Exception as e:
        logger.error(f"Fatal error: {e}")
        conn.rollback()
        sys.exit(1)

    finally:
        cur.close()
        conn.close()
        logger.info("Database connection closed")


if __name__ == "__main__":
    main()
