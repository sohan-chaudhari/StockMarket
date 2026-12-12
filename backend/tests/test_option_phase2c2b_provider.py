"""Phase 2C.2B -- provider adapters, deterministic merge, cache isolation.

Every fixture here is SYNTHETIC (hand-chosen numbers, never captured market
data) and every transport is a fake object: no test in this file can open a
socket, log in, or reach Angel One.
"""

import json
import os
import unittest
from datetime import date

import pytest

import option_chain_merge as merge
import option_chain_service as svc
import option_instruments as oi
import option_live_service as live
import option_provider as prov

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AS_OF = date(2026, 11, 1)
EXPIRY = date(2026, 12, 29)
SESSION = prov.ProviderSession(jwt_token="synthetic.jwt.token", api_key="synthetic-api-key")


# ---------------------------------------------------------------------------
# Synthetic instrument master (clearly not market data)
# ---------------------------------------------------------------------------

def _row(token, symbol, name, expiry, strike, instrumenttype="OPTIDX", seg="NFO"):
    return {"token": token, "symbol": symbol, "name": name, "expiry": expiry,
            "strike": "%d.000000" % (strike * 100), "lotsize": "50",
            "instrumenttype": instrumenttype, "exch_seg": seg,
            "tick_size": "0.050000", "freeze_qty": "0"}


def _master_rows():
    rows = []
    for i, strike in enumerate((24000, 24100, 24200)):
        for j, opt in enumerate(("CE", "PE")):
            rows.append(_row(str(900001 + i * 10 + j), "NIFTY29DEC26%d%s" % (strike, opt),
                             "NIFTY", "29DEC2026", strike))
    for i, strike in enumerate((54000, 54100)):
        for j, opt in enumerate(("CE", "PE")):
            rows.append(_row(str(910001 + i * 10 + j), "BANKNIFTY29DEC26%d%s" % (strike, opt),
                             "BANKNIFTY", "29DEC2026", strike))
    # an NSE equity row: must never be treated as a contract
    rows.append(_row("2885", "RELIANCE-EQ", "RELIANCE", "", 0,
                     instrumenttype="", seg="NSE"))
    return rows


@pytest.fixture()
def master_env(tmp_path):
    path = tmp_path / "instruments_cache.json"
    path.write_text(json.dumps(_master_rows()), encoding="utf-8")
    oi._reset_cache()
    os.environ[svc.MASTER_PATH_ENV] = str(path)
    try:
        yield str(path)
    finally:
        os.environ.pop(svc.MASTER_PATH_ENV, None)
        oi._reset_cache()


# ---------------------------------------------------------------------------
# Fake transport
# ---------------------------------------------------------------------------

class FakeResponse:
    def __init__(self, status=200, body=None, text=""):
        self.status_code = status
        self._body = body
        self.text = text

    def json(self):
        if isinstance(self._body, Exception):
            raise self._body
        return self._body


class FakeTransport:
    """Records every call; returns whatever the test queued."""

    def __init__(self, responses=None):
        self.calls = []
        self.responses = list(responses or [])
        self.by_path = {}

    def queue(self, response):
        self.responses.append(response)
        return self

    def on(self, path_suffix, response):
        self.by_path[path_suffix] = response
        return self

    def post(self, url, json=None, headers=None, timeout=None):
        self.calls.append({"url": url, "json": json, "headers": headers, "timeout": timeout})
        for suffix, response in self.by_path.items():
            if url.endswith(suffix):
                return response
        if self.responses:
            return self.responses.pop(0)
        raise AssertionError("unexpected provider call: %s" % url)


def greeks_body(underlying="NIFTY", expiry="29DEC2026", rows=None):
    if rows is None:
        rows = [
            {"name": underlying, "expiry": expiry, "strikePrice": "24000.000000",
             "optionType": "CE", "delta": "0.520000", "gamma": "0.001200",
             "theta": "-3.100000", "vega": "11.500000",
             "impliedVolatility": "14.250000", "tradeVolume": "1200.00"},
            {"name": underlying, "expiry": expiry, "strikePrice": "24000.000000",
             "optionType": "PE", "delta": "-0.480000", "gamma": "0.001100",
             "theta": "-3.000000", "vega": "10.900000",
             "impliedVolatility": "15.100000", "tradeVolume": "900.00"},
        ]
    return FakeResponse(200, {"status": True, "message": "SUCCESS", "data": rows})


