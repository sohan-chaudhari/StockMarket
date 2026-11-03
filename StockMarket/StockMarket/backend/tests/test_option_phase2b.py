"""Phase 2B — equity/option isolation, feature flags, mock chain and analytics.

Covers the 14 mandatory proofs:

    1  option ticks never enter equity candles
    2  option ticks never appear in equity market movers
    3  option ticks never appear in equity live-price responses
    4  daily equity reconciliation ignores option contracts
    5  equity retention does not compress/delete option candles
    6  backfill never classifies a registered option as a dead equity symbol
    7  ordinary equity retention/backfill still work
    8  OPTIONS_ENABLED defaults to disabled
    9  disabled option APIs reject access
   10  mock responses are always labelled mock
   11  live mode fails closed without authorisation
   12  the chain cache is bounded and respects its TTL
   13  analytics handle missing/invalid fields safely
   14  NFO resolution does not affect NSE/BSE equity resolution
"""
import ast
import asyncio
import json
import os
import tempfile
import time
import unittest
from datetime import date, timedelta

import pytest

# FastAPI is needed only by the router-level tests below.
try:
    from fastapi import FastAPI
    from fastapi.responses import JSONResponse
    from fastapi.testclient import TestClient
    from slowapi.errors import RateLimitExceeded
    from routers.option_chain_router import router as option_router
    from rate_limiter import limiter
    _HAVE_API = True
except Exception:                                    # pragma: no cover - sandbox
    _HAVE_API = False

import backfill_jobs as bj
import instrument_class as ic
import option_chain_service as svc
import option_instruments as oi

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AS_OF = date(2026, 11, 1)
M = ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC")


def _row(underlying, expiry, strike, option_type="CE", token="1"):
    return {
        "token": token,
        "symbol": "%s%02d%s%02d%d%s" % (underlying, expiry.day, M[expiry.month - 1],
                                        expiry.year % 100, strike, option_type),
        "name": underlying,
        "expiry": "%02d%s%04d" % (expiry.day, M[expiry.month - 1], expiry.year),
        "strike": "%d.000000" % (strike * 100),
        "lotsize": "65" if underlying == "NIFTY" else "30",
        "instrumenttype": "OPTIDX",
        "exch_seg": "NFO",
    }


def _fixture_rows():
    rows = []
    for strike in (24000, 24100, 24200):
        for t in ("CE", "PE"):
            rows.append(_row("NIFTY", date(2026, 12, 29), strike, t,
                             token="%d%s" % (strike, "9" if t == "PE" else "1")))
    for t in ("CE", "PE"):
        rows.append(_row("BANKNIFTY", date(2026, 12, 29), 54000, t,
                         token="54000%s" % ("9" if t == "PE" else "1")))
    return rows


@pytest.fixture()
def master_file(tmp_path):
    path = tmp_path / "instruments_cache.json"
    path.write_text(json.dumps(_fixture_rows()), encoding="utf-8")
    oi._reset_cache()
    ic.reset_cache()
    return str(path)


def _source(rel):
    with open(os.path.join(BACKEND_DIR, rel), encoding="utf-8") as fh:
        return fh.read()


# ==========================================================================
# Classification (the mechanism all four isolation paths depend on)
# ==========================================================================


