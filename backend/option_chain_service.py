"""Option Chain backend service -- Phase 1 (instrument foundation).

Wraps the Phase 0 index (``option_instruments``) for HTTP consumers in
``routers/option_chain_router.py``.

This module owns POLICY -- what counts as a valid request, what "today" means,
what is not-found -- and delegates DATA to ``option_instruments``. It performs
no I/O beyond reading the local instrument master.

SCOPE (Phase 1)
---------------
Instrument metadata only: underlyings, expiries, strikes, contract resolution
and master freshness. There are **no prices, no chain snapshots and no provider
calls**, so nothing here can be mistaken for live market data. The live chain
(quotes, OI, IV, bid/ask) is Phase 2+ and will be a separate, flagged surface.

EXCHANGE SEGMENT
----------------
Every contract resolved here is ``NFO`` / ``OPTIDX``. NSE cash is never used
as a fallback: resolving an option to a cash token would silently attach
another instrument's prices to it later, which is worse than resolving to
nothing.

DATE SEMANTICS
--------------
Every date-sensitive decision uses ``database.get_ist_now().date()`` -- the IST
trading date -- never the host clock's date. A UTC-based server would otherwise
shift the expiry boundary by a day between 00:00 and 05:30 IST.
"""

from __future__ import annotations

import copy
import logging
import os
import threading
import time
from datetime import date, timedelta
from typing import Dict, List, Optional

import database
import option_instruments as oi

logger = logging.getLogger(__name__)

#: Only NSE F&O index options are in scope.
EXCH_SEG = oi.DEFAULT_EXCH_SEG                       # "NFO"
INSTRUMENT_TYPE = "OPTIDX"

#: Where the instrument master lives, if not the packaged default. Lets a
#: developer point at a verified copy (see
#: docs/OPTION_CHAIN_INSTRUMENT_MASTER_REFRESH.md) without touching code.
MASTER_PATH_ENV = "OPTIONS_MASTER_PATH"

_VALID_OPTION_TYPES = ("CE", "PE")


# --------------------------------------------------------------------------
# Errors -- mapped to HTTP status codes by the router
# --------------------------------------------------------------------------


class InvalidOptionRequest(ValueError):
    """Caller supplied an invalid underlying / expiry / strike / option type.

    Maps to HTTP 400. Distinct from ``OptionContractNotFound`` so "you typed
    nonsense" and "that contract does not exist" never look the same.
    """


class OptionContractNotFound(LookupError):
    """A well-formed request for an instrument the master does not contain.

    Maps to HTTP 404.
    """


# --------------------------------------------------------------------------
# Infrastructure helpers
# --------------------------------------------------------------------------


def master_path() -> str:
    """Path of the instrument master this service reads."""
    override = os.getenv(MASTER_PATH_ENV, "").strip()
    return override or oi.default_master_path()


def now_ist_date() -> date:
    """Today's date in IST. Never the host clock (Phase 1 requirement)."""
    return database.get_ist_now().date()


def warm_master() -> Optional[oi.OptionInstrumentMaster]:
    """Best-effort preload, called once from application startup.

    Never raises: a missing or stale master must not stop the app booting.
    Uses the module-level singleton, so later requests reuse this index rather
    than re-parsing 37 MB. No thread pool, timer or background loop is created.
    """
    try:
        master = oi.warm(master_path())
    except Exception as exc:                        # pragma: no cover - defensive
        logger.warning("option instrument master warm failed: %s", exc)
        return None

    if master is None:
        logger.warning(
            "option instrument master unavailable at startup (%s); the options "
            "API will report 503 until it is provided",
            master_path(),
        )
        return None

    logger.info(
        "option instrument master ready: %d contracts, underlyings=%s, age=%s (%s)",
        len(master),
        master.supported_underlyings(),
        master.age_hours(),
        master.age_source(),
    )
    return master


def _master(require_fresh: bool = False):
    """Fetch the shared index, letting master errors propagate for mapping."""
    return oi.get_master(master_path(), require_fresh=require_fresh)


