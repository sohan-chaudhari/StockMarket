"""Phase 2B.1 -- corrections for the independent Phase 2B review.

One test class per finding, in the order the review reported them:

    M1  option-chain.html must mount nav.js on #nav-root
    M2  every page must pin the SAME nav.js cache-bust version (post-fix)
    m1  Market Internals must never count a derivative contract
    m2  the daily-source test must not depend on a fixed character window
    m3  the C3b exclusion runs inside the timeout budget and skips the scan
        entirely for a single-ticker reconcile
    m4  the chain cache is READ, keyed on every dimension, bounded, TTL'd and
        never serves one expiry/window/mode for another
    m5  the classifier cache is invalidated by a monotonic generation counter,
        not by ``id()`` (an address that CPython may reuse)
    m6  the exclusion SQL is executed against PostgreSQL when a local,
        authorised server is offered via TEST_DATABASE_URL; otherwise only its
        binding SHAPE is asserted (and that is not claimed to be equivalent)

The PostgreSQL integration tests SKIP unless TEST_DATABASE_URL is set. They
create a session-scoped TEMP table only: no schema object survives the
connection and no application table is read or written.
"""

import json
import os
import re
import threading
import time
import unittest
from datetime import date, timedelta

import pytest

import instrument_class as ic
import option_chain_service as svc
import option_instruments as oi

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FRONTEND_DIR = os.path.join(os.path.dirname(BACKEND_DIR), "frontend-legacy")
AS_OF = date(2026, 11, 1)
EXPIRY = date(2026, 12, 29)
M = ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC")


def _source(rel):
    with open(os.path.join(BACKEND_DIR, rel), encoding="utf-8") as fh:
        return fh.read()


def _function_body(src, header):
    """Whole function body: from ``header`` to the next column-0 ``def``.

    Deliberately structural rather than a fixed character count -- the exact
    brittleness that caused finding m2.
    """
    start = src.index(header)
    end = src.find("\ndef ", start)
    return src[start:] if end == -1 else src[start:end]


# ==========================================================================
# M1 -- navigation mount point
# ==========================================================================


class TestFrontendNavMount(unittest.TestCase):
    """nav.js injects the header into #nav-root and silently does nothing
    elsewhere, so a page without that id renders with NO navigation at all."""

    def test_option_chain_page_provides_the_nav_mount_point(self):
        html = open(os.path.join(FRONTEND_DIR, "option-chain.html"), encoding="utf-8").read()
        self.assertIn('id="nav-root"', html,
                      "option-chain.html must mount nav.js on #nav-root")
        self.assertNotIn('id="header"', html,
                         "the pre-correction mount point must be gone")

    #: PRE-EXISTING deviation, NOT part of Phase 2B: profile.html loads nav.js
    #: but provides no mount point, so it renders without the shared header.
    #: Verified against baseline 6445d8c, where the file is identical in this
    #: respect. It is pinned here so a NEW page cannot silently join it, and so
    #: fixing it stays a deliberate, separately-reviewed change.
    _PRE_EXISTING_NO_NAV_MOUNT = {"profile.html"}

    def test_every_page_that_loads_nav_js_provides_the_mount_point(self):
        offenders = []
        for media in sorted(os.listdir(FRONTEND_DIR)):
            if not media.endswith(".html"):
                continue
            html = open(os.path.join(FRONTEND_DIR, media), encoding="utf-8").read()
            if "nav.js" not in html:
                continue
            if 'id="nav-root"' not in html:
                offenders.append(media)
        self.assertEqual(sorted(offenders), sorted(self._PRE_EXISTING_NO_NAV_MOUNT),
                         "a NEW page must not load nav.js without #nav-root: %s"
                         % [o for o in offenders
                            if o not in self._PRE_EXISTING_NO_NAV_MOUNT])

    def test_nav_js_still_mounts_on_nav_root(self):
        nav = open(os.path.join(FRONTEND_DIR, "nav.js"), encoding="utf-8").read()
        self.assertIn("getElementById('nav-root')", nav)


# ==========================================================================
# M2 -- cache-bust consistency for the shared navigation asset
# ==========================================================================


