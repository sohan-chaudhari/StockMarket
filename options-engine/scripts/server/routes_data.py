import time
from datetime import datetime

import pytz
from flask import jsonify, request

from . import auth, engine_state
from .engine_state import _expiry_cache, flask_logger
from .providers import sanitize_data


def register_routes(app):
    @app.route("/api/option_chain", methods=["GET"])
    @auth.require_auth
    def get_option_chain():
        cache = engine_state.cache
        if cache is None:
            return jsonify([])
        symbol = request.headers.get("X-Symbol", "NIFTY").upper()
        sc = cache.symbols.get(symbol)
        if not sc:
            return jsonify([])
        with cache.lock:
            return jsonify(sanitize_data(sc.greeks_chain))

    @app.route("/api/instruments", methods=["GET"])
    @auth.require_auth
    def get_instruments():
        engine = engine_state.engine
        if engine is None:
            return jsonify({"symbol": "NIFTY", "supported": ["NIFTY", "BANKNIFTY"], "expiries": []})
        symbol = request.headers.get("X-Symbol", "NIFTY").upper()
        now = time.time()
        if _expiry_cache["expiries"] is None or now - _expiry_cache["time"] > 60:
            try:
                _expiry_cache["expiries"] = engine.api_client.get_active_expiries(symbol)
                _expiry_cache["time"] = now
            except Exception as e:
                flask_logger.error(f"Failed to fetch expiries: {e}")
        return jsonify(
            {
                "symbol": symbol,
                "supported": list(engine.supported_indices.keys()),
                "expiries": _expiry_cache["expiries"] or [],
            }
        )

    @app.route("/api/oi_microstructure", methods=["GET"])
    @auth.require_auth
    def get_oi_microstructure():
        try:
            cache = engine_state.cache
            symbol = request.headers.get("X-Symbol", "NIFTY").upper()
            sc = cache.symbols.get(symbol)
            if not sc:
                return jsonify({})
            with cache.lock:
                data = dict(sc.oi_microstructure) if sc.oi_microstructure else {}
            return jsonify(sanitize_data(data))
        except Exception as e:
            flask_logger.error(f"Error in /api/oi_microstructure: {e}")
            return jsonify({}), 200

    @app.route("/api/eife", methods=["GET"])
    @auth.require_auth
    def get_eife():
        try:
            cache = engine_state.cache
            symbol = request.headers.get("X-Symbol", "NIFTY").upper()
            sc = cache.symbols.get(symbol)
            if not sc:
                return jsonify({})
            with cache.lock:
                data = dict(sc.eife_data) if sc.eife_data else {}
            # Attach flow history for frontend chart
            try:
                data["flow_history"] = list(getattr(sc, "flow_history", []))
            except Exception:
                data["flow_history"] = []
            return jsonify(sanitize_data(data))
        except Exception as e:
            flask_logger.error(f"Error in /api/eife: {e}")
            return jsonify({}), 200
    @app.route("/api/price_consistency", methods=["GET"])
    @auth.require_auth
    def get_price_consistency():
        try:
            cache = engine_state.cache
            symbol = request.headers.get("X-Symbol", "NIFTY").upper()
            sc = cache.symbols.get(symbol)
            with cache.lock:
                greeks_chain = sc.greeks_chain if sc and sc.greeks_chain else []
                live_prices = dict(cache.live_prices) if cache.live_prices else {}

                live_count = 0
                stale_count = 0
                price_audit = []

                now = datetime.now(pytz.timezone("Asia/Kolkata"))

                for opt in greeks_chain[:20]:
                    strike = opt.get("strikePrice", 0)
                    opt_type = opt.get("optionType", "")
                    ltp = opt.get("ltp", 0)
                    ws_ts = opt.get("websocket_ts")

                    if ws_ts:
                        age_sec = (now - ws_ts).total_seconds()
                        source = "WEBSOCKET_LIVE" if age_sec < 5 else "WEBSOCKET_STALE"
                        live_count += 1
                    else:
                        age_sec = 999
                        source = "BATCH_API_ONLY"
                        stale_count += 1

                    price_audit.append(
                        {
                            "strike": strike,
                            "type": opt_type,
                            "ltp": ltp,
                            "source": source,
                            "age_seconds": age_sec,
                        }
                    )

                return jsonify(
                    sanitize_data(
                        {
                            "live_prices_count": len(live_prices),
                            "live_price_updates": cache.live_prices_update_count,
                            "greeks_chain_length": len(greeks_chain),
                            "websocket_fresh_count": live_count,
                            "batch_api_stale_count": stale_count,
                            "sample_audit": price_audit,
                            "timestamp": str(now),
                        }
                    )
                )
        except Exception as e:
            flask_logger.error("Error in /api/price_consistency: %s", e)
            return jsonify({"error": "Internal server error"}), 500