# --------------------------------------------------------------------------
# Validation
# --------------------------------------------------------------------------


def _validate_underlying(underlying: Optional[str]) -> str:
    und = (underlying or "").strip().upper()
    if not und:
        raise InvalidOptionRequest("underlying is required")
    if und not in oi.SUPPORTED_UNDERLYINGS:
        raise InvalidOptionRequest(
            "unsupported underlying %r (supported: %s)"
            % (underlying, ", ".join(oi.SUPPORTED_UNDERLYINGS))
        )
    return und


def _validate_option_type(option_type: Optional[str]) -> str:
    otype = (option_type or "").strip().upper()
    if otype not in _VALID_OPTION_TYPES:
        raise InvalidOptionRequest(
            "option_type must be one of %s" % ", ".join(_VALID_OPTION_TYPES)
        )
    return otype


def parse_expiry(value) -> date:
    """Parse a caller-supplied expiry into a date, or raise a 400-shaped error."""
    try:
        return oi.parse_master_expiry(value)
    except oi.OptionInstrumentError as exc:
        raise InvalidOptionRequest("invalid expiry %r: %s" % (value, exc))


def _validate_symbol(symbol: Optional[str]) -> str:
    """Check the SHAPE of a contract symbol (presence is checked separately)."""
    sym = (symbol or "").strip().upper()
    if not sym:
        raise InvalidOptionRequest("symbol is empty")
    for underlying in oi.SUPPORTED_UNDERLYINGS:
        if sym.startswith(underlying):
            try:
                oi.parse_option_symbol(sym, underlying)
            except oi.OptionSymbolError as exc:
                raise InvalidOptionRequest("invalid option symbol %r: %s" % (symbol, exc))
            return sym
    raise InvalidOptionRequest(
        "symbol %r does not start with a supported underlying (%s)"
        % (symbol, ", ".join(oi.SUPPORTED_UNDERLYINGS))
    )


# --------------------------------------------------------------------------
# Freshness -- embedded in every response so the UI can flag old master data
# --------------------------------------------------------------------------


def master_summary(include_content: bool = True, as_of: Optional[date] = None) -> Dict[str, object]:
    """Compact, JSON-safe freshness block.

    ``usable`` is always a bool (Phase 1 consumes it directly to decide whether
    the options surface can render at all). ``is_stale`` says the data may be
    outdated; the two are independent -- a stale master is still usable.
    """
    today = as_of or now_ist_date()
    try:
        report = oi.freshness_report(
            master_path(), include_content=include_content, as_of=today
        )
    except Exception as exc:                       # pragma: no cover - defensive
        logger.warning("option master freshness unavailable: %s", exc)
        return {
            "usable": False,
            "is_stale": None,
            "stale_reason": None,
            "error": str(exc),
        }

    summary: Dict[str, object] = {
        "usable": bool(report["usable"]),
        "is_stale": bool(report["is_stale"]),
        "stale_reason": report["stale_reason"],
    }

    file_info = report["file"]
    if file_info:
        summary["age_hours"] = file_info["age_hours"]
        summary["age_source"] = file_info["age_source"]
        summary["fetched_at"] = file_info["fetched_at"]
        summary["max_age_hours"] = file_info["max_age_hours"]
        summary["sidecar_error"] = file_info["sidecar_error"]
    else:
        summary["age_hours"] = None
        summary["age_source"] = None
        summary["fetched_at"] = None
        summary["max_age_hours"] = None
        summary["sidecar_error"] = None

    content = report["content"]
    if content:
        summary["suspect_underlyings"] = content["suspicious"]
        summary["missing_underlyings"] = content["missing_underlyings"]
        summary["expiry_gap_limits"] = content["thresholds"]

    error = report["file_error"] or report["content_error"]
    if error:
        summary["error"] = error
    return summary


