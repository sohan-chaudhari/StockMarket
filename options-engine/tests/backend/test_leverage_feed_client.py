"""ENGINE_FEED=leverage: backend payload -> engine (AngelOne-shaped) data."""
from datetime import datetime

import pytz

from src.api import leverage_feed_client as feed

IST = pytz.timezone("Asia/Kolkata")

PAYLOAD = {
    "expiry": "2026-12-15",
    "is_expired": False,
    "strikes": [
        {"strike": 25900.0,
         "ce": {"token": "52814", "ltp": 94.2, "oi": 12316915, "volume": 614081910, "iv": 13.78,
                "bid": 93.1, "ask": 94.0, "prev_close": 166.55,
                "delta": 0.5788, "gamma": 0.0021, "theta": -39.43, "vega": 5.309},
         "pe": {"token": "52815", "ltp": 0, "oi": 7388550, "iv": 21.26,
                "greeks": {"delta": -0.4475, "gamma": 0.0014, "theta": -54.83, "vega": 5.37}}},
        {"strike": 26000.0, "ce": {}, "pe": None},
    ],
}


def test_expiry_format_round_trip():
    assert feed.to_angel_expiry("2026-12-15") == "15DEC2026"
    assert feed.from_angel_expiry("15dec2026") == "2026-12-15"


def test_chain_to_contracts_shape():
    rows = feed.chain_to_contracts(PAYLOAD, "NIFTY")
    assert [(r["optionType"], r["token"]) for r in rows] == [("CE", "52814"), ("PE", "52815")]
    ce, pe = rows
    assert ce["expiry"] == "15DEC2026" and float(ce["strikePrice"]) == 25900.0
    assert float(ce["delta"]) == 0.5788 and float(ce["impliedVolatility"]) == 13.78
    assert float(pe["delta"]) == -0.4475          # falls back to the nested greeks dict


def test_market_data_skips_unpriced_and_never_reports_oi_change():
    md = feed.chain_market_data(PAYLOAD)
    assert set(md) == {"52814"}                   # PE has ltp 0 -> not reported
    assert md["52814"]["ltp"] == 94.2 and md["52814"]["oi"] == 12316915
    assert md["52814"]["oi_change"] == 0


def test_session_window():
    mon = IST.localize(datetime(2026, 12, 14, 9, 15))
    assert feed.in_session(mon)
    assert not feed.in_session(mon.replace(hour=9, minute=14))
    assert not feed.in_session(mon.replace(hour=15, minute=30))   # no post-close ticks
    assert not feed.in_session(IST.localize(datetime(2026, 12, 12, 11, 0)))  # Saturday


def test_spot_ticks_are_paise_and_only_in_session(monkeypatch):
    c = feed.LeverageFeedClient.__new__(feed.LeverageFeedClient)
    c._last_spot = {}
    got = []
    c.on_tick_callback = got.extend
    c._post = lambda path, body: {"NIFTY": {"current_price": 25931.5}, "BANKNIFTY": {"current_price": 0}}
    monkeypatch.setattr(feed, "in_session", lambda now=None: False)
    assert c.poll_spot_once() == [] and got == []
    ticks = c.poll_spot_once(force=True)
    assert ticks == got and len(ticks) == 1
    assert ticks[0]["token"] == "99926000" and ticks[0]["ltp"] == 2593150


def test_feed_mode_disables_angelone_only_jobs(monkeypatch):
    from scripts.engine import job_registry

    class _Eng:
        def __getattr__(self, name):
            return self
        def __call__(self, *a, **k):
            return None

    monkeypatch.setenv("ENGINE_FEED", "leverage")
    sched = job_registry.create_scheduler(_Eng(), {})
    ids = {j.id for j in sched.get_jobs()}
    assert not ids & set(job_registry.FEED_DISABLED_JOBS)
    assert "signal_cycle" in ids
    assert sched.get_job("fetch_greeks").trigger.interval.total_seconds() == 20


def test_futures_tokens_answered_from_backend_others_stay_missing():
    import threading
    c = feed.LeverageFeedClient.__new__(feed.LeverageFeedClient)
    c._lock = threading.Lock()
    c._md = {"111": {"ltp": 5.0}}
    quotes = {"NIFTY": {"token": "58875", "ltp": 26010.5, "oi": 14500000, "volume": 90000},
              "BANKNIFTY": {"token": "58872", "ltp": 0, "oi": 0}}
    c._get = lambda path, **p: quotes[p["underlying"]]
    out = c.get_batch_market_data("NFO", ["111", "58875", "58872", "999"])
    assert out["111"] == {"ltp": 5.0}
    assert out["58875"]["oi"] == 14500000 and out["58875"]["ltp"] == 26010.5
    assert "58872" not in out and "999" not in out      # unpriced / unknown


def test_futures_oi_job_runs_in_feed_mode(monkeypatch):
    from scripts.engine import job_registry
    assert "fetch_futures_oi" not in job_registry.FEED_DISABLED_JOBS
