"""Smoke tests — quick CI health check.

Verifies the Flask app boots and critical routes respond 200/503.
Uses mocked engine_state (matching test_health_endpoint.py pattern).
No database required.
"""

from unittest.mock import MagicMock, patch

import pytest


@pytest.fixture
def smoke_app():
    import threading

    import scripts.server.engine_state as es
    from scripts.engine.data_cache import DataCache
    es.cache = DataCache()
    es.cache._sse_event = threading.Event()
    es.cache.greeks_chain = []
    es.cache.live_prices = {}
    es.cache.live_prices_update_count = 0

    es.engine = MagicMock()
    es.engine.api_client = MagicMock()
    es.engine.api_client.get_active_expiries.return_value = []
    es.engine.api_token = "smoke_test_token"
    es.engine.db = MagicMock()
    es.engine.supported_indices = {"NIFTY": "99926000", "BANKNIFTY": "99926009"}
    es.engine.global_smc = None

    es._expiry_cache["expiries"] = []
    es._expiry_cache["time"] = 0

    class FakeScheduler:
        running = True
        def get_jobs(self):
            return []
        def shutdown(self, wait=False):
            pass

    es.scheduler = FakeScheduler()

    from flask import Flask

    from scripts.server.routes_health import register_routes as register_health_routes

    with patch("scripts.server.auth.require_auth", lambda f: f):
        from scripts.server.routes_control import register_routes as register_control
        from scripts.server.routes_data import register_routes as register_data
        from scripts.server.routes_signals import register_routes as register_signals
        from scripts.server.routes_status import register_routes as register_status

        app = Flask(__name__)
        register_health_routes(app)
        register_control(app)
        register_data(app)
        register_status(app)
        register_signals(app)

    @app.route("/api/test_error_404")
    def _test_404():
        from flask import jsonify
        return jsonify({"ok": False}), 404

    return app


def test_smoke_app_imports():
    from scripts.server.app_factory import create_app
    assert callable(create_app)


def test_smoke_health_route(smoke_app):
    with smoke_app.test_client() as client:
        resp = client.get("/api/health")
        assert resp.status_code in (200, 503)
        data = resp.get_json()
        assert "status" in data
        assert "components" in data


def test_smoke_ping_route(smoke_app):
    with smoke_app.test_client() as client:
        resp = client.get("/api/ping")
        assert resp.status_code == 200
        data = resp.get_json()
        assert data.get("ok") is True
        assert "t" in data


def test_smoke_option_chain_route(smoke_app):
    with smoke_app.test_client() as client:
        resp = client.get("/api/option_chain")
        assert resp.status_code == 200


def test_smoke_instruments_route(smoke_app):
    with smoke_app.test_client() as client:
        resp = client.get("/api/instruments")
        assert resp.status_code == 200
        data = resp.get_json()
        assert "symbol" in data
        assert "supported" in data


def test_smoke_oi_microstructure_route(smoke_app):
    with smoke_app.test_client() as client:
        resp = client.get("/api/oi_microstructure")
        assert resp.status_code == 200


def test_smoke_price_consistency_route(smoke_app):
    with smoke_app.test_client() as client:
        resp = client.get("/api/price_consistency")
        assert resp.status_code == 200


def test_smoke_polling_status_route(smoke_app):
    with smoke_app.test_client() as client:
        resp = client.get("/api/polling_status")
        assert resp.status_code in (200, 500)


def test_smoke_signal_history_route(smoke_app):
    with smoke_app.test_client() as client:
        resp = client.get("/api/signals")
        assert resp.status_code == 200


def test_smoke_status_history_route(smoke_app):
    with smoke_app.test_client() as client:
        resp = client.get("/api/status")
        assert resp.status_code == 200
