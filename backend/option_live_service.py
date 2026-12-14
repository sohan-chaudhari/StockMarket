"""Live option-chain orchestration -- Phase 2C.2B (Stage 3).

Responsibilities, deliberately narrow:

* turn the existing feature flags into an explicit, typed provider STATE
  (``mock`` / ``live_unverified`` / ``live_verified`` / ``provider_unavailable``
  / ``not_authorized``);
* obtain an ALREADY-AUTHENTICATED session from ``angelone_service`` and hand it
  to the adapters (this module never logs in, never generates a session, never
  reads credentials);
* fetch ``optionGreek`` + FULL quote, merge them deterministically, and return
  the same envelope shape the mock path already returns;
* own a SEPARATE live cache namespace with its own TTL policy.

CACHE POLICY (closes follow-up F2)
----------------------------------
* namespace: ``_LIVE_CACHE`` -- never the mock dict, never shared keys, so the
  two modes cannot contaminate each other even under a programming error;
* TTL: ``OPTIONS_LIVE_CACHE_TTL_SEC`` (default 20 s). ``0`` disables caching
  entirely (no read, no write);
* expired entries are REMOVED and never served: a live response is only ever
  produced by a successful provider call, so stale data can never masquerade as
  current. If the refresh fails, the caller gets a typed provider error;
* values are deep-copied on store and on read (follow-up F3).
"""

from __future__ import annotations

import copy
import hashlib
import logging
import os
import threading
import time
from datetime import date
from typing import Dict, Optional, Tuple

import option_chain_merge as merge
import option_chain_service as svc
import option_provider as prov

logger = logging.getLogger(__name__)

LIVE_CACHE_TTL_ENV = "OPTIONS_LIVE_CACHE_TTL_SEC"
LIVE_VERIFIED_ENV = "OPTIONS_LIVE_VERIFIED"
DEFAULT_LIVE_CACHE_TTL_SEC = 20.0
LIVE_CACHE_MAX_ENTRIES = 12

PROVIDER_STATES = ("mock", "disabled", "not_authorized", "mode_unsupported",
                   "live_unverified", "live_verified", "provider_unavailable")

_LIVE_CACHE: Dict[str, Tuple[float, dict]] = {}
_LIVE_LOCK = threading.Lock()

#: Previous OI snapshots, keyed by (underlying, expiry, session_id).
#: Bounded: at most _SNAPSHOT_MAX entries, oldest evicted first.
_SNAPSHOTS: Dict[Tuple[str, str, str], merge.OiSnapshot] = {}
_SNAPSHOT_MAX = 4
_SNAPSHOT_LOCK = threading.Lock()


# ---------------------------------------------------------------------------
# Flags
# ---------------------------------------------------------------------------

def live_cache_ttl() -> float:
    """Seconds a live body may be reused. ``0`` disables caching."""
    raw = os.getenv(LIVE_CACHE_TTL_ENV, str(DEFAULT_LIVE_CACHE_TTL_SEC))
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return DEFAULT_LIVE_CACHE_TTL_SEC
    if value <= 0:
        return 0.0
    return min(value, 300.0)


def live_verified() -> bool:
    """True only when an operator has explicitly marked the provider verified.

    Nothing sets this automatically: a successful staging probe is what lets a
    human set ``OPTIONS_LIVE_VERIFIED=1``. Until then every live payload is
    labelled ``live_unverified``.
    """
    return (os.getenv(LIVE_VERIFIED_ENV, "0") or "").strip().lower() in ("1", "true", "yes", "on")


def provider_state() -> str:
    """The state this deployment is currently in.

    PHASE 2C.2C (M1): ``live_unverified`` is only reported when live data can
    actually be served -- the UI must never advertise "Live" for a deployment
    whose every data call would be refused.

    PHASE 2C.2D (M1 clarification): the three situations that all used to read
    ``not_authorized`` are now distinguishable, because they need different
    operator action:

        disabled          the feature is off entirely
        mode_unsupported  a valid non-live mode (e.g. ``cached``) with no source
        not_authorized    live mode without OPTIONS_LIVE_AUTHORIZED
    """
    mode = svc.data_mode()
    if mode == "mock":
        return "mock"
    if not svc.is_enabled():
        return "disabled"
    if mode != "live":
        return "mode_unsupported"
    if not svc.live_authorized():
        return "not_authorized"
    return "live_verified" if live_verified() else "live_unverified"


