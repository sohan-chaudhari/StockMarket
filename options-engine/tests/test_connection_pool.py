"""Connection pool load tests against a real PostgreSQL instance.

These tests use the ``pool_db`` fixture which connects to the
*options_trading_test* database.  No application tables are needed —
the pool tests only run ``SELECT 1`` health checks, acquire/release
connections, and verify timeout / recycling behaviour.

Run:  pytest tests/test_connection_pool.py -x -v
"""

import threading
import time

import pytest

from src.database.db_manager import ManagedConnectionPool, PoolTimeout

# ====================================================================
# ManagedConnectionPool unit tests (no DB needed)
# ====================================================================


def test_pool_timeout_is_raised():
    """PoolTimeout should be a proper Exception subclass."""
    exc = PoolTimeout("test")
    assert isinstance(exc, Exception)
    assert "test" in str(exc)


# ====================================================================
# Integration tests against real PostgreSQL
# ====================================================================


class TestPoolBasics:
    """Verify pool creates connections and acquire/release works."""

    def test_acquire_release(self, pool_db):
        conn = pool_db.connection_pool.getconn()
        assert conn is not None
        # Run a trivial query to confirm the connection is live
        with conn.cursor() as cur:
            cur.execute("SELECT 1 AS ok")
            assert cur.fetchone()[0] == 1
        pool_db.connection_pool.putconn(conn)
        # After release the connection should be back in available pool
        assert pool_db.connection_pool.available_count >= 1
        assert pool_db.connection_pool.in_use_count == 0

    def test_min_connections_created(self, pool_db):
        """At least minconn (1) connections should exist at startup."""
        assert pool_db.connection_pool.total_connections >= 1

    def test_multiple_acquire_release(self, pool_db):
        """Acquire and release several connections in sequence."""
        conns = []
        for _ in range(5):
            conn = pool_db.connection_pool.getconn()
            conns.append(conn)
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
        assert pool_db.connection_pool.in_use_count == 5
        for conn in conns:
            pool_db.connection_pool.putconn(conn)
        assert pool_db.connection_pool.in_use_count == 0

    def test_close_all_connections(self, pool_db):
        """closeall() should drain all connections."""
        pool_db.connection_pool.getconn()
        pool_db.connection_pool.closeall()
        assert pool_db.connection_pool.total_connections == 0
        assert pool_db.connection_pool.available_count == 0
        assert pool_db.connection_pool.in_use_count == 0


class TestConcurrentLoad:
    """Stress the pool with concurrent workers."""

    CONCURRENCY = 8
    ITERATIONS = 50

    def test_concurrent_acquire_release(self, pool_db):
        errors = []
        lock = threading.Lock()
        started_events = []

        def worker(worker_id):
            try:
                for i in range(self.ITERATIONS):
                    conn = pool_db.connection_pool.getconn()
                    with conn.cursor() as cur:
                        cur.execute("SELECT 1")
                    pool_db.connection_pool.putconn(conn)
                with lock:
                    started_events.append(worker_id)
            except Exception as e:
                with lock:
                    errors.append((worker_id, str(e)))

        threads = [
            threading.Thread(target=worker, args=(i,))
            for i in range(self.CONCURRENCY)
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)

        assert not errors, f"Errors during concurrent load: {errors}"
        assert len(started_events) == self.CONCURRENCY

    def test_acquire_time_under_load(self, pool_db):
        """Measure average acquire time under moderate load — should be < 200ms."""
        acquire_times = []

        def worker():
            for _ in range(20):
                start = time.monotonic()
                conn = pool_db.connection_pool.getconn()
                elapsed = time.monotonic() - start
                with conn.cursor() as cur:
                    cur.execute("SELECT 1")
                pool_db.connection_pool.putconn(conn)
                with threading.Lock():
                    acquire_times.append(elapsed)

        threads = [threading.Thread(target=worker) for _ in range(self.CONCURRENCY)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)

        avg_time = sum(acquire_times) / len(acquire_times) if acquire_times else 999
        max_time = max(acquire_times) if acquire_times else 999
        print(
            f"\n  Acquire times: avg={avg_time*1000:.1f}ms, "
            f"max={max_time*1000:.1f}ms "
            f"({len(acquire_times)} samples)"
        )
        assert avg_time < 0.2, f"Avg acquire time too high: {avg_time*1000:.1f}ms"