class TestNavCacheBust(unittest.TestCase):
    #: Every page shipped ``nav.js?v=15`` before the correction (and the new
    #: page used ``v=14``); nginx serves .js immutable for 30 days, so a change
    #: without a single consistent bump is invisible to existing users.
    _STALE_VERSIONS = ("14", "15")

    def _versions(self):
        found = {}
        for media in sorted(os.listdir(FRONTEND_DIR)):
            if not media.endswith(".html"):
                continue
            html = open(os.path.join(FRONTEND_DIR, media), encoding="utf-8").read()
            for m in re.finditer(r"nav\.js\?v=(\d+)", html):
                found.setdefault(m.group(1), []).append(media)
        return found

    def test_all_pages_share_one_version(self):
        versions = self._versions()
        self.assertEqual(len(versions), 1,
                         "nav.js must be pinned to ONE version, found %s" % versions)

    def test_version_was_bumped_past_the_stale_one(self):
        versions = self._versions()
        self.assertEqual(len(versions), 1)
        only = int(next(iter(versions)))
        self.assertGreaterEqual(only, 16,
                                "nav.js changed, so its ?v= must be bumped past 15")
        for stale in self._STALE_VERSIONS:
            self.assertNotIn(stale, versions,
                             "stale nav.js?v=%s still referenced by %s"
                             % (stale, versions.get(stale)))

    def test_no_page_loads_nav_js_without_a_version(self):
        missing = []
        for media in sorted(os.listdir(FRONTEND_DIR)):
            if not media.endswith(".html"):
                continue
            html = open(os.path.join(FRONTEND_DIR, media), encoding="utf-8").read()
            if 'nav.js"' in html:
                missing.append(media)
        self.assertEqual(missing, [], "unversioned nav.js in %s" % missing)


# ==========================================================================
# m1 -- Market Internals must not count derivatives
# ==========================================================================


class TestMarketInternalsIsolation(unittest.TestCase):
    """Behavioural: call the real endpoint function with real tick dicts."""

    READY = False

    @classmethod
    def setUpClass(cls):
        try:
            import main as m
        except Exception as exc:                        # pragma: no cover - sandbox
            pytest.skip("backend app not importable here: %s" % exc)
        cls.main = m
        cls.READY = True

    def setUp(self):
        import angelone_service
        self.svc = angelone_service.angelone_service
        self._orig_ranges = getattr(self.main, "_load_52w_ranges", None)
        self.main._load_52w_ranges = lambda: {}          # no DB / file access
        with self.svc.latest_ticks_lock:
            self._orig_ticks = dict(self.svc.latest_ticks)
            self.svc.latest_ticks.clear()

    def tearDown(self):
        with self.svc.latest_ticks_lock:
            self.svc.latest_ticks.clear()
            self.svc.latest_ticks.update(self._orig_ticks)
        if self._orig_ranges is not None:
            self.main._load_52w_ranges = self._orig_ranges

    @staticmethod
    def _tick(price, prev, volume=250000):
        return {"current_price": price, "prev_close": prev, "open": prev,
                "high": max(price, prev), "low": min(price, prev),
                "volume": volume, "_ts": time.time(), "_source": "angel_ws"}

    def _seed(self, include_options):
        ticks = {
            "RELIANCE": self._tick(1210.0, 1200.0),     # +0.83 %
            "TCS": self._tick(2450.0, 2500.0),          # -2.00 %
            "SBIN": self._tick(951.0, 950.0),           # +0.11 %
        }
        if include_options:
            # Big moves: if these were counted they would dominate the tail
            # buckets and change advance/decline by +2/-0.
            ticks["NIFTY29DEC2630000PE"] = self._tick(85.5, 40.0)
            ticks["BANKNIFTY26NOV2654000CE"] = self._tick(20.0, 200.0)
        with self.svc.latest_ticks_lock:
            self.svc.latest_ticks.clear()
            self.svc.latest_ticks.update({k: dict(v) for k, v in ticks.items()})

    def test_derivatives_do_not_change_market_internals(self):
        self._seed(include_options=False)
        without = self.main.get_market_internals()
        self._seed(include_options=True)
        with_options = self.main.get_market_internals()
        # last_updated is a wall clock stamped per request, so exclude it from
        # the comparison; everything else is derived from the tick set.
        without.pop("last_updated", None)
        with_options.pop("last_updated", None)
        self.assertEqual(without, with_options,
                         "option ticks changed the equity breadth statistics")

    def test_advance_decline_counts_exclude_contracts(self):
        self._seed(include_options=True)
        payload = self.main.get_market_internals()
        # total must be exactly the three equities, not five instruments
        self.assertEqual(payload["distribution"]["total"], 3)
        self.assertEqual(payload["distribution"]["source"], "live")
        self.assertEqual(sum(b["count"] for b in payload["distribution"]["buckets"]), 3)

    def test_equities_are_still_counted(self):
        """The guard must not be a blanket filter (control for m1)."""
        self._seed(include_options=False)
        payload = self.main.get_market_internals()
        self.assertEqual(payload["distribution"]["total"], 3)


