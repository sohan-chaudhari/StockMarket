"""Persistent store for option-contract candles (Phase 2C.4).

WHY THIS EXISTS
---------------
``/api/options/candles`` used to hit the broker for every contract the first time
it was opened, and the historical quota is account-wide and shared with the equity
backfill. A contract lives for weeks or months and its **closed** 5-minute bars
never change again, so storing them removes almost all of that traffic: the first
open fetches, every later open is a database read.

It is a SEPARATE table from ``candles`` on purpose. Derivatives must never appear
in the equity candle table -- the platform's isolation rule is that a contract can
never reach movers, live-prices, market internals or the equity backfill, and the
simplest way to guarantee that is a different table with its own queries.

WHAT IS STORED
--------------
Only bars the provider actually returned. A "forming" candle built from live
ticks is NOT written here (it is still moving); it is merged at read time by
``option_candles._merge_forming``.

RETENTION
---------
Rows are kept until the contract's own expiry (plus a grace period), because that
is the whole life of the instrument. ``prune()`` is opportunistic and bounded.
"""

from __future__ import annotations

import logging
import threading
from datetime import date, datetime, timedelta
from typing import Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

_TABLE_READY = False
_TABLE_LOCK = threading.Lock()

_DDL = """
CREATE TABLE IF NOT EXISTS option_candles (
    id            BIGSERIAL PRIMARY KEY,
    token         VARCHAR(32)  NOT NULL,
    symbol        VARCHAR(64)  NOT NULL,
    underlying    VARCHAR(32)  NOT NULL,
    expiry        DATE         NOT NULL,
    strike        NUMERIC(14,4),
    option_type   VARCHAR(2),
    interval_name VARCHAR(6)   NOT NULL,
    ts            TIMESTAMP    NOT NULL,
    open          DOUBLE PRECISION NOT NULL,
    high          DOUBLE PRECISION NOT NULL,
    low           DOUBLE PRECISION NOT NULL,
    close         DOUBLE PRECISION NOT NULL,
    volume        BIGINT       NOT NULL DEFAULT 0,
    data_source   VARCHAR(16)  NOT NULL DEFAULT 'ANGELONE',
    created_at    TIMESTAMP    NOT NULL DEFAULT NOW(),
    CONSTRAINT uix_option_candle_key UNIQUE (token, interval_name, ts)
);
CREATE INDEX IF NOT EXISTS ix_option_candles_lookup
    ON option_candles (token, interval_name, ts DESC);
CREATE INDEX IF NOT EXISTS ix_option_candles_expiry
    ON option_candles (expiry);
"""


def ensure_table() -> bool:
    """Create the table once per process. Never raises into a request path."""
    global _TABLE_READY
    if _TABLE_READY:
        return True
    with _TABLE_LOCK:
        if _TABLE_READY:
            return True
        try:
            import database as db
            with db.engine.begin() as conn:
                from sqlalchemy import text
                for statement in [s.strip() for s in _DDL.split(";") if s.strip()]:
                    conn.execute(text(statement))
            _TABLE_READY = True
            logger.info("[OptionCandles] store ready")
            return True
        except Exception as exc:                    # pragma: no cover - defensive
            logger.warning("[OptionCandles] could not prepare the store: %s", exc)
            return False


def _session():
    import database as db
    return db.SessionLocal()


def read(token: str, interval: str, start: datetime, end: datetime) -> List[dict]:
    """Stored bars for one contract/interval inside [start, end], oldest first."""
    if not ensure_table():
        return []
    from sqlalchemy import text
    sql = text(
        "SELECT ts, open, high, low, close, volume FROM option_candles "
        "WHERE token = :token AND interval_name = :interval "
        "AND ts >= :start AND ts <= :end ORDER BY ts ASC"
    )
    session = _session()
    try:
        rows = session.execute(sql, {"token": str(token), "interval": str(interval),
                                     "start": start, "end": end}).fetchall()
    except Exception as exc:                        # pragma: no cover - defensive
        logger.warning("[OptionCandles] read failed: %s", exc)
        return []
    finally:
        session.close()

    out = []
    for ts, o, h, l, c, v in rows:
        out.append({
            "time": ts.isoformat() if hasattr(ts, "isoformat") else str(ts),
            "open": float(o), "high": float(h), "low": float(l),
            "close": float(c), "volume": int(v or 0),
        })
    return out


def write(contract, interval: str, candles: List[dict], data_source: str = "ANGELONE") -> int:
    """Upsert closed bars. Idempotent; returns the number of rows offered."""
    if not candles or not ensure_table():
        return 0
    from sqlalchemy import text
    sql = text(
        "INSERT INTO option_candles "
        "(token, symbol, underlying, expiry, strike, option_type, interval_name, "
        " ts, open, high, low, close, volume, data_source) "
        "VALUES (:token, :symbol, :underlying, :expiry, :strike, :option_type, "
        "        :interval, :ts, :open, :high, :low, :close, :volume, :source) "
        "ON CONFLICT ON CONSTRAINT uix_option_candle_key DO UPDATE SET "
        "  high = GREATEST(option_candles.high, EXCLUDED.high), "
        "  low  = LEAST(option_candles.low, EXCLUDED.low), "
        "  close = EXCLUDED.close, "
        "  volume = GREATEST(option_candles.volume, EXCLUDED.volume)"
    )

    written = 0
    session = _session()
    try:
        for bar in candles:
            moment = bar.get("time")
            try:
                ts = datetime.fromisoformat(str(moment).replace("Z", "+00:00"))
                ts = ts.replace(tzinfo=None) if ts.tzinfo else ts
            except (TypeError, ValueError):
                continue
            session.execute(sql, {
                "token": str(contract.token), "symbol": contract.symbol,
                "underlying": contract.underlying, "expiry": contract.expiry,
                "strike": getattr(contract, "strike", None),
                "option_type": contract.option_type,
                "interval": str(interval), "ts": ts,
                "open": float(bar["open"]), "high": float(bar["high"]),
                "low": float(bar["low"]), "close": float(bar["close"]),
                "volume": int(bar.get("volume") or 0), "source": data_source,
            })
            written += 1
        session.commit()
    except Exception as exc:                        # pragma: no cover - defensive
        session.rollback()
        logger.warning("[OptionCandles] write failed: %s", exc)
        return 0
    finally:
        session.close()
    return written


