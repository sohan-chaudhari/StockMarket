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

import concurrent.futures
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


_EXECUTOR = None
_EXECUTOR_LOCK = threading.Lock()
_INFLIGHT_REFRESH = set()
#: cache_key -> running provider future. A retry for the same contract must JOIN
#: the call already in flight instead of queueing another one behind the broker's
#: 1-per-20s slot (measured: rapid opens made every retry start a fresh call and
#: all of them timed out).
_INFLIGHT_FUTURES = {}
_FUTURES_LOCK = threading.Lock()
#: A stored series that is behind must be topped up, but not once per request --
#: the broker's quota is shared. One attempt per key per cooldown is enough.
_LAST_TOPUP_AT = {}
_TOPUP_COOLDOWN_SEC = float(os.getenv("OPTIONS_CANDLE_TOPUP_COOLDOWN_SEC", "60"))


def _executor():
    """Small bounded pool for provider fetches (never one thread per request)."""
    global _EXECUTOR
    with _EXECUTOR_LOCK:
        if _EXECUTOR is None:
            # 4, not 2: with only two threads, two contracts waiting on the
            # broker limiter made EVERY later contract queue forever, so new
            # opens returned "refreshing" indefinitely (measured 2026-11-05 on
            # NIFTY09NOV2626000CE: 59 s of refreshing, nothing stored).
            _EXECUTOR = concurrent.futures.ThreadPoolExecutor(
                max_workers=max(2, int(os.getenv("OPTIONS_CANDLE_WORKERS", "4"))),
                thread_name_prefix="opt-candles")
        return _EXECUTOR


def _maybe_top_up(key, symbol, fn) -> None:
    """Refresh a stored series that is behind, at most once per cooldown."""
    now = time.time()
    with _FUTURES_LOCK:
        last = _LAST_TOPUP_AT.get(key)
        if last is not None and (now - last) < _TOPUP_COOLDOWN_SEC:
            return
        _LAST_TOPUP_AT[key] = now
    _refresh_in_background(key, symbol, fn)


_FUTURE_STARTED = {}


def _shared_future(key, factory):
    """One provider call per cache key, shared by every caller that wants it."""
    with _FUTURES_LOCK:
        future = _INFLIGHT_FUTURES.get(key)
        if future is None or future.done():
            future = _executor().submit(factory)
            _INFLIGHT_FUTURES[key] = future
            _FUTURE_STARTED[key] = time.time()
            future.add_done_callback(_forget_future(key))
        return future


def _forget_future(key):
    def _done(_f):
        with _FUTURES_LOCK:
            _INFLIGHT_FUTURES.pop(key, None)
            _FUTURE_STARTED.pop(key, None)
    return _done


def _future_age(key) -> float:
    started = _FUTURE_STARTED.get(key)
    return (time.time() - started) if started else 0.0


def _refresh_in_background(key, symbol, fn) -> None:
    """Refresh a cached contract without making the visitor wait.

    Deduplicated per cache key so repeated opens cannot pile up threads, and
    every failure is swallowed -- the caller already has usable data.
    """
    with _EXECUTOR_LOCK:
        if key in _INFLIGHT_REFRESH:
            return
        _INFLIGHT_REFRESH.add(key)

    def _run():
        try:
            fn()
        except Exception as exc:
            logger.info("background refresh for %s failed: %s", symbol, exc)
        finally:
            with _EXECUTOR_LOCK:
                _INFLIGHT_REFRESH.discard(key)

    threading.Thread(target=_run, daemon=True,
                     name="opt-candles-refresh").start()


def _merge_forming(payload: dict, contract, interval: str) -> dict:
    """Fold the tick-built forming bar into a candle payload.

    Only for a contract we are actually streaming (the forming store is populated
    by ``option_live_ws.publish()``), and only when its IST bucket is at or after
    the last provider candle -- so it can extend the series but never rewrite
    history. Buckets match because both are aligned in IST.
    """
    try:
        import option_live_ws as live_ws
        forming = live_ws.forming_for(contract.token, interval)
    except Exception:                               # pragma: no cover - defensive
        return payload
    if not forming:
        return payload

    candles = list(payload.get("candles") or [])
    if candles:
        last_time = str(candles[-1].get("time") or "")
        if forming["time"] == last_time:
            candles[-1] = forming
        elif forming["time"] > last_time:
            candles.append(forming)
        else:
            return payload                              # older bucket: leave history alone
    else:
        candles = [forming]

    return {**payload, "candles": candles, "count": len(candles),
            "forming": forming, "live_bar": True}


