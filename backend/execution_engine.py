"""
Background Execution Engine for TP/SL and LIMIT entry orders
Monitors pending orders and executes them when price conditions are met.

  TP / SL        close the position they belong to when their trigger is hit.
  LIMIT_ENTRY    a resting limit order placed by the user: fills (at the live
                 server price, through TradingService) when that price reaches
                 the limit, and expires unfilled at the session close.
"""
import asyncio
import time
from datetime import datetime
from typing import Dict, List, Optional
from sqlalchemy.orm import Session

import models, database
from trade_service import TradingService
from websocket_manager import user_ws_manager
from price_provider import PriceProvider


def _log(message: str):
    """Engine log line for the limit-order paths. Never raises: on a Windows console / pipe whose encoding cannot
    represent a character (cp1252 and the rupee sign), print() raises, and a log line must never be able to stop
    an order notification or abort a cycle."""
    try:
        print(message)
    except Exception:
        try:
            print(message.encode("ascii", "replace").decode("ascii"))
        except Exception:
            pass


class PriceMonitorService:
    """Background service that monitors prices and executes TP/SL and LIMIT orders"""

    def __init__(self):
        self.is_running = False
        self.check_interval = 2  # seconds
        self._provider = None
        self._limit_skip_logged: Dict[int, float] = {}   # order id -> last time a failed fill was logged

    async def start(self):
        """Start the background monitoring service"""
        if self.is_running:
            print("[Engine] Already running")
            return

        await self.recover_stuck_orders()
        self.is_running = True
        print("[Engine] TP/SL Execution Engine started")

        while self.is_running:
            try:
                await self.check_pending_orders()
            except Exception as e:
                print(f"[Engine] Error in check cycle: {e}")

            await asyncio.sleep(self.check_interval)

    def stop(self):
        """Stop the background service"""
        self.is_running = False
        print("[Engine] TP/SL Execution Engine stopped")

    def _is_market_open(self) -> bool:
        """Return True only during NSE trading hours (09:15–15:30 IST, Mon–Fri,
        excluding NSE holidays). Orders must never fire on stale off-hours prices."""
        try:
            from exchange_calendar import nse_calendar
            return nse_calendar.is_market_open(database.get_ist_now())
        except Exception:
            # Fail-safe: if calendar is unavailable, do not execute
            return False

    def _reconcile_execution_subscriptions(self, db: Session):
        """Reconcile execution reference counts from DB-authoritative truth.
        Counts orders WHERE status IN ('PENDING', 'EXECUTING') grouped by ticker.
        Updates viewed_ticker_mgr with exact counts so tickers remain subscribed
        regardless of viewer state (ADR-011). The count covers EVERY order type, so a
        ticker whose only order is a resting LIMIT_ENTRY (no position, no TP/SL) is
        pinned too and keeps a live price until that order ends."""
        try:
            active_orders = db.query(models.Order.ticker, models.Order.id).filter(
                models.Order.status.in_(["PENDING", "EXECUTING"])
            ).all()

            counts: Dict[str, int] = {}
            for row in active_orders:
                tkr = row.ticker
                counts[tkr] = counts.get(tkr, 0) + 1

            import main
            if hasattr(main, "viewed_ticker_mgr") and main.viewed_ticker_mgr:
                main.viewed_ticker_mgr.set_execution_ref_counts(counts)
        except Exception as e:
            print(f"[Engine] Error reconciling execution subscriptions: {e}")

    async def check_pending_orders(self):
        """Check all pending orders and execute if conditions are met.

        Guard: exits immediately when the market is closed so that no order
        is ever evaluated against a stale price from a previous session.
        """
        db = database.SessionLocal()

        try:
            # Reconcile DB-authoritative execution subscription counts
            self._reconcile_execution_subscriptions(db)

            # Day-order expiry for resting LIMIT entries. Deliberately BEFORE the market-hours
            # guard: the session is already over when an order has to expire (15:30, or the
            # next morning after a restart), and the guard below would skip it every time.
            await self._expire_limit_orders(db)

            # ── Market-hours guard ─────────────────────────────────────────────
            if not self._is_market_open():
                return  # Never fire TP/SL outside 09:15–15:30 IST
            # Option positions are settled at expiry (no option stays open past it).
            await self._settle_expiring_options(db)


            # 1. Get all pending TP/SL orders
            pending_orders = db.query(models.Order).filter(
                models.Order.status == "PENDING"
            ).all()

            if not pending_orders:
                return

            # 2. Group by ticker to minimise price fetches
            orders_by_ticker: Dict[str, List[models.Order]] = {}
            for order in pending_orders:
                if order.ticker not in orders_by_ticker:
                    orders_by_ticker[order.ticker] = []
                orders_by_ticker[order.ticker].append(order)

            # 3. Fetch current prices for each ticker
            prices = await self.get_current_prices(db, list(orders_by_ticker.keys()))

            # 4. Check each order against current price
            for ticker, orders in orders_by_ticker.items():
                current_price = prices.get(ticker)
                if current_price is None:
                    continue

                for order in orders:
                    if order.order_type == TradingService.LIMIT_ENTRY:
                        await self.execute_limit_entry(db, order, current_price)
                    else:
                        await self.execute_order(db, order, current_price)

        except Exception as e:
            print(f"[Engine] Error checking orders: {e}")
            db.rollback()
        finally:
            db.close()

    async def _settle_expiring_options(self, db: Session):
        """Close OPEN option positions on their expiry day from 15:29 IST (and any
        left from an earlier expiry) at the server's current premium, close_type
        "EXPIRY". A paper option must not outlive its contract. Runs inside market
        hours only (close_position refuses otherwise)."""
        now = database.get_ist_now()
        if (now.hour, now.minute) < (15, 29):
            due_today = False
        else:
            due_today = True
        try:
            import instrument_class
            import option_pricing
            rows = db.query(models.Position).filter(models.Position.status == "OPEN").all()
            due = []
            for p in rows:
                if not instrument_class.is_derivative(p.ticker):
                    continue
                exp = option_pricing.expiry_of(p.ticker)
                if exp is None:
                    continue
                if exp < now.date() or (exp == now.date() and due_today):
                    due.append(p)
            if not due:
                return
            prices = await self.get_current_prices(db, list({p.ticker for p in due}))
            for p in due:
                px = prices.get(p.ticker)
                if px is None:
                    print(f"[Engine] option expiry: no price for {p.ticker} (position {p.id}); will retry")
                    continue
                pos, msg = TradingService.close_position(db, p.user_id, p.id, px, close_type="EXPIRY")
                print(f"[Engine] option expiry: position {p.id} {p.ticker} closed at {px}: {msg}")
        except Exception as e:
            print(f"[Engine] option expiry settle error: {e}")
            db.rollback()

    async def _expire_limit_orders(self, db: Session):
        """End every LIMIT_ENTRY order whose session is over: the reserve goes back
        to the user (status EXPIRED) and the user is told over /ws/user. Safe to
        call on every cycle and after a restart: each order is released once, under
        its row lock, and an order that is no longer PENDING is left alone."""
        try:
            now_ist = database.get_ist_now()
            waiting = db.query(models.Order).filter(
                models.Order.order_type == TradingService.LIMIT_ENTRY,
                models.Order.status == "PENDING"
            ).all()
            due = [o.id for o in waiting if TradingService.limit_order_expired(o, now_ist)]
            db.rollback()   # end the read transaction before the per-order locks below
            for order_id in due:
                order, refund, new_balance, message = TradingService.expire_limit_order(db, order_id)
                if order is None:
                    continue
                await user_ws_manager.send_personal_message({
                    "type": "order_expired",
                    "data": {
                        "order_id": order.id,
                        "order_type": TradingService.LIMIT_ENTRY,
                        "ticker": order.ticker,
                        "position_type": order.position_type,
                        "quantity": order.quantity,
                        "limit_price": order.trigger_price,
                        "refunded": refund,
                        "new_balance": new_balance
                    }
                }, user_id=order.user_id)
                _log(f"[Engine] LIMIT order {order_id} ({order.ticker}) expired unfilled; "
                     f"Rs {refund:.2f} returned to user {order.user_id}")
        except Exception as e:
            _log(f"[Engine] Error expiring limit orders: {e}")
            db.rollback()

    def _get_provider(self):
        """Return a PriceProvider bound to the live runtime singletons. The bind
        is performed lazily and cached so the provider holds no stale references
        and is created only once the engine is actually wired into startup."""
        if self._provider is None:
            from angelone_service import angelone_service
            from aggregator import candle_aggregator

            self._provider = PriceProvider(
                angelone_service=angelone_service,
                candle_aggregator=candle_aggregator,
                session_factory=database.SessionLocal,
                now_fn=database.get_ist_now,
            )
        return self._provider

    async def get_current_prices(self, db: Session, tickers: List[str]) -> Dict[str, float]:
        """Get current prices for tickers. Delegates to the PriceProvider's
        four-tier resolution pipeline (live tick -> forming 5m -> completed 5m
        -> daily close when market closed). Public signature and return type are
        preserved: Dict[str, float]."""
        if not tickers:
            return {}
        provider = self._get_provider()
        # In a worker thread: the pipeline runs blocking DB reads and, for option
        # contracts, may make one paced AngelOne quote call. Inline, either would
        # stall the event loop (every request) for its duration.
        snapshots = await asyncio.to_thread(provider.get_prices, tickers)
        return {tkr: snap.price for tkr, snap in snapshots.items()}

    def get_price(self, ticker: str) -> Optional[float]:
        """Synchronous single-ticker price resolution for non-async call sites.
        Delegates to the same PriceProvider pipeline as get_current_prices so the
        provider remains the single source of truth for execution prices."""
        if not ticker:
            return None
        provider = self._get_provider()
        snapshot = provider.get_price(ticker)
        return snapshot.price if snapshot else None

    def resolve_execution_price(self, ticker: str) -> Optional[float]:
        """Server-authoritative price used to EXECUTE a paper trade.

        Uses the same PriceProvider pipeline as /api/live-prices and the TP/SL
        engine (live tick -> forming 5m -> completed 5m -> daily close outside
        hours), including its freshness gates (30 s tick / 420 s derived). Returns
        None when no fresh authoritative price exists.

        Callers MUST reject the request on None. A client-supplied price must never
        be substituted: that is exactly what allowed arbitrary paper P&L before."""
        price = self.get_price(ticker)
        if price is None or price <= 0:
            return None
        return float(price)

    async def execute_limit_entry(self, db: Session, order: models.Order, execution_price: float):
        """Fill a resting LIMIT_ENTRY order if the live price has reached its limit.

        The fill itself is TradingService.fill_limit_order(): one transaction that
        locks the order row and re-checks it is still PENDING, so a second call (a
        repeated engine tick, another worker, a cancel that got there first) finds
        nothing to do and can never fill twice or refund twice."""
        try:
            if not TradingService.is_limit_marketable(order.position_type, order.trigger_price, execution_price):
                return

            order_id = order.id
            user_id = order.user_id
            ticker = order.ticker
            side = order.position_type
            qty = order.quantity
            limit_price = order.trigger_price

            result = TradingService.fill_limit_order(db, order_id, execution_price)
            if result.position is None:
                if not result.benign:
                    self._log_limit_skip(order_id, result.message)
                return
            self._limit_skip_logged.pop(order_id, None)

            position = result.position
            user = db.query(models.User).filter(models.User.user_id == user_id).first()
            new_balance = user.virtual_balance if user else None

            # The fill is committed. Tell the user FIRST, log after: whatever the log line does must not be able to
            # stop the notification (see _log).
            await user_ws_manager.send_personal_message({
                "type": "order_filled",
                "data": {
                    "ticker": ticker,
                    "order_type": TradingService.LIMIT_ENTRY,
                    "order_id": order_id,
                    "position_id": position.id,
                    "position_type": side,
                    "quantity": qty,
                    "limit_price": limit_price,
                    "execution_price": position.entry_price,
                    "new_balance": new_balance
                }
            }, user_id=user_id)
            _log(f"[Engine] LIMIT_ENTRY: order {order_id} filled -> position {position.id} "
                 f"({side} {qty} {ticker} @ Rs {position.entry_price:.2f}, limit Rs {limit_price:.2f})")

        except Exception as e:
            _log(f"[Engine] Error filling limit order {getattr(order, 'id', '?')}: {e}")
            db.rollback()

    def _log_limit_skip(self, order_id: int, message: str):
        """A limit order that is due but cannot fill (e.g. a SHORT whose gap-up cost
        exceeds the balance) is retried every cycle; say so once a minute, not every 2 s."""
        now = time.time()
        if now - self._limit_skip_logged.get(order_id, 0.0) >= 60:
            self._limit_skip_logged[order_id] = now
            _log(f"[Engine] LIMIT order {order_id} not filled: {message}")

    async def execute_order(self, db: Session, order: models.Order, execution_price: float):
        """Check if order should execute, then execute. Single locked transaction."""
        if order.order_type == TradingService.LIMIT_ENTRY:
            # A limit entry has no position to close; it is filled by execute_limit_entry().
            await self.execute_limit_entry(db, order, execution_price)
            return
        try:
            # Lock position row — prevents race with another execution
            position = db.query(models.Position).filter(
                models.Position.id == order.position_id,
                models.Position.status == "OPEN"
            ).with_for_update().first()

            if not position:
                print(f"[Engine] Position {order.position_id} not found or already closed")
                return

            # Check trigger condition within the locked transaction
            if position.position_type == "LONG":
                triggered = (
                    (order.order_type == "TP" and execution_price >= order.trigger_price) or
                    (order.order_type == "SL" and execution_price <= order.trigger_price)
                )
            else:  # SHORT
                triggered = (
                    (order.order_type == "TP" and execution_price <= order.trigger_price) or
                    (order.order_type == "SL" and execution_price >= order.trigger_price)
                )
            if not triggered:
                return

            # Determine close type
            close_type = "TP_EXECUTED" if order.order_type == "TP" else "SL_EXECUTED"

            # Mark order as executing first (prevents double-execution on crash+restart)
            old_status = order.status
            order.status = "EXECUTING"
            db.flush()

            # Use TradingService to close position (will commit)
            result_position, message = TradingService.close_position(
                db=db,
                user_id=position.user_id,
                position_id=position.id,
                closing_price=execution_price,
                close_type=close_type
            )

            if result_position:
                # Update the order that triggered this
                order.status = "EXECUTED"
                order.execution_price = execution_price
                order.executed_at = database.get_ist_now()
                db.commit()

                # Fetch updated balance
                user = db.query(models.User).filter(models.User.user_id == position.user_id).first()
                new_balance = user.virtual_balance

                print(f"[Engine] {close_type}: Position {position.id} ({position.ticker}) "
                      f"closed at ₹{execution_price:.2f}. P&L: ₹{result_position.realized_pnl:.2f}")

                # Broadcast event
                await user_ws_manager.send_personal_message({
                    "type": "order_filled",
                    "data": {
                        "ticker": position.ticker,
                        "order_type": order.order_type,
                        "execution_price": execution_price,
                        "pnl": result_position.realized_pnl,
                        "new_balance": new_balance
                    }
                }, user_id=position.user_id)
            else:
                print(f"[Engine] Failed to execute order {order.id}: {message}")
                order.status = old_status
                db.commit()

        except Exception as e:
            print(f"[Engine] Error executing order {order.id}: {e}")
            db.rollback()

    async def recover_stuck_orders(self):
        """Recover TP/SL orders stuck in EXECUTING status after a crash.

        A stuck order means the server crashed between marking the order
        EXECUTING and writing the final EXECUTED state.  We inspect the
        position:
          - Position CLOSED  → order execution completed before crash;
                               reconcile order to EXECUTED.
          - Position OPEN    → price still near trigger → retry execution;
                               otherwise reset to PENDING so the normal
                               check loop can re-evaluate it next cycle.
          - Position missing → orphaned order; reset to PENDING.
        """
        db = database.SessionLocal()
        try:
            self._reconcile_execution_subscriptions(db)
            stuck_orders = db.query(models.Order).filter(
                models.Order.status == "EXECUTING"
            ).all()
            if not stuck_orders:
                return

            print(f"[Engine] Recovering {len(stuck_orders)} stuck EXECUTING order(s)...")

            for order in stuck_orders:
                if order.order_type == TradingService.LIMIT_ENTRY:
                    # A limit entry is filled in ONE transaction (position, refund and the order's
                    # status commit together), so an EXECUTING row that survived a crash was never
                    # filled and its funds are still reserved: put it back in the queue. (If it
                    # does carry a position it was filled after all: just record that.)
                    if order.position_id is not None:
                        print(f"[Engine] Stuck limit order {order.id}: already filled, reconciling to EXECUTED")
                        order.status = "EXECUTED"
                        if order.executed_at is None:
                            order.executed_at = database.get_ist_now()
                    else:
                        print(f"[Engine] Stuck limit order {order.id}: not filled, resetting to PENDING")
                        order.status = "PENDING"
                    db.commit()
                    continue

                position = db.query(models.Position).filter(
                    models.Position.id == order.position_id
                ).first()

                if not position:
                    # Orphaned order — position row was deleted; mark as PENDING
                    # so the next check cycle can handle it cleanly.
                    print(f"[Engine] Stuck order {order.id}: position missing, resetting to PENDING")
                    order.status = "PENDING"
                    db.commit()
                    continue

                if position.status == "CLOSED":
                    # The position was successfully closed before the crash;
                    # just finalise the order status so the DB is consistent.
                    print(f"[Engine] Stuck order {order.id}: position already CLOSED, "
                          f"reconciling order to EXECUTED")
                    order.status = "EXECUTED"
                    if order.executed_at is None:
                        order.executed_at = database.get_ist_now()
                    db.commit()
                    continue

                # Position is still OPEN — the execution did NOT complete.
                # Try to re-execute if price is still near trigger, else reset.
                prices = await self.get_current_prices(db, [order.ticker])
                current_price = prices.get(order.ticker)
                if current_price is None:
                    print(f"[Engine] Stuck order {order.id}: no price available, resetting to PENDING")
                    order.status = "PENDING"
                    db.commit()
                    continue

                trigger_price = order.trigger_price
                if trigger_price and abs(current_price - trigger_price) / trigger_price <= 0.01:
                    print(f"[Engine] Stuck order {order.id}: retrying execution at ₹{current_price:.2f}")
                    await self.execute_order(db, order, current_price)
                else:
                    print(f"[Engine] Stuck order {order.id}: price ₹{current_price:.2f} moved away "
                          f"from trigger ₹{trigger_price:.2f}, resetting to PENDING")
                    order.status = "PENDING"
                    db.commit()

        except Exception as e:
            print(f"[Engine] Error recovering stuck orders: {e}")
            db.rollback()
        finally:
            db.close()


# Global instance
price_monitor = PriceMonitorService()


async def start_execution_engine():
    """Start the background execution engine"""
    await price_monitor.start()
