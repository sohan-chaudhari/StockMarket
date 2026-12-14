import logging
import sys
import time
import uuid
import warnings
from pathlib import Path

# ── UTF-8 I/O fix (Windows cp1252 crashes on → ₹ emoji in log strings) ─────
# Must run before any logger.debug/info/warning calls that contain Unicode.
if sys.stdout and hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
if sys.stderr and hasattr(sys.stderr, 'reconfigure'):
    try:
        sys.stderr.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
# Patch all existing stream handlers to replace unencodable chars instead of crashing
for _h in logging.root.handlers:
    if hasattr(_h, 'stream') and hasattr(_h.stream, 'reconfigure'):
        try:
            _h.stream.reconfigure(encoding='utf-8', errors='replace')
        except Exception:
            pass


import pandas as pd
from flask import Flask, jsonify, request
from flask_cors import CORS
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address

from src.utils.config import load_config

sys.path.insert(0, str(Path(__file__).parent.parent))

logging.basicConfig(level=logging.INFO)

log = logging.getLogger("werkzeug")
log.setLevel(logging.ERROR)
logging.getLogger("apscheduler.executors.default").setLevel(logging.WARNING)
logger = logging.getLogger(__name__)

warnings.simplefilter(action="ignore", category=FutureWarning)
pandas_version = tuple(int(x) for x in pd.__version__.split("."))
if pandas_version >= (2, 2):
    pd.set_option("future.no_silent_downcasting", True)

from . import engine_state
from .metrics import http_request_duration_seconds, http_requests_total
from .providers import UpdatedJSONProvider
from .routes_auth import register_routes as register_auth_routes
from .routes_control import register_routes as register_control_routes
from .routes_data import register_routes as register_data_routes
from .routes_debug import register_routes as register_debug_routes
from .routes_health import register_routes as register_health_routes
from .routes_metrics import metrics_bp
from .routes_signals import register_routes as register_signals_routes
from .routes_status import register_routes as register_status_routes


class _NoEngineFilter(logging.Filter):
    def filter(self, record):
        return not record.name.startswith("signal_engine")


def _apply_engine_log_filter(handlers):
    """Keep engine DEBUG noise off stdout — never out of the log file.

    2026-11-03: FileHandler/RotatingFileHandler subclass StreamHandler, so the
    original `isinstance(h, StreamHandler)` check installed this filter on
    logs/trading.log too and silently dropped every signal_engine record
    (`[CHAIN-GUARD]`, `option feed:`, the whole signal-cycle trail).
    """
    for h in handlers:
        if isinstance(h, logging.StreamHandler) and not isinstance(h, logging.FileHandler):
            if not any(isinstance(f, _NoEngineFilter) for f in h.filters):
                h.addFilter(_NoEngineFilter())


def _setup_logging():
    import logging.handlers
    from pathlib import Path

    from src.utils.logger import JsonFormatter

    # Ensure flask_backend trace logs (SSE push diagnostics) are visible
    logging.getLogger("flask_backend").setLevel(logging.DEBUG)

    root = logging.getLogger()

    for h in root.handlers[:]:
        # 2026-11-03: FileHandler/RotatingFileHandler subclass StreamHandler, so
        # this loop used to install _NoEngineFilter on logs/trading.log as well.
        # Every signal_engine / data_worker record was therefore dropped from the
        # file, which is why '[CHAIN-GUARD]', 'option feed:' and the whole
        # signal-cycle trail were invisible in production. The filter exists to
        # keep engine DEBUG noise off stdout, not out of the log file.
        if isinstance(h, logging.StreamHandler) and not isinstance(h, logging.FileHandler):
            # Ensure the stream uses UTF-8 with replacement so Unicode chars
            # (→ ₹ emoji) in log messages don't raise UnicodeEncodeError and
            # crash the WebSocket thread on Windows cp1252 consoles.
            if hasattr(h, 'stream') and hasattr(h.stream, 'reconfigure'):
                try:
                    h.stream.reconfigure(encoding='utf-8', errors='replace')
                except Exception:
                    pass

    _apply_engine_log_filter(root.handlers[:])

    has_json_file = any(
        isinstance(h, logging.handlers.RotatingFileHandler)
        and hasattr(h, "baseFilename")
        and "server.json" in str(h.baseFilename)
        for h in root.handlers
    )
    if has_json_file:
        return

    log_dir = Path("logs")
    log_dir.mkdir(parents=True, exist_ok=True)

    json_handler = logging.handlers.RotatingFileHandler(
        str(log_dir / "server.json"),
        maxBytes=10 * 1024 * 1024,
        backupCount=5,
        encoding="utf-8",
    )
    json_handler.setLevel(logging.DEBUG)
    json_handler.setFormatter(JsonFormatter(datefmt="%Y-%m-%d %H:%M:%S"))
    root.addHandler(json_handler)


