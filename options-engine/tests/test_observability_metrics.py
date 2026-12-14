"""Tests for observability: Prometheus metrics endpoint and instrumentation."""
import sys
import time
from pathlib import Path

import pytest
from prometheus_client import REGISTRY

sys.path.insert(0, str(Path(__file__).parent.parent))

pytestmark = pytest.mark.observability


# ── Metrics endpoint ────────────────────────────────────────────────────────────


class TestMetricsEndpoint:
    def test_returns_prometheus_format(self):
        from flask import Flask

        from scripts.server.routes_metrics import metrics_bp

        app = Flask(__name__)
        app.register_blueprint(metrics_bp)

        with app.test_client() as client:
            resp = client.get("/api/metrics")
        assert resp.status_code == 200
        assert resp.content_type.startswith("text/plain")
        assert resp.data

    def test_all_expected_metric_names_present(self):
        from flask import Flask

        from scripts.server.routes_metrics import metrics_bp

        app = Flask(__name__)
        app.register_blueprint(metrics_bp)

        expected = [
            "http_requests_total",
            "http_request_duration_seconds",
            "sse_connections_active",
            "db_query_duration_seconds",
            "job_duration_seconds",
            "job_runs_total",
            "signal_cycle_duration_seconds",
            "signal_cycles_total",
        ]

        with app.test_client() as client:
            resp = client.get("/api/metrics")
        body = resp.data.decode()

        for name in expected:
            assert f"# HELP {name}" in body, f"Missing HELP for {name}"
            assert f"# TYPE {name}" in body, f"Missing TYPE for {name}"

    def test_no_auth_required(self):
        from flask import Flask

        from scripts.server.routes_metrics import metrics_bp

        app = Flask(__name__)
        app.register_blueprint(metrics_bp)

        with app.test_client() as client:
            resp = client.get("/api/metrics")
        assert resp.status_code == 200


# ── SSE gauge ───────────────────────────────────────────────────────────────────


class TestSseGauge:
    def test_gauge_increments_on_connect_and_decrements_on_disconnect(self):
        from scripts.server.providers import _sse_connect, _sse_disconnect

        _sse_disconnect("test-gauge-ip-0")

        before = REGISTRY.get_sample_value("sse_connections_active") or 0.0

        assert _sse_connect("test-gauge-ip-1") is True
        after_connect = REGISTRY.get_sample_value("sse_connections_active") or 0.0
        assert after_connect == before + 1.0, (
            f"Expected {before + 1.0}, got {after_connect}"
        )

        _sse_disconnect("test-gauge-ip-1")
        after_disconnect = REGISTRY.get_sample_value("sse_connections_active") or 0.0
        assert after_disconnect == before, (
            f"Expected {before}, got {after_disconnect}"
        )


# ── JobMonitor metrics ──────────────────────────────────────────────────────────


class TestJobMonitorMetrics:
    def test_job_metrics_recorded_on_success(self):
        from scripts.engine.job_monitor import JobMonitor

        monitor = JobMonitor()

        before_count = REGISTRY.get_sample_value(
            "job_duration_seconds_count", {"job_id": "test-obs-job"}
        ) or 0.0
        before_runs = REGISTRY.get_sample_value(
            "job_runs_total", {"job_id": "test-obs-job", "status": "success"}
        ) or 0.0

        with monitor.track("test-obs-job"):
            pass

        after_count = REGISTRY.get_sample_value(
            "job_duration_seconds_count", {"job_id": "test-obs-job"}
        ) or 0.0
        after_runs = REGISTRY.get_sample_value(
            "job_runs_total", {"job_id": "test-obs-job", "status": "success"}
        ) or 0.0

        assert after_count == before_count + 1.0
        assert after_runs == before_runs + 1.0

    def test_job_metrics_recorded_on_failure(self):
        from scripts.engine.job_monitor import JobMonitor

        monitor = JobMonitor()

        before_runs = REGISTRY.get_sample_value(
            "job_runs_total", {"job_id": "test-obs-fail-job", "status": "failed"}
        ) or 0.0

        with pytest.raises(ValueError):
            with monitor.track("test-obs-fail-job"):
                raise ValueError("test failure")

        after_runs = REGISTRY.get_sample_value(
            "job_runs_total", {"job_id": "test-obs-fail-job", "status": "failed"}
        ) or 0.0

        assert after_runs == before_runs + 1.0


# ── Request metrics ─────────────────────────────────────────────────────────────


class TestRequestMetrics:
    def test_request_counter_increments(self):
        from flask import Flask, request

        from scripts.server.metrics import http_requests_total

        app = Flask(__name__)

        @app.route("/api/test-inc")
        def test_inc():
            return "ok"

        @app.after_request
        def _record(response):
            endpoint = request.endpoint or "unknown"
            http_requests_total.labels(
                method=request.method, endpoint=endpoint, status=response.status_code
            ).inc()
            return response

        before = REGISTRY.get_sample_value(
            "http_requests_total",
            {"method": "GET", "endpoint": "test_inc", "status": "200"},
        ) or 0.0

        with app.test_client() as client:
            client.get("/api/test-inc")

        after = REGISTRY.get_sample_value(
            "http_requests_total",
            {"method": "GET", "endpoint": "test_inc", "status": "200"},
        ) or 0.0

        assert after == before + 1.0

    def test_request_duration_histogram(self):
        from flask import Flask, request

        from scripts.server.metrics import http_request_duration_seconds

        app = Flask(__name__)

        @app.route("/api/test-dur")
        def test_dur():
            return "ok"

        @app.before_request
        def _before():
            request._start_time = time.time()

        @app.after_request
        def _record(response):
            elapsed = time.time() - request._start_time
            endpoint = request.endpoint or "unknown"
            http_request_duration_seconds.labels(
                method=request.method, endpoint=endpoint, status=response.status_code
            ).observe(elapsed)
            return response

        before_count = REGISTRY.get_sample_value(
            "http_request_duration_seconds_count",
            {"method": "GET", "endpoint": "test_dur", "status": "200"},
        ) or 0.0

        with app.test_client() as client:
            client.get("/api/test-dur")

        after_count = REGISTRY.get_sample_value(
            "http_request_duration_seconds_count",
            {"method": "GET", "endpoint": "test_dur", "status": "200"},
        ) or 0.0

        assert after_count == before_count + 1.0


# ── DB query timing helper ──────────────────────────────────────────────────────


class TestTrackDbQuery:
    def test_records_duration(self):
        from scripts.server.metrics import track_db_query

        before = REGISTRY.get_sample_value(
            "db_query_duration_seconds_count", {"operation": "test-db-op"}
        ) or 0.0

        with track_db_query("test-db-op"):
            pass

        after = REGISTRY.get_sample_value(
            "db_query_duration_seconds_count", {"operation": "test-db-op"}
        ) or 0.0

        assert after == before + 1.0
