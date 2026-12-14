"""Phase 1 — market-data ingest integrity.

These tests encode the 2026-11-02 root cause: the engine kept a stale
SmartConnect handle and a stale JWT, so every candle/greeks call failed with
AG8001 "Invalid Token" and the option chain was silently preserved forever.

Failure → fix mapping:
  * test_engine_*            — the two frozen handles (A1/A2)
  * test_greeks_fetcher_*    — failure classification, incl. HTTP-200 Invalid Token (A3/A6)
  * test_chain_state_*       — TTL/expiry state machine, self-heal (A4/A5/A9)
  * test_carry_forward_*     — missing batch tokens no longer become 0 (C6)
  * test_ws_ts_*             — REST no longer fabricates websocket_ts (C2)
  * test_focused_*           — WS subscription follows the ATM (C5)
  * test_scrip_master_*      — downloaded file is re-parsed in-process (A7)
"""

import sys
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine import chain_state
from scripts.engine.data_cache import DataCache

FUTURE_EXPIRY = "30JUN2027"
PAST_EXPIRY = "01JAN2020"


# ── helpers ───────────────────────────────────────────────────────────


class _FakeClient:
    """Minimal stand-in for AngelOneClient (only what the properties touch)."""

    def __init__(self):
        self.smart_api = object()
        self.auth_token = "JWT-1"
        self._relogins = 0

    def get_api(self):
        return self.smart_api

    def get_auth_token(self):
        return self.auth_token

    def login(self):
        self._relogins += 1
        self.smart_api = object()
        self.auth_token = f"JWT-{self._relogins + 1}"
        return True


def _make_engine():
    from scripts.engine.signal_engine import SignalEngine

    engine = object.__new__(SignalEngine)
    engine.api_client = _FakeClient()
    engine._api_override = None
    engine._auth_token_override = None
    return engine


def _make_worker(chain_result, batch_result=None, prev_chain=None, spot=23000.0):
    from scripts.engine.data_worker import DataWorker

    cache = DataCache()
    engine = MagicMock()
    engine.api_client = MagicMock()
    engine.api_client.get_token_for_option.side_effect = (
        lambda symbol, expiry, strike, opt: f"T{int(float(strike))}"
    )
    engine.api_client.get_batch_market_data.return_value = batch_result or {}
    engine.get_option_greeks.return_value = chain_result
    engine.last_greeks_reason = "ok" if chain_result else "transport_error"
    engine.db = MagicMock()
    engine.db.load_greeks_cache.return_value = None
    engine.supported_indices = {"NIFTY": "99926000", "BANKNIFTY": "99926009"}
    engine.ticker_map = {"NIFTY": 1, "BANKNIFTY": 2}
    engine.volume_proxies = {}

    with patch("scripts.engine.data_worker._is_market_hours", return_value=False):
        worker = DataWorker(engine, cache)

    sc = cache.symbols["NIFTY"]
    sc.spot_ltp = spot
    if prev_chain:
        sc.greeks_chain = prev_chain
        sc.chain_fetched_at = datetime.now()
    return worker, engine, sc


def _entry(strike=23000, opt="CE", expiry=FUTURE_EXPIRY, ltp=None, oi=None):
    d = {"strikePrice": strike, "optionType": opt, "expiry": expiry, "token": f"T{int(strike)}"}
    if ltp is not None:
        d["ltp"] = ltp
    if oi is not None:
        d["oi"] = oi
    return d


# ══════════════════════════════════════════════════════════════════════
# A1/A2 — live handle + token are never cached
# ══════════════════════════════════════════════════════════════════════


