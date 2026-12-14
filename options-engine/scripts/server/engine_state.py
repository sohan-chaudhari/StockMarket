import logging

flask_logger = logging.getLogger("flask_backend")
engine = None
cache = None
position_manager = None
scheduler = None
_expiry_cache = {"expiries": None, "time": 0}


def get_job_summary() -> dict:
    """Return scheduler job status for /api/health."""
    from scripts.engine.job_registry import get_job_summary as _get_summary
    if scheduler is None:
        return {"scheduler_running": False, "job_count": 0, "jobs": {}}
    return _get_summary(scheduler)
