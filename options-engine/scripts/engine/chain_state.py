"""Chain freshness state machine.

Before 2026-11-02 a failed option-chain fetch simply kept the previous chain
forever.  Nothing measured its age, nothing checked whether its expiry had
passed, and nothing recovered without a process restart.  The result was a
platform that kept generating signals and filling paper orders from a chain
that could be hours or days old, while the API still reported `live: true`.

This module owns the single definition of "how fresh is this chain" and the
transitions between states:

    UNKNOWN   no chain ever loaded
    LIVE      fetched within CHAIN_DEGRADED_SECS
    DEGRADED  older than CHAIN_DEGRADED_SECS (analytics still served)
    FROZEN    older than CHAIN_FROZEN_SECS  → no new fills, ERROR raised
    EXPIRED   the chain's own expiry is in the past → never tradable
    CLOSED    market closed with a valid cached chain (not an alarm)

It is deliberately free of I/O and of DataWorker internals so it can be unit
tested directly and reused by the paper engine and the API layer.
"""

from __future__ import annotations

from datetime import date, datetime

from src.utils.logger import setup_logger

logger = setup_logger("chain_state", level="INFO")

CHAIN_DEGRADED_SECS = 300      # 5 min  — one fetch cycle missed twice
CHAIN_FROZEN_SECS = 900        # 15 min — three cycles missed: stop filling
CHAIN_CARRY_FORWARD_SECS = 600  # carry a per-contract LTP forward at most 10 min

# 2026-11-03: a signal cycle must not rank premiums that are not demonstrably
# current. One missed 3-minute refresh is tolerated (the paper engine has its own
# fill gate); beyond that the cycle is skipped entirely.
SIGNAL_MAX_CHAIN_AGE_SECS = 300

_IST_OFFSET = None  # set lazily to avoid importing pytz at module import time

# reason codes that mean "the broker rejected our session" and must trigger a
# re-login instead of a plain retry
AUTH_REASONS = frozenset({"auth_failed", "forbidden"})

_TRADABLE_STATES = frozenset({"LIVE", "DEGRADED"})


def _now_ist(now: datetime | None = None) -> datetime:
    import pytz

    ist = pytz.timezone("Asia/Kolkata")
    if now is None:
        return datetime.now(ist)
    if now.tzinfo is None:
        return ist.localize(now)
    return now.astimezone(ist)


def parse_chain_expiry(raw) -> date | None:
    """Parse any expiry representation the platform has ever used.

    Accepted: "03NOV2026", "03NOV26", datetime/date, "2026-11-03",
    "2026-11-03T00:00:00", "03-NOV-2026".
    Returns None for anything unparseable (callers must treat None as
    "unknown", never as "valid").
    """
    if raw is None:
        return None
    if isinstance(raw, datetime):
        return raw.date()
    if isinstance(raw, date):
        return raw
    s = str(raw).strip()
    if not s:
        return None
    s_up = s.upper()
    for fmt in ("%d%b%Y", "%d%b%y", "%d-%b-%Y", "%d-%b-%y", "%Y-%m-%d", "%Y/%m/%d"):
        try:
            return datetime.strptime(s_up, fmt).date()
        except ValueError:
            continue
    try:  # ISO datetime
        return datetime.fromisoformat(s.replace("Z", "+00:00")).date()
    except ValueError:
        pass
    return None


def chain_expiry_of(sc) -> date | None:
    """Expiry date from the stored chain_expiry or the first contract."""
    expiry = getattr(sc, "chain_expiry", None)
    if not expiry:
        chain = getattr(sc, "greeks_chain", None) or []
        if chain:
            expiry = chain[0].get("expiry") or chain[0].get("expiry_date")
    return parse_chain_expiry(expiry)


def chain_age_secs(sc, now: datetime | None = None) -> float | None:
    from src.utils import clock

    return clock.age_secs(getattr(sc, "chain_fetched_at", None), now)


def compute_state(sc, now: datetime | None = None, market_open: bool = True) -> str:
    """Pure: derive the state string from the cache object's own fields."""
    chain = getattr(sc, "greeks_chain", None) or []
    if not chain:
        return "UNKNOWN"

    exp = chain_expiry_of(sc)
    if exp is not None and exp < _now_ist(now).date():
        return "EXPIRED"

    age = chain_age_secs(sc, now)
    if age is None:
        return "UNKNOWN"

    if age > CHAIN_FROZEN_SECS:
        state = "FROZEN"
    elif age > CHAIN_DEGRADED_SECS:
        state = "DEGRADED"
    else:
        state = "LIVE"

    if not market_open and state in ("DEGRADED", "FROZEN"):
        # Outside trading hours an old chain is normal; do not alarm on it.
        return "CLOSED"
    return state