# ==========================================================================
# m2 -- the daily-source scoping assertion must not be window-brittle
# ==========================================================================


class TestDailyScopingAssertionIsStructural(unittest.TestCase):
    def test_predicate_is_inside_the_whole_function_body(self):
        src = _source("main.py")
        body = _function_body(src, "def _reconcile_daily_from_5m(")
        self.assertIn("(:tkr IS NULL OR c.ticker = :tkr)", body)
        # This is the exact offset relation that the old fixed 6000-char window
        # broke: the predicate must be reachable from the function start
        # whatever else is added above it.
        offset = body.find("(:tkr IS NULL OR c.ticker = :tkr)")
        self.assertLess(offset, len(body))

    def test_the_test_file_itself_no_longer_uses_a_fixed_window(self):
        text = _source(os.path.join("tests", "test_daily_source_of_truth.py"))
        self.assertNotIn("SRC[i:i + 6000]", text,
                         "the fixed 6000-char window is what made m2 fail")


# ==========================================================================
# m3 -- exclusion query placement + ticker-scoped shortcut
# ==========================================================================


class _FakeResult:
    def __init__(self, rows=(), rowcount=0):
        self._rows = list(rows)
        self.rowcount = rowcount

    def fetchall(self):
        return list(self._rows)


class _FakeSession:
    """Records every statement so the test can assert what was (not) executed."""

    def __init__(self, distinct_rows=()):
        self.statements = []
        self._distinct_rows = list(distinct_rows)

    def execute(self, stmt, params=None):
        sql = str(stmt)
        self.statements.append((sql, params))
        if "SELECT DISTINCT ticker" in sql:
            return _FakeResult(self._distinct_rows)
        return _FakeResult(rowcount=0)

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass

    def sql_text(self):
        return " ".join(s for s, _ in self.statements)