_INTERVAL_SECONDS = {"1m": 60, "5m": 300, "15m": 900, "30m": 1800,
                     "1h": 3600, "1D": 86400}

#: Timeframes DERIVED from 5m instead of being fetched again. This is exactly
#: what the equity side already does (15m/30m/1h are rebuilt from stored 5m), and
#: for a contract it matters even more: a second provider call for the same bars
#: costs the shared historical quota and stores a duplicate series.
DERIVED_FROM_5M = {"15m", "30m", "1h"}


def _resample_candles(candles: list, interval: str) -> list:
    """Aggregate 5m bars into 15m / 30m / 1h, IST-aligned like the provider.

    OHLC is first-open / max-high / min-low / last-close and volume is summed, so
    a derived bar is identical to what the provider would have returned.
    """
    size = _INTERVAL_SECONDS.get(str(interval).lower())
    if not size:
        return list(candles or [])

    import datetime as _dt
    ist = _dt.timezone(_dt.timedelta(hours=5, minutes=30))
    buckets = {}
    order = []

    for bar in candles or []:
        raw = bar.get("time")
        try:
            moment = _dt.datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
        except (TypeError, ValueError):
            continue
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=ist)
        moment = moment.astimezone(ist)
        start = moment.replace(minute=0, second=0, microsecond=0) + \
            _dt.timedelta(minutes=(moment.minute // (size // 60)) * (size // 60))

        slot = buckets.get(start)
        if slot is None:
            buckets[start] = {
                "time": start.isoformat(),
                "open": bar["open"], "high": bar["high"],
                "low": bar["low"], "close": bar["close"],
                "volume": int(bar.get("volume") or 0),
            }
            order.append(start)
        else:
            slot["high"] = max(slot["high"], bar["high"])
            slot["low"] = min(slot["low"], bar["low"])
            slot["close"] = bar["close"]
            slot["volume"] += int(bar.get("volume") or 0)

    order.sort()
    return [buckets[key] for key in order]


def _warming(base: dict, interval: str) -> dict:
    """A 200 body meaning "this contract is being fetched right now".

    A cold contract used to hold the HTTP request open and then answer 503, which
    the network panel shows as a red failure and the chart treats as an error --
    reported by a user as `candles?... 503, 12.61 s` with a second request left
    pending. "Not fetched yet" is not a failure: return immediately, let the
    shared future / warmer store the bars, and let the chart keep its loading
    badge and retry.
    """
    return {**base, "supported": True, "reason": "warming",
            "refreshing": True, "candles": [], "count": 0,
            "interval": interval, "source": "warming"}


#: The broker refuses with a raw, ugly string ("Couldn't parse the JSON response
#: received from the server: b'Access denied because of exceeding access rate'").
#: Never show that to a visitor: it is a WAIT, not a broken chart.
_RATE_LIMIT_MARKERS = ("exceeding access rate", "access denied", "rate limit",
                       "too many requests", "exceeded")


def _friendly_provider_error(exc) -> "OptionCandleProviderError":
    """Turn provider noise into something a visitor can act on.

    Both of these are WAITS, not failures, so they must be marked retryable --
    otherwise the chart paints a hard error while the condition clears itself.
    """
    text = str(exc)
    low = text.lower()

    if "priority slot busy" in low:
        err = OptionCandleProviderError(
            "Another chart is loading history from the provider right now; retrying.")
        err.retryable = True
        return err

    if any(marker in low for marker in _RATE_LIMIT_MARKERS) or "cooldown" in low:
        err = OptionCandleProviderError(
            "The data provider is rate-limiting history requests right now; retrying.")
        err.retryable = True
        return err

    # BROKER SESSION NOT READY. Also a wait, not a failure: the service had just
    # restarted and had not re-authenticated yet. Measured 2026-11-05 16:02:54 --
    # a contract opened inside the restart window showed the raw internal text
    # "No candles shown: Not logged in. Call login() first." and the chart gave up,
    # because this was not marked retryable.
    if "not logged in" in low or "call login()" in low or "invalid token" in low             or "session expired" in low or "session is not" in low:
        err = OptionCandleProviderError(
            "The broker session is reconnecting; the chart will load in a moment.")
        err.retryable = True
        return err

    return OptionCandleProviderError(text)


def bounded_window_days(asked: int, expiry, today) -> int:
    """How much history to ASK for, given the contract's own life.

    A weekly contract exists for days, so a 90-day request is almost entirely
    empty range; a monthly for a few weeks. The window is therefore
    ``min(asked, life + LISTING_LEAD_DAYS)`` -- enough to cover its listing, never
    a year of nothing.
    """
    try:
        life_days = max(0, (expiry - today).days)
    except Exception:                                # pragma: no cover - defensive
        return max(1, int(asked))
    return max(1, min(int(asked), life_days + LISTING_LEAD_DAYS))


def _market_is_open() -> bool:
    try:
        import database as db
        from aggregator import is_market_hour
        return bool(is_market_hour(db.get_ist_now()))
    except Exception:                                # pragma: no cover - defensive
        return False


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
#: Intraday history is capped at 90 days (provider limit for 5m and the life of
#: most contracts); a DAILY series may span a year, which is what the chart's
#: "ALL" range asks for.
MAX_DAYS = 90
MAX_DAYS_DAILY = 365
DEFAULT_DAYS = 5
#: A contract only exists from its listing to its expiry, so a window longer than
#: its life asks the provider for data that cannot exist -- for a WEEKLY contract
#: that is almost all of a 90-day request. Listings start roughly a month and a
#: half before expiry, so the window is clamped to life + this lead.
LISTING_LEAD_DAYS = 45


class OptionCandleError(Exception):
    """Base class for option-candle failures (mapped to HTTP by the router)."""

    code = "option_candle_error"
    status = 503
    #: True when retrying shortly is likely to succeed (a fetch still running,
    #: a busy provider slot). The chart uses this to keep showing "loading"
    #: instead of declaring a failure.
    retryable = False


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


def _fetch_for_warmup(contract, interval: str, days: int, priority: bool = False) -> list:
    """Provider fetch used ONLY by the background warmer.

    Deliberately bypasses the user path (no priority slot, no cache reads): a
    warm-up must never consume the 1-per-20s budget a real click needs.
    """
    provider_interval = _normalise_interval(interval)
    today = svc.now_ist_date()
    to_date = min(today, contract.expiry)
    from_date = to_date - timedelta(days=max(1, int(days)))

    import historical_service as hist
    rows = hist.historical_service.get_historical_candles(
        contract.symbol, provider_interval,
        datetime.combine(from_date, datetime.min.time()),
        datetime.combine(to_date, datetime.max.time()),
        exchange=contract.exch_seg, raise_on_error=True, priority=priority)

    out = []
    for row in rows or []:
        if isinstance(row, dict):
            try:
                ts = row.get("timestamp") or row.get("time")
                out.append({"time": ts.isoformat() if hasattr(ts, "isoformat") else str(ts),
                            "open": float(row["open"]), "high": float(row["high"]),
                            "low": float(row["low"]), "close": float(row["close"]),
                            "volume": int(float(row.get("volume") or 0))})
            except (KeyError, TypeError, ValueError):
                continue
        elif isinstance(row, (list, tuple)) and len(row) >= 6:
            ts = row[0]
            try:
                out.append({"time": ts.isoformat() if hasattr(ts, "isoformat") else str(ts),
                            "open": float(row[1]), "high": float(row[2]),
                            "low": float(row[3]), "close": float(row[4]),
                            "volume": int(float(row[5]))})
            except (TypeError, ValueError):
                continue
    return out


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
        _limit = MAX_DAYS_DAILY if str(interval).lower() == "1d" else MAX_DAYS
        window_days = max(1, min(int(days), _limit))
    except (TypeError, ValueError):
        raise svc.InvalidOptionRequest("days must be an integer")

    contract = resolve_contract(symbol, require_fresh=require_fresh)
    today = as_of or svc.now_ist_date()

    # DON'T ASK FOR WHAT CANNOT EXIST. Weekly contracts live days, monthlies a few
    # weeks -- requesting 90 (or 365) days of history for them wastes provider
    # quota on empty ranges. Bound the window by the contract's own life; we still
    # keep whatever is stored (retention is expiry + 7 days).
    window_days = bounded_window_days(window_days, contract.expiry, today)

    # 15m / 30m / 1h are DERIVED from 5m, exactly like the equity side. Without
    # this, switching a contract chart to 15m issued a SECOND provider call for
    # bars we already had (and stored a duplicate series): slower, and it spends
    # the shared historical quota twice for the same data.
    if str(interval).lower() in DERIVED_FROM_5M:
        five = fetch_option_candles(symbol, interval="5m", days=window_days,
                                    require_fresh=require_fresh, as_of=as_of)
        bars = _resample_candles(five.get("candles") or [], interval)
        return {**five,
                "interval": interval,
                "provider_interval": None,
                "source": "resample:5m",
                "candles": bars,
                "count": len(bars),
                "persisted": False}

    # Serve a recent identical request from memory: the provider's historical
    # quota is the scarce resource here (the equity backfill shares it), and a
    # chart is re-requested on open and on every self-heal retry.
    cache_key = _cache_key(contract.symbol, interval, window_days, today)
    cached_payload = _cache_get(cache_key)
    if cached_payload is not None:
        return _merge_forming({**cached_payload, "cached": True}, contract, interval)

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

    def _provider_payload():
        """Fetch from the provider and store. Raises OptionCandleProviderError.

        ROUTING, measured live 2026-11-03 in both directions: the SHARED paced
        path queues behind the equity backfill (49 s, two gateway 504s), so it is
        never used for a chart open; the PRIORITY path is the fast lane but is a
        global "1 user repair per 20 s" slot. So always take the fast lane and,
        when the slot is occupied, wait for it (bounded) rather than dropping to a
        path that cannot answer in time.
        """
        slot_busy = "priority slot busy"
        # 3 s, not 10. When the single user-repair slot is held (almost always the
        # equity backfill), waiting longer does not help: measured 2026-11-05
        # 06:45 IST, five cold chain contracts each answered 503 provider_error
        # after 10.2-11.1 s and the page then retried -- the repeated
        # candles?... 503 rows a user showed in the network panel.
        max_wait = float(os.getenv("OPTIONS_CANDLE_SLOT_WAIT_SEC", "3"))
        waited = 0.0
        rows = None
        last_exc = None
        while True:
            try:
                rows = _fetch(True)
                break
            except hist.HistoricalFetchError as exc:
                last_exc = exc
                if slot_busy not in str(exc).lower() or waited >= max_wait:
                    break
                time.sleep(1.0)
                waited += 1.0
            except Exception as exc:              # pragma: no cover - defensive
                raise _friendly_provider_error(exc) from exc

        if rows is None:
            msg = str(last_exc or "")
            if "priority slot busy" in msg.lower():
                # Not this contract's fault: the broker slot is held. Queue it on
                # the warmer and tell the chart to come back, rather than returning
                # provider_error and making the browser hammer the endpoint.
                try:
                    import option_warm
                    option_warm.enqueue([contract.symbol])
                except Exception:
                    pass
                warming = OptionCandleProviderError(
                    "This contract is being fetched from the broker now; it will "
                    "appear on the next attempt.")
                warming.retryable = True
                raise warming
            raise _friendly_provider_error(last_exc)

        if not rows:
            # The call SUCCEEDED and the provider genuinely has no rows for this
            # contract/window. That is "unsupported", not an outage.
            #
            # CACHE THE VERDICT. It was not cached before, so every poll created a
            # NEW provider call and waited out the whole bound again: measured
            # 2026-11-05 on NIFTY09NOV2624750PE, three calls in a row at 3.0 / 3.1 /
            # 4.0 s all answering "warming" -- and in the browser six requests at
            # 4.3 s each for one contract that simply has no history. The memory
            # cache's own TTL expires it, so a contract that starts trading later is
            # picked up on the next refresh.
            _empty = {**base, "supported": False,
                      "reason": "provider_returned_no_candles",
                      "candles": [], "count": 0}
            try:
                _cache_put(cache_key, _empty)
            except Exception:
                pass
            return _empty

        candles = []
        for row in rows:
            # historical_service returns DICTS ({timestamp, open, high, low,
            # close, volume}). Accepting only lists/tuples silently dropped every
            # row, so a good provider response came back as supported=1, count=0
            # and the contract chart stayed empty (measured 2026-11-03).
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
        if candles:                              # never cache an empty/partial body
            _cache_put(cache_key, payload)
            # Persist so the next open of this contract is a database read.
            try:
                import option_candle_store as store
                store.write(contract, interval, candles)
            except Exception as exc:             # pragma: no cover - defensive
                logger.info("option candle persist failed: %s", exc)
        return payload

    _force_fetch = False

    # ------------------------------------------------------- DATABASE FIRST
    # A contract's CLOSED bars never change again, so once they are stored the
    # provider is not needed at all. This is the whole point: the broker's
    # historical quota is account-wide and shared with the equity backfill, and a
    # chart was costing one provider call per open, per contract.
    try:
        import option_candle_store as store
        start_dt = datetime.combine(from_date, datetime.min.time())
        end_dt = datetime.combine(to_date, datetime.max.time())
        covered, latest = store.is_covered(
            contract.token, interval, start_dt, end_dt,
            _market_is_open(), _INTERVAL_SECONDS.get(interval.lower(), 300))
        # STORED FIRST, ALWAYS.
        # store.is_covered() only reports `latest` when the series is COMPLETE to
        # the broker's tail. Requiring it here meant a contract holding hundreds of
        # stored bars but with a missing tail skipped this whole block and answered
        # {"refreshing": true, "candles": []} for ever -- measured 2026-11-07 on
        # NIFTY09NOV2624500CE: 238 rows in option_candles, 370-byte empty body,
        # chart stuck on "LOADING CANDLES". Completeness is a reason to TOP UP (the
        # code below already does that), never a reason to withhold what we have.
        if latest is None:
            try:
                _pre = store.read(contract.token, interval, start_dt, end_dt)
                if _pre:
                    latest = _pre[-1].get("time")
                    covered = False
            except Exception:
                pass
        if latest is not None:
            stored = store.read(contract.token, interval, start_dt, end_dt)
            if stored:
                market_open_now = _market_is_open()
                # While the session runs, a slightly stale tail is served at once
                # and topped up in the background (a visitor must never wait on
                # the broker mid-session). OFF-PEAK the quota is free, so an
                # incomplete series is fetched BEFORE serving -- that is what made
                # a chart opened after the close show data stopping at 11:25.
                # STORED BARS ARE ALWAYS SERVED IMMEDIATELY. This block used to
                # fall through to a BLOCKING provider call whenever the stored
                # series was incomplete and the market was closed ("off-peak the
                # quota is free, so fetch before serving"). Measured 2026-11-05
                # 06:20 IST on a contract that was not stored yet: the request sat
                # on the provider for 20-30 s (the priority slot is 1 per 20 s and
                # the equity SyncRepair jobs were holding it), returned 503, and the
                # chart stayed on "LOADING CANDLES..." -- while the same contract
                # answered in 12 ms once its 231 bars reached the store. The visitor
                # is waiting NOW, so serve what is stored and top up in the
                # background; the 60 s resync picks the rest up. `_force_fetch` is
                # therefore only used when NOTHING is stored for this contract.
                payload = {**base, "supported": True, "reason": None,
                           "candles": stored, "count": len(stored),
                           "cached": True, "source": "db"}
                if not covered:
                    _maybe_top_up(cache_key, contract.symbol, _provider_payload)
                    payload["stale"] = True
                    payload["refreshing"] = True
                return _merge_forming(payload, contract, interval)
    except Exception as exc:                         # pragma: no cover - defensive
        logger.info("option candle store unavailable (%s); falling back to provider", exc)

    # ------------------------------------------------ STALE-WHILE-REVALIDATE
    # A contract that has EVER loaded keeps loading instantly: the last good
    # history (memory, then disk) is returned at once and refreshed in the
    # background. This is what stops the chart sitting blank for 40-60 s.
    stale = None if _force_fetch else _stale_get(cache_key)
    if stale is not None:
        payload, age = stale
        _refresh_in_background(cache_key, contract.symbol, _provider_payload)
        return _merge_forming({**payload, "cached": True, "stale": True,
                               "stale_age_sec": round(age, 1)}, contract, interval)

    # Nothing cached at all: this is the only case that must wait for the
    # provider. Bound it well inside the gateway's 60 s so the browser gets an
    # answer it can show instead of a 504 -- the worker keeps running and stores
    # the result, so the next attempt is instant.
    # 4 s, not 12. Holding the request open while the broker slot is busy is
    # exactly what produced the reported `candles?... 503, 12.61 s`. Answer fast
    # with a WARMING body and let the work finish in the background.
    # 1.5 s, not 4. The chart retries at 2/3/5/8/13/20 s, so there is no point
    # holding the HTTP request open for 4 s first: measured 2026-11-06 in the
    # browser, every cold contract paid a 4.37 s first call before even starting
    # to retry. Short wait, quick retries, and the in-flight short-circuit makes
    # every follow-up call ~10 ms.
    wait_sec = float(os.getenv("OPTIONS_CANDLE_FETCH_WAIT_SEC", "1.5"))

    # NEVER QUEUE BEHIND A FETCH THAT IS ALREADY RUNNING. Measured 2026-11-05 on a
    # cold contract: six identical /api/options/candles requests at 4.33-4.51 s
    # each, all returning the same empty "warming" body -- the browser was waiting
    # out the 4 s bound six times over for a single underlying provider call. If a
    # fetch for this exact key is in flight, answer "refreshing" IMMEDIATELY and let
    # the chart retry; only the first caller pays the wait.
    with _FUTURES_LOCK:
        _inflight = _INFLIGHT_FUTURES.get(cache_key)
    if _inflight is not None and not _inflight.done():
        return _warming(base, interval)

    future = _shared_future(cache_key, _provider_payload)
    try:
        payload = future.result(timeout=wait_sec)
    except concurrent.futures.TimeoutError:
        # A future that never even STARTS (every worker parked on the broker
        # limiter) would otherwise answer "refreshing" forever and the chart
        # would spin indefinitely. Past the cap, stop pretending: say the
        # provider did not answer and let the chart show a message.
        age = _future_age(cache_key)
        limit = float(os.getenv("OPTIONS_CANDLE_FUTURE_MAX_SEC", "45"))
        if age > limit:
            with _FUTURES_LOCK:
                _INFLIGHT_FUTURES.pop(cache_key, None)
                _FUTURE_STARTED.pop(cache_key, None)
            logger.info("option candles: %s gave up after %.0fs waiting for the "
                        "provider", contract.symbol, age)
            return {**base, "supported": False, "reason": "provider_timeout",
                    "candles": [], "count": 0}
        return _warming(base, interval)
    except OptionCandleProviderError as exc:
        if getattr(exc, "retryable", False):
            return _warming(base, interval)
        raise
    return _merge_forming({**payload, "cached": False}, contract, interval)


__all__ = ["INTERVALS", "DEFAULT_INTERVAL", "OptionCandleError",
           "OptionCandleUnsupported", "OptionCandleProviderError",
           "OptionCandleLiveModeRequired", "resolve_contract",
           "fetch_option_candles"]
