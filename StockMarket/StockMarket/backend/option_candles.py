"""Option-contract candle fetcher -- Phase 2C.2B (Stage 5).

Deliberately narrow and non-persistent:

* the contract is resolved from the AUTHORITATIVE instrument master, so a token
  can never be guessed from a symbol string;
* the request goes through ``historical_service.get_historical_candles`` -- the
  single existing provider entry point -- so it inherits the account-wide pacing,
  the shared cooldown and the in-flight dedupe, and it NEVER logs in (that
  service reuses the already-authenticated session or returns an error);
* nothing is written to PostgreSQL, no retention rule is touched and the equity
  candle tables are never read for an option symbol;
* "the provider has no candles for this contract" is reported separately from
  "the provider call failed".

Live mode is required: in mock mode there is no option history to serve, and
inventing one would be worse than saying so.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import date, datetime, timedelta
from typing import Dict, Optional

import option_chain_service as svc
import option_instruments as oi


#: A short in-process cache of SUCCESSFUL contract histories. The provider's
#: historical quota is the scarce resource on this box (the equity backfill shares
#: it), and a chart is re-requested on every open / self-heal retry, so caching the
#: answer for a few seconds removes almost all of that traffic. Only fully parsed
#: payloads with at least one candle are ever stored: an error or an empty body is
#: never cached, so a transient failure can always self-correct on the next call.
_CANDLE_CACHE = {}
_CANDLE_CACHE_LOCK = threading.Lock()
_CANDLE_TTL_SEC = 30

#: Last known-good payload per key, kept far longer than the fresh TTL. When the
#: provider refuses a call (it is shared with the equity backfill and throttles in
#: bursts) serving slightly older REAL candles beats an empty chart, provided the
#: caller is told they are old -- which the payload always says.
_LAST_GOOD = {}
_LAST_GOOD_TTL_SEC = 900

#: The last known-good payload is also written to disk. This box restarts the
#: service regularly (every deploy, and it is a 1 GB instance that has been
#: OOM-restarted before), and an in-memory-only copy meant that a restart during a
#: provider throttle left a contract chart blank until the broker allowed a call
#: again. Disk copies are keyed per contract/window and bounded by the same age.
_LAST_GOOD_DIR = os.getenv("OPTIONS_CANDLE_CACHE_DIR", "/tmp/leverage_option_candles")
_LAST_GOOD_DISK_TTL_SEC = 86400


def _cache_key(symbol, interval, days, as_of):
    return (str(symbol).upper(), str(interval).lower(), int(days),
            as_of.isoformat() if as_of else "")


def _stale_get(key):
    """Last known-good payload, or None when there is none / it is too old."""
    with _CANDLE_CACHE_LOCK:
        entry = _LAST_GOOD.get(key)
        if entry:
            stored_at, payload = entry
            age = time.time() - stored_at
            if age <= _LAST_GOOD_TTL_SEC:
                return payload, age
            _LAST_GOOD.pop(key, None)
    # Memory empty (e.g. the service restarted mid-throttle): use the disk copy.
    disk = _disk_load(key)
    if disk is not None:
        payload, age = disk
        with _CANDLE_CACHE_LOCK:
            _LAST_GOOD[key] = (time.time() - age, payload)
        return payload, age
    return None


def _cache_get(key):
    now = time.time()
    with _CANDLE_CACHE_LOCK:
        entry = _CANDLE_CACHE.get(key)
        if not entry:
            return None
        expires_at, payload = entry
        if expires_at <= now:
            _CANDLE_CACHE.pop(key, None)
            return None
        return payload


def _disk_path(key):
    symbol, interval, days, as_of = key
    safe = "".join(ch if (ch.isalnum() or ch in "-_") else "_" for ch in symbol)
    return os.path.join(_LAST_GOOD_DIR, "%s_%s_%s_%s.json" % (safe, interval, days, as_of or "na"))


def _disk_save(key, payload, stored_at):
    try:
        os.makedirs(_LAST_GOOD_DIR, exist_ok=True)
        tmp = _disk_path(key) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as handle:
            json.dump({"stored_at": stored_at, "payload": payload}, handle)
        os.replace(tmp, _disk_path(key))
    except Exception as exc:                       # never break a request for a cache
        logger.debug("option candle disk cache write failed: %s", exc)


def _disk_load(key):
    try:
        with open(_disk_path(key), encoding="utf-8") as handle:
            blob = json.load(handle)
        stored_at = float(blob.get("stored_at") or 0)
        age = time.time() - stored_at
        if age > _LAST_GOOD_DISK_TTL_SEC:
            return None
        payload = blob.get("payload")
        if isinstance(payload, dict) and payload.get("candles"):
            return payload, age
    except Exception:
        return None
    return None


def _cache_put(key, payload):
    now = time.time()
    with _CANDLE_CACHE_LOCK:
        _CANDLE_CACHE[key] = (now + _CANDLE_TTL_SEC, payload)
        _LAST_GOOD[key] = (now, payload)
        if len(_LAST_GOOD) > 128:
            for stale in sorted(_LAST_GOOD, key=lambda k: _LAST_GOOD[k][0])[:32]:
                _LAST_GOOD.pop(stale, None)
        if len(_CANDLE_CACHE) > 128:                  # bounded, never grows forever
            for stale in sorted(_CANDLE_CACHE, key=lambda k: _CANDLE_CACHE[k][0])[:32]:
                _CANDLE_CACHE.pop(stale, None)
    _disk_save(key, payload, now)


logger = logging.getLogger(__name__)

#: UI interval token -> Angel One interval constant.
INTERVALS: Dict[str, str] = {
    "1m": "ONE_MINUTE",
    "5m": "FIVE_MINUTE",
    "15m": "FIFTEEN_MINUTE",
    "30m": "THIRTY_MINUTE",
    "1h": "ONE_HOUR",
    "1D": "ONE_DAY",
}
DEFAULT_INTERVAL = "5m"
MAX_DAYS = 90
DEFAULT_DAYS = 5


class OptionCandleError(Exception):
    """Base class for option-candle failures (mapped to HTTP by the router)."""

    code = "option_candle_error"
    status = 503


class OptionCandleUnsupported(OptionCandleError):
    """A well-formed request the provider cannot serve right now."""

    code = "candles_unsupported"
    status = 404


class OptionCandleProviderError(OptionCandleError):
    """The provider call itself failed (throttle, auth, transport, malformed)."""

    code = "provider_error"
    status = 503


class OptionCandleLiveModeRequired(OptionCandleError):
    """Option history is a live-only capability; mock mode has no history."""

    code = "live_mode_required"
    status = 503


def _normalise_interval(interval: str) -> str:
    key = (interval or DEFAULT_INTERVAL).strip()
    for candidate, provider_value in INTERVALS.items():
        if key.lower() == candidate.lower():
            return provider_value
    raise OptionCandleUnsupported(
        "unsupported interval %r (expected one of %s)"
        % (interval, ", ".join(sorted(INTERVALS))))


def resolve_contract(symbol: str, *, require_fresh: bool = False) -> "oi.OptionContract":
    """Symbol -> master contract, or a typed error."""
    if not symbol:
        raise svc.InvalidOptionRequest("symbol is required")
    master = svc._master(require_fresh=require_fresh)
    contract = master.resolve(symbol)
    if contract is None:
        raise svc.OptionContractNotFound(
            "%s is not a contract in the instrument master" % symbol)
    if str(contract.exch_seg).upper() != oi.DEFAULT_EXCH_SEG:
        raise svc.InvalidOptionRequest(
            "%s is not an NFO contract (segment %s)" % (symbol, contract.exch_seg))
    return contract


def fetch_option_candles(symbol: str,
                         interval: str = DEFAULT_INTERVAL,
                         days: int = DEFAULT_DAYS,
                         *,
                         require_fresh: bool = False,
                         as_of: Optional[date] = None) -> dict:
    """Return candles for ONE option contract. Never persists anything."""
    if svc.data_mode() != "live":
        raise OptionCandleLiveModeRequired(
            "option candles require OPTIONS_DATA_MODE=live; mock mode has no history")
    if not svc.live_authorized():
        raise svc.OptionsLiveNotAuthorized(
            "OPTIONS_DATA_MODE=live requires %s=1" % svc.OPTIONS_LIVE_AUTHORIZED_ENV)

    provider_interval = _normalise_interval(interval)
    try:
        window_days = max(1, min(int(days), MAX_DAYS))
    except (TypeError, ValueError):
        raise svc.InvalidOptionRequest("days must be an integer")

    contract = resolve_contract(symbol, require_fresh=require_fresh)
    today = as_of or svc.now_ist_date()

    # Serve a recent identical request from memory: the provider's historical
    # quota is the scarce resource here (the equity backfill shares it), and a
    # chart is re-requested on open and on every self-heal retry.
    cache_key = _cache_key(contract.symbol, interval, window_days, today)
    cached_payload = _cache_get(cache_key)
    if cached_payload is not None:
        return {**cached_payload, "cached": True}

    # Never request past the contract's own expiry: an option has no life after it.
    to_date = min(today, contract.expiry)
    from_date = to_date - timedelta(days=window_days)

    base = {
        "symbol": contract.symbol,
        "underlying": contract.underlying,
        "expiry": contract.expiry.isoformat(),
        "strike": contract.strike,
        "option_type": contract.option_type,
        "token": contract.token,
        "exchange": contract.exch_seg,
        "interval": interval,
        "provider_interval": provider_interval,
        "from_date": from_date.isoformat(),
        "to_date": to_date.isoformat(),
        "persisted": False,
        "mode": svc.data_mode(),
    }

    import historical_service as hist

    service = hist.historical_service

    def _fetch(use_priority: bool):
        return service.get_historical_candles(
            contract.symbol,
            provider_interval,
            datetime.combine(from_date, datetime.min.time()),
            datetime.combine(to_date, datetime.max.time()),
            exchange=contract.exch_seg,
            raise_on_error=True,
            priority=use_priority,
        )

    # ROUTING -- measured live 2026-11-03, twice, in both directions:
    #   * the SHARED paced path queues behind the equity backfill: the same request
    #     took 49 s and twice hit the gateway's 60 s limit (504). It is therefore
    #     NEVER used for a chart open.
    #   * the PRIORITY path is the fast lane (1-3 s), but it is a GLOBAL
    #     "1 user repair per 20 s" slot, so a second chart opened within 20 s used
    #     to fail immediately.
    # So: always take the fast lane, and when the slot is occupied WAIT for it
    # (bounded to ~10 s, well inside the gateway's 60 s), rather than dropping to a
    # path that cannot answer in time. If nothing can be fetched, serve the last
    # known-good history (flagged stale) instead of an empty chart.
    _SLOT_BUSY = "priority slot busy"
    _MAX_WAIT_SEC = float(os.getenv("OPTIONS_CANDLE_SLOT_WAIT_SEC", "10"))
    _waited = 0.0
    rows = None
    last_exc = None
    while True:
        try:
            rows = _fetch(True)
            break
        except hist.HistoricalFetchError as exc:
            last_exc = exc
            if _SLOT_BUSY not in str(exc).lower() or _waited >= _MAX_WAIT_SEC:
                break
            time.sleep(1.0)                       # the slot frees within ~20 s
            _waited += 1.0
        except Exception as exc:                  # pragma: no cover - defensive
            raise OptionCandleProviderError("historical fetch failed: %s" % exc) from exc

    if rows is None:
        fallback = _stale_get(cache_key)
        if fallback is not None:
            payload, age = fallback
            logger.warning(
                "option candles for %s served from the last good fetch (%.0fs old): %s",
                contract.symbol, age, last_exc)
            return {**payload, "cached": True, "stale": True,
                    "stale_age_sec": round(age, 1)}
        raise OptionCandleProviderError(str(last_exc))

    if not rows:
        # The call SUCCEEDED and the provider genuinely has no rows for this
        # contract/window. That is "unsupported", not an outage.
        return {**base, "supported": False,
                "reason": "provider_returned_no_candles",
                "candles": [], "count": 0}

    candles = []
    for row in rows:
        # historical_service returns DICTS ({timestamp, open, high, low, close,
        # volume}). Accepting only lists/tuples silently dropped every row, so a
        # good provider response came back as supported=1, count=0 and the
        # contract chart stayed empty (measured 2026-11-03).
        if isinstance(row, dict):
            try:
                ts = row.get("timestamp") or row.get("time")
                candles.append({
                    "time": ts.isoformat() if hasattr(ts, "isoformat") else str(ts),
                    "open": float(row["open"]),
                    "high": float(row["high"]),
                    "low": float(row["low"]),
                    "close": float(row["close"]),
                    "volume": int(float(row.get("volume") or 0)),
                })
            except (KeyError, TypeError, ValueError):
                continue
            continue
        if not isinstance(row, (list, tuple)) or len(row) < 6:
            continue
        ts = row[0]
        try:
            candles.append({
                "time": ts.isoformat() if hasattr(ts, "isoformat") else str(ts),
                "open": float(row[1]), "high": float(row[2]),
                "low": float(row[3]), "close": float(row[4]),
                "volume": int(float(row[5])),
            })
        except (TypeError, ValueError):
            continue

    payload = {**base, "supported": True, "reason": None,
               "candles": candles, "count": len(candles)}
    if candles:                                  # never cache an empty/partial body
        _cache_put(cache_key, payload)
    return {**payload, "cached": False}


__all__ = ["INTERVALS", "DEFAULT_INTERVAL", "OptionCandleError",
           "OptionCandleUnsupported", "OptionCandleProviderError",
           "OptionCandleLiveModeRequired", "resolve_contract",
           "fetch_option_candles"]
