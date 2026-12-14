import threading

from scripts.engine.volume_proxy import merge_bees_volume
from src.utils.logger import setup_logger
from src.utils.time_utils import last_complete_trading_day_cutoff

logger = setup_logger("backfill_service", level="DEBUG")


def run_eod_backfill(api_client, db, cache, active_symbol, active_token, ticker_map, volume_proxies, trigger_global_smc):
    target_symbol = active_symbol
    target_token = active_token
    ticker_id = ticker_map.get(target_symbol, 1)
    cutoff_ist = last_complete_trading_day_cutoff()

    try:
        last_db = db.get_latest_candle_time(ticker_id)
        if not last_db:
            logger.warning(f"[EOD-BACKFILL] No DB data for {target_symbol} — skipping")
            return

        last_db_naive = (
            last_db.replace(tzinfo=None)
            if hasattr(last_db, "tzinfo") and last_db.tzinfo
            else last_db
        )

        from_date = last_db_naive.strftime("%Y-%m-%d %H:%M")
        to_date = cutoff_ist.strftime("%Y-%m-%d %H:%M")

        logger.info(f"[EOD-BACKFILL] Fetching {target_symbol} from {from_date} to {to_date}...")
        df_data = api_client.get_historical_data(
            exchange="NSE",
            symbol_token=target_token,
            interval="FIVE_MINUTE",
            from_date=from_date,
            to_date=to_date,
        )
        if not df_data:
            logger.warning(f"[EOD-BACKFILL] No data returned for {target_symbol}")
            return

        rows = []
        for d in df_data:
            try:
                rows.append(
                    (
                        d[0],
                        ticker_id,
                        float(d[1]),
                        float(d[2]),
                        float(d[3]),
                        float(d[4]),
                        int(d[5]),
                    )
                )
            except (IndexError, ValueError):
                continue

        proxy_token = volume_proxies.get(target_token)
        if proxy_token:
            rows = merge_bees_volume(
                api_client, volume_proxies, target_token, rows, from_date, to_date
            )

        if rows:
            db.insert_optimized_candles(ticker_id, rows)
            logger.info(f"[EOD-BACKFILL] Done: {len(rows)} candles for {target_symbol}")

        threading.Thread(target=trigger_global_smc, daemon=True).start()

    except Exception as e:
        logger.error(f"[EOD-BACKFILL] Failed for {target_symbol}: {e}")
