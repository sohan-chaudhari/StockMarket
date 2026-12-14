"""Option Chain HTTP API -- Phase 1 (instrument foundation).

Thin HTTP layer over ``option_chain_service``. It does three things and
nothing else:

  1. declare the query parameters,
  2. map the service's domain errors onto HTTP status codes,
  3. rate-limit the routes like every other public read-only endpoint.

All business logic (validation policy, IST date, resolution) lives in the
service, so the same rules apply to any future non-HTTP caller.

SCOPE: instrument metadata only -- no prices, no chain snapshots, no provider
calls. Nothing returned here is market data, so nothing can be mistaken for a
live quote.

STATUS CODES
------------
400  malformed input (unknown underlying, unparseable expiry, bad option type,
     malformed contract symbol, non-numeric strike)
404  well-formed request for an instrument the master does not contain
503  instrument master missing, unreadable, or stale when ``require_fresh=true``
"""

from __future__ import annotations

import hmac
import json
import os
import time
from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Request

import option_chain_service as svc
import option_candles as candles_svc
import option_instruments as oi
import option_live_service as live_svc
import option_live_ws as live_ws
import option_provider as prov
from rate_limiter import limiter

router = APIRouter()


# ---------------------------------------------------------------------------
# Last-good chain snapshot
# ---------------------------------------------------------------------------
# The provider serves NOTHING before the session starts ("No Data Available" at
# 08:30 for every expiry), so the chain page had nothing to show pre-open while
# the reference implementation simply keeps showing its last snapshot. This is
# the same idea, bounded and clearly labelled: it is written on every successful
# fetch and read ONLY when the provider refuses, and the payload always carries
# stale=True plus its own as_of date, so old data can never pass as live.
_SNAP_DIR = os.getenv("OPTIONS_CHAIN_SNAPSHOT_DIR", "/tmp/leverage_option_chain_snapshot")
_SNAP_TTL_SEC = 3 * 24 * 3600


def _snap_path(underlying: str, expiry: str, window: int) -> str:
    safe = "".join(c if (c.isalnum() or c in "-_") else "_" for c in str(underlying))
    return os.path.join(_SNAP_DIR, "%s_%s_%s.json" % (safe, expiry, int(window)))


def snapshot_save(underlying: str, expiry: str, window: int, payload: dict) -> None:
    if not payload or not payload.get("strikes"):
        return
    try:
        os.makedirs(_SNAP_DIR, exist_ok=True)
        path = _snap_path(underlying, expiry, window)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as handle:
            json.dump({"saved_at": time.time(), "payload": payload}, handle)
        os.replace(tmp, path)
    except Exception:
        pass                                        # a cache write must never fail a request


def _read_snapshot(path: str):
    try:
        with open(path, encoding="utf-8") as handle:
            blob = json.load(handle)
    except Exception:
        return None
    age = time.time() - float(blob.get("saved_at") or 0)
    if age > _SNAP_TTL_SEC:
        return None
    payload = blob.get("payload")
    if isinstance(payload, dict) and payload.get("strikes"):
        return payload, age
    return None


def snapshot_load(underlying: str, expiry: str, window: int):
    """Last successful chain for this key.

    Falls back to the same underlying+expiry saved with a DIFFERENT strike window
    (the stepper changes it), because the alternative off-hours is an empty
    screen. The served copy is always flagged stale and keeps its own as_of.
    """
    exact = _read_snapshot(_snap_path(underlying, expiry, window))
    if exact is not None:
        return exact

    safe = "".join(c if (c.isalnum() or c in "-_") else "_" for c in str(underlying))
    prefix = "%s_%s_" % (safe, expiry)
    best = None
    try:
        for name in os.listdir(_SNAP_DIR):
            if not name.startswith(prefix) or not name.endswith(".json"):
                continue
            found = _read_snapshot(os.path.join(_SNAP_DIR, name))
            if found is None:
                continue
            if best is None or found[1] < best[1]:
                best = found
    except Exception:
        return None
    return best