class TestInstrumentClassification(unittest.TestCase):
    def test_equities_are_never_classified_as_derivatives(self):
        equities = ["RELIANCE", "TCS", "SBIN", "INFY", "NIFTY", "SENSEX", "BANKNIFTY",
                    "MIDCAP", "SMALLCAP", "HDFCBANK", "BAJAJ-AUTO", "M&M", "ITC",
                    "NIFTY50", "NIFTY_IT", "^NSEI", "RELIANCE.NS"]
        for ticker in equities:
            self.assertFalse(ic.is_derivative(ticker),
                             "%s must stay an equity instrument" % ticker)
            self.assertEqual(ic.classify(ticker), "equity")

    def test_derivative_shaped_symbols_are_classified_as_derivatives(self):
        for ticker in ("NIFTY29DEC2630000PE", "NIFTY24NOV2624000CE",
                       "BANKNIFTY26NOV2654000PE", "NIFTY30NOV26FUT",
                       "RELIANCE25NOV262800CE"):
            self.assertTrue(ic.is_derivative(ticker), ticker)

    def test_blank_and_non_string_inputs_are_safe(self):
        for value in ("", None, 123, "   ", []):
            self.assertFalse(ic.is_derivative(value))

    def test_cache_is_bounded_and_resettable(self):
        ic.reset_cache()
        for i in range(50):
            ic.is_derivative("NIFTY%02dNOV2624000CE" % (i % 28 + 1))
        info = ic.cache_info()
        self.assertLessEqual(info["entries"], info["max_entries"])
        ic.reset_cache()
        self.assertEqual(ic.cache_info()["entries"], 0)


# ==========================================================================
# 1-7  Contamination paths
# ==========================================================================


class TestContaminationPathsAreGuarded(unittest.TestCase):
    """Structural proof that every boundary consults the classifier.

    The four paths live inside large, DB-coupled functions; asserting the guard
    is present in the *right* function (via AST) is stronger than a text search
    and keeps the test independent of FastAPI/DB availability.
    """

    def _func_source(self, rel, name):
        tree = ast.parse(_source(rel))
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == name:
                return ast.get_source_segment(_source(rel), node) or ""
        self.fail("function %s not found in %s" % (name, rel))

    def test_path_1_on_angel_tick_gates_derivatives(self):
        body = self._func_source("main.py", "_on_angel_tick")
        self.assertIn("instrument_class.is_derivative", body,
                      "C1a: the WS tick must not feed a derivative into the aggregator")

    def test_path_1_poller_bridge_gates_derivatives(self):
        body = self._func_source("main.py", "_poller_aggregator_bridge")
        self.assertIn("instrument_class.is_derivative", body, "C1b: bridge gate missing")

    def test_path_2_price_map_gates_derivatives(self):
        body = self._func_source("main.py", "_get_all_market_prices")
        self.assertIn("instrument_class.is_derivative", body,
                      "C2a: derivatives must not enter the equity price map")

    def test_path_2_batch_live_prices_gates_derivatives(self):
        body = self._func_source("main.py", "fetch_batch_live_data")
        self.assertIn("instrument_class.is_derivative", body,
                      "C2b: /api/live-prices must exclude option contracts")

    def test_path_3_quote_reconcile_gates_derivatives(self):
        body = self._func_source("main.py", "_reconcile_daily_from_quote")
        self.assertIn("instrument_class.is_derivative", body,
                      "C3a: no equity 1D row may be derived from an option tick")

    def test_path_3_5m_reconcile_binds_an_exclusion(self):
        body = self._func_source("main.py", "_reconcile_daily_from_5m")
        self.assertIn("instrument_class.is_derivative", body,
                      "C3b: exclusion list must come from the classifier")
        self.assertIn(":excluded", body, "C3b: SQL must exclude the derivative list")

    def test_path_4_retention_skips_derivatives(self):
        # The per-ticker loop lives in _downgrade (called by run_cycle).
        body = self._func_source("retention_service.py", "_downgrade")
        self.assertIn("instrument_class.is_derivative", body,
                      "C4a: the equity retention pyramid must skip contracts")
        self.assertIn("last_ticker = ticker", body,
                      "C4a: the cursor must still advance past skipped contracts")

    def test_path_4_backfill_exempts_derivatives(self):
        body = self._func_source("backfill_jobs.py", "_is_dead_symbol")
        self.assertIn("instrument_class.is_derivative", body,
                      "C4b: a registered contract must not be retired as dead")


class _StubDB:
    """Minimal db.execute() stand-in for _is_dead_symbol."""

    def __init__(self, tickers):
        self._tickers = tickers

    def execute(self, *args, **kwargs):
        rows = [(t,) for t in self._tickers]

        class _Result:
            def fetchall(self_inner):
                return rows

        return _Result()