def quote_body(tokens=("900001", "900002")):
    data = []
    for i, token in enumerate(tokens):
        data.append({
            "exchange": "NFO", "symbolToken": token,
            "ltp": 120.5 + i, "open": 100.0, "high": 130.0, "low": 95.0, "close": 110.0,
            "oi": 15000 + i, "oichange": 2.5, "tradeVolume": 4000 + i,
            "bidprice": 120.0, "askprice": 121.0, "bidqty": 75, "askqty": 60,
            "exchTradeTime": "01-Nov-2026 10:00:00",
            "depth": {"buy": [{"price": 120.0, "quantity": 75}],
                      "sell": [{"price": 121.0, "quantity": 60}]},
        })
    return FakeResponse(200, {"status": True, "message": "SUCCESS", "data": data})


def _live_env(tmp_path, monkeypatch, ttl="20", verified="0"):
    monkeypatch.setenv(svc.MASTER_PATH_ENV, str(tmp_path / "instruments_cache.json"))
    monkeypatch.setenv(svc.OPTIONS_ENABLED_ENV, "1")
    monkeypatch.setenv(svc.OPTIONS_DATA_MODE_ENV, "live")
    monkeypatch.setenv(svc.OPTIONS_LIVE_AUTHORIZED_ENV, "1")
    monkeypatch.setenv(live.LIVE_CACHE_TTL_ENV, ttl)
    monkeypatch.setenv(live.LIVE_VERIFIED_ENV, verified)


# ===========================================================================
# Stage 1 -- optionGreek adapter
# ===========================================================================