_GREEKS_STATUS = {
    "UNKNOWN": "INITIALIZING",
    "LIVE": "LIVE",
    "DEGRADED": "DEGRADED",
    "FROZEN": "STALE",
    "EXPIRED": "EXPIRED",
    "CLOSED": "CLOSED",
}


def apply_state(sc, new_state: str, reason: str | None = None) -> tuple[str, str]:
    """Persist `new_state` on the cache object, log transitions once.

    Returns (old_state, new_state).
    """
    old = getattr(sc, "chain_state", "UNKNOWN") or "UNKNOWN"
    sc.chain_state = new_state
    sc.chain_state_reason = reason
    sc.greeks_status = _GREEKS_STATUS.get(new_state, new_state)
    if old != new_state:
        sc.chain_state_changed_at = datetime.now()
        detail = f" reason={reason}" if reason else ""
        if new_state in ("FROZEN", "EXPIRED"):
            logger.error(
                "chain state %s -> %s%s (age=%s)",
                old, new_state, detail, _fmt_age(sc),
            )
        elif new_state == "DEGRADED":
            logger.warning("chain state %s -> %s%s (age=%s)", old, new_state, detail, _fmt_age(sc))
        elif old in ("FROZEN", "EXPIRED", "DEGRADED"):
            logger.info("chain state %s -> %s%s (recovered)", old, new_state, detail)
        else:
            logger.debug("chain state %s -> %s%s", old, new_state, detail)
    return old, new_state


def _fmt_age(sc) -> str:
    age = chain_age_secs(sc)
    return "?" if age is None else f"{age:.0f}s"


def record_success(sc, fetched_at: datetime, expiry, now: datetime | None = None,
                   market_open: bool = True) -> tuple[str, str]:
    """Mark a successful chain fetch and recompute the state."""
    sc.chain_fetched_at = fetched_at
    sc.chain_expiry = str(expiry) if expiry else getattr(sc, "chain_expiry", None)
    sc.chain_failures = 0
    sc.chain_last_error = None
    return apply_state(sc, compute_state(sc, now, market_open), "ok")


def record_failure(sc, reason: str, now: datetime | None = None,
                   market_open: bool = True) -> tuple[str, str]:
    """Mark a failed chain fetch (the old chain is kept, but aged)."""
    sc.chain_failures = int(getattr(sc, "chain_failures", 0) or 0) + 1
    sc.chain_last_error = reason
    return apply_state(sc, compute_state(sc, now, market_open), reason)


def is_tradable(sc) -> bool:
    return (getattr(sc, "chain_state", "UNKNOWN") or "UNKNOWN") in _TRADABLE_STATES


def blocks_signal_generation(sc, market_open: bool,
                             max_age: float | None = None) -> tuple[bool, str]:
    """Should this cycle be skipped because the chain is not current?

    2026-11-03: on the first cycle after open the engine ranked the chain
    restored from disk (yesterday's premiums) against the live spot, producing
    "BUY_CE 23300CE @ ₹98" while the true premium was >₹200. The fill gate
    blocked the trade, but the signal was still displayed. A cycle must not run
    at all unless the chain is LIVE/DEGRADED and recently fetched.
    """
    if not market_open:
        return False, "market_closed"
    age = chain_age_secs(sc)
    state = compute_state(sc, market_open=True)
    limit = SIGNAL_MAX_CHAIN_AGE_SECS if max_age is None else max_age
    if age is None:
        return True, "unknown_age"
    if age > limit:
        return True, f"age_{age:.0f}s"
    if state in ("FROZEN", "EXPIRED", "UNKNOWN", "CLOSED"):
        return True, state
    return False, "ok"


def snapshot(sc) -> dict:
    """JSON-safe view for API responses / logging."""
    age = chain_age_secs(sc)
    exp = chain_expiry_of(sc)
    return {
        "state": getattr(sc, "chain_state", "UNKNOWN") or "UNKNOWN",
        "reason": getattr(sc, "chain_state_reason", None),
        "age_secs": None if age is None else round(age, 1),
        "failures": int(getattr(sc, "chain_failures", 0) or 0),
        "last_error": getattr(sc, "chain_last_error", None),
        "expiry": exp.isoformat() if exp else None,
        "fetched_at": getattr(sc, "chain_fetched_at", None),
        "tradable": is_tradable(sc),
    }
