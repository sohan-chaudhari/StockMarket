import traceback
from datetime import datetime

import pytz
from flask import jsonify, request

from . import auth, engine_state
from .providers import sanitize_data


def register_routes(app):
    @app.route("/api/status", methods=["GET"])
    @auth.require_auth
    def get_status():
        try:
            cache = engine_state.cache
            if cache is None:
                return jsonify({"error": "Engine not ready", "nifty": 0, "market_status": "OFFLINE"}), 200
            engine = engine_state.engine
            symbol = request.headers.get("X-Symbol", "NIFTY").upper()
            sc = cache.symbols.get(symbol)
            if not sc:
                return jsonify({"error": f"Unsupported symbol: {symbol}"}), 400

            with cache.lock:
                nifty_price = sc.spot_ltp or 0
                vix_price = float(cache.vix_ohlc["close"].iloc[-1]) if not cache.vix_ohlc.empty else 0
                latest_sig = dict(sc.latest_signal)
                next_day_pred = dict(cache.next_day_prediction) if cache.next_day_prediction else {}
                gift_nifty_ltp = cache.gift_nifty_ltp if hasattr(cache, "gift_nifty_ltp") else 0
                gift_nifty_premium = (
                    cache.gift_nifty_premium if hasattr(cache, "gift_nifty_premium") else 0
                )
                _daily_low = getattr(sc, "daily_low", float("inf"))
                _daily_high = getattr(sc, "daily_high", 0)

            oi_micro = {}
            with cache.lock:
                oi_micro = dict(sc.oi_microstructure) if sc.oi_microstructure else {}

            try:
                expiries = engine.api_client.get_active_expiries(symbol)
                active_exp = expiries[0] if expiries else "--"
            except Exception as e:
                engine_state.flask_logger.debug("Failed to fetch expiries: %s", e)
                active_exp = "--"

            hybrid_adx = latest_sig.get("hybrid_adx", {})
            adx_15m = hybrid_adx.get("adx_15m", 0)
            adx_5m = hybrid_adx.get("adx_5m", 0)
            trend_strength = hybrid_adx.get("trend_strength", "NONE")
            is_confirmed = hybrid_adx.get("is_confirmed", False)
            trade_type = latest_sig.get("trade_type", "HOLD")
            strike_distance = latest_sig.get("strike_distance", "1SD")

            _ms = dict(latest_sig.get("market_story", {}))
            _today_open = _ms.get("today_open", 0)
            _signal_low = _ms.get("today_low", 0)
            _signal_high = _ms.get("today_high", 0)
            _merged_low = (
                min(_signal_low, _daily_low)
                if _signal_low > 0
                else (_daily_low if _daily_low < float("inf") else 0)
            )
            _merged_high = max(_signal_high, _daily_high)
            _ms["current_price"] = nifty_price
            _ms["price_change_pct"] = (
                round((nifty_price - _today_open) / max(_today_open, 1) * 100, 2)
                if _today_open > 0
                else 0
            )
            _ms["today_low"] = _merged_low
            _ms["today_high"] = _merged_high
            _ms["intraday_position_pct"] = (
                round((nifty_price - _merged_low) / max(_merged_high - _merged_low, 1) * 100, 1)
                if _merged_high > _merged_low
                else 50
            )

            _prev_close = (cache.fii_data or {}).get("nifty_close", 0)
            if _prev_close > 0:
                _change = nifty_price - _prev_close
                _change_pct = round(_change / _prev_close * 100, 2)
            else:
                _change = 0
                _change_pct = 0

            _now = datetime.now(pytz.timezone("Asia/Kolkata"))
            _now_hour = _now.hour
            _now_minute = _now.minute
            _now_weekday = _now.weekday()
            _market_open = _now_weekday < 5 and (
                (_now_hour == 9 and _now_minute >= 15)
                or (9 < _now_hour < 15)
                or (_now_hour == 15 and _now_minute <= 30)
            )
            _market_status = "OPEN" if _market_open else "CLOSED"

            return jsonify(
                sanitize_data(
                    {
                        "symbol": symbol,
                        "nifty": nifty_price,
                        "change": _change,
                        "change_pct": _change_pct,
                        "nifty_ltp": nifty_price,
                        "nifty_price": nifty_price,
                        "vix": vix_price,
                        "india_vix": vix_price,
                        "regime": engine.current_regime,
                        "active_expiry": active_exp,
                        "timestamp": datetime.now().strftime("%H:%M:%S"),
                        "market_status": _market_status,
                        "signal_tier": latest_sig.get("tier", "NONE"),
                        "confidence": latest_sig.get("total_score", 0),
                        "confidence_score": latest_sig.get("total_score", 0),
                        "total_score": latest_sig.get("total_score", 0),
                        "adaptive_threshold": latest_sig.get("adaptive_threshold", 0),
                        "atr_value": latest_sig.get("breakdown", {}).get("atr_value", 0),
                        "oi_score": latest_sig.get("breakdown", {}).get("oi_score", 0)
                        or latest_sig.get("oi_details", {}).get("oi_quality_score", 0),
                        "breakdown": latest_sig.get(
                            "breakdown",
                            {
                                "regime": 0,
                                "base_score": 0,
                                "iv_adj": 0,
                                "iv_context": "NORMAL",
                                "structure_quality": 0,
                                "theta": 0,
                                "oi_score": 0,
                                "atr_value": 0,
                                "inst_flow": 0,
                            },
                        ),
                        "institutional_flow": latest_sig.get("institutional_flow", {}),
                        "fii_data": cache.fii_data or {},
                        "next_day_prediction": next_day_pred,
                        "tuesday_decay_projection": latest_sig.get("tuesday_decay_projection"),
                        "gift_nifty_ltp": gift_nifty_ltp,
                        "gift_nifty_premium": gift_nifty_premium,
                        "gift_nifty_change": round((((gift_nifty_ltp or 0) - (nifty_price or 0)) / max(nifty_price or 1, 1)) * 100, 2) if (nifty_price or 0) > 0 and (gift_nifty_ltp or 0) > 0 else 0,
                        "adx_15m": adx_15m,
                        "adx_5m": adx_5m,
                        "trend_strength": trend_strength,
                        "is_confirmed": is_confirmed,
                        "trade_type": trade_type,
                        "strike_distance": strike_distance,
                        "theta_score": latest_sig.get("theta_score", 0),
                        "theta_recommendation": latest_sig.get("theta_recommendation", None),
                        "spread_details": latest_sig.get("spread_details", {}),
                        "trend_momentum": latest_sig.get("trend_momentum", {}),
                        "hysteresis_status": latest_sig.get("hysteresis_status", {}),
                        "risk_reward": latest_sig.get("risk_reward", {}),
                        "exhaustion": latest_sig.get("exhaustion", {}),
                        "vix_context": latest_sig.get("vix_context", {}),
                        "market_story": _ms,
                        "entry_prices": latest_sig.get("entry_prices", {}),
                        "trade_structure": latest_sig.get("trade_structure", {}),
                        "exit_strategy": latest_sig.get("exit_strategy", {}),
                        "eife_data": dict(sc.eife_data) if sc.eife_data else {},
                        "oi_microstructure": {
                            "max_call_oi_strike": oi_micro.get("max_call_oi_strike", 0),
                            "max_put_oi_strike": oi_micro.get("max_put_oi_strike", 0),
                            "call_put_ratio": oi_micro.get("call_put_ratio", 0),
                            "concentration_pct": oi_micro.get("concentration_pct", 0),
                            "buildup_interpretation": oi_micro.get(
                                "buildup_interpretation", "INITIALIZING"
                            ),
                            "migration_direction": oi_micro.get("migration_direction", "STABLE"),
                            "migration_velocity": oi_micro.get("migration_velocity", 0),
                            "liquidity_pockets": oi_micro.get("liquidity_pockets", []),
                            "positioning_state": oi_micro.get("positioning_state", {}),
                            "call_walls": oi_micro.get("call_walls", []),
                            "put_walls": oi_micro.get("put_walls", []),
                        },
                        "key_levels": latest_sig.get("key_levels", {}),
                    }
                )
            )
        except Exception as e:
            engine_state.flask_logger.error(f"Error in /api/status: {e}")
            engine_state.flask_logger.error(traceback.format_exc())
            return jsonify(
                {
                    "nifty": 0,
                    "vix": 0,
                    "regime": "ERROR",
                    "active_expiry": "--",
                    "signal_tier": "NONE",
                    "confidence": 0,
                    "breakdown": {},
                }
            ), 200

    @app.route("/api/global_markets", methods=["GET"])
    def get_global_markets():
        try:
            cache = engine_state.cache
            with cache.lock:
                gm = dict(getattr(cache, "global_markets", {}))
            return jsonify(
                sanitize_data(
                    {
                        "sp500": gm.get("sp500", {}).get("close", 0),
                        "sp500_change": gm.get("sp500", {}).get("change", 0),
                        "nasdaq": gm.get("nasdaq", {}).get("close", 0),
                        "nasdaq_change": gm.get("nasdaq", {}).get("change", 0),
                        "dowjones": gm.get("dow", {}).get("close", 0),
                        "dowjones_change": gm.get("dow", {}).get("change", 0),
                        "brent_crude": gm.get("brent", {}).get("close", 0),
                        "brent_crude_change": gm.get("brent", {}).get("change", 0),
                    }
                )
            )
        except Exception as e:
            engine_state.flask_logger.error(f"Error in /api/global_markets: {e}")
            return jsonify({"error": "Internal server error"}), 500

    @app.route("/api/fii_data", methods=["GET"])
    def get_fii_data():
        try:
            cache = engine_state.cache
            with cache.lock:
                data = cache.fii_data or {}
                last_fetch = str(cache.last_fii_fetch) if cache.last_fii_fetch else None
            return jsonify(sanitize_data({"data": data, "last_fetch": last_fetch}))
        except Exception as e:
            return jsonify({"data": {}, "last_fetch": None, "error": "Internal server error"}), 500