def _run(fn, *args, enabled_required: bool = True, **kwargs):
    """Execute a service call, translating domain errors into HTTP responses.

    Order matters: the master errors are handled before the generic
    ``OptionInstrumentError`` so a stale/unavailable master always becomes 503
    and never a 400.
    """
    if enabled_required:
        # PHASE 2B: the feature flag is enforced in the BACKEND, not only in the
        # navigation. A disabled deployment answers 404 -- the endpoints behave
        # as though they do not exist, so nothing can be exercised by hand.
        try:
            svc.require_enabled()
        except svc.OptionsDisabled as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    try:
        return fn(*args, **kwargs)
    except svc.OptionsDisabled as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except prov.OptionProviderError as exc:
        # Typed provider failure: never converted into a chain, never into mock.
        raise HTTPException(
            status_code=429 if exc.code == "throttled" else 503,
            detail={
                "code": exc.code,
                "message": str(exc),
                "status": exc.status,
                "provider_message": exc.provider_message,
                "retryable": exc.retryable,
                "ambiguous": bool(getattr(exc, "ambiguous", False)),
            },
        )
    except candles_svc.OptionCandleError as exc:
        raise HTTPException(
            status_code=getattr(exc, "status", 503),
            detail={"code": exc.code, "message": str(exc),
                    "retryable": bool(getattr(exc, "retryable", False))},
        )
    except svc.OptionsLiveNotAuthorized as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except svc.OptionChainError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except svc.InvalidOptionRequest as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except svc.OptionContractNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except oi.OptionMasterStale as exc:
        raise HTTPException(
            status_code=503, detail="Instrument master is stale: %s" % exc
        )
    except oi.OptionMasterUnavailable as exc:
        raise HTTPException(
            status_code=503, detail="Instrument master unavailable: %s" % exc
        )
    except oi.OptionSymbolError as exc:
        # Defensive: the service pre-validates, so this should not escape.
        raise HTTPException(status_code=400, detail=str(exc))
    except oi.OptionInstrumentError as exc:
        raise HTTPException(
            status_code=503, detail="Option instrument layer error: %s" % exc
        )


@router.get("/status", summary="Option Chain feature state")
@limiter.limit("120/minute")
def get_status(request: Request):
    """Whether the feature is enabled, and which data mode is active.

    Deliberately NOT gated by ``OPTIONS_ENABLED``: the frontend must be able to
    ask this question in order to decide whether to show the Option Chain entry
    at all. It exposes no market data.

    Phase 2C.2B adds ``live`` -- the provider state (``mock`` /
    ``live_unverified`` / ``live_verified``), the live cache policy and whether
    each provider capability is verified. None of it is market data.
    """
    payload = svc.status()
    try:
        payload["live"] = live_svc.provider_status()
    except Exception as exc:                                  # pragma: no cover
        payload["live"] = {"provider_state": "unknown", "error": str(exc)}
    return payload


@router.get("/chain", summary="Option chain for one underlying and expiry")
@limiter.limit("120/minute")
def get_chain(
    request: Request,
    underlying: str = Query(..., max_length=32, description="NIFTY or BANKNIFTY"),
    expiry: str = Query(..., max_length=16, description="YYYY-MM-DD, DDMMMYYYY or DDMMMYY"),
    window: int = Query(20, ge=1, le=50, description="Strikes either side of the ladder mid."),
    require_fresh: bool = Query(False),
):
    """Strike-wise CE/PE chain.

    Source depends on ``OPTIONS_DATA_MODE``:

    * ``mock`` (default) -- the deterministic fixture; every response carries
      ``"mode": "mock"`` and ``"source": "mock-fixture"``;
    * ``live`` -- the provider path in ``option_live_service``, which requires
      ``OPTIONS_LIVE_AUTHORIZED=1`` and never falls back to mock.

    Live rows keep ``null`` for anything the provider did not send, and carry
    ``provider_state`` (``live_unverified`` until an operator marks the provider
    verified), ``as_of`` and ``data_age_sec``.
    """
    if svc.data_mode() == "live":
        try:
            payload = _run(
                live_svc.live_chain,
                underlying=underlying,
                expiry=expiry,
                strike_window=window,
                require_fresh=require_fresh,
                enabled_required=True,
            )
        except HTTPException as exc:
            # "No Data Available" is what the provider says before the session
            # starts (and for a series it has not published). Serve the last
            # successful chain for this exact key instead of an empty screen --
            # flagged stale, carrying its own as_of, so it can never pass as live.
            detail = exc.detail if isinstance(exc.detail, dict) else {}
            text = str(detail.get("provider_message") or detail.get("message") or "").lower()
            if "no data" in text:
                found = snapshot_load(underlying, expiry, window)
                if found is not None:
                    snap, age = found
                    return {**snap, "stale": True,
                            "stale_age_sec": round(age, 1),
                            "note": "Last successful chain for this expiry (the provider "
                                    "has no data for the current session yet)."}
            raise
        snapshot_save(underlying, expiry, window, payload)
        return payload
    return _run(
        svc.chain,
        underlying=underlying,
        expiry=expiry,
        strike_window=window,
        require_fresh=require_fresh,
    )


