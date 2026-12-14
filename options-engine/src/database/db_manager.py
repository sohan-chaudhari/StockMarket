"""
Database Manager - PostgreSQL connection and operations
Handles all database interactions with connection pooling
"""

import collections
import json
import logging
import os
import threading
import time
from contextlib import contextmanager
from datetime import datetime
from functools import wraps
from typing import Any

import pandas as pd
import psycopg2
from psycopg2.extras import RealDictCursor, execute_values

logger = logging.getLogger(__name__)


def _db_read_only() -> bool:
    """DB_READ_ONLY=1 makes every pooled connection read-only.

    For running this engine against a shared database (e.g. a restored copy
    behind PgBouncer) without any risk of writing to it: Postgres itself
    refuses every INSERT/UPDATE/DELETE/DDL, whichever code path attempts it.
    """
    return os.environ.get("DB_READ_ONLY") == "1"


class PoolTimeout(Exception):
    """Raised when a connection cannot be acquired from the pool within the timeout."""


class ManagedConnectionPool:
    """Thread-safe connection pool with health checks, recycling, and acquire timeout.

    Replaces psycopg2.pool.ThreadedConnectionPool with explicit control over:
    - Connection health checks (SELECT 1 on acquire)
    - Connection recycling (close + reopen after T seconds)
    - Acquire timeout (queue with deadline instead of blocking forever)
    - Overflow capacity (burst connections beyond base pool size)
    - Performance metrics (wait time, exhaustion count, health failures)
    """

    def __init__(self, minconn=1, maxconn=10, max_overflow=0,
                 recycle_seconds=300, acquire_timeout=5, read_only=False,
                 **connect_kwargs):
        self._read_only = bool(read_only)
        self._maxconn = maxconn
        self._max_overflow = max_overflow
        self._capacity = maxconn + max_overflow
        self._recycle_seconds = recycle_seconds
        self._acquire_timeout = acquire_timeout
        self._connect_kwargs = connect_kwargs

        self._available = collections.deque()
        self._in_use = set()
        self._birth = {}
        self._lock = threading.Lock()
        self._available_cv = threading.Condition(self._lock)
        self._closed = False

        # Metrics (readable after tests for verification)
        self.acquire_count = 0
        self.release_count = 0
        self.exhaustion_count = 0
        self.health_check_failures = 0
        self.connections_created = 0
        self.total_wait_time = 0.0

        for _ in range(minconn):
            conn = self._new_connection()
            self._available.append(conn)

    # ── Public API ──────────────────────────────────────────────────

    def getconn(self):
        """Acquire a connection from the pool. Blocks up to acquire_timeout."""
        if self._closed:
            raise RuntimeError("Connection pool is closed")

        start = time.monotonic()

        with self._lock:
            while len(self._in_use) >= self._capacity:
                elapsed = time.monotonic() - start
                remaining = self._acquire_timeout - elapsed
                if remaining <= 0:
                    self.exhaustion_count += 1
                    n_used = len(self._in_use)
                    raise PoolTimeout(
                        f"No connection available after {self._acquire_timeout}s "
                        f"({n_used} in use / {self._capacity} capacity)"
                    )
                self._available_cv.wait(timeout=remaining)

            conn = self._acquire_healthy_connection()
            self._in_use.add(conn)
            self.acquire_count += 1
            self.total_wait_time += time.monotonic() - start
            return conn

    def putconn(self, conn, close=False):
        """Return a connection to the pool, or close it if *close* is true."""
        with self._lock:
            self._in_use.discard(conn)
            if close:
                self._close_connection(conn)
            else:
                try:
                    conn.rollback()
                except Exception:
                    pass
                self._available.append(conn)
            self._available_cv.notify()
            self.release_count += 1

    def closeall(self):
        """Close every connection managed by the pool."""
        with self._lock:
            self._closed = True
            for conn in list(self._available) + list(self._in_use):
                self._close_connection(conn)
            self._available.clear()
            self._in_use.clear()
            self._available_cv.notify_all()

    @property
    def in_use_count(self):
        return len(self._in_use)

    @property
    def available_count(self):
        return len(self._available)

    @property
    def total_connections(self):
        return len(self._available) + len(self._in_use)

    @property
    def maxconn(self):
        return self._maxconn

    # ── Internals ───────────────────────────────────────────────────

    def _new_connection(self):
        conn = psycopg2.connect(**self._connect_kwargs)
        if self._read_only or _db_read_only():
            # Every transaction on this connection becomes READ ONLY. With
            # autocommit off (as here), psycopg2 >= 2.7 sends this with each
            # BEGIN instead of changing the session, so it is safe behind a
            # transaction-pooling PgBouncer: nothing leaks to other clients.
            conn.set_session(readonly=True)
        self._birth[id(conn)] = time.monotonic()
        self.connections_created += 1
        return conn

    def _close_connection(self, conn):
        try:
            conn.close()
        except Exception:
            pass
        self._birth.pop(id(conn), None)

    def _connection_is_healthy(self, conn):
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
            return True
        except Exception:
            self.health_check_failures += 1
            return False

    def _connection_is_stale(self, conn):
        if not self._recycle_seconds:
            return False
        birth = self._birth.get(id(conn))
        if birth is None:
            return True
        return (time.monotonic() - birth) > self._recycle_seconds

    def _acquire_healthy_connection(self):
        """Return a healthy connection. Must be called with self._lock held."""
        while self._available:
            conn = self._available.popleft()

            if self._connection_is_stale(conn):
                self._close_connection(conn)
                conn = self._new_connection()

            if not self._connection_is_healthy(conn):
                self._close_connection(conn)
                continue

            return conn

        return self._new_connection()


