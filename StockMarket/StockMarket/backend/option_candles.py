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

import logging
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


def _cache_key(symbol, interval, days, as_of):
    return (str(symbol).upper(), str(interval).lower(), int(days),
            as_of.isoformat() if as_of else "")


def _stale_get(key):
    """Last known-good payload, or None when there is none / it is too old."""
    with _CANDLE_CACHE_LOCK:
        entry = _LAST_GOOD.get(key)
        if not entry:
            return None
        stored_at, payload = entry
        age = time.time() - stored_at
        if age > _LAST_GOOD_TTL_SEC:
            _LAST_GOOD.pop(key, None)
            return None
        return payload, age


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
    try:
        rows = service.get_historical_candles(
            contract.symbol,
            provider_interval,
            datetime.combine(from_date, datetime.min.time()),
            datetime.combine(to_date, datetime.max.time()),
            exchange=contract.exch_seg,
            raise_on_error=True,
            # A user just opened this contract's chart: take the dedicated
            # priority slot (1 per 20 s) instead of being refused by the shared
            # EQUITY backfill cooldown, which otherwise blocks option history for
            # 90 s at a time during market hours (measured 2026-11-03).
            priority=True,
        )
    except hist.HistoricalFetchError as exc:
        fallback = _stale_get(cache_key)
        if fallback is not None:
            payload, age = fallback
            logger.warning(
                "option candles for %s served from the last good fetch (%.0fs old): %s",
                contract.symbol, age, exc)
            return {**payload, "cached": True, "stale": True,
                    "stale_age_sec": round(age, 1)}
        raise OptionCandleProviderError(str(exc)) from exc
    except Exception as exc:                       # pragma: no cover - defensive
        raise OptionCandleProviderError("historical fetch failed: %s" % exc) from exc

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
