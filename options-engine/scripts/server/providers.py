import contextlib
import json
import socket
import threading
import time
from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal

import numpy as np
import pandas as pd
from flask import Response, has_request_context, jsonify, request

from ..engine.data_cache import SUPPORTED_SYMBOLS
from ..engine.tracing import _OTEL_AVAILABLE, restore_context, span
from .metrics import sse_connections_active

# ── SSE rate limiting ─────────────────────────────────────────────
_sse_connections: dict[str, list[float]] = defaultdict(list)
_sse_lock = threading.Lock()
MAX_SSE_PER_IP = 10
SSE_TIMEOUT = 30  # stale entries expire after 30s


def _sse_connect(ip: str) -> bool:
    """Register an SSE connection for *ip*. Returns False if rate limited."""
    now = time.time()
    with _sse_lock:
        connections = _sse_connections[ip]
        connections[:] = [t for t in connections if now - t < SSE_TIMEOUT]
        if len(connections) >= MAX_SSE_PER_IP:
            return False
        connections.append(now)
    sse_connections_active.inc()
    return True


def _sse_disconnect(ip: str):
    """Remove the most recent SSE connection record for *ip*."""
    with _sse_lock:
        conns = _sse_connections.get(ip)
        if conns:
            sse_connections_active.dec()
            conns.pop()
            if not conns:
                del _sse_connections[ip]


def sanitize_data(data):
    if isinstance(data, dict):
        return {k: sanitize_data(v) for k, v in data.items()}
    elif isinstance(data, list):
        return [sanitize_data(v) for v in data]
    elif isinstance(data, (np.int64, np.int32, np.int16, np.int8)):
        return int(data)
    elif isinstance(data, (np.float64, np.float32)):
        return float(data)
    elif isinstance(data, np.bool_):
        return bool(data)
    elif isinstance(data, (np.ndarray, pd.Series, pd.Index)):
        return sanitize_data(data.tolist())
    elif isinstance(data, pd.DataFrame):
        return sanitize_data(data.to_dict("records"))
    elif pd.isna(data):
        return None
    elif isinstance(data, (datetime, pd.Timestamp, np.datetime64)):
        ts = data if hasattr(data, "isoformat") else pd.to_datetime(data)
        if ts.tzinfo is None:
            ts = pd.to_datetime(ts).tz_localize("Asia/Kolkata")
        return str(ts.isoformat())
    return data


from flask.json.provider import DefaultJSONProvider


class UpdatedJSONProvider(DefaultJSONProvider):
    def default(self, obj):
        if isinstance(obj, np.bool_):
            return bool(obj)
        if isinstance(obj, np.integer):
            return int(obj)
        if isinstance(obj, np.floating):
            return float(obj)
        if isinstance(obj, (datetime, pd.Timestamp, np.datetime64)):
            ts = pd.to_datetime(obj)
            if ts.tzinfo is None:
                ts = ts.tz_localize("Asia/Kolkata")
            return str(ts.isoformat())
        # Postgres DECIMAL/DATE columns arrive as Decimal/date via psycopg2.
        # date must be checked AFTER datetime (datetime is a date subclass).
        if isinstance(obj, Decimal):
            return float(obj)
        if isinstance(obj, date):
            return obj.isoformat()
        if isinstance(obj, np.ndarray):
            return obj.tolist()
        return super().default(obj)


def get_local_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception as e:
        import logging
        logging.getLogger("flask_backend").debug("get_local_ip fallback: %s", e)
        return "127.0.0.1"