@router.get("/candles", summary="Candles for one option contract")
@limiter.limit("60/minute")
def get_candles(
    request: Request,
    symbol: str = Query(..., max_length=64,
                        description="Contract symbol, e.g. NIFTY29DEC2624000CE"),
    interval: str = Query("5m", max_length=8, description="1m, 5m, 15m, 30m, 1h, 1D"),
    days: int = Query(5, ge=1, le=365, description="Daily history may span a year"),
    require_fresh: bool = Query(False),
):
    """Option-contract candles for one contract.

    Closed bars are persisted in ``option_candles`` and served from there; only a
    contract with nothing stored reaches the provider. 15m/30m/1h are resampled
    from 5m rather than fetched again, and "ALL" on the chart is a daily series.
    """
    return _run(
        candles_svc.fetch_option_candles,
        symbol=symbol,
        interval=interval,
        days=days,
        require_fresh=require_fresh,
    )


@router.get("/contract-quote", summary="Live quote for one option contract")
@limiter.limit("60/minute")
def get_contract_quote(
    request: Request,
    symbol: str = Query(..., max_length=64,
                        description="Contract symbol, e.g. NIFTY29DEC2624000CE"),
):
    """LTP / OI / volume / bid-ask for a single contract (one paced provider call).

    This is what the overview page uses for a contract, because the equity
    live-price endpoint deliberately excludes derivatives.
    """
    return _run(live_svc.contract_quote, symbol=symbol)


@router.get("/futures", summary="Near-month index futures quote (price + OI)")
@limiter.limit("60/minute")
def get_futures(
    request: Request,
    underlying: str = Query(..., max_length=16, description="NIFTY or BANKNIFTY"),
):
    """Near-month NIFTY/BANKNIFTY futures: LTP, open interest, volume.

    One paced provider call per underlying per 20 s, shared by every caller
    (the Options page and the options engine in feed mode).
    """
    import option_futures

    def _q():
        try:
            return option_futures.futures_quote(underlying)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    return _run(_q)


@router.get("/live-status", summary="Live provider state (no market data)")
@limiter.limit("120/minute")
def get_live_status(request: Request):
    """Provider state without enabling anything: always readable, never gated."""
    return live_svc.provider_status()


#: Phase 2C.2F: the ONLY pre-enablement probe. It is registered but behaves as
#: if it does not exist unless the operator sets this token, so a default
#: deployment exposes nothing.
PROBE_TOKEN_ENV = "OPTIONS_PROBE_TOKEN"


def _require_probe_token(request: Request) -> None:
    """404 when no token is configured, 401 when the header does not match.

    Extracted so the gate can be tested without going through the rate limiter.
    """
    expected = (os.getenv(PROBE_TOKEN_ENV, "") or "").strip()
    if not expected:
        raise HTTPException(status_code=404, detail="Not Found")
    supplied = request.headers.get("x-options-probe-token", "") or ""
    if not hmac.compare_digest(supplied, expected):
        raise HTTPException(status_code=401, detail="invalid probe token")


@router.get("/provider/probe", include_in_schema=False)
@limiter.limit("2/minute")
def probe_provider(
    request: Request,
    underlying: str = Query("NIFTY", max_length=32),
    kind: str = Query("greek", max_length=8),
    path: Optional[str] = Query(None, max_length=80),
    timeout: float = Query(10.0, ge=1.0, le=30.0),
):
    """One real `optionGreek` call using the EXISTING session (no login).

    Gated by ``OPTIONS_PROBE_TOKEN``: 404 when unset (nothing to discover), 401
    when the header does not match. Exposes no credential and no header.
    """
    _require_probe_token(request)

    try:
        if (kind or "greek").strip().lower() == "quote":
            # Route discovery only: the host is fixed, the path must be one of the
            # provider's own quote routes. Anything else is refused.
            candidate = (path or "").strip() or None
            if candidate is not None:
                if not candidate.startswith("/rest/secure/angelbroking/") \
                        or "?" in candidate or ".." in candidate:
                    raise HTTPException(status_code=400, detail="unsupported probe path")
            return live_svc.probe_option_quote(underlying, timeout=timeout, path=candidate)
        return live_svc.probe_option_greek(underlying, timeout=timeout)
    except prov.OptionProviderError as exc:
        raise HTTPException(
            status_code=429 if exc.code == "throttled" else 503,
            detail=exc.as_dict(),
        )
    except svc.OptionChainError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except oi.OptionInstrumentError as exc:
        raise HTTPException(status_code=503, detail=str(exc))


