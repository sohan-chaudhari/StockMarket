"""Debug-only routes for off-market / weekend diagnostics.

Gated behind the ``DEBUG_INJECT`` environment variable. When unset (production),
all routes return 404. When set, they expose:

- ``POST /api/debug/inject_tick``  — synthetic tick injector (mirrors WS path)
- ``GET  /api/debug/inspect_cache`` — peek at sc.ohlc / sc.spot_ltp
- ``POST /api/debug/reset_cache``  — reset specific symbol cache (DANGEROUS)
- ``GET  /api/debug/list_routes``  — list all registered routes

Enable with::

    DEBUG_INJECT=1 python run.py

These endpoints intentionally bypass authentication so they can be driven
from a plain curl loop during weekend testing. They must NEVER be exposed
on a public-facing deployment.
"""
import os
import time
import uuid
from datetime import datetime
from pathlib import Path

import pandas as pd
import pytz
from flask import jsonify, request

from . import engine_state
from .engine_state import flask_logger


DEBUG_INJECT_ENABLED = os.environ.get("DEBUG_INJECT") == "1"


def _require_debug_enabled():
    if not DEBUG_INJECT_ENABLED:
        return jsonify({"error": "Debug mode disabled. Set DEBUG_INJECT=1"}), 404
    return None


def register_routes(app):
    @app.route("/debug/sse-delay-test", methods=["GET"])
    def serve_sse_test_page():
        gate = _require_debug_enabled()
        if gate is not None:
            return gate
        from flask import send_file
        # __file__ = .../scripts/server/routes_debug.py
        # parent.parent = .../scripts
        path = Path(__file__).parent.parent / "sse_delay_test.html"
        if not path.exists():
            return jsonify({"error": f"Test page not found at {path}"}), 404
        return send_file(str(path), mimetype="text/html")

    @app.route("/api/debug/inject_tick", methods=["POST"])
    def inject_tick():
        gate = _require_debug_enabled()
        if gate is not None:
            return gate

        from ..engine.data_cache import SUPPORTED_SYMBOLS

        data = request.get_json(silent=True) or {}
        symbol = (data.get("symbol") or "NIFTY").upper()
        if symbol not in SUPPORTED_SYMBOLS:
            return jsonify({"error": f"Unsupported symbol {symbol}"}), 400

        try:
            price = float(data.get("price"))
        except (TypeError, ValueError):
            return jsonify({"error": "price must be a number"}), 400

        # Auto-generate trace_id if not provided. Tag with session prefix
        # (`inj_`) for easy log filtering during weekend sessions.
        trace_id = data.get("trace_id") or f"inj_{int(time.time() * 1000) % 100000}_{uuid.uuid4().hex[:6]}"
        volume = int(data.get("volume", 0))

        cache = engine_state.cache
        sc = cache.symbols.get(symbol)
        if sc is None:
            return jsonify({"error": f"Symbol {symbol} not in cache"}), 404

        # Resolve the index token. We hard-code the supported_indices map
        # rather than reaching into the engine, because the engine may not
        # be initialised in some test harnesses.
        token_map = {
            "NIFTY": "99926000",
            "BANKNIFTY": "99926009",
        }
        token = token_map[symbol]

        try:
            # ── Mirror data_worker._on_tick for index ticks ──
            sc.latest_trace_id = trace_id
            ist = pytz.timezone("Asia/Kolkata")
            today = pd.Timestamp.now(tz="Asia/Kolkata").date()
            with cache.lock:
                sc.spot_ltp = price
                if sc.daily_date != today:
                    sc.daily_high = sc.daily_low = price
                    sc.daily_date = today
                else:
                    sc.daily_high = max(sc.daily_high, price)
                    sc.daily_low = min(sc.daily_low, price)

                # Seed an initial bar if cache is empty (cold start / weekend /
                # DB backfill gave no rows). The real WS path relies on the
                # DB-backfill loop having populated sc.ohlc, but the debug
                # injector must work standalone.
                if sc.ohlc.empty:
                    now = datetime.now(ist).replace(tzinfo=None)
                    boundary_ts = now.replace(
                        minute=(now.minute // 5) * 5, second=0, microsecond=0
                    )
                    sc.ohlc = pd.DataFrame([{
                        "time": boundary_ts,
                        "open": price,
                        "high": price,
                        "low": price,
                        "close": price,
                        "volume": 0,  # Fix 2: per-bar volume starts at 0
                        "trace_id": trace_id,
                    }])
                    sc.bar_start_volume = volume if volume > 0 else 0  # Fix 2: baseline for next ticks
                    flask_logger.info(
                        f"[DEBUG_INJ] {symbol} seeded first bar at {boundary_ts} "
                        f"price={price} trace_id={trace_id} bar_start_volume={sc.bar_start_volume}"
                    )
                else:
                    cache.update_live_candle(
                        token, price, volume=volume,
                        is_index=True, symbol=symbol, trace_id=trace_id,
                    )

            # ── Wake SSE clients (same as real tick path) ──
            cache.set_sse_event(symbol)

            flask_logger.info(
                f"[DEBUG_INJ] {symbol} price={price} trace_id={trace_id} vol={volume}"
            )
            return jsonify({
                "ok": True,
                "trace_id": trace_id,
                "symbol": symbol,
                "price": price,
                "spot_ltp": sc.spot_ltp,
                "ohlc_len": len(sc.ohlc),
                "last_bar": {
                    "time": str(sc.ohlc["time"].iloc[-1]) if not sc.ohlc.empty else None,
                    "close": float(sc.ohlc["close"].iloc[-1]) if not sc.ohlc.empty else None,
                    "trace_id": (
                        sc.ohlc["trace_id"].iloc[-1]
                        if not sc.ohlc.empty and "trace_id" in sc.ohlc.columns
                        else None
                    ),
                },
            })
        except Exception as e:
            flask_logger.exception(f"[DEBUG_INJ] failed: {e}")
            return jsonify({"error": f"inject failed: {str(e)}"}), 500

    @app.route("/api/debug/inspect_cache", methods=["GET"])
    def inspect_cache():
        gate = _require_debug_enabled()
        if gate is not None:
            return gate

        from ..engine.data_cache import SUPPORTED_SYMBOLS

        symbol = (request.args.get("symbol") or "NIFTY").upper()
        cache = engine_state.cache
        sc = cache.symbols.get(symbol)
        if sc is None:
            return jsonify({"error": f"Symbol {symbol} not in cache"}), 404

        out = {
            "symbol": symbol,
            "spot_ltp": sc.spot_ltp,
            "daily_high": sc.daily_high,
            "daily_low": sc.daily_low,
            "daily_date": str(sc.daily_date) if sc.daily_date else None,
            "latest_trace_id": sc.latest_trace_id,
            "ohlc_len": len(sc.ohlc),
        }
        if not sc.ohlc.empty:
            tail_n = min(int(request.args.get("tail", 5)), 50)
            tail = sc.ohlc.tail(tail_n)[["time", "open", "high", "low", "close", "volume", "trace_id"]].copy()
            tail["time"] = tail["time"].astype(str)
            out["ohlc_tail"] = tail.to_dict(orient="records")
            out["bar_start_volume"] = sc.bar_start_volume
        return jsonify(out)

    @app.route("/api/debug/reset_cache", methods=["POST"])
    def reset_cache():
        gate = _require_debug_enabled()
        if gate is not None:
            return gate

        from ..engine.data_cache import SUPPORTED_SYMBOLS

        data = request.get_json(silent=True) or {}
        symbol = (data.get("symbol") or "NIFTY").upper()
        if symbol not in SUPPORTED_SYMBOLS:
            return jsonify({"error": f"Unsupported symbol {symbol}"}), 400

        cache = engine_state.cache
        sc = cache.symbols.get(symbol)
        if sc is None:
            return jsonify({"error": f"Symbol {symbol} not in cache"}), 404

        with cache.lock:
            sc.ohlc = pd.DataFrame()
            sc.spot_ltp = 0.0
            sc.daily_high = 0.0
            sc.daily_low = float("inf")
            sc.daily_date = None
            sc.latest_trace_id = None
            sc._otel_ctx = None
            sc.bar_start_volume = 0  # Fix 2: reset per-bar volume baseline
        flask_logger.warning(f"[DEBUG_RESET] {symbol} cache reset")
        return jsonify({"ok": True, "symbol": symbol})

    @app.route("/api/debug/list_routes", methods=["GET"])
    def list_routes():
        gate = _require_debug_enabled()
        if gate is not None:
            return gate

        from flask import current_app
        rules = []
        for rule in sorted(current_app.url_map.iter_rules(), key=lambda r: r.rule):
            if rule.endpoint == "static":
                continue
            rules.append({
                "rule": rule.rule,
                "methods": sorted(m for m in rule.methods if m not in ("HEAD", "OPTIONS")),
                "endpoint": rule.endpoint,
            })
        return jsonify({"count": len(rules), "routes": rules})

    @app.route("/debug/test", methods=["GET"])
    def serve_trace_test_html():
        """Serve the SSE trace diagnostic HTML from the same origin as the API.

        This avoids CORS / file:// issues that occur when opening the file
        directly. Same-origin, no preflight, no auth header problems.
        """
        from pathlib import Path
        html_path = Path(__file__).parent.parent / "weekend_trace_test.html"
        if not html_path.exists():
            return jsonify({"error": f"HTML not found at {html_path}"}), 404
        return html_path.read_text(encoding="utf-8"), 200, {"Content-Type": "text/html; charset=utf-8"}