class TestOptionGreekAdapter(unittest.TestCase):
    def test_requires_a_supplied_session(self):
        with self.assertRaises(prov.ProviderNotAuthorized):
            prov.fetch_option_greek(prov.ProviderSession(jwt_token="", api_key="k"),
                                    "NIFTY", EXPIRY)

    def test_never_logs_in(self):
        # The adapter takes a session object and has no login entry point at all.
        self.assertFalse(hasattr(prov, "login"))
        self.assertFalse(hasattr(prov, "generateSession"))

    def test_normalises_decimal_strings(self):
        t = FakeTransport().on(prov.OPTION_GREEK_PATH, greeks_body())
        rows = prov.fetch_option_greek(SESSION, "NIFTY", EXPIRY, http_post=t.post)
        self.assertEqual(len(rows), 2)
        ce = [r for r in rows if r["option_type"] == "CE"][0]
        self.assertAlmostEqual(ce["delta"], 0.52)
        self.assertAlmostEqual(ce["iv"], 14.25)
        self.assertAlmostEqual(ce["vega"], 11.5)
        self.assertEqual(ce["volume"], 1200)
        self.assertIsNone(ce["token"], "the greeks payload carries no token")
        self.assertIsNone(ce["timestamp"], "the greeks payload carries no timestamp")

    def test_request_shape_and_headers(self):
        t = FakeTransport().on(prov.OPTION_GREEK_PATH, greeks_body())
        prov.fetch_option_greek(SESSION, "nifty", EXPIRY, timeout=5, http_post=t.post)
        call = t.calls[0]
        self.assertEqual(call["json"], {"name": "NIFTY", "expirydate": "29DEC2026"})
        self.assertEqual(call["headers"]["Authorization"], "Bearer synthetic.jwt.token")
        self.assertEqual(call["headers"]["X-PrivateKey"], "synthetic-api-key")
        self.assertEqual(call["timeout"], 5.0)

    def test_timeout_is_bounded(self):
        t = FakeTransport().on(prov.OPTION_GREEK_PATH, greeks_body())
        prov.fetch_option_greek(SESSION, "NIFTY", EXPIRY, timeout=9999, http_post=t.post)
        self.assertLessEqual(t.calls[0]["timeout"], prov.MAX_TIMEOUT_SEC)

    def test_missing_fields_become_null_not_zero(self):
        rows = [{"name": "NIFTY", "expiry": "29DEC2026", "strikePrice": "24000",
                 "optionType": "CE"}]
        t = FakeTransport().on(prov.OPTION_GREEK_PATH, greeks_body(rows=rows))
        out = prov.fetch_option_greek(SESSION, "NIFTY", EXPIRY, http_post=t.post)
        self.assertEqual(len(out), 1)
        for field in ("iv", "delta", "gamma", "theta", "vega", "volume"):
            self.assertIsNone(out[0][field], "%s must be null when absent" % field)
        self.assertIn("iv_missing", out[0]["issues"])

    def test_out_of_range_values_are_rejected_not_clamped(self):
        rows = [{"name": "NIFTY", "expiry": "29DEC2026", "strikePrice": "24000",
                 "optionType": "CE", "impliedVolatility": "900",
                 "delta": "4.2", "gamma": "-1", "theta": "3", "vega": "-2",
                 "tradeVolume": "-5"}]
        t = FakeTransport().on(prov.OPTION_GREEK_PATH, greeks_body(rows=rows))
        out = prov.fetch_option_greek(SESSION, "NIFTY", EXPIRY, http_post=t.post)[0]
        self.assertIsNone(out["iv"])
        self.assertIsNone(out["delta"])
        self.assertIsNone(out["gamma"])
        self.assertIsNone(out["theta"])
        self.assertIsNone(out["vega"])
        self.assertIsNone(out["volume"])
        for issue in ("iv_out_of_range", "delta_out_of_range", "gamma_out_of_range",
                      "theta_out_of_range", "vega_out_of_range", "volume_out_of_range"):
            self.assertIn(issue, out["issues"])

    def test_rows_without_identity_are_dropped(self):
        rows = [{"optionType": "CE", "delta": "0.1"},
                {"strikePrice": "24000", "optionType": "XX"},
                {"strikePrice": "0", "optionType": "CE"}]
        t = FakeTransport().on(prov.OPTION_GREEK_PATH, greeks_body(rows=rows))
        self.assertEqual(prov.fetch_option_greek(SESSION, "NIFTY", EXPIRY, http_post=t.post), [])

    def test_http_status_mapping(self):
        cases = [
            (401, prov.ProviderNotAuthorized),
            (403, prov.ProviderAccessDenied),
            (429, prov.ProviderThrottled),
            (500, prov.ProviderUnavailable),
            (418, prov.ProviderMalformed),
        ]
        for status, expected in cases:
            t = FakeTransport().on(prov.OPTION_GREEK_PATH,
                                   FakeResponse(status, {"status": False}, "err"))
            with self.assertRaises(expected):
                prov.fetch_option_greek(SESSION, "NIFTY", EXPIRY, http_post=t.post)

    def test_403_is_explicitly_ambiguous(self):
        t = FakeTransport().on(prov.OPTION_GREEK_PATH, FakeResponse(403, {}, "denied"))
        with self.assertRaises(prov.ProviderAccessDenied) as ctx:
            prov.fetch_option_greek(SESSION, "NIFTY", EXPIRY, http_post=t.post)
        self.assertTrue(ctx.exception.ambiguous)
        self.assertEqual(ctx.exception.status, 403)

    def test_invalid_json_is_malformed(self):
        t = FakeTransport().on(prov.OPTION_GREEK_PATH,
                               FakeResponse(200, ValueError("not json"), "<html>"))
        with self.assertRaises(prov.ProviderMalformed):
            prov.fetch_option_greek(SESSION, "NIFTY", EXPIRY, http_post=t.post)

    def test_transport_failure_is_unavailable_not_empty(self):
        def boom(*a, **k):
            raise OSError("network down")
        with self.assertRaises(prov.ProviderUnavailable):
            prov.fetch_option_greek(SESSION, "NIFTY", EXPIRY, http_post=boom)

    def test_provider_status_false_is_not_data(self):
        t = FakeTransport().on(prov.OPTION_GREEK_PATH,
                               FakeResponse(200, {"status": False, "message": "no entitlement"}))
        with self.assertRaises(prov.ProviderMalformed):
            prov.fetch_option_greek(SESSION, "NIFTY", EXPIRY, http_post=t.post)

    def test_no_retry_on_failure(self):
        t = FakeTransport().on(prov.OPTION_GREEK_PATH, FakeResponse(500, {}))
        with self.assertRaises(prov.ProviderUnavailable):
            prov.fetch_option_greek(SESSION, "NIFTY", EXPIRY, http_post=t.post)
        self.assertEqual(len(t.calls), 1, "the adapter must make exactly one attempt")

    def test_render_expiry_matches_master_format(self):
        self.assertEqual(prov.render_expiry(date(2026, 12, 29)), "29DEC2026")
        self.assertEqual(prov.render_expiry(date(2026, 7, 7)), "07JUL2026")