def _envelope(as_of: date, **payload) -> Dict[str, object]:
    """Uniform response shape shared by every options endpoint."""
    body: Dict[str, object] = {
        "as_of": as_of.isoformat(),
        "exch_seg": EXCH_SEG,
        "instrument_type": INSTRUMENT_TYPE,
    }
    body.update(payload)
    body["master"] = master_summary(as_of=as_of)
    return body


# --------------------------------------------------------------------------
# Phase 2B: feature flags and data modes (Step 2)
# --------------------------------------------------------------------------

OPTIONS_ENABLED_ENV = "OPTIONS_ENABLED"
OPTIONS_DATA_MODE_ENV = "OPTIONS_DATA_MODE"
OPTIONS_LIVE_AUTHORIZED_ENV = "OPTIONS_LIVE_AUTHORIZED"

VALID_DATA_MODES = ("mock", "cached", "live")
DEFAULT_DATA_MODE = "mock"

_TRUTHY = ("1", "true", "yes", "on")


class OptionChainError(Exception):
    """Base class for option-chain service errors."""


class OptionsDisabled(OptionChainError):
    """The feature flag is off -- the API must behave as if it does not exist."""


class OptionsLiveNotAuthorized(OptionChainError):
    """Live data was requested but is not separately authorised (fails closed)."""


def is_enabled() -> bool:
    """``OPTIONS_ENABLED`` is OFF unless explicitly switched on."""
    return (os.getenv(OPTIONS_ENABLED_ENV, "0") or "").strip().lower() in _TRUTHY


def data_mode() -> str:
    """``OPTIONS_DATA_MODE`` -- ``mock`` (default), ``cached`` or ``live``.

    An unrecognised value resolves to ``mock``: an operator typo must not
    accidentally enable live provider traffic.
    """
    raw = (os.getenv(OPTIONS_DATA_MODE_ENV, DEFAULT_DATA_MODE) or "").strip().lower()
    return raw if raw in VALID_DATA_MODES else DEFAULT_DATA_MODE


def live_authorized() -> bool:
    """Live data requires a *second, explicit* switch. Default OFF."""
    return (
        os.getenv(OPTIONS_LIVE_AUTHORIZED_ENV, "0") or ""
    ).strip().lower() in _TRUTHY


def status() -> Dict[str, object]:
    """Self-describing feature state.

    Served even when the feature is disabled -- the frontend needs to know
    whether to render the Option Chain entry at all.
    """
    mode = data_mode()
    return {
        "enabled": is_enabled(),
        "mode": mode,
        "mock": mode == "mock",
        "live_authorized": live_authorized(),
        "exch_seg": EXCH_SEG,
        "instrument_type": INSTRUMENT_TYPE,
        "underlyings": list(oi.SUPPORTED_UNDERLYINGS),
        "supports": {
            "chain": True,
            "analytics": True,
            "historical_candles": False,   # not verified/provisioned in 2B
        },
    }


def require_enabled() -> None:
    if not is_enabled():
        raise OptionsDisabled(
            "option chain is disabled (set %s=1 to enable)" % OPTIONS_ENABLED_ENV
        )


# --------------------------------------------------------------------------
# Step 3: mock option chain (deterministic, bounded, short-lived)
# --------------------------------------------------------------------------

CHAIN_CACHE_TTL_SEC = 30.0
CHAIN_CACHE_MAX_ENTRIES = 12
DEFAULT_STRIKE_WINDOW = 20

_CHAIN_CACHE: Dict[str, object] = {}
_CHAIN_LOCK = threading.Lock()


def reset_chain_cache() -> None:
    with _CHAIN_LOCK:
        _CHAIN_CACHE.clear()


def chain_cache_info() -> Dict[str, object]:
    with _CHAIN_LOCK:
        return {
            "entries": len(_CHAIN_CACHE),
            "max_entries": CHAIN_CACHE_MAX_ENTRIES,
            "ttl_sec": CHAIN_CACHE_TTL_SEC,
        }


