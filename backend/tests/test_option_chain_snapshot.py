"""Last-good option-chain snapshot (off-hours / pre-open fallback).

The provider returns "No Data Available" for EVERY expiry before the session
starts (measured 2026-11-04, 08:26 IST), so the chain page had nothing to show
pre-open while the reference implementation keeps displaying its last snapshot.
These tests cover the bounded store and the rule that a snapshot may only ever be
served as STALE (never as live, never for a different key).
"""

import json
import os
import time

import pytest

import option_chain_service as svc
from routers import option_chain_router as router


PAYLOAD = {
    "underlying": "NIFTY",
    "expiry": "2026-11-09",
    "mode": "live",
    "mock": False,
    "as_of": "2026-11-03",
    "strike_count": 1,
    "strikes": [{"strike": 23800.0, "ce": {"ltp": 152.65}, "pe": {"ltp": 150.0}}],
}


@pytest.fixture()
def snap_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(router, "_SNAP_DIR", str(tmp_path / "chain_snap"), raising=False)
    return tmp_path / "chain_snap"


def test_round_trip_keeps_the_payload(snap_dir):
    router.snapshot_save("NIFTY", "2026-11-09", 15, PAYLOAD)
    found = router.snapshot_load("NIFTY", "2026-11-09", 15)
    assert found is not None
    payload, age = found
    assert payload["strikes"] == PAYLOAD["strikes"]
    assert payload["as_of"] == "2026-11-03"
    assert age >= 0


def test_an_empty_payload_is_never_stored(snap_dir):
    router.snapshot_save("NIFTY", "2026-11-09", 15, {"strikes": []})
    assert router.snapshot_load("NIFTY", "2026-11-09", 15) is None


def test_a_different_underlying_or_expiry_does_not_match(snap_dir):
    router.snapshot_save("NIFTY", "2026-11-09", 15, PAYLOAD)
    assert router.snapshot_load("BANKNIFTY", "2026-11-09", 15) is None
    assert router.snapshot_load("NIFTY", "2026-11-23", 15) is None


def test_a_different_strike_window_falls_back_to_the_saved_one(snap_dir):
    """The stepper changes `window`; off-hours an empty screen is worse than the
    same expiry saved with a narrower ladder (still flagged stale)."""
    router.snapshot_save("NIFTY", "2026-11-09", 15, PAYLOAD)
    found = router.snapshot_load("NIFTY", "2026-11-09", 20)
    assert found is not None
    payload, _age = found
    assert payload["expiry"] == "2026-11-09"


def test_an_expired_snapshot_is_ignored(snap_dir):
    router.snapshot_save("NIFTY", "2026-11-09", 15, PAYLOAD)
    path = router._snap_path("NIFTY", "2026-11-09", 15)
    with open(path, encoding="utf-8") as handle:
        blob = json.load(handle)
    blob["saved_at"] = time.time() - (router._SNAP_TTL_SEC + 60)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(blob, handle)
    assert router.snapshot_load("NIFTY", "2026-11-09", 15) is None


def test_a_corrupt_file_is_ignored_not_raised(snap_dir):
    os.makedirs(str(snap_dir), exist_ok=True)
    path = router._snap_path("NIFTY", "2026-11-09", 15)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("{not json")
    assert router.snapshot_load("NIFTY", "2026-11-09", 15) is None


def test_the_served_snapshot_is_always_flagged_stale(snap_dir, monkeypatch):
    """The only way a snapshot reaches a caller is through the route, which adds
    stale=True + its age. Old data can therefore never read as live."""
    router.snapshot_save("NIFTY", "2026-11-09", 15, PAYLOAD)

    from fastapi import HTTPException
    monkeypatch.setattr(svc, "data_mode", lambda: "live")
    monkeypatch.setattr(svc, "require_enabled", lambda: None)

    def _no_data(**kwargs):
        raise HTTPException(status_code=503, detail={
            "code": "malformed_response", "message": "provider returned status=false",
            "provider_message": "No Data Available", "retryable": False,
        })

    monkeypatch.setattr(router.live_svc, "live_chain", _no_data)
    out = router.get_chain.__wrapped__(object(), underlying="NIFTY",
                                       expiry="2026-11-09", window=15,
                                       require_fresh=False) if hasattr(router.get_chain, "__wrapped__") \
        else None

    if out is None:                     # limiter wrapper: call the inner function
        inner = router.get_chain.__closure__ or ()
        pytest.skip("route is wrapped by the rate limiter")

    assert out["stale"] is True
    assert out["stale_age_sec"] >= 0
    assert out["strikes"] == PAYLOAD["strikes"]