class TestReconcileExclusionPlacement(unittest.TestCase):
    READY = False

    @classmethod
    def setUpClass(cls):
        try:
            import main as m
        except Exception as exc:                        # pragma: no cover - sandbox
            pytest.skip("backend app not importable here: %s" % exc)
        import database
        cls.main, cls.database = m, database
        cls.READY = True

    def setUp(self):
        self._orig_session = self.database.SessionLocal
        self._orig_classes = self.main.instrument_class.is_derivative

    def tearDown(self):
        self.database.SessionLocal = self._orig_session
        self.main.instrument_class.is_derivative = self._orig_classes

    def _run(self, ticker, distinct_rows=(), timeout_ms=None):
        fake = _FakeSession(distinct_rows)
        self.database.SessionLocal = lambda: fake
        self.main._reconcile_daily_from_5m(days_back=1, min_bars=1, ticker=ticker,
                                           timeout_ms=timeout_ms)
        return fake

    def test_ticker_scoped_run_never_scans_the_window(self):
        fake = self._run("RELIANCE")
        self.assertNotIn("SELECT DISTINCT ticker", fake.sql_text(),
                         "a single-ticker reconcile must not scan the 5m window")
        params = [p for s, p in fake.statements if "WITH bars AS" in s][0]
        self.assertEqual(params["tkr"], "RELIANCE")
        self.assertIsNone(params["excluded"],
                          "an equity ticker must not be excluded")

    def test_ticker_scoped_derivative_is_excluded_without_a_scan(self):
        self.main.instrument_class.is_derivative = (
            lambda t: str(t).upper().startswith("NIFTY29DEC26"))
        fake = self._run("NIFTY29DEC2630000PE")
        self.assertNotIn("SELECT DISTINCT ticker", fake.sql_text())
        params = [p for s, p in fake.statements if "WITH bars AS" in s][0]
        self.assertEqual(params["excluded"], ["NIFTY29DEC2630000PE"])

    def test_unscoped_run_scans_and_excludes_registered_contracts(self):
        # The master decides: NIFTY29DEC2630000PE is a contract, RELIANCE is not.
        self.main.instrument_class.is_derivative = (
            lambda t: str(t).upper().startswith("NIFTY29DEC26"))
        fake = self._run(None, distinct_rows=[("RELIANCE",), ("NIFTY29DEC2630000PE",)])
        self.assertIn("SELECT DISTINCT ticker", fake.sql_text())
        params = [p for s, p in fake.statements if "WITH bars AS" in s][0]
        self.assertEqual(params["excluded"], ["NIFTY29DEC2630000PE"])
        self.assertIsNone(params["tkr"])

    def test_unscoped_run_with_no_derivatives_binds_null(self):
        self.main.instrument_class.is_derivative = lambda t: False
        fake = self._run(None, distinct_rows=[("RELIANCE",), ("TCS",)])
        params = [p for s, p in fake.statements if "WITH bars AS" in s][0]
        self.assertIsNone(params["excluded"],
                          "empty exclusion list must bind NULL, not ARRAY[]")

    def test_exclusion_runs_after_the_timeout_is_configured(self):
        # timeout_ms is only set for a chart-request reconcile, and that is the
        # case the budget exists for.
        fake = self._run(None, distinct_rows=[("RELIANCE",)], timeout_ms=2000)
        sqls = fake.sql_text()
        self.assertIn("SET LOCAL statement_timeout", sqls)
        order = [s for s, _ in fake.statements]
        i_timeout = next(i for i, s in enumerate(order) if "SET LOCAL statement_timeout" in s)
        i_scan = next(i for i, s in enumerate(order) if "SELECT DISTINCT ticker" in s)
        self.assertLess(i_timeout, i_scan,
                        "the exclusion scan must sit inside the reconcile's budget")

    def test_a_scoped_run_needs_no_timeout_to_be_correct(self):
        self.main.instrument_class.is_derivative = lambda t: False
        fake = self._run("TCS")                     # no timeout_ms at all
        params = [p for s, p in fake.statements if "WITH bars AS" in s][0]
        self.assertEqual(params["tkr"], "TCS")
        self.assertIsNone(params["excluded"])


# ==========================================================================
# m4 -- the chain cache is genuinely reused
# ==========================================================================


def _row(underlying, expiry, strike, option_type="CE", token="1"):
    return {
        "token": token,
        "symbol": "%s%02d%s%02d%d%s" % (underlying, expiry.day, M[expiry.month - 1],
                                        expiry.year % 100, strike, option_type),
        "name": underlying,
        "expiry": "%02d%s%04d" % (expiry.day, M[expiry.month - 1], expiry.year),
        "strike": "%d.000000" % (strike * 100),
        "lotsize": "65",
        "instrumenttype": "OPTIDX",
        "exch_seg": "NFO",
    }


def _fixture_rows():
    rows = []
    for strike in range(23900, 24300, 100):
        for t in ("CE", "PE"):
            rows.append(_row("NIFTY", EXPIRY, strike, t,
                             token="%d%s" % (strike, "9" if t == "PE" else "1")))
    # A SECOND expiry, so the key-separation test has something real to compare.
    other = date(2026, 12, 31)
    for strike in (24000, 24100):
        for t in ("CE", "PE"):
            rows.append(_row("NIFTY", other, strike, t,
                             token="%d%s" % (strike + 500, "9" if t == "PE" else "1")))
    for t in ("CE", "PE"):
        rows.append(_row("BANKNIFTY", EXPIRY, 54000, t,
                         token="54000%s" % ("9" if t == "PE" else "1")))
    return rows