def _mock_ltp(symbol: str) -> float:
    """Deterministic synthetic premium derived from the symbol.

    This is MOCK data. It is derived from a hash so repeated calls and repeated
    test runs agree, it never changes intraday, and every response carrying it
    is labelled ``"mode": "mock"``. It is never compared with, or presented as,
    a real market price.
    """
    seed = 0
    for ch in symbol:
        seed = (seed * 131 + ord(ch)) & 0xFFFFFFFF
    return round(20.0 + (seed % 48000) / 100.0, 2)


def _mock_row(contract, mode: str) -> Dict[str, object]:
    """One chain row: a mock premium, and explicit ``null`` for everything we
    cannot source. Unavailable is ``null``, never ``0`` -- a real zero OI must
    stay distinguishable from "we do not know"."""
    return {
        "symbol": contract.symbol,
        "token": contract.token,
        "strike": contract.strike,
        "option_type": contract.option_type,
        "ltp": _mock_ltp(contract.symbol) if mode == "mock" else None,
        "oi": None,
        "oi_change": None,
        "volume": None,
        "iv": None,
        "bid": None,
        "ask": None,
        "greeks": None,
        "quote_state": "mock" if mode == "mock" else "unavailable",
    }


def chain(
    underlying: str,
    expiry,
    strike_window: int = DEFAULT_STRIKE_WINDOW,
    require_fresh: bool = False,
) -> Dict[str, object]:
    """Option chain for one (underlying, expiry), from the mock source.

    Only ``ltp`` carries a (mock) value. OI, change-in-OI, volume, IV, bid/ask
    and greeks are ``null`` because Phase 2B has **no verified source** for
    them -- fabricating them would be worse than showing nothing.
    """
    require_enabled()
    mode = data_mode()
    # FAIL CLOSED. A non-mock mode must never silently degrade to mock data,
    # and live traffic needs its own explicit authorisation switch.
    if mode == "live" and not live_authorized():
        raise OptionsLiveNotAuthorized(
            "OPTIONS_DATA_MODE=live requires %s=1; refusing to serve live data"
            % OPTIONS_LIVE_AUTHORIZED_ENV
        )
    if mode != "mock":
        raise OptionChainError(
            "OPTIONS_DATA_MODE=%s has no verified source in this build; no "
            "fallback to mock is performed" % mode
        )
    und = _validate_underlying(underlying)
    exp = parse_expiry(expiry)
    as_of = now_ist_date()
    master = _master(require_fresh=require_fresh)

    known = set(master.expiries(und, as_of=as_of, include_expired=True))
    if exp not in known:
        raise OptionContractNotFound("%s has no expiry on %s" % (und, exp.isoformat()))

    ladder = master.strikes(und, exp)
    if not ladder:
        raise OptionContractNotFound(
            "%s %s has no listed strikes in the instrument master" % (und, exp.isoformat())
        )

    window = max(1, min(int(strike_window), 50))

    # PHASE 2B.1 (m4): the cache is now READ, not just written. It is consulted
    # only AFTER the same validation a miss would go through (underlying, expiry
    # known to the master, a non-empty ladder) and after the master freshness
    # gate, so a cached body can never bypass a check that a fresh build makes.
    cached = cached_chain(und, exp, window, mode)
    if cached is not None:
        return cached

    mid = len(ladder) // 2
    lo, hi = max(0, mid - window), min(len(ladder), mid + window + 1)
    selected = ladder[lo:hi]

    rows = []
    for strike in selected:
        ce = master.contract(und, exp, strike, "CE")
        pe = master.contract(und, exp, strike, "PE")
        rows.append(
            {
                "strike": strike,
                "ce": _mock_row(ce, mode) if ce is not None else None,
                "pe": _mock_row(pe, mode) if pe is not None else None,
            }
        )

    payload = _envelope(
        as_of,
        underlying=und,
        expiry=exp.isoformat(),
        is_expired=exp < as_of,
        mode=mode,
        source="mock-fixture" if mode == "mock" else "unavailable",
        strike_count=len(rows),
        strikes=rows,
        unavailable_fields=["oi", "oi_change", "volume", "iv", "bid", "ask", "greeks"],
        note=(
            "MOCK DATA -- synthetic premiums, not market prices. OI/IV/bid/ask/"
            "greeks are unavailable in mock mode and are returned as null."
            if mode == "mock"
            else "no verified data source configured for this mode"
        ),
    )
    payload["cache"] = _remember_chain(und, exp, payload, window, mode)
    return payload


