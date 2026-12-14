"""Nearest-expiry option-chain fetch — the single greeks path used by the engine.

2026-11-02: split into a classified variant (`fetch_option_greeks_ex`) because
the old boolean contract could not distinguish four very different failures:

    None  → 429 / 403 / transport error   (retry later, no re-login needed)
    []    → "no data"                     (contract/expiry problem)
    both  → an HTTP 200 body of
              {"status": null, "message": "Invalid Token"}   (JWT is dead)

That last case is what froze the platform's entire market-data pipeline
(924 occurrences on 2026-11-02, chain preserved for 5 hours while paper orders
kept filling on stale premiums).  `fetch_option_greeks_ex` reports the reason
so DataWorker can force a re-login and mark the chain FROZEN/EXPIRED.

`fetch_option_greeks` remains as a thin backwards-compatible wrapper.
"""

import time
import traceback

import pybreaker
import requests

from scripts.engine.circuit_breaker import greeks_cb
from src.utils.logger import setup_logger

logger = setup_logger("greeks_fetcher", level="DEBUG")

GREEKS_URL = "https://apiconnect.angelone.in/rest/secure/angelbroking/marketData/v1/optionGreek"


def _classify_body(data: dict) -> str:
    """Return the reason string for a decoded HTTP-200 body."""
    if data.get("status") and data.get("data"):
        return "ok"
    msg = str(data.get("message") or "").lower()
    if "invalid token" in msg or data.get("errorCode") == "AG8001":
        return "auth_failed"
    return "empty"


def fetch_option_greeks_ex(api_client, auth_token, config, active_symbol, cache):
    """Fetch the nearest-expiry chain and classify the outcome.

    Returns
    -------
    (contracts, reason)
        contracts: list[dict] on success, [] for a definitive "no data",
                   None when a retry/re-login may help.
        reason:    one of
                   ok | empty | no_expiries | cooldown | circuit_open |
                   rate_limited | forbidden | auth_failed | http_error |
                   transport_error
    """
    try:
        logger.info("🔗 fetch_option_greeks() starting - fetching expiries from ScripMaster")
        expiries = api_client.get_active_expiries(active_symbol)
        logger.info(f"🔗 Active expiries for {active_symbol}: {expiries}")

        if not expiries:
            logger.warning(f"⚠️ No active {active_symbol} expiries found in ScripMaster.")
            return [], "no_expiries"

        for expiry_idx, expiry_str in enumerate(expiries[:1]):
            logger.info(f"🔗 Scanning expiry {expiry_idx + 1}/1: {expiry_str}")

            auth_header = (
                f"Bearer {auth_token}"
                if not str(auth_token).startswith("Bearer")
                else auth_token
            )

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

            if cache.is_cooling("greeks"):
                logger.warning("🔗 Greeks API is cooling down. Returning empty.")
                return [], "cooldown"

            logger.debug(f"🔗 POST to {GREEKS_URL} with expiry={expiry_str}")
            try:
                from scripts.engine.fetch_metrics import fetch_metrics
                from scripts.engine.rate_limiter import angelone_limiter
                fetch_metrics.incr_rest("greeks")
                angelone_limiter.acquire()
                r = greeks_cb.call(
                    lambda: requests.post(
                        GREEKS_URL,
                        json={"name": active_symbol, "expirydate": expiry_str},
                        headers=headers,
                        timeout=10,
                    )
                )
            except pybreaker.CircuitBreakerError:
                logger.warning("⏸️ Greeks circuit breaker is open, returning empty")
                return [], "circuit_open"
            except requests.exceptions.RequestException as e:
                logger.error(f"🔗 Greeks transport error for {expiry_str}: {e}")
                return None, "transport_error"

            logger.debug(f"🔗 Response status: {r.status_code}")

            if r.status_code == 429:
                logger.warning(
                    "🔗 Rate limit (429) from Greeks API. Setting cooldown and returning empty."
                )
                cache.set_cooldown("greeks", 20)
                return None, "rate_limited"

            if r.status_code == 403:
                logger.warning(
                    f"🔗 Greeks HTTP 403 for {expiry_str}: Rate limited — preserving cached data"
                )
                return None, "forbidden"

            if r.status_code == 401:
                logger.error(f"🔗 Greeks HTTP 401 for {expiry_str}: JWT rejected")
                return None, "auth_failed"

            if r.status_code == 200:
                data = r.json()
                logger.info(
                    "🔗 Response: status=%r, message=%r",
                    data.get("status"), str(data.get("message") or "")[:80],
                )
                reason = _classify_body(data)
                if reason == "ok":
                    contracts_count = len(data.get("data") or [])
                    logger.info(
                        f"✅ Greeks data found! {contracts_count} contracts for {expiry_str}"
                    )
                    return data.get("data"), "ok"
                if reason == "auth_failed":
                    logger.error(
                        "❌ Greeks AUTH FAILED (HTTP 200, status=%r, message=%r) — "
                        "the JWT is no longer valid; caller must re-login",
                        data.get("status"), data.get("message"),
                    )
                    return None, "auth_failed"
                logger.debug(
                    f"🔗 No data in response for {expiry_str}: {data.get('message')}"
                )
                return [], "empty"

            logger.warning(
                f"🔗 Greeks HTTP {r.status_code} for {expiry_str}: {r.text[:200]}"
            )
            return None, "http_error"

        logger.warning(
            f"⚠️ No Greeks data found for any upcoming {active_symbol} expiries after scanning 1 expiration."
        )
        return [], "empty"
    except Exception as e:
        logger.error(f"❌ Error in fetch_option_greeks: {e}")
        logger.error(traceback.format_exc())
        return None, "transport_error"


def fetch_option_greeks(api_client, auth_token, config, active_symbol, cache):
    """Backwards-compatible wrapper: list | None, no reason.

    Kept because callers/tests still use the old contract.  New code should use
    `fetch_option_greeks_ex`.
    """
    contracts, reason = fetch_option_greeks_ex(
        api_client, auth_token, config, active_symbol, cache
    )
    if reason == "ok":
        return contracts
    if reason in ("empty", "no_expiries", "cooldown", "circuit_open"):
        return []
    return None
