"""Phase 1 -- Option Chain HTTP API (instrument foundation).

Covers the five endpoints, the HTTP error mapping, the master-freshness
contract, and the two safety properties that matter most:

  * every resolved contract is **NFO / OPTIDX** (never an NSE cash fallback);
  * every date-sensitive decision uses the **IST** trading date.

Fully offline: a synthetic instrument master is written to a temp directory and
``OPTIONS_MASTER_PATH`` points the service at it. No provider call, no
credentials, no database.

Skipped automatically when FastAPI is unavailable (the Python 3.10 sandbox used
for the instrument-suite run has no third-party packages).
"""
import json
import os
import time
import unittest
from datetime import date, datetime, timedelta

# This module is pytest-style (fixtures), but it must also behave sanely under
# `unittest discover` and inside the dependency-free Python 3.10 sandbox used
# for the instrument-suite run. Both runners honour SkipTest raised at import
# time, so the module skips instead of erroring where FastAPI/pytest are absent.
try:
    import pytest
except ImportError:                              # pragma: no cover - sandbox
    raise unittest.SkipTest("option-chain API tests require pytest")

try:
    import fastapi  # noqa: F401
except ImportError:                              # pragma: no cover - sandbox
    raise unittest.SkipTest("option-chain API tests require FastAPI")

from fastapi import FastAPI  # noqa: E402
from fastapi.responses import JSONResponse  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from slowapi.errors import RateLimitExceeded  # noqa: E402

import option_chain_service as svc  # noqa: E402
import option_instruments as oi  # noqa: E402
from routers.option_chain_router import router as option_router  # noqa: E402
from rate_limiter import limiter  # noqa: E402

AS_OF = date(2026, 11, 1)

_MONTH_ABBR = ("JAN", "FEB", "MAR", "APR", "MAY", "JUN",
               "JUL", "AUG", "SEP", "OCT", "NOV", "DEC")


def _row(underlying, expiry, strike, option_type="CE", token=None):
    """One synthetic OPTIDX master row (Angel One master shape, x100 strike)."""
    return {
        "token": token or str(70000 + strike % 1000),        "symbol": "%s%02d%s%02d%d%s"
        % (underlying, expiry.day, _MONTH_ABBR[expiry.month - 1], expiry.year % 100,
           strike, option_type),
        "name": underlying,
        "expiry": "%02d%s%04d" % (expiry.day, _MONTH_ABBR[expiry.month - 1], expiry.year),
        "strike": "%d.000000" % (strike * 100),
        "lotsize": "65" if underlying == "NIFTY" else "30",
        "instrumenttype": "OPTIDX",
        "exch_seg": "NFO",
    }


def _master_rows():
    rows = []
    for expiry, strikes in (
        (date(2026, 11, 24), (24000, 24100, 24200)),
        (date(2026, 12, 29), (24000, 25000)),
        (date(2026, 6, 16), (23000,)),            # expired before AS_OF
    ):
        for strike in strikes:
            for option_type in ("CE", "PE"):
                rows.append(_row("NIFTY", expiry, strike, option_type,
                                 token="1%03d%d%02d" % (strike % 1000,
                                                        1 if option_type == "PE" else 0,
                                                        expiry.month)))
    rows.append(_row("BANKNIFTY", date(2026, 11, 26), 54000, "CE", token="800001"))
    rows.append(_row("BANKNIFTY", date(2026, 11, 26), 54000, "PE", token="800002"))
    # noise that must never be served
    rows.append({"token": "2885", "symbol": "RELIANCE-EQ", "name": "RELIANCE",
                 "expiry": "", "strike": "", "lotsize": "", "instrumenttype": "",
                 "exch_seg": "NSE"})
    return rows


@pytest.fixture()
def master_file(tmp_path):
    path = tmp_path / "instruments_cache.json"
    path.write_text(json.dumps(_master_rows()), encoding="utf-8")
    oi._reset_cache()
    return str(path)


@pytest.fixture()
def api(monkeypatch, master_file):
    """FastAPI app with only the options router, pointed at the temp master."""
    monkeypatch.setenv(svc.MASTER_PATH_ENV, master_file)
    # Phase 2B: the feature flag defaults OFF, so the API tests must switch it on.
    monkeypatch.setenv(svc.OPTIONS_ENABLED_ENV, "1")
    monkeypatch.setenv(svc.OPTIONS_DATA_MODE_ENV, "mock")
    monkeypatch.setattr(svc, "now_ist_date", lambda: AS_OF)   # deterministic IST date
    oi._reset_cache()

    app = FastAPI()
    app.state.limiter = limiter
    app.add_exception_handler(
        RateLimitExceeded,
        lambda request, exc: JSONResponse(
            status_code=429, content={"detail": "rate limit exceeded"}
        ),
    )
    app.include_router(option_router, prefix="/api/options")
    client = TestClient(app)
    yield client
    oi._reset_cache()


# --------------------------------------------------------------------------
# /underlyings
# --------------------------------------------------------------------------