class TestEngineLiveSession:
    def test_constructor_completes_and_builds_core_state(self):
        """Regression guard: a bad edit once absorbed the rest of __init__ into
        a property setter, so the engine constructed 'successfully' with no
        cache/worker/generator. Assert the core attributes exist."""
        from unittest.mock import MagicMock, patch

        import scripts.engine.signal_engine as se

        with patch.object(se.SignalEngine, "_startup_backfill", lambda *a, **k: None), \
             patch.object(se.SignalEngine, "_compute_or_load_global_smc", lambda *a, **k: None), \
             patch("scripts.engine.signal_engine.get_db_manager", lambda *a, **k: MagicMock()), \
             patch("src.api.angelone_client.get_angel_client", lambda *a, **k: MagicMock()), \
             patch("src.data.nse_fetcher.get_nse_fetcher", lambda *a, **k: MagicMock()), \
             patch("src.utils.telegram_notifier.TelegramNotifier", lambda *a, **k: MagicMock()):
            engine = se.SignalEngine()

        for attr in ("cache", "worker", "supported_indices", "generator",
                     "ticker_map", "auth_token", "api"):
            assert hasattr(engine, attr), f"SignalEngine missing {attr} after __init__"
        assert engine.cache is not None and engine.worker is not None

    def test_api_property_tracks_relogin(self):
        engine = _make_engine()
        first = engine.api
        engine.api_client.login()
        second = engine.api
        assert first is not second, "engine.api must follow the client's current SmartConnect"

    def test_auth_token_property_tracks_relogin(self):
        engine = _make_engine()
        assert engine.auth_token == "JWT-1"
        engine.api_client.login()
        assert engine.auth_token == "JWT-2", "engine.auth_token must follow the client's JWT"

    def test_properties_tolerate_missing_client(self):
        engine = _make_engine()
        engine.api_client = None
        assert engine.api is None
        assert engine.auth_token is None


# ══════════════════════════════════════════════════════════════════════
# A3/A6 — greeks fetch classifies its failures
# ══════════════════════════════════════════════════════════════════════


def _resp(status_code=200, body=None, text=""):
    r = MagicMock()
    r.status_code = status_code
    r.json.return_value = body or {}
    r.text = text
    return r


class TestGreeksFetcherClassification:
    def _call(self, response):
        from scripts.engine.greeks_fetcher import fetch_option_greeks_ex

        client = MagicMock()
        client.get_active_expiries.return_value = [FUTURE_EXPIRY]
        cache = MagicMock()
        cache.is_cooling.return_value = False
        with patch("requests.post", return_value=response):
            return fetch_option_greeks_ex(client, "jwt", {"api_key": "k"}, "NIFTY", cache)

    def test_http200_invalid_token_is_auth_failed(self):
        contracts, reason = self._call(_resp(200, {"status": None, "message": "Invalid Token"}))
        assert contracts is None
        assert reason == "auth_failed"

    def test_http200_with_data_is_ok(self):
        payload = [_entry(ltp=100)]
        contracts, reason = self._call(_resp(200, {"status": True, "data": payload}))
        assert reason == "ok"
        assert contracts == payload

    def test_http200_without_data_is_empty(self):
        contracts, reason = self._call(_resp(200, {"status": False, "message": "no data"}))
        assert contracts == []
        assert reason == "empty"

    def test_http401_is_auth_failed(self):
        contracts, reason = self._call(_resp(401, text="unauthorized"))
        assert contracts is None
        assert reason == "auth_failed"

    def test_http403_is_forbidden(self):
        contracts, reason = self._call(_resp(403, text="limited"))
        assert contracts is None
        assert reason == "forbidden"

    def test_http429_is_rate_limited(self):
        contracts, reason = self._call(_resp(429))
        assert contracts is None
        assert reason == "rate_limited"

    def test_wrapper_keeps_legacy_contract(self):
        from scripts.engine.greeks_fetcher import fetch_option_greeks

        client = MagicMock()
        client.get_active_expiries.return_value = [FUTURE_EXPIRY]
        cache = MagicMock()
        cache.is_cooling.return_value = False
        with patch("requests.post", return_value=_resp(403, text="limited")):
            assert fetch_option_greeks(client, "jwt", {"api_key": "k"}, "NIFTY", cache) is None


# ══════════════════════════════════════════════════════════════════════
# A4/A5/A9 — chain freshness state machine
# ══════════════════════════════════════════════════════════════════════


