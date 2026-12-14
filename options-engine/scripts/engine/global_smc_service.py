from datetime import datetime, timedelta

from src.utils.logger import setup_logger

logger = setup_logger("global_smc_service", level="DEBUG")


def compute_global_smc(db, generator, ticker_map, active_symbol, active_token, existing_global_smc):
    target_symbol = active_symbol
    ticker_id = ticker_map.get(target_symbol, 1)
    global_smc = dict(existing_global_smc) if existing_global_smc else {}

    try:
        db.ensure_global_smc_table()

        latest_db = db.get_latest_candle_time(ticker_id)
        if not latest_db:
            logger.warning(f"[GLOBAL-SMC] No DB data for {target_symbol} — skipping")
            return global_smc

        latest_db_naive = latest_db.replace(tzinfo=None) if latest_db.tzinfo else latest_db
        timeframes = {"4H": 4, "1D": 1}
        result = {}
        for tf_name, _ in timeframes.items():
            cached = db.get_global_smc_cache(ticker_id, tf_name)
            if cached:
                cached_time = cached["last_candle_time"]
                if getattr(cached_time, "tzinfo", None):
                    cached_time = cached_time.replace(tzinfo=None)
                is_fresh = cached_time >= latest_db_naive
            else:
                is_fresh = False
            if is_fresh:
                result[tf_name] = cached["smc_data"]
                logger.info(f"[GLOBAL-SMC] Loaded {tf_name} cache for {target_symbol}")
            else:
                start_date = datetime.now() - timedelta(days=1825)
                df = db.get_optimized_ohlc(ticker_id, start_date, datetime.now())
                if df.empty or len(df) < 500:
                    logger.warning(
                        f"[GLOBAL-SMC] Insufficient data for {target_symbol} ({len(df)} rows)"
                    )
                    continue

                if tf_name == "4H":
                    df_tf = (
                        df.resample("4H", on="time")
                        .agg(
                            {
                                "open": "first",
                                "high": "max",
                                "low": "min",
                                "close": "last",
                                "volume": "sum",
                            }
                        )
                        .dropna()
                        .reset_index()
                    )
                else:
                    df_tf = (
                        df.resample("1D", on="time")
                        .agg(
                            {
                                "open": "first",
                                "high": "max",
                                "low": "min",
                                "close": "last",
                                "volume": "sum",
                            }
                        )
                        .dropna()
                        .reset_index()
                    )

                smc_data = generator.smc_extractor.analyze_global_structure(df_tf)
                db.set_global_smc_cache(ticker_id, tf_name, latest_db, smc_data)
                result[tf_name] = smc_data
                logger.info(
                    f"[GLOBAL-SMC] Computed {tf_name} for {target_symbol}: {len(smc_data.get('major_obs', []))} zones"
                )

        merged_obs = []
        merged_fvgs = []
        for tf_name in ["4H", "1D"]:
            for ob in result.get(tf_name, {}).get("major_obs", []):
                merged_obs.append({**ob, "_timeframe": tf_name})
            for fvg in result.get(tf_name, {}).get("major_fvgs", []):
                merged_fvgs.append({**fvg, "_timeframe": tf_name})
        merged_obs.sort(key=lambda x: x.get("time", ""))
        merged_fvgs.sort(key=lambda x: x.get("time", ""))
        global_smc = {"major_obs": merged_obs[-500:], "major_fvgs": merged_fvgs[-500:]}
        logger.info(
            f"[GLOBAL-SMC] Complete: {len(global_smc.get('major_obs', []))} OBs + {len(global_smc.get('major_fvgs', []))} FVGs for {target_symbol}"
        )

    except Exception as e:
        logger.error(f"[GLOBAL-SMC] Failed for {target_symbol}: {e}")
        global_smc = global_smc or {}

    return global_smc
