import sys
from pathlib import Path
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))


@pytest.fixture
def app():
    import scripts.server.engine_state as es

    es.cache = MagicMock()
    es.engine = MagicMock()

    from flask import Flask, jsonify

    app = Flask(__name__)

    @app.errorhandler(400)
    def _handle_400(e):
        return jsonify({"error": "Bad request", "code": 400, "detail": str(e)}), 400

    @app.errorhandler(401)
    def _handle_401(e):
        return jsonify({"error": "Unauthorized", "code": 401, "detail": "Authentication required"}), 401

    @app.errorhandler(403)
    def _handle_403(e):
        return jsonify({"error": "Forbidden", "code": 403, "detail": "Access denied"}), 403

    @app.errorhandler(404)
    def _handle_404(e):
        return jsonify({"error": "Not found", "code": 404, "detail": "The requested resource does not exist"}), 404

    @app.errorhandler(405)
    def _handle_405(e):
        return jsonify({"error": "Method not allowed", "code": 405, "detail": str(e)}), 405

    @app.errorhandler(422)
    def _handle_422(e):
        return jsonify({"error": "Unprocessable entity", "code": 422, "detail": str(e)}), 422

    @app.errorhandler(429)
    def _handle_429(e):
        return jsonify({"error": "Too many requests", "code": 429, "detail": "Rate limit exceeded"}), 429

    @app.errorhandler(500)
    def _handle_500(e):
        return jsonify({"error": "Internal server error", "code": 500, "detail": "An unexpected error occurred"}), 500

    @app.errorhandler(Exception)
    def _handle_uncaught(e):
        return jsonify({"error": "Internal server error", "code": 500, "detail": "An unexpected error occurred"}), 500

    @app.route("/test-400")
    def trigger_400():
        from flask import abort
        abort(400)

    @app.route("/test-401")
    def trigger_401():
        from flask import abort
        abort(401)

    @app.route("/test-403")
    def trigger_403():
        from flask import abort
        abort(403)

    @app.route("/test-500")
    def trigger_500():
        raise ValueError("test error")

    return app


def test_404_returns_json(app):
    with app.test_client() as client:
        resp = client.get("/api/nonexistent")
        assert resp.status_code == 404
        assert resp.is_json
        data = resp.get_json()
        assert data["error"] == "Not found"
        assert data["code"] == 404


def test_405_returns_json(app):
    with app.test_client() as client:
        resp = client.post("/test-400")
        assert resp.status_code == 405
        assert resp.is_json
        data = resp.get_json()
        assert "error" in data
        assert data["code"] == 405


def test_400_returns_json(app):
    with app.test_client() as client:
        resp = client.get("/test-400")
        assert resp.status_code == 400
        assert resp.is_json
        data = resp.get_json()
        assert data["code"] == 400


def test_401_returns_json(app):
    with app.test_client() as client:
        resp = client.get("/test-401")
        assert resp.status_code == 401
        assert resp.is_json
        data = resp.get_json()
        assert data["code"] == 401


def test_403_returns_json(app):
    with app.test_client() as client:
        resp = client.get("/test-403")
        assert resp.status_code == 403
        assert resp.is_json
        data = resp.get_json()
        assert data["code"] == 403


def test_500_returns_json(app):
    with app.test_client() as client:
        resp = client.get("/test-500")
        assert resp.status_code == 500
        assert resp.is_json
        data = resp.get_json()
        assert data["code"] == 500


def test_all_errors_have_error_key(app):
    codes = {
        400: ("get", "/test-400"),
        401: ("get", "/test-401"),
        403: ("get", "/test-403"),
        404: ("get", "/api/nonexistent"),
        405: ("post", "/test-400"),
        500: ("get", "/test-500"),
    }
    for code, (method, path) in codes.items():
        with app.test_client() as client:
            resp = getattr(client, method)(path)
            assert resp.status_code == code, f"Expected {code} for {method.upper()} {path}, got {resp.status_code}"
            data = resp.get_json()
            assert "error" in data, f"Missing 'error' in {code} response"
            assert "detail" in data, f"Missing 'detail' in {code} response"