def test_underlyings_lists_supported_indices(api):
    response = api.get("/api/options/underlyings")
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["as_of"] == "2026-11-01"
    assert body["exch_seg"] == "NFO"
    assert body["instrument_type"] == "OPTIDX"
    assert body["count"] == 2

    by_name = {item["underlying"]: item for item in body["underlyings"]}
    assert set(by_name) == {"NIFTY", "BANKNIFTY"}
    assert by_name["NIFTY"]["nearest_expiry"] == "2026-11-24"
    assert by_name["NIFTY"]["expiry_count"] == 2, "the expired 16JUN is excluded"
    assert by_name["NIFTY"]["lot_size"] == 65
    assert by_name["BANKNIFTY"]["lot_size"] == 30
    assert all(item["has_expiries"] for item in body["underlyings"])


def test_every_response_carries_a_master_block(api):
    for path in ("/api/options/underlyings", "/api/options/expiries?underlying=NIFTY",
                 "/api/options/master/freshness"):
        body = api.get(path).json()
        assert "master" in body, path
        assert isinstance(body["master"]["usable"], bool), path
        assert "is_stale" in body["master"], path


# --------------------------------------------------------------------------
# /expiries
# --------------------------------------------------------------------------


def test_expiries_future_only_and_ascending(api):
    body = api.get("/api/options/expiries?underlying=NIFTY").json()
    assert body["underlying"] == "NIFTY"
    assert body["expiries"] == ["2026-11-24", "2026-12-29"]
    assert body["count"] == 2
    assert body["include_expired"] is False


def test_expiries_can_include_expired(api):
    body = api.get("/api/options/expiries?underlying=NIFTY&include_expired=true").json()
    assert body["expiries"] == ["2026-06-16", "2026-11-24", "2026-12-29"]


def test_expiries_unsupported_underlying_is_400(api):
    response = api.get("/api/options/expiries?underlying=FINNIFTY")
    assert response.status_code == 400
    assert "FINNIFTY" in response.json()["detail"]


# --------------------------------------------------------------------------
# /strikes
# --------------------------------------------------------------------------


def test_strikes_ordered_ladder(api):
    body = api.get("/api/options/strikes?underlying=NIFTY&expiry=2026-11-24").json()
    assert body["strikes"] == [24000.0, 24100.0, 24200.0]
    assert body["count"] == 3
    assert body["is_expired"] is False


def test_strikes_accepts_alternate_expiry_formats(api):
    for form in ("24NOV2026", "24NOV26", "2026-11-24"):
        response = api.get("/api/options/strikes?underlying=NIFTY&expiry=%s" % form)
        assert response.status_code == 200, form
        assert response.json()["strikes"] == [24000.0, 24100.0, 24200.0], form


def test_strikes_unknown_expiry_is_404(api):
    response = api.get("/api/options/strikes?underlying=NIFTY&expiry=2027-01-26")
    assert response.status_code == 404
    assert "no expiry" in response.json()["detail"]


def test_strikes_unparseable_expiry_is_400(api):
    response = api.get("/api/options/strikes?underlying=NIFTY&expiry=not-a-date")
    assert response.status_code == 400


# --------------------------------------------------------------------------
# /contract
# --------------------------------------------------------------------------


def test_contract_by_symbol_returns_full_metadata(api):
    body = api.get("/api/options/contract?symbol=NIFTY24NOV2624000CE").json()
    contract = body["contract"]
    assert contract["symbol"] == "NIFTY24NOV2624000CE"
    assert contract["underlying"] == "NIFTY"
    assert contract["expiry"] == "2026-11-24"
    assert contract["strike"] == 24000.0
    assert contract["option_type"] == "CE"
    assert contract["exch_seg"] == "NFO", "must be NFO, never NSE cash"
    assert contract["instrument_type"] == "OPTIDX"
    assert contract["token"]
    assert body["is_expired"] is False
    assert body["days_to_expiry"] == 23


def test_contract_by_discriminators_matches_symbol_lookup(api):
    by_symbol = api.get("/api/options/contract?symbol=NIFTY24NOV2624000PE").json()
    by_fields = api.get(
        "/api/options/contract?underlying=NIFTY&expiry=2026-11-24&strike=24000&option_type=PE"
    ).json()
    assert by_fields["contract"]["token"] == by_symbol["contract"]["token"]
    assert by_fields["contract"]["option_type"] == "PE"


def test_contract_expired_contract_still_resolves(api):
    body = api.get("/api/options/contract?symbol=NIFTY16JUN2623000CE").json()
    assert body["contract"]["expiry"] == "2026-06-16"
    assert body["is_expired"] is True
    assert body["days_to_expiry"] < 0


def test_contract_unknown_but_well_formed_is_404(api):
    response = api.get("/api/options/contract?symbol=NIFTY24NOV2629900CE")
    assert response.status_code == 404
    assert "not in the instrument master" in response.json()["detail"]