# ---------------------------------------------------------------------------
# Live cache (separate namespace)
# ---------------------------------------------------------------------------

def _live_key(und: str, expiry: date, window: int) -> str:
    # "live" is part of the key for symmetry with the mock namespace and to make
    # a key from one namespace structurally unable to collide with the other.
    return "live:%s:%s:%d" % (und, expiry.isoformat(), int(window))


def reset_live_cache() -> None:
    with _LIVE_LOCK:
        _LIVE_CACHE.clear()


def live_cache_info() -> Dict[str, object]:
    with _LIVE_LOCK:
        return {"entries": len(_LIVE_CACHE), "max_entries": LIVE_CACHE_MAX_ENTRIES,
                "ttl_sec": live_cache_ttl(), "namespace": "live"}


def _remember_live(und: str, expiry: date, window: int, payload: dict) -> dict:
    ttl = live_cache_ttl()
    key = _live_key(und, expiry, window)
    descriptor = {"key": key, "ttl_sec": ttl, "hit": False}
    if ttl <= 0:
        descriptor["entries"] = live_cache_info()["entries"]
        return descriptor
    body = copy.deepcopy(payload)
    body.pop("cache", None)
    now = time.time()
    with _LIVE_LOCK:
        for k in [k for k, v in _LIVE_CACHE.items() if now - v[0] > ttl]:
            _LIVE_CACHE.pop(k, None)
        while len(_LIVE_CACHE) >= LIVE_CACHE_MAX_ENTRIES:
            oldest = min(_LIVE_CACHE, key=lambda k: _LIVE_CACHE[k][0])
            _LIVE_CACHE.pop(oldest, None)
        _LIVE_CACHE[key] = (now, body)
        descriptor["entries"] = len(_LIVE_CACHE)
    return descriptor


def cached_live(und: str, expiry: date, window: int) -> Optional[dict]:
    """Cached live body, or ``None``. Expired entries are removed, never served."""
    ttl = live_cache_ttl()
    if ttl <= 0:
        return None
    key = _live_key(und, expiry, window)
    now = time.time()
    with _LIVE_LOCK:
        hit = _LIVE_CACHE.get(key)
        if not hit:
            return None
        stored_at, body = hit
        age = now - stored_at
        if age > ttl:
            _LIVE_CACHE.pop(key, None)
            return None
        entries = len(_LIVE_CACHE)
    out = copy.deepcopy(body)
    out["data_age_sec"] = round(age, 2)
    out["cache"] = {"key": key, "ttl_sec": ttl, "entries": entries, "hit": True}
    return out


# ---------------------------------------------------------------------------
# Session plumbing -- supplied, never created
# ---------------------------------------------------------------------------

def session_from_service() -> prov.ProviderSession:
    """Build a ProviderSession from the ALREADY logged-in service.

    Raises ``ProviderNotAuthorized`` when there is no session. It never calls
    ``login()``/``generateSession``: a second login could disturb the live
    production session, which is explicitly out of bounds.
    """
    import angelone_service as asm

    service = getattr(asm, "angelone_service", None)
    if service is None:
        raise prov.ProviderNotAuthorized("angelone_service is not available")
    token = getattr(service, "jwt_token", None)
    api_key = getattr(service, "api_key", None)
    if not getattr(service, "is_logged_in", False) or not token or not api_key:
        raise prov.ProviderNotAuthorized(
            "no authenticated Angel One session available (this build never logs in)")
    return prov.ProviderSession(jwt_token=str(token), api_key=str(api_key))


def _session_id(session: prov.ProviderSession) -> str:
    """Stable, non-reversible id for a session (used only to scope OI deltas)."""
    return hashlib.sha256(("session:" + str(session.jwt_token)).encode("utf-8")).hexdigest()[:12]


# ---------------------------------------------------------------------------
# Snapshot store (absolute OI change only)
# ---------------------------------------------------------------------------

def _snapshot_get(und: str, expiry: date, session_id: str) -> Optional[merge.OiSnapshot]:
    with _SNAPSHOT_LOCK:
        return _SNAPSHOTS.get((und, expiry.isoformat(), session_id))


