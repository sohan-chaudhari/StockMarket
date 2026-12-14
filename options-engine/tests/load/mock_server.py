"""Standalone mock Flask SSE server for load tests and E2E tests.

Creates a fully-mocked Flask app (no SignalEngine, no real DB, no real API).
Supports /api/ping, /api/health, /api/price_stream, and /api/status routes.

Usage:
    python -m tests.load.mock_server --port 5002
    python -m tests.load.mock_server --port 5002 --disable-rate-limit
"""

from __future__ import annotations

import argparse
import sys
import threading
import time
from pathlib import Path
from unittest.mock import MagicMock, patch

_root = str(Path(__file__).parent.parent.parent)
if _root not in sys.path:
    sys.path.insert(0, _root)


def create_mock_app(disable_rate_limiting: bool = False):
    """Create Flask app with mocked engine_state. No real dependencies.

    Args:
        disable_rate_limiting: If True, bypasses the 3-connection-per-IP
                               SSE rate limiter (needed for load tests).
    """
    import scripts.server.engine_state as es

    es.engine = MagicMock()
    es.cache = MagicMock()
    es.cache._sse_event = threading.Event()
    es.cache.nifty_spot_ltp = 23500.0
    es.cache.lock = threading.Lock()
    es.cache.live_prices = {}
    es.cache.nifty_daily_high = 23600.0
    es.cache.nifty_daily_low = 23400.0

    es.engine.active_symbol = "NIFTY"
    es.engine.current_regime = "BULLISH"
    es.engine.api_client = MagicMock()

    if disable_rate_limiting:
        from scripts.server import providers

        providers._sse_connect = lambda ip: True
        providers._sse_disconnect = lambda ip: None

    from flask import Flask

    with patch("scripts.server.auth.require_auth", lambda f: f):
        from scripts.server.routes_control import register_routes as reg_control
        from scripts.server.routes_health import register_routes as reg_health
        from scripts.server.routes_status import register_routes as reg_status

        app = Flask(__name__)
        reg_health(app)
        reg_control(app)
        reg_status(app)

    return app


def run_mock_server(
    port: int = 5002, disable_rate_limiting: bool = False
) -> tuple:
    """Run the mock server in a daemon thread with a background ticker.

    Returns:
        Tuple of (app, server_thread, ticker_thread).
    """
    import scripts.server.engine_state as es

    app = create_mock_app(disable_rate_limiting=disable_rate_limiting)

    server_thread = threading.Thread(
        target=app.run,
        kwargs={"port": port, "debug": False, "use_reloader": False, "threaded": True},
        daemon=True,
    )
    server_thread.start()

    def _ticker():
        import random as _r

        while True:
            es.cache.nifty_spot_ltp = 23500.0 + _r.uniform(-50, 50)
            es.cache._sse_event.set()
            time.sleep(0.2)

    ticker_thread = threading.Thread(target=_ticker, daemon=True)
    ticker_thread.start()

    return app, server_thread, ticker_thread


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Mock SSE test server")
    parser.add_argument("--port", type=int, default=5002)
    parser.add_argument("--disable-rate-limit", action="store_true")
    args = parser.parse_args()

    app = create_mock_app(disable_rate_limiting=args.disable_rate_limit)
    print(f"Mock server on http://localhost:{args.port}")
    app.run(port=args.port, debug=False)
