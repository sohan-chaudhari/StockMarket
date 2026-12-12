"""Live option premium push -- Phase 2C.3.

WHY THIS EXISTS
---------------
The chain page used to re-fetch the whole chain over REST every 10 s: one
optionGreek call (the entire expiry) plus one or two FULL-quote calls, i.e.
~18 provider calls a minute just to make the premiums tick. On a shared
account-wide quota that is both expensive and the reason a chart could be
refused while the chain was polling.

The reference implementation this is modelled on showed the cheaper shape:

    keep the VISIBLE contracts tick-live on the broker socket (mode 3 /
    SNAP_QUOTE, the only mode that carries open interest), then push a
    DELTA-ONLY list of [token, ltp, oi] to the browser and let the table patch
    its own cells in place.

Deliberate properties, each of which matches a failure the reference hit:

* **Delta only.** A quiet contract costs nothing after its first frame, so a
  chain of ~160 contracts is a few KB/s instead of a full payload per tick.
* **Throttled.** At most one frame every ``_MIN_INTERVAL`` seconds (2.5 Hz).
* **The signature advances only when a frame is actually built.** A suppressed
  push can therefore never swallow a change; the next frame simply carries it.
* **Bounded.** ``MAX_TOKENS`` mirrors the broker's ~200 tokens per connection;
  the visible window (strikes x 2) comfortably fits, and anything over the cap
  is refused rather than silently half-subscribed.
* **Scoped.** Watching a new expiry REPLACES the set, so the socket never
  accumulates tokens from chains a visitor has navigated away from.
* **Fresh-tick gate.** A tick older than ``_MAX_TICK_AGE`` seconds is ignored,
  so a frozen quote outside market hours can never look live.

Nothing here feeds the equity path: option ticks live in their own store
(``angelone_service.latest_option_ticks``), their own token set and their own
mode, and this module never touches ``latest_ticks`` or the candle aggregator.
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

#: Broker caps a socket at ~200 tokens (reference finding, same limit we enforce
#: in ``angelone_service.option_subscription_max``). The cap is PER CONNECTION and
#: the equity feed shares that same socket, so the chain deliberately claims only
#: part of it: the default window (15 -> 62 contracts) fits comfortably, and a
#: wider window is truncated here rather than pushing the equity feed over the
#: broker's limit. Truncation is reported in the watch response, never silent.
MAX_TOKENS = 120
#: 2.5 Hz, the reference's chosen ceiling -- fast enough to read as live, cheap
#: enough that a phone on mobile data is not paying for every tick.
_MIN_INTERVAL = 0.4
#: A tick that has not been refreshed for this long is treated as stale.
_MAX_TICK_AGE = 30.0

_LOCK = threading.RLock()
_watched: Dict[str, str] = {}          # token -> symbol
_last_sig: Dict[str, Tuple[float, int]] = {}
_last_frame_at: float = 0.0
#: Seconds per candle interval. A forming bar is bucketed in IST, exactly like the
#: provider's own candles, so a tick-built bar slots into the history without a
#: seam (a UTC bucket would be 5h30m out).
INTERVAL_SECONDS = {"1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600}
_IST_OFFSET = 19800  # +05:30
_forming: Dict[Tuple[str, str], dict] = {}
_last_watch_error: Optional[str] = None


def ist_bucket(ts: float, interval: str) -> int:
    """Start of the IST candle bucket that contains ``ts`` (epoch seconds)."""
    size = INTERVAL_SECONDS.get(str(interval).lower(), 300)
    return int((int(ts) + _IST_OFFSET) // size) * size - _IST_OFFSET


def in_session(ts: float) -> bool:
    """True when ``ts`` falls inside an NSE session (Mon-Fri, 09:15-15:30 IST)."""
    import datetime as _dt
    moment = _dt.datetime.utcfromtimestamp(float(ts) + _IST_OFFSET)
    if moment.weekday() >= 5:
        return False
    minutes = moment.hour * 60 + moment.minute
    return (9 * 60 + 15) <= minutes <= (15 * 60 + 30)


def update_forming(token: str, ltp: float, ts: float, volume=None) -> None:
    """Fold one tick into the forming bar of every interval it belongs to.

    Ticks outside the session are IGNORED. A replayed/stale quote after the close
    used to create forming bars at 21:00, 21:05, ... which then merged into the
    candle response and showed up on the chart as a huge gap after 15:25 (the
    "missing candles" report).
    """
    if not in_session(ts):
        return
    token = str(token)
    for interval in INTERVAL_SECONDS:
        start = ist_bucket(ts, interval)
        key = (token, interval)
        bar = _forming.get(key)
        if bar is None or bar["start"] != start:
            _forming[key] = {"start": start, "open": ltp, "high": ltp,
                             "low": ltp, "close": ltp,
                             "volume": int(volume or 0)}
            continue
        if ltp > bar["high"]:
            bar["high"] = ltp
        if ltp < bar["low"]:
            bar["low"] = ltp
        bar["close"] = ltp
        if volume is not None:
            bar["volume"] = int(volume)


def forming_for(token: str, interval: str) -> Optional[dict]:
    """The forming bar as a candle row, or None when there is nothing live."""
    bar = _forming.get((str(token), str(interval).lower()))
    if not bar:
        return None
    if not in_session(bar["start"]):
        return None
    return {
        "time": _iso_ist(bar["start"]),
        "open": bar["open"], "high": bar["high"],
        "low": bar["low"], "close": bar["close"],
        "volume": bar["volume"],
    }


def _iso_ist(epoch: int) -> str:
    import datetime as _dt
    moment = _dt.datetime.utcfromtimestamp(epoch + _IST_OFFSET)
    return moment.strftime("%Y-%m-%dT%H:%M:%S") + "+05:30"


def _service():
    """The AngelOne service INSTANCE.

    ``angelone_service`` the module exposes a singleton instance of the same
    name (module attribute ``angelone_service.angelone_service``); the tick store
    and the subscribe/unsubscribe methods live on that instance, which is why
    ``main.py`` reaches ``angelone_service.latest_ticks`` and works. Resolve the
    instance explicitly, falling back to the module only if it is absent so the
    deltas degrade to "nothing to send" rather than raising.
    """
    import angelone_service as mod
    return getattr(mod, "angelone_service", mod)


def reset() -> None:
    """Forget every subscription and delta signature (tests, and on shutdown)."""
    global _last_frame_at, _last_watch_error
    with _LOCK:
        _watched.clear()
        _last_sig.clear()
        _forming.clear()
        _last_frame_at = 0.0
        _last_watch_error = None


def watching() -> Dict[str, str]:
    with _LOCK:
        return dict(_watched)


def watch(underlying: str, expiry, strike_window: int) -> dict:
    """Subscribe exactly the contracts of one chain window; drop everything else.

    Returns a summary rather than raising: the caller (an HTTP route) reports
    what was subscribed, and the chain keeps working over REST if the broker
    socket refuses.
    """
    global _last_watch_error

    import option_chain_service as svc
    import option_live_service as live_svc

    svc.require_enabled()
    und = svc._validate_underlying(underlying)
    exp = svc.parse_expiry(expiry)
    master = svc._master(require_fresh=False)

    ladder = master.strikes(und, exp)
    if not ladder:
        raise svc.OptionContractNotFound(
            "%s %s has no listed strikes in the instrument master"
            % (und, exp.isoformat()))

    window = max(1, min(int(strike_window), 50))
    contracts = live_svc._contract_map(master, und, exp, ladder, window)
    if not contracts:
        raise svc.OptionContractNotFound("no master contracts in the requested window")

    wanted = [(str(c.token), str(c.symbol)) for c in contracts.values()]
    if len(wanted) > MAX_TOKENS:
        _last_watch_error = "option_token_limit_reached"
        wanted = wanted[:MAX_TOKENS]

    svc_obj = _service()
    wanted_symbols = {sym for _tok, sym in wanted}

    # Replace, never accumulate: anything not in the new window is released.
    with _LOCK:
        stale_symbols = [sym for sym in _watched.values() if sym not in wanted_symbols]
    if stale_symbols:
        try:
            svc_obj.unsubscribe_option_contracts(stale_symbols)
        except Exception as exc:                        # pragma: no cover - defensive
            logger.warning("[OptionWS] unsubscribe failed: %s", exc)
    with _LOCK:
        # list(...) is REQUIRED: popping from the dict while iterating it raises
        # "dictionary changed size during iteration", which surfaced as a 500 on
        # /api/options/watch the first time a contract left the window.
        for token, symbol in list(_watched.items()):
            if symbol not in wanted_symbols:
                _watched.pop(token, None)
                _last_sig.pop(token, None)

    # The feed has its own switch (OPTIONS_WS_ENABLED) that is OFF by default, and
    # nothing else in the app turns it on. Enabling it here keeps the option feed
    # scoped to "somebody is actually looking at a chain": no chain view, no tokens.
    if not getattr(svc_obj, "option_subscriptions_enabled", False):
        try:
            svc_obj.enable_option_subscriptions(True)
        except Exception as exc:                        # pragma: no cover - defensive
            logger.warning("[OptionWS] could not enable the option feed: %s", exc)

    payload = [{"symbol": sym, "token": tok, "exch_seg": "NFO"} for tok, sym in wanted]
    try:
        summary = svc_obj.subscribe_option_contracts(payload)
    except Exception as exc:                            # pragma: no cover - defensive
        _last_watch_error = str(exc)
        logger.warning("[OptionWS] subscribe failed: %s", exc)
        summary = {"subscribed": [], "rejected": str(exc), "requested": len(payload)}

    with _LOCK:
        for offer in payload:
            if offer["symbol"] in (summary.get("subscribed") or []):
                _watched[offer["token"]] = offer["symbol"]
        if summary.get("rejected"):
            _last_watch_error = str(summary["rejected"])
        active = len(_watched)

    # Warm the contracts a visitor is most likely to click (ATM +-3 strikes) so a
    # chart open is a database read instead of a contended provider call. Paced,
    # background, shared path only -- it can never take the user's slot.
    try:
        import option_warm
        strikes = sorted({float(c.strike) for c in contracts.values()})
        if strikes:
            mid = len(strikes) // 2
            band = set(strikes[max(0, mid - 2): mid + 3])   # ATM +-2: 10 contracts
            option_warm.enqueue([c.symbol for c in contracts.values()
                                 if float(c.strike) in band])
    except Exception as exc:                            # pragma: no cover - defensive
        logger.info("[OptionWS] warmer not started: %s", exc)

    return {
        "underlying": und,
        "expiry": exp.isoformat(),
        "window": window,
        "requested": summary.get("requested") or len(payload),
        "subscribed": len(summary.get("subscribed") or []),
        "already_watching": len(summary.get("skipped") or []),
        "watching": active,
        "rejected": summary.get("rejected") or _last_watch_error,
        "live": bool(active),
    }


def watch_add(contracts) -> dict:
    """Subscribe EXTRA contracts without dropping the chain's set (chart page).

    The chain owns the "replace the whole window" behaviour; a contract chart only
    needs its own token, so this adds to the live set (still capped) and returns a
    small summary. Nothing here can unsubscribe the chain's tokens.
    """
    import option_chain_service as svc

    svc.require_enabled()
    payload = []
    for contract in contracts or []:
        symbol = getattr(contract, "symbol", None) or (contract or {}).get("symbol")
        token = getattr(contract, "token", None) or (contract or {}).get("token")
        if symbol and token:
            payload.append({"symbol": str(symbol), "token": str(token), "exch_seg": "NFO"})

    if not payload:
        return {"added": 0, "watching": len(_watched)}

    svc_obj = _service()
    if not getattr(svc_obj, "option_subscriptions_enabled", False):
        try:
            svc_obj.enable_option_subscriptions(True)
        except Exception:                            # pragma: no cover - defensive
            pass

    with _LOCK:
        already = {tok for tok, _sym in _watched.items()}
        room = max(0, MAX_TOKENS - len(already))
        payload = [c for c in payload if c["token"] not in already][:room]

    summary = {}
    try:
        summary = svc_obj.subscribe_option_contracts(payload) if payload else {}
    except Exception as exc:                        # pragma: no cover - defensive
        logger.warning("[OptionWS] watch_add failed: %s", exc)
        summary = {"subscribed": [], "rejected": str(exc)}

    with _LOCK:
        for offer in payload:
            if offer["symbol"] in (summary.get("subscribed") or []):
                _watched[offer["token"]] = offer["symbol"]

    return {"added": len(summary.get("subscribed") or []),
            "watching": len(_watched),
            "rejected": summary.get("rejected")}


def publish(now: Optional[float] = None) -> Optional[List[list]]:
    """Build the next delta frame, or None when throttled / nothing to send.

    ``[[token, ltp, oi], ...]`` -- the compact shape the browser patches from.
    """
    global _last_sig, _last_frame_at

    moment = time.time() if now is None else now
    with _LOCK:
        if not _watched:
            return None
        if (moment - _last_frame_at) < _MIN_INTERVAL:
            return None
        tokens = dict(_watched)

    store = getattr(_service(), "latest_option_ticks", None)
    if store is None:
        return None
    lock = getattr(_service(), "latest_option_ticks_lock", None)

    if lock is not None:
        with lock:
            ticks = {k: v for k, v in store.items() if k in set(tokens.values())}
    else:                                               # pragma: no cover - defensive
        ticks = {k: v for k, v in store.items() if k in set(tokens.values())}

    updates: List[list] = []
    new_sig: Dict[str, Tuple[float, int]] = {}
    for token, symbol in tokens.items():
        tick = ticks.get(symbol)
        if not tick:
            continue
        ltp = tick.get("ltp")
        try:
            ltp = round(float(ltp), 2)
        except (TypeError, ValueError):
            continue
        if ltp <= 0:
            continue
        received = tick.get("_received_ts")
        if received and (moment - float(received)) > _MAX_TICK_AGE:
            continue                                    # frozen quote: not live
        try:
            oi = int(float(tick.get("oi") or 0))
        except (TypeError, ValueError):
            oi = 0
        # Build the forming candle from the same tick, so a contract chart's last
        # bar moves between REST fetches instead of waiting for the provider.
        update_forming(token, ltp, float(received or moment), tick.get("volume"))
        sig = (ltp, oi)
        new_sig[token] = sig
        if _last_sig.get(token) != sig:
            updates.append([token, ltp, oi])

    # Advance the signature ONLY now that a frame is really being built, so a
    # throttled cycle can never lose a change (the reference's own rule).
    with _LOCK:
        _last_sig = new_sig
        _last_frame_at = moment

    if not updates:
        return None
    return updates


def stats() -> dict:
    with _LOCK:
        return {
            "watching": len(_watched),
            "max_tokens": MAX_TOKENS,
            "min_interval_sec": _MIN_INTERVAL,
            "max_tick_age_sec": _MAX_TICK_AGE,
            "last_frame_at": _last_frame_at,
            "last_error": _last_watch_error,
        }


__all__ = ["MAX_TOKENS", "reset", "watching", "watch", "watch_add", "publish", "stats"]