def _snapshot_put(und: str, expiry: date, session_id: str,
                  snapshot: merge.OiSnapshot) -> None:
    with _SNAPSHOT_LOCK:
        key = (und, expiry.isoformat(), session_id)
        _SNAPSHOTS[key] = snapshot
        while len(_SNAPSHOTS) > _SNAPSHOT_MAX:
            oldest = next(iter(_SNAPSHOTS))
            _SNAPSHOTS.pop(oldest, None)


def reset_snapshots() -> None:
    with _SNAPSHOT_LOCK:
        _SNAPSHOTS.clear()


# ---------------------------------------------------------------------------
# Single-flight (M2; budget-derived waiting in Phase 2C.2D)
# ---------------------------------------------------------------------------
#
# One provider fetch per (underlying, expiry, window) even when several requests
# miss the cache at the same time.
#
# PHASE 2C.2D replaced the fixed 45 s waiter timeout. That constant was shorter
# than the leader's own worst case -- 1 optionGreek call + one FULL-quote call
# per batch, each up to the configured timeout (max 30 s) -- so a slow leader
# could push a follower past 45 s and the follower then started a SECOND
# provider fetch, which is exactly what single-flight exists to prevent.
#
# Now the LEADER computes and publishes its own wait budget from the number of
# requests it is about to make and their real timeout, and a follower blocks for
# THAT budget. A follower never fetches: if the leader neither cached a result
# nor published an outcome inside the budget, the follower fails with a typed
# SingleFlightTimeout.
#
# PHASE 2C.2E: budgets are nominal (see plan_wait_budget's caveat), so a leader
# CAN outlive them; abandoned-entry reclamation therefore stays, and it is
# ownership-checked -- only the current owner may remove the entry, publish the
# outcome or signal the event, so a late leader cannot disturb its successor.

_INFLIGHT: Dict[str, "_InFlight"] = {}
_INFLIGHT_OUTCOME: Dict[str, Tuple[float, str, object]] = {}
_INFLIGHT_LOCK = threading.Lock()
_INFLIGHT_OUTCOME_TTL_SEC = 5.0
_INFLIGHT_MAX_OUTCOMES = 32
#: Parse/merge/cache/scheduler overhead added to the provider's own budget.
_INFLIGHT_SLACK_SEC = 5.0
#: Absolute ceiling for one wait, so a pathological timeout config cannot pin a
#: worker thread for minutes. Reachable only with timeout=30 s and >= 10 batches.
_INFLIGHT_HARD_CAP_SEC = 300.0
#: An entry whose leader has exceeded its budget by this much is treated as
#: abandoned and reclaimed (its provider calls must already have timed out).
_INFLIGHT_RECLAIM_MARGIN_SEC = 30.0


class _InFlight:
    """One in-flight leader plus the budget it published."""

    __slots__ = ("event", "budget_sec", "started_at")

    def __init__(self, budget_sec: float):
        self.event = threading.Event()
        self.budget_sec = float(budget_sec)
        self.started_at = time.time()


def plan_wait_budget(timeout: Optional[float], n_calls: int) -> float:
    """Nominal wait budget for a follower whose leader makes ``n_calls`` calls.

    ``per_call`` is the SAME clamped value the adapters hand to ``requests``, and
    the budget is ``per_call * n_calls + slack``, capped at
    ``_INFLIGHT_HARD_CAP_SEC``.

    CAVEAT (Phase 2C.2E, measured): this is NOT a mathematically guaranteed
    upper bound on the leader's wall-clock duration. ``requests`` passes a single
    float to urllib3 as ``connect``/``read`` timeouts, and urllib3's own
    documentation states that "the read and total timeouts only measure the time
    between read operations on the socket ... not the total amount of time for
    the request to return a complete response" (a server dripping one byte every
    few seconds never trips it). DNS latency and host scheduling are outside the
    timeout too.

    So the budget is an engineering estimate sized from the nominal per-operation
    timeouts. If a leader does outlive it, followers fail closed with
    ``SingleFlightTimeout`` -- they never issue a second provider request -- and
    the abandoned-entry reclamation is ownership-checked, so a late leader cannot
    disturb the entry that replaced it.
    """
    per_call = prov.resolve_timeout(timeout)
    calls = max(1, int(n_calls))
    return min(per_call * calls + _INFLIGHT_SLACK_SEC, _INFLIGHT_HARD_CAP_SEC)