class TestChainCacheReuse(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.tmp = tempfile.mkdtemp(prefix="oc_cache_")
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
        svc.now_ist_date = self._orig_now
        svc.reset_chain_cache()
        oi._reset_cache()
        import shutil
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_second_call_is_served_from_the_cache(self):
        first = svc.chain("NIFTY", EXPIRY)
        self.assertFalse(first["cache"]["hit"], "first call must miss")
        second = svc.chain("NIFTY", EXPIRY)
        self.assertTrue(second["cache"]["hit"],
                        "the cache is written but never read if this is False")
        self.assertEqual(first["strikes"], second["strikes"])

    def test_cached_body_stays_labelled_mock(self):
        svc.chain("NIFTY", EXPIRY)
        hit = svc.chain("NIFTY", EXPIRY)
        self.assertTrue(hit["cache"]["hit"])
        self.assertEqual(hit["mode"], "mock")
        self.assertEqual(hit["source"], "mock-fixture")
        self.assertIn("MOCK DATA", hit["note"])
        self.assertEqual(hit["strikes"][0]["ce"]["quote_state"], "mock")
        self.assertIsNone(hit["strikes"][0]["ce"]["oi"],
                          "unavailable values must stay null on a cache hit")

    def test_one_expiry_never_answers_for_another(self):
        dec = svc.chain("NIFTY", EXPIRY)
        jan = svc.chain("NIFTY", date(2026, 12, 31))
        self.assertNotEqual(dec["expiry"], jan["expiry"])
        self.assertFalse(jan["cache"]["hit"], "a different expiry must miss")
        self.assertNotEqual(dec["cache"]["key"], jan["cache"]["key"])

    def test_strike_window_is_part_of_the_key(self):
        wide = svc.chain("NIFTY", EXPIRY, strike_window=20)
        narrow = svc.chain("NIFTY", EXPIRY, strike_window=1)
        self.assertFalse(narrow["cache"]["hit"],
                         "a different strike window must not reuse the body")
        self.assertNotEqual(wide["cache"]["key"], narrow["cache"]["key"])
        self.assertLess(narrow["strike_count"], wide["strike_count"])

    def test_underlying_is_part_of_the_key(self):
        nifty = svc.chain("NIFTY", EXPIRY)
        self.assertNotEqual(nifty["cache"]["key"],
                            svc._chain_key("BANKNIFTY", EXPIRY, 20, "mock"))

    def test_expired_entry_is_not_returned(self):
        svc.chain("NIFTY", EXPIRY)
        key = svc._chain_key("NIFTY", EXPIRY, svc.DEFAULT_STRIKE_WINDOW, "mock")
        with svc._CHAIN_LOCK:
            ts, body = svc._CHAIN_CACHE[key]
            svc._CHAIN_CACHE[key] = (ts - svc.CHAIN_CACHE_TTL_SEC - 1, body)
        self.assertIsNone(svc.cached_chain("NIFTY", EXPIRY),
                          "an expired entry must not be served")
        rebuilt = svc.chain("NIFTY", EXPIRY)
        self.assertFalse(rebuilt["cache"]["hit"], "an expired entry must be rebuilt")

    def test_cache_stays_bounded(self):
        for i in range(svc.CHAIN_CACHE_MAX_ENTRIES * 3):
            svc._remember_chain("NIFTY", EXPIRY + timedelta(days=i), {"i": i})
        self.assertLessEqual(svc.chain_cache_info()["entries"],
                             svc.CHAIN_CACHE_MAX_ENTRIES)

    def test_a_body_is_never_served_under_a_different_mode(self):
        svc._remember_chain("NIFTY", EXPIRY, {"i": 1}, svc.DEFAULT_STRIKE_WINDOW, "mock")
        self.assertIsNotNone(svc.cached_chain("NIFTY", EXPIRY, mode="mock"))
        self.assertIsNone(svc.cached_chain("NIFTY", EXPIRY, mode="cached"),
                          "a mock body must never be served as cached/live data")


# ==========================================================================
# m5 -- classifier invalidation by generation, not by address
# ==========================================================================


class TestClassifierGeneration(unittest.TestCase):
    READY = False

    @classmethod
    def setUpClass(cls):
        try:
            import angelone_service as asm
        except Exception as exc:                        # pragma: no cover
            pytest.skip("angelone_service not importable: %s" % exc)
        cls.asm = asm
        cls.READY = True

    def setUp(self):
        self.svc = self.asm.angelone_service
        self._snap = (self.svc._instruments_loaded, self.svc._sym_idx,
                      getattr(self.svc, "_sym_idx_generation", 0))
        ic.reset_cache()

    def tearDown(self):
        self.svc._instruments_loaded, self.svc._sym_idx, gen = self._snap
        self.svc._sym_idx_generation = gen
        ic.reset_cache()

    def _install(self, index, generation):
        self.svc._sym_idx = index
        self.svc._sym_idx_generation = generation
        self.svc._instruments_loaded = True

    def test_version_is_the_generation_counter_not_an_address(self):
        index = {("SYM1", "NFO"): [{"token": "1"}]}
        self._install(index, 7)
        self.assertEqual(ic._master_version(), 7)
        self.assertIsInstance(ic._master_version(), int)

    def test_rebuild_under_the_same_object_still_invalidates(self):
        """The exact failure mode id() cannot see: same object, new generation."""
        index = {("SYM1", "NFO"): [{"token": "1"}]}
        self._install(index, 1)
        self.assertTrue(ic.is_derivative("SYM1"))
        self.assertEqual(ic.cache_info()["entries"], 1)

        before_address = id(index)
        index.pop(("SYM1", "NFO"))          # the rebuild reuses the dict object
        self.svc._sym_idx_generation = 2    # ...and publishes a new generation
        self.assertEqual(id(self.svc._sym_idx), before_address,
                         "precondition: the address is unchanged, so id() cannot help")

        self.assertFalse(ic.is_derivative("SYM1"),
                         "a verdict computed against the previous master survived")

    def test_new_contract_in_a_new_generation_is_picked_up(self):
        self._install({}, 10)
        self.assertFalse(ic.is_derivative("NEWCONTRACT"))
        self._install({("NEWCONTRACT", "NFO"): [{"token": "2"}]}, 11)
        self.assertTrue(ic.is_derivative("NEWCONTRACT"))

    def test_absent_master_falls_back_to_shape(self):
        self.svc._instruments_loaded = False
        ic.reset_cache()
        self.assertTrue(ic.is_derivative("NIFTY29DEC2630000PE"))
        self.assertFalse(ic.is_derivative("RELIANCE"))

    def test_equities_are_never_mislabelled_by_a_rebuild(self):
        self._install({("RELIANCE", "NSE"): [{"token": "2885"}],
                       ("NIFTY29DEC2630000PE", "NFO"): [{"token": "35237"}]}, 20)
        for equity in ("RELIANCE", "TCS", "SBIN", "NIFTY", "BAJAJ-AUTO", "M&M"):
            self.assertFalse(ic.is_derivative(equity), equity)
        self.assertTrue(ic.is_derivative("NIFTY29DEC2630000PE"))

    def test_concurrent_readers_during_rebuilds(self):
        errors = []

        def reader():
            try:
                for _ in range(400):
                    ic.is_derivative("SYM1")
                    ic.is_derivative("RELIANCE")
            except Exception as exc:                    # pragma: no cover
                errors.append(repr(exc))

        index = {("SYM1", "NFO"): [{"token": "1"}]}
        self._install(index, 100)
        threads = [threading.Thread(target=reader) for _ in range(4)]
        for t in threads:
            t.start()
        for i in range(20):                             # keep rebuilding under load
            self.svc._sym_idx_generation = 101 + i
        for t in threads:
            t.join()
        self.assertEqual(errors, [])
        self.assertLessEqual(ic.cache_info()["entries"], ic.CACHE_MAX_ENTRIES)
        # the final verdict must match a clean recomputation
        ic.reset_cache()
        self.assertTrue(ic.is_derivative("SYM1"))
        self.assertFalse(ic.is_derivative("RELIANCE"))


# ==========================================================================
# m6 -- exclusion SQL: PostgreSQL integration (when offered) + binding shape
# ==========================================================================

PREDICATE = None


def _predicate_text():
    """The production predicate, taken from main.py so the test cannot drift."""
    global PREDICATE
    if PREDICATE is None:
        src = _source("main.py")
        body = _function_body(src, "def _reconcile_daily_from_5m(")
        squashed = " ".join(body.split())
        marker = "AND (:excluded IS NULL OR ticker <> ALL(:excluded))"
        assert marker in squashed, "exclusion predicate missing from the reconciler"
        PREDICATE = "SELECT ticker FROM zz_phase2b_probe WHERE TRUE " + marker
    return PREDICATE


class TestExclusionSqlBindingShape(unittest.TestCase):
    """Compilation/binding only. This is NOT a PostgreSQL integration test."""

    def test_none_renders_as_null(self):
        import psycopg2.extensions as ext
        rendered = ext.adapt(None).getquoted().decode()
        self.assertEqual(rendered.upper(), "NULL")

    def test_list_renders_as_a_text_array(self):
        import psycopg2.extensions as ext
        rendered = ext.adapt(["NIFTY29DEC2630000PE"]).getquoted().decode()
        self.assertTrue(rendered.startswith("ARRAY["), rendered)
        self.assertIn("NIFTY29DEC2630000PE", rendered)

    def test_predicate_shape(self):
        sql = _predicate_text()
        self.assertIn("IS NULL OR ticker <> ALL(:excluded)", sql)
        self.assertIn(":excluded", sql)


def _test_url():
    return os.environ.get("TEST_DATABASE_URL") or ""


@pytest.mark.skipif(not _test_url(), reason="TEST_DATABASE_URL not set")
class TestExclusionSqlPostgres(unittest.TestCase):
    """Real execution of the production predicate against PostgreSQL.

    Uses a TEMP table only: nothing is created outside the connection, and no
    application table is touched. The five mandated scenarios are covered.
    """

    EQUITY = "RELIANCE"
    CONTRACT = "NIFTY29DEC2630000PE"

    @classmethod
    def setUpClass(cls):
        from sqlalchemy import create_engine
        try:
            cls.engine = create_engine(_test_url(), future=True)
            cls.conn = cls.engine.connect()
        except Exception as exc:                        # pragma: no cover
            pytest.skip("cannot connect to TEST_DATABASE_URL: %s" % exc)

    @classmethod
    def tearDownClass(cls):
        cls.conn.close()
        cls.engine.dispose()

    def setUp(self):
        from sqlalchemy import text
        self.conn.execute(text("DROP TABLE IF EXISTS zz_phase2b_probe"))
        self.conn.execute(text(
            "CREATE TEMP TABLE zz_phase2b_probe (ticker VARCHAR(32))"))
        self.conn.execute(text(
            "INSERT INTO zz_phase2b_probe (ticker) VALUES (:a), (:b), (:c)"),
            {"a": self.EQUITY, "b": self.CONTRACT, "c": "TCS"})

    def _run(self, excluded):
        from sqlalchemy import text
        rows = self.conn.execute(text(_predicate_text()), {"excluded": excluded}).fetchall()
        return sorted(r[0] for r in rows)

    def test_empty_exclusion_list_keeps_every_row(self):
        self.assertEqual(self._run(None), sorted([self.EQUITY, self.CONTRACT, "TCS"]))

    def test_non_empty_exclusion_list_drops_only_the_contract(self):
        self.assertEqual(self._run([self.CONTRACT]), sorted([self.EQUITY, "TCS"]))

    def test_a_normal_equity_is_never_excluded(self):
        self.assertIn(self.EQUITY, self._run([self.CONTRACT]))

    def test_a_registered_contract_is_excluded(self):
        self.assertNotIn(self.CONTRACT, self._run([self.CONTRACT]))

    def test_ticker_scoped_exclusion_leaves_other_rows_alone(self):
        from sqlalchemy import text
        scoped = _predicate_text() + " AND (:tkr IS NULL OR ticker = :tkr)"
        rows = self.conn.execute(
            text(scoped), {"excluded": None, "tkr": self.CONTRACT}).fetchall()
        self.assertEqual([r[0] for r in rows], [self.CONTRACT])
        rows = self.conn.execute(
            text(scoped), {"excluded": [self.CONTRACT], "tkr": self.CONTRACT}).fetchall()
        self.assertEqual(rows, [], "a scoped derivative run must produce no rows")