# ===========================================================================
# Stage 1 -- FULL quote adapter
# ===========================================================================

class TestQuoteAdapter(unittest.TestCase):
    def test_oidata_named_oi_is_preserved(self):
        t = FakeTransport().on(prov.QUOTE_PATH, quote_body(("900001",)))
        rows = prov.fetch_quote_full(SESSION, ["900001"], http_post=t.post)
        self.assertEqual(rows[0]["oi"], 15000)
        self.assertEqual(rows[0]["token"], "900001")
        self.assertEqual(rows[0]["exchange"], "NFO")

    def test_zero_oi_is_zero_not_null(self):
        body = {"status": True, "data": [{"symbolToken": "900001", "ltp": 10.0, "oi": 0}]}
        t = FakeTransport().on(prov.QUOTE_PATH, FakeResponse(200, body))
        rows = prov.fetch_quote_full(SESSION, ["900001"], http_post=t.post)
        self.assertEqual(rows[0]["oi"], 0, "a real zero OI must stay 0")
        self.assertNotIn("iv", rows[0], "quote rows carry no IV field at all")

    def test_missing_and_zero_prices_are_null(self):
        body = {"status": True, "data": [{"symbolToken": "900001", "ltp": 0,
                                          "bidprice": 0, "askprice": -1}]}
        t = FakeTransport().on(prov.QUOTE_PATH, FakeResponse(200, body))
        rows = prov.fetch_quote_full(SESSION, ["900001"], http_post=t.post)
        for field in ("ltp", "bid", "ask"):
            self.assertIsNone(rows[0][field], "%s must be null, never 0" % field)

    def test_percentage_is_kept_verbatim(self):
        t = FakeTransport().on(prov.QUOTE_PATH, quote_body(("900001",)))
        rows = prov.fetch_quote_full(SESSION, ["900001"], http_post=t.post)
        self.assertEqual(rows[0]["oi_change_percent"], 2.5)
        self.assertIsNone(rows[0]["oi_change"],
                          "absolute OI change is never derived in the adapter")

    def test_request_uses_full_mode_and_nfo(self):
        t = FakeTransport().on(prov.QUOTE_PATH, quote_body())
        prov.fetch_quote_full(SESSION, ["900001", "900002"], http_post=t.post)
        self.assertEqual(t.calls[0]["json"],
                         {"mode": "FULL", "exchangeTokens": {"NFO": ["900001", "900002"]}})

    def test_empty_token_list_makes_no_call(self):
        t = FakeTransport()
        self.assertEqual(prov.fetch_quote_full(SESSION, [], http_post=t.post), [])
        self.assertEqual(t.calls, [])

    def test_batching(self):
        self.assertEqual(prov.chunked(list("abcdef"), 4), [["a", "b", "c", "d"], ["e", "f"]])
        self.assertEqual(prov.MAX_QUOTE_TOKENS_PER_CALL, 50)


# ===========================================================================
# Stage 2 -- merge
# ===========================================================================