def create_app():
    _setup_logging()
    app = Flask(__name__)
    app.json = UpdatedJSONProvider(app)
    cfg = load_config()
    cors_origins = cfg.get("server", {}).get("cors_origins") or [
        "http://localhost:5173", "http://localhost:5001",
        "http://127.0.0.1:5173", "http://127.0.0.1:5001",
    ]
    CORS(app, origins=cors_origins, supports_credentials=True)

    def _rate_limit_key():
        """Key on authenticated user_id when available, else remote address."""
        try:
            auth_header = request.headers.get("Authorization")
            if auth_header and auth_header.startswith("Bearer "):
                import jwt as pyjwt
                cfg_local = load_config()
                secret = cfg_local.get("auth", {}).get("jwt_secret_key")
                if secret:
                    payload = pyjwt.decode(
                        auth_header[7:], secret, algorithms=["HS256"],
                        options={"verify_exp": False},
                    )
                    uid = payload.get("user_id")
                    if uid:
                        return f"user:{uid}"
        except Exception:
            pass
        return get_remote_address()

    import os
    app.config["RATELIMIT_ENABLED"] = os.environ.get("TESTING") != "true"

    limiter = Limiter(
        _rate_limit_key,
        app=app,
        default_limits=["200 per minute"],
        storage_uri="memory://",
        # Note: memory:// is per-worker. With 3 gunicorn workers the combined
        # limit is ~600/min. Auth endpoints have stricter per-route limits
        # (5/hr signup, 10/15min login, etc.) that override this.
    )
    app.limiter = limiter

    @app.before_request
    def _on_before_request():
        request._request_id = request.headers.get("X-Request-Id", uuid.uuid4().hex[:12])
        request._start_time = time.time()

    @app.after_request
    def _on_after_request(response):
        rid = getattr(request, "_request_id", "???")
        start_time = getattr(request, "_start_time", None)

        # Security headers
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["X-XSS-Protection"] = "0"
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; "
            "script-src 'self' 'unsafe-inline'; "
            "style-src 'self' 'unsafe-inline'; "
            "connect-src 'self' ws://localhost:5001 wss://localhost:5001; "
            "img-src 'self' data:; "
            "font-src 'self'; "
            "object-src 'none'; "
            "frame-ancestors 'none'"
        )

        if start_time is None:
            # _on_before_request may be skipped when Flask-Limiter rejects
            # a request early; skip timing in that case to avoid AttributeError
            response.headers["X-Request-Id"] = rid
            return response
        elapsed = time.time() - start_time
        response.headers["X-Request-Id"] = rid
        response.headers["X-Response-Time-Ms"] = str(round(elapsed * 1000, 1))
        engine_state.flask_logger.debug("[%s] %s %s %.0fms %s", rid, request.method, request.path, elapsed * 1000, response.status_code)
        endpoint = request.endpoint or "unknown"
        http_requests_total.labels(method=request.method, endpoint=endpoint, status=response.status_code).inc()
        http_request_duration_seconds.labels(method=request.method, endpoint=endpoint, status=response.status_code).observe(elapsed)

        return response

    @app.errorhandler(400)
    def _handle_400(e):
        return jsonify({"error": "Bad request", "code": 400}), 400

    @app.errorhandler(401)
    def _handle_401(e):
        return jsonify({"error": "Unauthorized", "code": 401}), 401

    @app.errorhandler(403)
    def _handle_403(e):
        return jsonify({"error": "Forbidden", "code": 403}), 403

    @app.errorhandler(404)
    def _handle_404(e):
        return jsonify({"error": "Not found", "code": 404}), 404

    @app.errorhandler(405)
    def _handle_405(e):
        return jsonify({"error": "Method not allowed", "code": 405}), 405

    @app.errorhandler(422)
    def _handle_422(e):
        return jsonify({"error": "Unprocessable entity", "code": 422}), 422

    @app.errorhandler(429)
    def _handle_429(e):
        return jsonify({"error": "Too many requests", "code": 429, "detail": "Rate limit exceeded"}), 429

    @app.errorhandler(500)
    def _handle_500(e):
        engine_state.flask_logger.exception("Unhandled error: %s", e)
        return jsonify({"error": "Internal server error", "code": 500, "detail": "An unexpected error occurred"}), 500

    @app.errorhandler(Exception)
    def _handle_uncaught(e):
        engine_state.flask_logger.exception("Uncaught exception: %s", e)
        return jsonify({"error": "Internal server error", "code": 500, "detail": "An unexpected error occurred"}), 500

    from src.core.async_event_loop_manager import initialize_async_event_loop
    initialize_async_event_loop()

    from scripts.run_signal_engine import SignalEngine
    engine = SignalEngine()
    cache = engine.cache

    from src.core.position_manager import PositionManager
    from src.database.db_manager import get_db_manager

    db_manager = get_db_manager()
    position_manager = PositionManager(
        db_manager, smartapi_client=engine.api_client
    )
    engine.position_manager = position_manager

    app.config["POSITION_MANAGER"] = position_manager
    app.config["SIGNAL_ENGINE"] = engine

    def on_websocket_tick_for_positions(tick_data: dict):
        try:
            if hasattr(position_manager, "on_websocket_tick"):
                position_manager.on_websocket_tick(tick_data)
        except Exception as e:
            logging.error(f"Error in on_websocket_tick_for_positions: {e}")

    engine._on_position_tick_callback = on_websocket_tick_for_positions

    def run_engine():
        engine.run()

    _engine_disabled = os.environ.get('DISABLE_ENGINE') == '1'
    if _engine_disabled:
        logger.warning("[APP] DISABLE_ENGINE=1 — all background jobs and scheduler suppressed (staging/smoke-test mode)")

    # Phase 6: Initialize APScheduler for background jobs
    # Config is read from engine's own YAML config (cfg["scheduler"])
    if not _engine_disabled:
        try:
            engine._init_scheduler()
        except Exception:
            logger.exception("[SCHEDULER] _init_scheduler failed — background jobs disabled")
    engine_state.scheduler = getattr(engine, "scheduler", None) if not _engine_disabled else None

    # Register DB cleanup jobs (guarded: scheduler may be None if _init_scheduler failed)
    from .auth import _cleanup_blacklist, _cleanup_login_attempts
    if engine_state.scheduler is not None:
        engine_state.scheduler.add_job(func=_cleanup_blacklist, trigger="cron", hour=3, minute=0, id="cleanup_blacklist")
        engine_state.scheduler.add_job(func=_cleanup_login_attempts, trigger="cron", hour=3, minute=5, id="cleanup_login_attempts")
        # 2026-11-02: the analytics history tables had no retention policy at all.
        # 2026-12-14: this job DELETES rows; it now only runs when
        # ENGINE_HISTORY_CLEANUP=1 is set explicitly.
        if os.environ.get("ENGINE_HISTORY_CLEANUP") != "1":
            logger.info("[RETENTION] history cleanup NOT registered (set ENGINE_HISTORY_CLEANUP=1 to enable)")
        else:
          try:
            engine_state.scheduler.add_job(
                func=get_db_manager().cleanup_history,
                trigger="cron", hour=3, minute=15,
                id="cleanup_history", replace_existing=True,
            )
            logger.info("[RETENTION] daily history cleanup registered (03:15)")
          except Exception as _ret_err:
            logger.warning("[RETENTION] could not register cleanup job: %s", _ret_err)

    # Paper trading order monitoring (TP/SL/EOD fills checked every 10s)
    if engine_state.scheduler is not None:
        try:
            from .paper_trading_engine import get_paper_engine
            _pt_engine = get_paper_engine()
            engine_state.scheduler.add_job(
                func=_pt_engine.monitoring_tick,
                trigger="interval",
                seconds=10,
                id="paper_trading_monitor",
                replace_existing=True,
                max_instances=1,
                misfire_grace_time=15,
            )
            logger.info("[PAPER] monitoring job registered (10s interval)")

            # Wire WS fast-path: forward every option tick to the paper engine for
            # sub-millisecond TP/SL checking (no DB in the hot path).
            _prev_tick_cb = engine._on_position_tick_callback

            def _ws_tick_with_paper(tick_data: dict):
                _prev_tick_cb(tick_data)
                try:
                    _pt_engine.on_tick_fast_path(tick_data)
                except Exception as _e:
                    logging.debug("[PAPER] fast-path tick error: %s", _e)

            engine._on_position_tick_callback = _ws_tick_with_paper
            logger.info("[PAPER] WS fast-path monitoring wired")

            # Morning auto-exec reset: re-enable users disabled by daily target on a previous day
            engine_state.scheduler.add_job(
                func=_pt_engine._morning_reset_auto_exec,
                trigger="cron",
                hour=9,
                minute=10,
                timezone="Asia/Kolkata",
                id="paper_auto_exec_morning_reset",
                replace_existing=True,
            )
            # Also run once on startup to cover backends that missed the 9:10 cron
            try:
                _pt_engine._morning_reset_auto_exec()
            except Exception as _mre:
                logger.debug("[PAPER] startup morning reset: %s", _mre)

        except Exception as _pt_err:
            logger.warning("[PAPER] could not register monitoring job: %s", _pt_err)

    engine_state.engine = engine
    engine_state.cache = cache            # must be set BEFORE monitoring_tick prime below
    engine_state.position_manager = position_manager

    # Prime fast-path cache immediately — must run AFTER engine_state.cache is set
    # (monitoring_tick → _refresh_position_cache reads engine_state.cache, returns early if None)
    if not _engine_disabled:
        try:
            from .paper_trading_engine import get_paper_engine
            get_paper_engine().monitoring_tick()
        except Exception as _e:
            logger.warning("[PAPER] startup cache prime failed: %s", _e)

    # Ensure scheduler and DB pool shut down cleanly on app exit
    import atexit
    def _shutdown_scheduler():
        try:
            if engine.scheduler:
                engine.scheduler.shutdown(wait=False)
        except Exception:
            pass
    atexit.register(_shutdown_scheduler)
    atexit.register(lambda: get_db_manager().close_all_connections())

    # Initialize auth tables (non-fatal – server can run without them)
    try:
        from .auth import init_auth_db
        init_auth_db()
    except Exception:
        logger.warning("Auth tables unavailable – DB may be offline")

    register_health_routes(app)
    register_auth_routes(app, limiter)
    register_status_routes(app)
    register_signals_routes(app)
    register_data_routes(app)
    register_control_routes(app)
    register_debug_routes(app)
    app.register_blueprint(metrics_bp)

    from .routes_paper_trading import paper_trading_bp
    app.register_blueprint(paper_trading_bp)

    from .routes_analytics import analytics_bp
    app.register_blueprint(analytics_bp)

    # OpenTelemetry auto-instrumentation (optional — graceful fallback)
    try:
        from opentelemetry.instrumentation.flask import FlaskInstrumentor
        FlaskInstrumentor().instrument_app(app)
        logger.info("[TRACING] Flask auto-instrumentation enabled")
    except ImportError:
        pass
    try:
        from opentelemetry.instrumentation.requests import RequestsInstrumentor
        RequestsInstrumentor().instrument()
        logger.info("[TRACING] requests auto-instrumentation enabled")
    except ImportError:
        pass

    return app, engine, cache, position_manager, run_engine