class TestBackfillClassification(unittest.TestCase):
    """Proof 6 and 7: contracts are not dead symbols; equities still classify."""

    def setUp(self):
        bj._KNOWN_TICKERS_CACHE["set"] = frozenset()
        bj._KNOWN_TICKERS_CACHE["ts"] = 0

    def test_registered_option_contract_is_not_a_dead_symbol(self):
        db = _StubDB([])                      # empty metadata: an option is absent by design
        self.assertFalse(bj._is_dead_symbol(db, "NIFTY29DEC2630000PE"),
                         "an option contract must never be retired as a dead equity")
        self.assertFalse(bj._is_dead_symbol(db, "BANKNIFTY26NOV2654000PE"))

    def test_ordinary_equity_behaviour_is_unchanged(self):
        db = _StubDB(["RELIANCE", "TCS"])
        self.assertFalse(bj._is_dead_symbol(db, "RELIANCE"),
                         "a live equity must still be backfillable")
        self.assertTrue(bj._is_dead_symbol(db, "NOTASTOCK"),
                        "an unknown equity is still classified dead")


# ==========================================================================
# 2-3  Behavioural proof against the real equity response builders
# ==========================================================================


class TestEquityResponsesExcludeOptions(unittest.TestCase):
    """Behavioural proof for C2a/C2b using the real functions, not the guard."""

    @classmethod
    def setUpClass(cls):
        os.environ.setdefault("JWT_SECRET_KEY", "ci-only-fake-jwt-secret-never-used-for-anything-real")
        os.environ.setdefault("ENVIRONMENT", "test")
        try:
            import main as _main
            cls.main = _main
        except Exception as exc:                      # pragma: no cover
            raise unittest.SkipTest("main.py not importable here: %s" % exc)

    def setUp(self):
        self.main.angelone_service.latest_ticks = {}
        # Avoid the DB baseline refresh (network/DB) -- the overlay is what we test.
        self.main._db_baseline_prices = {
            "RELIANCE": {"current": 100.0, "current_price": 100.0, "open": 100.0,
                         "high": 101.0, "low": 99.0, "prev_close": 99.0,
                         "volume": 1000, "prev_volume": 900},
        }
        self.now = time.time()

    def _tick(self, price):
        return {"current_price": price, "open": price, "high": price, "low": price,
                "prev_close": price, "volume": 100, "_ts": self.now,
                "time": self.now, "_exch_ts": self.now}

    def test_option_tick_never_appears_in_equity_price_map(self):
        self.main.angelone_service.latest_ticks = {
            "RELIANCE": self._tick(101.0),
            "NIFTY29DEC2630000PE": self._tick(120.0),
        }
        prices = self.main._get_all_market_prices()
        self.assertIn("RELIANCE", prices, "equity must still be present")
        self.assertNotIn("NIFTY29DEC2630000PE", prices,
                         "an option contract must never reach market movers")

    def test_option_never_appears_in_batch_live_prices(self):
        self.main.angelone_service.latest_ticks = {
            "RELIANCE": self._tick(101.0),
            "NIFTY29DEC2630000PE": self._tick(120.0),
        }
        result = asyncio.run(
            self.main.fetch_batch_live_data(
                ["RELIANCE", "NIFTY29DEC2630000PE"], market_open=False
            )
        )
        self.assertIn("RELIANCE", result)
        self.assertNotIn("NIFTY29DEC2630000PE", result,
                         "option contracts must not be served by equity live-prices")


# ==========================================================================
# 8-11  Feature flags and data modes
# ==========================================================================