def _contracts(monkeypatch):
    master = svc._master(require_fresh=False)
    ladder = master.strikes("NIFTY", EXPIRY)
    out = {}
    for strike in ladder:
        for opt in ("CE", "PE"):
            contract = master.contract("NIFTY", EXPIRY, strike, opt)
            if contract is not None:
                out[(round(float(strike), 4), opt)] = contract
    return out


class TestMerge(unittest.TestCase):
    @pytest.fixture(autouse=True)
    def _env(self, master_env, monkeypatch):
        monkeypatch.setattr(svc, "now_ist_date", lambda: AS_OF)
        yield

    def setUp(self):
        self.master = svc._master(require_fresh=False)
        self.contracts = _contracts(None)
        self.assertGreaterEqual(len(self.contracts), 6)

    def _greeks(self):
        return [
            {"strike": 24000.0, "option_type": "CE", "iv": 14.25, "delta": 0.52,
             "gamma": 0.0012, "theta": -3.1, "vega": 11.5, "volume": 1200,
             "expiry_raw": "29DEC2026", "underlying_raw": "NIFTY",
             "token": None, "timestamp": None, "source": "optionGreek", "issues": []},
            {"strike": 24000.0, "option_type": "PE", "iv": 15.1, "delta": -0.48,
             "gamma": 0.0011, "theta": -3.0, "vega": 10.9, "volume": 900,
             "expiry_raw": "29DEC2026", "underlying_raw": "NIFTY",
             "token": None, "timestamp": None, "source": "optionGreek", "issues": []},
        ]

    def test_identity_comes_from_the_master_not_the_provider(self):
        out = merge.merge_chain(underlying="NIFTY", expiry=EXPIRY,
                                contracts=self.contracts, greeks_rows=self._greeks(),
                                quote_rows=[], as_of=AS_OF)
        ce = out["rows"][0]["ce"]
        self.assertEqual(ce["token"], self.contracts[(24000.0, "CE")].token)
        self.assertEqual(ce["symbol"], "NIFTY29DEC2624000CE")
        self.assertEqual(ce["option_type"], "CE")

    def test_duplicate_greeks_rows_are_counted_first_wins(self):
        rows = self._greeks() + [dict(self._greeks()[0], iv=99.0)]
        out = merge.merge_chain(underlying="NIFTY", expiry=EXPIRY,
                                contracts=self.contracts, greeks_rows=rows, as_of=AS_OF)
        self.assertEqual(out["issues"].get("greeks_duplicate_contract"), 1)
        self.assertAlmostEqual(out["rows"][0]["ce"]["iv"], 14.25)

    def test_wrong_underlying_or_expiry_rows_are_rejected(self):
        bad = [
            dict(self._greeks()[0], underlying_raw="BANKNIFTY"),
            dict(self._greeks()[1], expiry_raw="31DEC2026"),
        ]
        out = merge.merge_chain(underlying="NIFTY", expiry=EXPIRY,
                                contracts=self.contracts, greeks_rows=bad, as_of=AS_OF)
        self.assertEqual(out["issues"].get("greeks_underlying_mismatch"), 1)
        self.assertEqual(out["issues"].get("greeks_expiry_mismatch"), 1)
        self.assertIsNone(out["rows"][0]["ce"]["iv"])
        self.assertIsNone(out["rows"][0]["pe"]["iv"])

    def test_quote_rows_join_by_token(self):
        token = self.contracts[(24000.0, "CE")].token
        quotes = [{"token": token, "ltp": 120.5, "oi": 0, "volume": 4000,
                   "bid": 120.0, "ask": 121.0, "oi_change_percent": 2.5}]
        out = merge.merge_chain(underlying="NIFTY", expiry=EXPIRY,
                                contracts=self.contracts, greeks_rows=self._greeks(),
                                quote_rows=quotes, as_of=AS_OF)
        ce = out["rows"][0]["ce"]
        self.assertEqual(ce["quote_state"], "live")
        self.assertEqual(ce["oi"], 0, "zero OI must not become null")
        self.assertEqual(ce["ltp"], 120.5)
        self.assertIsNone(out["rows"][0]["pe"]["ltp"], "the PE had no quote row")

    def test_unmatched_quote_token_is_counted(self):
        out = merge.merge_chain(underlying="NIFTY", expiry=EXPIRY,
                                contracts=self.contracts,
                                quote_rows=[{"token": "does-not-exist", "ltp": 1.0}],
                                as_of=AS_OF)
        self.assertEqual(out["issues"].get("quote_row_unmatched_token"), 1)

    def test_missing_side_stays_null(self):
        out = merge.merge_chain(underlying="NIFTY", expiry=EXPIRY,
                                contracts=self.contracts, as_of=AS_OF)
        for row in out["rows"]:
            for side_name in ("ce", "pe"):
                side = row[side_name]
                if side is None:
                    continue
                self.assertEqual(side["quote_state"], "unavailable")
                for field in ("ltp", "oi", "iv", "delta"):
                    self.assertIsNone(side[field])

    def test_oi_change_without_previous_snapshot_is_null(self):
        token = self.contracts[(24000.0, "CE")].token
        out = merge.merge_chain(underlying="NIFTY", expiry=EXPIRY,
                                contracts=self.contracts,
                                quote_rows=[{"token": token, "oi": 15000}],
                                as_of=AS_OF, session="sess-a")
        self.assertIsNone(out["rows"][0]["ce"]["oi_change"])

    def test_oi_change_requires_same_day_and_session(self):
        key = (24000.0, "CE")
        token = self.contracts[key].token
        quotes = [{"token": token, "oi": 15000}]

        same = merge.OiSnapshot(day=AS_OF, session="sess-a", oi={key: 12000})
        out = merge.merge_chain(underlying="NIFTY", expiry=EXPIRY, contracts=self.contracts,
                                quote_rows=quotes, as_of=AS_OF, session="sess-a",
                                previous_snapshot=same)
        self.assertEqual(out["rows"][0]["ce"]["oi_change"], 3000)

        other_day = merge.OiSnapshot(day=date(2026, 10, 31), session="sess-a", oi={key: 12000})
        out = merge.merge_chain(underlying="NIFTY", expiry=EXPIRY, contracts=self.contracts,
                                quote_rows=quotes, as_of=AS_OF, session="sess-a",
                                previous_snapshot=other_day)
        self.assertIsNone(out["rows"][0]["ce"]["oi_change"], "never mix trading days")

        other_session = merge.OiSnapshot(day=AS_OF, session="sess-b", oi={key: 12000})
        out = merge.merge_chain(underlying="NIFTY", expiry=EXPIRY, contracts=self.contracts,
                                quote_rows=quotes, as_of=AS_OF, session="sess-a",
                                previous_snapshot=other_session)
        self.assertIsNone(out["rows"][0]["ce"]["oi_change"], "never mix provider sessions")

    def test_greeks_are_grouped_and_flat(self):
        out = merge.merge_chain(underlying="NIFTY", expiry=EXPIRY,
                                contracts=self.contracts, greeks_rows=self._greeks(),
                                as_of=AS_OF)
        ce = out["rows"][0]["ce"]
        self.assertEqual(ce["greeks"], {"delta": 0.52, "gamma": 0.0012,
                                        "theta": -3.1, "vega": 11.5})
        self.assertEqual(ce["delta"], 0.52)