class TestChainStateMachine:
    def _sc(self, age_secs, expiry=FUTURE_EXPIRY, chain=None):
        sc = DataCache().symbols["NIFTY"]
        sc.greeks_chain = chain if chain is not None else [_entry()]
        sc.chain_expiry = expiry
        sc.chain_fetched_at = datetime.now() - timedelta(seconds=age_secs)
        return sc

    def test_fresh_chain_is_live(self):
        assert chain_state.compute_state(self._sc(10), market_open=True) == "LIVE"

    def test_chain_older_than_degraded_is_degraded(self):
        sc = self._sc(chain_state.CHAIN_DEGRADED_SECS + 5)
        assert chain_state.compute_state(sc, market_open=True) == "DEGRADED"

    def test_chain_older_than_frozen_is_frozen(self):
        sc = self._sc(chain_state.CHAIN_FROZEN_SECS + 5)
        assert chain_state.compute_state(sc, market_open=True) == "FROZEN"

    def test_old_chain_outside_market_hours_is_closed_not_frozen(self):
        sc = self._sc(10 * 3600)
        assert chain_state.compute_state(sc, market_open=False) == "CLOSED"

    def test_past_expiry_is_expired(self):
        sc = self._sc(10, expiry=PAST_EXPIRY)
        assert chain_state.compute_state(sc, market_open=True) == "EXPIRED"

    def test_no_chain_is_unknown(self):
        sc = self._sc(10, chain=[])
        assert chain_state.compute_state(sc, market_open=True) == "UNKNOWN"

    def test_apply_state_sets_greeks_status(self):
        sc = self._sc(chain_state.CHAIN_FROZEN_SECS + 5)
        chain_state.apply_state(sc, "FROZEN", "test")
        assert sc.greeks_status == "STALE"

    def test_record_success_recovers(self):
        sc = self._sc(chain_state.CHAIN_FROZEN_SECS + 5)
        chain_state.apply_state(sc, "FROZEN", "x")
        old, new = chain_state.record_success(
            sc, datetime.now(), FUTURE_EXPIRY, market_open=True,
        )
        assert (old, new) == ("FROZEN", "LIVE")
        assert sc.chain_failures == 0

    def test_is_tradable(self):
        sc = self._sc(10)
        chain_state.apply_state(sc, "LIVE")
        assert chain_state.is_tradable(sc) is True
        chain_state.apply_state(sc, "FROZEN")
        assert chain_state.is_tradable(sc) is False

    def test_parse_expiry_formats(self):
        assert chain_state.parse_chain_expiry("03NOV2026") == date(2026, 11, 3)
        assert chain_state.parse_chain_expiry("03NOV26") == date(2026, 11, 3)
        assert chain_state.parse_chain_expiry("2026-11-03") == date(2026, 11, 3)
        assert chain_state.parse_chain_expiry("03-NOV-2026") == date(2026, 11, 3)
        assert chain_state.parse_chain_expiry("garbage") is None


# ══════════════════════════════════════════════════════════════════════
# _fetch_greeks integration
# ══════════════════════════════════════════════════════════════════════


class TestFetchGreeksStateIntegration:
    def test_failure_freezes_an_old_chain(self):
        worker, engine, sc = _make_worker(
            None, prev_chain=[_entry(ltp=100)]
        )
        sc.chain_fetched_at = datetime.now() - timedelta(seconds=chain_state.CHAIN_FROZEN_SECS + 60)
        engine.get_option_greeks.return_value = None
        engine.last_greeks_reason = "transport_error"
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        assert sc.chain_state == "FROZEN"
        assert len(sc.greeks_chain) == 1  # chain preserved, but marked

    def test_success_marks_live_and_records_expiry(self):
        worker, engine, sc = _make_worker([_entry(ltp=110)], batch_result={})
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        assert sc.chain_state == "LIVE"
        assert sc.chain_expiry == FUTURE_EXPIRY
        assert sc.last_fetch_time["greeks"] is not None

    def test_expired_chain_is_marked_expired(self):
        worker, engine, sc = _make_worker([_entry(ltp=110, expiry=PAST_EXPIRY)])
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        assert sc.chain_state == "EXPIRED"

    def test_auth_failure_triggers_one_relogin_retry(self):
        worker, engine, sc = _make_worker([_entry(ltp=110)])
        engine.get_option_greeks.side_effect = [
            None,                      # first attempt: auth failed
            [_entry(ltp=111)],         # retry after re-login
        ]
        engine.last_greeks_reason = "auth_failed"
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        assert engine.api_client.login.call_count == 1
        assert sc.greeks_chain[0]["ltp"] == 111
        assert sc.chain_state == "LIVE"