def _inflight_prune(now: float) -> None:
    for key in [k for k, v in _INFLIGHT_OUTCOME.items()
                if now - v[0] > _INFLIGHT_OUTCOME_TTL_SEC]:
        _INFLIGHT_OUTCOME.pop(key, None)
    while len(_INFLIGHT_OUTCOME) > _INFLIGHT_MAX_OUTCOMES:
        oldest = min(_INFLIGHT_OUTCOME, key=lambda k: _INFLIGHT_OUTCOME[k][0])
        _INFLIGHT_OUTCOME.pop(oldest, None)


def _inflight_begin(key: str, budget_sec: float) -> Tuple[bool, "_InFlight"]:
    """Return ``(is_leader, entry)``. Exactly one caller becomes the leader."""
    now = time.time()
    with _INFLIGHT_LOCK:
        _inflight_prune(now)
        entry = _INFLIGHT.get(key)
        if entry is not None:
            if now - entry.started_at <= entry.budget_sec + _INFLIGHT_RECLAIM_MARGIN_SEC:
                return False, entry
            # Abandoned: its own bounded provider calls must have timed out by
            # now, so it cannot still be producing a result. Reclaim the key.
            _INFLIGHT.pop(key, None)
        entry = _InFlight(budget_sec)
        _INFLIGHT[key] = entry
        _INFLIGHT_OUTCOME.pop(key, None)
        return True, entry


def _inflight_finish(key: str, entry: "_InFlight", *,
                     payload: Optional[dict] = None,
                     error: Optional[BaseException] = None) -> bool:
    """Publish the leader's outcome and wake ITS waiters — only if still the owner.

    PHASE 2C.2E (ownership): every finishing leader passes the entry object it
    was given by ``_inflight_begin``. Under the lock we require
    ``_INFLIGHT.get(key) is entry``. A leader whose entry was reclaimed by a
    newer leader (or cleared by ``reset_inflight``) therefore cannot:

      * remove the newer leader's registry entry,
      * publish into the newer leader's outcome slot,
      * signal the newer leader's event.

    Its late completion is simply discarded. Returns True when it published,
    False when it had already lost ownership.
    """
    now = time.time()
    with _INFLIGHT_LOCK:
        if _INFLIGHT.get(key) is not entry:
            # Ownership lost: touch NOTHING that belongs to the current owner.
            _inflight_prune(now)
            return False
        _INFLIGHT.pop(key, None)
        if error is not None:
            _INFLIGHT_OUTCOME[key] = (now, "err", error)
        elif payload is not None:
            _INFLIGHT_OUTCOME[key] = (now, "ok", payload)
        _inflight_prune(now)
    entry.event.set()
    return True


def _inflight_wait(entry: "_InFlight") -> None:
    """Block for the LEADER's published budget (never the caller's own)."""
    entry.event.wait(entry.budget_sec)


def _inflight_outcome(key: str):
    with _INFLIGHT_LOCK:
        entry = _INFLIGHT_OUTCOME.get(key)
        return (entry[1], entry[2]) if entry else None


def reset_inflight() -> None:
    with _INFLIGHT_LOCK:
        for entry in _INFLIGHT.values():
            entry.event.set()
        _INFLIGHT.clear()
        _INFLIGHT_OUTCOME.clear()


def inflight_info() -> Dict[str, int]:
    with _INFLIGHT_LOCK:
        return {"in_flight": len(_INFLIGHT), "outcomes": len(_INFLIGHT_OUTCOME)}


# ---------------------------------------------------------------------------
# Live chain
# ---------------------------------------------------------------------------

# --- provider quota pacing (measured constraint) ---------------------------
# The provider documents the batch-quote endpoint at ONE request per second
# (screenshot evidence + our own measurements). A 41-strike window needs two
# 50-token batches, which would otherwise fire back-to-back and draw 429s.
QUOTE_MIN_INTERVAL_ENV = "OPTIONS_QUOTE_MIN_INTERVAL_SEC"
DEFAULT_QUOTE_MIN_INTERVAL_SEC = 1.0
_QUOTE_GATE_LOCK = threading.Lock()
_QUOTE_NEXT_ALLOWED = 0.0


