"""Integration tests for APScheduler job registration and execution.

These tests use a real BackgroundScheduler but do NOT connect to a database
or external API.  Job functions are replaced with lightweight stubs.
"""

import threading
import time
from unittest.mock import patch

from apscheduler.schedulers.background import BackgroundScheduler

from scripts.engine.job_monitor import JobMonitor
from scripts.engine.job_registry import _is_market_hours, create_scheduler

# ── Stub engine ────────────────────────────────────────────────────

class StubWorker:
    def __init__(self):
        self.fetch_greeks_calls = 0
        self.fetch_vix_calls = 0
        self.compute_microstructure_calls = 0
        self.compute_eife_calls = 0
        self.fetch_global_markets_calls = 0
        self.fetch_historical_all_calls = 0
        self.fetch_futures_oi_calls = 0
        self.fetch_fii_dii_calls = 0
        self.compute_vol_surface_calls = 0

    def _fetch_greeks(self):
        self.fetch_greeks_calls += 1

    def _fetch_greeks_all(self):
        self.fetch_greeks_calls += 2

    def _fetch_vix(self):
        self.fetch_vix_calls += 1

    def _compute_microstructure(self):
        self.compute_microstructure_calls += 1

    def _compute_microstructure_all(self):
        self.compute_microstructure_calls += 2

    def _compute_eife_all(self):
        self.compute_eife_calls += 1

    def _fetch_global_markets(self):
        self.fetch_global_markets_calls += 1

    def _fetch_historical_all(self):
        self.fetch_historical_all_calls += 1

    def _fetch_futures_oi(self):
        self.fetch_futures_oi_calls += 1

    def _fetch_fii_dii_data(self):
        self.fetch_fii_dii_calls += 1

    def _compute_vol_surface_all(self):
        self.compute_vol_surface_calls += 1


class StubEngine:
    def __init__(self):
        self.worker = StubWorker()
        self._process_cycle_calls = 0

    def _process_cycle(self):
        self._process_cycle_calls += 1

    def _eod_backfill(self):
        pass


# ── Market hours guard tests ───────────────────────────────────────

class TestMarketHoursGuard:
    def test_returns_bool(self):
        result = _is_market_hours()
        assert isinstance(result, bool)


# ── Scheduler creation tests ───────────────────────────────────────

class TestCreateScheduler:
    def test_creates_all_registered_jobs(self):
        """Assert against job_registry.py's jobs_def directly rather than a
        hand-copied set, so this test can't drift out of sync again as jobs
        are added (it silently went stale for compute_eife/fetch_futures_oi
        /fetch_historical_all before compute_vol_surface was even added)."""
        from scripts.engine.job_registry import JOBS_DEF

        engine = StubEngine()
        scheduler = create_scheduler(engine, {"enabled": True, "cooldown_on_startup": 1})
        jobs = scheduler.get_jobs()
        job_ids = {j.id for j in jobs}
        expected = {job_id for job_id, *_ in JOBS_DEF}
        assert job_ids == expected, f"Missing jobs: {expected - job_ids}"

    def test_staggered_next_run_times(self):
        """Each job should have a slightly different first fire time."""
        engine = StubEngine()
        scheduler = create_scheduler(engine, {"cooldown_on_startup": 0})
        next_times = {j.id: j.next_run_time for j in scheduler.get_jobs()}
        # At least a few should differ (staggering adds 3s each)
        unique_times = {t for t in next_times.values() if t is not None}
        assert len(unique_times) >= 2, "Jobs should have staggered start times"

    def test_monitor_attached(self):
        engine = StubEngine()
        scheduler = create_scheduler(engine)
        assert hasattr(scheduler, "_monitor")
        assert isinstance(scheduler._monitor, JobMonitor)


# ── Job execution tests ────────────────────────────────────────────

class TestJobExecution:
    def test_job_executes_via_scheduler(self):
        """Start scheduler with a fast job, verify it fires."""
        engine = StubEngine()
        with patch("scripts.engine.job_registry._is_market_hours", return_value=True):
            scheduler = create_scheduler(engine, {"cooldown_on_startup": 0})
            scheduler.start()

            # All jobs fire immediately (next_run_time = now), wait briefly
            time.sleep(0.5)

            scheduler.shutdown(wait=False)
        total_calls = sum([
            engine._process_cycle_calls,
            engine.worker.fetch_greeks_calls,
            engine.worker.fetch_vix_calls,
        ])
        assert total_calls >= 1  # at least some jobs should have fired

    def test_job_monitor_tracks_execution(self):
        """Verify the monitor records executions after scheduler runs."""
        engine = StubEngine()
        # Only start signal_cycle with minimal cooldown
        with patch("scripts.engine.job_registry._is_market_hours", return_value=True):
            scheduler = create_scheduler(engine, {
                "cooldown_on_startup": 0,
                "signal_cycle": 1,  # fire every 1s
            })
            scheduler.start()
            time.sleep(1.5)
            scheduler.shutdown(wait=False)

        summary = scheduler._monitor.summary()
        assert "signal_cycle" in summary
        assert summary["signal_cycle"]["total_runs"] >= 1
        assert summary["signal_cycle"]["last_status"] == "success"


# ── Job isolation test ─────────────────────────────────────────────

class TestJobIsolation:
    def test_one_job_failure_does_not_affect_others(self):
        """A failing job should not prevent other jobs from running."""
        call_order = []
        lock = threading.Lock()

        class FailingStub:
            def ok_job(self):
                with lock:
                    call_order.append("ok")

            def failing_job(self):
                with lock:
                    call_order.append("fail_start")
                raise RuntimeError("intentional failure")

        stub = FailingStub()

        scheduler = BackgroundScheduler(
            daemon=False,
            job_defaults={"coalesce": True, "max_instances": 1, "misfire_grace_time": None},
        )
        scheduler.add_job(stub.ok_job, "interval", seconds=0.1, id="ok_job")
        scheduler.add_job(stub.failing_job, "interval", seconds=0.1, id="fail_job")
        scheduler.start()
        time.sleep(0.6)
        scheduler.shutdown(wait=False)

        assert "ok" in call_order
        assert "fail_start" in call_order


# ── Coalescing test ────────────────────────────────────────────────

class TestCoalescing:
    def test_max_instances_one_enforced(self):
        """max_instances=1 should prevent concurrent execution of the same job."""
        running_jobs = set()
        lock = threading.Lock()
        violations = []

        def slow_job():
            with lock:
                if "slow" in running_jobs:
                    violations.append("concurrent execution detected")
                    return
                running_jobs.add("slow")
            time.sleep(1.0)  # longer than interval
            with lock:
                running_jobs.discard("slow")

        scheduler = BackgroundScheduler(
            daemon=False,
            job_defaults={"coalesce": True, "max_instances": 1, "misfire_grace_time": None},
        )
        scheduler.add_job(slow_job, "interval", seconds=0.3, id="slow")
        scheduler.start()
        time.sleep(1.8)
        scheduler.shutdown(wait=False)

        assert not violations, f"max_instances=1 violated: {violations}"
