import traceback
from datetime import datetime, timedelta

from flask import jsonify, request

from src.database.db_manager import get_db_manager

from . import auth, engine_state
from .providers import sanitize_data


def register_routes(app):
    @app.route("/api/signals", methods=["GET"])
    @auth.require_auth
    def get_signals():
        try:
            cache = engine_state.cache
            engine = engine_state.engine
            symbol = request.headers.get("X-Symbol", "NIFTY").upper()
            sc = cache.symbols.get(symbol)
            if not sc:
                return jsonify({"status": "error", "message": "Invalid symbol"}), 400

            with cache.lock:
                focused = sc.focused_token
                focused_str = str(focused) if focused else None

                merged_smc = {}
                max_smc_cache_size = 50

                if len(sc.options_smc) > max_smc_cache_size:
                    tokens_by_recency = sorted(
                        sc.options_smc.items(),
                        key=lambda x: sc.last_fetch_time.get(f"opt_{x[0]}", datetime.min),
                        reverse=True,
                    )[:max_smc_cache_size]
                    sc.options_smc = dict(tokens_by_recency)

                for token, smc_features in sc.options_smc.items():
                    token_str = str(token)
                    combined = (
                        smc_features.copy()
                        if isinstance(smc_features, dict)
                        else {"features": smc_features}
                    )
                    show_ohlc = focused_str and token_str == focused_str

                    if show_ohlc:
                        if token in sc.options_ohlc:
                            combined["ohlc"] = sc.options_ohlc[token].tail(200)
                        else:
                            combined["ohlc"] = []
                    else:
                        combined["ohlc"] = []
                        combined = {
                            "order_blocks": combined.get("order_blocks", []),
                            "fvgs": combined.get("fvgs", []),
                            "logical_tp": combined.get("logical_tp", 0),
                            "logical_sl": combined.get("logical_sl", 0),
                            "ohlc": [],
                        }

                    merged_smc[token_str] = combined

                data = {
                    "history": list(sc.decision_logs),
                    "options_smc": merged_smc,
                    # index_ohlc is intentionally excluded here.
                    # The SSE stream (providers.py) is the authoritative source for live
                    # index OHLC — it pushes the current bar's O/H/L/C on every tick.
                    # Sending 1500 candles via this 1s poll was causing the frontend to
                    # call chart.setData() every second, wiping the properly-merged
                    # historical data and causing the chart to mismatch AngelOne.
                    # Full history is bootstrapped once by /api/full_index_history.
                    "index_smc": dict(sc.latest_signal.get("index_smc", {})),
                    "global_smc": dict(engine.global_smc.get(symbol, {})) if engine.global_smc else {},
                    "greeks_status": sc.greeks_status,
                }
                _sig = sc.latest_signal
                # 2026-11-03 (I2): chain health + signal age, computed fresh so
                # the UI can distinguish "current signal" from "preserved signal
                # on a stale chain".
                try:
                    from scripts.engine import chain_state as _cs
                    from scripts.engine.job_registry import _is_market_hours as _mh
                    data["chain_state"] = _cs.compute_state(sc, market_open=_mh())
                    data["chain_age_secs"] = _cs.chain_age_secs(sc)
                except Exception:
                    pass
                if _sig:
                    _ts = _sig.get("timestamp", "")
                    # 2026-11-03 (I2): the age of the signal itself (not just of
                    # the engine cycle). `latest_signal` is preserved between
                    # cycles by design, so a 6-minute-old strike/premium can look
                    # current; the UI now gets this number and can say so.
                    try:
                        from src.utils import clock as _clock
                        data["signal_age_secs"] = _clock.age_secs(_ts)
                    except Exception:
                        data["signal_age_secs"] = None
                    # last_cycle_at is injected every cycle (even NO_SIGNAL) by signal_engine.
                    # Use it for the engine-alive staleness check. Fall back to timestamp
                    # for backends that haven't run a fresh cycle yet (startup / old cache).
                    _cycle_ts = _sig.get("last_cycle_at") or _ts
                    _CYCLE_STALE_MINS = 20   # engine cycle not seen in 20 min → warn
                    _SIGNAL_DEAD_MINS  = 120  # engine truly gone → full STALE status
                    try:
                        # Parse the cycle timestamp (ISO from pd.Timestamp.now().isoformat())
                        if _cycle_ts and len(_cycle_ts) > 8:
                            _cycle_time = datetime.fromisoformat(_cycle_ts)
                            if _cycle_time.tzinfo is not None:
                                _cycle_time = _cycle_time.replace(tzinfo=None)
                        elif len(_cycle_ts) == 8 and _cycle_ts.count(":") == 2:
                            _t = datetime.strptime(_cycle_ts, "%H:%M:%S").time()
                            _cycle_time = datetime.combine(datetime.now().date(), _t)
                        else:
                            _cycle_time = datetime.now()  # assume fresh if unparseable

                        _age_seconds = (datetime.now() - _cycle_time).total_seconds()
                        _age_minutes = _age_seconds / 60

                        if _age_minutes > _SIGNAL_DEAD_MINS:
                            data["latest"] = {"status": "STALE", "signal": "NO_SIGNAL", "tier": "NO_TRADE", "timestamp": _ts}
                            data["is_stale"] = True
                            data["stale_age_minutes"] = round(_age_minutes, 1)
                        elif _age_minutes > _CYCLE_STALE_MINS:
                            data["latest"] = dict(_sig)
                            data["latest"]["is_stale"] = True
                            data["is_stale"] = True
                            data["stale_age_minutes"] = round(_age_minutes, 1)
                        else:
                            data["latest"] = dict(_sig)
                    except Exception:
                        data["latest"] = dict(_sig) if _sig else {}
                else:
                    data["latest"] = {}

                # Mirror the freshness fields onto `latest` so the UI can read
                # them from the same object it already renders.
                if isinstance(data.get("latest"), dict):
                    data["latest"].setdefault("chain_state", data.get("chain_state"))
                    data["latest"].setdefault("chain_age_secs", data.get("chain_age_secs"))
                    data["latest"].setdefault("signal_age_secs", data.get("signal_age_secs"))
                    # 2026-11-03 (P3): `latest` carried two full duplicates —
                    # index_smc (253 KB) is already served at the top level, and
                    # tuesday_decay_projection (60 KB) is already served by
                    # /api/status (the decay panel reads it from there). Dropping
                    # both removes >300 KB from every 3 s poll.
                    data["latest"].pop("index_smc", None)
                    data["latest"].pop("tuesday_decay_projection", None)

                # ── Conditional SMC (P3) ──────────────────────────────
                # index_smc (253 KB) + global_smc (67 KB) change at most once per
                # 5m bar but were re-sent every poll. options_smc is excluded from
                # the etag on purpose: it embeds the focused contract's live OHLC
                # series, which changes on every tick, so hashing it would defeat
                # the whole mechanism. The client echoes the etag it holds; when it
                # still matches we omit the two big blocks and it keeps its copy.
                try:
                    import hashlib as _hl
                    import json as _json
                    _smc_bundle = {
                        "index_smc": data.get("index_smc") or {},
                        "global_smc": data.get("global_smc") or {},
                    }
                    _smc_etag = _hl.md5(
                        _json.dumps(_smc_bundle, sort_keys=True, default=str).encode()
                    ).hexdigest()[:16]
                    data["smc_etag"] = _smc_etag
                    if request.args.get("smc_etag") == _smc_etag:
                        data.pop("index_smc", None)
                        data.pop("global_smc", None)
                        data["smc_unchanged"] = True
                except Exception:
                    pass
            sanitized = sanitize_data(data)
            return jsonify(sanitized)
        except Exception as e:
            engine_state.flask_logger.error(f"Error in /api/signals: {e}")
            engine_state.flask_logger.error(traceback.format_exc())
            return jsonify({"status": "error", "message": "Internal server error"}), 500

    @app.route("/api/full_index_history", methods=["GET"])
    @auth.require_auth
    def get_full_index_history():
        try:
            engine = engine_state.engine
            symbol = (
                request.args.get("symbol")
                or request.headers.get("X-Symbol", "NIFTY")
            ).upper()
            ticker_id = engine.ticker_map.get(symbol, 1)
            db = get_db_manager()

            # 2026-11-03: was a 180-day window (~9 200 bars, 1.18 MB per poll).
            # The 5m chart only needs recent sessions, and the browser fetches
            # this every 60 s — 1.18 MB of JSON was a big part of why the chart
            # felt slow. Default 20 sessions (~1 500 bars, ~190 KB).
            try:
                _days = int(request.args.get("days") or 20)
            except (TypeError, ValueError):
                _days = 20
            _days = max(1, min(_days, 120))
            from src.utils.clock import now_ist as _now_ist_fn
            _now_ist = _now_ist_fn()

            history_df = db.get_optimized_ohlc(
                ticker_id,
                # 2026-11-03: MUST be timezone-aware. The DB session is pinned to
                # Asia/Kolkata, so a naive `datetime.now()` (host = UTC) was
                # interpreted as IST and the window ended 5h30m "early" — every
                # bar after ~09:30 IST was cut from the response. The gap was
                # masked while the process had those bars in memory, so it only
                # showed up after a restart (only the post-restart live bars were
                # merged back in).
                _now_ist - timedelta(days=_days),
                _now_ist,
                limit=20000,
            )

            if not history_df.empty:
                if "timestamp" in history_df.columns:
                    history_df = history_df.rename(columns={"timestamp": "time"})
                    
            # Fix: Only merge the CURRENT LIVE bar from sc.ohlc (last row).
            # The DB already has authoritative AngelOne REST OHLC for all CLOSED bars.
            # Merging the entire sc.ohlc was overwriting accurate DB candles with
            # tick-sampled highs/lows that miss extreme intrabar moves, causing
            # the chart to look different from AngelOne/TradingView.
            sc = engine_state.cache.symbols.get(symbol)
            if sc is not None:
                with engine_state.cache.lock:
                    _live_df = sc.ohlc.copy()
                if not _live_df.empty:
                    import pandas as pd
                    _live_df["time"] = pd.to_datetime(_live_df["time"])
                    if _live_df["time"].dt.tz is not None:
                        _live_df["time"] = _live_df["time"].dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)

                    if not history_df.empty and "time" in history_df.columns:
                        history_df["time"] = pd.to_datetime(history_df["time"])
                        if history_df["time"].dt.tz is not None:
                            history_df["time"] = history_df["time"].dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)
                        # Merge: DB owns all closed bars, sc.ohlc owns any newer bars (including current live bar)
                        # that have not yet been written to the database.
                        last_db_time = history_df["time"].max()
                        _newer_bars = _live_df[_live_df["time"] > last_db_time].copy()
                        if not _newer_bars.empty:
                            history_df = pd.concat([history_df, _newer_bars], ignore_index=True)
                    else:
                        history_df = _live_df

                    history_df = (
                        history_df
                        .drop_duplicates(subset=["time"], keep="last")
                        .sort_values("time")
                    )

            return jsonify(sanitize_data(history_df))
        except Exception as e:
            engine_state.flask_logger.error(f"Error in /api/full_index_history: {e}")
            return jsonify([])

    @app.route("/api/history", methods=["GET"])
    @auth.require_auth
    def get_history():
        try:
            db = get_db_manager()
            history = db.get_signal_history(limit=50)
            return jsonify(sanitize_data(history))
        except Exception as e:
            engine_state.flask_logger.error(f"Error in /api/history: {e}")
            return jsonify({"status": "error", "message": "Internal server error"}), 500

    @app.route("/api/alpha_metrics", methods=["GET"])
    @auth.require_auth
    def get_alpha_metrics():
        try:
            db = get_db_manager()
            rows = db.execute_query(
                """SELECT timestamp, regime, target_strike, signal_direction, total_score
                   FROM signal_archive
                   ORDER BY timestamp DESC LIMIT 20""",
                fetch=True,
            )
            if not rows:
                return jsonify([])
            result = []
            _skipped = 0
            for r in rows:
                try:
                    result.append(
                        {
                            "timestamp": str(r[0]) if r[0] else "",
                            "regime": r[1] or "",
                            "strike": r[2] or "",
                            "direction": r[3] or "",
                            "score": float(r[4]) if r[4] is not None else 0,
                            "adx": 0,
                        }
                    )
                except Exception:
                    _skipped += 1
                    continue
            if _skipped:
                engine_state.flask_logger.debug("Skipped %d unparseable alpha metrics rows", _skipped)
            return jsonify(result)
        except Exception as e:
            engine_state.flask_logger.error(f"Alpha metrics error: {e}")
            return jsonify([])

    @app.route("/api/signal_archive", methods=["GET"])
    @auth.require_auth
    def get_signal_archive():
        try:
            db = get_db_manager()
            rows = db.execute_query(
                """SELECT * FROM (
                      SELECT DISTINCT ON (signal_direction, target_strike, DATE(timestamp))
                             id, timestamp, regime, target_strike, signal_direction,
                             premium_price, total_score, reasoning, adx_value, pcr_value
                      FROM signal_archive
                      ORDER BY signal_direction, target_strike, DATE(timestamp), timestamp DESC
                   ) subquery
                   ORDER BY timestamp DESC
                   LIMIT 100""",
                fetch=True,
            )
            if not rows:
                return jsonify([])
            result = []
            for r in rows:
                try:
                    is_dict = isinstance(r, dict)
                    result.append(
                        {
                            "id": r.get("id") if is_dict else r[0],
                            "timestamp": str(r.get("timestamp") if is_dict else r[1])
                            if (r.get("timestamp") if is_dict else r[1])
                            else "",
                            "regime": str((r.get("regime") if is_dict else r[2]) or ""),
                            "target_strike": str((r.get("target_strike") if is_dict else r[3]) or ""),
                            "signal_direction": str(
                                (r.get("signal_direction") if is_dict else r[4]) or ""
                            ),
                            "premium_price": float((r.get("premium_price") if is_dict else r[5]) or 0),
                            "total_score": float((r.get("total_score") if is_dict else r[6]) or 0),
                            "reasoning": str((r.get("reasoning") if is_dict else r[7]) or ""),
                            "adx_value": float((r.get("adx_value") if is_dict else r[8]) or 0),
                            "pcr_value": float((r.get("pcr_value") if is_dict else r[9]) or 0),
                        }
                    )
                except Exception as row_err:
                    engine_state.flask_logger.warning(f"Skipping archive row: {row_err}")
                    continue
            return jsonify(result)
        except Exception as e:
            engine_state.flask_logger.error(f"Signal archive error: {e}")
            return jsonify([])
