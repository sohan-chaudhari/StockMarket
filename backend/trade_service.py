"""
Trading Service - Core business logic for paper trading
Handles: Opening positions, closing positions, setting TP/SL, P&L calculations,
and resting LIMIT entry orders (place / fill / cancel / expire).
"""
import math
import time
from sqlalchemy import func, inspect as sa_inspect
from sqlalchemy.orm import Session
from datetime import datetime, time as dt_time
from typing import NamedTuple, Optional, Tuple, Dict, List
import models
from database import get_ist_now


class LimitFillResult(NamedTuple):
    """Outcome of TradingService.fill_limit_order()."""
    position: Optional["models.Position"]
    message: str
    # True when there is nothing worth reporting: the order was already filled /
    # cancelled / expired by someone else, or its limit is not reached at this price.
    benign: bool = False


class TradingService:
    """Encapsulates all trading business logic"""

    MAX_TP_SL_EDITS = 3

    # Resting LIMIT entry orders (see the LIMIT ORDERS section below).
    LIMIT_ENTRY = "LIMIT_ENTRY"
    LIMIT_WAITING_STATUSES = ("PENDING", "EXECUTING")
    MAX_PENDING_LIMIT_ORDERS = 20

    @staticmethod
    def validate_balance(db: Session, user_id: int, required_amount: float) -> Tuple[bool, str]:
        """Check if user has sufficient balance"""
        user = db.query(models.User).filter(models.User.user_id == user_id).first()
        if not user:
            return False, "User not found"
        if user.virtual_balance < required_amount:
            return False, f"Insufficient balance. Required: ₹{required_amount:.2f}, Available: ₹{user.virtual_balance:.2f}"
        return True, "OK"
    
    @staticmethod
    def validate_tp_sl(position_type: str, entry_price: float, tp: Optional[float], sl: Optional[float]) -> Tuple[bool, str]:
        """Validate TP/SL bounds based on position type"""
        if position_type == "LONG":
            if tp is not None and tp <= entry_price:
                return False, "Take Profit must be above entry price for LONG positions"
            if sl is not None and sl >= entry_price:
                return False, "Stop Loss must be below entry price for LONG positions"
        elif position_type == "SHORT":
            if tp is not None and tp >= entry_price:
                return False, "Take Profit must be below entry price for SHORT positions"
            if sl is not None and sl <= entry_price:
                return False, "Stop Loss must be above entry price for SHORT positions"
        else:
            return False, f"Invalid position type: {position_type}. Must be LONG or SHORT."
        return True, "OK"
    
    @staticmethod
    def open_position(
        db: Session,
        user_id: int,
        ticker: str,
        position_type: str,
        quantity: int,
        entry_price: float,
        take_profit: Optional[float] = None,
        stop_loss: Optional[float] = None,
        stock_name: Optional[str] = None,
        client_order_id: Optional[str] = None
    ) -> Tuple[Optional[models.Position], str, Optional[models.Order]]:
        """
        Open a new trading position.
        Strictly rejects orders when the exchange is closed.
        """
        from exchange_calendar import nse_calendar
        now_ist = get_ist_now()
        is_open = nse_calendar.is_market_open(now_ist)

        if not is_open:
            next_day = nse_calendar.get_next_trading_day(now_ist.date())
            next_day_str = next_day.strftime("%A, %d %b %Y")
            return None, f"Market is closed. Trading is strictly disabled outside NSE market hours (09:15 - 15:30 IST). Please place your trade at 09:15 AM on {next_day_str}.", None

        # 1. Validate TP/SL if provided
        if take_profit is not None or stop_loss is not None:
            is_valid, msg = TradingService.validate_tp_sl(position_type, entry_price, take_profit, stop_loss)
            if not is_valid:
                return None, msg, None

        # ── LIVE MARKET ORDER EXECUTION ──
        total_investment = round(entry_price * quantity, 2)
        user = db.query(models.User).filter(models.User.user_id == user_id).with_for_update().first()
        if not user:
            db.rollback()
            return None, "User not found", None
        if user.virtual_balance < total_investment:
            db.rollback()
            return None, f"Insufficient balance. Required: ₹{total_investment:.2f}, Available: ₹{user.virtual_balance:.2f}", None

        try:
            user.virtual_balance -= total_investment
            new_balance = user.virtual_balance

            position = models.Position(
                user_id=user_id,
                ticker=ticker,
                stock_name=stock_name,
                position_type=position_type,
                quantity=quantity,
                entry_price=entry_price,
                total_investment=total_investment,
                take_profit=take_profit,
                stop_loss=stop_loss,
                status="OPEN",
                client_order_id=client_order_id
            )
            db.add(position)
            db.flush()

            if take_profit is not None:
                tp_order = models.Order(
                    position_id=position.id,
                    user_id=user_id,
                    ticker=ticker,
                    order_type="TP",
                    trigger_price=take_profit,
                    status="PENDING"
                )
                db.add(tp_order)

            if stop_loss is not None:
                sl_order = models.Order(
                    position_id=position.id,
                    user_id=user_id,
                    ticker=ticker,
                    order_type="SL",
                    trigger_price=stop_loss,
                    status="PENDING"
                )
                db.add(sl_order)

            transaction = models.Transaction(
                user_id=user_id,
                position_id=position.id,
                ticker=ticker,
                stock_name=stock_name,
                transaction_type="OPEN",
                position_type=position_type,
                quantity=quantity,
                price=entry_price,
                amount=-total_investment,
                pnl=None,
                balance_after=new_balance
            )
            db.add(transaction)
            db.commit()
            db.refresh(position)
            return position, "Position opened successfully", None
        except Exception as e:
            db.rollback()
            return None, f"Failed to open position: {str(e)}", None

    @staticmethod
    def close_position(
        db: Session,
        user_id: int,
        position_id: int,
        closing_price: float,
        close_type: str = "MANUAL"
    ) -> Tuple[Optional[models.Position], str]:
        """
        Close an existing position.
        Strictly disabled when the exchange is closed.
        """
        from exchange_calendar import nse_calendar
        now_ist = get_ist_now()
        is_open = nse_calendar.is_market_open(now_ist)
        if not is_open:
            next_day = nse_calendar.get_next_trading_day(now_ist.date())
            next_day_str = next_day.strftime("%A, %d %b %Y")
            return None, f"Market is closed. Positions cannot be closed outside NSE trading hours (09:15 - 15:30 IST). Trading resumes at 09:15 AM on {next_day_str}."

        # 1. Get position (with lock to prevent race conditions)
        position = db.query(models.Position).filter(
            models.Position.id == position_id,
            models.Position.user_id == user_id,
            models.Position.status == "OPEN"
        ).with_for_update().first()
        
        if not position:
            return None, "Position not found or already closed"
        
        try:
            # 2. Calculate P&L
            if position.position_type == "LONG":
                pnl = (closing_price - position.entry_price) * position.quantity
            else:  # SHORT
                pnl = (position.entry_price - closing_price) * position.quantity
            
            # 3. Update user balance (return investment + P&L) and lock User row for update
            user = db.query(models.User).filter(models.User.user_id == user_id).with_for_update().first()
            if not user:
                return None, "User not found"
            credit_amount = position.total_investment + pnl
            new_balance = user.virtual_balance + credit_amount
            if new_balance < 0:
                # Prevent negative balance: cap loss at available balance
                credit_amount = -user.virtual_balance
                new_balance = 0
                pnl = credit_amount - position.total_investment
            user.virtual_balance = new_balance
            
            # 4. Update position
            position.closing_price = closing_price
            position.realized_pnl = pnl
            position.status = "CLOSED"
            position.close_type = close_type
            if close_type == "TP_EXECUTED":
                position.exit_reason = "TP_HIT"
            elif close_type == "SL_EXECUTED":
                position.exit_reason = "SL_HIT"
            elif close_type == "EXPIRY":                 # option contract settled at expiry
                position.exit_reason = "EXPIRY"
            else:
                position.exit_reason = "MANUAL_CLOSE"
            position.closed_at = get_ist_now()
            
            # 5. Cancel pending orders for this position
            db.query(models.Order).filter(
                models.Order.position_id == position_id,
                models.Order.status == "PENDING"
            ).update({"status": "CANCELLED"})
            
            # 6. Create transaction record
            transaction = models.Transaction(
                user_id=user_id,
                position_id=position.id,
                ticker=position.ticker,
                stock_name=position.stock_name,
                transaction_type=close_type,
                position_type=position.position_type,
                quantity=position.quantity,
                price=closing_price,
                amount=credit_amount,  # Positive = credit
                pnl=pnl,
                balance_after=new_balance
            )
            db.add(transaction)
            
            db.commit()
            db.refresh(position)
            
            return position, f"Position closed. P&L: ₹{pnl:.2f}"
            
        except Exception as e:
            db.rollback()
            return None, f"Failed to close position: {str(e)}"
    
    @staticmethod
    def set_limits(
        db: Session,
        user_id: int,
        position_id: int,
        take_profit: Optional[float] = None,
        stop_loss: Optional[float] = None
    ) -> Tuple[bool, str]:
        """
        Set or update TP/SL for a position.
        Strictly disabled when the exchange is closed.
        """
        from exchange_calendar import nse_calendar
        now_ist = get_ist_now()
        is_open = nse_calendar.is_market_open(now_ist)
        if not is_open:
            next_day = nse_calendar.get_next_trading_day(now_ist.date())
            next_day_str = next_day.strftime("%A, %d %b %Y")
            return False, f"Market is closed. Take Profit and Stop Loss cannot be modified outside NSE trading hours (09:15 - 15:30 IST). Modification resumes at 09:15 AM on {next_day_str}."

        # 1. Get position (with lock to prevent race conditions)
        position = db.query(models.Position).filter(
            models.Position.id == position_id,
            models.Position.user_id == user_id,
            models.Position.status == "OPEN"
        ).with_for_update().first()
        
        if not position:
            return False, "Position not found or already closed"
        
        # 2. Validate TP/SL
        # BUG-03 FIX: Use `is not None` — falsy check silently skips validation for TP/SL=0.0
        if take_profit is not None or stop_loss is not None:
            is_valid, msg = TradingService.validate_tp_sl(
                position.position_type, position.entry_price, take_profit, stop_loss
            )
            if not is_valid:
                return False, msg
        
        try:
            # 3. Handle Take Profit
            if take_profit is not None:
                if position.tp_edit_count >= TradingService.MAX_TP_SL_EDITS:
                    return False, "Maximum Edits Limit Reached"
                
                # Cancel existing TP order
                db.query(models.Order).filter(
                    models.Order.position_id == position_id,
                    models.Order.order_type == "TP",
                    models.Order.status == "PENDING"
                ).update({"status": "CANCELLED"})
                
                # Create new TP order
                tp_order = models.Order(
                    position_id=position.id,
                    user_id=user_id,
                    ticker=position.ticker,
                    order_type="TP",
                    trigger_price=take_profit,
                    status="PENDING"
                )
                db.add(tp_order)
                position.tp_edit_count += 1
            
            # 4. Handle Stop Loss
            if stop_loss is not None:
                if position.sl_edit_count >= TradingService.MAX_TP_SL_EDITS:
                    return False, "Maximum Edits Limit Reached"
                
                # Cancel existing SL order
                db.query(models.Order).filter(
                    models.Order.position_id == position_id,
                    models.Order.order_type == "SL",
                    models.Order.status == "PENDING"
                ).update({"status": "CANCELLED"})
                
                # Create new SL order
                sl_order = models.Order(
                    position_id=position.id,
                    user_id=user_id,
                    ticker=position.ticker,
                    order_type="SL",
                    trigger_price=stop_loss,
                    status="PENDING"
                )
                db.add(sl_order)
                position.sl_edit_count += 1
            
            db.commit()
            return True, "Limits updated successfully"
            
        except Exception as e:
            db.rollback()
            return False, f"Failed to update limits: {str(e)}"
    
    # ==================================================================
    # LIMIT ORDERS  (resting entry orders)
    # ==================================================================
    # A LIMIT order says "open this position only at my price or better":
    #     LONG  (buy)  fills while the market price is <= the limit
    #     SHORT (sell) fills while the market price is >= the limit
    # Paper orders always execute at the SERVER's market price, never at a
    # client-supplied one, so a fill happens at the market price of that moment
    # (any improvement over the limit stays with the user).
    #
    # Money: placing a resting order reserves `limit_price * qty` from
    # virtual_balance (Order.locked_amount + a LIMIT_RESERVE ledger row) -- the
    # most a LONG can pay, so the same cash can never be spent twice. When the
    # order ends the reserve is settled in ONE transaction under row locks:
    #     fill            LIMIT_RELEASE (+reserve) then OPEN (-price*qty)
    #     cancel / expiry LIMIT_RELEASE (+reserve)
    # Every amount is rounded to 2 decimals. The order row is always locked
    # (SELECT ... FOR UPDATE, status re-checked) BEFORE the user row, and then
    # claimed with a conditional UPDATE (WHERE status='PENDING', rowcount must be
    # 1) before any balance moves, so a fill, a cancel and an expiry racing on the
    # same order serialise and the reserve is settled exactly once -- even on a
    # database without row locks.

    # Limit orders need orders.client_order_id (Alembic revision e7c3a9d1b5f2). The column is
    # declared on the TABLE only and is NOT mapped on models.Order (see models.py), so a database
    # that has not been migrated yet keeps TP/SL, market orders and positions working; only this
    # feature is off, and it comes on by itself (within ~15 s, no restart) once the column exists.
    _limit_schema = {"ok": False, "checked": 0.0}
    LIMIT_SCHEMA_RECHECK_SECONDS = 15
    LIMIT_UNAVAILABLE_MESSAGE = "Limit orders are temporarily unavailable. Please place a market order instead."

    @staticmethod
    def limit_orders_ready(db: Session) -> bool:
        """True once the database has orders.client_order_id. Cached for good once seen;
        while it is missing the check repeats at most every few seconds."""
        state = TradingService._limit_schema
        if state["ok"]:
            return True
        now = time.time()
        if now - state["checked"] < TradingService.LIMIT_SCHEMA_RECHECK_SECONDS:
            return False
        state["checked"] = now
        try:
            columns = {c["name"] for c in sa_inspect(db.get_bind()).get_columns("orders")}
            state["ok"] = "client_order_id" in columns
        except Exception as e:
            print(f"[Trade] could not check the orders schema: {e}")
            state["ok"] = False
        if not state["ok"]:
            print("[Trade] limit orders are OFF: orders.client_order_id is missing. "
                  "Run `alembic upgrade head` (revision e7c3a9d1b5f2) to enable them.")
        return state["ok"]

    @staticmethod
    def _closed_market_message(now_ist: datetime) -> str:
        from exchange_calendar import nse_calendar
        next_day = nse_calendar.get_next_trading_day(now_ist.date())
        next_day_str = next_day.strftime("%A, %d %b %Y")
        return (f"Market is closed. Trading is strictly disabled outside NSE market hours (09:15 - 15:30 IST). "
                f"Please place your trade at 09:15 AM on {next_day_str}.")

    @staticmethod
    def _positive_price(value) -> Optional[float]:
        """`value` rounded to 2 decimals when it is a finite number above zero, else None."""
        try:
            v = float(value)
        except (TypeError, ValueError):
            return None
        if not math.isfinite(v):
            return None
        v = round(v, 2)
        return v if v > 0 else None

    @staticmethod
    def is_limit_marketable(position_type: str, limit_price: float, market_price: float) -> bool:
        """True when the market price is at or better than the limit: a LONG limit
        at/above the market, a SHORT limit at/below it. The same test decides an
        immediate fill when the order is placed and the engine's trigger later."""
        if position_type == "LONG":
            return market_price <= limit_price
        if position_type == "SHORT":
            return market_price >= limit_price
        return False

    @staticmethod
    def limit_order_expires_at(order) -> Optional[datetime]:
        """Day order: it lives until the close of the session it was placed in
        (15:30 IST, or that day's registered special-session close). Naive IST."""
        created = getattr(order, "created_at", None)
        if created is None:
            return None
        if created.tzinfo is not None:
            created = created.replace(tzinfo=None)
        from exchange_calendar import nse_calendar, NSE_CLOSE_TIME
        close_t = NSE_CLOSE_TIME
        bounds = nse_calendar.special_sessions_as_bounds().get(created.date())
        if bounds:
            close_sec = bounds[1]
            close_t = dt_time(close_sec // 3600, (close_sec % 3600) // 60)
        return datetime.combine(created.date(), close_t)

    @staticmethod
    def limit_order_expired(order, now_ist: datetime) -> bool:
        expires_at = TradingService.limit_order_expires_at(order)
        return expires_at is not None and now_ist >= expires_at

    @staticmethod
    def place_limit_order(
        db: Session,
        user_id: int,
        ticker: str,
        position_type: str,
        quantity: int,
        limit_price: float,
        market_price: float,
        take_profit: Optional[float] = None,
        stop_loss: Optional[float] = None,
        stock_name: Optional[str] = None,
        client_order_id: Optional[str] = None
    ) -> Tuple[Optional[models.Position], str, Optional[models.Order]]:
        """
        Place a LIMIT entry order. Returns (position, message, order), the same
        shape as open_position():
          * already marketable -> filled at once at the server price: (position, msg, None)
          * otherwise queued, funds reserved:                         (None, msg, order)
          * rejected:                                                 (None, reason, None)
        `market_price` is the server-authoritative price (the caller resolves it);
        it is never taken from the client. Only while NSE is open, like a market order.
        """
        if not TradingService.limit_orders_ready(db):
            return None, TradingService.LIMIT_UNAVAILABLE_MESSAGE, None
        from exchange_calendar import nse_calendar
        now_ist = get_ist_now()
        if not nse_calendar.is_market_open(now_ist):
            return None, TradingService._closed_market_message(now_ist), None

        position_type = (position_type or "").upper()
        if position_type not in ("LONG", "SHORT"):
            return None, f"Invalid position type: {position_type}. Must be LONG or SHORT.", None
        try:
            quantity = int(quantity)
        except (TypeError, ValueError):
            quantity = 0
        if quantity <= 0:
            return None, "Quantity must be at least 1.", None
        limit = TradingService._positive_price(limit_price)
        if limit is None:
            return None, "A limit order needs a limit price above zero.", None
        market = TradingService._positive_price(market_price)
        if market is None:
            return None, "No valid market price is available; limit order not placed.", None
        tp = sl = None
        if take_profit is not None:
            tp = TradingService._positive_price(take_profit)
            if tp is None:
                return None, "Take Profit must be a price above zero.", None
        if stop_loss is not None:
            sl = TradingService._positive_price(stop_loss)
            if sl is None:
                return None, "Stop Loss must be a price above zero.", None

        # (a) The market is already at or better than the limit: this is simply an
        #     order to open now, at the server price. open_position() validates TP/SL
        #     against that price and handles balance, idempotency (positions.client_order_id).
        if TradingService.is_limit_marketable(position_type, limit, market):
            position, msg, _ = TradingService.open_position(
                db=db, user_id=user_id, ticker=ticker, position_type=position_type,
                quantity=quantity, entry_price=market, take_profit=tp, stop_loss=sl,
                stock_name=stock_name, client_order_id=client_order_id
            )
            if position:
                return position, f"Limit order filled at ₹{market:.2f} (your limit ₹{limit:.2f})", None
            return None, msg, None

        # (b) Resting order: TP/SL are checked against the price it will enter at (the limit).
        is_valid, msg = TradingService.validate_tp_sl(position_type, limit, tp, sl)
        if not is_valid:
            return None, msg, None

        try:
            user = db.query(models.User).filter(models.User.user_id == user_id).with_for_update().first()
            if not user:
                db.rollback()
                return None, "User not found", None
            # The user row lock serialises this user's placements, so the duplicate check
            # and the cap below cannot be raced; the UNIQUE(user_id, client_order_id) is the last arbiter.
            if client_order_id:
                dup = db.query(models.Order.id).filter(
                    models.Order.user_id == user_id,
                    models.ORDER_CLIENT_ORDER_ID == client_order_id     # a Core column: the ORM class does not map it (see models.py)
                ).first()
                if dup:
                    db.rollback()
                    return None, "Duplicate order ignored (already processed)", None
            waiting = db.query(func.count(models.Order.id)).filter(
                models.Order.user_id == user_id,
                models.Order.order_type == TradingService.LIMIT_ENTRY,
                models.Order.status.in_(TradingService.LIMIT_WAITING_STATUSES)
            ).scalar() or 0
            if waiting >= TradingService.MAX_PENDING_LIMIT_ORDERS:
                db.rollback()
                return None, (f"You can have at most {TradingService.MAX_PENDING_LIMIT_ORDERS} pending limit orders. "
                              f"Cancel one to place another."), None
            reserve = round(limit * quantity, 2)
            if user.virtual_balance < reserve:
                db.rollback()
                return None, f"Insufficient balance. Required: ₹{reserve:.2f}, Available: ₹{user.virtual_balance:.2f}", None

            new_balance = round(user.virtual_balance - reserve, 2)
            user.virtual_balance = new_balance
            order = models.Order(
                user_id=user_id,
                ticker=ticker,
                stock_name=stock_name,
                order_type=TradingService.LIMIT_ENTRY,
                position_type=position_type,
                quantity=quantity,
                trigger_price=limit,
                take_profit=tp,
                stop_loss=sl,
                locked_amount=reserve,
                status="PENDING"
            )
            db.add(order)
            db.flush()
            if client_order_id:
                # The idempotency key is written with Core (the ORM class does not map the column, so a database
                # that has not been migrated yet still works for everything else). UNIQUE(user_id, client_order_id)
                # raises here for the loser of a race -> the whole transaction, balance deduction included, rolls back.
                db.execute(
                    models.Order.__table__.update()
                    .where(models.Order.__table__.c.id == order.id)
                    .values(client_order_id=client_order_id)
                )
            db.add(models.Transaction(
                user_id=user_id,
                position_id=None,
                ticker=ticker,
                stock_name=stock_name,
                transaction_type="LIMIT_RESERVE",
                position_type=position_type,
                quantity=quantity,
                price=limit,
                amount=-reserve,
                pnl=None,
                balance_after=new_balance
            ))
            db.commit()
            db.refresh(order)
            return None, (f"Limit order placed. ₹{reserve:.2f} is reserved until it fills, you cancel it, "
                          f"or the session ends (15:30 IST)."), order
        except Exception as e:
            db.rollback()
            return None, f"Failed to place limit order: {str(e)}", None

    @staticmethod
    def fill_limit_order(db: Session, order_id: int, execution_price: float) -> LimitFillResult:
        """
        Fill a resting LIMIT_ENTRY order at `execution_price` (the engine's fresh,
        server-authoritative price). ONE transaction: claim the order (row lock,
        must still be PENDING), open the position at the execution price, settle
        the reserve against the real cost, create the TP/SL orders, mark EXECUTED.
        Any failure rolls the whole thing back, leaving the order PENDING with its
        funds still reserved. Calling it again for a filled order is a no-op.
        """
        from exchange_calendar import nse_calendar
        now_ist = get_ist_now()
        if not nse_calendar.is_market_open(now_ist):
            return LimitFillResult(None, "Market is closed", benign=True)
        exec_price = TradingService._positive_price(execution_price)
        if exec_price is None:
            return LimitFillResult(None, "No valid execution price")

        try:
            order = db.query(models.Order).filter(
                models.Order.id == order_id,
                models.Order.order_type == TradingService.LIMIT_ENTRY,
                models.Order.status == "PENDING"
            ).with_for_update().first()
            if not order:
                db.rollback()
                return LimitFillResult(None, "Order is not pending", benign=True)
            # Everything below is evaluated on the locked row, not on what the caller saw.
            if order.position_type not in ("LONG", "SHORT") or not order.quantity or not order.trigger_price:
                db.rollback()
                return LimitFillResult(None, f"Limit order {order_id} is malformed")
            if not TradingService.is_limit_marketable(order.position_type, order.trigger_price, exec_price):
                db.rollback()
                return LimitFillResult(None, "Limit price not reached", benign=True)
            if TradingService.limit_order_expired(order, now_ist):
                db.rollback()
                return LimitFillResult(None, "Order has expired", benign=True)

            user = db.query(models.User).filter(models.User.user_id == order.user_id).with_for_update().first()
            if not user:
                db.rollback()
                return LimitFillResult(None, "User not found")

            qty = int(order.quantity)
            cost = round(exec_price * qty, 2)
            reserved = round(order.locked_amount or 0.0, 2)
            balance_before = user.virtual_balance
            # A LONG fills at or below its limit, so the cost never exceeds the reserve and
            # the difference is refunded. A SHORT fills at or ABOVE its limit: if the market
            # gapped up, the real cost can exceed the reserve and the extra comes out of the
            # balance -- when it is not there the order simply waits (the price may come back).
            new_balance = round(balance_before + reserved - cost, 2)
            if new_balance < 0:
                db.rollback()
                return LimitFillResult(
                    None,
                    f"Insufficient balance to fill at ₹{exec_price:.2f}: needs ₹{cost:.2f}, "
                    f"reserved ₹{reserved:.2f}, balance ₹{balance_before:.2f}"
                )

            # Claim the order: PENDING -> EXECUTING as a conditional UPDATE. It is the same
            # intermediate state TP/SL use, but atomic -- if anything else got to the order first
            # (rowcount 0) we stop before touching a single balance. It is committed together
            # with EXECUTED below, so no half-filled state is ever visible.
            claimed = db.query(models.Order).filter(
                models.Order.id == order.id,
                models.Order.status == "PENDING"
            ).update({"status": "EXECUTING"}, synchronize_session=False)
            if claimed != 1:
                db.rollback()
                return LimitFillResult(None, "Order is not pending", benign=True)

            position = models.Position(
                user_id=order.user_id,
                ticker=order.ticker,
                stock_name=order.stock_name or order.ticker,
                position_type=order.position_type,
                quantity=qty,
                entry_price=exec_price,
                total_investment=cost,
                take_profit=order.take_profit,
                stop_loss=order.stop_loss,
                status="OPEN"
            )
            db.add(position)
            db.flush()

            if order.take_profit is not None:
                db.add(models.Order(
                    position_id=position.id, user_id=order.user_id, ticker=order.ticker,
                    order_type="TP", trigger_price=order.take_profit, status="PENDING"
                ))
            if order.stop_loss is not None:
                db.add(models.Order(
                    position_id=position.id, user_id=order.user_id, ticker=order.ticker,
                    order_type="SL", trigger_price=order.stop_loss, status="PENDING"
                ))

            user.virtual_balance = new_balance
            if reserved:
                db.add(models.Transaction(
                    user_id=order.user_id, position_id=position.id, ticker=order.ticker,
                    stock_name=position.stock_name, transaction_type="LIMIT_RELEASE",
                    position_type=order.position_type, quantity=qty, price=order.trigger_price,
                    amount=reserved, pnl=None, balance_after=round(balance_before + reserved, 2)
                ))
            db.add(models.Transaction(
                user_id=order.user_id, position_id=position.id, ticker=order.ticker,
                stock_name=position.stock_name, transaction_type="OPEN",
                position_type=order.position_type, quantity=qty, price=exec_price,
                amount=-cost, pnl=None, balance_after=new_balance
            ))

            order.status = "EXECUTED"
            order.execution_price = exec_price
            order.executed_at = get_ist_now()
            order.position_id = position.id
            db.commit()
            db.refresh(position)
            return LimitFillResult(position, "Limit order filled")
        except Exception as e:
            db.rollback()
            return LimitFillResult(None, f"Failed to fill limit order: {str(e)}")

    @staticmethod
    def _release_limit_order(db: Session, order_id: int, new_status: str, user_id: Optional[int] = None):
        """Return the reserve of a still-PENDING limit order to the user and end it as
        `new_status`. Returns (order, refunded, new_balance, message); order is None when
        there is nothing to release (not found, not the user's, or no longer pending)."""
        try:
            q = db.query(models.Order).filter(
                models.Order.id == order_id,
                models.Order.order_type == TradingService.LIMIT_ENTRY,
                models.Order.status == "PENDING"
            )
            if user_id is not None:
                q = q.filter(models.Order.user_id == user_id)
            order = q.with_for_update().first()
            if not order:
                db.rollback()
                return None, 0.0, None, "Order not found or no longer pending"
            user = db.query(models.User).filter(models.User.user_id == order.user_id).with_for_update().first()
            if not user:
                db.rollback()
                return None, 0.0, None, "User not found"

            # Atomic claim (see fill_limit_order): only ONE of cancel / expiry / fill can end the order.
            claimed = db.query(models.Order).filter(
                models.Order.id == order.id,
                models.Order.status == "PENDING"
            ).update({"status": new_status}, synchronize_session=False)
            if claimed != 1:
                db.rollback()
                return None, 0.0, None, "Order not found or no longer pending"

            refund = round(order.locked_amount or 0.0, 2)
            new_balance = round(user.virtual_balance + refund, 2)
            user.virtual_balance = new_balance
            order.status = new_status
            db.add(models.Transaction(
                user_id=order.user_id, position_id=None, ticker=order.ticker,
                stock_name=order.stock_name, transaction_type="LIMIT_RELEASE",
                position_type=order.position_type, quantity=order.quantity,
                price=order.trigger_price, amount=refund, pnl=None, balance_after=new_balance
            ))
            db.commit()
            db.refresh(order)
            return order, refund, new_balance, "Order released"
        except Exception as e:
            db.rollback()
            return None, 0.0, None, f"Failed to release limit order: {str(e)}"

    @staticmethod
    def cancel_limit_order(db: Session, user_id: int, order_id: int):
        """User cancel: refund the reserve, status CANCELLED. Returns (order, refunded, new_balance, message)."""
        order, refund, new_balance, msg = TradingService._release_limit_order(db, order_id, "CANCELLED", user_id=user_id)
        if order is not None:
            msg = f"Limit order cancelled. ₹{refund:.2f} returned to your balance."
        return order, refund, new_balance, msg

    @staticmethod
    def amend_limit_order(db: Session, user_id: int, order_id: int,
                          take_profit: Optional[float] = None, stop_loss: Optional[float] = None):
        """Change the target / stop-loss of one of the user's pending limit orders (they are copied onto the
        position when the order fills). Same rules as an open position: only while NSE is open, and the levels must
        sit on the right side of the order's limit price. Price, quantity and side are NOT editable (cancel and
        re-place instead), so the reserved funds never change. Returns (order, message)."""
        from exchange_calendar import nse_calendar
        now_ist = get_ist_now()
        if not nse_calendar.is_market_open(now_ist):
            next_day = nse_calendar.get_next_trading_day(now_ist.date()).strftime("%A, %d %b %Y")
            return None, (f"Market is closed. Take Profit and Stop Loss cannot be modified outside NSE trading hours "
                          f"(09:15 - 15:30 IST). Modification resumes at 09:15 AM on {next_day}.")
        if take_profit is None and stop_loss is None:
            return None, "Nothing to change"
        for name, v in (("Take Profit", take_profit), ("Stop Loss", stop_loss)):
            if v is not None and not v > 0:
                return None, f"{name} must be above 0"
        try:
            order = db.query(models.Order).filter(
                models.Order.id == order_id,
                models.Order.user_id == user_id,
                models.Order.order_type == TradingService.LIMIT_ENTRY,
                models.Order.status == "PENDING"
            ).with_for_update().first()
            if not order:
                db.rollback()
                return None, "Order not found or no longer pending"
            tp = take_profit if take_profit is not None else order.take_profit
            sl = stop_loss if stop_loss is not None else order.stop_loss
            ok, msg = TradingService.validate_tp_sl(order.position_type, order.trigger_price, tp, sl)
            if not ok:
                db.rollback()
                return None, msg
            order.take_profit = tp
            order.stop_loss = sl
            db.commit()
            db.refresh(order)
            return order, "Order updated"
        except Exception as e:
            db.rollback()
            return None, f"Failed to update the order: {str(e)}"

    @staticmethod
    def expire_limit_order(db: Session, order_id: int):
        """End-of-session expiry: refund the reserve, status EXPIRED. Returns (order, refunded, new_balance, message)."""
        order, refund, new_balance, msg = TradingService._release_limit_order(db, order_id, "EXPIRED")
        if order is not None:
            msg = f"Limit order expired unfilled. ₹{refund:.2f} returned to your balance."
        return order, refund, new_balance, msg

    @staticmethod
    def get_pending_limit_orders(db: Session, user_id: int) -> List[models.Order]:
        """The user's limit orders still waiting for their price, newest first."""
        return db.query(models.Order).filter(
            models.Order.user_id == user_id,
            models.Order.order_type == TradingService.LIMIT_ENTRY,
            models.Order.status.in_(TradingService.LIMIT_WAITING_STATUSES)
        ).order_by(models.Order.created_at.desc(), models.Order.id.desc()).all()

    @staticmethod
    def get_open_positions(db: Session, user_id: int) -> list:
        """Get all open positions for a user"""
        return db.query(models.Position).filter(
            models.Position.user_id == user_id,
            models.Position.status == "OPEN"
        ).order_by(models.Position.created_at.desc()).all()
    
    @staticmethod
    def get_position_orders(db: Session, position_id: int) -> Dict[str, Optional[models.Order]]:
        """Get TP and SL orders for a position"""
        orders = db.query(models.Order).filter(
            models.Order.position_id == position_id,
            models.Order.status == "PENDING"
        ).all()

        result = {"TP": None, "SL": None}
        for order in orders:
            result[order.order_type] = order
        return result

    @staticmethod
    def get_orders_for_positions(db: Session, position_ids: List[int]) -> Dict[int, Dict[str, Optional[models.Order]]]:
        """Batched get_position_orders() for a list of positions in ONE query.

        DB-06: the open/closed-positions endpoints called get_position_orders
        once per position in a loop -- N positions meant N+1 queries. This
        fetches every position's pending TP/SL orders in a single IN(...)
        query and groups them in memory instead.
        """
        if not position_ids:
            return {}
        orders = db.query(models.Order).filter(
            models.Order.position_id.in_(position_ids),
            models.Order.status == "PENDING"
        ).all()

        result: Dict[int, Dict[str, Optional[models.Order]]] = {
            pid: {"TP": None, "SL": None} for pid in position_ids
        }
        for order in orders:
            bucket = result.get(order.position_id)
            if bucket is not None:
                bucket[order.order_type] = order
        return result
    
    @staticmethod
    def get_portfolio_summary(db: Session, user_id: int) -> dict:
        """Calculate portfolio summary statistics"""
        user = db.query(models.User).filter(models.User.user_id == user_id).first()
        if not user:
            return {}
        
        # Get positions
        open_positions = db.query(models.Position).filter(
            models.Position.user_id == user_id,
            models.Position.status == "OPEN"
        ).all()
        
        closed_positions = db.query(models.Position).filter(
            models.Position.user_id == user_id,
            models.Position.status == "CLOSED"
        ).all()
        
        # Calculate totals
        total_invested = sum(p.total_investment for p in open_positions)
        total_realized_pnl = sum(p.realized_pnl or 0 for p in closed_positions)
        
        # Win/Loss stats (breakeven excluded from denominator)
        wins = [p for p in closed_positions if (p.realized_pnl or 0) > 0]
        losses = [p for p in closed_positions if (p.realized_pnl or 0) < 0]
        total_decided = len(wins) + len(losses)
        win_rate = (len(wins) / total_decided * 100) if total_decided > 0 else 0
        
        return {
            "current_balance": user.virtual_balance,
            "total_invested": total_invested,
            "total_realized_pnl": total_realized_pnl,
            "total_unrealized_pnl": 0,  # Will be calculated with live prices
            "total_positions": len(open_positions) + len(closed_positions),
            "open_positions": len(open_positions),
            "closed_positions": len(closed_positions),
            "win_rate": round(win_rate, 2),
            "total_wins": len(wins),
            "total_losses": len(losses)
        }
