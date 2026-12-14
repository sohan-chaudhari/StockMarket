"""NIFTY / BANKNIFTY 5m candles from the LEVERAGE platform's `workspace` database.

Why
---
The LEVERAGE backend already builds and stores the index 5m bars (from its own
AngelOne feed) in `workspace.candles`, plus the NIFTYBEES / BANKBEES ETF bars
whose volume this engine uses as the index volume proxy (indices themselves
have no traded volume). Keeping a second copy in `intraday_candles_5m` is
redundant, so with

    INDEX_CANDLES_SOURCE=workspace
    WORKSPACE_DATABASE_URL=postgresql://<read-only user>@<host>:5432/workspace

DatabaseManager reads index candles from here instead (see db_manager.py).
Unset / any other value keeps the original behaviour exactly.

Contract (matches intraday_candles_5m, so no caller changes)
-------------------------------------------------------------
* columns: time (timestamptz, IST), open, high, low, close (float), volume (int)
* ticker_id 1 = NIFTY (volume from NIFTYBEES), 2 = BANKNIFTY (from BANKBEES)
* only session bars 09:15-15:25 IST (workspace also holds post-close rows)
* a missing ETF bar gives volume 0, as the original table stored it

`workspace.candles` stores naive IST timestamps; `ts AT TIME ZONE
'Asia/Kolkata'` turns them into the timestamptz this engine expects.

The connection is ALWAYS read-only (Postgres refuses any write), independent
of DB_READ_ONLY, and should use a login that can only SELECT `candles`.
"""
from __future__ import annotations

import logging
import os
import threading
import time
import urllib.parse
from datetime import datetime
from typing import Optional

from psycopg2.extras import RealDictCursor

logger = logging.getLogger(__name__)

# ticker_id -> (index ticker, volume-proxy ETF ticker) in workspace.candles
INDEX_BY_TICKER_ID = {1: ("NIFTY", "NIFTYBEES"), 2: ("BANKNIFTY", "BANKBEES")}

_EARLIEST_TTL_SEC = 3600

_SESSION = "i.timestamp::time BETWEEN '09:15' AND '15:25'"

_OHLC_SQL = f"""
    SELECT (i.timestamp AT TIME ZONE 'Asia/Kolkata') AS time,
           i.open, i.high, i.low, i.close,
           COALESCE(b.volume, 0)::bigint AS volume
    FROM candles i
    LEFT JOIN candles b
           ON b.ticker = %(etf)s AND b.timeframe = '5m' AND b.timestamp = i.timestamp
    WHERE i.ticker = %(index)s AND i.timeframe = '5m'
      AND i.timestamp >= (%(start)s::timestamptz AT TIME ZONE 'Asia/Kolkata')
      AND i.timestamp <= (%(end)s::timestamptz AT TIME ZONE 'Asia/Kolkata')
      AND {_SESSION}
    ORDER BY i.timestamp ASC
"""

_EDGE_SQL = f"""
    SELECT (i.timestamp AT TIME ZONE 'Asia/Kolkata') AS time
    FROM candles i
    WHERE i.ticker = %(index)s AND i.timeframe = '5m' AND {_SESSION}
    ORDER BY i.timestamp {{direction}}
    LIMIT 1
"""

_RECENT_CLOSES_SQL = f"""
    SELECT (i.timestamp AT TIME ZONE 'Asia/Kolkata') AS time, i.close
    FROM candles i
    WHERE i.ticker = %(index)s AND i.timeframe = '5m' AND {_SESSION}
    ORDER BY i.timestamp DESC
    LIMIT %(limit)s
"""


def enabled() -> bool:
    """True when INDEX_CANDLES_SOURCE=workspace."""
    return os.environ.get("INDEX_CANDLES_SOURCE", "").strip().lower() == "workspace"


class WorkspaceCandleSource:
    """Read-only access to index 5m candles in `workspace.candles`."""

    def __init__(self, url: Optional[str] = None, pool=None):
        self._lock = threading.Lock()
        self._earliest: dict[int, tuple[float, Optional[datetime]]] = {}
        if pool is not None:  # test seam
            self._pool = pool
            return
        url = url or os.environ.get("WORKSPACE_DATABASE_URL", "")
        if not url:
            raise RuntimeError("INDEX_CANDLES_SOURCE=workspace needs WORKSPACE_DATABASE_URL")
        p = urllib.parse.urlparse(url)
        from src.database.db_manager import ManagedConnectionPool  # lazy: avoids an import cycle

        self._pool = ManagedConnectionPool(
            minconn=0, maxconn=3, read_only=True,
            host=p.hostname, port=p.port or 5432, database=p.path.lstrip("/"),
            user=urllib.parse.unquote(p.username or ""),
            password=urllib.parse.unquote(p.password or ""),  # empty -> libpq uses ~/.pgpass
            connect_timeout=10, application_name="options-engine-index-candles",
        )
        logger.info("[WORKSPACE-CANDLES] index candles from %s:%s/%s as %s (read-only)",
                    p.hostname, p.port or 5432, p.path.lstrip("/"), p.username)

    # ── internals ────────────────────────────────────────────────────
    def _rows(self, sql: str, params: dict) -> list[dict]:
        conn = self._pool.getconn()
        broken = False
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(sql, params)
                rows = cur.fetchall()
            conn.rollback()  # read-only: end the transaction, nothing to commit
            return [dict(r) for r in rows]
        except Exception:
            broken = True
            try:
                conn.rollback()
            except Exception:
                pass
            raise
        finally:
            self._pool.putconn(conn, close=broken)

    @staticmethod
    def _tickers(ticker_id: int) -> tuple[str, str]:
        try:
            return INDEX_BY_TICKER_ID[int(ticker_id)]
        except (KeyError, TypeError, ValueError):
            raise ValueError(f"unknown ticker_id {ticker_id!r} (expected 1=NIFTY or 2=BANKNIFTY)")

    def _edge(self, ticker_id: int, direction: str) -> Optional[datetime]:
        index, _ = self._tickers(ticker_id)
        rows = self._rows(_EDGE_SQL.format(direction=direction), {"index": index})
        return rows[0]["time"] if rows else None

    # ── public API ───────────────────────────────────────────────────
    def get_ohlc(self, ticker_id: int, start_time, end_time, limit: Optional[int] = None) -> list[dict]:
        index, etf = self._tickers(ticker_id)
        sql = _OHLC_SQL + (" LIMIT %(limit)s" if limit is not None else "")
        params = {"index": index, "etf": etf, "start": start_time, "end": end_time}
        if limit is not None:
            params["limit"] = int(limit)
        return self._rows(sql, params)

    def latest_time(self, ticker_id: int) -> Optional[datetime]:
        return self._edge(ticker_id, "DESC")

    def earliest_time(self, ticker_id: int) -> Optional[datetime]:
        """Oldest session bar held in workspace, cached for an hour (it only moves
        when the platform's retention job downsamples old 5m bars)."""
        now = time.monotonic()
        with self._lock:
            hit = self._earliest.get(int(ticker_id))
            if hit and now - hit[0] < _EARLIEST_TTL_SEC:
                return hit[1]
        value = self._edge(ticker_id, "ASC")
        with self._lock:
            self._earliest[int(ticker_id)] = (now, value)
        return value

    def recent_closes(self, ticker_id: int, limit: int) -> list[dict]:
        """Newest first, like the original RSI query."""
        index, _ = self._tickers(ticker_id)
        return self._rows(_RECENT_CLOSES_SQL, {"index": index, "limit": int(limit)})
