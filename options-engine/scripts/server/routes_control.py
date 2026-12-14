from datetime import datetime

from flask import jsonify, request
from pydantic import BaseModel, Field, ValidationError

from . import auth, engine_state
from .engine_state import flask_logger
from .providers import price_stream


class FocusTokenRequest(BaseModel):
    token: str = Field(..., min_length=1, description="WebSocket token to focus on")


def _validate_json_body(model_cls):
    data = request.json
    if data is None:
        return None, (jsonify({"status": "error", "message": "Request body must be JSON"}), 400)
    try:
        return model_cls(**data), None
    except ValidationError as e:
        errors = [{"field": err["loc"][0], "message": err["msg"]} for err in e.errors()]
        return None, (jsonify({"status": "error", "message": "Validation failed", "errors": errors}), 400)


def register_routes(app):
    @app.route("/api/ping", methods=["GET"])
    def ping():
        return jsonify({"ok": True, "t": datetime.now().isoformat()})

    @app.route("/api/polling_status", methods=["GET"])
    @auth.require_auth
    def get_polling_status():
        try:
            from src.core.async_event_loop_manager import get_async_loop_manager

            loop_manager = get_async_loop_manager()

            return jsonify(
                {
                    "success": True,
                    "event_loop_running": loop_manager.running,
                    "active_tasks": [str(t) for t in loop_manager.tasks],
                    "task_count": len(loop_manager.tasks),
                }
            ), 200
        except Exception as e:
            flask_logger.error(f"Error in /api/polling_status: {e}")
            return jsonify(
                {"success": False, "error": "Internal server error", "event_loop_running": False, "task_count": 0}
            ), 500

    @app.route("/api/focus_token", methods=["POST"])
    @auth.require_auth
    def focus_token():
        body, err = _validate_json_body(FocusTokenRequest)
        if err:
            return err

        try:
            token = body.token
            user_id = getattr(request, "current_user", {}).get("user_id", "anonymous")
            cache = engine_state.cache
            symbol = request.headers.get("X-Symbol", "NIFTY").upper()
            sc = cache.symbols.get(symbol)
            if not sc:
                return jsonify({"status": "error", "message": "Invalid symbol"}), 400
            with cache.lock:
                sc.focused_token = token
                sc.manual_focused_token = token if token else None
                if not hasattr(sc, "_focused_tokens"):
                    sc._focused_tokens = {}
                sc._focused_tokens[user_id] = token
            return jsonify({"status": "success", "token": token})
        except Exception as e:
            flask_logger.error(f"Error in /api/focus_token: {e}")
            return jsonify({"status": "error", "message": "Internal server error"}), 500

    @app.route("/api/price_stream", methods=["GET"])
    @auth.require_auth
    def price_stream_route():
        return price_stream()