# ===========================================================================
# Stage 3 -- cache isolation and mutation safety
# ===========================================================================

class TestCacheIsolation(unittest.TestCase):
    @pytest.fixture(autouse=True)
    def _env(self, master_env, monkeypatch):
        monkeypatch.setenv(svc.OPTIONS_ENABLED_ENV, "1")
        monkeypatch.setenv(svc.OPTIONS_DATA_MODE_ENV, "mock")
        monkeypatch.setenv(live.LIVE_CACHE_TTL_ENV, "20")
        monkeypatch.setattr(svc, "now_ist_date", lambda: AS_OF)
        svc.reset_chain_cache()
        live.reset_live_cache()
        yield
        svc.reset_chain_cache()
        live.reset_live_cache()

    def test_mock_cache_hit_is_a_deep_copy(self):
        first = svc.chain("NIFTY", EXPIRY)
        first["strikes"][0]["ce"]["ltp"] = 999999.0     # caller mutates its response
        hit = svc.chain("NIFTY", EXPIRY)
        self.assertTrue(hit["cache"]["hit"])
        self.assertNotEqual(hit["strikes"][0]["ce"]["ltp"], 999999.0,
                            "mutating a response must not poison the cache")

    def test_live_cache_is_a_separate_namespace(self):
        live.reset_live_cache()
        svc.reset_chain_cache()
        live._remember_live("NIFTY", EXPIRY, 20, {"mode": "live", "strikes": []})
        self.assertEqual(live.live_cache_info()["entries"], 1)
        self.assertEqual(svc.chain_cache_info()["entries"], 0,
                         "a live write must never appear in the mock namespace")
        self.assertIsNone(svc.cached_chain("NIFTY", EXPIRY))

    def test_live_key_includes_underlying_expiry_and_window(self):
        a = live._live_key("NIFTY", EXPIRY, 20)
        self.assertNotEqual(a, live._live_key("BANKNIFTY", EXPIRY, 20))
        self.assertNotEqual(a, live._live_key("NIFTY", date(2027, 1, 26), 20))
        self.assertNotEqual(a, live._live_key("NIFTY", EXPIRY, 5))
        self.assertTrue(a.startswith("live:"))

    def test_ttl_zero_disables_caching(self):
        previous = os.environ.get(live.LIVE_CACHE_TTL_ENV)
        os.environ[live.LIVE_CACHE_TTL_ENV] = "0"
        try:
            self.assertEqual(live.live_cache_ttl(), 0.0)
            live._remember_live("NIFTY", EXPIRY, 20, {"mode": "live"})
            self.assertIsNone(live.cached_live("NIFTY", EXPIRY, 20),
                              "TTL 0 must never serve a cached body")
        finally:
            if previous is None:
                os.environ.pop(live.LIVE_CACHE_TTL_ENV, None)
            else:
                os.environ[live.LIVE_CACHE_TTL_ENV] = previous

    def test_expired_live_entry_is_removed_not_served(self):
        live._remember_live("NIFTY", EXPIRY, 20, {"mode": "live", "strikes": []})
        key = live._live_key("NIFTY", EXPIRY, 20)
        with live._LIVE_LOCK:
            stored_at, body = live._LIVE_CACHE[key]
            live._LIVE_CACHE[key] = (stored_at - 3600, body)
        self.assertIsNone(live.cached_live("NIFTY", EXPIRY, 20))

    def test_live_hit_reports_age_and_is_mutation_safe(self):
        live._remember_live("NIFTY", EXPIRY, 20, {"mode": "live", "strikes": [{"strike": 1}]})
        first = live.cached_live("NIFTY", EXPIRY, 20)
        self.assertTrue(first["cache"]["hit"])
        self.assertIn("data_age_sec", first)
        first["strikes"][0]["strike"] = 999
        second = live.cached_live("NIFTY", EXPIRY, 20)
        self.assertEqual(second["strikes"][0]["strike"], 1)

    def test_mock_payload_is_still_labelled_mock(self):
        payload = svc.chain("NIFTY", EXPIRY)
        self.assertEqual(payload["mode"], "mock")
        self.assertIn("MOCK DATA", payload["note"])
        self.assertNotIn("provider_state", payload)


