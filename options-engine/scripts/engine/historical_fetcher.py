import time
import random
from datetime import datetime, timedelta

import pytz
import pandas as pd
import pybreaker
import requests

from scripts.engine.circuit_breaker import historical_data_cb, index_historical_data_cb
from src.utils.logger import setup_logger

logger = setup_logger("historical_fetcher", level="DEBUG")

# Rate limit for the "circuit breaker is open" warning (see the handler below).
_LAST_CB_WARN = {"t": 0.0}


def fetch_historical_data(api, cache, worker, token, interval, days, retry_offset_days=0, exchange="NSE", skip_cooldown=False):
    try:
        if not skip_cooldown and cache.is_cooling("historical"):
            return pd.DataFrame()

        # Jitter: random delay to desynchronize concurrent callers
        time.sleep(random.uniform(0, 0.5))
        with worker.historical_lock:
            now_call = datetime.now()
            diff = (now_call - worker.last_historical_call).total_seconds()
            if diff < 1.5:
                time.sleep(1.5 - diff)
            worker.last_historical_call = datetime.now()

        now = datetime.now(pytz.timezone("Asia/Kolkata")) - timedelta(days=retry_offset_days) - timedelta(minutes=3)

        if interval == "ONE_DAY":
            now_end = now - timedelta(days=1)
            now_end - timedelta(days=days)
        else:
            now_end = now

        to_date = now_end.strftime("%Y-%m-%d %H:%M")
        from_date = (now - timedelta(days=days)).strftime("%Y-%m-%d %H:%M")

        max_retries = 3
        for attempt in range(max_retries):
            try:
                cb = index_historical_data_cb if exchange == "NSE" else historical_data_cb
                try:
                    from scripts.engine.fetch_metrics import fetch_metrics
                    from scripts.engine.rate_limiter import angelone_limiter
                    fetch_metrics.incr_rest("candle")
                    angelone_limiter.acquire()
                except Exception:
                    pass
                res = cb.call(
                    lambda: api.getCandleData(
                        {
                            "exchange": exchange,
                            "symboltoken": token,
                            "interval": interval,
                            "fromdate": from_date,
                            "todate": to_date,
                        }
                    )
                )
                break
            except pybreaker.CircuitBreakerError:
                # 2026-11-03: callers retry this path several times a second, so
                # an unthrottled warning produced thousands of identical lines.
                _now_mono = time.monotonic()
                if _now_mono - _LAST_CB_WARN.get("t", 0.0) > 60:
                    _LAST_CB_WARN["t"] = _now_mono
                    logger.warning(
                        "⏸️ Historical data circuit breaker is open — skipping "
                        "candle fetch (backoff in progress)"
                    )
                return pd.DataFrame()
            except (
                requests.exceptions.ReadTimeout,
                requests.exceptions.ConnectionError,
                Exception,
            ) as e:
                err_str = str(e)
                if "Access denied" in err_str or "exceeding access rate" in err_str:
                    # 2026-11-03: 20 s was shorter than AngelOne's rate-limit
                    # window, so the breaker re-opened immediately after every
                    # half-open probe. 120 s lets the window actually clear.
                    cache.set_cooldown("historical", 120)
                    logger.warning("!!! HISTORICAL API RATE-LIMITED: cooling down 120s, returning empty")
                    time.sleep(2)
                    return pd.DataFrame()
                if attempt < max_retries - 1:
                    logger.warning(
                        f"AngelOne getCandleData timeout/error (attempt {attempt + 1}/{max_retries}): {e}. Retrying in {2 ** (attempt + 1)}s..."
                    )
                    time.sleep(2 ** (attempt + 1))
                else:
                    logger.error(
                        f"AngelOne getCandleData failed after {max_retries} attempts: {e}"
                    )
                    return pd.DataFrame()

        status = res.get("status") if isinstance(res, dict) else False
        if res["status"] and res["data"]:
            df = pd.DataFrame(
                res["data"], columns=["time", "open", "high", "low", "close", "volume"]
            )
            df["time"] = pd.to_datetime(df["time"])
            if df["time"].dt.tz is None:
                df["time"] = df["time"].dt.tz_localize("Asia/Kolkata")
            else:
                df["time"] = df["time"].dt.tz_convert("Asia/Kolkata")
            df["time"] = df["time"].dt.tz_localize(None)
            return df

        msg = str(res.get("message", "")) if isinstance(res, dict) else str(res)
        logger.debug(
            f"AngelOne getCandleData ({interval}, offset {retry_offset_days}d): status={status}, msg={msg}"
        )

        if (
            "To datetime can't be greater than current datetime" in msg
            and retry_offset_days < 5
        ):
            if retry_offset_days == 0:
                logger.debug(
                    f"AngelOne AB1012 Error for {interval}. Server time lagging. Auto-retreating dates..."
                )
            return fetch_historical_data(api, cache, worker, token, interval, days, retry_offset_days + 1, exchange, skip_cooldown)

        if "Access denied" in msg or "Too many requests" in msg or "TooManyRequests" in msg:
            cache.set_cooldown("historical", 20)
            logger.warning(f"AngelOne Rate Limit for {interval}. Cooling down 20s + sleeping 2s.")
            time.sleep(2)

        logger.debug(
            f"Failed to fetch {interval} historical data after {retry_offset_days} retries. Msg: {msg}"
        )
        return pd.DataFrame()
    except Exception as e:
        logger.error(f"Exception in fetch_historical_data: {e}")
        return pd.DataFrame()