class TestFeatureFlags(unittest.TestCase):
    def setUp(self):
        for var in (svc.OPTIONS_ENABLED_ENV, svc.OPTIONS_DATA_MODE_ENV,
                    svc.OPTIONS_LIVE_AUTHORIZED_ENV):
            os.environ.pop(var, None)
        ic.reset_cache()

    tearDown = setUp

    def test_flag_defaults_to_disabled(self):
        self.assertFalse(svc.is_enabled(), "OPTIONS_ENABLED must default to OFF")
        self.assertEqual(svc.data_mode(), "mock", "data mode must default to mock")
        self.assertFalse(svc.live_authorized())
        status = svc.status()
        self.assertFalse(status["enabled"])
        self.assertTrue(status["mock"])

    def test_flag_truthiness(self):
        for value, expected in (("1", True), ("true", True), ("YES", True),
                                ("on", True), ("0", False), ("", False),
                                ("no", False), ("banana", False)):
            os.environ[svc.OPTIONS_ENABLED_ENV] = value
            self.assertEqual(svc.is_enabled(), expected, "value=%r" % value)

    def test_unknown_data_mode_falls_back_to_mock(self):
        os.environ[svc.OPTIONS_DATA_MODE_ENV] = "prod-live-please"
        self.assertEqual(svc.data_mode(), "mock",
                         "an operator typo must not enable live traffic")

    def test_live_mode_fails_closed_without_authorisation(self, ):
        os.environ[svc.OPTIONS_ENABLED_ENV] = "1"
        os.environ[svc.OPTIONS_DATA_MODE_ENV] = "live"
        os.environ.pop(svc.OPTIONS_LIVE_AUTHORIZED_ENV, None)
        with self.assertRaises(svc.OptionsLiveNotAuthorized):
            svc.chain("NIFTY", date(2026, 12, 29))

    def test_non_mock_mode_never_falls_back_to_mock(self):
        os.environ[svc.OPTIONS_ENABLED_ENV] = "1"
        os.environ[svc.OPTIONS_DATA_MODE_ENV] = "cached"
        with self.assertRaises(svc.OptionChainError):
            svc.chain("NIFTY", date(2026, 12, 29))


# ==========================================================================
# 10, 12  Mock chain content and cache behaviour
# ==========================================================================


class TestMockChain(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="oc_2b_")
        self.path = os.path.join(self.tmp, "instruments_cache.json")
        with open(self.path, "w", encoding="utf-8") as fh:
            json.dump(_fixture_rows(), fh)
        os.environ[svc.MASTER_PATH_ENV] = self.path
        os.environ[svc.OPTIONS_ENABLED_ENV] = "1"
        os.environ[svc.OPTIONS_DATA_MODE_ENV] = "mock"
        os.environ.pop(svc.OPTIONS_LIVE_AUTHORIZED_ENV, None)
        self._orig_now = svc.now_ist_date
        svc.now_ist_date = lambda: AS_OF
        oi._reset_cache()
        ic.reset_cache()
        svc.reset_chain_cache()

    def tearDown(self):
        for var in (svc.MASTER_PATH_ENV, svc.OPTIONS_ENABLED_ENV,
                    svc.OPTIONS_DATA_MODE_ENV):
            os.environ.pop(var, None)
        svc.reset_chain_cache()
        svc.now_ist_date = self._orig_now
        oi._reset_cache()

    def test_mock_chain_is_labelled_mock(self):
        payload = svc.chain("NIFTY", date(2026, 12, 29))
        self.assertEqual(payload["mode"], "mock")
        self.assertEqual(payload["source"], "mock-fixture")
        self.assertIn("MOCK DATA", payload["note"])
        row = payload["strikes"][0]["ce"]
        self.assertEqual(row["quote_state"], "mock")

    def test_unavailable_fields_are_null_never_zero(self):
        payload = svc.chain("NIFTY", date(2026, 12, 29))
        row = payload["strikes"][0]["ce"]
        for field in ("oi", "oi_change", "volume", "iv", "bid", "ask", "greeks"):
            self.assertIsNone(row[field],
                              "%s must be null (unknown), never 0" % field)
        self.assertIsInstance(row["ltp"], float)
        self.assertIn("oi", payload["unavailable_fields"])

    def test_mock_values_are_deterministic(self):
        first = svc.chain("NIFTY", date(2026, 12, 29))["strikes"][0]["ce"]["ltp"]
        svc.reset_chain_cache()
        second = svc.chain("NIFTY", date(2026, 12, 29))["strikes"][0]["ce"]["ltp"]
        self.assertEqual(first, second)

    def test_cache_is_bounded(self):
        for i in range(svc.CHAIN_CACHE_MAX_ENTRIES * 2):
            svc._remember_chain("NIFTY", date(2026, 12, 29) + timedelta(days=i),
                                {"i": i})
        info = svc.chain_cache_info()
        self.assertLessEqual(info["entries"], info["max_entries"])

    def test_cache_respects_ttl(self):
        svc._remember_chain("NIFTY", date(2026, 12, 29), {"i": 1})
        self.assertIsNotNone(svc.cached_chain("NIFTY", "2026-12-29"))
        # Age the entry past its TTL. The key is derived with the service's own
        # helper (underlying:expiry:window:mode) so this stays correct if the
        # key ever gains another dimension.
        key = svc._chain_key("NIFTY", date(2026, 12, 29),
                             svc.DEFAULT_STRIKE_WINDOW, svc.data_mode())
        with svc._CHAIN_LOCK:
            ts, payload = svc._CHAIN_CACHE[key]
            svc._CHAIN_CACHE[key] = (ts - svc.CHAIN_CACHE_TTL_SEC - 1, payload)
        self.assertIsNone(svc.cached_chain("NIFTY", "2026-12-29"),
                          "an expired entry must not be served")

    def test_unknown_expiry_is_not_found(self):
        with self.assertRaises(svc.OptionContractNotFound):
            svc.chain("NIFTY", date(2027, 1, 26))