def quote_min_interval() -> float:
    raw = os.getenv(QUOTE_MIN_INTERVAL_ENV, str(DEFAULT_QUOTE_MIN_INTERVAL_SEC))
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return DEFAULT_QUOTE_MIN_INTERVAL_SEC
    return 0.0 if value <= 0 else min(value, 5.0)


def _pace_quote_call() -> None:
    """Space batch-quote calls by at least the documented interval.

    A plain monotonic gate (no thread, no timer). Concurrent chains serialise on
    the same gate, which is correct: the quota is account-wide.
    """
    global _QUOTE_NEXT_ALLOWED
    interval = quote_min_interval()
    if interval <= 0:
        return
    with _QUOTE_GATE_LOCK:
        wait = _QUOTE_NEXT_ALLOWED - time.time()
        if wait > 0:
            time.sleep(min(wait, interval))
        _QUOTE_NEXT_ALLOWED = time.time() + interval


def _spot_price(underlying: str) -> Optional[float]:
    """Live spot for the underlying, from the ticks the platform already holds.

    No provider call: the index feeds are already subscribed. Returns None when
    there is no usable tick, in which case the ladder midpoint is used.
    """
    try:
        import angelone_service as _asm
        service = getattr(_asm, "angelone_service", None)
        if service is None:
            return None
        with service.latest_ticks_lock:
            tick = dict(service.latest_ticks.get(underlying) or {})
        price = float(tick.get("current_price") or 0)
        return price if price > 0 else None
    except Exception:
        return None


def _contract_map(master, und: str, expiry: date, ladder, window: int) -> Dict[merge.Key, object]:
    # Centre on the strike NEAREST THE SPOT, not on the ladder midpoint: a NIFTY
    # ladder spans far beyond the money, so the midpoint lands deep ITM where the
    # provider publishes no IV/greeks (measured 2026-11-03: 12 of 22 rows had
    # greeks). Falls back to the midpoint when no spot tick is available.
    spot = _spot_price(und)
    if spot is not None:
        mid = min(range(len(ladder)), key=lambda i: abs(float(ladder[i]) - spot))
    else:
        mid = len(ladder) // 2
    lo, hi = max(0, mid - window), min(len(ladder), mid + window + 1)
    contracts: Dict[merge.Key, object] = {}
    for strike in ladder[lo:hi]:
        for option_type in ("CE", "PE"):
            contract = master.contract(und, expiry, strike, option_type)
            if contract is not None:
                contracts[(round(float(strike), 4), option_type)] = contract
    return contracts


def _unavailable_fields(rows) -> list:
    """Fields that are null on EVERY side of the chain (truthful coverage)."""
    watched = ("ltp", "oi", "oi_change", "volume", "iv", "bid", "ask",
               "delta", "gamma", "theta", "vega")
    present = {f: False for f in watched}
    for row in rows:
        for side_name in ("ce", "pe"):
            side = row.get(side_name)
            if not isinstance(side, dict):
                continue
            for field in watched:
                if side.get(field) is not None:
                    present[field] = True
    return [f for f in watched if not present[f]]


