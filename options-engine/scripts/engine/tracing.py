"""OpenTelemetry tracing for the options trading engine.

Provides thread-safe cross-context propagation so that WS tick processing
(DataWorker thread) and SSE publishing (Flask thread) appear in the same
Jaeger trace.

Usage
-----
Producer thread (data_worker.py):

    with span("index_tick", {"symbol": sym, "price": price}) as s:
        sc.latest_trace_id = get_trace_id()
        sc._otel_ctx = store_context()

Consumer thread (providers.py):

    with restore_context(sc._otel_ctx):
        with span("sse_push", {"price": price}) as s:
            yield payload
"""

import contextlib
import logging
import os

logger = logging.getLogger("flask_backend")

_OTEL_AVAILABLE = False
tracer = None
otel_context = None
trace = None

try:
    from opentelemetry import trace as _trace
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import (
        BatchSpanProcessor,
        ConsoleSpanExporter,
        SimpleSpanProcessor,
    )
    from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import (
        OTLPSpanExporter,
    )
    from opentelemetry.sdk.resources import Resource
    from opentelemetry import context as _context

    _OTEL_AVAILABLE = True
    trace = _trace
    otel_context = _context

    _resource = Resource.create(
        {"service.name": "options-trading-engine"}
    )
    _provider = TracerProvider(resource=_resource)

    # No span processors registered — no JSON output to stderr/stdout.
    # Re-enable by adding ConsoleSpanExporter or OTLPSpanExporter below.
    # Example:
    #   _provider.add_span_processor(SimpleSpanProcessor(ConsoleSpanExporter()))

    _trace.set_tracer_provider(_provider)
    tracer = _trace.get_tracer("options-trading-engine")
except ImportError:
    logger.info(
        "[TRACING] OpenTelemetry packages not installed - tracing disabled"
    )
except Exception as e:
    logger.warning("[TRACING] Failed to init OpenTelemetry: %s", e)


def get_trace_id():
    """Return current OpenTelemetry trace_id as 32-char hex, or None."""
    if not _OTEL_AVAILABLE:
        return None
    span = trace.get_current_span()
    ctx = span.get_span_context()
    if ctx and ctx.trace_id != trace.INVALID_TRACE_ID:
        return format(ctx.trace_id, "032x")
    return None


def store_context():
    """Capture current OTEL context for cross-thread propagation."""
    if not _OTEL_AVAILABLE:
        return None
    return otel_context.get_current()


def restore_context(ctx):
    """Return a context manager that attaches *ctx* while active.

    Use in a consumer thread before creating child spans so they appear
    under the same trace as the producer's root span.
    """
    if not _OTEL_AVAILABLE or ctx is None:
        return contextlib.nullcontext()
    return _ContextRestorer(ctx)


def span(name, attributes=None):
    """Return a context manager that creates an OTel span (or no-op).

    Examples
    --------
        with span("my_span", {"key": "val"}) as s:
            s.set_attribute("more", "data")
    """
    if not _OTEL_AVAILABLE:
        return contextlib.nullcontext()
    return _SpanContext(name, attributes)


class _SpanContext:
    """Context manager that enters/exits an OTel span + sets attributes."""

    def __init__(self, name, attributes=None):
        self.name = name
        self.attributes = attributes or {}
        self._cm = None
        self._span = None

    def __enter__(self):
        self._cm = tracer.start_as_current_span(self.name)
        self._span = self._cm.__enter__()
        for k, v in self.attributes.items():
            self._span.set_attribute(k, v)
        return self

    def __exit__(self, *args):
        if self._cm is not None:
            self._cm.__exit__(*args)
        self._span = None
        self._cm = None

    def set_attribute(self, key, value):
        if self._span is not None:
            self._span.set_attribute(key, value)

    def add_event(self, name, attributes=None):
        if self._span is not None:
            self._span.add_event(name, attributes or {})


class _ContextRestorer:
    """Context manager that attaches/detaches an OTel context."""

    def __init__(self, ctx):
        self.ctx = ctx
        self.token = None

    def __enter__(self):
        self.token = otel_context.attach(self.ctx)
        return self

    def __exit__(self, *args):
        if self.token is not None:
            otel_context.detach(self.token)
            self.token = None