def _chain_key(und: str, exp, strike_window: int, mode: str) -> str:
    """Cache key covering EVERY dimension that changes the chain body.

    ``strike_window`` was missing from the first version of this key, which
    meant a 5-strike request could have been answered with a 20-strike body;
    ``mode`` is included so a body can never be served to a different data mode.
    """
    return "%s:%s:%d:%s" % (und, exp.isoformat(), int(strike_window), mode)


def _remember_chain(
    und: str,
    exp,
    payload: Dict[str, object],
    strike_window: int = DEFAULT_STRIKE_WINDOW,
    mode: Optional[str] = None,
) -> Dict[str, object]:
    """Store in the bounded TTL cache; return a cache descriptor.

    The stored body deliberately excludes the ``cache`` descriptor itself, so a
    later hit can report its own ``entries``/``hit`` values instead of replaying
    the numbers captured when the entry was created.

    PHASE 2C.2B (F3): the body is stored as a DEEP COPY. The previous shallow
    copy shared the ``strikes`` list with the caller's payload, so any consumer
    that mutated a row would have poisoned every later cache hit for the whole
    TTL -- invisible until a caller happened to mutate something.
    """
    mode = mode or data_mode()
    key = _chain_key(und, exp, strike_window, mode)
    body = copy.deepcopy({k: v for k, v in payload.items() if k != "cache"})
    now = time.time()
    with _CHAIN_LOCK:
        # Bound the cache: drop expired entries first, then the oldest.
        for k in [k for k, v in _CHAIN_CACHE.items() if now - v[0] > CHAIN_CACHE_TTL_SEC]:
            _CHAIN_CACHE.pop(k, None)
        while len(_CHAIN_CACHE) >= CHAIN_CACHE_MAX_ENTRIES:
            oldest = min(_CHAIN_CACHE, key=lambda k: _CHAIN_CACHE[k][0])
            _CHAIN_CACHE.pop(oldest, None)
        _CHAIN_CACHE[key] = (now, body)
        return {
            "key": key,
            "ttl_sec": CHAIN_CACHE_TTL_SEC,
            "entries": len(_CHAIN_CACHE),
            "hit": False,
        }


def cached_chain(
    underlying: str,
    expiry,
    strike_window: int = DEFAULT_STRIKE_WINDOW,
    mode: Optional[str] = None,
):
    """Return a cached chain when it is still inside its TTL, else ``None``.

    Bounded by construction: at most ``CHAIN_CACHE_MAX_ENTRIES`` entries, and
    every entry expires after ``CHAIN_CACHE_TTL_SEC``.

    Fail-closed guarantees:
      * an expired entry is dropped and never returned;
      * the key carries underlying + expiry + strike window + data mode, so one
        expiry (or one window) can never answer for another;
      * a body whose recorded ``mode`` differs from the requested one is refused
        rather than served, so mock data can never masquerade as a different
        mode (and a live body could never be handed out as if it were current).
    """
    und = (underlying or "").strip().upper()
    try:
        exp = parse_expiry(expiry)
    except OptionInstrumentError:
        return None
    mode = mode or data_mode()
    window = max(1, min(int(strike_window), 50))
    key = _chain_key(und, exp, window, mode)
    now = time.time()
    with _CHAIN_LOCK:
        hit = _CHAIN_CACHE.get(key)
        if not hit:
            return None
        ts, body = hit
        if now - ts > CHAIN_CACHE_TTL_SEC:
            _CHAIN_CACHE.pop(key, None)
            return None
        entries = len(_CHAIN_CACHE)
    if "mode" in body and body.get("mode") != mode:
        return None
    # PHASE 2C.2B (F3): hand back a deep copy, so a caller mutating the returned
    # rows cannot alter what the next request will be served.
    out = copy.deepcopy(body)
    out["cache"] = {
        "key": key,
        "ttl_sec": CHAIN_CACHE_TTL_SEC,
        "entries": entries,
        "hit": True,
    }
    return out


