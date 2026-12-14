"""Tests for JobMonitor — no scheduler, no database needed."""

import time

import pytest

from scripts.engine.job_monitor import JobMonitor


class TestJobMonitor:
    def test_tracks_success(self):
        monitor = JobMonitor()
        with monitor.track("test_job"):
            pass  # no exception = success

        last = monitor.get_last_run("test_job")
        assert last is not None
        assert last["status"] == "success"
        assert last["error"] is None
        assert last["duration_ms"] >= 0

    def test_tracks_failure(self):
        monitor = JobMonitor()
        with pytest.raises(RuntimeError):
            with monitor.track("fail_job"):
                raise RuntimeError("something broke")

        last = monitor.get_last_run("fail_job")
        assert last["status"] == "failed"
        assert "something broke" in last["error"]

    def test_measures_duration(self):
        monitor = JobMonitor()
        with monitor.track("slow_job"):
            time.sleep(0.05)

        last = monitor.get_last_run("slow_job")
        assert last["duration_ms"] >= 40  # at least 40ms

    def test_summary_healthy(self):
        monitor = JobMonitor()
        for _ in range(2):
            with monitor.track("good_job"):
                pass

        summary = monitor.summary()
        assert "good_job" in summary
        assert summary["good_job"]["healthy"] is True
        assert summary["good_job"]["total_runs"] == 2
        assert summary["good_job"]["failures_1h"] == 0

    def test_summary_unhealthy_after_3_failures(self):
        monitor = JobMonitor()
        for _ in range(3):
            try:
                with monitor.track("bad_job"):
                    raise ValueError("fail")
            except ValueError:
                pass

        summary = monitor.summary()
        assert summary["bad_job"]["healthy"] is False
        assert summary["bad_job"]["failures_1h"] == 3

    def test_max_history_capped(self):
        monitor = JobMonitor(max_history=10)
        for i in range(20):
            with monitor.track("capped_job"):
                pass

        runs = list(monitor._runs["capped_job"])
        assert len(runs) == 10  # capped at max_history

    def test_multiple_jobs_independent(self):
        monitor = JobMonitor()
        with monitor.track("job_a"):
            pass
        try:
            with monitor.track("job_b"):
                raise Exception("b fail")
        except Exception:
            pass

        summary = monitor.summary()
        assert summary["job_a"]["last_status"] == "success"
        assert summary["job_b"]["last_status"] == "failed"

    def test_summary_format_matches_health_api(self):
        """The summary dict must match the format consumed by /api/health."""
        monitor = JobMonitor()
        with monitor.track("health_job"):
            pass

        s = monitor.summary()
        entry = s["health_job"]
        expected_keys = {
            "last_run_ts", "last_duration_ms", "last_status",
            "last_error", "total_runs", "failures_1h", "healthy",
        }
        assert set(entry.keys()) == expected_keys, f"Got keys: {set(entry.keys())}"
