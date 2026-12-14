"""Phase 3 — one clock, honest provenance, pinned DB timezone.

Failure → fix mapping:
  * test_age_secs_*            — IST-aware ws_ts vs naive now → ws_age negative (C3)
  * test_provenance_*          — naive assumed IST → age +330 min on a UTC host (C9)
  * test_chain_analytics_*     — "live" was a constant, never the real state (C11)
  * test_db_session_timezone   — daily gates depended on an unpinned GUC (G7)
"""

import inspect
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock

import pytz

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine import chain_state
from scripts.engine.data_cache import DataCache
from src.utils import clock

IST = pytz.timezone("Asia/Kolkata")


class TestClock:
    def test_now_utc_is_aware(self):
        assert clock.now_utc().tzinfo is not None

    def test_age_of_ist_aware_timestamp_is_correct(self):
        # A tick stamped in IST 10 seconds ago must be 10s old, not -5.5h.
        ts = clock.now_ist() - timedelta(seconds=10)
        age = clock.age_secs(ts)
        assert 8 <= age <= 15

    def test_age_of_naive_local_timestamp(self):
        ts = datetime.now() - timedelta(seconds=30)
        age = clock.age_secs(ts)
        assert 28 <= age <= 35

    def test_age_of_iso_string_with_offset(self):
        ts = (clock.now_utc() - timedelta(minutes=2)).isoformat()
        age = clock.age_secs(ts)
        assert 115 <= age <= 130

    def test_age_never_negative_for_future_timestamp(self):
        assert clock.age_secs(clock.now_utc() + timedelta(seconds=30)) == 0.0

    def test_to_utc_naive_uses_host_local(self):
        naive = datetime(2026, 11, 2, 12, 0, 0)
        out = clock.to_utc(naive)
        assert out.tzinfo is not None
        # Host-local interpretation keeps the same instant regardless of tz.
        assert abs((out - naive.astimezone(timezone.utc)).total_seconds()) < 1

    def test_iso_utc_format(self):
        assert clock.iso_utc(datetime(2026, 11, 2, 12, 0, tzinfo=timezone.utc)).endswith("Z")


class TestPaperEngineFreshness:
    def _sc(self, ws_age_secs, chain_age_secs=None):
        sc = DataCache().symbols["NIFTY"]
        sc.greeks_chain = [{"strikePrice": 23000, "optionType": "CE", "ltp": 100.0}]
        if ws_age_secs is not None:
            sc.greeks_chain[0]["websocket_ts"] = clock.now_ist() - timedelta(seconds=ws_age_secs)
        if chain_age_secs is not None:
            sc.last_fetch_time["greeks"] = datetime.now() - timedelta(seconds=chain_age_secs)
        return sc

    def _call(self, sc):
        from scripts.server import engine_state, paper_trading_engine as eng

        cache = MagicMock()
        cache.symbols = {"NIFTY": sc}
        cache.lock = __import__("threading").RLock()
        old = getattr(engine_state, "cache", None)
        engine_state.cache = cache
        try:
            return eng._get_live_ltp_freshness("NIFTY", 23000, "CE")
        finally:
            engine_state.cache = old

    def test_fresh_ws_tick_is_ws_fresh(self):
        out = self._call(self._sc(ws_age_secs=10, chain_age_secs=200))
        assert out["is_ws_fresh"] is True
        assert out["ws_age_secs"] < 30
        assert out["is_stale"] is False

    def test_old_ws_tick_is_not_fresh(self):
        out = self._call(self._sc(ws_age_secs=3600, chain_age_secs=200))
        assert out["is_ws_fresh"] is False
        assert out["ws_age_secs"] > 3000
        assert out["is_stale"] is True

    def test_expired_chain_state_is_exposed(self):
        sc = self._sc(ws_age_secs=10, chain_age_secs=10)
        sc.chain_state = "EXPIRED"
        assert self._call(sc)["chain_state"] == "EXPIRED"


class TestProvenance:
    def _payload(self):
        return {"symbol": "NIFTY", "rows": [{"strike": 23000}]}

    def test_fresh_chain_is_not_stale(self):
        from scripts.server.routes_analytics import _build_provenance

        sc = DataCache().symbols["NIFTY"]
        sc.greeks_chain = [{"strikePrice": 23000}]
        sc.chain_fetched_at = datetime.now() - timedelta(seconds=10)
        sc.chain_state = "LIVE"
        prov = _build_provenance(self._payload(), sc, True)
        assert 0 <= prov["age_secs"] <= 20
        assert prov["stale"] is False
        assert prov["state"] == "LIVE"
        assert prov["as_of"].endswith("Z")

    def test_utc_host_does_not_inflate_age(self):
        from scripts.server.routes_analytics import _build_provenance

        sc = DataCache().symbols["NIFTY"]
        sc.greeks_chain = [{"strikePrice": 23000}]
        # naive host-local timestamp (what the engine actually writes)
        sc.chain_fetched_at = datetime.now() - timedelta(seconds=60)
        prov = _build_provenance(self._payload(), sc, True)
        assert prov["age_secs"] <= 70, "age must not gain a +5:30 offset"

    def test_old_chain_is_stale(self):
        from scripts.server.routes_analytics import _build_provenance

        sc = DataCache().symbols["NIFTY"]
        sc.greeks_chain = [{"strikePrice": 23000}]
        sc.chain_fetched_at = datetime.now() - timedelta(minutes=10)
        prov = _build_provenance(self._payload(), sc, True)
        assert prov["stale"] is True
        assert 590 <= prov["age_secs"] <= 620

    def test_missing_reason_for_empty_payload(self):
        from scripts.server.routes_analytics import _build_provenance

        sc = DataCache().symbols["NIFTY"]
        prov = _build_provenance({"symbol": "NIFTY", "rows": []}, sc, True)
        assert prov["missing_reason"] == "no_data"

    def test_cold_cache(self):
        from scripts.server.routes_analytics import _build_provenance

        prov = _build_provenance({"symbol": "NIFTY"}, None, False)
        assert prov["missing_reason"] == "cold_cache"
        assert prov["age_secs"] is None


class TestChainAnalyticsFreshness:
    def test_endpoint_reports_chain_state_not_literal_live(self):
        import scripts.server.routes_analytics as ra

        src = inspect.getsource(ra.get_chain_analytics)
        assert 'freshness = "live"' not in src
        assert "chain_state" in src


class TestDbSessionTimezone:
    def test_pool_connect_kwargs_pin_timezone(self):
        """The day-boundary queries compare AT TIME ZONE 'Asia/Kolkata' with
        naive TIMESTAMP columns, so the session GUC must be pinned."""
        import scripts.engine.data_cache  # noqa: F401  (import sanity)
        src = inspect.getsource(__import__(
            "src.database.db_manager", fromlist=["DatabaseManager"]
        ).DatabaseManager._initialize_pool)
        assert "timezone" in src
        assert "DB_TIMEZONE" in src