# --------------------------------------------------------------------------
# Step 5: historical-candle groundwork (no provider call, no persistence)
# --------------------------------------------------------------------------


def historical_request(
    contract,
    interval: str = "FIVE_MINUTE",
    days: int = 30,
    as_of: Optional[date] = None,
) -> Dict[str, object]:
    """Build (but never send) the exact Angel One historical request for a contract.

    Step 5 of Phase 2B is *groundwork*: the exchange must be ``NFO`` and the
    token must be the contract's own, but whether the provider serves history
    for an option contract is unverified (Phase 2A B2), so nothing here calls
    the API and no option candle is persisted.

    Returning the request instead of issuing it makes the contract identity and
    the ``exchange`` value unit-testable without a provider connection.
    """
    if contract.exch_seg != EXCH_SEG:
        raise InvalidOptionRequest(
            "refusing to build a historical request for %s (segment %s, expected %s)"
            % (contract.symbol, contract.exch_seg, EXCH_SEG)
        )
    today = as_of or now_ist_date()
    start = today - timedelta(days=max(1, int(days)))
    end = min(today, contract.expiry)
    return {
        "ticker": contract.symbol,
        "token": contract.token,
        "exchange": EXCH_SEG,
        "interval": interval,
        "from_date": start.isoformat(),
        "to_date": end.isoformat(),
        "persisted": False,          # Phase 2B never writes option candles
        "verified": False,           # provider coverage unverified (Phase 2A B2)
    }


# --------------------------------------------------------------------------
# Queries
# --------------------------------------------------------------------------


def _lot_size(master, underlying: str, as_of: date) -> Optional[int]:
    """Lot size from the nearest expiry's first resolvable contract.

    Uses only the public index API; returns None when nothing resolves rather
    than guessing.
    """
    nearest = master.next_expiry(underlying, as_of=as_of)
    if nearest is None:
        return None
    for strike in master.strikes(underlying, nearest):
        for option_type in _VALID_OPTION_TYPES:
            contract = master.contract(underlying, nearest, strike, option_type)
            if contract is not None:
                return contract.lot_size
    return None


def underlyings(require_fresh: bool = False) -> Dict[str, object]:
    """Supported underlyings with their nearest expiry and lot size."""
    as_of = now_ist_date()
    master = _master(require_fresh=require_fresh)

    items: List[Dict[str, object]] = []
    for underlying in oi.SUPPORTED_UNDERLYINGS:
        live = master.expiries(underlying, as_of=as_of)
        items.append(
            {
                "underlying": underlying,
                "has_expiries": bool(live),
                "expiry_count": len(live),
                "nearest_expiry": live[0].isoformat() if live else None,
                "lot_size": _lot_size(master, underlying, as_of),
            }
        )

    return _envelope(as_of, count=len(items), underlyings=items)


def expiries(
    underlying: str,
    include_expired: bool = False,
    require_fresh: bool = False,
) -> Dict[str, object]:
    """Expiry dates for one underlying, ascending."""
    und = _validate_underlying(underlying)
    as_of = now_ist_date()
    master = _master(require_fresh=require_fresh)

    values = master.expiries(und, as_of=as_of, include_expired=include_expired)
    return _envelope(
        as_of,
        underlying=und,
        include_expired=bool(include_expired),
        count=len(values),
        expiries=[d.isoformat() for d in values],
    )


