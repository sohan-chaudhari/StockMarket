"""TB-05 / IS-04 — prove the provenance hook is additive, correct and harmless.

The hook is a `Blueprint.after_request`, so it only fires for requests dispatched to
a blueprint — which is exactly how every analytics route is served. Each test builds a
throwaway blueprint that reuses the real hook function, so nothing touches the shared
`analytics_bp` and no engine cache is needed.
"""

import os
import sys
from datetime import datetime, timedelta, timezone

import pytest
from flask import Blueprint, Flask, jsonify, request

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from scripts.server import routes_analytics as ra  # noqa: E402


class _FakeSC:
    def __init__(self, greeks_age_secs=12):
        self.last_fetch_time = {"greeks": datetime.now() - timedelta(seconds=greeks_age_secs)}


class _FakeCache:
    def __init__(self, sc=None):
        self.symbols = {"NIFTY": sc} if sc else {}


def _make_client(handler, monkeypatch, cache):
    """A throwaway analytics-prefixed blueprint sharing the real hook."""
    monkeypatch.setattr(ra.engine_state, "cache", cache, raising=False)
    bp = Blueprint("probe", __name__, url_prefix="/api/analytics")
    bp.after_request(ra._attach_provenance)
    bp.route("/probe/<symbol>", methods=["GET", "POST"])(handler)
    app = Flask(__name__)
    app.register_blueprint(bp)
    return app.test_client()


class TestProvenanceHelpers:
    def test_iso_utc_treats_naive_as_host_local(self):
        # 2026-11-02: naive values come from datetime.now() on the host, which
        # is UTC in production. They must not be shifted by +5:30 as IST.
        naive = datetime(2026, 10, 29, 10, 0, 0)
        expected = naive.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
        assert ra._iso_utc(naive) == expected

    def test_iso_utc_passes_through_aware(self):
        assert ra._iso_utc(datetime(2026, 10, 29, 4, 30, tzinfo=timezone.utc)) == "2026-10-29T04:30:00Z"

    def test_iso_utc_returns_none_for_non_datetime(self):
        assert ra._iso_utc("not a datetime") is None
        assert ra._iso_utc(None) is None

    def test_missing_reason_error_payload_is_upstream_unavailable(self):
        assert ra._missing_reason({"error": "boom"}, True) == "upstream_unavailable"

    def test_missing_reason_without_cache_is_cold_cache(self):
        assert ra._missing_reason({"rows": [1]}, False) == "cold_cache"

    def test_missing_reason_empty_collection_is_no_data(self):
        assert ra._missing_reason({"rows": []}, True) == "no_data"
        assert ra._missing_reason({"strikes": {}}, True) == "no_data"

    def test_missing_reason_populated_payload_is_none(self):
        assert ra._missing_reason({"rows": [1, 2]}, True) is None


class TestProvenanceHook:
    def test_adds_provenance_without_touching_existing_keys(self, monkeypatch):
        client = _make_client(
            lambda symbol: jsonify({"symbol": symbol, "rows": [1, 2, 3]}),
            monkeypatch, _FakeCache(_FakeSC(12)),
        )
        res = client.get("/api/analytics/probe/NIFTY")
        body = res.get_json()
        assert res.status_code == 200
        assert body["symbol"] == "NIFTY" and body["rows"] == [1, 2, 3]
        prov = body["provenance"]
        assert prov["source"] == "engine_cache" and prov["live"] is True
        assert prov["as_of"].endswith("Z")
        assert prov["age_secs"] >= 10
        assert prov["stale"] is False
        assert prov["missing_reason"] is None
        assert res.headers["X-Data-As-Of"] == prov["as_of"]

    def test_marks_stale_when_chain_is_older_than_a_cycle(self, monkeypatch):
        client = _make_client(lambda symbol: jsonify({"symbol": symbol}), monkeypatch, _FakeCache(_FakeSC(400)))
        prov = client.get("/api/analytics/probe/NIFTY").get_json()["provenance"]
        assert prov["age_secs"] >= 390 and prov["stale"] is True

    def test_cold_cache_is_reported(self, monkeypatch):
        client = _make_client(lambda symbol: jsonify({"rows": []}), monkeypatch, None)
        prov = client.get("/api/analytics/probe/NIFTY").get_json()["provenance"]
        assert prov["source"] == "no_engine" and prov["live"] is False
        assert prov["missing_reason"] == "cold_cache"

    def test_error_status_keeps_status_and_gains_provenance(self, monkeypatch):
        client = _make_client(
            lambda symbol: (jsonify({"error": "Option chain not available"}), 503),
            monkeypatch, _FakeCache(_FakeSC()),
        )
        res = client.get("/api/analytics/probe/NIFTY")
        assert res.status_code == 503
        assert res.get_json()["provenance"]["missing_reason"] == "upstream_unavailable"

    def test_plain_text_responses_are_untouched(self, monkeypatch):
        client = _make_client(lambda symbol: ("plain text", 200), monkeypatch, _FakeCache(_FakeSC()))
        res = client.get("/api/analytics/probe/NIFTY")
        assert res.data == b"plain text"

    def test_post_is_not_stamped(self, monkeypatch):
        def handler(symbol):
            if request.method == "POST":
                return jsonify({"ok": True})
            return jsonify({"ok": True})

        client = _make_client(handler, monkeypatch, _FakeCache(_FakeSC()))
        assert "provenance" in client.get("/api/analytics/probe/NIFTY").get_json()
        # A POST is a mutation, not a read — it must not gain provenance.
        assert "provenance" not in client.post("/api/analytics/probe/NIFTY").get_json()

    def test_never_raises_when_the_cache_is_hostile(self, monkeypatch):
        class Hostile:
            @property
            def symbols(self):
                raise RuntimeError("boom")

        client = _make_client(lambda symbol: jsonify({"rows": [1]}), monkeypatch, Hostile())
        res = client.get("/api/analytics/probe/NIFTY")
        assert res.status_code == 200
        assert res.get_json()["rows"] == [1]