def test_contract_malformed_symbol_is_400(api):
    for bad in ("NIFTYBAD", "RELIANCE-EQ", "NIFTY24NOV2624000XX", "TSLA24NOV2624000CE"):
        response = api.get("/api/options/contract?symbol=%s" % bad)
        assert response.status_code == 400, "%s -> %s" % (bad, response.status_code)


def test_contract_missing_expiry_is_400(api):
    response = api.get(
        "/api/options/contract?underlying=NIFTY&strike=24000&option_type=CE"
    )
    assert response.status_code == 400
    assert "expiry is required" in response.json()["detail"]


def test_contract_non_numeric_strike_is_400(api):
    response = api.get(
        "/api/options/contract?underlying=NIFTY&expiry=2026-11-24&strike=abc&option_type=CE"
    )
    assert response.status_code == 400
    assert "numeric" in response.json()["detail"]


def test_contract_invalid_option_type_is_400(api):
    response = api.get(
        "/api/options/contract?underlying=NIFTY&expiry=2026-11-24&strike=24000&option_type=XX"
    )
    assert response.status_code == 400
    assert "CE" in response.json()["detail"]


def test_contract_unsupported_underlying_is_400(api):
    response = api.get(
        "/api/options/contract?underlying=RELIANCE&expiry=2026-11-24&strike=24000&option_type=CE"
    )
    assert response.status_code == 400


# --------------------------------------------------------------------------
# Safety: NFO only, never NSE cash
# --------------------------------------------------------------------------


def test_no_resolved_contract_ever_uses_nse_cash(api):
    symbols = [
        "NIFTY24NOV2624000CE", "NIFTY24NOV2624000PE",
        "NIFTY29DEC2625000PE", "BANKNIFTY26NOV2654000CE",
    ]
    for symbol in symbols:
        body = api.get("/api/options/contract?symbol=%s" % symbol).json()
        contract = body["contract"]
        assert contract["exch_seg"] == "NFO", symbol
        assert contract["instrument_type"] == "OPTIDX", symbol
        assert contract["token"].isdigit(), symbol


def test_equity_symbol_is_rejected_not_resolved(api):
    """RELIANCE-EQ exists in the master as NSE cash; it must never resolve here."""
    response = api.get("/api/options/contract?symbol=RELIANCE-EQ")
    assert response.status_code == 400


# --------------------------------------------------------------------------
# /master/freshness + 503 mapping
# --------------------------------------------------------------------------


def test_master_freshness_reports_usable_and_age(api):
    body = api.get("/api/options/master/freshness").json()
    master = body["master"]
    assert master["usable"] is True
    assert isinstance(master["is_stale"], bool)
    assert master["age_source"] in ("sidecar", "mtime")
    assert "expiry_gap_limits" in master
    assert body["path"].endswith("instruments_cache.json")


def test_master_freshness_cheap_mode_skips_content(api):
    body = api.get("/api/options/master/freshness?include_content=false").json()
    assert "expiry_gap_limits" not in body["master"], "content not assessed"
    assert isinstance(body["master"]["usable"], bool)


def test_missing_master_is_503_everywhere(api, monkeypatch, tmp_path):
    monkeypatch.setenv(svc.MASTER_PATH_ENV, str(tmp_path / "does_not_exist.json"))
    oi._reset_cache()
    for path in ("/api/options/underlyings", "/api/options/expiries?underlying=NIFTY",
                 "/api/options/master/freshness?require_fresh=true",
                 "/api/options/strikes?underlying=NIFTY&expiry=2026-11-24"):
        response = api.get(path)
        assert response.status_code == 503, "%s -> %s" % (path, response.status_code)
        assert "master" in response.json()["detail"].lower()


def test_stale_master_requires_fresh_is_503(api, master_file):
    stamp = time.time() - 500 * 3600.0
    os.utime(master_file, (stamp, stamp))
    oi._reset_cache()

    response = api.get("/api/options/underlyings?require_fresh=true")
    assert response.status_code == 503
    assert "stale" in response.json()["detail"].lower()

    # the same master without require_fresh is still served, flagged as stale
    ok = api.get("/api/options/underlyings")
    assert ok.status_code == 200
    assert ok.json()["master"]["is_stale"] is True
    assert ok.json()["master"]["usable"] is True


# --------------------------------------------------------------------------
# IST date semantics
# --------------------------------------------------------------------------


def test_dates_come_from_the_ist_clock_not_the_host(api, monkeypatch):
    """A UTC-derived datetime must not shift the expiry boundary."""
    shifted = datetime(2026, 11, 24, 23, 59)      # expiry day itself, late evening IST
    monkeypatch.setattr(svc, "now_ist_date", lambda: shifted.date())
    body = api.get("/api/options/expiries?underlying=NIFTY").json()
    assert body["as_of"] == "2026-11-24"
    assert "2026-11-24" in body["expiries"], "the expiry day itself must stay live"


def test_service_exposes_ist_helper():
    assert callable(svc.now_ist_date)
    assert isinstance(svc.now_ist_date(), date)
    assert svc.master_path().endswith("instruments_cache.json")
