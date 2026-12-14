import sys
import threading
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))


@pytest.fixture
def app():
    import scripts.server.engine_state as es

    es.engine = MagicMock()
    es.cache = MagicMock()
    es.cache.lock = threading.Lock()

    from flask import Flask

    with patch("scripts.server.auth.require_auth", lambda f: f):  # noqa: F405
        from scripts.server.routes_control import register_routes

        app = Flask(__name__)
        register_routes(app)
    return app


def test_focus_token_valid(app):
    with app.test_client() as client:
        resp = client.post("/api/focus_token", json={"token": "26000"})
        assert resp.status_code == 200
        data = resp.get_json()
        assert data["status"] == "success"
        assert data["token"] == "26000"


def test_focus_token_missing(app):
    with app.test_client() as client:
        resp = client.post("/api/focus_token", json={})
        assert resp.status_code == 400
        data = resp.get_json()
        assert data["status"] == "error"


def test_focus_token_empty(app):
    with app.test_client() as client:
        resp = client.post("/api/focus_token", json={"token": ""})
        assert resp.status_code == 400
        data = resp.get_json()
        assert data["status"] == "error"
