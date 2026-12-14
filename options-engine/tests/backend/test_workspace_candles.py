"""INDEX_CANDLES_SOURCE=workspace: index 5m candles (+ ETF volume) from the
platform's `workspace` DB, with older history still from intraday_candles_5m.

No database is used: DatabaseManager is built without a pool and both sources
are fakes.
"""
from datetime import datetime
from unittest.mock import MagicMock, patch

import pandas as pd
import pytest

from src.database import workspace_candles
from src.database.db_manager import DatabaseManager, ManagedConnectionPool
from src.database.workspace_candles import WorkspaceCandleSource

IST = "Asia/Kolkata"


def ts(s):
    return pd.Timestamp(s, tz=IST).to_pydatetime()


def bar(t, close, volume=100):
    return {"time": ts(t), "open": close, "high": close, "low": close, "close": close, "volume": volume}


class FakeSource:
    def __init__(self, rows, earliest, latest=None):
        self.rows, self.earliest, self.latest = rows, earliest, latest
        self.calls = []

    def earliest_time(self, ticker_id):
        return self.earliest

    def latest_time(self, ticker_id):
        return self.latest

    def get_ohlc(self, ticker_id, start, end, limit=None):
        self.calls.append((ticker_id, start, end, limit))
        s, e = DatabaseManager._as_ist(start), DatabaseManager._as_ist(end)
        out = [r for r in self.rows if s <= pd.Timestamp(r["time"]) <= e]
        return out[:limit] if limit is not None else out

    def recent_closes(self, ticker_id, limit):
        return [{"time": r["time"], "close": r["close"]} for r in reversed(self.rows)][:limit]


@pytest.fixture
def dbm(monkeypatch):
    """A DatabaseManager with no pool; the legacy table is a fake DataFrame."""
    monkeypatch.setattr(DatabaseManager, "_workspace_source", None)
    monkeypatch.setattr(DatabaseManager, "_insert_skip_logged", False)
    m = object.__new__(DatabaseManager)
    m.connection_pool = None
    legacy = pd.DataFrame([bar("2026-06-01 09:15", 1.0), bar("2026-06-01 09:20", 2.0),
                           bar("2026-09-16 09:15", 99.0)])  # 09-16 overlaps workspace: must be dropped
    legacy["time"] = pd.to_datetime(legacy["time"])

    def _legacy(ticker_id, start, end, limit=None):
        s, e = DatabaseManager._as_ist(start), DatabaseManager._as_ist(end)
        out = legacy[(legacy["time"] >= s) & (legacy["time"] <= e)].reset_index(drop=True)
        return out.head(limit) if limit is not None else out

    m._legacy_ohlc = MagicMock(side_effect=_legacy)
    m.execute_batch = MagicMock()
    m.execute_query = MagicMock(return_value=[])
    return m


def _use(monkeypatch, source):
    monkeypatch.setenv("INDEX_CANDLES_SOURCE", "workspace")
    monkeypatch.setattr(DatabaseManager, "_workspace_source", source)


WS_ROWS = [bar("2026-09-16 09:15", 10.0, 500), bar("2026-09-16 09:20", 11.0, 600)]


def test_switch_off_keeps_original_behaviour(dbm, monkeypatch):
    monkeypatch.delenv("INDEX_CANDLES_SOURCE", raising=False)
    assert dbm._index_source() is None
    df = dbm.get_optimized_ohlc(1, ts("2026-06-01 00:00"), ts("2026-12-31 00:00"))
    dbm._legacy_ohlc.assert_called_once()
    assert list(df["close"]) == [1.0, 2.0, 99.0]


def test_only_exact_value_enables_it(monkeypatch):
    monkeypatch.setenv("INDEX_CANDLES_SOURCE", "options")
    assert workspace_candles.enabled() is False
    monkeypatch.setenv("INDEX_CANDLES_SOURCE", " Workspace ")
    assert workspace_candles.enabled() is True


def test_range_inside_workspace_reads_only_workspace(dbm, monkeypatch):
    src = FakeSource(WS_ROWS, earliest=ts("2026-09-16 09:15"))
    _use(monkeypatch, src)
    df = dbm.get_optimized_ohlc(1, ts("2026-09-16 09:15"), ts("2026-09-17 00:00"))
    dbm._legacy_ohlc.assert_not_called()
    assert list(df["close"]) == [10.0, 11.0]
    assert list(df["volume"]) == [500, 600]
    assert list(df.columns) == ["time", "open", "high", "low", "close", "volume"]


def test_range_before_workspace_takes_older_bars_from_legacy_without_overlap(dbm, monkeypatch):
    src = FakeSource(WS_ROWS, earliest=ts("2026-09-16 09:15"))
    _use(monkeypatch, src)
    df = dbm.get_optimized_ohlc(1, ts("2026-05-01 00:00"), ts("2026-09-17 00:00"))
    # legacy 09-16 09:15 (close 99) is replaced by the workspace bar (close 10)
    assert list(df["close"]) == [1.0, 2.0, 10.0, 11.0]
    assert df["time"].is_monotonic_increasing
    assert df["time"].duplicated().sum() == 0


def test_limit_applies_to_the_merged_result(dbm, monkeypatch):
    _use(monkeypatch, FakeSource(WS_ROWS, earliest=ts("2026-09-16 09:15")))
    df = dbm.get_optimized_ohlc(1, ts("2026-05-01 00:00"), ts("2026-09-17 00:00"), limit=3)
    assert list(df["close"]) == [1.0, 2.0, 10.0]