def strikes(underlying: str, expiry, require_fresh: bool = False) -> Dict[str, object]:
    """Strike ladder for one (underlying, expiry)."""
    und = _validate_underlying(underlying)
    exp = parse_expiry(expiry)
    as_of = now_ist_date()
    master = _master(require_fresh=require_fresh)

    known = set(master.expiries(und, as_of=as_of, include_expired=True))
    if exp not in known:
        raise OptionContractNotFound(
            "%s has no expiry on %s" % (und, exp.isoformat())
        )

    ladder = master.strikes(und, exp)
    return _envelope(
        as_of,
        underlying=und,
        expiry=exp.isoformat(),
        is_expired=exp < as_of,
        count=len(ladder),
        strikes=ladder,
    )


def resolve_contract(
    symbol: Optional[str] = None,
    underlying: Optional[str] = None,
    expiry=None,
    strike: Optional[float] = None,
    option_type: Optional[str] = None,
    require_fresh: bool = False,
) -> Dict[str, object]:
    """Resolve one contract, by trading symbol or by its four discriminators.

    A malformed symbol/date is a 400-shaped error; a well-formed request for a
    contract the master does not contain is 404-shaped.
    """
    as_of = now_ist_date()
    master = _master(require_fresh=require_fresh)

    if symbol:
        sym = _validate_symbol(symbol)
        contract = master.resolve(sym)
        if contract is None:
            raise OptionContractNotFound("contract %r is not in the instrument master" % sym)
    else:
        und = _validate_underlying(underlying)
        if expiry is None or str(expiry).strip() == "":
            raise InvalidOptionRequest(
                "expiry is required when 'symbol' is not supplied"
            )
        exp = parse_expiry(expiry)
        otype = _validate_option_type(option_type)
        if strike is None:
            raise InvalidOptionRequest(
                "strike is required when 'symbol' is not supplied"
            )
        try:
            strike_value = float(strike)
        except (TypeError, ValueError):
            raise InvalidOptionRequest("strike must be numeric, got %r" % (strike,))
        if strike_value <= 0:
            raise InvalidOptionRequest("strike must be positive, got %r" % (strike,))

        contract = master.contract(und, exp, strike_value, otype)
        if contract is None:
            raise OptionContractNotFound(
                "no %s %s %s contract on %s" % (und, strike_value, otype, exp.isoformat())
            )

    return _envelope(
        as_of,
        contract=contract.to_dict(),
        is_expired=contract.is_expired(as_of),
        days_to_expiry=contract.days_to_expiry(as_of),
    )


def freshness(include_content: bool = True, require_fresh: bool = False) -> Dict[str, object]:
    """Full freshness report for the options API and the health response.

    ``require_fresh`` turns a stale master into a 503 (``OptionMasterStale``)
    for callers that must not act on old data.
    """
    if require_fresh:
        # Raises OptionMasterStale when the master is older than the threshold.
        oi.get_master(master_path(), require_fresh=True)

    as_of = now_ist_date()
    return {
        "as_of": as_of.isoformat(),
        "exch_seg": EXCH_SEG,
        "instrument_type": INSTRUMENT_TYPE,
        "path": master_path(),
        "master": master_summary(include_content=include_content, as_of=as_of),
    }


__all__ = [
    "EXCH_SEG",
    "INSTRUMENT_TYPE",
    "MASTER_PATH_ENV",
    "OPTIONS_ENABLED_ENV",
    "OPTIONS_DATA_MODE_ENV",
    "OPTIONS_LIVE_AUTHORIZED_ENV",
    "VALID_DATA_MODES",
    "CHAIN_CACHE_TTL_SEC",
    "CHAIN_CACHE_MAX_ENTRIES",
    "OptionChainError",
    "OptionsDisabled",
    "OptionsLiveNotAuthorized",
    "InvalidOptionRequest",
    "OptionContractNotFound",
    "master_path",
    "now_ist_date",
    "warm_master",
    "master_summary",
    "is_enabled",
    "data_mode",
    "live_authorized",
    "status",
    "require_enabled",
    "chain",
    "cached_chain",
    "reset_chain_cache",
    "chain_cache_info",
    "historical_request",
    "underlyings",
    "expiries",
    "strikes",
    "resolve_contract",
    "freshness",
    "parse_expiry",
]
