"""One clock for the whole application.

The production host (and the Postgres session) run in **UTC**, while the
exchange calendar is IST and several caches store naive datetimes. Before this
module, freshness code mixed the two:

  * `_get_live_ltp_freshness` compared an IST-aware `websocket_ts` with a naive
    `datetime.now()` → ws_age ≈ −19 800 s → every price was classified
    "WS-fresh" and the staleness warnings were dead code on the server.
  * `routes_analytics._to_utc` assumed naive values were IST → every analytics
    response reported `stale: true` with an age of about 330 minutes.

Rules:
  * `now_utc()` / `now_ist()` are the only "what time is it" calls for new code.
  * `to_utc(x)` treats a naive value as *host local* (what `datetime.now()`
    writes), never as a guessed exchange timezone.
  * `age_secs(x)` is the only subtraction used for freshness.
"""

from __future__ import annotations

from datetime import date, datetime, timezone

import pytz

IST = pytz.timezone("Asia/Kolkata")


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def now_ist() -> datetime:
    """Timezone-aware current time in IST."""
    return datetime.now(IST)


def ist_today() -> date:
    return now_ist().date()


def local_naive_now() -> datetime:
    """Naive host-local clock — the format the legacy caches persist.

    Kept so existing fields (`last_fetch_time`, `chain_fetched_at`) stay
    comparable with each other; convert with `to_utc` before comparing across
    sources.
    """
    return datetime.now()


def parse_dt(value) -> datetime | None:
    """Best-effort parse of a datetime or an ISO-8601 string."""
    if isinstance(value, datetime):
        return value
    if isinstance(value, str) and value.strip():
        s = value.strip().replace("Z", "+00:00")
        try:
            return datetime.fromisoformat(s)
        except ValueError:
            pass
        # Legacy persisted values may carry a trailing offset that fromisoformat
        # rejects on older Python builds; drop it and retry as naive.
        for sep in ("+", "-"):
            if sep in s[10:]:
                try:
                    return datetime.fromisoformat(s.rsplit(sep, 1)[0])
                except ValueError:
                    continue
    return None


def to_utc(value: datetime | None, assume_tz=None) -> datetime | None:
    """Normalise any datetime to an aware UTC datetime.

    `assume_tz` overrides the interpretation of a naive value. Without it a
    naive value is interpreted as host local (that is what `datetime.now()`
    produced), which is correct on the UTC server and on a dev machine alike.
    """
    value = parse_dt(value)
    if not isinstance(value, datetime):
        return None
    try:
        if value.tzinfo is None:
            if assume_tz is not None:
                value = value.replace(tzinfo=assume_tz)
            return value.astimezone(timezone.utc)
        return value.astimezone(timezone.utc)
    except Exception:
        return None


def iso_utc(value: datetime | None, assume_tz=None) -> str | None:
    normalised = to_utc(value, assume_tz)
    return normalised.isoformat().replace("+00:00", "Z") if normalised else None


def age_secs(value: datetime | None, now: datetime | None = None,
             assume_tz=None) -> float | None:
    """Age of `value` in seconds, always positive, timezone-safe."""
    value_utc = to_utc(value, assume_tz)
    if value_utc is None:
        return None
    ref = to_utc(now) if isinstance(now, datetime) else now_utc()
    if ref is None:
        ref = now_utc()
    return max(0.0, (ref - value_utc).total_seconds())


def is_market_hours(now: datetime | None = None) -> bool:
    """Weekdays 09:15–15:30 IST (holidays are handled by callers)."""
    now_ist_dt = now.astimezone(IST) if isinstance(now, datetime) and now.tzinfo else now_ist()
    if now_ist_dt.weekday() >= 5:
        return False
    minutes = now_ist_dt.hour * 60 + now_ist_dt.minute
    return 9 * 60 + 15 <= minutes <= 15 * 60 + 30
