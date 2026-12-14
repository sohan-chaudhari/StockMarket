"""
Paper Trading endpoints — uses paper_orders as the single source of truth.

Backward-compatible endpoints (unchanged API surface):
  GET  /api/paper/account
  GET  /api/paper/positions
  POST /api/paper/open
  POST /api/paper/close/<id>
  GET  /api/paper/history

New endpoints:
  GET  /api/paper/config            — get user's auto-execution settings
  PUT  /api/paper/config            — update settings (toggle auto-exec + safety limits)
  GET  /api/paper/orders            — full order book (all statuses, filterable)
  POST /api/paper/orders/manual     — place a manual limit order
  PUT  /api/paper/orders/<id>       — modify TP/SL/limit price
  DELETE /api/paper/orders/<id>     — cancel a pending order
  GET  /api/paper/chain/<symbol>    — live options chain for the trade form
  GET  /api/paper/analytics/entry-delay  — alpha decay: entry delay (seconds/candles) per ALGO trade
  GET  /api/paper/analytics/exit-quality — exit breakdown: reason/source/SL-gap/TP-gap/trailing effectiveness
"""

import csv
import io
import logging
from datetime import datetime, timedelta, timezone

from flask import Blueprint, jsonify, request, Response
from psycopg2.extras import RealDictCursor

from scripts.server import auth, engine_state
from scripts.server.providers import sanitize_data
from src.utils.config import is_paper_trading_enabled
from scripts.server.paper_trading_engine import (
    LOT_SIZES,
    TRADABLE_SYMBOLS,
    INITIAL_VIRTUAL_BALANCE,
    IST,
    _get_or_create_account,
    _get_live_ltp,
    _calc_unrealized_pnl,
    _close_order,
    _expiry_from_angel,
    _expiry_str_to_date,
    _now_str,
    create_order,
    get_fill_price,
)
from src.utils.lot_sizes import get_lot_size

logger = logging.getLogger(__name__)

paper_trading_bp = Blueprint("paper_trading", __name__, url_prefix="/api/paper")

SUPPORTED_SYMBOLS = {"NIFTY", "BANKNIFTY", "FINNIFTY"}

# ─────────────────────────────────────────────────────────────────────────────
# Internal helpers
# ─────────────────────────────────────────────────────────────────────────────

def _get_existing_open_position(cur, user_id: str, symbol: str, strike: int, option_type: str):
    """
    Return this user's open/pending order row at this exact strike+type, if
    one exists (regardless of order_source), else None. Mirrors Gate 3 in
    paper_trading_engine.py — used by both manual placement routes so a
    manual order can't stack on top of an existing ALGO position (or another
    manual one) at the same strike, and vice versa.

    Also serves as idempotency protection (2026-07-09): the account row is
    already locked FOR UPDATE before this runs, so a retried/double-submitted
    request for the same strike+type serializes behind the first one and
    finds this row rather than racing past it. Callers should return the
    existing position (200, already_existed=True) rather than a hard error —
    a retry should be safe to repeat, not treated as a client mistake.
    """
    cur.execute(
        """
        SELECT id, orderid, symbol, expirydate, strikeprice, optiontype,
               lots, lotsize, fill_price, averageprice, stoploss, target_price,
               order_source, signal_score, signal_direction, filled_at
        FROM paper_orders
        WHERE user_id = %s AND symbol = %s
          AND strikeprice = %s AND optiontype = %s
          AND status IN ('open', 'open pending')
        ORDER BY created_at DESC LIMIT 1
        """,
        (user_id, symbol, float(strike), option_type),
    )
    return cur.fetchone()


def _user_has_beta_access(user_id: str, cur) -> bool:
    """Return True if this user has redeemed a valid beta access code."""
    cur.execute(
        "SELECT 1 FROM user_beta_access WHERE user_id = %s AND is_active = TRUE",
        (user_id,),
    )
    return cur.fetchone() is not None


def _refresh_fast_path_cache_now() -> None:
    """
    Force an immediate WS fast-path cache refresh — called after a manual
    TP/SL edit (PUT /orders/<id>) so the change is enforced on the very next
    tick, not whenever the next monitoring_tick happens to fire.

    2026-07-10 fix: this used to just set `get_paper_engine()._force_cache_refresh
    = True`, but monitoring_tick's own code never actually checked that flag —
    it refreshes the cache unconditionally every 10s regardless. That meant a
    manual edit could still be enforced by a stale fast-path cache entry for
    up to ~10s despite the comment's promise of "immediately." Opens its own
    short-lived connection (independent of the route's own, already-closed
    connection) and calls the same _refresh_position_cache the monitoring
    job uses, with real user configs fetched fresh (passing None would fall
    back to default trailing-SL percentages for every cached position rather
    than each user's actual configured values).
    """
    from scripts.server.paper_trading_engine import get_paper_engine
    with auth.get_db() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("SELECT * FROM paper_auto_config")
        user_cfgs = {str(r["user_id"]): dict(r) for r in cur.fetchall()}
        get_paper_engine()._refresh_position_cache(cur, user_cfgs)


def _row_to_position(row: dict) -> dict:
    """Map a paper_orders row to the positions API shape."""
    symbol = row["symbol"]
    strike = int(float(row["strikeprice"]))
    opt_type = row["optiontype"]
    fill_price = float(row.get("fill_price") or row.get("averageprice") or 0)
    lot_val = row["lots"] * row["lotsize"]
    ltp = _get_live_ltp(symbol, strike, opt_type)
    # Pending orders (fill_price = 0) have no cost basis yet — show no P&L
    if fill_price <= 0:
        cost_basis = 0.0
        current_value = 0.0
        pnl = None
        pnl_pct = None
    else:
        cost_basis = fill_price * lot_val
        # 2026-11-02: when the live price is unavailable, report P&L as UNKNOWN
        # instead of pretending the position is flat (cost - cost = 0). A blind
        # position used to render "LTP N/A · P&L ₹0 · 0.00%", which reads as
        # "nothing happened" while it is actually unmonitored.
        if ltp is None:
            current_value = None
            pnl = None
            pnl_pct = None
        else:
            current_value = ltp * lot_val
            pnl = current_value - cost_basis
            pnl_pct = (pnl / cost_basis * 100) if cost_basis > 0 else 0.0

    # Parse filled_at (could be datetime or None).
    # The DB column is TIMESTAMP (no timezone), so psycopg2 gives a naive
    # datetime. Append +00:00 so JavaScript always parses it as UTC.
    entry_at = None
    if row.get("filled_at"):
        fa = row["filled_at"]
        if hasattr(fa, "isoformat"):
            s = fa.isoformat()
            entry_at = s if ('+' in s or s.endswith('Z')) else s + '+00:00'
        else:
            entry_at = str(fa)

    return {
        "id": row["id"],
        "orderid": row["orderid"],
        "symbol": symbol,
        "expiry": _expiry_from_angel(row["expirydate"]),
        "strike": strike,
        "option_type": opt_type,
        "lots": row["lots"],
        "lot_size": row["lotsize"],
        "entry_price": round(fill_price, 2),
        "current_price": round(ltp, 2) if ltp else None,
        "cost_basis": round(cost_basis, 2),
        "current_value": round(current_value, 2) if current_value is not None else None,
        "pnl": round(pnl, 2) if pnl is not None else None,
        "pnl_pct": round(pnl_pct, 2) if pnl_pct is not None else None,
        "entry_at": entry_at,
        "stoploss": round(float(row.get("stoploss") or 0), 2),
        "target_price": round(float(row.get("target_price") or 0), 2),
        "order_source": row.get("order_source", "MANUAL"),
        "signal_score": float(row.get("signal_score") or 0),
        "signal_direction": row.get("signal_direction", ""),
        "is_short": row.get("transactiontype") == "SELL",
    }


def _row_to_history(row: dict) -> dict:
    """Map a completed paper_orders row to the history API shape."""
    fill_price = float(row.get("fill_price") or row.get("averageprice") or 0)
    exit_price = float(row.get("exit_price") or 0)
    pnl = float(row.get("pnl") or 0)
    pnl_pct = float(row.get("pnl_pct") or 0)

    # DB column is TIMESTAMP (no tz) — add +00:00 so JS parses as UTC.
    entry_at = None
    if row.get("filled_at"):
        fa = row["filled_at"]
        if hasattr(fa, "isoformat"):
            s = fa.isoformat()
            entry_at = s if ('+' in s or s.endswith('Z')) else s + '+00:00'
        else:
            entry_at = str(fa)

    exit_at = None
    if row.get("closed_at"):
        ca = row["closed_at"]
        if hasattr(ca, "isoformat"):
            s = ca.isoformat()
            exit_at = s if ('+' in s or s.endswith('Z')) else s + '+00:00'
        else:
            exit_at = str(ca)

    quantity = int(row["lots"]) * int(row["lotsize"])
    cost_basis = round(fill_price * quantity, 2)
    return {
        "id": row["id"],
        "orderid": row["orderid"],
        "symbol": row["symbol"],
        "expiry": _expiry_from_angel(row["expirydate"]),
        "strike": int(row["strikeprice"]),
        "option_type": row["optiontype"],
        "lots": row["lots"],
        "lot_size": row["lotsize"],
        "quantity": quantity,
        "cost_basis": cost_basis,
        "entry_price": round(fill_price, 2),
        "exit_price": round(exit_price, 2),
        "entry_at": entry_at,
        "exit_at": exit_at,
        "pnl": round(pnl, 2),
        "pnl_pct": round(pnl_pct, 2),
        "exit_reason": row.get("exit_reason", ""),
        "order_source": row.get("order_source", "MANUAL"),
        "signal_score": float(row.get("signal_score") or 0),
        "signal_direction": row.get("signal_direction", ""),
        "trailing_active": bool(row.get("trailing_active")),
        "original_sl": round(float(row.get("original_sl") or 0), 2),
    }


def _get_or_create_config(cur, user_id: str) -> dict:
    """Return paper_auto_config row, inserting defaults on first call."""
    cur.execute(
        "SELECT * FROM paper_auto_config WHERE user_id = %s",
        (user_id,),
    )
    row = cur.fetchone()
    if row:
        return row
    cur.execute(
        """
        INSERT INTO paper_auto_config (user_id)
        VALUES (%s)
        ON CONFLICT (user_id) DO NOTHING
        RETURNING *
        """,
        (user_id,),
    )
    row = cur.fetchone()
    if row:
        return row
    cur.execute("SELECT * FROM paper_auto_config WHERE user_id = %s", (user_id,))
    return cur.fetchone()


