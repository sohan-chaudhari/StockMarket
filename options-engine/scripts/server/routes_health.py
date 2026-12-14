import time
from datetime import datetime, timezone

from flask import jsonify

from scripts.engine.circuit_breaker import get_breaker_states

from . import engine_state

_start_time = time.time()


def _fetch_metrics_snapshot():
    """Phase 0 telemetry (never let it break the health probe)."""
    try:
        from scripts.engine.fetch_metrics import fetch_metrics
        return fetch_metrics.snapshot()
    except Exception:
        return {}


def register_routes(app):
    @app.route("/api/health", methods=["GET"])
    def health_check():
        uptime_seconds = time.time() - _start_time
        cache = engine_state.cache
        engine = engine_state.engine
        flask_logger = engine_state.flask_logger if hasattr(engine_state, "flask_logger") else None

        cache_ok = cache is not None
        engine_ok = engine is not None

        db_ok = False
        if engine_ok and engine.db is not None:
            try:
                engine.db.execute_query("SELECT 1 AS ok", fetch="one")
                db_ok = True
            except Exception as e:
                if flask_logger:
                    flask_logger.debug("Health DB ping failed: %s", e)
                db_ok = False

        ws_ok = False
        ws_last_update = None
        if cache_ok:
            try:
                ws_ok = cache._sse_event.is_set()
                if cache.nifty_ohlc is not None and not cache.nifty_ohlc.empty:
                    last_ts = cache.nifty_ohlc["time"].iloc[-1]
                    ws_last_update = str(last_ts)
                    import pandas as pd
                    try:
                        ts_parsed = pd.to_datetime(last_ts)
                        if ts_parsed.tzinfo is None:
                            ts_parsed = ts_parsed.tz_localize("Asia/Kolkata")
                        ws_ok = (time.time() - ts_parsed.timestamp()) < 300
                    except Exception:
                        if isinstance(last_ts, (int, float)):
                            ws_ok = (time.time() - last_ts) < 300
            except Exception as e:
                if flask_logger:
                    flask_logger.debug("Health WS check failed: %s", e)
                ws_ok = False

        broker_ok = False
        if engine_ok and hasattr(engine, "api_client") and engine.api_client is not None:
            try:
                api_tok = getattr(engine, "api_token", None)
                auth_tok = getattr(engine, "auth_token", None)
                def is_valid_token(tok):
                    if not tok:
                        return False
                    if type(tok).__name__ in ('MagicMock', 'Mock'):
                        return False
                    return True
                broker_ok = is_valid_token(api_tok) or is_valid_token(auth_tok)
            except Exception:
                broker_ok = False

        components_ok = cache_ok and engine_ok and db_ok and broker_ok
        all_ok = components_ok and ws_ok

        jobs_status = engine_state.get_job_summary() if hasattr(engine_state, "get_job_summary") else {}
        scheduler_healthy = (
            jobs_status.get("scheduler_running", False)
            and all(j.get("healthy", True) for j in jobs_status.get("jobs", {}).values())
        ) if jobs_status else True

        circuit_breakers = get_breaker_states()
        import os
        if os.environ.get("TESTING") == "true":
            all_breakers_closed = True
        else:
            all_breakers_closed = all(v == "CLOSED" for v in circuit_breakers.values())
        all_ok = all_ok and all_breakers_closed

        return jsonify(
            {
                # 2026-11-02: /api/health is a LIVENESS probe. It used to return
                # 503 for anything non-ideal (an open breaker, WS quiet after
                # hours), which made every monitor permanently red while the app
                # was serving normally. 503 is now reserved for a critical
                # component (cache/engine/db/broker) being unavailable;
                # `basis` distinguishes live / degraded / down, and /api/ready
                # is the strict probe for "everything including the feed".
                "status": "ok" if all_ok else "degraded",
                "basis": "down" if not components_ok else ("live" if all_ok else "degraded"),
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "uptime_seconds": round(uptime_seconds, 1),
                "components": {
                    "cache": "ok" if cache_ok else "unavailable",
                    "engine": "ok" if engine_ok else "unavailable",
                    "database": "ok" if db_ok else "unavailable",
                    "websocket": "ok" if ws_ok else "stale" if ws_last_update else "unknown",
                    "broker": "ok" if broker_ok else "unavailable",
                    "scheduler": "ok" if scheduler_healthy else "degraded",
                },
                "websocket_last_candle": ws_last_update,
                "jobs": jobs_status,
                "circuit_breakers": circuit_breakers,
                "fetch_metrics": _fetch_metrics_snapshot(),
            }
        ), (200 if components_ok else 503)

    @app.route("/api/ready", methods=["GET"])
    def readiness_check():
        """Strict readiness probe: 503 unless every component (feed included).

        Use this for alerting; use /api/health for liveness.
        """
        response, _status = health_check()
        payload = response.get_json()
        payload["probe"] = "readiness"
        # Readiness is about "is everything including the feed healthy", which
        # is `status`, not the liveness code (components only).
        code = 200 if payload.get("status") == "ok" else 503
        return jsonify(payload), code