class TestCarryForward:
    def test_missing_batch_token_keeps_previous_price(self):
        prev = [_entry(ltp=100, oi=5000)]
        prev[0]["batch_ts"] = datetime.now()
        worker, engine, sc = _make_worker([_entry()], batch_result={}, prev_chain=prev)
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        item = sc.greeks_chain[0]
        assert item["ltp"] == 100
        assert item["ltp_source"] == "CARRY_FORWARD"
        assert item["oi"] == 5000

    def test_stale_previous_price_is_not_carried(self):
        prev = [_entry(ltp=100)]
        prev[0]["batch_ts"] = datetime.now() - timedelta(
            seconds=chain_state.CHAIN_CARRY_FORWARD_SECS + 60
        )
        worker, engine, sc = _make_worker([_entry()], batch_result={}, prev_chain=prev)
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        item = sc.greeks_chain[0]
        assert item.get("ltp") is None
        assert item["ltp_source"] == "MISSING"

    def test_batch_price_wins_over_carry(self):
        prev = [_entry(ltp=100)]
        prev[0]["batch_ts"] = datetime.now()
        worker, engine, sc = _make_worker(
            [_entry()], batch_result={"T23000": {"ltp": 120.5, "oi": 900, "oi_change": 10,
                                             "volume": 5, "bid": 120, "ask": 121}},
            prev_chain=prev,
        )
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        item = sc.greeks_chain[0]
        assert item["ltp"] == 120.5
        assert item["ltp_source"] == "BATCH"


class TestWebsocketTimestampHonesty:
    def test_rest_fetch_does_not_stamp_websocket_ts(self):
        worker, engine, sc = _make_worker([_entry(ltp=110)], batch_result={})
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        assert "websocket_ts" not in sc.greeks_chain[0]

    def test_real_ws_tick_is_preserved_across_rest_rebuild(self):
        prev = [_entry(ltp=100)]
        prev[0]["websocket_ts"] = datetime.now()  # a real tick, just now
        worker, engine, sc = _make_worker([_entry(ltp=110)], batch_result={}, prev_chain=prev)
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        assert "websocket_ts" in sc.greeks_chain[0]


class TestFocusedToken:
    def test_focused_token_moves_to_new_atm(self):
        worker, engine, sc = _make_worker(
            [{"strikePrice": 23000, "optionType": "CE", "expiry": FUTURE_EXPIRY,
              "token": "T1", "ltp": 100},
             {"strikePrice": 23500, "optionType": "CE", "expiry": FUTURE_EXPIRY,
              "token": "T2", "ltp": 60}],
            batch_result={}, spot=23500.0,
        )
        sc.focused_token = "T23000"
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        assert sc.focused_token == "T23500"
        engine.api_client.subscribe_tokens.assert_called()