@router.get("/underlyings", summary="Supported option underlyings")
@limiter.limit("120/minute")
def get_underlyings(
    request: Request,
    require_fresh: bool = Query(
        False, description="Return 503 if the instrument master is stale."
    ),
):
    """Which underlyings this deployment can serve, with nearest expiry and lot size."""
    return _run(svc.underlyings, require_fresh=require_fresh)


@router.get("/expiries", summary="Expiry dates for one underlying")
@limiter.limit("120/minute")
def get_expiries(
    request: Request,
    underlying: str = Query(..., max_length=32, description="NIFTY or BANKNIFTY"),
    include_expired: bool = Query(
        False, description="Include past expiries (needed to chart dead contracts)."
    ),
    require_fresh: bool = Query(False, description="Return 503 if the master is stale."),
):
    """Expiry dates sourced from the instrument master -- never from a calendar."""
    return _run(
        svc.expiries,
        underlying=underlying,
        include_expired=include_expired,
        require_fresh=require_fresh,
    )


@router.get("/strikes", summary="Strike ladder for one expiry")
@limiter.limit("120/minute")
def get_strikes(
    request: Request,
    underlying: str = Query(..., max_length=32),
    expiry: str = Query(
        ..., max_length=16, description="YYYY-MM-DD, DDMMMYYYY or DDMMMYY"
    ),
    require_fresh: bool = Query(False),
):
    """Strike prices listed for one (underlying, expiry)."""
    return _run(
        svc.strikes,
        underlying=underlying,
        expiry=expiry,
        require_fresh=require_fresh,
    )


@router.post("/watch-contract", summary="Keep ONE contract tick-live (chart page)")
@limiter.limit("60/minute")
def watch_contract(
    request: Request,
    symbol: str = Query(..., max_length=64, description="Contract symbol"),
):
    """Subscribe a single contract so its chart's last candle can move live.

    Additive: it never unsubscribes the chain's window, and it is capped by the
    same broker token budget.
    """
    def _add():
        contract = candles_svc.resolve_contract(symbol)
        return live_ws.watch_add([contract])

    return _run(_add)


@router.post("/watch", summary="Keep this chain window tick-live on the broker socket")
@limiter.limit("60/minute")
def watch_chain(
    request: Request,
    underlying: str = Query(..., max_length=32),
    expiry: str = Query(..., max_length=32),
    window: int = Query(15, ge=1, le=40),
):
    """Subscribe exactly the contracts this chain window shows.

    The premiums then arrive over the dashboard WebSocket as delta-only
    ``[[token, ltp, oi]]`` frames, so the browser no longer has to re-fetch the
    whole chain (one optionGreek + one-to-two quote calls) just to see the
    prices move. Calling it again with a different expiry REPLACES the set.

    Never raises for a broker-side refusal: the response says whether the socket
    accepted it, and the chain keeps working over REST either way.
    """
    return _run(live_ws.watch, underlying, expiry, window)


@router.get("/contract", summary="Resolve one option contract")
@limiter.limit("120/minute")
def get_contract(
    request: Request,
    symbol: Optional[str] = Query(
        None,
        max_length=48,
        description="NFO trading symbol, e.g. NIFTY29DEC2630000PE. Takes precedence.",
    ),
    underlying: Optional[str] = Query(None, max_length=32),
    expiry: Optional[str] = Query(None, max_length=16),
    strike: Optional[str] = Query(None, max_length=16, description="Strike in rupees."),
    option_type: Optional[str] = Query(None, max_length=4, description="CE or PE"),
    require_fresh: bool = Query(False),
):
    """Resolve a contract by trading symbol, or by underlying+expiry+strike+type.

    The response carries the NFO token, exchange segment and instrument type,
    which is exactly what a later candle/live-quote request needs.
    """
    return _run(
        svc.resolve_contract,
        symbol=symbol,
        underlying=underlying,
        expiry=expiry,
        strike=strike,
        option_type=option_type,
        require_fresh=require_fresh,
    )


@router.get("/master/freshness", summary="Instrument-master freshness and usability")
@limiter.limit("120/minute")
def get_master_freshness(
    request: Request,
    include_content: bool = Query(
        True,
        description="Also check the expiry ladder (content). False = one stat only.",
    ),
    require_fresh: bool = Query(
        False, description="Return 503 if the master is stale."
    ),
):
    """Whether the instrument master can be trusted, and why.

    Intended for the options UI and for ``/api/health`` so both surfaces report
    the same verdict.
    """
    return _run(
        svc.freshness,
        include_content=include_content,
        require_fresh=require_fresh,
    )


__all__ = ["router"]