# ==========================================================================
# 9, 11  API-level behaviour
# ==========================================================================


@pytest.mark.skipif(not _HAVE_API, reason="FastAPI/slowapi not available")
class TestOptionApiGating:
    def _client(self, monkeypatch, master_file, enabled, mode="mock"):
        monkeypatch.setenv(svc.MASTER_PATH_ENV, master_file)
        monkeypatch.setenv(svc.OPTIONS_DATA_MODE_ENV, mode)
        if enabled:
            monkeypatch.setenv(svc.OPTIONS_ENABLED_ENV, "1")
        else:
            monkeypatch.delenv(svc.OPTIONS_ENABLED_ENV, raising=False)
        monkeypatch.delenv(svc.OPTIONS_LIVE_AUTHORIZED_ENV, raising=False)
        oi._reset_cache()
        ic.reset_cache()
        svc.reset_chain_cache()
        app = FastAPI()
        app.state.limiter = limiter
        app.add_exception_handler(
            RateLimitExceeded,
            lambda r, e: JSONResponse(status_code=429, content={"detail": "rate limit"}),
        )
        app.include_router(option_router, prefix="/api/options")
        return TestClient(app)

    def test_disabled_api_rejects_access(self, monkeypatch, master_file):
        client = self._client(monkeypatch, master_file, enabled=False)
        for path in ("/api/options/underlyings", "/api/options/expiries?underlying=NIFTY",
                     "/api/options/chain?underlying=NIFTY&expiry=2026-12-29",
                     "/api/options/master/freshness"):
            response = client.get(path)
            assert response.status_code == 404, path
            assert "disabled" in response.json()["detail"], path

    def test_status_is_readable_while_disabled(self, monkeypatch, master_file):
        client = self._client(monkeypatch, master_file, enabled=False)
        body = client.get("/api/options/status").json()
        assert body["enabled"] is False
        assert body["mode"] == "mock"

    def test_enabled_mock_chain_is_labelled(self, monkeypatch, master_file):
        client = self._client(monkeypatch, master_file, enabled=True)
        response = client.get("/api/options/chain?underlying=NIFTY&expiry=2026-12-29")
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["mode"] == "mock"
        assert body["source"] == "mock-fixture"
        assert body["strikes"] and body["strikes"][0]["ce"]["oi"] is None

    def test_live_mode_api_fails_closed_with_503(self, monkeypatch, master_file):
        client = self._client(monkeypatch, master_file, enabled=True, mode="live")
        response = client.get("/api/options/chain?underlying=NIFTY&expiry=2026-12-29")
        assert response.status_code == 503, response.text
        detail = response.json()["detail"].lower()
        assert "refusing" in detail or "live" in detail, detail


