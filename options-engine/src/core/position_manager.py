"""
Manual Position Manager with Auto-Hedge.

Handles:
1. User manual position entry (max 5 active per user)
2. Real-time price updates via WebSocket (every 30 seconds)
3. P&L calculation (with proper paise-to-rupees conversion)
4. Stop loss & target auto-calculation
5. Auto-hedge suggestions (when P&L >= 30%)
6. Hedge execution (converts to spread for protection)

Database: PostgreSQL
- user_manual_positions table
- hedge_executions log table
"""

import asyncio
import logging
from datetime import datetime

# FIX #PF-1: Import standardized price formatter
from src.utils.price_formatter import convert_paise_to_rupees

# This would normally import from src.api.angelone_client
# For now, we define the interface
logger = logging.getLogger(__name__)

from src.core.async_event_loop_manager import get_async_loop_manager
from src.core.hedge_reasoner import get_hedge_reasoner


class PositionManager:
    """
    Manage user manual positions with auto-hedge suggestions.

    Lifecycle:
    1. add_position() → Create new position, subscribe to WebSocket
    2. _update_price_loop() → Background task, updates price every 30s
    3. When P&L >= 30% → _suggest_hedge() → Create spread suggestion
    4. execute_hedge() → Convert to bull put/bear call spread
    """

    def __init__(self, db_manager, smartapi_client=None):
        """
        Initialize position manager.

        Args:
            db_manager: DatabaseManager instance for PostgreSQL
            smartapi_client: SmartAPI client (for testing, can be None)
        """
        self.db = db_manager
        self.smartapi = smartapi_client
        self.websocket_subscriptions = {}  # {position_id: symbol}
        self.position_tasks = {}  # {position_id: asyncio.Task}
        self.async_loop_manager = get_async_loop_manager()  # Get persistent event loop
        self.price_cache = {}  # {symbol: {'price': X, 'timestamp': T}} - WebSocket price cache

        # Ensure user_manual_positions table exists
        try:
            self.db.initialize_user_manual_positions_table()
        except Exception as e:
            logger.warning(
                f"Could not initialize user_manual_positions table during PositionManager init: {e}"
            )

    # ═══════════════════════════════════════════════════════════════════
    # WEBSOCKET INTEGRATION: Real-time price updates
    # ═══════════════════════════════════════════════════════════════════

    def on_websocket_tick(self, tick_data: dict) -> None:
        """
        Called when WebSocket receives a price tick.
        Caches the price and triggers immediate P&L recalculation.

        Args:
            tick_data: {
                'symbol': 'NIFTY23000PE',
                'price_rupees': 260.5,  # Already scaled to rupees from DataWorker
                'timestamp': datetime,
                ...
            }
        """
        try:
            symbol = tick_data.get("symbol")
            price_rupees = tick_data.get("price_rupees", 0)

            if not symbol or price_rupees == 0:
                return

            # Price is already in rupees - no division needed!

            # Cache the price
            self.price_cache[symbol] = {
                "price": price_rupees,
                "timestamp": datetime.now(),
                "from_websocket": True,
            }

            logger.debug(f"WebSocket tick cached: {symbol} = ₹{price_rupees:.2f}")

            # Trigger immediate P&L recalculation for this symbol
            self.async_loop_manager.create_task(
                self._recalculate_pnl_for_symbol(symbol, price_rupees)
            )

        except Exception as e:
            logger.error(f"Error processing WebSocket tick: {e}")

    async def _recalculate_pnl_for_symbol(self, symbol: str, current_price: float) -> None:
        """
        Immediately recalculate P&L for all positions with this symbol.
        Called on EVERY WebSocket tick for instant P&L updates.

        Args:
            symbol: e.g., 'NIFTY23000PE'
            current_price: Price in RUPEES (already converted from paise)
        """
        try:
            # Query all active positions with this symbol
            positions = self.db.execute_query(
                """SELECT position_id, user_id, entry_price, lots, index_name,
                           hedge_trigger_pct, protection_level
                   FROM user_manual_positions
                   WHERE symbol = %s AND status = 'ACTIVE'
                   AND (hedge_executed IS NOT TRUE)""",
                (symbol,),
                fetch="all",
            )

            if not positions:
                return

            for pos in positions:
                position_id = pos.get("position_id")
                entry_price = float(pos.get("entry_price") or 0)
                position_lots = float(pos.get("lots") or 0)
                index_name = pos.get("index_name")
                hedge_trigger_pct = float(pos.get("hedge_trigger_pct") or 30)
                protection_level = float(pos.get("protection_level") or 100)

                lot_size = self._get_lot_size(index_name)

                # Calculate P&L in RUPEES
                pnl_rupees = (current_price - entry_price) * position_lots * lot_size

                # Calculate P&L percentage
                pnl_pct = (
                    ((current_price - entry_price) / entry_price * 100) if entry_price > 0 else 0
                )

                # Update database with new prices
                try:
                    self.db.execute_query(
                        """UPDATE user_manual_positions
                           SET current_price = %s, pnl = %s, pnl_pct = %s, last_updated = NOW()
                           WHERE position_id = %s""",
                        (current_price, pnl_rupees, pnl_pct, position_id),
                    )

                    logger.info(
                        f"⚡ INSTANT P&L UPDATE: {position_id} | Price: ₹{current_price:.1f} | "
                        f"P&L: ₹{pnl_rupees:.0f} ({pnl_pct:+.2f}%)"
                    )

                    # Check if hedge should trigger
                    if pnl_pct >= hedge_trigger_pct:
                        logger.warning(
                            f"🔔 HEDGE THRESHOLD HIT: {position_id} | "
                            f"P&L {pnl_pct:.2f}% >= {hedge_trigger_pct}% threshold"
                        )
                        await self._suggest_hedge(position_id, protection_level)

                except Exception as e:
                    logger.error(f"Error updating position {position_id}: {e}")

        except Exception as e:
            logger.error(f"Error recalculating P&L for {symbol}: {e}")

    # ═══════════════════════════════════════════════════════════════════
    # PUBLIC API: Add Position
    # ═══════════════════════════════════════════════════════════════════

    async def add_position(
        self,
        user_id: str,
        index_name: str,
        strike: int,
        option_type: str,
        entry_price: float,
        lots: int,
        hedge_trigger_pct: float = 30,
        protection_level: float = 100,
        hedge_cost_limit: float | None = None,
        hedge_strike_preference: str = "dynamic",
    ) -> dict:
        """
        Add new manual position with custom hedge settings.

        Args:
            user_id: User identifier
            index_name: 'NIFTY', 'BANKNIFTY', or 'FINNIFTY'
            strike: Strike price (int)
            option_type: 'PE' or 'CE'
            entry_price: Entry price in RUPEES (not paise!)
            lots: Number of lots (1-20)
            hedge_trigger_pct: Trigger hedge at X% profit (5-50%, default 30)
            protection_level: Protect X% of profits (25-100%, default 100)
            hedge_cost_limit: Optional max cost for hedge
            hedge_strike_preference: 'dynamic' (OTM) or 'atm' (default 'dynamic')

        Returns:
            {
                'position_id': str,
                'symbol': str,
                'current_price': float,
                'pnl': float,
                'pnl_pct': float,
                'stop_loss': float,
                'target': float,
                'hedge_trigger_pct': float,
                'protection_level': float,
                'status': 'ACTIVE'
            }

        Raises:
            ValueError: If max 5 positions already active
        """

        # ═══════════════════════════════════════════════════════
        # STEP 1: Validate Max 5 Active Positions
        # ═══════════════════════════════════════════════════════

        try:
            active_count = self.db.execute_query(
                "SELECT COUNT(*) AS count FROM user_manual_positions WHERE user_id = %s AND status = 'ACTIVE'",
                (user_id,),
                fetch="one",
            )

            # Extract the actual count value - handle dict/list/tuple
            count_value = active_count
            if isinstance(count_value, dict):
                count_value = count_value.get("count", 0)
            while isinstance(count_value, (list, tuple)):
                count_value = count_value[0] if count_value else 0

            # Convert to integer
            try:
                count_value = int(count_value) if count_value else 0
            except (ValueError, TypeError):
                count_value = 0

            if count_value >= 5:
                raise ValueError("Maximum 5 active positions allowed per user")

        except Exception as e:
            logger.error(f"Error checking active positions: {e}")
            raise

        # ═══════════════════════════════════════════════════════
        # STEP 2: Get Current Price from SmartAPI
        # ═══════════════════════════════════════════════════════

        symbol, token = self._build_symbol(index_name, strike, option_type)
        logger.info(f"✅ add_position(): symbol={symbol}, token={token}")

        current_price = await self._get_current_price(symbol, token)
        logger.info(f"✅ add_position(): current_price={current_price}")

        if current_price == 0:
            logger.warning(f"Could not fetch price for {symbol}, using entry price")
            current_price = entry_price

        # ═══════════════════════════════════════════════════════
        # STEP 3: Calculate P&L, SL, Target
        # ═══════════════════════════════════════════════════════

        lot_size = self._get_lot_size(index_name)

        pnl = (current_price - entry_price) * lots * lot_size
        pnl_pct = ((current_price - entry_price) / entry_price * 100) if entry_price > 0 else 0

        # Stop loss: 35% from entry (conservative)
        stop_loss = entry_price * 0.65

        # Target: +80% (aggressive but realistic for options)
        target = entry_price * 1.80

        # ═══════════════════════════════════════════════════════
        # STEP 4: Insert into Database
        # ═══════════════════════════════════════════════════════

        position_id = f"POS_{user_id}_{datetime.now().strftime('%Y%m%d%H%M%S')}"

        try:
            self.db.execute_query(
                """
                INSERT INTO user_manual_positions (
                    position_id, user_id, index_name, strike, option_type,
                    entry_price, lots, current_price, pnl, pnl_pct,
                    stop_loss, target, status, added_at, last_updated,
                    hedge_trigger_pct, protection_level, hedge_cost_limit, hedge_strike_preference
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW(), NOW(), %s, %s, %s, %s)
                """,
                (
                    position_id,
                    user_id,
                    index_name,
                    strike,
                    option_type,
                    entry_price,
                    lots,
                    current_price,
                    pnl,
                    pnl_pct,
                    stop_loss,
                    target,
                    "ACTIVE",
                    hedge_trigger_pct,
                    protection_level,
                    hedge_cost_limit,
                    hedge_strike_preference,
                ),
            )
        except Exception as e:
            logger.error(f"Error inserting position: {e}")
            raise

        # ═══════════════════════════════════════════════════════
        # STEP 5: Start Background Price Update Loop
        # ═══════════════════════════════════════════════════════

        try:
            # Create coroutine for the price update loop
            coro = self._update_price_loop(position_id, symbol, token, index_name, lots)

            # Register with persistent event loop (NOT creating a new loop)
            task_id = f"POLL_{position_id}"
            future = self.async_loop_manager.create_task(
                coro, task_id=task_id, position_id=position_id
            )
            self.position_tasks[position_id] = future
            logger.info(
                f"✅ Price polling started for {position_id}: {index_name} {strike} {option_type} @ ₹{entry_price}"
            )
        except Exception as e:
            logger.error(f"❌ Failed to start price polling for {position_id}: {e}")
            import traceback

            logger.error(traceback.format_exc())
            # Position is added to DB but polling failed - still return success
            # User can manually trigger hedge suggestion if needed

        # ═══════════════════════════════════════════════════════
        # RETURN RESULT
        # ═══════════════════════════════════════════════════════

        # FIX #PF-3: Keep full precision for P&L calculations
        return {
            "position_id": position_id,
            "symbol": symbol,
            "current_price": round(current_price, 2),  # Keep 2 decimals for accuracy
            "pnl": round(pnl, 2),  # FIX #PF-3: Changed from round(pnl, 0) to .2f
            "pnl_int": round(pnl, 0),  # For simple display if needed
            "pnl_pct": round(pnl_pct, 2),
            "stop_loss": round(stop_loss, 2),
            "target": round(target, 2),
            "hedge_trigger_pct": hedge_trigger_pct,
            "protection_level": protection_level,
            "hedge_cost_limit": hedge_cost_limit,
            "status": "ACTIVE",
        }

    # ═══════════════════════════════════════════════════════════════════
    # PUBLIC API: Get Positions
    # ═══════════════════════════════════════════════════════════════════

    def get_positions(self, user_id: str, status: str = "ACTIVE") -> list[dict]:
        """
        Get all positions for a user.

        Args:
            user_id: User ID
            status: 'ACTIVE', 'HEDGED', 'CLOSED', 'ACTIVE_HEDGED', or 'ALL'

        Returns:
            List of position dicts
        """

        if status == "ALL":
            query = "SELECT * FROM user_manual_positions WHERE user_id = %s ORDER BY added_at DESC"
            params = (user_id,)
        elif status == "ACTIVE_HEDGED":
            # Default: Show ACTIVE and HEDGED positions only (hide CLOSED)
            query = "SELECT * FROM user_manual_positions WHERE user_id = %s AND status IN ('ACTIVE', 'HEDGED') ORDER BY added_at DESC"
            params = (user_id,)
        else:
            query = "SELECT * FROM user_manual_positions WHERE user_id = %s AND status = %s ORDER BY added_at DESC"
            params = (user_id, status)

        try:
            positions = self.db.execute_query(query, params, fetch="all")
            if not positions:
                return []

            # Convert Decimal fields to float for JSON serialization
            result = []
            for p in positions:
                pos_dict = dict(p)
                # Convert all numeric fields from Decimal to float
                numeric_fields = [
                    "entry_price",
                    "current_price",
                    "pnl",
                    "pnl_pct",
                    "stop_loss",
                    "target",
                    "strike",
                    "hedge_trigger_pct",
                    "protection_level",
                    "hedge_cost_limit",
                    "hedge_strike",
                    "hedge_price",
                    "locked_profit",
                    "max_additional_gain",
                    "spread_breakeven",
                    "actual_protection_pct",
                ]
                for field in numeric_fields:
                    if field in pos_dict and pos_dict[field] is not None:
                        try:
                            pos_dict[field] = float(pos_dict[field])
                        except (ValueError, TypeError):
                            pass
                result.append(pos_dict)
            return result
        except Exception as e:
            logger.error(f"Error getting positions: {e}")
            return []

    # ═══════════════════════════════════════════════════════════════════
    # PRIVATE: Background Price Update Loop
    # ═══════════════════════════════════════════════════════════════════

    async def _update_price_loop(
        self, position_id: str, symbol: str, token: str | None, index_name: str, lots: int
    ):
        """
        Background task: Update price every 30 seconds.
        Check for hedge triggers.

        Args:
            position_id: Position ID
            symbol: Trading symbol (e.g., 'NIFTY30MAR2623000PE')
            token: Numeric token ID for API calls
            index_name: 'NIFTY', 'BANKNIFTY', etc.
            lots: Number of lots
        """

        logger.info(
            f"🚀 Price polling loop STARTED for {position_id}: symbol={symbol}, token={token}"
        )
        lot_size = self._get_lot_size(index_name)

        while True:
            try:
                logger.debug(f"🔄 Polling iteration for {position_id}")
                # Get current price with 3-tier fallback
                current_price = await self._get_current_price(symbol, token)
                logger.debug(f"🔄 Polling result: price={current_price}")

                # If price is 0, we have no data - wait and retry
                if current_price == 0:
                    logger.warning(f"⚠️ No price available for {symbol}, retrying in 30 seconds")
                    await asyncio.sleep(30)
                    continue

                # Get position from DB
                position = self.db.execute_query(
                    "SELECT entry_price, lots, index_name, pnl_pct, hedge_trigger_pct, protection_level FROM user_manual_positions WHERE position_id = %s",
                    (position_id,),
                    fetch="one",
                )

                if not position:
                    logger.warning(f"Price loop: position {position_id} missing, stopping polling")
                    break  # Position deleted or closed

                def _val(rec, key, idx, default=None):
                    if isinstance(rec, dict):
                        return rec.get(key, default)
                    try:
                        return rec[idx]
                    except Exception:
                        return default

                entry_price = float(_val(position, "entry_price", 0, 0) or 0)
                position_lots = float(_val(position, "lots", 1, 0) or 0)
                hedge_trigger_pct = float(_val(position, "hedge_trigger_pct", 4, 30) or 30)
                protection_level = float(_val(position, "protection_level", 5, 100) or 100)

                logger.debug(
                    f"Price loop inputs: entry={entry_price}, lots={position_lots}, "
                    f"hedge_trigger={hedge_trigger_pct}, protection={protection_level}, lot_size={lot_size}"
                )

                # Calculate P&L
                pnl = (current_price - entry_price) * position_lots * lot_size
                pnl_pct = (
                    ((current_price - entry_price) / entry_price * 100) if entry_price > 0 else 0
                )

                # Update database
                self.db.execute_query(
                    """
                    UPDATE user_manual_positions
                    SET current_price = %s, pnl = %s, pnl_pct = %s, last_updated = NOW()
                    WHERE position_id = %s
                    """,
                    (current_price, pnl, pnl_pct, position_id),
                )

                logger.info(
                    f"Price loop update: {position_id} | Price: ₹{current_price:.1f} | "
                    f"P&L: ₹{pnl:.0f} ({pnl_pct:+.2f}%)"
                )

                # Check if hedge should be suggested (use custom trigger percentage)
                if pnl_pct >= hedge_trigger_pct:
                    logger.warning(
                        f"🔔 Price loop: Hedge threshold hit for {position_id} "
                        f"({pnl_pct:.2f}% >= {hedge_trigger_pct}%)"
                    )
                    try:
                        await self._suggest_hedge(position_id, protection_level)
                    except Exception as hedge_err:
                        logger.error(
                            f"❌ Error suggesting hedge for {position_id}: {hedge_err}",
                            exc_info=True,
                        )

            except Exception as e:
                logger.error(f"Error in price loop for {position_id}: {e}")

            # Wait 30 seconds
            await asyncio.sleep(30)

    # ═══════════════════════════════════════════════════════════════════
    # PRIVATE: Auto-Hedge Suggestion
    # ═══════════════════════════════════════════════════════════════════

    async def _suggest_hedge(self, position_id: str, protection_level: float = 100):
        """
        Suggest hedge when position P&L reaches trigger threshold.
        Uses protection_level to calculate locked profit percentage.

        Args:
            position_id: Position identifier
            protection_level: Percentage of profit to protect (25-100, default 100)
        """

        # Get position
        position = self.db.execute_query(
            """
            SELECT user_id, strike, option_type, entry_price, lots, current_price,
                   pnl_pct, hedge_suggested, index_name, status, pnl
            FROM user_manual_positions
            WHERE position_id = %s
            """,
            (position_id,),
            fetch="one",
        )

        if not position or position.get("status") != "ACTIVE":  # Not active
            return

        position.get("user_id")
        strike = float(position.get("strike") or 0)
        option_type = position.get("option_type")
        entry_price = float(position.get("entry_price") or 0)
        lots = float(position.get("lots") or 0)
        current_price = float(position.get("current_price") or 0)
        pnl_pct = float(position.get("pnl_pct") or 0)
        hedge_suggested = bool(position.get("hedge_suggested"))
        index_name = position.get("index_name")
        pnl = float(position.get("pnl") or 0)
        protection_level = float(protection_level)  # Convert Decimal to float

        # ★ FIX: Allow re-calculation if protection level changes significantly
        # Get stored protection level to check if it changed
        stored_protection = self.db.execute_query(
            """
            SELECT protection_level FROM user_manual_positions WHERE position_id = %s
            """,
            (position_id,),
            fetch="one",
        )

        if hedge_suggested and stored_protection:
            stored_prot_val = float(stored_protection.get("protection_level") or protection_level)
            protection_diff = abs(stored_prot_val - protection_level)

            # Only skip if protection level changed by less than 5% (to avoid minor fluctuations)
            if protection_diff < 5:
                logger.info(
                    f"Hedge already suggested with similar protection level ({stored_prot_val}% → {protection_level}%), skipping"
                )
                return
            else:
                logger.info(
                    f"Protection level changed significantly: {stored_prot_val}% → {protection_level}% (Δ{protection_diff}%), recalculating hedge"
                )

        logger.info(
            f"Suggesting hedge for {position_id} (P&L: +{pnl_pct:.1f}%, Protection: {protection_level}%)"
        )

        # ★ FIX: Dynamic hedge strike based on protection level
        # Only use valid exchange strike intervals: 50/100/150 for NIFTY/FINNIFTY, 100/200/300 for BANKNIFTY
        # Higher protection → Wider spread → Farther hedge strike → More locked profit
        # Lower protection → Tighter spread → Closer hedge strike → Less locked profit, more upside room

        # Determine valid strike intervals based on index
        if index_name in ["NIFTY", "FINNIFTY"]:
            strike_interval = 50
            if protection_level >= 80:
                num_strikes = 3  # 150 pts away (wide spread, locks ~80-90%)
            elif protection_level >= 40:
                num_strikes = 2  # 100 pts away (medium spread, locks ~50-70%)
            else:
                num_strikes = 1  # 50 pts away (tight spread, locks ~20-40%)

        elif index_name == "BANKNIFTY":
            strike_interval = 100
            if protection_level >= 80:
                num_strikes = 3  # 300 pts away (wide spread, locks ~80-90%)
            elif protection_level >= 40:
                num_strikes = 2  # 200 pts away (medium spread, locks ~50-70%)
            else:
                num_strikes = 1  # 100 pts away (tight spread, locks ~20-40%)
        else:
            # Default to NIFTY intervals if unknown index
            strike_interval = 50
            num_strikes = 2

        strike_distance = strike_interval * num_strikes

        # Calculate hedge strike (must be valid exchange strike!)
        if option_type == "PE":
            # PE: Sell strike BELOW current position
            hedge_strike = strike - strike_distance
        else:  # CE
            # CE: Sell strike ABOVE current position
            hedge_strike = strike + strike_distance

        # Round to nearest valid strike (safety check)
        hedge_strike = round(hedge_strike / strike_interval) * strike_interval

        # Get hedge price
        hedge_symbol, hedge_token = self._build_symbol(index_name, hedge_strike, option_type)
        hedge_price = await self._get_current_price(hedge_symbol, hedge_token)

        if hedge_price == 0:
            logger.warning(f"Could not fetch hedge price for {hedge_symbol}")
            return

        # Calculate locked profit and actual protection percentage
        lot_size = self._get_lot_size(index_name)
        total_lots = float(lots)  # Always hedge ALL lots (no partial hedging)

        # Calculate net credit from spread
        net_credit = current_price - hedge_price

        # Locked profit = net credit received from spread
        locked_profit = net_credit * total_lots * lot_size

        # Max additional gain from spread width
        spread_width = abs(strike - hedge_strike)
        max_additional = (spread_width - net_credit) * total_lots * lot_size

        # Calculate actual protection percentage achieved
        actual_protection_pct = (locked_profit / pnl) * 100 if pnl > 0 else 0

        # Calculate spread breakeven
        spread_breakeven = hedge_strike if option_type == "PE" else strike

        # ★ GENERATE HEDGE REASONING (With all lots and actual metrics)
        reasoner = get_hedge_reasoner()
        hedge_reasoning = reasoner.generate_reasoning(
            current_price=current_price,
            entry_price=entry_price,
            strike=int(strike),
            hedge_strike=hedge_strike,
            hedge_price=hedge_price,
            option_type=option_type,
            locked_profit=locked_profit,
            max_additional=max_additional,
            spread_breakeven=spread_breakeven,
            protection_level=float(protection_level),
        )

        # ★ FIX: Update database with ALL metrics (including actual_protection_pct and hedge_quantity)
        self.db.execute_query(
            """
            UPDATE user_manual_positions
            SET hedge_suggested = TRUE,
                hedge_strike = %s,
                hedge_price = %s,
                hedge_quantity = %s,
                hedge_reasoning = %s,
                locked_profit = %s,
                max_additional_gain = %s,
                spread_breakeven = %s,
                protection_level = %s,
                actual_protection_pct = %s,
                last_updated = NOW()
            WHERE position_id = %s
            """,
            (
                hedge_strike,
                hedge_price,
                total_lots,
                hedge_reasoning,
                locked_profit,
                max_additional,
                spread_breakeven,
                protection_level,
                actual_protection_pct,
                position_id,
            ),
        )

        logger.info(
            f"Hedge suggested: Sell {hedge_strike} {option_type} @ ₹{hedge_price:.1f} × {int(total_lots)} lots "
            f"(Locked: ₹{int(locked_profit)}, Max gain: ₹{int(max_additional)}, Protection: {actual_protection_pct:.1f}%)"
        )

    # ═══════════════════════════════════════════════════════════════════
    # PUBLIC API: Execute Hedge
    # ═══════════════════════════════════════════════════════════════════

    async def execute_hedge(
        self, position_id: str, requesting_user_id: str | None = None,
        hedge_price_override: float | None = None
    ) -> dict:
        """
        Execute hedge (sell protective strike).
        Converts single position to spread.
        Populates ALL tracking fields including hedged_at, hedge_position_id, hedge_type.
        """

        # Get position with hedge reasoning
        if requesting_user_id:
            position = self.db.execute_query(
                """
                SELECT user_id, strike, option_type, entry_price, lots, current_price,
                       hedge_strike, hedge_price, index_name, hedge_reasoning, protection_level
                FROM user_manual_positions
                WHERE position_id = %s AND user_id = %s
                """,
                (position_id, requesting_user_id),
                fetch="one",
            )
        else:
            position = self.db.execute_query(
                """
                SELECT user_id, strike, option_type, entry_price, lots, current_price,
                       hedge_strike, hedge_price, index_name, hedge_reasoning, protection_level
                FROM user_manual_positions
                WHERE position_id = %s
                """,
                (position_id,),
                fetch="one",
            )

        if not position:
            raise ValueError(f"Position {position_id} not found")

        user_id = position.get("user_id")
        strike = float(position.get("strike") or 0)
        option_type = position.get("option_type")
        entry_price = float(position.get("entry_price") or 0)
        lots = float(position.get("lots") or 0)
        current_price = float(position.get("current_price") or 0)
        hedge_strike = position.get("hedge_strike")
        hedge_price = position.get("hedge_price")
        index_name = position.get("index_name")
        existing_reasoning = position.get("hedge_reasoning")
        protection_level = float(position.get("protection_level") or 100)

        # Validate that hedge was suggested first
        if not hedge_strike:
            logger.warning(f"Hedge not yet suggested for {position_id}")
            raise ValueError(
                "Hedge not suggested yet - wait for position to reach trigger threshold"
            )

        if hedge_price is None:
            logger.error(
                f"hedge_price is NULL for {position_id} despite hedge_strike={hedge_strike}"
            )
            raise ValueError("Hedge price not calculated - data corruption detected")

        # Use override price if provided, otherwise use stored price
        actual_hedge_price = (
            float(hedge_price_override)
            if hedge_price_override is not None
            else float(hedge_price or 0)
        )

        if actual_hedge_price <= 0:
            logger.error(f"Invalid hedge_price for {position_id}: {actual_hedge_price}")
            raise ValueError(f"Invalid hedge price: {actual_hedge_price}")

        logger.info(
            f"Executing hedge for {position_id}: "
            f"strike={strike}, hedge_strike={hedge_strike}, "
            f"entry_price={entry_price}, current_price={current_price}, "
            f"actual_hedge_price={actual_hedge_price}"
        )

        # Calculate spread details
        lot_size = self._get_lot_size(index_name)

        # Fix locked profit calculation (use proper formula)
        # Locked profit = net credit from spread * lot_size
        net_credit = actual_hedge_price - entry_price
        locked_profit = net_credit * lots * lot_size if net_credit > 0 else 0

        # Max additional gain = spread width potential
        spread_width = abs(strike - hedge_strike)
        max_additional = (spread_width - (current_price - actual_hedge_price)) * lots * lot_size
        spread_breakeven = hedge_strike if option_type == "PE" else strike

        # ★ CREATE HEDGE POSITION ID (NEW) - Short format to fit varchar(50)
        hedge_position_id = f"HX_{datetime.now().strftime('%Y%m%d%H%M%S')}"

        # ★ GENERATE/UPDATE HEDGE REASONING (if not exists or price changed)
        if not existing_reasoning or hedge_price_override:
            reasoner = get_hedge_reasoner()
            hedge_reasoning = reasoner.generate_reasoning(
                current_price=current_price,
                entry_price=entry_price,
                strike=int(strike),
                hedge_strike=int(hedge_strike),
                hedge_price=actual_hedge_price,
                option_type=option_type,
                locked_profit=locked_profit,
                max_additional=max_additional,
                spread_breakeven=spread_breakeven,
                protection_level=protection_level,
            )
        else:
            hedge_reasoning = existing_reasoning

        # ★ UPDATE DATABASE WITH ALL FIELDS (NEW)
        self.db.execute_query(
            """
            UPDATE user_manual_positions
            SET hedge_executed = TRUE,
                hedge_executed_at = NOW(),
                hedged_at = NOW(),
                hedge_position_id = %s,
                hedge_type = %s,
                is_spread = TRUE,
                status = 'HEDGED',
                locked_profit = %s,
                max_additional_gain = %s,
                spread_breakeven = %s,
                hedge_reasoning = %s,
                last_updated = NOW()
            WHERE position_id = %s
            """,
            (
                hedge_position_id,
                f"SPREAD_{option_type}",
                locked_profit,
                max_additional,
                spread_breakeven,
                hedge_reasoning,
                position_id,
            ),
        )

        # Log execution with hedge type
        self.db.execute_query(
            """
            INSERT INTO hedge_executions (
                execution_id, position_id, user_id, hedge_strike,
                hedge_type, locked_profit, hedge_cost,
                executed_at, execution_status
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, NOW(), %s)
            """,
            (
                hedge_position_id,
                position_id,
                user_id,
                hedge_strike,
                f"SPREAD_{option_type}",
                locked_profit,
                actual_hedge_price,
                "SUCCESS",
            ),
        )

        logger.info(
            f"✅ Hedge executed for {position_id}: Spread created "
            f"(Locked: ₹{int(locked_profit)}, Hedge ID: {hedge_position_id})"
        )

        # ★ RETURN COMPLETE RESULT WITH REASONING (NEW)
        return {
            "success": True,
            "message": "Hedge executed successfully",
            "locked_profit": int(locked_profit),
            "max_additional_gain": int(max_additional),
            "spread_breakeven": spread_breakeven,
            "hedge_position_id": hedge_position_id,
            "hedge_type": f"SPREAD_{option_type}",
            "hedge_reasoning": hedge_reasoning,
            "hedged_at": datetime.now().isoformat(),
        }

    def update_position(self, position_id: str, updates: dict, requesting_user_id: str | None = None) -> dict:
        """
        Update position hedge settings.

        Args:
            position_id: Position ID to update
            updates: Dict with fields to update:
                - hedge_trigger_pct: 5-50
                - protection_level: 25-100
                - hedge_cost_limit: >= 0
                - hedge_strike_preference: 'dynamic'|'atm'
            requesting_user_id: If set, only update if position belongs to this user

        Returns:
            Dict with updated fields
        """

        allowed_fields = [
            "hedge_trigger_pct",
            "protection_level",
            "hedge_cost_limit",
            "hedge_strike_preference",
        ]

        # Filter to only allowed fields
        update_dict = {k: v for k, v in updates.items() if k in allowed_fields}

        if not update_dict:
            raise ValueError("No valid fields to update")

        # Build SET clause
        set_clause = ", ".join([f"{k} = %s" for k in update_dict.keys()])
        values = list(update_dict.values())
        values.append(position_id)
        if requesting_user_id:
            values.append(requesting_user_id)

        query = f"""
            UPDATE user_manual_positions
            SET {set_clause}, last_updated = NOW()
            WHERE position_id = %s
        """
        if requesting_user_id:
            query += " AND user_id = %s"

        rowcount = self.db.execute_query(query, tuple(values), rowcount=True)
        if rowcount == 0:
            raise ValueError(f"Position {position_id} not found")

        logger.info(f"Position {position_id} updated: {update_dict}")

        return update_dict

    # ═══════════════════════════════════════════════════════════════════
    # PRIVATE HELPERS
    # ═══════════════════════════════════════════════════════════════════

    def _build_symbol(
        self, index_name: str, strike: int, option_type: str
    ) -> tuple[str, str | None]:
        """
        Build SmartAPI symbol using ScripMaster for accurate trading symbol and token.

        Args:
            index_name: 'NIFTY', 'BANKNIFTY', 'FINNIFTY'
            strike: Strike price
            option_type: 'CE' or 'PE'

        Returns:
            Tuple of (trading_symbol, token) - e.g., ('NIFTY30MAR2623000PE', '12345')
        """
        logger.info(f"🔍 Building symbol for: {index_name} {strike} {option_type}")

        # If SmartAPI client is available, use ScripMaster to get actual trading symbol AND token
        if self.smartapi and hasattr(self.smartapi, "get_active_expiries"):
            try:
                logger.debug("Using ScripMaster for symbol resolution")

                # Get nearest (current) expiry
                expiries = self.smartapi.get_active_expiries(index_name)

                if expiries and len(expiries) > 0:
                    nearest_expiry = expiries[0]  # First one is nearest
                    logger.debug(f"Nearest expiry: {nearest_expiry}")

                    # Get token and symbol from ScripMaster
                    if hasattr(self.smartapi, "scrip_master") and self.smartapi.scrip_master:
                        # Look up the contract in scrip master
                        try:
                            df = self.smartapi.scrip_master.df
                            if df is not None and not df.empty:
                                logger.debug(f"ScripMaster has {len(df)} contracts")

                                # Filter for the option contract
                                mask = (
                                    (df["name"] == index_name)
                                    & (df["strike"] == float(strike))
                                    & (df["expiry"] == nearest_expiry)
                                )
                                matches = df[mask]
                                logger.debug(
                                    f"Found {len(matches)} matches for {index_name} {strike} {nearest_expiry}"
                                )

                                # Find the one matching option type (PE/CE)
                                final = matches[matches["symbol"].str.endswith(option_type)]
                                logger.debug(
                                    f"After filtering by {option_type}: {len(final)} matches"
                                )

                                if not final.empty:
                                    row = final.iloc[0]
                                    trading_symbol = row["symbol"]
                                    token = str(row["token"])
                                    logger.info(
                                        f"📍 Resolved trading symbol: {trading_symbol} (token: {token}, expiry: {nearest_expiry})"
                                    )
                                    return trading_symbol, token
                                else:
                                    logger.warning(
                                        f"No matches found after filtering by option_type={option_type}"
                                    )
                            else:
                                logger.warning("ScripMaster DataFrame is empty or None")

                        except Exception as e:
                            logger.error(f"ScripMaster lookup failed: {e}")
                            import traceback

                            logger.error(traceback.format_exc())
                    else:
                        logger.warning("scrip_master not available in smartapi client")
                else:
                    logger.warning(f"No expiries found for {index_name}")

            except Exception as e:
                logger.error(f"Could not get expiry from SmartAPI: {e}")
                import traceback

                logger.error(traceback.format_exc())
        else:
            logger.warning(
                f"SmartAPI client not available or missing get_active_expiries: smartapi={self.smartapi}, has_method={hasattr(self.smartapi, 'get_active_expiries') if self.smartapi else False}"
            )

        # FALLBACK: Use simple format (for testing or when SmartAPI not available)
        # This won't work for live trading but prevents crashes
        symbol = f"{index_name}{strike}{option_type}"
        logger.warning(f"⚠️ Using fallback symbol format: {symbol} (may not work for live trading)")
        return symbol, None

    def _get_lot_size(self, index_name: str) -> int:
        """Get lot size for index (single platform-wide definition)."""
        from src.utils.lot_sizes import get_lot_size

        return get_lot_size(index_name)

    async def _get_current_price(self, symbol: str, token: str | None = None) -> float:
        """
        Get current price with 3-tier fallback system:
        Tier 1: WebSocket cached prices (REAL-TIME)
        Tier 2: SmartAPI ltpData() (RELIABLE)
        Tier 3: Old cached price (BETTER THAN NOTHING)

        Args:
            symbol: Trading symbol (e.g., 'NIFTY30MAR2623000PE')
            token: Numeric token ID from ScripMaster (required for Angel One API)

        Returns:
            Price in rupees (never returns 0)
        """

        logger.info(f"🔍 _get_current_price() called: symbol={symbol}, token={token}")

        # TIER 1: Check WebSocket cache (most recent, real-time)
        if symbol in self.price_cache:
            cached = self.price_cache[symbol]
            cache_age = (datetime.now() - cached["timestamp"]).total_seconds()

            if cache_age < 60:  # Cache valid if < 1 minute old
                logger.debug(
                    f"Using WebSocket cached price for {symbol}: ₹{cached['price']:.1f} ({cache_age:.0f}s old)"
                )
                return cached["price"]

        # TIER 2: Try SmartAPI
        if self.smartapi:
            try:
                # Handle both AngelOneClient wrapper and raw SmartAPI
                smart_api_obj = (
                    self.smartapi.smart_api
                    if hasattr(self.smartapi, "smart_api")
                    else self.smartapi
                )

                # Use token if available, otherwise fallback to symbol (won't work for Angel One but prevents crash)
                symboltoken = token if token else symbol

                logger.info(f"🔍 API Call: exchange=NFO, symbol={symbol}, token={symboltoken}")
                quote = smart_api_obj.ltpData("NFO", symbol, str(symboltoken))
                logger.debug("API Response status: %s", quote.get("status") if quote else "None")

                status = quote.get("status") if quote else None
                status_ok = status is True or str(status).lower() == "success"
                if quote and status_ok and "data" in quote:
                    ltp_value = quote["data"].get("ltp", 0)
                    if ltp_value > 0:
                        # SMART CONVERSION: Determine if ltp is in paise or rupees
                        # For options:
                        #   - If ltp > 50000, likely in paise (e.g., 26000 paise = ₹260)
                        #   - If ltp < 50000, likely already in rupees (e.g., 260 rupees)
                        #
                        # For index futures/options with NIFTY/BankNifty:
                        #   - Large values (> 500000) are definitely paise
                        #
                        # For options on NFO exchange, typical range is 100-10000 rupees
                        # If the raw value is < 10000 and > 50, assume it's already rupees
                        # If raw value is >= 50000, divide by 100

                        # FIX #PF-1: Use standardized conversion
                        ltp_rupees = convert_paise_to_rupees(ltp_value)

                        logger.debug(
                            f"Fetched from SmartAPI: {symbol} = ₹{ltp_rupees:.2f} (raw={ltp_value})"
                        )

                        # Cache it for next time
                        self.price_cache[symbol] = {
                            "price": ltp_rupees,
                            "timestamp": datetime.now(),
                            "from_websocket": False,
                        }
                        return ltp_rupees
                else:
                    logger.error(f"❌ API returned unsuccessful response: {quote}")

            except Exception as e:
                logger.error(
                    f"SmartAPI fetch EXCEPTION for {symbol} (token={token}): {e}", exc_info=True
                )

        # TIER 3: Use old cached price (even if stale)
        if symbol in self.price_cache:
            cached = self.price_cache[symbol]
            cache_age = (datetime.now() - cached["timestamp"]).total_seconds()
            logger.warning(
                f"Using STALE cached price for {symbol} ({cache_age:.0f}s old): ₹{cached['price']:.1f}"
            )
            return cached["price"]

        # FALLBACK: No price available
        logger.error(f"❌ NO PRICE AVAILABLE for {symbol} - all sources failed")
        return 0

    def close_position(self, position_id: str, requesting_user_id: str | None = None):
        """Close a position, optionally scoped to a specific user"""

        try:
            if requesting_user_id:
                rowcount = self.db.execute_query(
                    """
                    UPDATE user_manual_positions
                    SET status = 'CLOSED', last_updated = NOW()
                    WHERE position_id = %s AND user_id = %s
                    """,
                    (position_id, requesting_user_id),
                    rowcount=True,
                )
            else:
                rowcount = self.db.execute_query(
                    """
                    UPDATE user_manual_positions
                    SET status = 'CLOSED', last_updated = NOW()
                    WHERE position_id = %s
                    """,
                    (position_id,),
                    rowcount=True,
                )

            if rowcount == 0:
                raise ValueError(f"Position {position_id} not found")

            # Cancel background task
            if position_id in self.position_tasks:
                self.position_tasks[position_id].cancel()
                del self.position_tasks[position_id]

            logger.info(f"Position {position_id} closed")

        except ValueError:
            raise
        except Exception as e:
            logger.error(f"Error closing position: {e}")