def live_chain(underlying: str,
               expiry,
               strike_window: int = svc.DEFAULT_STRIKE_WINDOW,
               require_fresh: bool = False,
               *,
               session: Optional[prov.ProviderSession] = None,
               http_post=None,
               timeout: Optional[float] = None) -> dict:
    """Build a live chain payload. Requires OPTIONS_ENABLED + live mode +
    OPTIONS_LIVE_AUTHORIZED. Never falls back to mock."""
    svc.require_enabled()
    mode = svc.data_mode()
    if mode == "live" and not svc.live_authorized():
        raise svc.OptionsLiveNotAuthorized(
            "OPTIONS_DATA_MODE=live requires %s=1; refusing to serve live data"
            % svc.OPTIONS_LIVE_AUTHORIZED_ENV)
    if mode != "live":
        raise svc.OptionChainError(
            "OPTIONS_DATA_MODE=%s is not the live path" % mode)

    und = svc._validate_underlying(underlying)
    exp = svc.parse_expiry(expiry)
    as_of = svc.now_ist_date()
    master = svc._master(require_fresh=require_fresh)

    known = set(master.expiries(und, as_of=as_of, include_expired=True))
    if exp not in known:
        raise svc.OptionContractNotFound("%s has no expiry on %s" % (und, exp.isoformat()))
    ladder = master.strikes(und, exp)
    if not ladder:
        raise svc.OptionContractNotFound(
            "%s %s has no listed strikes in the instrument master" % (und, exp.isoformat()))

    window = max(1, min(int(strike_window), 50))

    hit = cached_live(und, exp, window)
    if hit is not None:
        return hit

    # The contract window is derived from the master only (no provider call), so
    # the leader can size its request budget BEFORE registering.
    contracts = _contract_map(master, und, exp, ladder, window)
    if not contracts:
        raise svc.OptionContractNotFound("no master contracts in the requested window")
    tokens = [str(c.token) for c in contracts.values()]
    batches = prov.chunked(tokens, prov.MAX_QUOTE_TOKENS_PER_CALL)

    # ---- M2: one provider fetch per key, with a DERIVED wait budget -------
    # 1 optionGreek call + one FULL-quote call per batch, each up to the same
    # clamped timeout the adapters will use.
    key = _live_key(und, exp, window)
    budget = plan_wait_budget(timeout, 1 + len(batches))
    is_leader, entry = _inflight_begin(key, budget)
    if not is_leader:
        # Wait for the LEADER's published budget, never the caller's own: two
        # callers may pass different timeouts, and it is the leader we wait on.
        _inflight_wait(entry)
        fresher = cached_live(und, exp, window)     # the leader wrote the cache
        if fresher is not None:
            return fresher
        outcome = _inflight_outcome(key)
        if outcome is not None:
            kind, value = outcome
            if kind == "err":
                raise value                            # same failure for every waiter
            return copy.deepcopy(value)
        # The leader neither cached nor published anything inside its own
        # budget. NEVER start a second provider call -- fail with a typed error.
        raise prov.SingleFlightTimeout(
            "a concurrent option-chain fetch did not finish within %.1fs; "
            "retry shortly instead of issuing a duplicate provider request" % budget,
            details={"key": key, "budget_sec": budget},
        )

    try:
        sess = session or session_from_service()
        fetched_at = _iso_now()

        greeks = prov.fetch_option_greek(sess, und, exp, timeout=timeout, http_post=http_post)
        quote_rows = []
        for batch in batches:                       # same batches the budget was sized from
            _pace_quote_call()                      # provider: 1 request/second
            quote_rows.extend(prov.fetch_quote_full(sess, batch, prov.EXCH_SEG,
                                                    timeout=timeout, http_post=http_post))

        sid = _session_id(sess)
        previous = _snapshot_get(und, exp, sid)
        merged = merge.merge_chain(
            underlying=und, expiry=exp, contracts=contracts,
            greeks_rows=greeks, quote_rows=quote_rows,
            as_of=as_of, provider_fetched_at=fetched_at,
            previous_snapshot=previous, session=sid,
        )

        # OI change since the start of the trading day (baseline kept on disk).
        try:
            import option_oi_baseline
            import database as _db
            oi_day_since = option_oi_baseline.apply(und, exp, as_of, merged["rows"],
                                                    now=_db.get_ist_now())
        except Exception:
            oi_day_since = None

        payload = {
            "underlying": und,
            "expiry": exp.isoformat(),
            "is_expired": exp < as_of,
            "mode": "live",
            "mock": False,
            "provider_state": provider_state(),
            "source": "angelone:optionGreek+quote_full",
            "as_of": as_of.isoformat(),
            "provider_fetched_at": fetched_at,
            "data_age_sec": 0.0,
            "strike_count": len(merged["rows"]),
            "strikes": merged["rows"],
            "oi_day_baseline_at": oi_day_since,
            "unavailable_fields": _unavailable_fields(merged["rows"]),
            "stats": merged["stats"],
            "issues": merged["issues"],
            "note": ("LIVE PROVIDER DATA -- unverified build. Fields the provider did "
                     "not return are null, never 0."),
        }
        payload["cache"] = _remember_live(und, exp, window, payload)
        _snapshot_put(und, exp, sid, merge.snapshot_from_rows(merged["rows"],
                                                             day=as_of, session=sid))
    except BaseException as exc:
        # Publish the failure to every waiter -- but only while we still own the
        # entry (a late finisher must not touch a newer leader's state).
        _inflight_finish(key, entry, error=exc)
        raise
    _inflight_finish(key, entry, payload=payload)
    return payload


