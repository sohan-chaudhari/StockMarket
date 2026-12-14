"""Tests for WSGI entry point and app factory.

These tests do NOT import scripts.server.wsgi directly (that would trigger
AngelOne login).  Instead they validate:
  - wsgi.py file is valid Python
  - wsgi.py references the correct entry points
  - create_app() works with mocked dependencies (matching existing test pattern)
"""

import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).parent.parent))

WSGI_PATH = Path(__file__).parent.parent / "scripts" / "server" / "wsgi.py"


def test_wsgi_file_exists():
    assert WSGI_PATH.exists()


def test_wsgi_python_syntax():
    source = WSGI_PATH.read_text(encoding="utf-8")
    compile(source, WSGI_PATH, "exec")


def test_wsgi_references_create_app():
    source = WSGI_PATH.read_text(encoding="utf-8")
    assert "create_app" in source


def test_wsgi_references_gunicorn():
    source = WSGI_PATH.read_text(encoding="utf-8")
    assert "gunicorn" in source.lower() or "wsgi:app" in source


def test_wsgi_no_dunder_main():
    source = WSGI_PATH.read_text(encoding="utf-8")
    assert 'if __name__ == "__main__":' not in source, (
        "wsgi.py must not have a __main__ block; it is imported by gunicorn"
    )


def test_wsgi_create_app_mocked():
    """Verify create_app produces a valid Flask app with mocked deps.

    This mirrors the test pattern from test_health_endpoint.py.
    """
    import threading

    import scripts.server.engine_state as es

    es.cache = MagicMock()
    es.cache._sse_event = threading.Event()
    es.cache.nifty_ohlc = None
    es.cache.live_prices = {}
    es.cache.live_prices_update_count = 0

    es.engine = MagicMock()
    es.engine.api_client = MagicMock()
    es.engine.api_token = "test_token"
    es.engine.db = MagicMock()

    class FakeScheduler:
        running = True
        def get_jobs(self):
            return []
        def shutdown(self, wait=False):
            pass
        def add_job(self, *args, **kwargs):
            pass

    es.scheduler = FakeScheduler()

    mock_engine = MagicMock()
    mock_engine.cache = es.cache
    mock_engine.api_client = es.engine.api_client
    mock_engine.scheduler = es.scheduler

    with (
        patch("scripts.run_signal_engine.SignalEngine", return_value=mock_engine),
        patch("src.core.position_manager.PositionManager"),
        patch("src.database.db_manager.get_db_manager"),
        patch("src.core.async_event_loop_manager.initialize_async_event_loop"),
        patch("scripts.server.auth.init_auth_db"),
    ):
        from scripts.server.app_factory import create_app

        result = create_app()
        app = result[0] if isinstance(result, tuple) else result
        assert app is not None
        assert callable(app.response_class)

        with app.test_client() as client:
            resp = client.get("/api/health")
            assert resp.status_code in (200, 503)
