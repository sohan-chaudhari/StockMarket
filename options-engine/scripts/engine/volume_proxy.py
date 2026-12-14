from src.utils.logger import setup_logger

logger = setup_logger("volume_proxy", level="DEBUG")


def merge_bees_volume(api_client, volume_proxies, target_token, rows, from_dt, to_dt):
    proxy_token = volume_proxies.get(target_token)
    if not proxy_token or not rows:
        return rows
    try:
        df_bees = api_client.get_historical_data(
            exchange="NSE",
            symbol_token=proxy_token,
            interval="FIVE_MINUTE",
            from_date=from_dt,
            to_date=to_dt,
        )
        if df_bees is not None and (
            (hasattr(df_bees, "empty") and not df_bees.empty)
            or isinstance(df_bees, list)
        ):
            bees_map = {row[0]: int(row[5]) for row in df_bees if len(row) >= 6}
            merged = []
            for r in rows:
                vol = bees_map.get(r[0], r[6])
                merged.append((r[0], r[1], r[2], r[3], r[4], r[5], vol))
            logger.info(
                f"[BACKFILL-VOLUME] Merged NIFTYBEES volume for {len(merged)} candles"
            )
            return merged
    except Exception as bees_err:
        logger.warning(f"[BACKFILL-VOLUME] NIFTYBEES fetch failed: {bees_err}")
    return rows