class TestOptionFeedSubscription:
    """2026-11-03 Phase 2: the WHOLE near-month chain streams, not just ATM ±7."""

    def _chain(self, centre, n=20):
        out = []
        for k in range(centre - n * 50, centre + (n + 1) * 50, 50):
            for opt in ("CE", "PE"):
                out.append({"strikePrice": k, "optionType": opt,
                            "expiry": FUTURE_EXPIRY, "token": f"T{k}{opt}", "ltp": 100})
        return out

    def _worker(self, centre, spot):
        worker, engine, sc = _make_worker(self._chain(centre), batch_result={}, spot=spot)
        # token lookup must distinguish CE from PE for this test
        engine.api_client.get_token_for_option.side_effect = (
            lambda symbol, expiry, strike, opt: f"T{int(float(strike))}{opt}"
        )
        return worker, engine, sc

    def _subscribed_tokens(self, engine):
        tokens = set()
        for call in engine.api_client.subscribe_tokens.call_args_list:
            args = call[0]
            if len(args) >= 1 and isinstance(args[0], (list, tuple)):
                tokens.update(args[0])
        return tokens

    def test_whole_chain_is_subscribed(self):
        worker, engine, sc = self._worker(23400, 23400.0)
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        assert len(worker._option_tokens["NIFTY"]) == 82  # 41 strikes × CE+PE
        subscribed = self._subscribed_tokens(engine)
        assert "T23400CE" in subscribed and "T24400PE" in subscribed
        assert "T22400CE" in subscribed  # far OTM is streaming too
        # 2026-11-03 (I22): the whole chain (≤300 tokens) is on SnapQuote so
        # ITM/OTM premiums move every second instead of only when they trade.
        assert worker._option_modes["NIFTY"]["T23400CE"] == 3
        assert worker._option_modes["NIFTY"]["T22400CE"] == 3

    def test_spot_move_rebalances_modes_without_resubscribing_the_chain(self):
        worker, engine, sc = self._worker(23400, 23400.0)
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        before_tokens = set(worker._option_tokens.get("NIFTY", set()))

        sc.spot_ltp = 23700.0
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")

        # Same contracts re-moded; the only additions allowed are the ones the
        # 2026-11-03 chain-fill adds because they entered the near-ATM band and
        # the broker omitted them from that fetch.
        assert before_tokens <= worker._option_tokens.get("NIFTY", set())
        added = worker._option_tokens.get("NIFTY", set()) - before_tokens
        assert len(added) <= 4, added
        assert worker._option_modes["NIFTY"]["T24000CE"] == 3     # newly inside the band
        assert worker._option_modes["NIFTY"]["T23100CE"] == 3     # whole chain is SnapQuote now
        assert worker._option_modes["NIFTY"]["T23700CE"] == 3

    def test_mode3_tick_updates_oi_and_depth(self):
        worker, engine, sc = self._worker(23400, 23400.0)
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        entry = sc.chain_by_key[(23400, "CE")]
        worker._on_tick({
            "token": entry["token"],
            "last_traded_price": 12345,          # paise → ₹123.45
            "oi": "120000.00",
            "depth": {"buy": [{"price": 123.0}], "sell": [{"price": 123.5}]},
        })
        assert entry["ltp"] == pytest.approx(123.45)
        assert entry["oi"] == 120000
        assert entry["oi_source"] == "WS"
        assert entry["bid"] == pytest.approx(123.0)
        assert entry["ask"] == pytest.approx(123.5)

    def test_tick_without_bid_does_not_fabricate_a_spread(self):
        worker, engine, sc = self._worker(23400, 23400.0)
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        entry = sc.chain_by_key[(23400, "CE")]
        entry.pop("bid", None)
        entry.pop("ask", None)
        worker._on_tick({"token": entry["token"], "last_traded_price": 12000})
        assert "bid" not in entry and "ask" not in entry

    def test_does_not_crash_without_subscribe_support(self):
        worker, engine, sc = self._worker(23400, 23400.0)

        class _NoSub:
            def get_token_for_option(self, *a, **k):
                return None

            def get_batch_market_data(self, *a, **k):
                return {}

        engine.api_client = _NoSub()
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            worker._fetch_greeks("NIFTY")
        assert sc.greeks_chain  # still processed fine


# ══════════════════════════════════════════════════════════════════════
# Startup restore + scrip master
# ══════════════════════════════════════════════════════════════════════


class TestStartupRestore:
    def test_old_persisted_chain_is_frozen_at_startup(self):
        from scripts.engine.data_worker import DataWorker

        cache = DataCache()
        engine = MagicMock()
        engine.db = MagicMock()
        engine.db.load_greeks_cache.return_value = {
            "chain_data": [_entry(ltp=100)],
            "last_close": 23456.0,
            "cached_at": datetime.now() - timedelta(hours=3),
        }
        engine.db.load_eife_rolling_state.return_value = None
        engine.supported_indices = {"NIFTY": "99926000"}
        engine.ticker_map = {"NIFTY": 1}
        with patch("scripts.engine.data_worker._is_market_hours", return_value=True):
            DataWorker(engine, cache)
        sc = cache.symbols["NIFTY"]
        assert sc.chain_state == "FROZEN"
        assert sc.last_fetch_time["greeks"] is not None


class TestScripMasterReload:
    def test_download_reparses_in_memory_frame(self, tmp_path, monkeypatch):
        import json

        from src.utils import scrip_master as sm_mod

        master = object.__new__(sm_mod.ScripMaster)
        master.df = None
        master._load_lock = __import__("threading").RLock()
        master._last_download_ok = False
        cache_file = tmp_path / "instruments.json"
        monkeypatch.setattr(sm_mod.ScripMaster, "CACHE_FILE", str(cache_file))
        monkeypatch.setattr(sm_mod.ScripMaster, "CACHE_DIR", str(tmp_path))

        rows = [{
            "token": "111", "symbol": "NIFTY30JUN202723000CE", "name": "NIFTY",
            "expiry": "30JUN2027", "strike": "2300000", "lotsize": "65",
            "instrumenttype": "OPTIDX", "exch_seg": "NFO",
        }]
        resp = MagicMock()
        resp.status_code = 200
        resp.text = json.dumps(rows)

        with patch("requests.get", return_value=resp):
            assert master.download_instruments() is True

        assert master.df is not None and len(master.df) == 1
        assert master.get_active_expiries("NIFTY") == ["30JUN2027"]