def _bounds(token: str, interval: str):
    """(oldest, newest, oldest_today) for one contract/interval."""
    if not ensure_table():
        return None, None, None
    from sqlalchemy import text
    session = _session()
    try:
        row = session.execute(
            text("SELECT MIN(ts), MAX(ts), "
                 "       MIN(ts) FILTER (WHERE ts::date = CURRENT_DATE) "
                 "FROM option_candles WHERE token = :token AND interval_name = :interval"),
            {"token": str(token), "interval": str(interval)}).fetchone()
        return (row[0], row[1], row[2]) if row else (None, None, None)
    except Exception:                               # pragma: no cover - defensive
        return None, None, None
    finally:
        session.close()


_MARKET_LAST = {"at": 0.0, "value": None}


def market_last_bar(ttl_sec: float = 60.0) -> Optional[datetime]:
    """The newest 5m bar the MARKET has, taken from the equity candle table.

    This is the reference for "is a stored option series up to date?". While the
    market is closed the old rule accepted anything from the last few days, so a
    contract whose data stopped at 11:25 looked complete and was never backfilled
    -- the reported bug. The equity table always knows the last session's last bar.
    """
    now = time.time()
    if _MARKET_LAST["value"] is not None and (now - _MARKET_LAST["at"]) < ttl_sec:
        return _MARKET_LAST["value"]
    if not ensure_table():
        return None
    from sqlalchemy import text
    session = _session()
    try:
        row = session.execute(
            text("SELECT MAX(timestamp) FROM candles WHERE timeframe = '5m'")).fetchone()
        value = row[0] if row and row[0] else None
    except Exception:                               # pragma: no cover - defensive
        value = None
    finally:
        session.close()
    _MARKET_LAST["value"] = value
    _MARKET_LAST["at"] = now
    return value


def session_start_gap(token: str, interval: str, interval_seconds: int) -> bool:
    """True when today's series starts well after the session open.

    This is the "opened a chart and the morning is missing" case: the contract has
    data from an EARLIER day (so it was listed before today), yet today's first bar
    is later than 09:15 + 2 buckets. A genuinely new listing has no earlier data
    and therefore never triggers -- which keeps us from re-fetching it forever.
    """
    oldest, _newest, oldest_today = _bounds(token, interval)
    if oldest is None or oldest_today is None:
        return False
    if oldest.date() >= oldest_today.date():
        return False                                # nothing from an earlier day
    open_at = oldest_today.replace(hour=9, minute=15, second=0, microsecond=0)
    allowance = timedelta(seconds=2 * max(interval_seconds, 60))
    return oldest_today > (open_at + allowance)


def newest(token: str, interval: str) -> Optional[datetime]:
    if not ensure_table():
        return None
    from sqlalchemy import text
    session = _session()
    try:
        row = session.execute(
            text("SELECT MAX(ts) FROM option_candles WHERE token = :token "
                 "AND interval_name = :interval"),
            {"token": str(token), "interval": str(interval)}).fetchone()
        return row[0] if row and row[0] else None
    except Exception:                               # pragma: no cover - defensive
        return None
    finally:
        session.close()


def is_covered(token: str, interval: str, start: datetime, end: datetime,
               market_open: bool, interval_seconds: int) -> Tuple[bool, Optional[datetime]]:
    """True when the STORE already holds everything the provider could give.

    While the market is open the store can only be behind by the current forming
    bar, so a bar newer than ``end - 2 intervals`` is enough. Once closed no new
    bars can appear until the next session, so anything from the last few days is
    final.
    """
    latest = newest(token, interval)
    if latest is None:
        return False, None
    if start is not None and latest < start:
        return False, latest
    slack = timedelta(seconds=2 * max(interval_seconds, 60))
    if market_open:
        if latest < (end - slack):
            return False, latest
    else:
        # CLOSED: "recent" is not enough -- the series must reach the market's own
        # last bar, otherwise the afternoon is missing until a manual refresh.
        reference = market_last_bar()
        if reference is not None:
            if latest < (reference - slack):
                return False, latest
        elif latest < (end - timedelta(days=4)):
            return False, latest
    # The tail is current -- but the morning may still be missing (a chart opened
    # mid-session stores only what existed then). Force a fetch when so.
    if market_open and session_start_gap(token, interval, interval_seconds):
        return False, latest
    return True, latest


def prune(days_after_expiry: int = 7) -> int:
    """Delete bars for contracts that expired more than N days ago (bounded job)."""
    if not ensure_table():
        return 0
    from sqlalchemy import text
    cutoff = date.today() - timedelta(days=days_after_expiry)
    session = _session()
    try:
        result = session.execute(
            text("DELETE FROM option_candles WHERE expiry < :cutoff"),
            {"cutoff": cutoff})
        session.commit()
        return int(result.rowcount or 0)
    except Exception as exc:                        # pragma: no cover - defensive
        session.rollback()
        logger.warning("[OptionCandles] prune failed: %s", exc)
        return 0
    finally:
        session.close()


__all__ = ["ensure_table", "read", "write", "newest", "is_covered", "prune"]