# ==========================================================================
# 13  Analytics robustness
# ==========================================================================


class TestAnalyticsRobustness(unittest.TestCase):
    def test_missing_and_invalid_fields_do_not_raise(self):
        from option_analytics.flow_engine import calc_hhi_raw, calc_pcr
        from option_analytics.chain_analytics import compute_synthetic_futures_price

        self.assertEqual(calc_pcr([])["pcr"], 0.0)
        self.assertEqual(calc_hhi_raw([])["hhi"], 0.0)
        messy = [{"optionType": "CE"}, {"optionType": "PE", "oi": None},
                 {"strikePrice": "abc", "optionType": "CE", "oi": "n/a"},
                 {"optionType": "XX", "oi": 100},
                 {"strikePrice": 24000, "optionType": "CE", "oi": "n/a"}]
        # The vendored modules call float() directly, so raw junk raises --
        # that is why option_analytics.safe normalises at the boundary.
        from option_analytics.safe import normalise_chain
        pcr = calc_pcr(normalise_chain(messy))
        self.assertIsInstance(pcr["pcr"], float)
        self.assertEqual(len(normalise_chain(messy)), 1,
                         "only the usable strike/type row survives")
        self.assertIsNone(compute_synthetic_futures_price(normalise_chain(messy), 0))
        self.assertIsNone(compute_synthetic_futures_price([], 0))

    def test_known_chain_produces_expected_pcr(self):
        from option_analytics.flow_engine import calc_pcr
        chain = [
            {"strikePrice": 24000, "optionType": "CE", "oi": 1000, "volume": 500},
            {"strikePrice": 24000, "optionType": "PE", "oi": 1500, "volume": 700},
        ]
        result = calc_pcr(chain)
        self.assertAlmostEqual(result["pcr"], 1.5, places=4)


# ==========================================================================
# 14  NFO resolution does not disturb NSE/BSE resolution
# ==========================================================================


class TestResolutionIsolation(unittest.TestCase):
    def test_nfo_lookup_does_not_change_equity_lookup(self):
        fixtures = oi.OptionInstrumentMaster.from_rows(_fixture_rows())
        self.assertIsNotNone(fixtures.resolve("NIFTY29DEC2624000CE"))
        # The equity resolver is a different code path and module; classifying an
        # option must not make any equity look like a derivative.
        self.assertFalse(ic.is_derivative("RELIANCE"))
        self.assertFalse(ic.is_derivative("NIFTY"))
        self.assertTrue(ic.is_derivative("NIFTY29DEC2624000CE"))

    def test_historical_request_uses_nfo_and_never_persists(self):
        master = oi.OptionInstrumentMaster.from_rows(_fixture_rows())
        contract = master.resolve("NIFTY29DEC2624000CE")
        request = svc.historical_request(contract, days=10, as_of=AS_OF)
        self.assertEqual(request["exchange"], "NFO")
        self.assertEqual(request["token"], contract.token)
        self.assertEqual(request["ticker"], "NIFTY29DEC2624000CE")
        self.assertFalse(request["persisted"], "Phase 2B must never persist option candles")
        self.assertFalse(request["verified"], "provider coverage is unverified")

    def test_historical_request_rejects_a_non_nfo_contract(self):
        stranger = oi.OptionContract(
            symbol="NIFTY29DEC2630000PE", token="1", underlying="NIFTY",
            expiry=date(2026, 12, 29), strike=30000.0, option_type="PE",
            exch_seg="NSE", instrument_type="EQ",
        )
        with self.assertRaises(svc.InvalidOptionRequest):
            svc.historical_request(stranger)


if __name__ == "__main__":
    unittest.main(verbosity=2)