# ─────────────────────────────────────────────────────────────────────────────
# GET /api/paper/account  (unchanged surface)
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/account", methods=["GET"])
@auth.require_auth
def get_account():
    user_id = request.current_user["user_id"]
    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            account = _get_or_create_account(cur, user_id)
            conn.commit()

            cur.execute(
                """
                SELECT symbol, strikeprice, optiontype, lots, lotsize,
                       fill_price, averageprice
                FROM paper_orders
                WHERE user_id = %s AND status = 'open'
                """,
                (user_id,),
            )
            open_orders = cur.fetchall()

        total_invested = 0.0
        total_current = 0.0
        for o in open_orders:
            fill = float(o.get("fill_price") or o.get("averageprice") or 0)
            lot_val = o["lots"] * o["lotsize"]
            cost = fill * lot_val
            total_invested += cost
            ltp = _get_live_ltp(o["symbol"], int(float(o["strikeprice"])), o["optiontype"])
            total_current += (ltp * lot_val) if ltp else cost

        unrealised_pnl = total_current - total_invested
        balance = float(account["virtual_balance"])

        return jsonify({
            "virtual_balance": round(balance, 2),
            "total_invested": round(total_invested, 2),
            "total_current_value": round(total_current, 2),
            "unrealised_pnl": round(unrealised_pnl, 2),
            "unrealised_pnl_pct": round(
                (unrealised_pnl / total_invested * 100) if total_invested > 0 else 0.0, 2
            ),
            "open_positions": len(open_orders),
            "initial_balance": INITIAL_VIRTUAL_BALANCE,
        })
    except Exception as e:
        logger.exception("Error in /api/paper/account: %s", e)
        return jsonify({"error": "Failed to fetch paper account"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# GET /api/paper/positions  (now reads paper_orders WHERE status='open')
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/positions", methods=["GET"])
@auth.require_auth
def get_positions():
    user_id = request.current_user["user_id"]
    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cur.execute(
                """
                SELECT id, orderid, symbol, strikeprice, optiontype, expirydate, lots, lotsize,
                       fill_price, averageprice, stoploss, target_price, transactiontype,
                       filled_at, order_source, signal_score, signal_direction
                FROM paper_orders
                WHERE user_id = %s AND status = 'open'
                ORDER BY filled_at DESC NULLS LAST
                """,
                (user_id,),
            )
            rows = cur.fetchall()

        positions = [_row_to_position(r) for r in rows]
        return jsonify({"positions": positions, "count": len(positions)})
    except Exception as e:
        logger.exception("Error in /api/paper/positions: %s", e)
        return jsonify({"error": "Failed to fetch positions"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# POST /api/paper/open  (instant MARKET fill via paper_orders)
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/open", methods=["POST"])
@auth.require_auth
def open_position():
    """
    Open a paper trade at the current live option chain price (MARKET fill).

    Body: { symbol, expiry (YYYY-MM-DD), strike (int), option_type (CE|PE), lots (int) }
    """
    if not is_paper_trading_enabled():
        return jsonify({"error": "Paper trading is currently disabled"}), 403

    user_id = request.current_user["user_id"]
    with auth.get_db() as _chk:
        _chk_cur = _chk.cursor(cursor_factory=RealDictCursor)
        if not _user_has_beta_access(user_id, _chk_cur):
            return jsonify({"error": "Beta access required — redeem a code to unlock paper trading"}), 403
    data = request.get_json() or {}

    symbol = str(data.get("symbol", "")).upper()
    expiry_str = data.get("expiry", "")
    strike = data.get("strike")
    option_type = str(data.get("option_type", "")).upper()
    lots = data.get("lots")

    if symbol not in TRADABLE_SYMBOLS:
        return jsonify({"error": f"symbol must be one of {sorted(TRADABLE_SYMBOLS)}"}), 400
    if option_type not in ("CE", "PE"):
        return jsonify({"error": "option_type must be CE or PE"}), 400
    if not isinstance(strike, int) or strike <= 0:
        return jsonify({"error": "strike must be a positive integer"}), 400
    if not isinstance(lots, int) or lots < 1:
        return jsonify({"error": "lots must be a positive integer"}), 400

    # 2026-11-04 (A3): honour the user's own limits - this used to be a hardcoded
    # 50 lots and a hardcoded 80%/30% TP/SL on every manual order.
    try:
        with auth.get_db() as _cfg_conn:
            _cfg_cur = _cfg_conn.cursor(cursor_factory=RealDictCursor)
            _cfg_cur.execute(
                "SELECT default_tp_pct, default_sl_pct, max_lots_per_order "
                "FROM paper_auto_config WHERE user_id = %s",
                (user_id,),
            )
            _user_cfg = _cfg_cur.fetchone() or {}
    except Exception:
        _user_cfg = {}
    _max_lots = int(_user_cfg.get("max_lots_per_order") or 50)
    if lots > _max_lots:
        return jsonify({
            "error": f"lots {lots} exceeds your max_lots_per_order ({_max_lots})",
        }), 400
    try:
        datetime.strptime(expiry_str, "%Y-%m-%d")
    except (ValueError, TypeError):
        return jsonify({"error": "expiry must be YYYY-MM-DD"}), 400

    # Expiry must be today or later, and it must be the expiry the live chain
    # is actually trading. Without this, a manual order could be created for a
    # contract that no longer exists (and filled at whatever stale price the
    # cache still held).
    try:
        _exp_date = datetime.strptime(expiry_str, "%Y-%m-%d").date()
    except (ValueError, TypeError):
        return jsonify({"error": "expiry must be YYYY-MM-DD"}), 400
    _today_ist = datetime.now(IST).date()
    if _exp_date < _today_ist:
        return jsonify({
            "error": f"expiry {expiry_str} is in the past (today IST={_today_ist})",
        }), 400

    _cache = engine_state.cache
    _chain = []
    if _cache is not None:
        _sc = _cache.symbols.get(symbol)
        if _sc is not None:
            with _cache.lock:
                _chain = list(_sc.greeks_chain or [])
    if _chain:
        _chain_exp = None
        for _e in _chain:
            _chain_exp = _e.get("expiry") or _e.get("expiry_date")
            if _chain_exp:
                break
        _chain_exp_date = _expiry_str_to_date(str(_chain_exp)) if _chain_exp else None
        if _chain_exp_date and _chain_exp_date != _exp_date:
            return jsonify({
                "error": f"expiry {expiry_str} does not match the live chain expiry "
                         f"({_chain_exp_date.isoformat()})",
            }), 400

    # Fill price must be corroborated by independent sources (chain + WS tick).
    _resolved = get_fill_price(symbol, strike, option_type)
    if not _resolved["ok"]:
        return jsonify({
            "error": "live price unavailable or inconsistent — refusing to fill",
            "reason": _resolved["reason"],
            "sources": [{"source": n, "price": v, "age_secs": a}
                        for n, v, a in _resolved["sources"]],
        }), 409
    fill_price = _resolved["price"]

    lot_size = get_lot_size(symbol)
    trade_cost = fill_price * lots * lot_size

    # 2026-11-04 (A3): the user's configured percentages, not a hardcoded
    # 80% / 30% pair that ignored their settings.
    _tp_pct = float(_user_cfg.get("default_tp_pct") or 35.0)
    _sl_pct = float(_user_cfg.get("default_sl_pct") or 20.0)
    tp_price = round(fill_price * (1 + _tp_pct / 100.0), 2)
    sl_price = round(fill_price * (1 - _sl_pct / 100.0), 2)

    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            _get_or_create_account(cur, user_id)
            # Lock the account row for the duration of this transaction to prevent
            # concurrent opens from both passing the balance check before either debits.
            cur.execute(
                "SELECT virtual_balance FROM paper_trading_accounts WHERE user_id = %s FOR UPDATE",
                (user_id,),
            )
            account = cur.fetchone()
            if not account:
                return jsonify({"error": "Account not found"}), 500

            # Duplicate/idempotency check before the balance debit: a retried or
            # double-submitted request for the same strike+type serializes behind
            # the first one on the account-row lock above, so it lands here and
            # gets the ORIGINAL position back (200) instead of erroring or
            # double-spending balance. A genuinely different strike is unaffected.
            existing = _get_existing_open_position(cur, user_id, symbol, strike, option_type)
            if existing is not None:
                conn.rollback()
                return jsonify({
                    "success": True,
                    "already_existed": True,
                    "position": _row_to_position(existing),
                }), 200

            if float(account["virtual_balance"]) < trade_cost:
                conn.rollback()
                return jsonify({
                    "error": "Insufficient virtual balance",
                    "required": round(trade_cost, 2),
                    "available": round(float(account["virtual_balance"]), 2),
                }), 400

            new_id = create_order(
                cur=cur,
                user_id=user_id,
                symbol=symbol,
                strike=strike,
                option_type=option_type,
                expiry=expiry_str,
                lots=lots,
                lot_size=lot_size,
                limit_price=fill_price,
                stoploss=sl_price,
                target_price=tp_price,
                order_source="MANUAL",
                ordertype="MARKET",
                fill_immediately=True,
                fill_price=fill_price,
            )
            conn.commit()

        return jsonify({
            "success": True,
            "position": {
                "id": new_id,
                "symbol": symbol,
                "expiry": expiry_str,
                "strike": strike,
                "option_type": option_type,
                "lots": lots,
                "lot_size": lot_size,
                "entry_price": round(fill_price, 2),
                "trade_cost": round(trade_cost, 2),
                "stoploss": sl_price,
                "target_price": tp_price,
            },
        }), 201

    except Exception as e:
        logger.exception("Error in /api/paper/open: %s", e)
        return jsonify({"error": "Failed to open paper position"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# POST /api/paper/close/<position_id>  (position_id is now paper_orders.id)
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/close/<int:position_id>", methods=["POST"])
@auth.require_auth
def close_position(position_id):
    user_id = request.current_user["user_id"]
    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cur.execute(
                """
                SELECT id, user_id, symbol, strikeprice, optiontype,
                       fill_price, averageprice, stoploss, target_price,
                       quantity, lots, lotsize
                FROM paper_orders
                WHERE id = %s AND user_id = %s AND status = 'open'
                """,
                (position_id, user_id),
            )
            order = cur.fetchone()
            if not order:
                return jsonify({"error": "Position not found or already closed"}), 404

            exit_price = _get_live_ltp(order["symbol"], int(float(order["strikeprice"])), order["optiontype"])
            if not exit_price or exit_price <= 0:
                return jsonify({"error": "Live option price unavailable — cannot close now"}), 503

            _close_order(cur, order, exit_price, "MANUAL_CLOSE")

            cur.execute(
                "SELECT virtual_balance FROM paper_trading_accounts WHERE user_id = %s",
                (user_id,),
            )
            new_balance = float(cur.fetchone()["virtual_balance"])
            conn.commit()

        fill = float(order.get("fill_price") or order.get("averageprice") or 0)
        qty = order["quantity"]
        pnl = (exit_price - fill) * qty
        pnl_pct = (pnl / (fill * qty) * 100) if fill * qty > 0 else 0.0

        return jsonify({
            "success": True,
            "position_id": position_id,
            "exit_price": round(exit_price, 2),
            "pnl": round(pnl, 2),
            "pnl_pct": round(pnl_pct, 2),
            "new_virtual_balance": round(new_balance, 2),
        })

    except Exception as e:
        logger.exception("Error in /api/paper/close: %s", e)
        return jsonify({"error": "Failed to close paper position"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# GET /api/paper/history  (now reads paper_orders WHERE status='complete')
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/history", methods=["GET"])
@auth.require_auth
def get_history():
    user_id = request.current_user["user_id"]
    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cur.execute(
                """
                SELECT id, orderid, symbol, strikeprice, optiontype, lots, lotsize,
                       fill_price, averageprice, exit_price,
                       filled_at, closed_at, pnl, pnl_pct,
                       exit_reason, order_source, signal_score, signal_direction,
                       expirydate, trailing_active, original_sl
                FROM paper_orders
                WHERE user_id = %s AND status = 'complete'
                ORDER BY closed_at DESC
                LIMIT 200
                """,
                (user_id,),
            )
            rows = cur.fetchall()

        trades = [_row_to_history(r) for r in rows]

        # ── Enhanced statistics ───────────────────────────────────────────────
        total_pnl    = sum(t["pnl"] for t in trades)
        wins         = [t for t in trades if t["pnl"] > 0]
        losses       = [t for t in trades if t["pnl"] < 0]
        win_count    = len(wins)
        loss_count   = len(losses)
        gross_profit = sum(t["pnl"] for t in wins)
        gross_loss   = abs(sum(t["pnl"] for t in losses))
        profit_factor = round(gross_profit / gross_loss, 2) if gross_loss > 0 else None

        # Average hold time in minutes
        hold_times = []
        for t in trades:
            if t.get("entry_at") and t.get("exit_at"):
                try:
                    entry = datetime.fromisoformat(t["entry_at"].replace("Z", "+00:00"))
                    exit_ = datetime.fromisoformat(t["exit_at"].replace("Z", "+00:00"))
                    hold_times.append((exit_ - entry).total_seconds() / 60)
                except Exception:
                    pass
        avg_hold_min = round(sum(hold_times) / len(hold_times), 1) if hold_times else None

        # Best / worst trade
        best_trade  = max((t["pnl"] for t in trades), default=None)
        worst_trade = min((t["pnl"] for t in trades), default=None)

        # Max consecutive wins / losses
        max_c_wins = max_c_losses = cur_w = cur_l = 0
        for t in trades:
            if t["pnl"] > 0:
                cur_w += 1; cur_l = 0
            elif t["pnl"] < 0:
                cur_l += 1; cur_w = 0
            max_c_wins   = max(max_c_wins,   cur_w)
            max_c_losses = max(max_c_losses, cur_l)

        # Algo vs Manual split
        algo_trades   = [t for t in trades if t.get("order_source") == "ALGO"]
        manual_trades = [t for t in trades if t.get("order_source") == "MANUAL"]
        algo_pnl   = sum(t["pnl"] for t in algo_trades)
        manual_pnl = sum(t["pnl"] for t in manual_trades)

        # Exit reason breakdown
        exit_reasons: dict[str, int] = {}
        for t in trades:
            r = t.get("exit_reason") or "UNKNOWN"
            exit_reasons[r] = exit_reasons.get(r, 0) + 1

        return jsonify({
            "trades": trades,
            "count": len(trades),
            "total_pnl": round(total_pnl, 2),
            "win_count": win_count,
            "loss_count": loss_count,
            "win_rate": round(win_count / len(trades) * 100, 1) if trades else 0.0,
            "profit_factor": profit_factor,
            "avg_hold_minutes": avg_hold_min,
            "best_trade_pnl": round(best_trade, 2) if best_trade is not None else None,
            "worst_trade_pnl": round(worst_trade, 2) if worst_trade is not None else None,
            "max_consecutive_wins": max_c_wins,
            "max_consecutive_losses": max_c_losses,
            "algo_count": len(algo_trades),
            "algo_pnl": round(algo_pnl, 2),
            "manual_count": len(manual_trades),
            "manual_pnl": round(manual_pnl, 2),
            "exit_reason_breakdown": exit_reasons,
        })
    except Exception as e:
        logger.exception("Error in /api/paper/history: %s", e)
        return jsonify({"error": "Failed to fetch trade history"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# NEW: GET /api/paper/config
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/config", methods=["GET"])
@auth.require_auth
def get_config():
    user_id = request.current_user["user_id"]
    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cfg = _get_or_create_config(cur, user_id)
            has_access = _user_has_beta_access(user_id, cur)
            conn.commit()

        return jsonify({
            "auto_execute_enabled":    cfg["auto_execute_enabled"],
            "max_daily_loss_pct":      float(cfg["max_daily_loss_pct"]),
            "max_drawdown_pct":        float(cfg["max_drawdown_pct"]),
            "max_concurrent_orders":   cfg["max_concurrent_orders"],
            "capital_per_signal_pct":  float(cfg["capital_per_signal_pct"]),
            "max_lots_per_order":      cfg["max_lots_per_order"],
            "min_signal_score":        float(cfg["min_signal_score"]),
            "default_tp_pct":          float(cfg["default_tp_pct"]),
            "default_sl_pct":          float(cfg["default_sl_pct"]),
            "signal_cooldown_secs":    cfg["signal_cooldown_secs"],
            # v2: analytics + trailing SL
            "use_analytics_tp_sl":        bool(cfg.get("use_analytics_tp_sl", True)),
            "trailing_sl_enabled":         bool(cfg.get("trailing_sl_enabled", True)),
            "trailing_sl_trigger_pct":     float(cfg.get("trailing_sl_trigger_pct", 20.0)),
            "trailing_sl_distance_pct":    float(cfg.get("trailing_sl_distance_pct", 30.0)),
            "min_rr_ratio":                float(cfg.get("min_rr_ratio", 1.0)),
            "post_sl_cooldown_secs":       int(cfg.get("post_sl_cooldown_secs", 600)),
            "post_sl_score_threshold":     float(cfg.get("post_sl_score_threshold", 95.0)),
            # v3: safety, automation, HOLD handling
            "max_consecutive_losses":      int(cfg.get("max_consecutive_losses", 3)),
            "max_single_trade_loss_pct":   float(cfg.get("max_single_trade_loss_pct", 2.0)),
            "daily_target_pct":            float(cfg.get("daily_target_pct", 5.0)),
            "win_streak_boost_enabled":    bool(cfg.get("win_streak_boost_enabled", True)),
            "breakeven_sl_trigger_pct":    float(cfg.get("breakeven_sl_trigger_pct", 15.0)),
            "hold_exit_profit_pct":        float(cfg.get("hold_exit_profit_pct", 40.0)),
            "hold_exit_minutes":           int(cfg.get("hold_exit_minutes", 5)),
            "flip_score_threshold":        float(cfg.get("flip_score_threshold", 95.0)),
            # v4: smart re-entry & daily reset
            "profit_cooldown_secs":        int(cfg.get("profit_cooldown_secs", 180)),
            "loss_cooldown_secs":          int(cfg.get("loss_cooldown_secs", 600)),
            "max_daily_algo_trades":       int(cfg.get("max_daily_algo_trades", 2)),
            # v5: trend exhaustion exit + entry freeze
            "exhaustion_exit_enabled":     bool(cfg.get("exhaustion_exit_enabled", True)),
            # v6: revenge cooldown + expiry-day risk (migration 009 / 014)
            "revenge_cooldown_hours":      float(cfg.get("revenge_cooldown_hours", 2.0)),
            "expiry_day_lot_reduction_pct": float(cfg.get("expiry_day_lot_reduction_pct", 50.0)),
            "expiry_day_min_score":        float(cfg.get("expiry_day_min_score", 0.0)),
            # v7 (2026-11-04 audit): TP/SL ownership + sizing/drawdown switches
            "tp_sl_mode":                  str(cfg.get("tp_sl_mode") or "managed"),
            "sizing_boost_enabled":        bool(cfg.get("sizing_boost_enabled", False)),
            "drawdown_reset_daily":        bool(cfg.get("drawdown_reset_daily", True)),
            "blind_close_minutes":         float(cfg.get("blind_close_minutes") or 15),
            "auto_disabled_reason":        cfg.get("auto_disabled_reason"),
            "auto_disabled_at":            cfg.get("auto_disabled_at"),
            # Read-only status field: set by daily-target gate, cleared by morning reset
            "auto_disabled_by_target_date": str(cfg["auto_disabled_by_target_date"]) if cfg.get("auto_disabled_by_target_date") else None,
            # Read-only, system-wide (not per-user, not PUT-able): master kill-switch
            # from config.yaml's paper_trading_enabled. Frontend hides the entire
            # Paper Trading panel when this is False.
            "system_enabled": is_paper_trading_enabled(),
            # Read-only, per-user: True if this user has redeemed a beta access code.
            "user_has_access": has_access,
        })
    except Exception as e:
        logger.exception("Error in GET /api/paper/config: %s", e)
        return jsonify({"error": "Failed to fetch config"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# GET /api/paper/exec-status  — WHY auto-execution is on/off, with countdowns
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/exec-status", methods=["GET"])
@auth.require_auth
def get_exec_status():
    """
    Returns a structured explanation of WHY auto-execution is active or blocked,
    including live countdown timers for cooldown gates. Fast — single DB query.
    Designed to be polled every 5s by the frontend status panel.
    """
    user_id = request.current_user["user_id"]
    blocks = []  # {type, label, reason, active, seconds_remaining}

    # 1. System kill switch
    system_on = is_paper_trading_enabled()
    if not system_on:
        blocks.append({
            "type": "SYSTEM_DISABLED",
            "label": "System Kill Switch",
            "reason": "Paper trading disabled by system — maintenance mode",
            "active": True,
            "seconds_remaining": None,
        })

    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cfg = _get_or_create_config(cur, user_id)

            # 1b. The engine switched auto-exec off — say exactly why (P5).
            # 2026-11-04: previously the panel just showed PAUSED with no cause.
            if not cfg.get("auto_execute_enabled") and cfg.get("auto_disabled_reason"):
                blocks.append({
                    "type": "AUTO_DISABLED",
                    "label": "Auto-exec disabled",
                    "reason": str(cfg.get("auto_disabled_reason")),
                    "active": True,
                    "seconds_remaining": None,
                    "disabled_at": str(cfg.get("auto_disabled_at") or ""),
                })

            # 2. Beta access
            has_access = _user_has_beta_access(user_id, cur)
            if not has_access:
                blocks.append({
                    "type": "NO_BETA_ACCESS",
                    "label": "Beta Access Required",
                    "reason": "Redeem a beta code via Profile → Redeem Code",
                    "active": True,
                    "seconds_remaining": None,
                })

            # 3. User toggle state (informational — not a block)
            auto_exec = bool(cfg.get("auto_execute_enabled", False))

            # 4. Daily target auto-disable — only check the date flag here;
            # self-heal + block-append happen after sections 6-7 where P&L/balance
            # are available so we can re-verify the percentage.
            target_date_val = cfg.get("auto_disabled_by_target_date")
            target_hit_today = False
            if target_date_val:
                ist = timezone(timedelta(hours=5, minutes=30))
                today_ist = datetime.now(ist).date()
                try:
                    import datetime as _dt
                    if hasattr(target_date_val, "date"):
                        td = target_date_val.date()
                    else:
                        td = _dt.datetime.strptime(str(target_date_val), "%Y-%m-%d").date()
                    target_hit_today = (td == today_ist)
                except Exception:
                    pass

            # 5. Revenge/consecutive-loss cooldown (Gate 0 / Gate 9)
            cooldown_until = cfg.get("revenge_cooldown_until")
            cooldown_secs = 0
            if cooldown_until:
                ist = timezone(timedelta(hours=5, minutes=30))
                now_ist = datetime.now(ist)
                if hasattr(cooldown_until, "tzinfo") and cooldown_until.tzinfo:
                    remaining = (cooldown_until - now_ist).total_seconds()
                else:
                    remaining = (cooldown_until.replace(tzinfo=ist) - now_ist).total_seconds()
                cooldown_secs = max(0, int(remaining))
                if cooldown_secs > 0:
                    blocks.append({
                        "type": "REVENGE_COOLDOWN",
                        "label": "Consecutive Loss Cooldown",
                        "reason": (
                            f"{int(cfg.get('max_consecutive_losses', 3))} consecutive losses hit"
                            f" — cooling off for {float(cfg.get('revenge_cooldown_hours', 2.0)):.1f}h"
                        ),
                        "active": True,
                        "seconds_remaining": cooldown_secs,
                    })

            # 6. Today's P&L and consecutive losses
            cur.execute(
                """
                SELECT
                    COALESCE(SUM(pnl) FILTER (
                        WHERE DATE(closed_at AT TIME ZONE 'Asia/Kolkata')
                              = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                    ), 0) AS today_pnl,
                    COUNT(*) FILTER (
                        WHERE DATE(closed_at AT TIME ZONE 'Asia/Kolkata')
                              = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                    ) AS today_count
                FROM paper_orders
                WHERE user_id = %s AND status = 'complete'
                """,
                (user_id,),
            )
            pnl_row = cur.fetchone() or {}
            today_pnl = float(pnl_row.get("today_pnl", 0) or 0)
            today_count = int(pnl_row.get("today_count", 0) or 0)

            # 7. Account for drawdown
            cur.execute(
                "SELECT virtual_balance, peak_balance FROM paper_trading_accounts WHERE user_id = %s",
                (user_id,),
            )
            acct = cur.fetchone() or {}
            balance = float(acct.get("virtual_balance") or 1_000_000)
            peak = float(acct.get("peak_balance") or balance)

            # 7.5 Per-trade max-loss cooldown (MAX_LOSS_EXIT within loss_cooldown_secs)
            loss_cooldown_secs = int(float(cfg.get("loss_cooldown_secs", 600) or 600))
            cur.execute(
                """
                SELECT closed_at, strikeprice, optiontype
                FROM paper_orders
                WHERE user_id = %s AND status = 'complete'
                  AND exit_reason = 'MAX_LOSS_EXIT'
                  AND closed_at > NOW() - (%s * INTERVAL '1 second')
                ORDER BY closed_at DESC
                LIMIT 1
                """,
                (user_id, loss_cooldown_secs),
            )
            max_loss_row = cur.fetchone()
            per_trade_loss_cooldown_secs = 0
            per_trade_loss_details = None
            if max_loss_row:
                ca = max_loss_row["closed_at"]
                ca_utc = ca.astimezone(timezone.utc) if ca.tzinfo else ca.replace(tzinfo=timezone.utc)
                elapsed = (datetime.now(timezone.utc) - ca_utc).total_seconds()
                per_trade_loss_cooldown_secs = max(0, int(loss_cooldown_secs - elapsed))
                per_trade_loss_details = {
                    "strike": int(float(max_loss_row["strikeprice"])),
                    "option_type": max_loss_row["optiontype"],
                }

            # 4b. Self-heal: re-verify daily target using start-of-day balance.
            # The flag may be stale (set when the old buggy denominator fired early).
            # This block runs for ALL users regardless of auto_execute_enabled because
            # get_exec_status is polled every 5s by the frontend for any authenticated
            # user — unlike _dispatch_to_all_users which filters WHERE auto_execute_enabled=TRUE.
            if target_hit_today:
                daily_target_pct = float(cfg.get("daily_target_pct", 5.0))
                start_of_day_bal = balance - today_pnl  # today_pnl positive → SoD < current
                pnl_pct_check = today_pnl / max(start_of_day_bal, 1) * 100
                if pnl_pct_check < daily_target_pct:
                    # DB flag is stale — clear it and re-enable auto-exec
                    try:
                        cur.execute(
                            """
                            UPDATE paper_auto_config
                            SET auto_execute_enabled = TRUE,
                                auto_disabled_by_target_date = NULL
                            WHERE user_id = %s
                            """,
                            (user_id,),
                        )
                        target_hit_today = False
                        logger.info(
                            "[PAPER] exec-status self-heal: daily target flag cleared for "
                            "user=%s (pnl %.1f%% < limit %.1f%% on SoD-balance basis)",
                            user_id, pnl_pct_check, daily_target_pct,
                        )
                    except Exception as _e:
                        logger.warning("[PAPER] exec-status self-heal failed: %s", _e)
                else:
                    blocks.append({
                        "type": "DAILY_TARGET_REACHED",
                        "label": "Daily Target Reached",
                        "reason": (
                            f"Daily profit {pnl_pct_check:.1f}% ≥ target {daily_target_pct:.1f}%"
                            " — auto-exec off until tomorrow morning reset"
                        ),
                        "active": True,
                        "seconds_remaining": None,
                    })

            conn.commit()

        # 8. Daily loss gate (Gate 4)
        # Start-of-day balance = current balance minus today's realised P&L (which is
        # negative when we've lost money). This is a stable denominator: the same ₹ loss
        # reads as the same % regardless of when during the day it occurred.
        max_daily_loss_pct = float(cfg.get("max_daily_loss_pct", 3.0))
        start_of_day_balance = balance - today_pnl  # today_pnl < 0 here → SoD > current
        daily_loss_pct = abs(today_pnl) / max(start_of_day_balance, 1) * 100 if today_pnl < 0 else 0.0
        if daily_loss_pct >= max_daily_loss_pct:
            blocks.append({
                "type": "DAILY_LOSS_LIMIT",
                "label": "Daily Loss Limit Reached",
                "reason": (
                    f"Today loss {daily_loss_pct:.1f}% ≥ limit {max_daily_loss_pct:.1f}%"
                    " — auto-exec halted for the day"
                ),
                "active": True,
                "seconds_remaining": None,
            })

        # 9. Drawdown gate (Gate 4B) — equity-based (cash + unrealized P&L)
        max_drawdown_pct = float(cfg.get("max_drawdown_pct", 10.0))
        equity = balance + _calc_unrealized_pnl(cur, user_id)
        drawdown_pct = (peak - equity) / peak * 100 if peak > 0 else 0.0
        if drawdown_pct >= max_drawdown_pct:
            blocks.append({
                "type": "MAX_DRAWDOWN",
                "label": "Max Drawdown Reached",
                "reason": (
                    f"Peak drawdown {drawdown_pct:.1f}% ≥ limit {max_drawdown_pct:.1f}%"
                    " — auto-exec halted"
                ),
                "active": True,
                "seconds_remaining": None,
            })

        # 9.5 Per-trade max-loss cooldown — informational, does not block all trades
        if per_trade_loss_cooldown_secs > 0 and per_trade_loss_details:
            _max_loss_cfg = float(cfg.get("max_single_trade_loss_pct", 0) or 0)
            _strike = per_trade_loss_details["strike"]
            _opt = per_trade_loss_details["option_type"]
            blocks.append({
                "type": "PER_TRADE_LOSS_COOLDOWN",
                "label": "Per Trade Loss Hit",
                "reason": (
                    f"Max single-trade loss {_max_loss_cfg:.1f}% triggered on {_strike}{_opt}"
                    f" — re-entry at same strike blocked for {loss_cooldown_secs}s"
                ),
                "active": True,
                "seconds_remaining": per_trade_loss_cooldown_secs,
            })

        # 10. Trend exhaustion freezes (Gate 12) from in-memory engine state
        exhaustion_freezes = []
        try:
            from scripts.server.paper_trading_engine import get_paper_engine
            eng = get_paper_engine()
            if eng and hasattr(eng, "_last_result"):
                for sym, result in eng._last_result.items():
                    exh = result.get("exhaustion") or {}
                    if exh.get("status") == "EXHAUSTION":
                        adx = float(exh.get("adx_level") or 0)
                        exhaustion_freezes.append({
                            "symbol": sym,
                            "adx": round(adx, 1),
                            "note": f"ADX {adx:.1f} > 45 — re-entry frozen until ADX clears",
                        })
                        blocks.append({
                            "type": "TREND_EXHAUSTION",
                            "label": f"Trend Exhaustion — {sym}",
                            "reason": (
                                f"{sym} ADX {adx:.1f} > 45 — same-direction re-entry frozen"
                                " until ADX drops below threshold"
                            ),
                            "active": True,
                            "seconds_remaining": None,
                        })
        except Exception:
            pass  # never crash the status endpoint over engine introspection

        # 11. Disabled symbols
        all_syms = {"NIFTY", "BANKNIFTY", "FINNIFTY"}
        disabled_symbols = sorted(all_syms - TRADABLE_SYMBOLS)

        # 12. Overall status
        active_blocks = [b for b in blocks if b["active"]]
        if not system_on:
            overall_status = "SYSTEM_OFF"
        elif not has_access:
            overall_status = "NO_ACCESS"
        elif not auto_exec:
            overall_status = "AUTO_EXEC_OFF"
        elif active_blocks:
            overall_status = "BLOCKED"
        else:
            overall_status = "ACTIVE"

        status_reason_map = {
            "ACTIVE":         "All gates clear — watching for signals",
            "AUTO_EXEC_OFF":  "Auto execution toggle is OFF",
            "BLOCKED":        active_blocks[0]["label"] if active_blocks else "Blocked",
            "SYSTEM_OFF":     "Paper trading disabled by system",
            "NO_ACCESS":      "Beta access required",
        }

        return jsonify({
            "overall_status": overall_status,
            "status_reason": status_reason_map.get(overall_status, overall_status),
            "auto_execute_enabled": auto_exec,
            "system_enabled": system_on,
            "user_has_access": has_access,
            "blocks": blocks,
            "exhaustion_freezes": exhaustion_freezes,
            "disabled_symbols": disabled_symbols,
            "today_stats": {
                "pnl": round(today_pnl, 2),
                "trades": today_count,
                "drawdown_pct": round(drawdown_pct, 1),
                "daily_loss_pct": round(daily_loss_pct, 1),
            },
        })
    except Exception as e:
        logger.exception("Error in GET /api/paper/exec-status: %s", e)
        return jsonify({"error": "Failed to fetch exec status"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# GET /api/paper/signal-diagnostic  — real-time signal state + gate waterfall
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/signal-diagnostic", methods=["GET"])
@auth.require_auth
def get_signal_diagnostic():
    """
    Returns real-time signal intelligence for the authenticated user:
    - Current signal score, ADX, regime, exhaustion status per tradable symbol
    - Per-gate pass/blocked analysis showing exactly why a trade isn't firing
    - User's own thresholds for context (min_score, min_rr, etc.)
    Designed to be polled every 10s; never reads DB for user data — only
    engine._last_result + a single config row.
    """
    try:
        from scripts.server.paper_trading_engine import (
            get_paper_engine,
            _MIN_ADX_DIRECTIONAL,
            _MAX_ADX_DIRECTIONAL,
        )
        from datetime import datetime
        import pytz

        user_id = request.current_user["user_id"]
        eng = get_paper_engine()

        # Fetch user config + account state for threshold context and account-level gate checks
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cur.execute("SELECT * FROM paper_auto_config WHERE user_id = %s", (user_id,))
            cfg_row = cur.fetchone()
            # NB: revenge_cooldown_until lives on paper_auto_config (migration 009),
            # NOT on paper_trading_accounts. Selecting it from the accounts table
            # raised UndefinedColumn and the generic handler below turned that into
            # a bare 500, so this endpoint failed on every single request
            # (found live 2026-10-30). Read it from cfg instead.
            cur.execute(
                "SELECT virtual_balance, peak_balance FROM paper_trading_accounts WHERE user_id = %s",
                (user_id,),
            )
            acct_row = cur.fetchone()

        cfg = dict(cfg_row) if cfg_row else {}
        acct = dict(acct_row) if acct_row else {}

        min_score = float(cfg.get("min_signal_score", 85))
        min_rr = float(cfg.get("min_rr_ratio", 1.0))
        auto_exec = bool(cfg.get("auto_execute_enabled", False))

        # ── Account-level gate checks (Gate 4B / daily-target / revenge cooldown) ──
        vbal = float(acct.get("virtual_balance") or 1_000_000)
        peak = float(acct.get("peak_balance") or vbal)
        max_dd = float(cfg.get("max_drawdown_pct", 15.0))
        drawdown_pct = (peak - vbal) / peak * 100 if peak > 0 else 0.0
        drawdown_blocked = drawdown_pct >= max_dd

        target_date = cfg.get("auto_disabled_by_target_date")  # date or None

        IST = pytz.timezone("Asia/Kolkata")
        now_ist = datetime.now(IST)
        now_time = now_ist.time()

        daily_target_blocked = (
            target_date is not None and str(target_date) == now_ist.strftime("%Y-%m-%d")
        )

        revenge_until_raw = cfg.get("revenge_cooldown_until")
        if revenge_until_raw is not None and hasattr(revenge_until_raw, "tzinfo"):
            # A naive timestamp cannot be compared with an aware "now" — calling
            # .astimezone() on it silently assumes the server's local zone (UTC on
            # the box), which reads 5h30m wrong. Pin naive values to IST, matching
            # how get_exec_status already handles this same column.
            _until = (
                revenge_until_raw
                if revenge_until_raw.tzinfo is not None
                else revenge_until_raw.replace(tzinfo=IST)
            )
            revenge_blocked = _until > now_ist
            revenge_seconds_left = max(0, int((_until - now_ist).total_seconds()))
        else:
            revenge_blocked = False
            revenge_seconds_left = 0

        # Market hours gates
        market_open = now_time.hour > 9 or (now_time.hour == 9 and now_time.minute >= 25)
        gate7_clear = now_time.hour > 10 or (now_time.hour == 10 and now_time.minute >= 15)
        gate8_clear = now_time.hour < 15 or (now_time.hour == 15 and now_time.minute == 0)
        pre_market = now_time.hour < 9 or (now_time.hour == 9 and now_time.minute < 15)

        symbols_data = []
        last_result = {}
        if eng and hasattr(eng, "_last_result"):
            last_result = eng._last_result or {}

        for symbol in sorted(TRADABLE_SYMBOLS):
            result = last_result.get(symbol, {})
            if not result:
                symbols_data.append({
                    "symbol": symbol,
                    "status": "NO_DATA",
                    "status_label": "No market data yet",
                    "score": None,
                    "adx": None,
                    "signal": None,
                    "regime": None,
                    "gates": [],
                })
                continue

            score = float(result.get("total_score", 0) or 0)
            signal = result.get("signal") or result.get("top_signal", "NO_SIGNAL")
            raw_trade_type = result.get("raw_trade_type", "")
            theta_score = float(result.get("theta_score", 0) or 0)
            regime_details = result.get("regime_details") or {}
            adx = float(regime_details.get("adx_value", 0) or 0)
            regime = regime_details.get("regime", "UNKNOWN")
            exhaustion = result.get("exhaustion") or {}
            exhaustion_status = exhaustion.get("status", "")
            oi_flow_block = result.get("oi_flow_block_reason")
            stab_near = bool(result.get("_stabilization_near_confirm", False))
            e2_next = result.get("_e2_confirm_next_direction")

            gates = []

            # Gate 7A — pre-market
            if pre_market:
                gates.append({"gate": "7A", "name": "Pre-market block", "status": "BLOCKED",
                               "explanation": f"Market opens at 09:15 IST. Current time: {now_ist.strftime('%H:%M')} IST"})
            else:
                gates.append({"gate": "7A", "name": "Pre-market block", "status": "PASS",
                               "explanation": "Market is open (past 09:15 IST)"})

            # Gate 7 — opening noise
            if not pre_market and not gate7_clear:
                gates.append({"gate": "7", "name": "Opening noise gate", "status": "BLOCKED",
                               "explanation": f"Entries blocked until 10:15 IST to avoid opening-hour volatility. Current: {now_ist.strftime('%H:%M')} IST"})
            elif pre_market:
                gates.append({"gate": "7", "name": "Opening noise gate", "status": "PENDING",
                               "explanation": "Will lift at 10:15 IST"})
            else:
                gates.append({"gate": "7", "name": "Opening noise gate", "status": "PASS",
                               "explanation": "Past 10:15 IST — opening noise window has cleared"})

            # Gate 8 — EOD
            if not gate8_clear:
                gates.append({"gate": "8", "name": "End-of-day cutoff", "status": "BLOCKED",
                               "explanation": f"No new entries after 15:00 IST. Current: {now_ist.strftime('%H:%M')} IST"})
            else:
                gates.append({"gate": "8", "name": "End-of-day cutoff", "status": "PASS",
                               "explanation": "Before 15:00 IST — EOD gate is clear"})

            # Gate 1 — min score
            if score >= min_score:
                gates.append({"gate": "1", "name": "Minimum score", "status": "PASS",
                               "explanation": f"Score {score:.0f} ≥ your threshold {min_score:.0f}"})
            else:
                gates.append({"gate": "1", "name": "Minimum score", "status": "BLOCKED",
                               "explanation": f"Score {score:.0f} is below your minimum threshold of {min_score:.0f}. Need {min_score - score:.0f} more points."})

            # Gate 13 — ADX floor (ranging market)
            if raw_trade_type == "DIRECTIONAL":
                if adx >= _MIN_ADX_DIRECTIONAL:
                    gates.append({"gate": "13", "name": "ADX trend floor", "status": "PASS",
                                   "explanation": f"ADX {adx:.1f} ≥ {_MIN_ADX_DIRECTIONAL:.0f} — market is trending sufficiently for directional entry"})
                else:
                    gates.append({"gate": "13", "name": "ADX trend floor", "status": "BLOCKED",
                                   "explanation": f"ADX {adx:.1f} < {_MIN_ADX_DIRECTIONAL:.0f} — market is ranging/flat. Directional entries require ADX ≥ {_MIN_ADX_DIRECTIONAL:.0f} to avoid whipsaws."})

                # Gate 13B — ADX ceiling (exhausted trend)
                if adx <= _MAX_ADX_DIRECTIONAL:
                    gates.append({"gate": "13B", "name": "ADX exhaustion ceiling", "status": "PASS",
                                   "explanation": f"ADX {adx:.1f} ≤ {_MAX_ADX_DIRECTIONAL:.0f} — trend is not overextended"})
                else:
                    gates.append({"gate": "13B", "name": "ADX exhaustion ceiling", "status": "BLOCKED",
                                   "explanation": f"ADX {adx:.1f} > {_MAX_ADX_DIRECTIONAL:.0f} — trend is overextended. Entries here historically produce immediate reversals."})

            # Gate 12 — trend exhaustion freeze
            if exhaustion_status == "EXHAUSTION":
                gates.append({"gate": "12", "name": "Trend exhaustion freeze", "status": "BLOCKED",
                               "explanation": f"ADX crossed 45 — trend is exhausted. Any open positions were closed. New entries in the same direction are frozen until ADX drops below 45 and the 30-minute cooldown clears."})
            elif exhaustion_status:
                gates.append({"gate": "12", "name": "Trend exhaustion freeze", "status": "PASS",
                               "explanation": f"No trend exhaustion detected (status: {exhaustion_status})"})
            else:
                gates.append({"gate": "12", "name": "Trend exhaustion freeze", "status": "PASS",
                               "explanation": "No trend exhaustion signal active"})

            # OI/Flow floor
            if oi_flow_block:
                gates.append({"gate": "OI_FLOW", "name": "OI & Flow quality floor", "status": "BLOCKED",
                               "explanation": f"{oi_flow_block} — insufficient market positioning to support a directional entry. Need at least 20% of max OI/Flow pillar scores."})
            else:
                gates.append({"gate": "OI_FLOW", "name": "OI & Flow quality floor", "status": "PASS",
                               "explanation": "OI and Flow pillars are above the minimum quality floor"})

            # Stabilization / confirmation
            if signal not in ("NO_SIGNAL", "NO_TRADE", None, ""):
                gates.append({"gate": "CONFIRM", "name": "Signal confirmation", "status": "PASS",
                               "explanation": f"Signal {signal} is confirmed and stable"})
            elif stab_near or e2_next:
                gates.append({"gate": "CONFIRM", "name": "Signal confirmation", "status": "PENDING",
                               "explanation": "Signal is 1 cycle from confirming — next cycle will trigger if conditions hold"})
            else:
                gates.append({"gate": "CONFIRM", "name": "Signal confirmation", "status": "BLOCKED",
                               "explanation": "Signal needs 2 consecutive matching cycles to confirm. Currently waiting for stability."})

            # ── Account-level gates (drawdown / daily-target / revenge cooldown) ──
            if drawdown_blocked:
                gates.append({
                    "gate": "4B", "name": "Max drawdown reached", "status": "BLOCKED",
                    "explanation": (
                        f"Account drawdown {drawdown_pct:.1f}% has reached your {max_dd:.0f}% limit "
                        f"(balance ₹{vbal:,.0f} vs peak ₹{peak:,.0f}). "
                        "Click 'Reset Baseline' in the Auto Execution panel to unblock."
                    ),
                })
            else:
                gates.append({
                    "gate": "4B", "name": "Max drawdown gate", "status": "PASS",
                    "explanation": f"Drawdown {drawdown_pct:.1f}% is within your {max_dd:.0f}% limit",
                })

            if daily_target_blocked:
                gates.append({
                    "gate": "4T", "name": "Daily profit target reached", "status": "BLOCKED",
                    "explanation": "Daily profit target was hit — auto-exec paused for today. Resets at 09:10 IST tomorrow.",
                })

            if revenge_blocked:
                rm, rs = divmod(revenge_seconds_left, 60)
                gates.append({
                    "gate": "0", "name": "Revenge cooldown", "status": "BLOCKED",
                    "explanation": f"Cooldown after consecutive losses — {rm}m {rs}s remaining before new entries are allowed.",
                })

            # Determine overall symbol status
            blocked_gates = [g for g in gates if g["status"] == "BLOCKED"]
            pending_gates = [g for g in gates if g["status"] == "PENDING"]

            if not auto_exec:
                sym_status = "AUTO_OFF"
                sym_label = "Auto-execution is turned OFF in your settings"
            elif drawdown_blocked:
                sym_status = "BLOCKED"
                sym_label = f"Blocked: Max drawdown {drawdown_pct:.1f}% ≥ {max_dd:.0f}% — click Reset Baseline"
            elif daily_target_blocked:
                sym_status = "BLOCKED"
                sym_label = "Blocked: Daily profit target reached — resets at 09:10 IST tomorrow"
            elif revenge_blocked:
                rm, rs = divmod(revenge_seconds_left, 60)
                sym_status = "BLOCKED"
                sym_label = f"Blocked: Revenge cooldown — {rm}m {rs}s remaining"
            elif blocked_gates:
                sym_status = "BLOCKED"
                sym_label = f"Blocked: {blocked_gates[0]['name']}"
            elif pending_gates:
                sym_status = "PENDING"
                sym_label = "Nearly ready — 1 cycle from firing"
            elif score >= min_score and gate7_clear and gate8_clear and not pre_market:
                sym_status = "READY"
                sym_label = "All gates clear — trade will fire on next signal cycle"
            else:
                sym_status = "WAITING"
                sym_label = "Monitoring market conditions"

            symbols_data.append({
                "symbol": symbol,
                "status": sym_status,
                "status_label": sym_label,
                "score": round(score, 1),
                "adx": round(adx, 1),
                "signal": signal,
                "regime": regime,
                "theta_score": round(theta_score, 1),
                "user_min_score": min_score,
                "gates": gates,
            })

        return jsonify({
            "symbols": symbols_data,
            "market_open": market_open,
            "gate7_clear": gate7_clear,
            "gate8_clear": gate8_clear,
            "pre_market": pre_market,
            "current_ist": now_ist.strftime("%H:%M:%S"),
            "auto_execute_enabled": auto_exec,
            "user_min_score": min_score,
            "user_min_rr": min_rr,
        })
    except Exception as ease:
        # Include the exception TYPE and message in the payload: the previous
        # version returned a bare {"error": "Failed to fetch signal diagnostic"}
        # which gave no way to tell a schema mismatch from a data problem without
        # shelling into the box for journalctl (this exact opacity is why the
        # UndefinedColumn above survived unnoticed). Type+message only — never a
        # stack trace, and it carries no user data.
        logger.exception("Error in GET /api/paper/signal-diagnostic: %s", ease)
        return jsonify({
            "error": "Failed to fetch signal diagnostic",
            "detail": f"{type(ease).__name__}: {ease}",
        }), 500


# ─────────────────────────────────────────────────────────────────────────────
# NEW: PUT /api/paper/config
# ─────────────────────────────────────────────────────────────────────────────

_CONFIG_FIELDS = {
    # Core
    "auto_execute_enabled":      bool,
    "max_daily_loss_pct":        float,
    "max_drawdown_pct":          float,
    "max_concurrent_orders":     int,
    "capital_per_signal_pct":    float,
    "max_lots_per_order":        int,
    "min_signal_score":          float,
    "default_tp_pct":            float,
    "default_sl_pct":            float,
    "signal_cooldown_secs":      int,
    # v2: analytics + trailing SL
    "use_analytics_tp_sl":       bool,
    "trailing_sl_enabled":       bool,
    "trailing_sl_trigger_pct":   float,
    "trailing_sl_distance_pct":  float,
    "min_rr_ratio":              float,
    "post_sl_cooldown_secs":     int,
    "post_sl_score_threshold":   float,
    # v3: safety & automation
    "max_consecutive_losses":    int,
    "max_single_trade_loss_pct": float,
    "daily_target_pct":          float,
    "win_streak_boost_enabled":  bool,
    "breakeven_sl_trigger_pct":  float,
    "hold_exit_profit_pct":      float,
    "hold_exit_minutes":         int,
    "flip_score_threshold":      float,
    # v4: smart re-entry
    "profit_cooldown_secs":      int,
    "loss_cooldown_secs":        int,
    "max_daily_algo_trades":     int,
    # v5: trend exhaustion exit + entry freeze
    "exhaustion_exit_enabled":   bool,
    # v6: revenge cooldown + expiry-day risk (migration 009 / 014)
    "revenge_cooldown_hours":          float,
    "expiry_day_lot_reduction_pct":    float,
    "expiry_day_min_score":            float,
    # v7 (2026-11-04 audit): TP/SL ownership, opt-in sizing boost, daily
    # drawdown reset, and the blind-position watchdog budget.
    "tp_sl_mode":                      str,
    "sizing_boost_enabled":            bool,
    "drawdown_reset_daily":            bool,
    "blind_close_minutes":             float,
}


@paper_trading_bp.route("/config", methods=["PUT"])
@auth.require_auth
def update_config():
    """
    Update auto-execution settings.
    Body: any subset of config fields.
    """
    user_id = request.current_user["user_id"]
    data = request.get_json() or {}

    updates = {}
    for field, cast in _CONFIG_FIELDS.items():
        if field in data:
            try:
                updates[field] = cast(data[field])
            except (TypeError, ValueError):
                return jsonify({"error": f"Invalid value for {field}"}), 400

    if not updates:
        return jsonify({"error": "No valid fields provided"}), 400

    # v7 (2026-11-04): TP/SL ownership + sizing/drawdown switches
    if "tp_sl_mode" in updates:
        _mode = str(updates["tp_sl_mode"]).lower()
        if _mode not in ("managed", "fixed"):
            return jsonify({"error": "tp_sl_mode must be 'managed' or 'fixed'"}), 400
        updates["tp_sl_mode"] = _mode
    if "blind_close_minutes" in updates and not (1 <= float(updates["blind_close_minutes"]) <= 120):
        return jsonify({"error": "blind_close_minutes must be 1-120"}), 400

    # ── Range validation (realistic for NIFTY intraday options, ₹10L paper account) ──
    # Core position sizing — capital_per_signal_pct is user's full choice (0.5–100)
    if "capital_per_signal_pct" in updates and not (0.5 <= updates["capital_per_signal_pct"] <= 100):
        return jsonify({"error": "capital_per_signal_pct must be 0.5–100"}), 400
    # max_lots_per_order — user's full choice up to 200 lots (engine still applies max_concurrent cap)
    if "max_lots_per_order" in updates and not (1 <= updates["max_lots_per_order"] <= 200):
        return jsonify({"error": "max_lots_per_order must be 1–200"}), 400
    if "max_concurrent_orders" in updates and not (1 <= updates["max_concurrent_orders"] <= 5):
        return jsonify({"error": "max_concurrent_orders must be 1–5"}), 400
    if "min_signal_score" in updates and not (50 <= updates["min_signal_score"] <= 100):
        return jsonify({"error": "min_signal_score must be 50–100"}), 400
    # R:R — minimum 1.0 so expected value stays positive even at 50% win rate
    if "min_rr_ratio" in updates and not (1.0 <= updates["min_rr_ratio"] <= 3.0):
        return jsonify({"error": "min_rr_ratio must be 1.0–3.0"}), 400
    # TP/SL fallback: min=2% allows flexibility; note engine hard floor is 12% — values
    # below 12% for SL are silently raised to 12% by _min_distance_floor() at trade time
    if "default_tp_pct" in updates and not (2 <= updates["default_tp_pct"] <= 100):
        return jsonify({"error": "default_tp_pct must be 2–100"}), 400
    if "default_sl_pct" in updates and not (2 <= updates["default_sl_pct"] <= 40):
        return jsonify({"error": "default_sl_pct must be 2–40"}), 400
    # Trailing SL — trigger min=10 to avoid premature activation on noise
    if "trailing_sl_trigger_pct" in updates and not (5 <= updates["trailing_sl_trigger_pct"] <= 20):
        return jsonify({"error": "trailing_sl_trigger_pct must be 5–20"}), 400
    # Distance min=5 to survive normal bid-ask spread; max=20 to stay below trigger range
    if "trailing_sl_distance_pct" in updates and not (5 <= updates["trailing_sl_distance_pct"] <= 20):
        return jsonify({"error": "trailing_sl_distance_pct must be 5–20"}), 400
    # Breakeven lock — min=8 so you're actually in profit before locking
    if "breakeven_sl_trigger_pct" in updates and not (3 <= updates["breakeven_sl_trigger_pct"] <= 10):
        return jsonify({"error": "breakeven_sl_trigger_pct must be 3–10"}), 400
    # Post-SL protection
    if "post_sl_cooldown_secs" in updates and not (120 <= updates["post_sl_cooldown_secs"] <= 3600):
        return jsonify({"error": "post_sl_cooldown_secs must be 120–3600"}), 400
    if "post_sl_score_threshold" in updates and not (70 <= updates["post_sl_score_threshold"] <= 100):
        return jsonify({"error": "post_sl_score_threshold must be 70–100"}), 400
    # Re-entry cooldowns
    if "profit_cooldown_secs" in updates and not (60 <= updates["profit_cooldown_secs"] <= 1800):
        return jsonify({"error": "profit_cooldown_secs must be 60–1800"}), 400
    if "loss_cooldown_secs" in updates and not (120 <= updates["loss_cooldown_secs"] <= 3600):
        return jsonify({"error": "loss_cooldown_secs must be 120–3600"}), 400
    if "max_daily_algo_trades" in updates and not (0 <= updates["max_daily_algo_trades"] <= 8):
        return jsonify({"error": "max_daily_algo_trades must be 0–8"}), 400
    # HOLD handling — min 40% progress before exiting so the trade has a real chance to develop
    if "hold_exit_profit_pct" in updates and not (40 <= updates["hold_exit_profit_pct"] <= 85):
        return jsonify({"error": "hold_exit_profit_pct must be 40–85"}), 400
    # 3–20 min HOLD timeout; intraday signals don't stay valid beyond 20 min without confirmation
    if "hold_exit_minutes" in updates and not (3 <= updates["hold_exit_minutes"] <= 20):
        return jsonify({"error": "hold_exit_minutes must be 3–20"}), 400
    # Flip threshold — min=70 prevents noise signals from closing a good position
    if "flip_score_threshold" in updates and not (70 <= updates["flip_score_threshold"] <= 100):
        return jsonify({"error": "flip_score_threshold must be 70–100"}), 400
    # Account safety gates
    if "max_consecutive_losses" in updates and not (1 <= updates["max_consecutive_losses"] <= 6):
        return jsonify({"error": "max_consecutive_losses must be 1–6"}), 400
    if "max_single_trade_loss_pct" in updates and not (0.5 <= updates["max_single_trade_loss_pct"] <= 10):
        return jsonify({"error": "max_single_trade_loss_pct must be 0.5–10"}), 400
    # Daily target ≤10% keeps expectations realistic (₹1L/day on ₹10L is already excellent)
    if "daily_target_pct" in updates and not (0.5 <= updates["daily_target_pct"] <= 10):
        return jsonify({"error": "daily_target_pct must be 0.5–10"}), 400
    if "max_daily_loss_pct" in updates and not (0.5 <= updates["max_daily_loss_pct"] <= 10):
        return jsonify({"error": "max_daily_loss_pct must be 0.5–10"}), 400
    # 25% max drawdown — beyond that the account needs human review, not just a gate
    if "max_drawdown_pct" in updates and not (2 <= updates["max_drawdown_pct"] <= 25):
        return jsonify({"error": "max_drawdown_pct must be 2–25"}), 400
    # Revenge cooldown — min 0.5h (30 min); max 12h so it doesn't lock the account overnight
    if "revenge_cooldown_hours" in updates and not (0.5 <= updates["revenge_cooldown_hours"] <= 12):
        return jsonify({"error": "revenge_cooldown_hours must be 0.5–12"}), 400
    # Expiry-day risk — 0–80% lot reduction (100% would effectively ban expiry trading)
    if "expiry_day_lot_reduction_pct" in updates and not (0 <= updates["expiry_day_lot_reduction_pct"] <= 80):
        return jsonify({"error": "expiry_day_lot_reduction_pct must be 0–80"}), 400
    if "expiry_day_min_score" in updates and not (0 <= updates["expiry_day_min_score"] <= 100):
        return jsonify({"error": "expiry_day_min_score must be 0–100"}), 400

    set_clause = ", ".join(f"{k} = %s" for k in updates)
    values = list(updates.values()) + [user_id]

    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            _get_or_create_config(cur, user_id)  # ensure row exists
            cur.execute(
                f"UPDATE paper_auto_config SET {set_clause}, updated_at = NOW() WHERE user_id = %s",
                values,
            )

            # When manually re-enabling auto-exec, clear the daily-target disable flag
            # so the morning reset does not accidentally re-disable a manual re-enable.
            if updates.get("auto_execute_enabled") is True:
                cur.execute(
                    "UPDATE paper_auto_config SET auto_disabled_by_target_date = NULL WHERE user_id = %s",
                    (user_id,),
                )

            # When disabling auto-execution, cancel all pending ALGO orders
            if updates.get("auto_execute_enabled") is False:
                cur.execute(
                    """
                    UPDATE paper_orders
                    SET status = 'cancelled', orderstatus = 'cancelled',
                        exit_reason = 'USER_DISABLED', updatetime = %s
                    WHERE user_id = %s
                      AND status = 'open pending'
                      AND order_source = 'ALGO'
                    """,
                    (_now_str(), user_id),
                )
                cancelled_count = cur.rowcount
                if cancelled_count > 0:
                    logger.info("[PAPER] Auto-exec disabled: cancelled %d pending ALGO order(s) user=%s",
                               cancelled_count, user_id)

            conn.commit()

        return jsonify({"success": True, "updated": list(updates.keys())})
    except Exception as e:
        logger.exception("Error in PUT /api/paper/config: %s", e)
        return jsonify({"error": "Failed to update config"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# NEW: GET /api/paper/orders  — full order book
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/orders", methods=["GET"])
@auth.require_auth
def get_orders():
    """
    Return all orders for the user.
    Query params: ?status=open%20pending|open|complete|cancelled  (optional)
    """
    user_id = request.current_user["user_id"]
    status_filter = request.args.get("status")

    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            if status_filter:
                cur.execute(
                    """
                    SELECT * FROM paper_orders
                    WHERE user_id = %s AND status = %s
                    ORDER BY created_at DESC LIMIT 200
                    """,
                    (user_id, status_filter),
                )
            else:
                cur.execute(
                    """
                    SELECT * FROM paper_orders
                    WHERE user_id = %s
                    ORDER BY created_at DESC LIMIT 200
                    """,
                    (user_id,),
                )
            rows = cur.fetchall()

        orders = []
        for row in rows:
            row_dict = dict(row)
            # Add live P&L for open orders
            if row["status"] == "open":
                pos = _row_to_position(row)
                row_dict["current_price"] = pos["current_price"]
                row_dict["pnl"] = pos["pnl"]
                row_dict["pnl_pct"] = pos["pnl_pct"]
                row_dict["cost_basis"] = pos["cost_basis"]
            # Ensure quantity and cost_basis present for all statuses
            _qty = int(row["lots"]) * int(row["lotsize"])
            row_dict["quantity"] = _qty
            if not row_dict.get("cost_basis"):
                _fill = float(row.get("fill_price") or row.get("averageprice") or 0)
                row_dict["cost_basis"] = round(_fill * _qty, 2)
            # Normalise datetime fields for JSON
            for field in ("filled_at", "closed_at", "created_at", "updated_at"):
                if row_dict.get(field) and hasattr(row_dict[field], "isoformat"):
                    row_dict[field] = row_dict[field].isoformat()
            row_dict["expiry"] = _expiry_from_angel(row["expirydate"])
            row_dict["strike"] = int(float(row["strikeprice"]))
            orders.append(row_dict)

        return jsonify({"orders": orders, "count": len(orders)})
    except Exception as e:
        logger.exception("Error in GET /api/paper/orders: %s", e)
        return jsonify({"error": "Failed to fetch orders"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# NEW: POST /api/paper/orders/manual  — manual limit order
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/orders/manual", methods=["POST"])
@auth.require_auth
def place_manual_order():
    """
    Place a manual limit order that waits for the market to hit the entry price.

    Body:
      { symbol, expiry (YYYY-MM-DD), strike (int), option_type (CE|PE),
        lots (int), limit_price (float), stoploss (float), target_price (float) }
    """
    if not is_paper_trading_enabled():
        return jsonify({"error": "Paper trading is currently disabled"}), 403

    user_id = request.current_user["user_id"]
    with auth.get_db() as _chk:
        _chk_cur = _chk.cursor(cursor_factory=RealDictCursor)
        if not _user_has_beta_access(user_id, _chk_cur):
            return jsonify({"error": "Beta access required — redeem a code to unlock paper trading"}), 403
    data = request.get_json() or {}

    symbol = str(data.get("symbol", "")).upper()
    expiry_str = data.get("expiry", "")
    strike = data.get("strike")
    option_type = str(data.get("option_type", "")).upper()
    lots = data.get("lots")
    limit_price = data.get("limit_price")
    sl = data.get("stoploss")
    tp = data.get("target_price")

    if symbol not in TRADABLE_SYMBOLS:
        return jsonify({"error": f"symbol must be one of {sorted(TRADABLE_SYMBOLS)}"}), 400
    if option_type not in ("CE", "PE"):
        return jsonify({"error": "option_type must be CE or PE"}), 400
    if not isinstance(strike, int) or strike <= 0:
        return jsonify({"error": "strike must be a positive integer"}), 400
    if not isinstance(lots, int) or lots < 1 or lots > 50:
        return jsonify({"error": "lots must be 1–50"}), 400
    try:
        _manual_exp = datetime.strptime(expiry_str, "%Y-%m-%d").date()
    except (ValueError, TypeError):
        return jsonify({"error": "expiry must be YYYY-MM-DD"}), 400
    if _manual_exp < datetime.now(IST).date():
        return jsonify({"error": f"expiry {expiry_str} is in the past"}), 400
    if not isinstance(limit_price, (int, float)) or float(limit_price) <= 0:
        return jsonify({"error": "limit_price must be a positive number"}), 400
    if not isinstance(sl, (int, float)) or float(sl) <= 0:
        return jsonify({"error": "stoploss must be a positive number"}), 400
    if not isinstance(tp, (int, float)) or float(tp) <= float(limit_price):
        return jsonify({"error": "target_price must be greater than limit_price"}), 400

    lot_size = get_lot_size(symbol)
    max_cost = float(limit_price) * lots * lot_size

    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            _get_or_create_account(cur, user_id)
            # Lock account row to prevent concurrent opens both passing the balance check.
            cur.execute(
                "SELECT virtual_balance FROM paper_trading_accounts WHERE user_id = %s FOR UPDATE",
                (user_id,),
            )
            account = cur.fetchone()
            if not account:
                return jsonify({"error": "Account not found"}), 500

            # Duplicate/idempotency check before the margin reservation — see
            # _get_existing_open_position docstring. A retried/double-submitted
            # request for the same strike+type gets the ORIGINAL order back
            # (200) instead of erroring or reserving margin twice.
            existing = _get_existing_open_position(cur, user_id, symbol, strike, option_type)
            if existing is not None:
                conn.rollback()
                return jsonify({
                    "success": True,
                    "already_existed": True,
                    "order_id": existing["id"],
                    "status": "open pending",
                    "message": "An order already exists at this strike/type — returning the existing one.",
                }), 200

            if float(account["virtual_balance"]) < max_cost:
                conn.rollback()
                return jsonify({
                    "error": "Insufficient virtual balance to reserve margin",
                    "required": round(max_cost, 2),
                    "available": round(float(account["virtual_balance"]), 2),
                }), 400

            new_id = create_order(
                cur=cur,
                user_id=user_id,
                symbol=symbol,
                strike=strike,
                option_type=option_type,
                expiry=expiry_str,
                lots=lots,
                lot_size=lot_size,
                limit_price=float(limit_price),
                stoploss=float(sl),
                target_price=float(tp),
                order_source="MANUAL",
                ordertype="LIMIT",
                fill_immediately=False,
            )
            conn.commit()

        return jsonify({
            "success": True,
            "order_id": new_id,
            "status": "open pending",
            "message": "Limit order placed. Will fill when LTP ≤ limit_price (checked every 30s).",
        }), 201

    except Exception as e:
        logger.exception("Error in POST /api/paper/orders/manual: %s", e)
        return jsonify({"error": "Failed to place manual order"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# NEW: PUT /api/paper/orders/<id>  — modify TP/SL (or limit price if pending)
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/orders/<int:order_id>", methods=["PUT"])
@auth.require_auth
def modify_order(order_id):
    """
    Modify a paper order's TP, SL, or limit price.
    Allowed while status = 'open pending' (all three) or 'open' (TP/SL only).
    """
    user_id = request.current_user["user_id"]
    data = request.get_json() or {}

    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cur.execute(
                "SELECT id, status FROM paper_orders WHERE id = %s AND user_id = %s",
                (order_id, user_id),
            )
            order = cur.fetchone()
            if not order:
                return jsonify({"error": "Order not found"}), 404
            if order["status"] not in ("open pending", "open"):
                return jsonify({"error": "Cannot modify a closed or cancelled order"}), 400

            updates = {}
            if "target_price" in data:
                tp_val = float(data["target_price"])
                if tp_val < 0:
                    return jsonify({"error": "target_price must be >= 0"}), 400
                updates["target_price"] = tp_val
            if "stoploss" in data:
                sl_val = float(data["stoploss"])
                if sl_val < 0:
                    return jsonify({"error": "stoploss must be >= 0"}), 400
                updates["stoploss"] = sl_val
            if "limit_price" in data and order["status"] == "open pending":
                updates["price"] = float(data["limit_price"])

            if not updates:
                return jsonify({"error": "Provide target_price, stoploss, and/or limit_price"}), 400

            # Cross-field: TP must be above SL when both are set and non-zero
            _new_tp = updates.get("target_price", float(order.get("target_price") or 0))
            _new_sl = updates.get("stoploss",      float(order.get("stoploss")      or 0))
            if _new_tp > 0 and _new_sl > 0 and _new_tp <= _new_sl:
                return jsonify({"error": "target_price must be greater than stoploss"}), 400

            set_clause = ", ".join(f"{k} = %s" for k in updates)
            values = list(updates.values()) + [_now_str(), order_id]
            cur.execute(
                f"UPDATE paper_orders SET {set_clause}, updatetime = %s WHERE id = %s",
                values,
            )
            conn.commit()

        try:
            _refresh_fast_path_cache_now()
        except Exception:
            logger.exception("Failed to refresh fast-path cache after order modify")

        return jsonify({"success": True, "modified": list(updates.keys())})
    except Exception as e:
        logger.exception("Error in PUT /api/paper/orders/<id>: %s", e)
        return jsonify({"error": "Failed to modify order"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# NEW: DELETE /api/paper/orders/<id>  — cancel a pending order
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/orders/<int:order_id>/trace", methods=["GET"])
@auth.require_auth
def get_order_trace(order_id):
    """Full lifecycle of one order: the signal, the fill (and which price source
    filled it), every TP/SL change, and the exit with its reason (P7).

    2026-11-04: added so a "wrong exit" can be explained from the UI instead of
    being reconstructed from logs.
    """
    user_id = request.current_user["user_id"]
    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cur.execute(
                """
                SELECT id, symbol, strikeprice, optiontype, expirydate, lots, lotsize,
                       order_source, transactiontype, signal_id, signal_score,
                       signal_direction, adx_at_signal, status, orderstatus,
                       fill_price, fill_source, fill_age_ms, fill_latency_ms,
                       stoploss, original_sl, target_price, tp2_price, tp3_price,
                       tp_sl_source, rr_at_entry, exit_price, exit_reason,
                       pnl, pnl_pct, filled_at, closed_at, created_at,
                       trailing_active
                FROM paper_orders
                WHERE id = %s AND user_id = %s
                """,
                (order_id, user_id),
            )
            order = cur.fetchone()
            if not order:
                return jsonify({"error": "Order not found"}), 404

            cur.execute(
                """
                SELECT event_type, event_data AS details, created_at
                FROM paper_order_events
                WHERE order_id = %s
                ORDER BY id ASC
                """,
                (order_id,),
            )
            events = cur.fetchall()

        return jsonify(sanitize_data({
            "order": dict(order),
            "events": [dict(e) for e in events],
        }))
    except Exception as e:
        return jsonify({"error": f"trace unavailable: {e}"}), 500


@paper_trading_bp.route("/orders/<int:order_id>", methods=["DELETE"])
@auth.require_auth
def cancel_order(order_id):
    user_id = request.current_user["user_id"]
    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cur.execute(
                "SELECT id, status FROM paper_orders WHERE id = %s AND user_id = %s",
                (order_id, user_id),
            )
            order = cur.fetchone()
            if not order:
                return jsonify({"error": "Order not found"}), 404
            if order["status"] != "open pending":
                return jsonify({"error": "Only pending orders can be cancelled"}), 400

            cur.execute(
                """
                UPDATE paper_orders
                SET status = 'cancelled', orderstatus = 'cancelled',
                    exit_reason = 'CANCELLED', updatetime = %s
                WHERE id = %s
                """,
                (_now_str(), order_id),
            )
            conn.commit()

        return jsonify({"success": True, "order_id": order_id, "status": "cancelled"})
    except Exception as e:
        logger.exception("Error in DELETE /api/paper/orders/<id>: %s", e)
        return jsonify({"error": "Failed to cancel order"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# NEW: GET /api/paper/chain/<symbol>  — live options chain for the trade form
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/chain/<symbol>", methods=["GET"])
@auth.require_auth
def get_options_chain(symbol):
    """Return the live options chain for a symbol from the engine cache."""
    symbol = symbol.upper()
    if symbol not in SUPPORTED_SYMBOLS:
        return jsonify({"error": f"symbol must be one of {sorted(SUPPORTED_SYMBOLS)}"}), 400

    cache = engine_state.cache
    if not cache:
        return jsonify({"error": "Engine cache not available"}), 503

    sc = cache.symbols.get(symbol)
    if not sc:
        return jsonify({"error": f"No data for {symbol}"}), 503

    try:
        with cache.lock:
            chain = list(sc.greeks_chain)
    except Exception as e:
        logger.error("Error reading chain for %s: %s", symbol, e)
        return jsonify({"error": "Failed to read option chain"}), 500

    if not chain:
        return jsonify({"error": "Option chain is empty — engine may still be loading"}), 503

    # Group by strike → {CE, PE}
    # greeks_chain uses AngelOne camelCase: strikePrice / optionType
    strikes: dict[int, dict] = {}
    expiry = None
    for entry in chain:
        s = int(float(entry.get("strikePrice", 0)))
        if s <= 0:
            continue
        opt = str(entry.get("optionType", "")).upper()
        if opt not in ("CE", "PE"):
            continue
        ltp = entry.get("ltp") or entry.get("lastPrice") or 0
        iv = entry.get("iv") or entry.get("impliedVolatility") or 0
        delta = entry.get("delta") or 0
        if s not in strikes:
            strikes[s] = {}
        strikes[s][opt] = {
            "ltp": round(float(ltp), 2),
            "iv": round(float(iv), 2),
            "delta": round(float(delta), 4),
        }
        if expiry is None:
            raw_exp = entry.get("expiry") or entry.get("expiryDate")
            if raw_exp:
                expiry = _expiry_from_angel(str(raw_exp)) or str(raw_exp)

    sorted_chain = [
        {"strike": k, **strikes[k]}
        for k in sorted(strikes.keys())
    ]

    spot = float(getattr(sc, "spot_ltp", 0) or 0)

    # 2026-11-02: expose freshness so the ticket can refuse to auto-fill
    # limit/SL/TP from an old premium.
    from src.utils import clock as _clock

    _age = _clock.age_secs(getattr(sc, "chain_fetched_at", None))
    return jsonify({
        "symbol": symbol,
        "spot": round(spot, 2),
        "expiry": expiry,
        "chain": sorted_chain,
        "count": len(sorted_chain),
        "as_of": _clock.iso_utc(getattr(sc, "chain_fetched_at", None)),
        "age_secs": None if _age is None else int(_age),
        "state": getattr(sc, "chain_state", None),
    })


# ─────────────────────────────────────────────────────────────────────────────
# POST /api/paper/reset-peak-balance
# Deliberately re-anchors peak_balance to current virtual_balance so the
# max-drawdown gate (Gate 4B) un-freezes. The user is saying "I accept the
# loss and want to continue from this new baseline."
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/reset-peak-balance", methods=["POST"])
@auth.require_auth
def reset_peak_balance():
    user_id = request.current_user["user_id"]
    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cur.execute(
                """
                UPDATE paper_trading_accounts
                   SET peak_balance = virtual_balance
                 WHERE user_id = %s
                RETURNING virtual_balance, peak_balance
                """,
                (user_id,),
            )
            row = cur.fetchone()
            conn.commit()
        if not row:
            return jsonify({"error": "Account not found"}), 404
        new_peak = float(row["peak_balance"])
        logger.info("[PAPER] user=%s reset peak_balance → %.2f", user_id, new_peak)
        return jsonify({"ok": True, "new_peak_balance": round(new_peak, 2)})
    except Exception as e:
        logger.exception("Error in POST /api/paper/reset-peak-balance: %s", e)
        return jsonify({"error": "Failed to reset peak balance"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# NEW: GET /api/paper/export  — CSV download of completed trades
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/export", methods=["GET"])
@auth.require_auth
def export_trades():
    """
    Download all completed trades as a CSV file.
    Query params: ?date=YYYY-MM-DD (optional, defaults to all time)
    """
    user_id    = request.current_user["user_id"]
    date_param = request.args.get("date")

    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            if date_param:
                try:
                    datetime.strptime(date_param, "%Y-%m-%d")
                except ValueError:
                    return jsonify({"error": "date must be YYYY-MM-DD"}), 400
                cur.execute(
                    """
                    SELECT orderid, symbol, strikeprice, optiontype, lots, lotsize,
                           order_source, signal_direction, signal_score,
                           fill_price, exit_price, pnl, pnl_pct,
                           exit_reason, filled_at, closed_at,
                           original_sl, rr_at_entry, tp_sl_source,
                           trailing_active
                    FROM paper_orders
                    WHERE user_id = %s AND status = 'complete'
                      AND DATE(closed_at AT TIME ZONE 'Asia/Kolkata') = %s
                    ORDER BY closed_at
                    """,
                    (user_id, date_param),
                )
            else:
                cur.execute(
                    """
                    SELECT orderid, symbol, strikeprice, optiontype, lots, lotsize,
                           order_source, signal_direction, signal_score,
                           fill_price, exit_price, pnl, pnl_pct,
                           exit_reason, filled_at, closed_at,
                           original_sl, rr_at_entry, tp_sl_source,
                           trailing_active
                    FROM paper_orders
                    WHERE user_id = %s AND status = 'complete'
                    ORDER BY closed_at DESC LIMIT 1000
                    """,
                    (user_id,),
                )
            rows = cur.fetchall()

        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow([
            "Order ID", "Symbol", "Strike", "Type", "Lots", "Lot Size",
            "Source", "Direction", "Score",
            "Entry Price (₹)", "Exit Price (₹)", "P&L (₹)", "P&L %",
            "Exit Reason", "Entry Time (IST)", "Exit Time (IST)",
            "Original SL", "R:R at Entry", "TP/SL Source", "Trailing Active",
        ])
        for r in rows:
            writer.writerow([
                r["orderid"],
                r["symbol"],
                int(float(r["strikeprice"])),
                r["optiontype"],
                r["lots"],
                r["lotsize"],
                r.get("order_source", ""),
                r.get("signal_direction", ""),
                float(r.get("signal_score") or 0),
                float(r.get("fill_price") or 0),
                float(r.get("exit_price") or 0),
                float(r.get("pnl") or 0),
                float(r.get("pnl_pct") or 0),
                r.get("exit_reason", ""),
                r["filled_at"].strftime("%Y-%m-%d %H:%M:%S") if r.get("filled_at") else "",
                r["closed_at"].strftime("%Y-%m-%d %H:%M:%S") if r.get("closed_at") else "",
                float(r.get("original_sl") or 0),
                float(r.get("rr_at_entry") or 0),
                r.get("tp_sl_source", ""),
                "Yes" if r.get("trailing_active") else "No",
            ])

        filename_date = date_param or "all"
        return Response(
            output.getvalue(),
            mimetype="text/csv",
            headers={
                "Content-Disposition": f'attachment; filename="paper_trades_{filename_date}.csv"'
            },
        )
    except Exception as e:
        logger.exception("Error in GET /api/paper/export: %s", e)
        return jsonify({"error": "Failed to export trades"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# NEW: GET /api/paper/stats  — fast performance stats (no trade list)
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/stats", methods=["GET"])
@auth.require_auth
def get_stats():
    """
    Aggregated performance statistics — returned quickly via a single SQL query.
    """
    user_id = request.current_user["user_id"]
    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cur.execute(
                """
                SELECT
                    COUNT(*)                                   AS total_trades,
                    COUNT(*) FILTER (WHERE pnl > 0)           AS win_count,
                    COUNT(*) FILTER (WHERE pnl < 0)           AS loss_count,
                    COALESCE(SUM(pnl), 0)                     AS total_pnl,
                    COALESCE(SUM(pnl) FILTER (WHERE pnl > 0), 0) AS gross_profit,
                    ABS(COALESCE(SUM(pnl) FILTER (WHERE pnl < 0), 0)) AS gross_loss,
                    MAX(pnl)                                   AS best_trade,
                    MIN(pnl)                                   AS worst_trade,
                    COALESCE(AVG(
                        EXTRACT(EPOCH FROM (closed_at - filled_at)) / 60
                    ), 0)                                      AS avg_hold_minutes,
                    COUNT(*) FILTER (WHERE order_source = 'ALGO')   AS algo_count,
                    COUNT(*) FILTER (WHERE order_source = 'MANUAL') AS manual_count,
                    COALESCE(SUM(pnl) FILTER (WHERE order_source = 'ALGO'),   0) AS algo_pnl,
                    COALESCE(SUM(pnl) FILTER (WHERE order_source = 'MANUAL'), 0) AS manual_pnl,
                    COALESCE(SUM(pnl)
                        FILTER (WHERE DATE(closed_at AT TIME ZONE 'Asia/Kolkata')
                                    = (NOW() AT TIME ZONE 'Asia/Kolkata')::date), 0) AS today_pnl
                FROM paper_orders
                WHERE user_id = %s AND status = 'complete'
                """,
                (user_id,),
            )
            row = dict(cur.fetchone())

            # Exit reason breakdown via separate query (GROUP BY)
            cur.execute(
                """
                SELECT exit_reason, COUNT(*) AS cnt
                FROM paper_orders
                WHERE user_id = %s AND status = 'complete'
                GROUP BY exit_reason
                """,
                (user_id,),
            )
            exit_breakdown = {r["exit_reason"]: int(r["cnt"]) for r in cur.fetchall()}

            # Daily P&L series for Sharpe ratio
            cur.execute(
                """
                SELECT SUM(pnl) AS daily_pnl
                FROM paper_orders
                WHERE user_id = %s AND status = 'complete'
                GROUP BY DATE(closed_at AT TIME ZONE 'Asia/Kolkata')
                ORDER BY DATE(closed_at AT TIME ZONE 'Asia/Kolkata')
                """,
                (user_id,),
            )
            daily_pnls = [float(r["daily_pnl"]) for r in cur.fetchall()]

        total   = int(row["total_trades"])
        wins    = int(row["win_count"])
        gp      = float(row["gross_profit"])
        gl      = float(row["gross_loss"])

        # Annualised Sharpe ratio (252 trading days)
        sharpe = 0.0
        if len(daily_pnls) >= 2:
            import statistics
            mean_r = statistics.mean(daily_pnls)
            std_r  = statistics.stdev(daily_pnls)
            if std_r > 0:
                sharpe = round(mean_r / std_r * (252 ** 0.5), 2)

        return jsonify({
            "total_trades":       total,
            "win_count":          wins,
            "loss_count":         int(row["loss_count"]),
            "win_rate":           round(wins / total * 100, 1) if total else 0.0,
            "total_pnl":          round(float(row["total_pnl"]), 2),
            "today_pnl":          round(float(row["today_pnl"]), 2),
            "gross_profit":       round(gp, 2),
            "gross_loss":         round(gl, 2),
            "profit_factor":      round(gp / gl, 2) if gl > 0 else None,
            "best_trade_pnl":     round(float(row["best_trade"]), 2) if row["best_trade"] else None,
            "worst_trade_pnl":    round(float(row["worst_trade"]), 2) if row["worst_trade"] else None,
            "avg_hold_minutes":   round(float(row["avg_hold_minutes"]), 1),
            "algo_count":         int(row["algo_count"]),
            "algo_pnl":           round(float(row["algo_pnl"]), 2),
            "manual_count":       int(row["manual_count"]),
            "manual_pnl":         round(float(row["manual_pnl"]), 2),
            "exit_reason_breakdown": exit_breakdown,
            "sharpe_ratio":       sharpe,
        })
    except Exception as e:
        logger.exception("Error in GET /api/paper/stats: %s", e)
        return jsonify({"error": "Failed to fetch stats"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# GET /api/paper/trends  — P&L aggregated by period for trend charts
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/trends", methods=["GET"])
@auth.require_auth
def get_trends():
    """
    Returns P&L grouped by day / week / month for the recharts trend chart.
    Query param: ?period=daily|weekly|monthly  (default: daily)
    Response: [{period_start, total_pnl, trades, wins}]
    """
    user_id = request.current_user["user_id"]
    period  = request.args.get("period", "daily").lower()

    trunc_map = {
        "daily":   ("day",   "DATE(closed_at AT TIME ZONE 'Asia/Kolkata')"),
        "weekly":  ("week",  "DATE_TRUNC('week',  closed_at AT TIME ZONE 'Asia/Kolkata')"),
        "monthly": ("month", "DATE_TRUNC('month', closed_at AT TIME ZONE 'Asia/Kolkata')"),
    }
    if period not in trunc_map:
        period = "daily"
    _, date_expr = trunc_map[period]

    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cur.execute(
                f"""
                SELECT
                    {date_expr}                          AS period_start,
                    COALESCE(SUM(pnl), 0)               AS total_pnl,
                    COUNT(*)                             AS trades,
                    COUNT(*) FILTER (WHERE pnl > 0)     AS wins
                FROM paper_orders
                WHERE user_id = %s AND status = 'complete'
                GROUP BY {date_expr}
                ORDER BY {date_expr}
                """,
                (user_id,),
            )
            rows = cur.fetchall()

        result = []
        for r in rows:
            ps = r["period_start"]
            result.append({
                "period_start": ps.isoformat() if hasattr(ps, "isoformat") else str(ps),
                "total_pnl":    round(float(r["total_pnl"]), 2),
                "trades":       int(r["trades"]),
                "wins":         int(r["wins"]),
            })
        return jsonify(result)
    except Exception as e:
        logger.exception("Error in GET /api/paper/trends: %s", e)
        return jsonify({"error": "Failed to fetch trends"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# GET /api/paper/analytics/entry-delay
# Alpha decay diagnostic: measures how long after signal emission we actually
# enter, expressed as seconds and as 5-minute candle count.
# Joins paper_orders (filled_at) → signal_archive (timestamp) using a lateral
# subquery to find the closest preceding signal for the same symbol+direction.
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/analytics/entry-delay", methods=["GET"])
@auth.require_auth
def get_entry_delay_analytics():
    """
    Alpha decay diagnostic.

    For each completed ALGO trade, finds the closest matching signal_archive
    row (same symbol, same direction, same day, within 10 minutes before fill)
    and computes:
      - entry_delay_seconds  : filled_at − signal_archive.timestamp
      - entry_delay_candles  : how many 5-min candle boundaries crossed

    Returns per-trade data + aggregate stats bucketed by candle delay.

    Query params:
      ?limit=100  — max trades to include (default 100, max 500)
      ?days=30    — look back N calendar days (default 30, max 365)
    """
    user_id = request.current_user["user_id"]
    try:
        limit = max(1, min(int(request.args.get("limit", 100)), 500))
        days  = max(1, min(int(request.args.get("days",   30)), 365))
    except (ValueError, TypeError):
        return jsonify({"error": "limit and days must be positive integers"}), 400

    since = datetime.now(timezone.utc) - timedelta(days=days)

    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            # NOTES on timezone handling:
            #   paper_orders.filled_at  → timezone-NAIVE, stored as IST local time.
            #   signal_archive.timestamp → timezone-AWARE (+05:30 IST).
            #   To compare correctly, cast filled_at with AT TIME ZONE 'Asia/Kolkata'
            #   so PostgreSQL treats the naive value as IST (not UTC).
            #
            # signal_archive is DEDUPLICATED per (signal, strike, date) — it only archives
            # when the signal changes, not on every trade fill.  So for re-entries after
            # SL cooldowns, the closest archive row may be hours earlier.  We use no lower
            # time-bound and classify delays into categories post-query.
            #
            # Upper bound tolerance: +5 seconds on filled_at catches the edge case where the
            # order write (filled_at) beats the archive write by a few milliseconds when both
            # happen inside the same 10-second signal cycle.
            cur.execute(
                """
                SELECT
                    po.id,
                    po.symbol,
                    po.strikeprice,
                    po.optiontype,
                    po.signal_direction,
                    po.signal_score,
                    po.adx_at_signal,
                    po.fill_price,
                    po.exit_price,
                    po.pnl,
                    po.pnl_pct,
                    po.exit_reason,
                    po.rr_at_entry,
                    po.tp_sl_source,
                    po.trailing_active,
                    po.filled_at,
                    sa.timestamp                                  AS signal_emitted_at,
                    sa.total_score                                AS score_at_emission,
                    sa.regime                                     AS regime_at_signal,
                    sa.adx_value                                  AS adx_at_emission,
                    sa.premium_price                              AS premium_at_signal,
                    CASE
                        WHEN sa.timestamp IS NOT NULL THEN
                            ROUND(
                                EXTRACT(EPOCH FROM (
                                    (po.filled_at AT TIME ZONE 'Asia/Kolkata') - sa.timestamp
                                ))::numeric,
                            1)
                        ELSE NULL
                    END                                           AS entry_delay_seconds,
                    CASE
                        WHEN sa.timestamp IS NOT NULL THEN
                            (
                                DATE_PART('epoch',
                                    (po.filled_at AT TIME ZONE 'Asia/Kolkata'))::bigint / 300
                              - DATE_PART('epoch', sa.timestamp)::bigint / 300
                            )::int
                        ELSE NULL
                    END                                           AS entry_delay_candles
                FROM paper_orders po
                LEFT JOIN LATERAL (
                    SELECT *
                    FROM signal_archive sa2
                    WHERE sa2.signal_direction = po.signal_direction
                      AND DATE(sa2.timestamp AT TIME ZONE 'Asia/Kolkata')
                          = DATE(po.filled_at)
                      AND SPLIT_PART(sa2.target_strike, ' ', 1)::numeric::bigint
                          = po.strikeprice::numeric::bigint
                      AND SPLIT_PART(sa2.target_strike, ' ', 2) = po.optiontype
                      AND sa2.timestamp
                          <= (po.filled_at AT TIME ZONE 'Asia/Kolkata') + INTERVAL '5 seconds'
                    ORDER BY sa2.timestamp DESC
                    LIMIT 1
                ) sa ON TRUE
                WHERE po.user_id      = %s
                  AND po.order_source = 'ALGO'
                  AND po.status       = 'complete'
                  AND po.filled_at   >= %s
                ORDER BY po.filled_at DESC
                LIMIT %s
                """,
                (user_id, since, limit),
            )
            rows = [dict(r) for r in cur.fetchall()]
    except Exception as e:
        logger.exception("Error in GET /api/paper/analytics/entry-delay: %s", e)
        return jsonify({"error": "Failed to compute entry delay analytics"}), 500

    # ── normalise types for JSON serialisation + add delay_category ──
    for r in rows:
        for f in ("filled_at", "signal_emitted_at"):
            if r.get(f) and hasattr(r[f], "isoformat"):
                r[f] = r[f].isoformat()
        for f in ("pnl", "pnl_pct", "fill_price", "exit_price",
                  "signal_score", "adx_at_signal", "rr_at_entry",
                  "score_at_emission", "adx_at_emission", "premium_at_signal"):
            if r.get(f) is not None:
                try:
                    r[f] = round(float(r[f]), 2)
                except (TypeError, ValueError):
                    r[f] = None
        ds = r.get("entry_delay_seconds")
        r["entry_delay_seconds"] = round(float(ds), 1) if ds is not None else None
        dc = r.get("entry_delay_candles")
        r["entry_delay_candles"] = int(dc) if dc is not None else None
        try:
            r["strike"] = int(float(r.get("strikeprice") or 0))
        except (TypeError, ValueError):
            r["strike"] = None

        # Classify the entry so consumers can distinguish signal-lag from re-entries.
        # signal_archive is deduplicated — a "delay" of 30+ min usually means the signal
        # was first emitted early, then the system re-entered after a cooldown/SL.
        # Only delays ≤ 30 s reflect true signal-cycle latency.
        if ds is None:
            r["delay_category"] = "NO_SIGNAL_MATCH"
        elif ds <= 30:
            r["delay_category"] = "FRESH_ENTRY"          # within 3 signal cycles
        elif ds <= 300:
            r["delay_category"] = "WITHIN_STABILIZATION" # stabilization + confirmation gates
        elif ds <= 1800:
            r["delay_category"] = "REENTRY_COOLDOWN"     # post-SL / profit cooldown re-entry
        else:
            r["delay_category"] = "LONG_REENTRY"         # signal stable all session, re-entered late

    # ── aggregate stats ──
    matched   = [r for r in rows if r.get("signal_emitted_at") is not None]
    unmatched = len(rows) - len(matched)

    # Only FRESH_ENTRY delays are meaningful for measuring signal-cycle lag
    fresh     = [r for r in rows if r.get("delay_category") == "FRESH_ENTRY"]
    delays_s  = [r["entry_delay_seconds"] for r in fresh
                 if r.get("entry_delay_seconds") is not None]
    delays_c  = [r["entry_delay_candles"]  for r in fresh
                 if r.get("entry_delay_candles")  is not None]
    all_pnls  = [r["pnl"] for r in rows if r.get("pnl") is not None]

    def _avg(lst):
        return round(sum(lst) / len(lst), 2) if lst else None

    # Candle-delay buckets (fresh entries only — meaningful for signal timing)
    bucket_keys = ["same_candle", "1_candle", "2_candles", "3plus_candles"]
    buckets = {k: {"count": 0, "wins": 0, "losses": 0, "total_pnl": 0.0}
               for k in bucket_keys}
    for r in fresh:
        dc  = r.get("entry_delay_candles")
        pnl = r.get("pnl") or 0.0
        if dc is None:
            continue
        bk = ("same_candle" if dc == 0 else "1_candle" if dc == 1
              else "2_candles" if dc == 2 else "3plus_candles")
        buckets[bk]["count"]     += 1
        buckets[bk]["total_pnl"] += float(pnl)
        if float(pnl) > 0:
            buckets[bk]["wins"]   += 1
        elif float(pnl) < 0:
            buckets[bk]["losses"] += 1

    for bk in bucket_keys:
        cnt = buckets[bk]["count"]
        buckets[bk]["win_rate"]  = round(buckets[bk]["wins"] / cnt * 100, 1) if cnt else None
        buckets[bk]["avg_pnl"]   = round(buckets[bk]["total_pnl"] / cnt, 2)  if cnt else None
        buckets[bk]["total_pnl"] = round(buckets[bk]["total_pnl"], 2)

    # Category breakdown count
    from collections import Counter
    cat_counts = dict(Counter(r["delay_category"] for r in rows))

    summary = {
        "total_trades":            len(rows),
        "signal_matched":          len(matched),
        "signal_unmatched":        unmatched,
        "lookback_days":           days,
        # True signal-lag metrics (FRESH_ENTRY only, delay ≤ 30 s)
        "fresh_entry_count":       len(fresh),
        "avg_entry_delay_seconds": _avg(delays_s),
        "avg_entry_delay_candles": _avg(delays_c),
        "min_delay_seconds":       round(min(delays_s), 1) if delays_s else None,
        "max_delay_seconds":       round(max(delays_s), 1) if delays_s else None,
        # Overall performance
        "overall_win_rate":        round(
            sum(1 for p in all_pnls if p > 0) / len(all_pnls) * 100, 1
        ) if all_pnls else None,
        "overall_total_pnl":       round(sum(all_pnls), 2) if all_pnls else None,
        # Candle-delay breakdown (fresh entries only)
        "candle_delay_breakdown":  buckets,
        "delay_category_counts":   cat_counts,
        "interpretation": (
            "avg_entry_delay_* metrics cover only FRESH_ENTRY trades (delay ≤ 30 s). "
            "REENTRY_COOLDOWN and LONG_REENTRY trades represent re-entries after SL/cooldowns "
            "— their large delay numbers reflect cooldown wait time, not signal lag."
        ),
    }

    return jsonify({"summary": summary, "trades": rows})


# ─────────────────────────────────────────────────────────────────────────────
# GET /api/paper/analytics/exit-quality
# Exit quality diagnostic: breaks down WHY trades close (SL_HIT, TARGET_HIT,
# EOD_SQUARE_OFF, BREAKEVEN_HIT, etc.) and measures the win/loss asymmetry
# driving negative PnL despite good win rate.
# Uses only paper_orders — no joins needed.
# ─────────────────────────────────────────────────────────────────────────────

@paper_trading_bp.route("/analytics/exit-quality", methods=["GET"])
@auth.require_auth
def get_exit_quality_analytics():
    """
    Exit quality diagnostic.

    For each completed ALGO trade, computes per-trade metrics (SL gap %,
    TP gap %, win flag) and aggregates them into:
      - exit_reason_breakdown        : count/pct/win_rate/avg_pnl per exit reason
      - tp_sl_source_breakdown       : ANALYTICS vs CONFIG win rates
      - sl_gap_distribution          : initial SL distance from entry (% buckets)
      - tp_gap_distribution          : TP distance from entry (% buckets)
      - trailing_sl_effectiveness    : trailing_active=TRUE vs FALSE comparison
      - rr_at_entry_breakdown        : R:R buckets vs actual outcome
      - asymmetry_analysis           : avg win vs avg loss magnitude, profit factor

    Query params:
      ?limit=200  — max trades to include (default 200, max 500)
      ?days=30    — look back N calendar days (default 30, max 365)
    """
    user_id = request.current_user["user_id"]
    try:
        limit = max(1, min(int(request.args.get("limit", 200)), 500))
        days  = max(1, min(int(request.args.get("days",   30)), 365))
    except (ValueError, TypeError):
        return jsonify({"error": "limit and days must be positive integers"}), 400

    since = datetime.now(timezone.utc) - timedelta(days=days)

    try:
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cur.execute(
                """
                SELECT
                    po.id,
                    po.fill_price,
                    po.exit_price,
                    po.pnl,
                    po.pnl_pct,
                    po.exit_reason,
                    po.tp_sl_source,
                    po.rr_at_entry,
                    po.original_sl,
                    po.target_price,
                    po.stoploss,
                    po.trailing_active,
                    po.signal_direction,
                    po.signal_score,
                    po.closed_at,
                    po.filled_at
                FROM paper_orders po
                WHERE po.user_id      = %s
                  AND po.order_source = 'ALGO'
                  AND po.status       = 'complete'
                  AND po.filled_at   >= %s
                ORDER BY po.filled_at DESC
                LIMIT %s
                """,
                (user_id, since, limit),
            )
            rows = [dict(r) for r in cur.fetchall()]
    except Exception as e:
        logger.exception("Error in GET /api/paper/analytics/exit-quality: %s", e)
        return jsonify({"error": "Failed to compute exit quality analytics"}), 500

    # ── normalise types + derive per-trade fields ──
    for r in rows:
        for f in ("filled_at", "closed_at"):
            if r.get(f) and hasattr(r[f], "isoformat"):
                r[f] = r[f].isoformat()
        for f in ("pnl", "pnl_pct", "fill_price", "exit_price",
                  "original_sl", "target_price", "stoploss",
                  "rr_at_entry", "signal_score"):
            if r.get(f) is not None:
                try:
                    r[f] = round(float(r[f]), 2)
                except (TypeError, ValueError):
                    r[f] = None
        fp  = r.get("fill_price") or 0
        osl = r.get("original_sl")
        tp  = r.get("target_price")
        r["sl_gap_pct"] = round((fp - osl) / fp * 100, 1) if (fp and osl and fp > 0) else None
        r["tp_gap_pct"] = round((tp  - fp) / fp * 100, 1) if (fp and tp  and fp > 0) else None
        r["is_win"]     = (r.get("pnl") or 0) > 0

    def _avg(lst):
        return round(sum(lst) / len(lst), 2) if lst else None

    def _round2(v):
        return round(v, 2) if v is not None else None

    total  = len(rows)
    wins   = [r for r in rows if r["is_win"]]
    losses = [r for r in rows if not r["is_win"]]

    # ── exit_reason_breakdown ──
    from collections import defaultdict, Counter
    reason_groups = defaultdict(list)
    for r in rows:
        reason_groups[r.get("exit_reason") or "UNKNOWN"].append(r)

    exit_reason_breakdown = {}
    for reason, grp in sorted(reason_groups.items()):
        pnls     = [r["pnl"]     for r in grp if r.get("pnl")     is not None]
        pnl_pcts = [r["pnl_pct"] for r in grp if r.get("pnl_pct") is not None]
        w = sum(1 for r in grp if r["is_win"])
        exit_reason_breakdown[reason] = {
            "count":       len(grp),
            "pct":         round(len(grp) / total * 100, 1) if total else 0,
            "wins":        w,
            "losses":      len(grp) - w,
            "win_rate":    round(w / len(grp) * 100, 1) if grp else None,
            "avg_pnl":     _avg(pnls),
            "avg_pnl_pct": _avg(pnl_pcts),
            "total_pnl":   _round2(sum(pnls)) if pnls else 0,
        }

    # ── tp_sl_source_breakdown ──
    source_groups = defaultdict(list)
    for r in rows:
        source_groups[r.get("tp_sl_source") or "UNKNOWN"].append(r)

    tp_sl_source_breakdown = {}
    for src, grp in sorted(source_groups.items()):
        pnls = [r["pnl"] for r in grp if r.get("pnl") is not None]
        w = sum(1 for r in grp if r["is_win"])
        tp_sl_source_breakdown[src] = {
            "count":     len(grp),
            "wins":      w,
            "win_rate":  round(w / len(grp) * 100, 1) if grp else None,
            "avg_pnl":   _avg(pnls),
            "total_pnl": _round2(sum(pnls)) if pnls else 0,
        }

    # ── sl_gap_distribution ──
    sl_buckets = {
        "0_10_pct":    [],
        "10_20_pct":   [],
        "20_30_pct":   [],
        "over_30_pct": [],
        "no_sl_data":  [],
    }
    for r in rows:
        sg = r.get("sl_gap_pct")
        if sg is None:
            sl_buckets["no_sl_data"].append(r)
        elif sg < 10:
            sl_buckets["0_10_pct"].append(r)
        elif sg < 20:
            sl_buckets["10_20_pct"].append(r)
        elif sg < 30:
            sl_buckets["20_30_pct"].append(r)
        else:
            sl_buckets["over_30_pct"].append(r)

    sl_gap_distribution = {}
    for bk, grp in sl_buckets.items():
        if not grp:
            continue
        pnls = [r["pnl"] for r in grp if r.get("pnl") is not None]
        w = sum(1 for r in grp if r["is_win"])
        sl_gap_distribution[bk] = {
            "count":    len(grp),
            "pct":      round(len(grp) / total * 100, 1) if total else 0,
            "wins":     w,
            "win_rate": round(w / len(grp) * 100, 1) if grp else None,
            "avg_pnl":  _avg(pnls),
        }

    # ── tp_gap_distribution ──
    tp_buckets = {
        "0_20_pct":    [],
        "20_35_pct":   [],
        "35_50_pct":   [],
        "over_50_pct": [],
        "no_tp_data":  [],
    }
    for r in rows:
        tg = r.get("tp_gap_pct")
        if tg is None:
            tp_buckets["no_tp_data"].append(r)
        elif tg < 20:
            tp_buckets["0_20_pct"].append(r)
        elif tg < 35:
            tp_buckets["20_35_pct"].append(r)
        elif tg < 50:
            tp_buckets["35_50_pct"].append(r)
        else:
            tp_buckets["over_50_pct"].append(r)

    tp_gap_distribution = {}
    for bk, grp in tp_buckets.items():
        if not grp:
            continue
        pnls = [r["pnl"] for r in grp if r.get("pnl") is not None]
        w = sum(1 for r in grp if r["is_win"])
        tp_gap_distribution[bk] = {
            "count":    len(grp),
            "pct":      round(len(grp) / total * 100, 1) if total else 0,
            "wins":     w,
            "win_rate": round(w / len(grp) * 100, 1) if grp else None,
            "avg_pnl":  _avg(pnls),
        }

    # ── trailing_sl_effectiveness ──
    def _trail_stats(grp):
        if not grp:
            return {"count": 0, "win_rate": None, "avg_pnl": None}
        pnls = [r["pnl"] for r in grp if r.get("pnl") is not None]
        w = sum(1 for r in grp if r["is_win"])
        return {
            "count":    len(grp),
            "win_rate": round(w / len(grp) * 100, 1),
            "avg_pnl":  _avg(pnls),
        }

    trailing_sl_effectiveness = {
        "trailing_active_true":  _trail_stats([r for r in rows if r.get("trailing_active")]),
        "trailing_active_false": _trail_stats([r for r in rows if not r.get("trailing_active")]),
    }

    # ── rr_at_entry_breakdown ──
    rr_buckets = {
        "below_1":    [],
        "1_to_2":     [],
        "2_to_3":     [],
        "above_3":    [],
        "no_rr_data": [],
    }
    for r in rows:
        rr = r.get("rr_at_entry")
        if rr is None:
            rr_buckets["no_rr_data"].append(r)
        elif rr < 1:
            rr_buckets["below_1"].append(r)
        elif rr < 2:
            rr_buckets["1_to_2"].append(r)
        elif rr < 3:
            rr_buckets["2_to_3"].append(r)
        else:
            rr_buckets["above_3"].append(r)

    rr_at_entry_breakdown = {}
    for bk, grp in rr_buckets.items():
        if not grp:
            continue
        pnls = [r["pnl"] for r in grp if r.get("pnl") is not None]
        w = sum(1 for r in grp if r["is_win"])
        rr_at_entry_breakdown[bk] = {
            "count":    len(grp),
            "win_rate": round(w / len(grp) * 100, 1) if grp else None,
            "avg_pnl":  _avg(pnls),
        }

    # ── asymmetry_analysis ──
    win_pnls      = [r["pnl"]     for r in wins   if r.get("pnl")     is not None]
    loss_pnls     = [r["pnl"]     for r in losses if r.get("pnl")     is not None]
    win_pct_pnls  = [r["pnl_pct"] for r in wins   if r.get("pnl_pct") is not None]
    loss_pct_pnls = [r["pnl_pct"] for r in losses if r.get("pnl_pct") is not None]
    total_win_rs  = sum(win_pnls)  if win_pnls  else 0.0
    total_loss_rs = sum(loss_pnls) if loss_pnls else 0.0

    avg_win  = _avg(win_pnls)
    avg_loss = _avg(loss_pnls)
    profit_factor = (
        round(total_win_rs / abs(total_loss_rs), 3)
        if (total_win_rs > 0 and total_loss_rs < 0)
        else None
    )
    wl_ratio = (
        round(avg_win / abs(avg_loss), 3)
        if (avg_win and avg_loss and avg_loss != 0)
        else None
    )
    all_pnls = [r["pnl"] for r in rows if r.get("pnl") is not None]
    asymmetry_analysis = {
        "avg_win_pnl_rs":           avg_win,
        "avg_loss_pnl_rs":          avg_loss,
        "avg_win_pnl_pct":          _avg(win_pct_pnls),
        "avg_loss_pnl_pct":         _avg(loss_pct_pnls),
        "win_loss_magnitude_ratio":  wl_ratio,
        "profit_factor":             profit_factor,
        "expectancy_per_trade_rs":   _round2(sum(all_pnls) / len(all_pnls)) if all_pnls else None,
        "total_pnl_rs":              _round2(sum(all_pnls)) if all_pnls else 0,
        "total_win_rs":              _round2(total_win_rs),
        "total_loss_rs":             _round2(total_loss_rs),
    }

    # ── summary ──
    most_frequent = (
        max(exit_reason_breakdown, key=lambda k: exit_reason_breakdown[k]["count"])
        if exit_reason_breakdown else None
    )
    win_rate_pct = round(len(wins) / total * 100, 1) if total else None
    pf = profit_factor
    if pf is None:
        interp = "Insufficient data to compute profit factor."
    elif pf >= 1.5:
        interp = f"Healthy: profit_factor={pf}. System recovers {pf}× what it loses."
    elif pf >= 1.0:
        interp = f"Marginally profitable: profit_factor={pf}. Small buffer — tighten exits."
    else:
        interp = (
            f"Unprofitable: profit_factor={pf} (<1.0). Average loss exceeds average win. "
            f"Dominant exit: {most_frequent}. Check SL tightness (sl_gap_distribution) "
            f"and whether analytics TP/SL outperforms CONFIG_FALLBACK."
        )

    summary = {
        "total_trades":      total,
        "wins":              len(wins),
        "losses":            len(losses),
        "win_rate_pct":      win_rate_pct,
        "lookback_days":     days,
        "most_frequent_exit": most_frequent,
        "profit_factor":     pf,
        "total_pnl_rs":      _round2(sum(all_pnls)) if all_pnls else 0,
        "interpretation":    interp,
    }

    return jsonify({
        "summary":                   summary,
        "exit_reason_breakdown":     exit_reason_breakdown,
        "tp_sl_source_breakdown":    tp_sl_source_breakdown,
        "sl_gap_distribution":       sl_gap_distribution,
        "tp_gap_distribution":       tp_gap_distribution,
        "trailing_sl_effectiveness": trailing_sl_effectiveness,
        "rr_at_entry_breakdown":     rr_at_entry_breakdown,
        "asymmetry_analysis":        asymmetry_analysis,
        "trades":                    rows,
    })
