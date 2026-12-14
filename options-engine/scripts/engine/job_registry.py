"""APScheduler job definitions for the SignalEngine background workers.

Each periodic task in signal_engine and data_worker is registered as an
independent APScheduler job with isolation, monitoring, and market-hours gating.
"""

import logging
from datetime import datetime, timedelta

import pytz
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger

from scripts.engine.job_monitor import JobMonitor
from apscheduler.executors.pool import ThreadPoolExecutor

logger = logging.getLogger(__name__)

IST = pytz.timezone("Asia/Kolkata")

# (job_id, method_path, interval_seconds, market_hours_only, cron_expr)
# Single source of truth for the job list — create_scheduler() below builds
# from this, and tests/test_scheduler_integration.py asserts against it
# directly instead of a hand-copied set (which had silently gone stale
# across several job additions before this refactor).
JOBS_DEF = [
    ("signal_cycle",          "_process_cycle",              10,   True,  None),
    ("fetch_greeks",          "worker._fetch_greeks_all",    180,   True,  None),
    ("fetch_vix",             "worker._fetch_vix",            60,   False, None),
    ("compute_microstructure","worker._compute_microstructure_all",15, True,  None),
    ("compute_eife",          "worker._compute_eife_all",    180,   True,  None),
    ("fetch_global_markets",  "worker._fetch_global_markets", 60,   False, None),
    ("fetch_historical_all",  "worker._fetch_historical_all", 120,  True,  None),
    # 2026-11-03: tick-built 5m bars → DB, independent of the AngelOne
    # historical REST endpoint (which can be rate-limited for minutes).
    ("persist_live_candles",  "worker._persist_live_candles",  60,  True,  None),
    ("fetch_futures_oi",      "worker._fetch_futures_oi",    120,   True,  None),
    ("fii_dii_fetch",         "worker._fetch_fii_dii_data", 3600,   False, None),
    ("compute_vol_surface",   "worker._compute_vol_surface_all", 1800, True, None),
    ("eod_backfill",          "_eod_backfill",               None,  False, "45 15 * * 1-5"),
]


# Off in ENGINE_FEED=leverage mode (see create_scheduler).
FEED_DISABLED_JOBS = (
    # fetch_futures_oi runs: the feed client answers futures via /api/options/futures.
    "fetch_historical_all", "persist_live_candles",
    "compute_vol_surface", "eod_backfill",
)


def _is_market_hours() -> bool:
    """Return True during NSE trading hours (weekdays 09:15–15:30 IST)."""
    now = datetime.now(IST)
    if now.weekday() >= 5:
        return False
    market_open = now.replace(hour=9, minute=15, second=0, microsecond=0)
    market_close = now.replace(hour=15, minute=30, second=0, microsecond=0)
    return market_open <= now <= market_close


def _staggered_start(offset_seconds: float) -> datetime:
    """Return a future datetime for staggering initial job fires."""
    return datetime.now(IST) + timedelta(seconds=offset_seconds)


def _build_job_fn(engine, method_path: str, job_id: str, monitor: JobMonitor,
                  market_hours_only: bool):
    """Build a zero-arg callable for APScheduler.

    *method_path* is a dotted path relative to *engine*, e.g.
    ``"worker._fetch_greeks"`` or ``"_process_cycle"``.
    """
    parts = method_path.split(".")
    obj = engine
    for attr in parts:
        obj = getattr(obj, attr)

    def job_fn():
        if market_hours_only and not _is_market_hours():
            logger.debug(f"[Job:{job_id}] Skipped — outside market hours")
            return
        with monitor.track(job_id):
            obj()

    # Preserve the original function name for tracebacks
    job_fn.__name__ = f"job__{job_id}"
    return job_fn


# ── Public API ─────────────────────────────────────────────────────

def create_scheduler(engine, scheduler_config: dict | None = None) -> BackgroundScheduler:
    """Create and configure the APScheduler with all background jobs.

    Args:
        engine: The SignalEngine instance.
        scheduler_config: Optional dict with keys:
            - ``cooldown_on_startup`` (int): seconds to stagger initial fires (default 5).
            - ``enabled`` (bool): if False, jobs are still registered but not started.
            - Per-job overrides keyed by job_id (interval in seconds, or a dict
              with ``seconds``, ``market_hours_only``, ``enabled``).

    Returns:
        A configured BackgroundScheduler (not yet started).
    """
    config = dict(scheduler_config or {})
    try:
        from src.api.leverage_feed_client import feed_enabled
        if feed_enabled():
            # Jobs that need AngelOne directly, or write index candles that now
            # come from the workspace DB, are off; the chain refreshes every 20s.
            for _jid in FEED_DISABLED_JOBS:
                config[_jid] = {"enabled": False}
            config["fetch_greeks"] = {"seconds": 20}
            logger.info("[Scheduler] LEVERAGE feed: disabled %s", ", ".join(FEED_DISABLED_JOBS))
    except Exception as _e:
        logger.warning("[Scheduler] feed check failed: %s", _e)
    stagger = config.get("cooldown_on_startup", 5)
    monitor = JobMonitor()

    scheduler = BackgroundScheduler(
        daemon=False,
        executors={
            "default": ThreadPoolExecutor(max_workers=20),
        },
        job_defaults={
            "coalesce": True,
            "max_instances": 1,   # was 3 — prevent concurrent signal_cycle dispatches
            "misfire_grace_time": 300,
        },
    )

    for job_id, method_path, interval_sec, market_hours, cron_expr in JOBS_DEF:
        # Allow per-job overrides from config
        job_cfg = config.get(job_id, {})
        if isinstance(job_cfg, (int, float)):
            interval_sec = int(job_cfg)
            job_cfg = {}

        enabled = job_cfg.get("enabled", True)
        if not enabled:
            logger.info(f"[Scheduler] Job {job_id} disabled by config")
            continue

        mh = job_cfg.get("market_hours_only", market_hours)
        sec = job_cfg.get("seconds", interval_sec)
        cron = job_cfg.get("cron", cron_expr)

        fn = _build_job_fn(engine, method_path, job_id, monitor, market_hours_only=mh)

        if cron:
            trigger = CronTrigger.from_crontab(cron, timezone=IST)
        else:
            trigger = IntervalTrigger(seconds=sec)

        # Staggered first run
        next_run = _staggered_start(stagger)
        stagger += 10  # 3s gap between each job's first fire

        scheduler.add_job(
            fn,
            trigger=trigger,
            id=job_id,
            name=job_id,
            replace_existing=True,
            next_run_time=next_run,
        )
        logger.info(
            f"[Scheduler] Registered job {job_id} "
            f"({'cron:' + cron if cron else str(sec) + 's'})"
            f"{' [market-hours only]' if mh else ''}"
        )

    # Attach monitor for health-endpoint access
    scheduler._monitor = monitor  # type: ignore[attr-defined]
    return scheduler


def get_job_summary(scheduler: BackgroundScheduler) -> dict:
    """Return job status dict for the /api/health endpoint."""
    monitor: JobMonitor | None = getattr(scheduler, "_monitor", None)
    jobs_status = monitor.summary() if monitor else {}

    result = {
        "scheduler_running": scheduler.running,
        "job_count": len(scheduler.get_jobs()),
        "jobs": jobs_status,
    }

    # Augment with APScheduler's own job metadata
    for job in scheduler.get_jobs():
        jid = job.id
        if jid not in result["jobs"]:
            result["jobs"][jid] = {}
        result["jobs"][jid]["next_run"] = str(job.next_run_time) if job.next_run_time else None
        result["jobs"][jid]["trigger"] = str(job.trigger)

    return result
