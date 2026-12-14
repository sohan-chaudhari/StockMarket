import time
from contextlib import contextmanager

from flask import Response
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Gauge, Histogram, generate_latest

http_requests_total = Counter(
    "http_requests_total", "Total HTTP requests",
    ["method", "endpoint", "status"],
)
http_request_duration_seconds = Histogram(
    "http_request_duration_seconds", "HTTP request duration in seconds",
    ["method", "endpoint", "status"],
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0),
)

sse_connections_active = Gauge(
    "sse_connections_active", "Current number of active SSE connections",
)

db_query_duration_seconds = Histogram(
    "db_query_duration_seconds", "Database query duration in seconds",
    ["operation"],
    buckets=(0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5),
)

job_duration_seconds = Histogram(
    "job_duration_seconds", "Background job duration in seconds",
    ["job_id"],
    buckets=(0.1, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0, 60.0, 120.0),
)
job_runs_total = Counter(
    "job_runs_total", "Total background job runs",
    ["job_id", "status"],
)

signal_cycle_duration_seconds = Histogram(
    "signal_cycle_duration_seconds", "Signal engine cycle duration in seconds",
    buckets=(0.1, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0),
)
circuit_breaker_open = Gauge(
    "circuit_breaker_open", "Circuit breaker is open (1=open, 0=closed)",
    ["breaker"],
)

signal_cycles_total = Counter(
    "signal_cycles_total", "Total signal engine cycles processed",
)


def metrics_response():
    return Response(generate_latest(), mimetype=CONTENT_TYPE_LATEST)


@contextmanager
def track_db_query(operation: str):
    start = time.monotonic()
    try:
        yield
    finally:
        db_query_duration_seconds.labels(operation=operation).observe(time.monotonic() - start)
