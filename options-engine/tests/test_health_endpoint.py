import sys
from pathlib import Path
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

from scripts.server.routes_health import register_routes


@pytest.fixture
def app():
    import scripts.server.engine_state as es

    es.cache = MagicMock()
    es.engine = MagicMock()
    es.engine.api_client = MagicMock()
    es.engine.api_token = "valid_token"
    es.engine.db = MagicMock()

    from flask import Flask

    app = Flask(__name__)
    register_routes(app)
    return app


def test_health_endpoint(app):
    with app.test_client() as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        data = resp.get_json()
        assert data["status"] == "ok"
        assert "uptime_seconds" in data
        assert data["components"]["cache"] == "ok"
        assert data["components"]["engine"] == "ok"
        assert data["components"]["database"] == "ok"
        assert data["components"]["broker"] == "ok"


def test_health_degraded():
    import scripts.server.engine_state as es

    original_cache = es.cache
    original_engine = es.engine
    es.cache = None
    es.engine = None

    from flask import Flask

    app = Flask(__name__)
    register_routes(app)

    with app.test_client() as client:
        resp = client.get("/api/health")
        assert resp.status_code == 503
        data = resp.get_json()
        assert data["status"] == "degraded"

    es.cache = original_cache
    es.engine = original_engine


def test_health_broker_connected(app):
    with app.test_client() as client:
        resp = client.get("/api/health")
        data = resp.get_json()
        assert data["components"]["broker"] == "ok"


def test_health_broker_disconnected():
    import scripts.server.engine_state as es

    original_cache = es.cache
    original_engine = es.engine
    es.cache = MagicMock()
    es.engine = MagicMock()
    es.engine.api_client = MagicMock()
    es.engine.api_token = None

    from flask import Flask

    app = Flask(__name__)
    register_routes(app)

    with app.test_client() as client:
        resp = client.get("/api/health")
        data = resp.get_json()
        assert data["components"]["broker"] == "unavailable"

    es.cache = original_cache
    es.engine = original_engine


def test_health_broker_no_client():
    import scripts.server.engine_state as es

    original_cache = es.cache
    original_engine = es.engine
    es.cache = MagicMock()
    engine = MagicMock()
    del engine.api_client
    es.engine = engine

    from flask import Flask

    app = Flask(__name__)
    register_routes(app)

    with app.test_client() as client:
        resp = client.get("/api/health")
        data = resp.get_json()
        assert data["components"]["broker"] == "unavailable"

    es.cache = original_cache
    es.engine = original_engine


def test_health_broker_client_without_token():
    import scripts.server.engine_state as es

    original_cache = es.cache
    original_engine = es.engine
    es.cache = MagicMock()
    engine = MagicMock()
    engine.api_client = MagicMock()
    engine.api_token = None
    es.engine = engine

    from flask import Flask

    app = Flask(__name__)
    register_routes(app)

    with app.test_client() as client:
        resp = client.get("/api/health")
        data = resp.get_json()
        assert data["components"]["broker"] == "unavailable"

    es.cache = original_cache
    es.engine = original_engine
