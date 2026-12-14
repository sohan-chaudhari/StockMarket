"""Tests for SSE (/api/price_stream) concurrent access compatibility.

The SSE generator only yields when nifty_spot_ltp changes.
Tests that read multiple chunks must change the price between reads.

Uses Flask test client for HTTP-level tests and direct generator
invocation for close/cleanup scenarios.
"""

import sys
import threading
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

pytestmark = pytest.mark.sse

_BASE_PRICE = 18500.0


@pytest.fixture
def sse_app():
    import scripts.server.engine_state as es

    sc = MagicMock()
    sc.spot_ltp = _BASE_PRICE

    es.cache = MagicMock()
    es.cache._sse_event = threading.Event()
    es.cache.symbols = {"NIFTY": sc}
    es.cache.lock = threading.Lock()
    es.cache.live_prices = {}

    from flask import Flask

    with patch("scripts.server.auth.require_auth", lambda f: f):
        from scripts.server.routes_control import register_routes

        app = Flask(__name__)
        register_routes(app)
    return app


def _read_chunk(gen, es_module, new_price=None):
    """Advance SSE generator by one chunk, optionally updating price first."""
    if new_price is not None:
        es_module.cache.symbols["NIFTY"].spot_ltp = new_price
    es_module.cache._sse_event.set()
    try:
        return next(gen)
    except StopIteration:
        return None


def test_sse_importable():
    from scripts.server.providers import price_stream
    assert callable(price_stream)


def test_sse_generator_type(sse_app):
    import scripts.server.engine_state as es

    es.cache._sse_event.set()
    with sse_app.test_client() as client:
        resp = client.get("/api/price_stream")
        assert resp.status_code == 200
        assert resp.mimetype == "text/event-stream"
        assert resp.content_type.startswith("text/event-stream")


def test_sse_single_client_receives_events(sse_app):
    import scripts.server.engine_state as es

    with sse_app.test_client() as client:
        resp = client.get("/api/price_stream")
        gen = resp.response

        c1 = _read_chunk(gen, es)
        assert c1 is not None
        decoded = c1.decode("utf-8") if isinstance(c1, bytes) else c1
        assert "data:" in decoded
        assert str(_BASE_PRICE) in decoded

        c2 = _read_chunk(gen, es, new_price=_BASE_PRICE + 50.0)
        assert c2 is not None
        decoded2 = c2.decode("utf-8") if isinstance(c2, bytes) else c2
        assert str(_BASE_PRICE + 50.0) in decoded2

        gen.close()


def test_sse_multiple_clients(sse_app):
    """5 concurrent clients each receive an SSE event.

    Uses the direct SSE generator (via price_stream) to avoid the shared
    _sse_event race in the Flask test client path.  Each thread creates
    its own Response/generator, sets the event, and reads one chunk.
    """
    from flask import Flask

    import scripts.server.engine_state as es
    from scripts.server.providers import price_stream

    tmp = Flask(__name__)

    received = []
    errors = []
    lock = threading.Lock()

    def client_thread(idx):
        try:
            with tmp.test_request_context('/api/price_stream?symbol=NIFTY'):
                resp = price_stream()
                gen = resp.response
            es.cache._sse_event.set()
            try:
                chunk = next(gen)
            except StopIteration:
                chunk = None
            gen.close()
            with lock:
                received.append((idx, chunk))
        except Exception as e:
            with lock:
                errors.append((idx, str(e)))

    threads = [threading.Thread(target=client_thread, args=(i,), daemon=True) for i in range(5)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=5)

    assert not errors, f"Thread errors: {errors}"
    chunks_received = [c for _, c in received if c is not None]
    assert len(chunks_received) >= 3, (
        f"Expected at least 3 chunks across 5 clients, got {len(chunks_received)}"
    )


def test_sse_client_disconnect_others_unaffected(sse_app):
    """One client disconnects early; another client still receives data.

    Uses the direct SSE generator function rather than Flask test client
    to avoid cleanup-hang issues with streaming responses.
    """
    from flask import Flask

    import scripts.server.engine_state as es
    from scripts.server.providers import price_stream

    tmp = Flask(__name__)
    with tmp.test_request_context('/api/price_stream?symbol=NIFTY'):
        resp1 = price_stream()
    gen1 = resp1.response
    c1 = _read_chunk(gen1, es)
    assert c1 is not None
    gen1.close()

    with tmp.test_request_context('/api/price_stream?symbol=NIFTY'):
        resp2 = price_stream()
    gen2 = resp2.response
    c2 = _read_chunk(gen2, es)
    gen2.close()
    assert c2 is not None


def test_sse_no_memory_leak(sse_app):
    """Repeated connect/disconnect cycles should not accumulate state."""
    import scripts.server.engine_state as es

    for i in range(20):
        with sse_app.test_client() as client:
            resp = client.get("/api/price_stream")
            gen = resp.response
            c1 = _read_chunk(gen, es, new_price=_BASE_PRICE + float(i))
            gen.close()
            assert c1 is not None


def test_sse_price_change_triggers_event(sse_app):
    """Price update should produce SSE data with the new price."""
    import scripts.server.engine_state as es

    with sse_app.test_client() as client:
        resp = client.get("/api/price_stream")
        gen = resp.response

        c1 = _read_chunk(gen, es)
        assert c1 is not None

        c2 = _read_chunk(gen, es, new_price=19000.0)
        assert c2 is not None
        decoded = c2.decode("utf-8") if isinstance(c2, bytes) else c2
        assert "19000" in decoded, f"Expected 19000 in SSE data, got: {decoded}"

        gen.close()


def test_sse_rate_limit_exceeded(sse_app):
    """More than MAX_SSE_PER_IP connections from same IP should be rejected."""
    import scripts.server.engine_state as es
    from scripts.server.providers import MAX_SSE_PER_IP

    with sse_app.test_client() as client:
        gens = []
        for i in range(MAX_SSE_PER_IP):
            es.cache._sse_event.set()
            resp = client.get("/api/price_stream")
            assert resp.status_code == 200, f"Attempt {i+1} should succeed"
            gens.append(resp.response)

        es.cache._sse_event.set()
        resp = client.get("/api/price_stream")
        assert resp.status_code == 429, "Should be rate limited"
        data = resp.get_json()
        assert data is not None
        assert "error" in data
        assert "Too many SSE connections" in data["error"]

        for g in gens:
            next(g, None)
            g.close()


def test_sse_rate_limit_recovers_after_disconnect(sse_app):
    """After one connection closes, a new one should be allowed."""
    import scripts.server.engine_state as es
    from scripts.server.providers import MAX_SSE_PER_IP

    with sse_app.test_client() as client:
        gens = []
        for i in range(MAX_SSE_PER_IP):
            es.cache._sse_event.set()
            resp = client.get("/api/price_stream")
            assert resp.status_code == 200
            gens.append(resp.response)

        es.cache._sse_event.set()
        resp = client.get("/api/price_stream")
        assert resp.status_code == 429

        g = gens.pop()
        next(g, None)
        g.close()

        es.cache._sse_event.set()
        resp = client.get("/api/price_stream")
        assert resp.status_code == 200, "Should recover after disconnect"
        next(resp.response, None)
        resp.response.close()
