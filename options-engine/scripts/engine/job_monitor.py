import logging
import time
from collections import defaultdict, deque
from contextlib import contextmanager

logger = logging.getLogger(__name__)


class JobMonitor:
    """Tracks execution history, duration, and failure rate for background jobs.

    Thread-safe because each job runs in its own thread and _runs is keyed per job_id.
    """

    def __init__(self, max_history: int = 100):
        self._runs: dict[str, deque] = defaultdict(lambda: deque(maxlen=max_history))
        self.max_history = max_history

    @contextmanager
    def track(self, job_id: str):
        """Context manager that records job execution success/failure + duration."""
        start = time.monotonic()
        error = None
        status = "success"
        try:
            yield
        except Exception as e:
            status = "failed"
            error = str(e)
            logger.error(f"[Job:{job_id}] Failed after {time.monotonic()-start:.2f}s: {error}")
            raise
        finally:
            elapsed = time.monotonic() - start
            from scripts.server.metrics import job_duration_seconds, job_runs_total
            job_duration_seconds.labels(job_id=job_id).observe(elapsed)
            job_runs_total.labels(job_id=job_id, status=status).inc()
            self._runs[job_id].append({
                "start_time": time.time() - elapsed,
                "end_time": time.time(),
                "duration_ms": round(elapsed * 1000, 1),
                "status": status,
                "error": error,
            })

    def summary(self, lookback_hours: float = 1) -> dict:
        """Return a dict suitable for /api/health.

        Args:
            lookback_hours: window for failure-rate calculation.
        """
        cutoff = time.time() - lookback_hours * 3600
        result = {}
        for job_id, runs in self._runs.items():
            last = runs[-1] if runs else None
            recent = [r for r in runs if r["end_time"] > cutoff]
            failures = sum(1 for r in recent if r["status"] == "failed")
            result[job_id] = {
                "last_run_ts": last["end_time"] if last else None,
                "last_duration_ms": last["duration_ms"] if last else None,
                "last_status": last["status"] if last else None,
                "last_error": last["error"] if last else None,
                "total_runs": len(runs),
                "failures_1h": failures,
                "healthy": failures < 3,
            }
        return result

    def get_last_run(self, job_id: str) -> dict | None:
        runs = self._runs.get(job_id)
        return runs[-1] if runs else None