# ===========================================================================
# Stage 1-3 integration: live_chain end to end (fake transport)
# ===========================================================================

class TestLiveChain(unittest.TestCase):
    @pytest.fixture(autouse=True)
    def _env(self, master_env, monkeypatch, tmp_path):
        _live_env(tmp_path, monkeypatch)
        monkeypatch.setattr(svc, "now_ist_date", lambda: AS_OF)
        svc.reset_chain_cache()
        live.reset_live_cache()
        live.reset_snapshots()
        yield
        for var in (svc.OPTIONS_ENABLED_ENV, svc.OPTIONS_DATA_MODE_ENV,
                    svc.OPTIONS_LIVE_AUTHORIZED_ENV, live.LIVE_CACHE_TTL_ENV,
                    live.LIVE_VERIFIED_ENV):
            monkeypatch.delenv(var, raising=False)
        svc.reset_chain_cache()
        live.reset_live_cache()
        live.reset_snapshots()

    def _transport(self):
        tokens = [str(c.token) for c in _contracts(None).values()]
        return (FakeTransport()
                .on(prov.OPTION_GREEK_PATH, greeks_body())
                .on(prov.QUOTE_PATH, quote_body(tokens[:2])))

    def test_live_payload_shape_and_labelling(self):
        t = self._transport()
        payload = live.live_chain("NIFTY", EXPIRY, session=SESSION, http_post=t.post)
        self.assertEqual(payload["mode"], "live")
        self.assertFalse(payload["mock"])
        self.assertEqual(payload["provider_state"], "live_unverified")
        self.assertEqual(payload["source"], "angelone:optionGreek+quote_full")
        self.assertEqual(payload["strike_count"], 3)
        self.assertIn("as_of", payload)
        self.assertIn("provider_fetched_at", payload)
        self.assertIn("data_age_sec", payload)
        self.assertEqual(payload["cache"]["hit"], False)

    def test_live_never_returns_mock_on_provider_failure(self):
        t = FakeTransport().on(prov.OPTION_GREEK_PATH, FakeResponse(429, {}, "slow down"))
        with self.assertRaises(prov.ProviderThrottled):
            live.live_chain("NIFTY", EXPIRY, session=SESSION, http_post=t.post)

    def test_live_requires_authorization(self):
        previous = os.environ.pop(svc.OPTIONS_LIVE_AUTHORIZED_ENV, None)
        try:
            with self.assertRaises(svc.OptionsLiveNotAuthorized):
                live.live_chain("NIFTY", EXPIRY, session=SESSION,
                                http_post=FakeTransport().post)
        finally:
            if previous is not None:
                os.environ[svc.OPTIONS_LIVE_AUTHORIZED_ENV] = previous

    def test_live_requires_the_feature_flag(self):
        previous = os.environ.pop(svc.OPTIONS_ENABLED_ENV, None)
        os.environ[svc.OPTIONS_ENABLED_ENV] = "0"
        try:
            with self.assertRaises(svc.OptionsDisabled):
                live.live_chain("NIFTY", EXPIRY, session=SESSION,
                                http_post=FakeTransport().post)
        finally:
            if previous is not None:
                os.environ[svc.OPTIONS_ENABLED_ENV] = previous

    def test_second_call_is_served_from_the_live_cache(self):
        t = self._transport()
        first = live.live_chain("NIFTY", EXPIRY, session=SESSION, http_post=t.post)
        calls_after_first = len(t.calls)
        second = live.live_chain("NIFTY", EXPIRY, session=SESSION, http_post=t.post)
        self.assertTrue(second["cache"]["hit"])
        self.assertEqual(len(t.calls), calls_after_first,
                         "a cache hit must not call the provider again")
        self.assertEqual(first["strikes"], second["strikes"])

    def test_missing_provider_fields_remain_null(self):
        t = (FakeTransport()
             .on(prov.OPTION_GREEK_PATH, greeks_body(rows=[]))
             .on(prov.QUOTE_PATH, FakeResponse(200, {"status": True, "data": []})))
        payload = live.live_chain("NIFTY", EXPIRY, session=SESSION, http_post=t.post)
        self.assertEqual(payload["strike_count"], 3)
        for row in payload["strikes"]:
            for side_name in ("ce", "pe"):
                side = row[side_name]
                if side is None:
                    continue
                for field in ("ltp", "oi", "iv", "delta"):
                    self.assertIsNone(side[field])
                self.assertEqual(side["quote_state"], "unavailable")
        self.assertIn("ltp", payload["unavailable_fields"])

    def test_unauthorized_session_is_typed(self):
        with self.assertRaises(prov.ProviderNotAuthorized):
            live.live_chain("NIFTY", EXPIRY,
                            session=prov.ProviderSession(jwt_token="", api_key="k"),
                            http_post=FakeTransport().post)


if __name__ == "__main__":
    unittest.main()