def _iso_now() -> str:
    import database
    return database.get_ist_now().isoformat(timespec="seconds")


def probe_option_greek(underlying: str = "NIFTY", *,
                       timeout: Optional[float] = None,
                       http_post=None) -> dict:
    """ONE ``optionGreek`` call, to verify entitlement and real field shapes.

    Phase 2C.2F: this is the pre-enablement check. It deliberately does NOT
    require ``OPTIONS_ENABLED``/live mode -- the point is to learn whether the
    provider answers and what it returns *before* anything is switched on.

    It reuses the ALREADY authenticated session (``session_from_service``) and
    never logs in, so it cannot create or disturb a second broker session.
    Exactly one provider request is made; no retries.
    """
    und = svc._validate_underlying(underlying)
    master = svc._master(require_fresh=False)
    as_of = svc.now_ist_date()
    live_expiries = master.expiries(und, as_of=as_of, include_expired=False)
    if not live_expiries:
        raise svc.OptionContractNotFound("%s has no live expiry in the master" % und)
    exp = live_expiries[0]

    session = session_from_service()
    started = time.time()
    rows = prov.fetch_option_greek(session, und, exp, timeout=timeout, http_post=http_post)
    latency_ms = round((time.time() - started) * 1000.0, 1)

    watched = ("iv", "delta", "gamma", "theta", "vega", "volume")
    fields = {}
    for name in watched:
        values = [r.get(name) for r in rows if r.get(name) is not None]
        fields[name] = {
            "present": len(values),
            "of": len(rows),
            "type": type(values[0]).__name__ if values else None,
        }
    issues: Dict[str, int] = {}
    for row in rows:
        for issue in row.get("issues") or ():
            issues[issue] = issues.get(issue, 0) + 1

    return {
        "underlying": und,
        "expiry": exp.isoformat(),
        "expiry_requested_raw": prov.render_expiry(exp),
        "row_count": len(rows),
        "latency_ms": latency_ms,
        "fields": fields,
        # True only when EVERY watched field came back at least once.
        "all_fields_present": all(f["present"] > 0 for f in fields.values()),
        # First rows are returned verbatim so the shape can be eyeballed;
        # they contain market data only (no token, no headers).
        "sample": rows[:3],
        "issues": {k: v for k, v in sorted(issues.items()) if v},
    }


def probe_option_quote(underlying: str = "NIFTY", *,
                       sample_tokens: int = 5,
                       timeout: Optional[float] = None,
                       http_post=None,
                       path: Optional[str] = None) -> dict:
    """ONE FULL-quote call for a few ATM contracts, to verify the quote path.

    Same rules as ``probe_option_greek``: existing session only (never logs in),
    one provider request, no credential in the response.
    """
    und = svc._validate_underlying(underlying)
    master = svc._master(require_fresh=False)
    as_of = svc.now_ist_date()
    live_expiries = master.expiries(und, as_of=as_of, include_expired=False)
    if not live_expiries:
        raise svc.OptionContractNotFound("%s has no live expiry in the master" % und)
    exp = live_expiries[0]
    ladder = master.strikes(und, exp)
    if not ladder:
        raise svc.OptionContractNotFound("%s %s has no strikes" % (und, exp.isoformat()))

    mid = len(ladder) // 2
    tokens = []
    for strike in ladder[max(0, mid - 2): mid + 3]:
        for option_type in ("CE", "PE"):
            contract = master.contract(und, exp, strike, option_type)
            if contract is not None:
                tokens.append(str(contract.token))
    tokens = tokens[:max(1, int(sample_tokens))]

    session = session_from_service()
    started = time.time()
    raw_rows: list = []
    rows = prov.fetch_quote_full(session, tokens, prov.EXCH_SEG,
                                 timeout=timeout, http_post=http_post, path=path,
                                 capture=raw_rows)
    latency_ms = round((time.time() - started) * 1000.0, 1)

    watched = ("ltp", "oi", "oi_change_percent", "volume", "bid", "ask")
    fields = {}
    for name in watched:
        values = [r.get(name) for r in rows if r.get(name) is not None]
        fields[name] = {"present": len(values), "of": len(rows),
                        "type": type(values[0]).__name__ if values else None}

    return {
        "underlying": und,
        "expiry": exp.isoformat(),
        "tokens_requested": len(tokens),
        "row_count": len(rows),
        "latency_ms": latency_ms,
        "fields": fields,
        "all_fields_present": all(f["present"] > 0 for f in fields.values()),
        "sample": rows[:3],
        "endpoint": path or prov.quote_path(),
        # Raw provider keys + one truncated raw row, so a field-name mismatch is
        # visible instead of guessed. Market data only: no token, no headers.
        "raw_keys": sorted(raw_rows[0].keys()) if raw_rows else [],
        "raw_sample": (str(raw_rows[0])[:600] if raw_rows else None),
    }


