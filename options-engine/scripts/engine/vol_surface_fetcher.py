"""
Multi-expiry Greeks fetch for the Vol Surface (strike x expiry x IV).

Deliberately separate from greeks_fetcher.py, which is hard-capped to the
single nearest expiry (expiries[:1]) for the live signal/trading path — that
cap must not change, since trading logic depends on low, predictable latency
from a single fast fetch. This fetcher runs a small number of additional
expiries on its own slow job (see job_registry.py, compute_vol_surface,
1800s / market-hours only) purely for the analytics surface, reusing the
same circuit breaker and cooldown so it can't compound rate-limit pressure
on the live path.
"""

import time
import traceback

import pybreaker
import requests

from scripts.engine.circuit_breaker import greeks_cb
from src.utils.logger import setup_logger

logger = setup_logger("vol_surface_fetcher", level="DEBUG")

MAX_EXPIRIES = 4


def fetch_multi_expiry_greeks(api_client, auth_token, config, active_symbol, cache) -> dict:
    """Returns {expiry_str: [contracts]} for up to MAX_EXPIRIES upcoming expiries."""
    result: dict[str, list] = {}
    try:
        expiries = api_client.get_active_expiries(active_symbol)
        if not expiries:
            logger.warning(f"No active expiries found for {active_symbol}")
            return result

        url = "https://apiconnect.angelone.in/rest/secure/angelbroking/marketData/v1/optionGreek"
        auth_header = f"Bearer {auth_token}" if not str(auth_token).startswith("Bearer") else auth_token
        headers = {
            "Authorization": auth_header,
            "Content-Type": "application/json",
            "Accept": "application/json",
            "X-UserType": "USER",
            "X-SourceID": "WEB",
            "X-ClientLocalIP": "192.168.1.1",
            "X-ClientPublicIP": "106.193.147.98",
            "X-MACAddress": "00:00:00:00:00:00",
            "X-PrivateKey": config["api_key"],
        }

        for expiry_str in expiries[:MAX_EXPIRIES]:
            if cache.is_cooling("greeks"):
                logger.warning("Greeks API is cooling down — stopping multi-expiry fetch early")
                break
            try:
                from scripts.engine.rate_limiter import angelone_limiter
                angelone_limiter.acquire()
                r = greeks_cb.call(
                    lambda es=expiry_str: requests.post(
                        url, json={"name": active_symbol, "expirydate": es}, headers=headers, timeout=10,
                    )
                )
            except pybreaker.CircuitBreakerError:
                logger.warning("Circuit breaker open — stopping multi-expiry fetch early")
                break

            if r.status_code == 429:
                cache.set_cooldown("greeks", 20)
                break
            if r.status_code == 403:
                logger.warning(f"HTTP 403 for {expiry_str} — stopping multi-expiry fetch")
                break
            if r.status_code == 200:
                data = r.json()
                if data.get("status") and data.get("data"):
                    result[expiry_str] = data.get("data")
                    logger.info(f"Vol surface: {len(data['data'])} contracts for {expiry_str}")
            else:
                logger.warning(f"HTTP {r.status_code} for {expiry_str}: {r.text[:200]}")

            time.sleep(1.0)  # Phase 5: pacing is handled by the shared limiter

        return result
    except Exception as e:
        logger.error(f"Error in fetch_multi_expiry_greeks: {e}")
        logger.error(traceback.format_exc())
        return result