def build_chain_delta(chain, last_sig, max_items: int = 600):
    """Return (updates, new_sig) for option contracts whose LTP/OI changed.

    Sent over SSE so premiums reach the browser at tick cadence instead of the
    next REST poll. Delta-only: a quiet contract costs nothing after its first
    emission. ``updates`` is ``[[token, ltp, oi], ...]`` — deliberately compact
    (the whole near-month chain is ~150 contracts ≈ 4 KB on first push).
    """
    updates = []
    new_sig = {}
    for opt in chain:
        token = opt.get("token")
        if not token:
            continue
        try:
            ltp = float(opt.get("ltp") or 0)
        except (TypeError, ValueError):
            continue
        if ltp <= 0:
            continue
        token = str(token)
        try:
            oi = int(float(opt.get("oi") or 0))
        except (TypeError, ValueError):
            oi = 0
        new_sig[token] = (ltp, oi)
        prev = last_sig.get(token)
        if prev is None or prev[0] != ltp or prev[1] != oi:
            updates.append([token, round(ltp, 2), oi])
            if len(updates) >= max_items:
                break
    return updates, new_sig


def price_stream():
    import logging as _lg
    _log = _lg.getLogger("flask_backend")
    ip = request.remote_addr if has_request_context() else "unknown"
    rate_limited = ip != "unknown" and not _sse_connect(ip)
    if rate_limited:
        return jsonify({"error": f"Too many SSE connections from {ip}"}), 429

    # Bug #7 fix: read symbol from query param first, fall back to X-Symbol header
    # websocketService.js sends X-Symbol header AND ?symbol= query param (after fix)
    symbol = (
        request.args.get("symbol")
        or request.headers.get("X-Symbol", "NIFTY")
    ).upper()
    if symbol not in SUPPORTED_SYMBOLS:
        symbol = "NIFTY"  # safe fallback instead of 400 error
    _log.debug(f"SSE price_stream ENTRY — symbol={symbol}")

    # Captured here (request context available) for the paper-order-close
    # push below — generate() runs after the request context may have torn
    # down for long-lived SSE connections, so this must not be a lazy lookup.
    _user_id = None
    if has_request_context():
        _user_id = (getattr(request, "current_user", None) or {}).get("user_id")

    def generate():
        from . import engine_state
        cache = engine_state.cache
        _sym_event = None
        try:
            if cache is None:
                _log.warning("SSE — engine_state.cache is None!")
                yield f"data: {json.dumps({'error': 'Engine not ready', 'symbol': symbol})}\n\n"
                return
            sc = cache.symbols.get(symbol)
            if sc is None:
                _log.warning(f"SSE — symbol {symbol} NOT FOUND in cache!")
                return
            # Fix 2a: per-symbol monotonic sequence counter. Only incremented on
            # real ticks (_event_set=True). Heartbeats reuse the last seq value so
            # the client seq-guard never drops a real tick that follows a heartbeat.
            _seq_counter = [0]
            # Unique connection identifier sent with every push so the client can
            # detect a new SSE session (after server restart / reconnect) and reset
            # its seq guard — preventing stale high-seq from dropping all new events.
            import uuid as _uuid
            _conn_id = str(_uuid.uuid4())
            # Register a client-specific SSE trigger event to support multiple concurrent clients.
            _sym_event = cache.register_sse_listener(symbol)
            _log.debug(f"SSE — cache OK. spot_ltp={sc.spot_ltp} conn_id={_conn_id}")
            last_price = -1.0
            _last_candle_push = 0.0
            _last_pushed_trace_id = None  # skip push when snapshot hasn't changed
            _last_candle_ohlc = None  # reused when try-lock fails on candle read
            # 2026-11-03: whole-chain premium push. The tick thread updates the
            # chain in memory; without this the browser only saw premiums on the
            # 3s REST poll. Delta-only + throttled (2.5 Hz) keeps it ~a few KB.
            _last_chain_push = 0.0
            _last_chain_sig = {}
            _chain_updates = None
            loop_count = 0
            import time as _time
            while True:
                loop_count += 1
                _sse_cycle_start = _time.time()
                try:
                    # Use client-specific event so only ticks for *this* symbol wake us up.
                    _wait_start = _time.time()
                    _event_set = _sym_event.wait(timeout=1)  # 1s max latency heartbeat
                    _wait_dur = _time.time() - _wait_start
                    if _event_set:
                        _sym_event.clear()
                        # Keep legacy shared event in sync
                        cache._sse_event.clear()
                except RuntimeError:
                    _log.warning("SSE — _sse_event.wait RuntimeError, returning")
                    return

                # Paper-order-close push (added 2026-07-09) — drained every
                # loop iteration (at least once/sec via the wait(timeout=1)
                # above) regardless of whether a price tick is also due, so a
                # closed position reaches the frontend in ~1s instead of
                # waiting for the next poll (previously up to 5s stale).
                if _user_id:
                    try:
                        from .paper_trading_engine import drain_close_events
                        for _close_evt in drain_close_events(_user_id):
                            yield f"data: {json.dumps(_close_evt, default=str)}\n\n"
                    except Exception as _ce_err:
                        _log.error(f"SSE paper_order_closed push failed: {_ce_err}")

                # ── Snapshot data ──
                # Price is read LOCK-FREE — CPython's GIL guarantees atomic
                # reads/writes for simple float attributes. Eliminates the
                # priority inversion where the native tick thread re-acquires
                # cache.lock faster than the SSE greenlet can be scheduled.
                price = sc.spot_ltp
                trace_id = getattr(sc, "latest_trace_id", None)
                otel_ctx = getattr(sc, "_otel_ctx", None)
                # Candle OHLC uses try-lock: if cache.lock is busy (tick thread
                # or scheduler holding it), reuse the last known snapshot.
                # The candle only changes every 5 minutes anyway, so a 1s
                # delay is invisible to the user.
                if hasattr(cache, "lock") and cache.lock.acquire(blocking=False):
                    try:
                        if not sc.ohlc.empty:
                            _last = sc.ohlc.iloc[-1]
                            _ts = _last.get("time")
                            if _ts is not None:
                                _ts_parsed = pd.to_datetime(_ts)
                                if _ts_parsed.tzinfo is None:
                                    _ts_parsed = _ts_parsed.tz_localize("Asia/Kolkata")
                                _time_str = _ts_parsed.isoformat()
                            else:
                                _time_str = None
                            _stored_close = float(_last.get("close", 0))
                            _stored_open  = float(_last.get("open", _stored_close))
                            _stored_high  = float(_last.get("high", _stored_close))
                            _stored_low   = float(_last.get("low", _stored_close))
                            _candle_trace_id = None
                            try:
                                _candle_trace_id = _last.get("trace_id")
                            except Exception:
                                pass
                            _candle_ohlc = {
                                "time":   _time_str,
                                "open":   _stored_open,
                                "high":   _stored_high,
                                "low":    _stored_low,
                                "close":  _stored_close,
                                "volume": int(float(_last.get("volume", 0) or 0)),
                                "trace_id": _candle_trace_id,
                            }
                            _last_candle_ohlc = _candle_ohlc
                    except Exception as _ce:
                        _log.debug(f"Candle snapshot error: {_ce}")
                        _candle_ohlc = None
                    finally:
                        cache.lock.release()
                else:
                    # Lock busy — reuse last known candle snapshot
                    _candle_ohlc = _last_candle_ohlc

                # Resolve effective price for the SSE payload.
                # If spot_ltp=0 (WS gap/stale), use the candle close so the
                # frontend never receives price=0 (which it drops silently).
                if price <= 0 and _candle_ohlc and _candle_ohlc.get("close", 0) > 0:
                    price = _candle_ohlc["close"]
                    _log.warning(f"price=0 using candle close={price}")
                
                # If still 0, use the last valid price we tracked if available.
                if price <= 0 and last_price > 0:
                    price = last_price

                # Track the last non-zero price so heartbeat pushes are also valid.
                if price > 0:
                    last_price = price

                _now = _time.time()
                # ── Whole-chain premium delta (2026-11-03) ──
                # Throttled to 2.5 Hz and delta-only, so the browser sees option
                # premiums at tick cadence without the 3s REST poll (or the
                # multi-hundred-KB /api/signals payload) being the bottleneck.
                _chain_updates = None
                _chain_pending_sig = None
                if _now - _last_chain_push >= 0.4:
                    _chain_snapshot = None
                    if cache.lock.acquire(blocking=False):
                        try:
                            _raw_chain = sc.greeks_chain
                            if _raw_chain:
                                _chain_snapshot = list(_raw_chain)
                        finally:
                            cache.lock.release()
                    if _chain_snapshot is not None:
                        # NOTE: the signature is committed only when the payload
                        # is actually sent — otherwise a suppressed push would
                        # advance the diff and those deltas would be lost.
                        _chain_updates, _chain_pending_sig = build_chain_delta(
                            _chain_snapshot, _last_chain_sig
                        )
                        _last_chain_push = _now
                        if not _chain_updates:
                            _chain_updates = None
                            _chain_pending_sig = None

                # Push when a real tick arrived (_event_set=True) OR when the
                # 1s heartbeat is due (keeps the connection alive and lets the
                # client know the candle OHLC is stable). Heartbeats only fire
                # when the snapshot has changed since the last push.
                _candle_due = _candle_ohlc is not None and (_now - _last_candle_push >= 1.0)
                _is_heartbeat = (not _event_set) and _candle_due

                # Suppress heartbeat if the snapshot is identical to the last
                # push (same trace_id = same tick). Avoids flooding the client
                # with duplicate events when the market is quiet.
                if _is_heartbeat and trace_id and trace_id == _last_pushed_trace_id:
                    _last_candle_push = _now
                    yield ": keep-alive\n\n"
                    continue

                _should_push = _event_set or _candle_due
                if not _should_push:
                    yield ": keep-alive\n\n"
                    continue
                try:
                    # OpenTelemetry: child span linked to producer context (tick) or independent (heartbeat)
                    _restore_ctx = restore_context(otel_ctx) if (_event_set and otel_ctx is not None) else contextlib.nullcontext()
                    with _restore_ctx:
                        with (span("sse_push",
                                   {"symbol": symbol, "price": price,
                                    "event_driven": _event_set,
                                    "trace_id": trace_id})):
                            if trace_id:
                                _log.debug(f"SSE pushing: {symbol} price={price} trace_id={trace_id} heartbeat={_is_heartbeat}")
                            # Only advance seq on real ticks so the client seq-guard
                            # never drops a real tick that arrives after a heartbeat.
                            _current_seq = _seq_counter[0]
                            if _event_set:
                                _seq_counter[0] += 1
                            payload = {
                                "price": price,
                                "symbol": symbol,
                                "candle": _candle_ohlc,
                                "trace_id": trace_id,
                                "server_ts": _time.time(),
                                "seq": _current_seq,
                                "is_heartbeat": _is_heartbeat,
                                "conn_id": _conn_id,
                            }
                            # Delta-only: only attach when this cycle produced changes.
                            if _chain_updates:
                                payload["chain"] = _chain_updates
                                if _chain_pending_sig is not None:
                                    _last_chain_sig = _chain_pending_sig
                                _chain_updates = None
                                _chain_pending_sig = None
                            yield f"data: {json.dumps(payload, default=str)}\n\n"
                            _sse_cycle_sec = _time.time() - _sse_cycle_start
                            if loop_count % 5 == 0:
                                _log.debug(
                                    f"[SSE-LATENCY] cycle={_sse_cycle_sec:.3f}s wait={_wait_dur:.3f}s "
                                    f"event={_event_set} heartbeat={_is_heartbeat} loop={loop_count}"
                                )
                            _last_candle_push = _now
                            _last_pushed_trace_id = trace_id
                except GeneratorExit:
                    return
        finally:
            if _sym_event is not None:
                cache.unregister_sse_listener(symbol, _sym_event)
            if not rate_limited:
                _sse_disconnect(ip)

    resp = Response(generate(), mimetype="text/event-stream")
    resp.headers["Cache-Control"] = "no-cache"
    resp.headers["X-Accel-Buffering"] = "no"
    resp.headers["Connection"] = "keep-alive"
    return resp
