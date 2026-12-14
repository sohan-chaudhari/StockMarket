"""Gunicorn configuration for options-trading production deployment.

Usage:
    gunicorn scripts.server.wsgi:app -c gunicorn_config.py

For development (overrides):
    gunicorn scripts.server.wsgi:app -c gunicorn_config.py --reload --log-level debug
"""

import multiprocessing
import os

# ── Server socket ───────────────────────────────────────────────────
bind = os.getenv("GUNICORN_BIND", "0.0.0.0:5001")

# ── Workers ─────────────────────────────────────────────────────────
# IMPORTANT: MUST be 1, never more.
#
# The engine (SignalEngine) creates a DataWorker thread that receives
# AngelOne WebSocket ticks and calls cache._sse_event.set().  The SSE
# generator in providers.py waits on cache._sse_event via
# threading.Event — a process-local primitive.  This only works when
# engine thread + request handlers share the SAME process.
#
# With workers > 1 + preload_app = True, the engine lives in the
# *master* process.  Each forked worker gets a copy-on-write snapshot
# of the DataCache; ticks update the master's cache only; workers
# always see stale data and _sse_event is never set.  The SSE stream
# effectively becomes a dead 5 s poll that yields nothing.
#
# With workers = 1 + preload_app = False, the single worker imports
# wsgi.py, creates the engine, starts the engine thread, and handles
# all HTTP requests — everything in ONE process.
#
# If gevent causes issues with psycopg2 C extensions, switch to:
#   worker_class = "gthread"
#   threads = 10
workers = 1
worker_class = os.getenv("GUNICORN_WORKER_CLASS", "gthread")
# 2026-11-02: SSE clients hold a request thread for the life of the stream
# (nginx keeps it open for up to 24 h and buffering is off). With only 4
# threads, ~4 concurrent dashboards starved every other API call and gunicorn
# then hit WORKER TIMEOUT → SIGKILL (12 of the last 20 days). 32 threads gives
# headroom for SSE plus REST; the engine work itself is in its own thread.
threads = int(os.getenv("GUNICORN_THREADS", "32"))
worker_connections = 100

# ── Timeouts ────────────────────────────────────────────────────────
timeout = 120
graceful_timeout = 30
keepalive = 5

# ── Graceful restart / memory leak prevention ───────────────────────
max_requests = int(os.getenv("GUNICORN_MAX_REQUESTS", "100000"))
max_requests_jitter = 1000

# ── Logging ─────────────────────────────────────────────────────────
accesslog = os.getenv("GUNICORN_ACCESS_LOG", "logs/gunicorn.access.log")
errorlog = os.getenv("GUNICORN_ERROR_LOG", "logs/gunicorn.error.log")
loglevel = os.getenv("GUNICORN_LOG_LEVEL", "warning")
access_log_format = '%(h)s %(l)s %(u)s %(t)s "%(r)s" %(s)s %(b)s "%(f)s" "%(a)s" %(L)s'

# ── Development overrides ───────────────────────────────────────────
reload = os.getenv("GUNICORN_RELOAD", "false").lower() == "true"

# ── Preload app ─────────────────────────────────────────────────────
# Must be False: with preload_app the engine starts in the master
# process; after fork the single worker has no engine thread and
# the cache is never updated — same stale-data problem as multi-worker.
# With preload_app = False the worker imports wsgi.py, creates the
# engine, starts its own engine thread, and handles requests — all
# in one process.
preload_app = False