class DatabaseManager:
    """Manages PostgreSQL connections and operations with connection pooling"""

    def __init__(self, config_path: str = "config/config.yaml"):
        from src.utils.config import load_config
        config = load_config(config_path)

        self.db_config = config["database"]
        self.connection_pool = None
        self._initialize_pool()

    def __del__(self):
        """Safety net: close all pool connections on garbage collection"""
        self.close_all_connections()

    @staticmethod
    def _kill_stale_connections(db_config: dict) -> int:
        """Connect to maintenance DB and terminate idle connections to our database.
        Returns number of connections killed, or 0 on failure."""
        try:
            conn = psycopg2.connect(
                host=db_config["host"],
                port=db_config["port"],
                database="postgres",
                user=db_config["user"],
                password=db_config["password"],
                connect_timeout=3,
            )
            conn.autocommit = True
            cur = conn.cursor()
            cur.execute(
                "SELECT pg_terminate_backend(pid) "
                "FROM pg_stat_activity "
                "WHERE datname = %s AND pid <> pg_backend_pid() AND state = 'idle'",
                (db_config["database"],),
            )
            killed = cur.rowcount
            conn.close()
            if killed:
                logger.warning(f"Killed {killed} stale database connection(s)")
            return killed or 0
        except Exception as e:
            logger.warning(f"Could not kill stale connections (non-fatal): {e}")
            return 0

    def _initialize_pool(self):
        """Initialize PostgreSQL connection pool with health checks, recycling, and timeouts."""
        import os

        # The production host runs in UTC but every day-boundary query compares
        # `col AT TIME ZONE 'Asia/Kolkata'` against naive TIMESTAMP columns
        # written with NOW(). Pinning the session timezone makes those queries
        # mean what they say on any host. Override with DB_TIMEZONE if needed.
        session_tz = os.environ.get("DB_TIMEZONE", "Asia/Kolkata")
        tz_options = f"-c timezone={session_tz}"
        try:
            self.connection_pool = ManagedConnectionPool(
                minconn=1,
                maxconn=self.db_config["pool_size"],
                max_overflow=self.db_config.get("max_overflow", 0),
                recycle_seconds=self.db_config.get("pool_recycle", 300),
                acquire_timeout=self.db_config.get("acquire_timeout", 5),
                host=self.db_config["host"],
                port=self.db_config["port"],
                database=self.db_config["database"],
                user=self.db_config["user"],
                password=self.db_config["password"],
                connect_timeout=10,
                options=tz_options,
            )
            logger.info(
                f"Database connection pool created successfully for {self.db_config['database']} "
                f"(pool_size={self.db_config['pool_size']}, "
                f"max_overflow={self.db_config.get('max_overflow', 0)}, "
                f"recycle={self.db_config.get('pool_recycle', 300)}s, "
                f"session_tz={session_tz})"
            )
        except psycopg2.OperationalError as e:
            logger.warning("Database unavailable (%s) — creating lazy pool (minconn=0)", e)
            self._kill_stale_connections(self.db_config)
            self.connection_pool = ManagedConnectionPool(
                minconn=0,
                maxconn=self.db_config["pool_size"],
                max_overflow=self.db_config.get("max_overflow", 0),
                recycle_seconds=self.db_config.get("pool_recycle", 300),
                acquire_timeout=self.db_config.get("acquire_timeout", 5),
                host=self.db_config["host"],
                port=self.db_config["port"],
                database=self.db_config["database"],
                user=self.db_config["user"],
                password=self.db_config["password"],
                connect_timeout=10,
                options=tz_options,
            )
            logger.info(
                f"Lazy database pool created (minconn=0) for {self.db_config['database']} "
                f"(pool_size={self.db_config['pool_size']})"
            )
        except Exception as e:
            logger.error(f"Failed to create database connection pool: {e}")
            raise

    @contextmanager
    def get_connection(self):
        if self.connection_pool is None:
            raise RuntimeError("Connection pool is not initialized")
        conn = None
        try:
            conn = self.connection_pool.getconn()
            yield conn
            conn.commit()
        except PoolTimeout:
            logger.error("Database pool exhausted — no connection within timeout")
            raise
        except Exception as e:
            if conn:
                conn.rollback()
            logger.error(f"Database error: {e}")
            raise
        finally:
            if conn:
                self.connection_pool.putconn(conn)

    @staticmethod
    def _retry_on_db_error(retries: int = 3, delay: float = 1.0):
        def decorator(func):
            @wraps(func)
            def wrapper(*args, **kwargs):
                last_error = None
                for i in range(retries):
                    try:
                        return func(*args, **kwargs)
                    except (psycopg2.OperationalError, psycopg2.InterfaceError) as e:
                        last_error = e
                        logger.warning(
                            f"Database connection error in {func.__name__} (Attempt {i + 1}/{retries}). Retrying in {delay}s..."
                        )
                        time.sleep(delay)
                    except Exception as e:
                        logger.error(f"Non-retryable database error in {func.__name__}: {e}")
                        raise
                logger.error(f"Max retries reached for {func.__name__}. Last error: {last_error}")
                raise last_error

            return wrapper

        return decorator

    @_retry_on_db_error()
    def execute_query(
        self, query: str, params: tuple = None, fetch: str | None = None,
        rowcount: bool = False
    ) -> Any | None:
        """
        Execute a SQL query with flexible fetch modes.

        Args:
            query: SQL query string
            params: Query parameters (tuple)
            fetch: None | 'one' | 'all' | True. Defaults to 'all' for SELECT queries.
            rowcount: If True, return the number of affected rows instead of data.

        Returns:
            - None if fetch is falsy (and not a SELECT)
            - Dict if fetch == 'one'
            - List[Dict] if fetch == 'all', True, or SELECT query
            - int if rowcount is True
        """
        with self.get_connection() as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(query, params)

                if rowcount:
                    return cur.rowcount

                # Auto-detect SELECT queries - fetch results by default
                is_select = query.strip().upper().startswith("SELECT")

                if fetch is None or fetch is False:
                    if is_select:
                        # SELECT without explicit fetch='one' should return all
                        rows = cur.fetchall()
                        return [dict(row) for row in rows]
                    return None

                if fetch == "one":
                    row = cur.fetchone()
                    return dict(row) if row else None

                # Default: fetch all
                rows = cur.fetchall()
                return [dict(row) for row in rows]

    @_retry_on_db_error()
    def execute_many(self, query: str, data: list[tuple]):
        """
        Execute query with multiple parameter sets (bulk insert)

        Args:
            query: SQL query string
            data: List of parameter tuples
        """
        with self.get_connection() as conn:
            with conn.cursor() as cur:
                cur.executemany(query, data)
                logger.debug(f"Executed many ({len(data)} rows)")

    @_retry_on_db_error()
    def execute_batch(self, query: str, data: list[tuple]):
        """
        Execute query in batches for better performance

        Args:
            query: SQL query string
            data: List of parameter tuples
        """
        with self.get_connection() as conn:
            with conn.cursor() as cur:
                execute_values(cur, query, data)
                logger.debug(f"Bulk inserted {len(data)} rows")

    # ===== Optimized Candle Operations =====

    def check_optimized_gaps(self, ticker_id: int, days: int = 5) -> list[datetime]:
        """Return 5-minute slots that should have a stored bar but do not.

        2026-11-03 fix: the previous query generated the expected series
        straight from `NOW()`, so every slot inherited NOW()'s seconds and
        microseconds (e.g. 09:15:37.412). Stored bars are aligned to :00/:05,
        so the equality join (`m.time = e.ts`) could never match and **every**
        slot in the window was reported as a gap. That made every startup issue
        a full 30-day `getCandleData` refetch and kept the historical-data
        circuit breaker opening on cold start.

        The series is now anchored to a 5-minute boundary, only counts bars
        whose close is already in the past (the in-progress bar is legitimately
        absent — the DB stores closed bars only), and filters the trading
        session in IST.

        With INDEX_CANDLES_SOURCE=workspace this returns [] — filling index bars
        is the platform's job, and refetching them here would only spend
        AngelOne calls on bars that are never written.
        """
        if self._index_source() is not None:
            return []
        query = """
            WITH bounds AS (
                SELECT date_trunc('hour', NOW() - (%s || ' days')::interval) AS start_ts,
                       NOW() - interval '5 minutes' AS end_ts
            ),
            expected AS (
                SELECT gs AS ts
                FROM bounds,
                     LATERAL generate_series(
                         bounds.start_ts, bounds.end_ts, interval '5 minutes'
                     ) AS gs
            )
            SELECT e.ts
            FROM expected e
            LEFT JOIN intraday_candles_5m m
                   ON m.ticker_id = %s AND m.time = e.ts
            WHERE m.time IS NULL
              AND EXTRACT(DOW FROM (e.ts AT TIME ZONE 'Asia/Kolkata')) BETWEEN 1 AND 5
              AND (e.ts AT TIME ZONE 'Asia/Kolkata')::time
                  BETWEEN '09:15:00' AND '15:25:00'
            ORDER BY e.ts ASC
        """
        gaps = self.execute_query(query, (days, ticker_id), fetch=True)
        return [row["ts"] for row in gaps] if gaps else []

    # ── Index candle source (INDEX_CANDLES_SOURCE=workspace) ─────────────
    _workspace_source = None
    _workspace_lock = threading.Lock()
    _insert_skip_logged = False

    def _index_source(self):
        """The workspace candle source when INDEX_CANDLES_SOURCE=workspace, else None."""
        from src.database import workspace_candles
        if not workspace_candles.enabled():
            return None
        if DatabaseManager._workspace_source is None:
            with DatabaseManager._workspace_lock:
                if DatabaseManager._workspace_source is None:
                    DatabaseManager._workspace_source = workspace_candles.WorkspaceCandleSource()
        return DatabaseManager._workspace_source

    @staticmethod
    def _as_ist(ts) -> pd.Timestamp:
        """Naive values mean IST (this engine's session time zone)."""
        t = pd.Timestamp(ts)
        return t.tz_localize("Asia/Kolkata") if t.tzinfo is None else t.tz_convert("Asia/Kolkata")

    def get_optimized_ohlc(
        self, ticker_id: int, start_time: datetime, end_time: datetime, limit: int | None = None
    ) -> pd.DataFrame:
        """Fetch historical candles.

        With INDEX_CANDLES_SOURCE=workspace, bars at or after the oldest bar the
        platform's `workspace` DB holds come from there (with ETF volume); any
        older part of the range still comes from intraday_candles_5m, so long
        look-backs (Global SMC) keep their history.
        """
        src = self._index_source()
        if src is None:
            return self._legacy_ohlc(ticker_id, start_time, end_time, limit)
        cutoff = src.earliest_time(ticker_id)
        if cutoff is None:
            logger.warning("[WORKSPACE-CANDLES] no workspace bars for ticker_id=%s — using intraday_candles_5m", ticker_id)
            return self._legacy_ohlc(ticker_id, start_time, end_time, limit)
        cutoff = self._as_ist(cutoff)
        parts = []
        if self._as_ist(start_time) < cutoff:
            old = self._legacy_ohlc(ticker_id, start_time, min(self._as_ist(end_time), cutoff), limit)
            if not old.empty:
                old = old[old["time"] < cutoff]
                parts.append(old)
        if self._as_ist(end_time) >= cutoff:
            rows = src.get_ohlc(ticker_id, max(self._as_ist(start_time), cutoff), end_time, limit)
            if rows:
                parts.append(pd.DataFrame(rows))
        if not parts:
            return pd.DataFrame()
        df = pd.concat(parts, ignore_index=True) if len(parts) > 1 else parts[0].reset_index(drop=True)
        df["time"] = pd.to_datetime(df["time"])
        if limit is not None:
            df = df.head(int(limit)).reset_index(drop=True)
        return df

    def _legacy_ohlc(
        self, ticker_id: int, start_time: datetime, end_time: datetime, limit: int | None = None
    ) -> pd.DataFrame:
        """Original behaviour: read intraday_candles_5m."""
        if limit is not None:
            query = """
                SELECT time, open, high, low, close, volume
                FROM intraday_candles_5m
                WHERE ticker_id = %s AND time >= %s AND time <= %s
                ORDER BY time ASC
                LIMIT %s
            """
            data = self.execute_query(query, (ticker_id, start_time, end_time, int(limit)), fetch=True)
        else:
            query = """
                SELECT time, open, high, low, close, volume
                FROM intraday_candles_5m
                WHERE ticker_id = %s AND time >= %s AND time <= %s
                ORDER BY time ASC
            """
            data = self.execute_query(query, (ticker_id, start_time, end_time), fetch=True)
        if data:
            df = pd.DataFrame(data)
            df["time"] = pd.to_datetime(df["time"])
            return df
        return pd.DataFrame()

    def insert_optimized_candles(self, ticker_id: int, rows: list[tuple]):
        """Bulk insert candles into optimized table.

        No-op with INDEX_CANDLES_SOURCE=workspace: the platform owns those bars.
        """
        if self._index_source() is not None:
            if not DatabaseManager._insert_skip_logged:
                DatabaseManager._insert_skip_logged = True
                logger.info("[WORKSPACE-CANDLES] index candle writes skipped — the platform's workspace DB owns them")
            return
        query = """
            INSERT INTO intraday_candles_5m (time, ticker_id, open, high, low, close, volume)
            VALUES %s
            ON CONFLICT (ticker_id, time) DO UPDATE SET open=EXCLUDED.open, high=EXCLUDED.high, low=EXCLUDED.low, close=EXCLUDED.close, volume=EXCLUDED.volume
        """
        self.execute_batch(query, rows)

    def get_latest_candle_time(self, ticker_id: int) -> datetime | None:
        """Get the latest candle timestamp for a ticker."""
        src = self._index_source()
        if src is not None:
            latest = src.latest_time(ticker_id)
            if latest is not None:
                return latest
        query = """
            SELECT MAX(time) as max_time FROM intraday_candles_5m WHERE ticker_id = %s
        """
        row = self.execute_query(query, (ticker_id,), fetch="one")
        if row and row.get("max_time"):
            return row["max_time"]
        return None

    def get_recent_index_closes(self, ticker_id: int, limit: int) -> list[dict]:
        """Newest-first [{time, close}] for RSI (rsi_from_history.py)."""
        src = self._index_source()
        if src is not None:
            return src.recent_closes(ticker_id, limit)
        return self.execute_query(
            """
            SELECT time, close FROM intraday_candles_5m
            WHERE ticker_id = %s
            ORDER BY time DESC LIMIT %s
            """,
            (ticker_id, limit),
            fetch="all",
        ) or []

    def get_global_smc_cache(self, ticker_id: int, timeframe: str) -> dict | None:
        """Load cached global SMC data for a ticker and timeframe."""
        query = """
            SELECT last_candle_time, smc_data FROM global_smc_cache
            WHERE ticker_id = %s AND timeframe = %s
        """
        row = self.execute_query(query, (ticker_id, timeframe), fetch="one")
        if row:
            return {"last_candle_time": row["last_candle_time"], "smc_data": row["smc_data"]}
        return None

    def set_global_smc_cache(
        self, ticker_id: int, timeframe: str, last_candle_time: datetime, smc_data: dict
    ):
        """Store or update cached global SMC data for a ticker and timeframe."""
        query = """
            INSERT INTO global_smc_cache (ticker_id, timeframe, last_candle_time, smc_data)
            VALUES (%s, %s, %s, %s::jsonb)
            ON CONFLICT (ticker_id, timeframe) DO UPDATE SET
                last_candle_time = EXCLUDED.last_candle_time,
                smc_data = EXCLUDED.smc_data
        """
        import json

        self.execute_query(
            query, (ticker_id, timeframe, last_candle_time, json.dumps(smc_data)), fetch=False
        )

    def ensure_global_smc_table(self):
        """Create global_smc_cache table if it doesn't exist."""
        query = """
            CREATE TABLE IF NOT EXISTS global_smc_cache (
                ticker_id INT NOT NULL,
                timeframe VARCHAR(10) NOT NULL,
                last_candle_time TIMESTAMP NOT NULL,
                smc_data JSONB NOT NULL,
                PRIMARY KEY (ticker_id, timeframe)
            )
        """
        self.execute_query(query)
        logger.info("Ensured global_smc_cache table exists")

    def ensure_smc_zones_table(self):
        """Create smc_zones table for persistent SMC zone tracking."""
        query = """
            CREATE TABLE IF NOT EXISTS smc_zones (
                zone_hash VARCHAR(32) NOT NULL,
                ticker_id SMALLINT NOT NULL,
                zone_type VARCHAR(20) NOT NULL,
                direction VARCHAR(10) NOT NULL,
                top REAL NOT NULL,
                bottom REAL NOT NULL,
                strength REAL DEFAULT 1.0,
                timeframe VARCHAR(5) DEFAULT '5m',
                first_detected TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                mitigated BOOLEAN DEFAULT FALSE,
                mitigated_at TIMESTAMPTZ,
                PRIMARY KEY (ticker_id, zone_hash)
            )
        """
        self.execute_query(query)
        logger.info("Ensured smc_zones table exists")

    def upsert_smc_zone(self, ticker_id: int, zone: dict):
        """Insert or update a single SMC zone (upsert by hash)."""
        import hashlib

        zh = hashlib.md5(
            f"{ticker_id}|{zone['zone_type']}|{zone['direction']}|{zone['top']}|{zone['bottom']}|{zone.get('timeframe', '5m')}".encode()
        ).hexdigest()
        query = """
            INSERT INTO smc_zones (zone_hash, ticker_id, zone_type, direction, top, bottom,
                                   strength, timeframe, first_detected, last_seen, mitigated, mitigated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NOW(), NOW(), %s, %s)
            ON CONFLICT (ticker_id, zone_hash) DO UPDATE SET
                last_seen = NOW(),
                mitigated = EXCLUDED.mitigated,
                mitigated_at = CASE WHEN EXCLUDED.mitigated THEN NOW() ELSE smc_zones.mitigated_at END,
                strength = GREATEST(smc_zones.strength, EXCLUDED.strength)
        """
        self.execute_query(
            query,
            (
                zh,
                ticker_id,
                zone["zone_type"],
                zone["direction"],
                zone["top"],
                zone["bottom"],
                zone.get("strength", 1.0),
                zone.get("timeframe", "5m"),
                zone.get("mitigated", False),
                zone.get("mitigated_at"),
            ),
            fetch=False,
        )

    def get_active_zones(
        self, ticker_id: int, timeframe: str = "5m", unmitigated_only: bool = True
    ) -> list:
        """Get active (unmitigated) SMC zones for a ticker, ordered by strength DESC."""
        query = """
            SELECT zone_type, direction, top, bottom, strength, timeframe,
                   first_detected, last_seen, mitigated
            FROM smc_zones
            WHERE ticker_id = %s AND timeframe = %s
        """
        params = [ticker_id, timeframe]
        if unmitigated_only:
            query += " AND mitigated = FALSE"
        query += " ORDER BY strength DESC LIMIT 100"
        rows = self.execute_query(query, tuple(params), fetch=True)
        return rows if rows else []

    def clear_mitigated_zones(self, ticker_id: int, older_than_days: int = 7):
        """Remove mitigated zones older than N days to keep table clean."""
        query = """
            DELETE FROM smc_zones
            WHERE ticker_id = %s AND mitigated = TRUE
              AND mitigated_at < NOW() - INTERVAL '%s days'
        """
        self.execute_query(query, (ticker_id, older_than_days), fetch=False)
        logger.info(
            f"Cleaned mitigated zones older than {older_than_days} days for ticker {ticker_id}"
        )

    # ===== Signal Archive Operations =====

    def insert_signal_archive(self, data: dict):
        """Insert permanent signal archive for dashboard"""
        query = """
            INSERT INTO signal_archive (
                timestamp, regime, target_strike, signal_direction,
                premium_price, total_score, adx_value, pcr_value, reasoning,
                logical_tp, logical_sl
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        """
        params = (
            data["timestamp"],
            data["regime"],
            data["target_strike"],
            data["signal_direction"],
            data["premium_price"],
            data["total_score"],
            data["adx_value"],
            data["pcr_value"],
            data["reasoning"],
            data.get("logical_tp", 0.0),
            data.get("logical_sl", 0.0),
        )
        self.execute_query(query, params)

    def get_signal_history(self, limit: int = 100) -> list[dict]:
        """Get historical signals for the dashboard archive"""
        query = "SELECT * FROM signal_archive ORDER BY timestamp DESC LIMIT %s"
        return self.execute_query(query, (limit,), fetch=True)

    # ===== Transparency System =====

    def initialize_transparency_tables(self):
        """No-op: transparency tables removed."""

    # ===== Manual Positions Table Initialization =====

    def initialize_user_manual_positions_table(self):
        """Create user_manual_positions and hedge_executions tables if they don't exist"""
        queries = [
            # Main positions table with all hedge tracking fields
            """
            CREATE TABLE IF NOT EXISTS user_manual_positions (
                position_id VARCHAR(50) PRIMARY KEY,
                user_id VARCHAR(100) NOT NULL,

                -- Position Details
                index_name VARCHAR(50) NOT NULL,
                strike NUMERIC(10, 2) NOT NULL,
                option_type VARCHAR(10) NOT NULL,
                lots INTEGER NOT NULL,

                -- Entry Details
                entry_price NUMERIC(12, 4) NOT NULL,
                current_price NUMERIC(12, 4),

                -- P&L Tracking (in rupees, already converted from paise)
                pnl NUMERIC(15, 4),
                pnl_pct NUMERIC(10, 4),

                -- Risk Management
                stop_loss NUMERIC(12, 4),
                target NUMERIC(12, 4),

                -- Hedge Status
                hedge_suggested BOOLEAN DEFAULT FALSE,
                hedge_executed BOOLEAN DEFAULT FALSE,
                is_spread BOOLEAN DEFAULT FALSE,
                hedge_suggested_at TIMESTAMP,
                hedge_strike NUMERIC(10, 2),
                hedge_price NUMERIC(12, 4),
                locked_profit NUMERIC(15, 4),
                max_additional_gain NUMERIC(15, 4),
                spread_breakeven NUMERIC(12, 4),

                -- Position Status
                status VARCHAR(20) DEFAULT 'ACTIVE',
                hedged_at TIMESTAMP,
                hedge_position_id VARCHAR(50),

                -- Timestamps
                added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                last_updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """,
            # Hedge executions audit table
            """
            CREATE TABLE IF NOT EXISTS hedge_executions (
                execution_id VARCHAR(50) PRIMARY KEY,
                position_id VARCHAR(50) NOT NULL REFERENCES user_manual_positions(position_id),
                user_id VARCHAR(100) NOT NULL,
                hedge_strike NUMERIC(10, 2),
                hedge_type VARCHAR(20),
                hedge_cost NUMERIC(12, 4),
                locked_profit NUMERIC(15, 4),
                execution_status VARCHAR(20),
                executed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """,
            # Indexes for user_manual_positions
            """
            CREATE INDEX IF NOT EXISTS idx_user_manual_positions_user_status
            ON user_manual_positions(user_id, status)
            """,
            """
            CREATE INDEX IF NOT EXISTS idx_user_manual_positions_user
            ON user_manual_positions(user_id)
            """,
            """
            CREATE INDEX IF NOT EXISTS idx_user_manual_positions_status
            ON user_manual_positions(status)
            """,
            # Indexes for hedge_executions
            """
            CREATE INDEX IF NOT EXISTS idx_hedge_executions_position_id
            ON hedge_executions(position_id)
            """,
            """
            CREATE INDEX IF NOT EXISTS idx_hedge_executions_user_id
            ON hedge_executions(user_id)
            """,
        ]

        try:
            for query in queries:
                self.execute_query(query)
            logger.info(
                "user_manual_positions and hedge_executions tables initialized with all indices"
            )
        except Exception as e:
            logger.warning(f"Could not initialize position tables: {e}")

    # ===== Greeks Cache Persistence =====

    def ensure_greeks_cache_table(self):
        """Create greeks_cache table if it doesn't exist."""
        query = """
            CREATE TABLE IF NOT EXISTS greeks_cache (
                symbol VARCHAR(20) NOT NULL,
                cached_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                chain_data JSONB NOT NULL,
                last_close DECIMAL(10,2) DEFAULT 0.0,
                PRIMARY KEY (symbol)
            )
        """
        self.execute_query(query)
        logger.info("Ensured greeks_cache table exists")

    def save_greeks_cache(self, symbol: str, chain_data: list, last_close: float = 0.0):
        """Store or update cached Greeks chain for a symbol."""
        import json
        from datetime import datetime

        class _DateTimeEncoder(json.JSONEncoder):
            def default(self, obj):
                if isinstance(obj, (datetime, pd.Timestamp)):
                    return obj.isoformat()
                return super().default(obj)

        query = """
            INSERT INTO greeks_cache (symbol, cached_at, chain_data, last_close)
            VALUES (%s, NOW(), %s::jsonb, %s)
            ON CONFLICT (symbol) DO UPDATE SET
                cached_at = NOW(),
                chain_data = EXCLUDED.chain_data,
                last_close = EXCLUDED.last_close
        """
        self.execute_query(
            query, (symbol, json.dumps(chain_data, cls=_DateTimeEncoder), last_close), fetch=False
        )

    def load_greeks_cache(self, symbol: str) -> dict | None:
        """Load cached Greeks chain for a symbol.

        Returns dict with keys: chain_data (list), last_close (float), cached_at (datetime)
        or None if no cached data exists.
        """
        query = """
            SELECT chain_data, last_close, cached_at FROM greeks_cache
            WHERE symbol = %s
        """
        row = self.execute_query(query, (symbol,), fetch="one")
        if row:
            raw = row.get("chain_data")
            chain = raw if isinstance(raw, list) else (json.loads(raw) if raw else [])
            return {
                "chain_data": chain,
                "last_close": float(row.get("last_close", 0.0)),
                "cached_at": row.get("cached_at"),
            }
        return None

    # ===== EIFE History =====

    def ensure_eife_table(self):

        queries = [

            """CREATE TABLE IF NOT EXISTS eife_history (

                id SERIAL PRIMARY KEY,

                symbol VARCHAR(20) NOT NULL,

                computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

                ifs DECIMAL(5,2),

                confidence DECIMAL(5,2),

                signal VARCHAR(10),

                pillar_votes JSONB,

                modifier_votes JSONB,

                context JSONB,

                explainability JSONB,

                rolling_stats JSONB

            )""",

            """CREATE INDEX IF NOT EXISTS idx_eife_history_symbol_computed

                ON eife_history (symbol, computed_at DESC)""",

            """CREATE TABLE IF NOT EXISTS eife_rolling_state (

                symbol VARCHAR(20) PRIMARY KEY,

                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

                rolling_state JSONB NOT NULL

            )""",

        ]

        for q in queries:

            self.execute_query(q)


    def save_eife_snapshot(self, symbol, eife_data):

        import json

        query = """INSERT INTO eife_history (symbol, ifs, confidence, signal, pillar_votes, modifier_votes, context, explainability, rolling_stats)

        VALUES (%s, %s, %s, %s, %s::jsonb, %s::jsonb, %s::jsonb, %s::jsonb, %s::jsonb)"""

        self.execute_query(query, (

            symbol,

            eife_data.get("ifs"),

            eife_data.get("confidence"),

            eife_data.get("signal"),

            json.dumps(eife_data.get("pillar_votes", {})),

            json.dumps({k: v for k, v in eife_data.get("active_modifiers", {}).items() if v}),

            json.dumps(eife_data.get("context", {})),

            json.dumps(eife_data.get("explainability", {})),

            json.dumps(eife_data.get("rolling_stats", {})),

        ), fetch=False)


    def load_eife_history(self, symbol, limit=50):

        query = "SELECT * FROM eife_history WHERE symbol = %s ORDER BY computed_at DESC LIMIT %s"

        return self.execute_query(query, (symbol, limit), fetch="all") or []


    def save_eife_rolling_state(self, symbol, rolling_state):

        import json

        query = """INSERT INTO eife_rolling_state (symbol, updated_at, rolling_state)

        VALUES (%s, NOW(), %s::jsonb)

        ON CONFLICT (symbol) DO UPDATE SET

            updated_at = NOW(),

            rolling_state = EXCLUDED.rolling_state"""

        self.execute_query(query, (symbol, json.dumps(rolling_state)), fetch=False)


    def load_eife_rolling_state(self, symbol):

        import json

        query = "SELECT rolling_state FROM eife_rolling_state WHERE symbol = %s"

        row = self.execute_query(query, (symbol,), fetch="one")

        if row and row.get("rolling_state"):

            raw = row["rolling_state"]

            return json.loads(raw) if isinstance(raw, str) else raw

        return None


    def load_eife_flow_history(self, symbol, limit=20):

        query = """SELECT computed_at, ifs, rolling_stats

        FROM eife_history WHERE symbol = %s AND rolling_stats IS NOT NULL

        ORDER BY computed_at DESC LIMIT %s"""

        rows = self.execute_query(query, (symbol, limit), fetch="all") or []

        import pytz

        result = []

        for r in reversed(rows):

            ts = r.get("computed_at")

            if ts:

                ts_epoch = ts.timestamp() if hasattr(ts, "timestamp") else 0

            else:

                ts_epoch = 0

            stats = r.get("rolling_stats", {}) or {}

            result.append({

                "time": ts_epoch,

                "pcr": float(stats.get("pcr_zscore", 0)),

                "netOi": float(stats.get("net_delta_oi_zscore", 0)),

                "ifs": float(r.get("ifs", 0) or 0),

            })

        return result

    # ===== Analytics platform (GEX/DEX/VEX/Charm/Vol/IV/FII-DII/Strategies) =====

    def ensure_analytics_tables(self):
        queries = [
            """CREATE TABLE IF NOT EXISTS gex_history (
                id SERIAL PRIMARY KEY,
                symbol VARCHAR(20) NOT NULL,
                computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                net_gex DECIMAL(18,2), call_gex DECIMAL(18,2), put_gex DECIMAL(18,2),
                gex_ratio DECIMAL(10,4),
                max_pain_strike INT, max_pain_value DECIMAL(18,2),
                pin_strike INT, pin_strength DECIMAL(6,4),
                gamma_regime VARCHAR(20), days_to_expiry INT,
                gex_profile JSONB, gamma_flip JSONB
            )""",
            "CREATE INDEX IF NOT EXISTS idx_gex_history_symbol_computed ON gex_history (symbol, computed_at DESC)",

            """CREATE TABLE IF NOT EXISTS flow_history (
                id SERIAL PRIMARY KEY,
                symbol VARCHAR(20) NOT NULL,
                computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                pcr DECIMAL(10,4), pcr_change DECIMAL(10,4),
                call_oi BIGINT, put_oi BIGINT,
                hhi DECIMAL(10,6), top_concentration DECIMAL(6,4),
                atm_iv DECIMAL(8,2), skew_pct DECIMAL(8,2), skew_type VARCHAR(20),
                price_direction VARCHAR(10), aggression DECIMAL(6,4), buildup VARCHAR(20),
                walls JSONB, micro_atm JSONB
            )""",
            "CREATE INDEX IF NOT EXISTS idx_flow_history_symbol_computed ON flow_history (symbol, computed_at DESC)",

            """CREATE TABLE IF NOT EXISTS vex_dex_history (
                id SERIAL PRIMARY KEY,
                symbol VARCHAR(20) NOT NULL,
                computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                net_dex DECIMAL(18,2), call_dex DECIMAL(18,2), put_dex DECIMAL(18,2),
                net_vex DECIMAL(18,2), call_vex DECIMAL(18,2), put_vex DECIMAL(18,2),
                net_charm DECIMAL(18,2), call_charm DECIMAL(18,2), put_charm DECIMAL(18,2),
                dex_profile JSONB, vex_profile JSONB, charm_profile JSONB
            )""",
            "CREATE INDEX IF NOT EXISTS idx_vex_dex_history_symbol_computed ON vex_dex_history (symbol, computed_at DESC)",

            """CREATE TABLE IF NOT EXISTS vol_surface_history (
                id SERIAL PRIMARY KEY,
                symbol VARCHAR(20) NOT NULL,
                computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                surface_data JSONB, term_structure JSONB
            )""",
            "CREATE INDEX IF NOT EXISTS idx_vol_surface_symbol_computed ON vol_surface_history (symbol, computed_at DESC)",

            """CREATE TABLE IF NOT EXISTS expected_move_history (
                id SERIAL PRIMARY KEY,
                symbol VARCHAR(20) NOT NULL,
                computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                expiry_date DATE,
                spot DECIMAL(12,2), atm_straddle_price DECIMAL(12,2),
                move_1sd DECIMAL(12,2), move_2sd DECIMAL(12,2), move_3sd DECIMAL(12,2),
                upper_1sd DECIMAL(12,2), lower_1sd DECIMAL(12,2),
                upper_2sd DECIMAL(12,2), lower_2sd DECIMAL(12,2),
                upper_3sd DECIMAL(12,2), lower_3sd DECIMAL(12,2)
            )""",
            "CREATE INDEX IF NOT EXISTS idx_expected_move_symbol_computed ON expected_move_history (symbol, computed_at DESC)",

            """CREATE TABLE IF NOT EXISTS liquidity_heatmap_history (
                id SERIAL PRIMARY KEY,
                symbol VARCHAR(20) NOT NULL,
                computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                heatmap_data JSONB
            )""",
            "CREATE INDEX IF NOT EXISTS idx_liquidity_heatmap_symbol_computed ON liquidity_heatmap_history (symbol, computed_at DESC)",

            """CREATE TABLE IF NOT EXISTS iv_history (
                id SERIAL PRIMARY KEY,
                symbol VARCHAR(20) NOT NULL,
                trade_date DATE NOT NULL,
                atm_iv DECIMAL(8,2), vix DECIMAL(8,2),
                UNIQUE (symbol, trade_date)
            )""",
            "CREATE INDEX IF NOT EXISTS idx_iv_history_symbol_date ON iv_history (symbol, trade_date DESC)",

            """CREATE TABLE IF NOT EXISTS fii_dii_history (
                id SERIAL PRIMARY KEY,
                trade_date DATE NOT NULL UNIQUE,
                fii_net DECIMAL(18,2), dii_net DECIMAL(18,2),
                fii_index_futures_cr DECIMAL(18,2),
                fii_options_oi JSONB,
                fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )""",
            "CREATE INDEX IF NOT EXISTS idx_fii_dii_history_date ON fii_dii_history (trade_date DESC)",

            """CREATE TABLE IF NOT EXISTS strategy_templates (
                id SERIAL PRIMARY KEY,
                name VARCHAR(50) NOT NULL UNIQUE,
                category VARCHAR(20) NOT NULL,
                legs JSONB NOT NULL,
                description TEXT
            )""",

            """CREATE TABLE IF NOT EXISTS user_strategies (
                id SERIAL PRIMARY KEY,
                user_id UUID NOT NULL,
                symbol VARCHAR(20) NOT NULL,
                expiry_date DATE,
                name VARCHAR(100),
                legs JSONB NOT NULL,
                max_profit DECIMAL(18,2), max_loss DECIMAL(18,2),
                breakeven JSONB, margin_required DECIMAL(18,2),
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )""",
            "CREATE INDEX IF NOT EXISTS idx_user_strategies_user_symbol ON user_strategies (user_id, symbol)",

            """CREATE TABLE IF NOT EXISTS strike_oi_history (
                id SERIAL PRIMARY KEY,
                symbol VARCHAR(20) NOT NULL,
                strike INT NOT NULL,
                option_type VARCHAR(2) NOT NULL,
                computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                oi BIGINT, oi_change INT, ltp DECIMAL(12,2)
            )""",
            "CREATE INDEX IF NOT EXISTS idx_strike_oi_history_lookup ON strike_oi_history (symbol, strike, option_type, computed_at DESC)",

            """CREATE TABLE IF NOT EXISTS futures_oi_history (
                id SERIAL PRIMARY KEY,
                symbol VARCHAR(20) NOT NULL,
                computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                oi BIGINT, price DECIMAL(12,2), pattern VARCHAR(20)
            )""",
            "CREATE INDEX IF NOT EXISTS idx_futures_oi_history_lookup ON futures_oi_history (symbol, computed_at DESC)",

            "ALTER TABLE fii_dii_history ADD COLUMN IF NOT EXISTS fii_index_options_cr DECIMAL(18,2)",
            "ALTER TABLE fii_dii_history ADD COLUMN IF NOT EXISTS fii_stock_futures_cr DECIMAL(18,2)",
            "ALTER TABLE fii_dii_history ADD COLUMN IF NOT EXISTS fii_stock_options_cr DECIMAL(18,2)",

            """CREATE TABLE IF NOT EXISTS watchlists (
                id SERIAL PRIMARY KEY,
                user_id UUID NOT NULL,
                name VARCHAR(100) NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (user_id, name)
            )""",
            """CREATE TABLE IF NOT EXISTS watchlist_items (
                id SERIAL PRIMARY KEY,
                watchlist_id INT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
                symbol VARCHAR(20) NOT NULL,
                strike INT, option_type VARCHAR(2), expiry_date DATE,
                label VARCHAR(100),
                added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )""",
            "CREATE INDEX IF NOT EXISTS idx_watchlist_items_watchlist ON watchlist_items (watchlist_id)",
        ]
        for q in queries:
            self.execute_query(q)

    def save_gex_snapshot(self, symbol, gex_data):
        import json
        agg = gex_data.get("aggregate", {})
        max_pain = gex_data.get("max_pain", {})
        pin = gex_data.get("pin_strike", {})
        query = """INSERT INTO gex_history (symbol, net_gex, call_gex, put_gex, gex_ratio,
            max_pain_strike, max_pain_value, pin_strike, pin_strength, gamma_regime,
            days_to_expiry, gex_profile, gamma_flip)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb)"""
        self.execute_query(query, (
            symbol, agg.get("net_gex"), agg.get("call_gex"), agg.get("put_gex"), agg.get("gex_ratio"),
            max_pain.get("max_pain_strike"), max_pain.get("max_pain_value"),
            pin.get("pin_strike"), pin.get("pin_strength"), gex_data.get("gamma_regime"),
            gex_data.get("days_to_expiry"),
            json.dumps(gex_data.get("gex_profile", [])), json.dumps(gex_data.get("gamma_flip", {})),
        ), fetch=False)

    def load_gex_history(self, symbol, limit=50):
        query = "SELECT * FROM gex_history WHERE symbol = %s ORDER BY computed_at DESC LIMIT %s"
        return self.execute_query(query, (symbol, limit), fetch="all") or []

    def save_flow_snapshot(self, symbol, flow_data):
        import json
        pcr = flow_data.get("pcr", {})
        hhi = flow_data.get("hhi", {})
        skew = flow_data.get("iv_skew", {})
        price_dir = flow_data.get("price_direction", {})
        query = """INSERT INTO flow_history (symbol, pcr, pcr_change, call_oi, put_oi,
            hhi, top_concentration, atm_iv, skew_pct, skew_type,
            price_direction, aggression, buildup, walls, micro_atm)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb)"""
        self.execute_query(query, (
            symbol, pcr.get("pcr"), flow_data.get("pcr_change"), pcr.get("call_oi"), pcr.get("put_oi"),
            hhi.get("hhi"), hhi.get("top_concentration"), skew.get("atm_iv"), skew.get("skew_pct"), skew.get("skew_type"),
            price_dir.get("direction"), flow_data.get("aggression"), flow_data.get("buildup"),
            json.dumps(flow_data.get("walls", {})), json.dumps(flow_data.get("micro_atm", [])),
        ), fetch=False)

    def load_flow_history(self, symbol, limit=50):
        query = "SELECT * FROM flow_history WHERE symbol = %s ORDER BY computed_at DESC LIMIT %s"
        return self.execute_query(query, (symbol, limit), fetch="all") or []

    def save_vex_dex_snapshot(self, symbol, vex_dex_data):
        import json
        dex = vex_dex_data.get("dex", {})
        vex = vex_dex_data.get("vex", {})
        charm = vex_dex_data.get("charm", {})
        query = """INSERT INTO vex_dex_history (symbol, net_dex, call_dex, put_dex,
            net_vex, call_vex, put_vex, net_charm, call_charm, put_charm,
            dex_profile, vex_profile, charm_profile)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s::jsonb)"""
        self.execute_query(query, (
            symbol, dex.get("net_dex"), dex.get("call_dex"), dex.get("put_dex"),
            vex.get("net_vex"), vex.get("call_vex"), vex.get("put_vex"),
            charm.get("net_charm"), charm.get("call_charm"), charm.get("put_charm"),
            json.dumps(dex.get("profile", [])), json.dumps(vex.get("profile", [])), json.dumps(charm.get("profile", [])),
        ), fetch=False)

    def load_vex_dex_history(self, symbol, limit=50):
        query = "SELECT * FROM vex_dex_history WHERE symbol = %s ORDER BY computed_at DESC LIMIT %s"
        return self.execute_query(query, (symbol, limit), fetch="all") or []

    def save_market_data_snapshot(self, symbol, price, ts=None):
        """
        Persist a raw spot-price tick into market_data — added 2026-07-09.
        gex_history/flow_history/eife_history already persist rich DERIVED
        analytics every cycle, but the raw underlying price series itself
        (needed to reconstruct "what was spot actually doing at time T" for
        correlating against signals/trades) was never persisted anywhere;
        this table existed in the base schema but had zero rows. This is a
        tick snapshot (open=high=low=close=price), not a real OHLC candle —
        called at the same ~180s cadence as the gex/flow/eife snapshots
        above, reusing their proven insertion point and error handling.
        ON CONFLICT is a no-op: the version-gate in _compute_eife already
        prevents duplicate calls within the same cycle, this is defensive
        only (matches the table's own UNIQUE(symbol, timestamp) constraint).
        """
        import pytz
        from datetime import datetime as _dt
        ts = ts or _dt.now(pytz.timezone("Asia/Kolkata"))
        query = """
            INSERT INTO market_data (symbol, timestamp, open, high, low, close, volume)
            VALUES (%s, %s, %s, %s, %s, %s, 0)
            ON CONFLICT (symbol, timestamp) DO NOTHING
        """
        self.execute_query(query, (symbol, ts, price, price, price, price), fetch=False)

    def save_vol_surface_snapshot(self, symbol, surface_data, term_structure):
        import json
        query = """INSERT INTO vol_surface_history (symbol, surface_data, term_structure)
        VALUES (%s, %s::jsonb, %s::jsonb)"""
        self.execute_query(query, (symbol, json.dumps(surface_data), json.dumps(term_structure)), fetch=False)

    def load_vol_surface_latest(self, symbol):
        query = "SELECT * FROM vol_surface_history WHERE symbol = %s ORDER BY computed_at DESC LIMIT 1"
        return self.execute_query(query, (symbol,), fetch="one")

    def save_expected_move_snapshot(self, symbol, move_data):
        query = """INSERT INTO expected_move_history (symbol, expiry_date, spot, atm_straddle_price,
            move_1sd, move_2sd, move_3sd, upper_1sd, lower_1sd, upper_2sd, lower_2sd, upper_3sd, lower_3sd)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"""
        self.execute_query(query, (
            symbol, move_data.get("expiry_date"), move_data.get("spot"), move_data.get("atm_straddle_price"),
            move_data.get("move_1sd"), move_data.get("move_2sd"), move_data.get("move_3sd"),
            move_data.get("upper_1sd"), move_data.get("lower_1sd"),
            move_data.get("upper_2sd"), move_data.get("lower_2sd"),
            move_data.get("upper_3sd"), move_data.get("lower_3sd"),
        ), fetch=False)

    def load_expected_move_latest(self, symbol):
        query = "SELECT * FROM expected_move_history WHERE symbol = %s ORDER BY computed_at DESC LIMIT 1"
        return self.execute_query(query, (symbol,), fetch="one")

    def save_liquidity_snapshot(self, symbol, heatmap_data):
        import json
        query = "INSERT INTO liquidity_heatmap_history (symbol, heatmap_data) VALUES (%s, %s::jsonb)"
        self.execute_query(query, (symbol, json.dumps(heatmap_data)), fetch=False)

    def load_liquidity_latest(self, symbol):
        query = "SELECT * FROM liquidity_heatmap_history WHERE symbol = %s ORDER BY computed_at DESC LIMIT 1"
        return self.execute_query(query, (symbol,), fetch="one")

    def save_iv_daily(self, symbol, trade_date, atm_iv, vix):
        query = """INSERT INTO iv_history (symbol, trade_date, atm_iv, vix)
        VALUES (%s, %s, %s, %s)
        ON CONFLICT (symbol, trade_date) DO UPDATE SET atm_iv = EXCLUDED.atm_iv, vix = EXCLUDED.vix"""
        self.execute_query(query, (symbol, trade_date, atm_iv, vix), fetch=False)

    def load_iv_history(self, symbol, days=365):
        query = """SELECT trade_date, atm_iv, vix FROM iv_history
        WHERE symbol = %s ORDER BY trade_date DESC LIMIT %s"""
        return self.execute_query(query, (symbol, days), fetch="all") or []

    def save_fii_dii_daily(self, trade_date, fii_net, dii_net, fii_index_futures_cr, fii_options_oi,
                            fii_index_options_cr=None, fii_stock_futures_cr=None, fii_stock_options_cr=None):
        import json
        query = """INSERT INTO fii_dii_history (trade_date, fii_net, dii_net, fii_index_futures_cr, fii_options_oi,
            fii_index_options_cr, fii_stock_futures_cr, fii_stock_options_cr)
        VALUES (%s, %s, %s, %s, %s::jsonb, %s, %s, %s)
        ON CONFLICT (trade_date) DO UPDATE SET
            fii_net = EXCLUDED.fii_net, dii_net = EXCLUDED.dii_net,
            fii_index_futures_cr = EXCLUDED.fii_index_futures_cr,
            fii_options_oi = EXCLUDED.fii_options_oi,
            fii_index_options_cr = EXCLUDED.fii_index_options_cr,
            fii_stock_futures_cr = EXCLUDED.fii_stock_futures_cr,
            fii_stock_options_cr = EXCLUDED.fii_stock_options_cr,
            fetched_at = NOW()"""
        self.execute_query(query, (
            trade_date, fii_net, dii_net, fii_index_futures_cr, json.dumps(fii_options_oi or {}),
            fii_index_options_cr, fii_stock_futures_cr, fii_stock_options_cr,
        ), fetch=False)

    def load_fii_dii_history(self, days=90):
        query = "SELECT * FROM fii_dii_history ORDER BY trade_date DESC LIMIT %s"
        return self.execute_query(query, (days,), fetch="all") or []

    def save_futures_oi_snapshot(self, symbol: str, oi: int, price: float, pattern: str):
        query = """INSERT INTO futures_oi_history (symbol, oi, price, pattern) VALUES (%s, %s, %s, %s)"""
        self.execute_query(query, (symbol, oi, price, pattern), fetch=False)

    def load_futures_oi_history(self, symbol: str, hours: int = 8):
        query = """SELECT symbol, computed_at, oi, price, pattern FROM futures_oi_history
        WHERE symbol = %s AND computed_at >= NOW() - (%s || ' hours')::interval
        ORDER BY computed_at ASC"""
        return self.execute_query(query, (symbol, hours), fetch="all") or []

    def create_watchlist(self, user_id, name):
        query = """INSERT INTO watchlists (user_id, name) VALUES (%s, %s)
        ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id"""
        row = self.execute_query(query, (user_id, name), fetch="one")
        return row.get("id") if row else None

    def list_watchlists(self, user_id):
        query = """SELECT w.id, w.name, w.created_at,
            COALESCE(json_agg(json_build_object(
                'id', i.id, 'symbol', i.symbol, 'strike', i.strike,
                'option_type', i.option_type, 'expiry_date', i.expiry_date,
                'label', i.label, 'added_at', i.added_at
            ) ORDER BY i.added_at) FILTER (WHERE i.id IS NOT NULL), '[]') AS items
        FROM watchlists w
        LEFT JOIN watchlist_items i ON i.watchlist_id = w.id
        WHERE w.user_id = %s
        GROUP BY w.id ORDER BY w.created_at ASC"""
        return self.execute_query(query, (user_id,), fetch="all") or []

    def delete_watchlist(self, user_id, watchlist_id):
        query = "DELETE FROM watchlists WHERE id = %s AND user_id = %s"
        self.execute_query(query, (watchlist_id, user_id), fetch=False)

    def add_watchlist_item(self, user_id, watchlist_id, symbol, strike=None, option_type=None, expiry_date=None, label=None):
        """Inserts only if watchlist_id belongs to user_id — prevents one
        user adding items to another user's watchlist by guessing ids."""
        query = """INSERT INTO watchlist_items (watchlist_id, symbol, strike, option_type, expiry_date, label)
        SELECT %s, %s, %s, %s, %s, %s
        WHERE EXISTS (SELECT 1 FROM watchlists WHERE id = %s AND user_id = %s)
        RETURNING id"""
        row = self.execute_query(
            query, (watchlist_id, symbol, strike, option_type, expiry_date, label, watchlist_id, user_id),
            fetch="one",
        )
        return row.get("id") if row else None

    def remove_watchlist_item(self, user_id, item_id):
        """Deletes only if the item's parent watchlist belongs to user_id —
        prevents one user deleting another user's watchlist item by guessing
        item ids (item ids are not otherwise scoped to a user)."""
        query = """DELETE FROM watchlist_items WHERE id = %s
        AND watchlist_id IN (SELECT id FROM watchlists WHERE user_id = %s)"""
        self.execute_query(query, (item_id, user_id), fetch=False)

    def save_strike_oi_batch(self, rows: list[tuple]):
        """rows: list of (symbol, strike, option_type, oi, oi_change, ltp)."""
        if not rows:
            return
        query = """INSERT INTO strike_oi_history (symbol, strike, option_type, oi, oi_change, ltp)
        VALUES (%s, %s, %s, %s, %s, %s)"""
        self.execute_many(query, rows)

    def load_strike_oi_history(self, symbol: str, strikes: list[int], option_type: str | None = None, hours: int = 8):
        if not strikes:
            return []
        placeholders = ",".join(["%s"] * len(strikes))
        params: list = [symbol, *strikes]
        type_clause = ""
        if option_type in ("CE", "PE"):
            type_clause = "AND option_type = %s"
            params.append(option_type)
        params.append(hours)
        query = f"""SELECT strike, option_type, computed_at, oi, oi_change, ltp
        FROM strike_oi_history
        WHERE symbol = %s AND strike IN ({placeholders}) {type_clause}
        AND computed_at >= NOW() - (%s || ' hours')::interval
        ORDER BY computed_at ASC"""
        return self.execute_query(query, tuple(params), fetch="all") or []

    def get_strategy_templates(self):
        query = "SELECT * FROM strategy_templates ORDER BY category, name"
        return self.execute_query(query, (), fetch="all") or []

    # ===== Retention =====

    #: tables written every cycle with no natural key → pruned by age
    _HISTORY_TABLES = (
        ("strike_oi_history", "computed_at", 30),
        ("gex_history", "computed_at", 30),
        ("flow_history", "computed_at", 30),
        ("vex_dex_history", "computed_at", 30),
        ("eife_history", "computed_at", 30),
        ("expected_move_history", "computed_at", 30),
        ("liquidity_heatmap_history", "computed_at", 30),
        ("market_data", "timestamp", 30),
        ("futures_oi_history", "computed_at", 90),
        ("vol_surface_history", "computed_at", 90),
    )

    def cleanup_history(self, default_days: int | None = None) -> dict:
        """Delete stale rows from the append-only analytics history tables.

        2026-11-02: these tables had no retention at all. Every cycle inserts
        (market hours, two symbols): ~42 strike-OI rows, 8 snapshot rows and 1
        market_data row, i.e. thousands of rows/day forever on a 40 GB box.
        Runs daily from the scheduler; `default_days` overrides per-table days.
        """
        deleted = {}
        for table, col, days in self._HISTORY_TABLES:
            keep = default_days or days
            try:
                self.execute_query(
                    f"DELETE FROM {table} WHERE {col} < NOW() - (%s || ' days')::interval",
                    (keep,), fetch=False,
                )
                deleted[table] = keep
            except Exception as exc:
                logger.debug("[RETENTION] %s skipped: %s", table, exc)
        if deleted:
            logger.info("[RETENTION] pruned %d history tables (kept newest %s days)",
                        len(deleted), default_days or "per-table")
        return deleted

    def seed_strategy_templates(self, templates: list[dict]):
        import json
        query = """INSERT INTO strategy_templates (name, category, legs, description)
        VALUES (%s, %s, %s::jsonb, %s)
        ON CONFLICT (name) DO UPDATE SET category = EXCLUDED.category, legs = EXCLUDED.legs, description = EXCLUDED.description"""
        for t in templates:
            self.execute_query(query, (t["name"], t["category"], json.dumps(t["legs"]), t.get("description", "")), fetch=False)

    def save_user_strategy(self, user_id, symbol, expiry_date, name, legs, max_profit, max_loss, breakeven, margin_required):
        import json
        query = """INSERT INTO user_strategies (user_id, symbol, expiry_date, name, legs, max_profit, max_loss, breakeven, margin_required)
        VALUES (%s, %s, %s, %s, %s::jsonb, %s, %s, %s::jsonb, %s) RETURNING id"""
        row = self.execute_query(query, (
            user_id, symbol, expiry_date, name, json.dumps(legs), max_profit, max_loss,
            json.dumps(breakeven or []), margin_required,
        ), fetch="one")
        return row.get("id") if row else None

    def get_user_strategies(self, user_id, symbol=None):
        if symbol:
            query = "SELECT * FROM user_strategies WHERE user_id = %s AND symbol = %s ORDER BY created_at DESC"
            return self.execute_query(query, (user_id, symbol), fetch="all") or []
        query = "SELECT * FROM user_strategies WHERE user_id = %s ORDER BY created_at DESC"
        return self.execute_query(query, (user_id,), fetch="all") or []

    def delete_user_strategy(self, user_id, strategy_id):
        query = "DELETE FROM user_strategies WHERE id = %s AND user_id = %s"
        self.execute_query(query, (strategy_id, user_id), fetch=False)

    # ===== Cleanup =====

    def close_all_connections(self):
        """Close all connections in pool and reset pool."""
        if self.connection_pool:
            self.connection_pool.closeall()
            self.connection_pool = None
            logger.info("All database connections closed")


# Singleton instance
_db_manager = None
_db_manager_lock = threading.Lock()


def get_db_manager(config_path: str = "config/config.yaml") -> DatabaseManager:
    """Get singleton database manager instance"""
    global _db_manager
    if _db_manager is None:
        with _db_manager_lock:
            if _db_manager is None:
                _db_manager = DatabaseManager(config_path)
    return _db_manager