def contract_quote(symbol: str, *, timeout: Optional[float] = None,
                   http_post=None) -> dict:
    """Live quote for ONE contract -- what the overview page needs.

    One paced FULL-quote request (the provider documents 1 req/s), reusing the
    existing session. OI change is derived only from a snapshot of the same day
    and session (never invented).
    """
    und = None
    master = svc._master(require_fresh=False)
    contract = master.resolve(symbol)
    if contract is None:
        raise svc.OptionContractNotFound(
            "%s is not a contract in the instrument master" % symbol)
    und = contract.underlying

    session = session_from_service()
    _pace_quote_call()
    rows = prov.fetch_quote_full(session, [str(contract.token)], prov.EXCH_SEG,
                                 timeout=timeout, http_post=http_post)
    row = rows[0] if rows else {}

    sid = _session_id(session)
    as_of = svc.now_ist_date()
    key = (round(float(contract.strike), 2), contract.option_type)
    previous = _snapshot_get(und, contract.expiry, sid)

    return {
        "symbol": contract.symbol,
        "token": contract.token,
        "underlying": und,
        "expiry": contract.expiry.isoformat(),
        "strike": round(float(contract.strike), 2),
        "option_type": contract.option_type,
        "exchange": contract.exch_seg,
        "ltp": row.get("ltp"),
        # The FULL quote already carries the day's OHLC (the previous close arrives
        # as "close"). The overview page needs these to fill Key Statistics; they
        # were never surfaced before, so every field read "--".
        "open": row.get("open"),
        "high": row.get("high"),
        "low": row.get("low"),
        "prev_close": row.get("close"),
        "oi": row.get("oi"),
        "oi_change": merge.oi_change(previous, key, row.get("oi"), as_of, sid),
        "volume": row.get("volume"),
        "bid": row.get("bid"),
        "ask": row.get("ask"),
        "bid_qty": row.get("bid_qty"),
        "ask_qty": row.get("ask_qty"),
        "as_of": as_of.isoformat(),
        "mode": "live",
        "mock": False,
        "provider_state": provider_state(),
        "source": "angelone:quote_full",
    }


def provider_status() -> dict:
    """Self-describing provider state for ``/api/options/status``."""
    return {
        "provider_state": provider_state(),
        "enabled": svc.is_enabled(),
        "mode": svc.data_mode(),
        "authorized": svc.live_authorized(),
        "live_verified": live_verified(),
        "live_cache": live_cache_info(),
        "providers": {
            "option_greek": {"implemented": True, "verified": live_verified()},
            "quote_full": {"implemented": True, "verified": live_verified()},
            "websocket_mode3": {"implemented": True, "verified": False},
            "historical_nfo": {"implemented": True, "verified": False},
        },
    }


__all__ = [
    "LIVE_CACHE_TTL_ENV", "LIVE_VERIFIED_ENV", "PROVIDER_STATES",
    "live_cache_ttl", "live_verified", "provider_state", "reset_live_cache",
    "live_cache_info", "cached_live", "session_from_service", "live_chain",
    "provider_status", "reset_snapshots", "reset_inflight", "inflight_info",
    "plan_wait_budget", "probe_option_greek", "probe_option_quote",
    "quote_min_interval", "contract_quote",
]