class TestPoolExhaustion:
    """Verify pool handles exhaustion gracefully (queue + timeout)."""

    def test_exhaustion_raises_timeout(self, pool_db):
        """Exhaust all pool+overflow slots, then one more should raise PoolTimeout."""
        acquired = []
        try:
            # Drain the pool (maxconn=10, overflow=5 -> capacity=15)
            capacity = pool_db.connection_pool._capacity
            for _ in range(capacity):
                conn = pool_db.connection_pool.getconn()
                acquired.append(conn)

            # One more should raise PoolTimeout
            with pytest.raises(PoolTimeout):
                pool_db.connection_pool.getconn()

            # Exhaustion counter should have incremented
            assert pool_db.connection_pool.exhaustion_count >= 1
        finally:
            for conn in acquired:
                pool_db.connection_pool.putconn(conn)

    def test_queue_releases_when_slot_frees(self, pool_db):
        """Thread waiting on exhausted pool should acquire once a slot frees."""
        acquired = []
        try:
            capacity = pool_db.connection_pool._capacity
            for _ in range(capacity):
                conn = pool_db.connection_pool.getconn()
                acquired.append(conn)

            # Start a thread that will try to acquire (and block)
            result = []

            def waiter():
                try:
                    c = pool_db.connection_pool.getconn()
                    result.append(c)
                except Exception as e:
                    result.append(e)

            t = threading.Thread(target=waiter, daemon=True)
            t.start()
            time.sleep(0.2)  # let waiter block

            # Free one slot
            freed = acquired.pop()
            pool_db.connection_pool.putconn(freed)

            t.join(timeout=5)
            assert len(result) == 1
            assert not isinstance(result[0], Exception), f"Waiter got exception: {result[0]}"
            # Cleanup
            pool_db.connection_pool.putconn(result[0])
        finally:
            for conn in acquired:
                pool_db.connection_pool.putconn(conn)


class TestHealthCheck:
    """Verify stale connections are detected and replaced."""

    def test_stale_connection_replaced(self, pool_db):
        """A closed connection returned to the pool should be replaced on next acquire."""
        # Acquire, close externally, return to pool
        conn = pool_db.connection_pool.getconn()
        conn.close()  # simulate network drop / server restart
        pool_db.connection_pool.putconn(conn)

        # Next acquire should get a fresh connection (health check catches stale)
        fresh = pool_db.connection_pool.getconn()
        with fresh.cursor() as cur:
            cur.execute("SELECT 1 AS ok")
            assert cur.fetchone()[0] == 1
        pool_db.connection_pool.putconn(fresh)

        # Health check failure counter should have incremented
        assert pool_db.connection_pool.health_check_failures >= 1

    def test_all_stale_connections_replaced(self, pool_db):
        """When every pooled connection is stale, all get replaced."""
        conns = []
        try:
            for _ in range(5):
                c = pool_db.connection_pool.getconn()
                c.close()
                conns.append(c)

            for c in conns:
                pool_db.connection_pool.putconn(c)

            # All stale — acquire should create fresh ones
            fresh = pool_db.connection_pool.getconn()
            with fresh.cursor() as cur:
                cur.execute("SELECT 1")
            pool_db.connection_pool.putconn(fresh)
            assert pool_db.connection_pool.health_check_failures >= 5
        finally:
            for c in conns:
                try:
                    pool_db.connection_pool.putconn(c, close=True)
                except Exception:
                    pass


class TestPoolRecycle:
    """Verify connection recycling based on age."""

    def test_connections_recycled_after_age(self):
        """Connections older than recycle_seconds should be replaced."""
        pool = ManagedConnectionPool(
            minconn=2,
            maxconn=5,
            max_overflow=0,
            recycle_seconds=0.1,  # 100ms
            acquire_timeout=10,
            host="localhost",
            port=5432,
            database="options_trading_test",
            user="postgres",
            password="22140808",
            connect_timeout=5,
        )
        try:
            created_before = pool.connections_created
            conn = pool.getconn()
            pool.putconn(conn)
            time.sleep(0.2)  # wait for recycle threshold

            conn2 = pool.getconn()
            pool.putconn(conn2)

            # Should have created at least one new connection due to recycling
            assert pool.connections_created > created_before
        finally:
            pool.closeall()


class TestNoLeak:
    """Verify connection count is stable after many acquire/release cycles."""

    CYCLES = 200
    THREADS = 4

    def test_no_leak_after_many_cycles(self, pool_db):
        errors = []

        def worker():
            try:
                for _ in range(self.CYCLES):
                    conn = pool_db.connection_pool.getconn()
                    with conn.cursor() as cur:
                        cur.execute("SELECT 1")
                    pool_db.connection_pool.putconn(conn)
            except Exception as e:
                errors.append(str(e))

        threads = [threading.Thread(target=worker) for _ in range(self.THREADS)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=60)

        assert not errors, f"Errors during leak test: {errors}"
        # Under load the pool scales to match demand (up to maxconn).
        # After all threads finish, every connection should be back in available.
        assert pool_db.connection_pool.in_use_count == 0, (
            f"Connections still in use after all workers finished: "
            f"{pool_db.connection_pool.in_use_count}"
        )
        # Number of connections should not exceed maxconn
        assert pool_db.connection_pool.total_connections <= pool_db.connection_pool.maxconn, (
            f"Pool exceeded maxconn: "
            f"{pool_db.connection_pool.total_connections} > {pool_db.connection_pool.maxconn}"
        )