def test_naive_bounds_are_read_as_ist(dbm, monkeypatch):
    src = FakeSource(WS_ROWS, earliest=ts("2026-09-16 09:15"))
    _use(monkeypatch, src)
    df = dbm.get_optimized_ohlc(1, datetime(2026, 9, 16, 9, 15), datetime(2026, 9, 16, 9, 15))
    assert list(df["close"]) == [10.0]


def test_no_workspace_bars_falls_back_to_legacy(dbm, monkeypatch):
    _use(monkeypatch, FakeSource([], earliest=None))
    df = dbm.get_optimized_ohlc(1, ts("2026-06-01 00:00"), ts("2026-06-02 00:00"))
    assert list(df["close"]) == [1.0, 2.0]


def test_empty_everywhere_returns_empty_frame(dbm, monkeypatch):
    _use(monkeypatch, FakeSource(WS_ROWS, earliest=ts("2026-09-16 09:15")))
    assert dbm.get_optimized_ohlc(1, ts("2026-12-01 00:00"), ts("2026-12-02 00:00")).empty


def test_insert_is_skipped_when_on(dbm, monkeypatch):
    _use(monkeypatch, FakeSource(WS_ROWS, earliest=ts("2026-09-16 09:15")))
    dbm.insert_optimized_candles(1, [("t", 1, 1, 1, 1, 1, 1)])
    dbm.execute_batch.assert_not_called()


def test_insert_still_writes_when_off(dbm, monkeypatch):
    monkeypatch.delenv("INDEX_CANDLES_SOURCE", raising=False)
    dbm.insert_optimized_candles(1, [("t", 1, 1, 1, 1, 1, 1)])
    dbm.execute_batch.assert_called_once()


def test_gap_check_reports_nothing_when_on(dbm, monkeypatch):
    _use(monkeypatch, FakeSource(WS_ROWS, earliest=ts("2026-09-16 09:15")))
    assert dbm.check_optimized_gaps(1, days=30) == []
    dbm.execute_query.assert_not_called()


def test_latest_time_comes_from_workspace(dbm, monkeypatch):
    _use(monkeypatch, FakeSource(WS_ROWS, earliest=ts("2026-09-16 09:15"), latest=ts("2026-12-14 14:00")))
    assert dbm.get_latest_candle_time(2) == ts("2026-12-14 14:00")
    dbm.execute_query.assert_not_called()


def test_recent_closes_newest_first_from_workspace(dbm, monkeypatch):
    _use(monkeypatch, FakeSource(WS_ROWS, earliest=ts("2026-09-16 09:15")))
    rows = dbm.get_recent_index_closes(1, 5)
    assert [r["close"] for r in rows] == [11.0, 10.0]


# ── WorkspaceCandleSource against a fake pool ───────────────────────────
class FakePool:
    def __init__(self, rows=None, fail=False):
        self.conn = MagicMock()
        cur = self.conn.cursor.return_value.__enter__.return_value
        cur.fetchall.return_value = rows or []
        if fail:
            cur.execute.side_effect = RuntimeError("boom")
        self.cur = cur
        self.returned = []

    def getconn(self):
        return self.conn

    def putconn(self, conn, close=False):
        self.returned.append(close)


def test_source_maps_ticker_ids_to_index_and_etf():
    pool = FakePool(rows=[])
    src = WorkspaceCandleSource(pool=pool)
    src.get_ohlc(2, ts("2026-12-01 09:15"), ts("2026-12-01 15:25"), limit=10)
    sql, params = pool.cur.execute.call_args[0]
    assert params["index"] == "BANKNIFTY" and params["etf"] == "BANKBEES" and params["limit"] == 10
    assert "LIMIT %(limit)s" in sql and "'09:15' AND '15:25'" in sql
    assert pool.conn.rollback.called and pool.returned == [False]


def test_source_rejects_unknown_ticker():
    with pytest.raises(ValueError):
        WorkspaceCandleSource(pool=FakePool()).get_ohlc(3, ts("2026-12-01 09:15"), ts("2026-12-01 15:25"))


def test_source_discards_connection_after_an_error():
    pool = FakePool(fail=True)
    with pytest.raises(RuntimeError):
        WorkspaceCandleSource(pool=pool).latest_time(1)
    assert pool.returned == [True]


def test_source_caches_earliest_time():
    pool = FakePool(rows=[{"time": ts("2026-09-16 09:15")}])
    src = WorkspaceCandleSource(pool=pool)
    assert src.earliest_time(1) == src.earliest_time(1) == ts("2026-09-16 09:15")
    assert pool.cur.execute.call_count == 1


def test_source_needs_a_url(monkeypatch):
    monkeypatch.delenv("WORKSPACE_DATABASE_URL", raising=False)
    with pytest.raises(RuntimeError):
        WorkspaceCandleSource()


def test_workspace_pool_is_always_read_only(monkeypatch):
    monkeypatch.delenv("DB_READ_ONLY", raising=False)
    with patch("src.database.db_manager.psycopg2.connect") as connect:
        pool = ManagedConnectionPool(minconn=0, maxconn=1, read_only=True)
        conn = pool._new_connection()
    conn.set_session.assert_called_once_with(readonly=True)
