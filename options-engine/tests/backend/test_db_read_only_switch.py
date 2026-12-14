"""DB_READ_ONLY=1 makes every pooled connection read-only.

Used when running the engine against a shared database it must not change.
psycopg2's set_session(readonly=True) on a non-autocommit connection is sent
with each BEGIN, so it is safe behind a transaction-pooling PgBouncer.
"""
from unittest.mock import MagicMock, patch

from src.database.db_manager import ManagedConnectionPool


def _pool_with_fake_connect():
    fake_conn = MagicMock()
    with patch("src.database.db_manager.psycopg2.connect", return_value=fake_conn) as connect:
        pool = ManagedConnectionPool(minconn=0, maxconn=1, host="h", port=5432,
                                     database="d", user="u", password="")
        conn = pool._new_connection()
    return conn, connect


def test_read_only_switch_on_sets_every_new_connection_read_only(monkeypatch):
    monkeypatch.setenv("DB_READ_ONLY", "1")
    conn, connect = _pool_with_fake_connect()
    connect.assert_called_once()
    conn.set_session.assert_called_once_with(readonly=True)


def test_read_only_switch_off_by_default(monkeypatch):
    monkeypatch.delenv("DB_READ_ONLY", raising=False)
    conn, _ = _pool_with_fake_connect()
    conn.set_session.assert_not_called()


def test_only_the_exact_value_1_enables_it(monkeypatch):
    monkeypatch.setenv("DB_READ_ONLY", "0")
    conn, _ = _pool_with_fake_connect()
    conn.set_session.assert_not_called()


def test_read_only_connection_is_not_autocommit(monkeypatch):
    """Autocommit would make psycopg2 change the session default instead of each
    BEGIN, which leaks to other clients behind a transaction-pooling PgBouncer."""
    monkeypatch.setenv("DB_READ_ONLY", "1")
    with patch("src.database.db_manager.psycopg2.connect") as connect:
        real_like = MagicMock()
        real_like.autocommit = False
        connect.return_value = real_like
        pool = ManagedConnectionPool(minconn=0, maxconn=1)
        conn = pool._new_connection()
    assert conn.autocommit is False
