"""
Paper Trading Auto-Execution Engine — v3.0

Singleton accessed via get_paper_engine().

Responsibilities:
  1. on_signal_received(symbol, result) — called from signal_engine.py after
     each signal cycle; forks to all users with auto_execute_enabled = TRUE.
  2. monitoring_tick() — APScheduler 30-second interval job; fills pending
     manual limit orders, trails SL upward, exits positions on TP/SL/EOD.

Safety layers per user (all configurable in paper_auto_config):
  Gate 1  – min_signal_score            skip weak signals (default 95)
  Gate 2  – max_concurrent_orders       cap open positions
  Gate 3  – exact strike lock           block duplicates at same strike
  Gate 3B – per-strike close cooldown   prevent rapid re-entry on same strike
  Gate 4  – max_daily_loss_pct          freeze if today's realised loss hit
  Gate 4B – max_drawdown_pct            freeze if drawdown from peak balance hit
  Gate 5  – post-SL safety             after SL_HIT require higher score
  Gate 6  – min R:R filter              skip trades with R:R < min_rr_ratio
  Gate 7  – market open gate           no new entries before 9:20 AM IST
  Gate 8  – no new entries after 3PM   strict 15:00 IST cutoff
  Gate 9  – max consecutive losses      pause after N consecutive SL hits
  Gate 10 – max single trade loss       skip if potential loss > Z% of capital
  Gate 12 – trend exhaustion freeze     block re-entry in same (symbol, signal_direction)
                                         after a TREND_EXHAUSTION_EXIT for 30 minutes AND
                                         while ADX still > 45 (whichever lasts longer)
                                         (exhaustion_exit_enabled, default True)

2026-07-14: removed the ITM_DELTA_EXIT unconditional force-close (was: any
position with dte<=2 and abs(delta)>0.8 got closed immediately, regardless of
P&L). Live data on an expiry day showed it firing 43 times, cutting every one
of its 12 winning trades at just 2-24% of the way to target -- while adding no
real extra protection: the position's own SL already bounds the max rupee
loss in premium terms regardless of delta, and EXPIRY_DAY_AUTO_CLOSE (2:30 PM)
already unconditionally closes anything still open on expiry day. User
decision: remove entirely rather than make it profit-aware, since the SL +
2:30 PM cutoff already cover what it was protecting against.

TP/SL priority (per order):
  1. exit_strategy.targets[0].price  — FIRST target from signal analytics (strictly)
  2. exit_strategy.invalidity_level  — option-premium SL
  3. trade_structure (SMC + OI computed by signal engine)
  4. User config fallback: default_tp_pct / default_sl_pct %
  R:R comes from exit_strategy.rr_ratio (no recalculation)

Multi-TP:   tp2_price / tp3_price stored for reference; active TP = tp1 (targets[0])
Breakeven+trail SL (capital-based, upward-only):
  Triggers when LTP ≥ entry × (1 + breakeven_sl_trigger_pct/100) — profit % of entry price.
  trigger_distance = breakeven_sl_trigger_pct% × entry_price (NOT % of TP distance).
  After trigger: SL = max(entry, ltp − trigger_distance) — fixed-distance trail.
  Example entry=100 trigger=5%: fires at 105 (5% profit on entry), trails at ltp−5.
Optional % trail: trailing_sl_enabled / trailing_sl_trigger_pct / trailing_sl_distance_pct
  Trail distance = trailing_sl_distance_pct% × entry_price (fixed pts, not % of LTP).
HOLD handling:
  • HOLD + open position ≥ hold_exit_profit_pct% towards TP → close now
  • HOLD persists > hold_exit_minutes → close ALL symbol positions
Flip detection: only BUY_CE ↔ BUY_PE counts; HOLD → PE does NOT close CE positions
               Flip allowed only if new signal_score ≥ flip_score_threshold (95)

EOD behaviour:
  • 3:00 PM — no new entries accepted
  • 3:00–3:14 PM — exit if ≥50% of TP range already captured
  • 3:15 PM — Friday EOD: close all positions
  • 3:20 PM — standard EOD square-off
  • 2:30 PM expiry day — auto-close expiring contracts

Exit reasons: TARGET_HIT | SL_HIT | BREAKEVEN_HIT (SL hit while sl >= fill_price —
              i.e. the stop had genuinely been moved to/above entry, not merely
              whether trailing_active was ever set; see 2026-07-10 fix) |
              EOD_SQUARE_OFF | FRIDAY_EOD | EXPIRY_DAY_AUTO_CLOSE |
              PRE_EOD_TP_PROGRESS | SIGNAL_FLIP | HOLD_PROFIT_EXIT | HOLD_TIMEOUT |
              TREND_EXHAUSTION_EXIT (ADX > 45, unconditional — see Gate 12 /
              _maybe_exit_on_trend_exhaustion, 2026-07-13) |
              MANUAL_CLOSE | CANCELLED | EXPIRED (pending > 30 min) | USER_DISABLED
"""

import json
import logging
import queue
import random
import threading
import time
import uuid
from datetime import datetime, date, time as dtime, timedelta
from typing import Optional

import pytz
from psycopg2.extras import RealDictCursor

from scripts.engine.strategy_engine import NAKED_SHORT_MARGIN_PCT
from scripts.server import auth, engine_state
from src.strategies.analyzers.trade_orchestrator import _min_distance_floor
from src.utils.config import is_paper_trading_enabled
from src.utils.logger import setup_logger

# 2026-07-14: was bare logging.getLogger(__name__) with no handler of its
# own, relying entirely on root's handlers via propagation. Root ends up
# with no effective handler in the real running app (confirmed empirically —
# print() showed up in the log at the exact call site, logger.info() at the
# same site did not, even after setting this logger's own level explicitly),
# so every "[PAPER] ..." INFO/DEBUG log this module ever emitted was silently
# dropped in production — only ERROR-level accidentally worked, if at all.
# Discovered 2026-07-14 during live market-hours validation when dispatch was
# confirmed happening (via direct tracing) but produced zero visible log
# output. Switched to setup_logger(), the same utility every other reliably-
# logging module in this codebase already uses (data_worker, signal_engine,
# gex_engine, etc.) — it attaches its own handler directly to this logger,
# so it no longer depends on root's state at all.
logger = setup_logger(__name__, level="INFO")

from scripts.engine.fetch_metrics import fetch_metrics  # noqa: E402

IST = pytz.timezone("Asia/Kolkata")

# Lot sizes are defined once, in src/utils/lot_sizes.py (NIFTY = 65).
# Kept re-exported here because routes_paper_trading and the tests import them
# from this module.
from src.utils.lot_sizes import LOT_SIZES, get_lot_size  # noqa: E402

# Paper-trade execution allow-list; BANKNIFTY disabled 2026-07-07 — root-cause
# analysis (296 trades, options_trading_live) showed a negative per-trade edge
# on BANKNIFTY (-0.70%) vs positive on NIFTY (+0.86%) across all users, with
# BANKNIFTY accounting for ~98% of paper-trading losses (-3.06L of -3.10L
# total). See CLAUDE.md for the full analysis. Add "BANKNIFTY" back here to
# re-enable once a dedicated per-instrument risk model is built and validated.
# This gate covers auto-execution + manual order placement only — analytics
# (SUPPORTED_SYMBOLS in routes_paper_trading.py / data_worker.py) is untouched
# so BANKNIFTY dashboards keep working.
TRADABLE_SYMBOLS = {"NIFTY"}

INITIAL_VIRTUAL_BALANCE = 1_000_000.00

# Standard EOD square-off (all open positions closed at or after this IST time)
_EOD_SQUAREOFF_TIME  = dtime(15, 20)
# Friday EOD (earlier close to avoid weekend gap risk)
_FRIDAY_EOD_TIME     = dtime(15, 15)
# No new entries accepted at or after this time
_NO_NEW_ENTRY_TIME   = dtime(15, 0)
# Market open time (no entries in first 60 minutes — opening range is noisy and
# empirically produces 0% win rate in the 09:45–10:15 window; even 09:15–09:45
# has negative EV despite a 50% raw win rate. Quantified on 23 real ALGO trades:
# bucket 09:15–10:15 = -₹197K total vs 12:00–13:00 = +₹139K at 91% win rate.)
_MARKET_OPEN_TIME    = dtime(9, 15)
_OPENING_NOISE_END   = dtime(10, 15)
# Pre-EOD partial-profit exit window (between 3:00 PM and 3:15 PM)
_PRE_EOD_START       = dtime(15, 0)
_PRE_EOD_END         = dtime(15, 15)
# Expiry day auto-close (30 min before exchange close at 3:30)
_EXPIRY_CLOSE_TIME   = dtime(14, 30)

# Signal directions that represent active directional/theta trades
_DIRECTIONAL = frozenset({"BUY_CE", "BUY_PE", "THETA_CE", "THETA_PE"})

# Gate 13: ADX sweet-spot gate for DIRECTIONAL (BUY_CE / BUY_PE) entries.
# Empirical basis (2026-07-24, 21 SL_HIT + 3 TARGET_HIT ALGO trades):
#   ALL 3 TARGET_HIT trades had ADX in 40–41 range (sweet spot).
#   7 of 10 SL_HIT trades had ADX < 30 (ranging market — low-ADX losses).
#   Trades entered with ADX > 45 are "dead on arrival": the trend-exhaustion
#   monitor exits them within 3–5 seconds, producing consistent bid-ask losses.
# Gate 13B threshold lowered 45→44 (2026-07-24, Alpha Discovery 2.0):
#   ADX 44–44 bucket: 4 trades, 50% win rate, avg P&L -₹78K/trade (dominated by orders
#   87/88: ADX 44.37, SL_HIT, -₹345K historical / -₹73K post-SL-fix). Even post-fix,
#   ADX 44-44 expected value is -₹10.75K/trade. Retroactive simulation: lowering to 44
#   adds +₹47,818 to corrected P&L (+₹133K→+₹181K). Missed gains: orders 93/94
#   (TREND_EXHAUSTION_EXITs at ADX 44.98, +₹30K) — worth blocking given the asymmetry.
# THETA signals are excluded — premium selling profits from low-ADX / high-IV ranges.
_MIN_ADX_DIRECTIONAL = 30.0   # below = ranging, block
_MAX_ADX_DIRECTIONAL = 44.0   # above = approaching exhaustion, block (Gate 13B)

# Exit reasons where OUR risk management closed the position early (breakeven,
# trailing, partial target, hold-timeout, time-based) rather than the market
# structurally invalidating the setup. A close with one of these reasons is
# eligible for the thesis-aware re-entry bypass in Gate 3B below. SL_HIT and
# every account-protection exit (MAX_LOSS/DRAWDOWN/CONSECUTIVE_LOSSES/REVENGE/
# MANUAL_CLOSE) are deliberately excluded — those mean the idea was wrong or a
# higher-priority safety gate already intervened, so the flat cooldown applies.
_THESIS_INTACT_EXITS = frozenset({
    "TP_HIT", "BREAKEVEN_HIT", "TRAILING_SL_HIT", "HOLD_EXIT",
    "TIME_EXIT", "PRICE_REVERSION",
})
# Max ALGO orders per exact (symbol, strike, option_type) per day under the
# thesis-aware bypass — 1 original entry + up to 2 re-entries.
_THESIS_REENTRY_CAP = 3
# 2026-07-15: extended beyond pure BUY_CE<->BUY_PE to also cover a
# DIRECTIONAL<->THETA conflict on the *same option side* — THETA_CE (a short
# call, bearish-leaning) is a literal opposite bet from BUY_CE (a long call,
# bullish-leaning), and symmetrically THETA_PE (short put, bullish-leaning)
# vs BUY_PE (long put, bearish-leaning). User-confirmed design (2026-07-15):
# deliberately does NOT include THETA_CE<->THETA_PE (both are theta-decay
# trades; treated as "almost the same thing," not a conflict worth closing
# over) or any cross-option-type pair like BUY_PE+THETA_CE (same bearish
# lean, meant to coexist rather than flip-close each other) — see
# _conflicts_with_new_signal() below for the precise per-order logic.
_FLIP_PAIRS = frozenset({
    ("BUY_CE", "BUY_PE"), ("BUY_PE", "BUY_CE"),
    ("THETA_CE", "BUY_CE"), ("BUY_CE", "THETA_CE"),
    ("THETA_PE", "BUY_PE"), ("BUY_PE", "THETA_PE"),
})

# Minimum trailing SL distance enforced at the system level, regardless of user
# config.  Empirical basis (2026-07-24 analysis, 8 genuine market-hours
# BREAKEVEN_HIT trades): trades peaked at +6-15% above entry and were stopped
# out on the first 7% retracement — because the median user config has
# trailing_sl_distance_pct = 7%, which catches normal NIFTY intraday options
# oscillations (5-10%) rather than structural reversals.  With a 12% floor,
# these retracements ride through and the trade has room to reach its +20-30%
# target.  Users configured wider than 12% are unaffected.
_MIN_TRAILING_DISTANCE_PCT = 12.0

# Near-TP capture: treat LTP within 2% of TP as a TP hit to avoid monitoring-lag misses.
# Empirical basis: orders 44 (peak 99.3% of TP) and 76 (99.5%) each lost ₹10-17K because
# the 10s monitoring tick sampled AFTER LTP had already reversed from the near-TP peak.
# With the 12% trail floor deployed, this becomes more valuable — the trail cannot tighten
# below 12%, so a 1-2% gap between actual peak and TP means permanent forfeiture of gains.
_TP_CAPTURE_PCT = 0.98

# ── Short/written-option position model (2026-07-13, Phase 2) ──────────────
# The entire order lifecycle below this point historically assumed a bought
# (long) option position: transactiontype hardcoded 'BUY', P&L only profited
# on a price rise, every SL/TP check compared "price up = winning". These
# helpers are the single source of truth for the short/theta-harvesting case
# (transactiontype='SELL') — every comparison and balance calculation in this
# file that needs to know position direction goes through one of these
# instead of duplicating an inverted comparison ad hoc.


def _is_short(order_or_txn) -> bool:
    """True if this is a written/short position (transactiontype='SELL').
    Accepts either a full order dict or a raw transactiontype string.
    Missing/absent transactiontype defaults to 'BUY' (long) — existing rows
    and fixtures with no transactiontype populated behave exactly as before."""
    txn = order_or_txn.get("transactiontype", "BUY") if hasattr(order_or_txn, "get") else order_or_txn
    return str(txn or "BUY").upper() == "SELL"


def _conflicts_with_new_signal(order: dict, new_direction: str) -> bool:
    """2026-07-15: precise, option-type-scoped conflict check for
    _handle_signal_flip — deliberately narrower than a generic "opposite
    delta lean" comparison. Only closes an open order when it's the literal
    opposite bet on the SAME option side as the new signal:
      - new BUY_CE closes: an open BUY_PE (old pure directional flip) OR an
        open THETA_CE (short call -- directly opposed to a long call).
      - new BUY_PE closes: an open BUY_CE OR an open THETA_PE (short put --
        directly opposed to a long put).
      - new THETA_CE closes: an open BUY_CE (the new short-call thesis
        directly contradicts an existing long-call position).
      - new THETA_PE closes: an open BUY_PE.
    An open THETA_PE is NOT closed by a new BUY_CE (both bullish-leaning,
    same side, meant to coexist) and symmetrically THETA_CE is not closed by
    BUY_PE. THETA_CE/THETA_PE never conflict with each other at all -- this
    function is only reached when the outer _FLIP_PAIRS gate already matched,
    and no THETA_CE<->THETA_PE pair exists in that set."""
    opt_type = order.get("optiontype")
    is_short = _is_short(order)
    if new_direction == "BUY_CE":
        return (opt_type == "PE" and not is_short) or (opt_type == "CE" and is_short)
    if new_direction == "BUY_PE":
        return (opt_type == "CE" and not is_short) or (opt_type == "PE" and is_short)
    if new_direction == "THETA_CE":
        return opt_type == "CE" and not is_short
    if new_direction == "THETA_PE":
        return opt_type == "PE" and not is_short
    return False


def _short_margin_required(strike: float, lot_size: int, lots: int) -> float:
    """Naked-short margin estimate, reusing the same formula/constant the
    Strategy Builder feature already uses (scripts.engine.strategy_engine).
    Deliberately computed from immutable, already-stored columns (strike,
    lot_size, lots) rather than a live spot snapshot — recomputing this at
    both fill time and close time reproduces the exact same value, so there
    is no drift risk across a server restart between entry and exit."""
    return round(float(strike) * int(lot_size) * int(lots) * NAKED_SHORT_MARGIN_PCT, 2)


def _entry_balance_delta(is_short: bool, fill_price: float, quantity: int,
                          strike: float, lot_size: int, lots: int) -> float:
    """Balance impact at fill time. Long: debit the full premium (unchanged
    behavior). Short: credit the premium received, debit the margin reserved
    — the fill-delta from this function plus the close-delta from
    _close_order always nets to exactly the realized P&L, for both
    directions."""
    if is_short:
        return fill_price * quantity - _short_margin_required(strike, lot_size, lots)
    return -(fill_price * quantity)


def _is_tp_hit(is_short: bool, ltp: float, tp: float) -> bool:
    """Target-hit check with near-TP capture.

    Long: ltp >= tp * _TP_CAPTURE_PCT (within 2% of target counts as hit).
    Short: ltp <= tp * (2 - _TP_CAPTURE_PCT) (mirrored — premium decayed near target).

    The 2% capture window prevents monitoring-tick timing misses where LTP
    briefly touches 99%+ of TP and reverses before the 10s monitor fires,
    permanently forfeiting gains due to the 12% trailing SL floor.
    """
    if not (tp > 0):
        return False
    if is_short:
        return ltp <= tp * (2.0 - _TP_CAPTURE_PCT)
    return ltp >= tp * _TP_CAPTURE_PCT


def _is_sl_hit(is_short: bool, ltp: float, sl: float) -> bool:
    """Stop-hit check. Long: premium falling to sl. Short: premium rising to
    sl (the position moving against a written option)."""
    return sl > 0 and (ltp >= sl if is_short else ltp <= sl)


def _is_breakeven_locked(is_short: bool, sl: float, fill: float) -> bool:
    """True if the stored SL is already at/beyond entry (i.e. this exit can
    be at worst break-even, not a real loss) — long: sl >= fill; short: sl <= fill."""
    return sl <= fill if is_short else sl >= fill


def _sl_anchor(is_short: bool, fill: float, candidate: float) -> float:
    """Clamp a trailing-SL candidate to never move worse than entry. Long:
    floor at fill (never below breakeven once trailing engages). Short: the
    mirror-image ceiling at fill (never above breakeven) — trailing can only
    ratchet the stop down as premium decays, never up."""
    return min(fill, candidate) if is_short else max(fill, candidate)


def _sl_improves(is_short: bool, new_sl: float, current_sl: float) -> bool:
    """True if new_sl is a genuine improvement over current_sl. Long: higher
    is better. Short: lower is better (tighter around the decaying premium)."""
    return new_sl < current_sl if is_short else new_sl > current_sl


def _is_trailing_candidate(is_short: bool, price: float, fill: float, sl: float) -> bool:
    """True if price has moved favorably enough to consider trailing the SL.
    Long: price above both fill and current sl. Short: price below both."""
    return price < min(fill, sl) if is_short else price > max(fill, sl)

# ── Order-close SSE notification queue (added 2026-07-09) ──────────────────
# Before this, the frontend only learned a paper position closed via its next
# poll (up to 5s stale). _close_order() is the single choke point every exit
# path (TP/SL/trailing/HOLD/flip/EOD/manual) already goes through, so
# publishing here covers all of them without duplicating logic per exit
# reason. providers.py's price_stream() SSE loop (already open, already
# ticking at least once per second) drains this per-user queue and pushes a
# "paper_order_closed" event — no new SSE endpoint or wake-event needed.
_close_event_lock = threading.Lock()
_pending_close_events: dict[str, list[dict]] = {}
_MAX_QUEUED_CLOSE_EVENTS = 50  # defensive cap if a client never connects to drain


def _publish_close_event(user_id: str, payload: dict) -> None:
    uid = str(user_id)
    with _close_event_lock:
        q = _pending_close_events.setdefault(uid, [])
        q.append(payload)
        if len(q) > _MAX_QUEUED_CLOSE_EVENTS:
            del q[:-_MAX_QUEUED_CLOSE_EVENTS]


def drain_close_events(user_id: str) -> list[dict]:
    """Pop and return all queued close events for this user (called from
    providers.py's SSE loop)."""
    uid = str(user_id)
    with _close_event_lock:
        return _pending_close_events.pop(uid, [])


_engine_instance: Optional["PaperTradingEngine"] = None
_engine_lock = threading.Lock()


def get_paper_engine() -> "PaperTradingEngine":
    """Thread-safe singleton accessor."""
    global _engine_instance
    if _engine_instance is None:
        with _engine_lock:
            if _engine_instance is None:
                _engine_instance = PaperTradingEngine()
    return _engine_instance


# ─────────────────────────────────────────────────────────────────────────────
# Main engine class
# ─────────────────────────────────────────────────────────────────────────────

class PaperTradingEngine:

    def __init__(self):
        # symbol → {direction, score, ts}
        self._last_signal: dict[str, dict] = {}
        # symbol → latest full result dict (for monitoring_tick analytics)
        self._last_result: dict[str, dict] = {}
        # symbol → datetime when HOLD state started (None if not in HOLD)
        self._hold_start: dict[str, datetime] = {}
        self._state_lock = threading.RLock()

        # ── WebSocket fast-path monitoring ─────────────────────────────────────
        # token_str → list of {id, tp, sl, fill_price, user_id}
        self._token_position_map: dict[str, list] = {}
        self._cache_lock = threading.RLock()
        self._close_queue: queue.Queue = queue.Queue()
        self._close_worker = threading.Thread(
            target=self._drain_close_queue, daemon=True, name="pt-close-worker"
        )
        self._close_worker.start()
        # order_id → (new_sl, trailing_active) — fast-path SL moves queued for DB write
        # Drained by monitoring_tick every 10s to avoid a DB call on every WS tick.
        self._pending_sl_updates: dict[int, tuple] = {}

        # Last-observed state of the paper_trading_enabled kill-switch, so a
        # disabled state logs INFO once on the transition rather than every
        # ~5-10s cycle. None = not yet observed (first check always logs).
        self._last_kill_switch_state: Optional[bool] = None

        # order_id → consecutive ticks where LTP was None (strike absent from chain).
        # 2026-11-02: after ~20 blind ticks the position is FLAGGED (ERROR, once)
        # rather than force-closed at the fill price — the old BLIND_CLOSE booked
        # exactly zero P&L and hid the real problem. EOD/expiry square-off still
        # guarantees the position cannot be carried indefinitely.
        self._blind_ticks: dict[int, int] = {}
        self._blind_flagged: set[int] = set()
        # 2026-11-04 (P3): last observed LTP per order, so a position that goes
        # blind can be closed at the best known price instead of never closing.
        self._last_ltp: dict[int, float] = {}

    # ─────────────────────────────────────────────────────────────────────────
    # ENTRY POINT — called from signal_engine.py after every signal cycle
    # ─────────────────────────────────────────────────────────────────────────

    def on_signal_received(self, symbol: str, result: dict) -> None:
        """
        Called by the signal engine on every fresh actionable signal.
        Runs in the APScheduler thread — must not block or raise.
        """
        # Master kill-switch (config.yaml: paper_trading_enabled) — checked
        # fresh from disk every call, not the cached app config, so flipping
        # it takes effect within one signal cycle with no restart. Blocks new
        # dispatch only; already-open positions are still monitored/closed
        # normally by monitoring_tick (disabling means "stop opening new
        # trades," not "abandon what's already open").
        enabled = is_paper_trading_enabled()
        if enabled != self._last_kill_switch_state:
            logger.info("[PAPER] paper trading %s (config.yaml: paper_trading_enabled)",
                        "ENABLED" if enabled else "DISABLED — new dispatch blocked")
            self._last_kill_switch_state = enabled
        if not enabled:
            return

        if symbol not in TRADABLE_SYMBOLS:
            logger.info("[PAPER] skip auto-exec: %s not tradable", symbol)
            return

        signal_direction = result.get("signal", "")
        trade_type       = result.get("trade_type", "")
        signal_score     = float(max(
            result.get("total_score", 0) or 0,
            result.get("theta_score", 0) or 0,
        ))
        now_ist = datetime.now(IST)
        logger.info("[PAPER] signal received: %s %s score=%.0f trade_type=%s",
                    symbol, signal_direction, signal_score, trade_type)

        # Update in-memory state
        _hold_start_changed = None  # sentinel: None = no change, "SET"/"CLEAR" = persist
        with self._state_lock:
            self._last_result[symbol] = result
            prev = self._last_signal.get(symbol, {})
            self._last_signal[symbol] = {
                "direction": signal_direction,
                "score":     signal_score,
                "ts":        now_ist,
            }
            # 2026-07-13 Phase 3: THETA_CE/THETA_PE are now in _DIRECTIONAL
            # (Phase 2), so the second clause below already catches any
            # genuine non-actionable signal — trade_type=="THETA" no longer
            # needs its own HOLD branch, and doing so would block real theta
            # dispatch from ever reaching _dispatch_to_all_users below.
            is_hold = (trade_type == "HOLD" or
                       signal_direction not in _DIRECTIONAL)
            if is_hold:
                if symbol not in self._hold_start:
                    self._hold_start[symbol] = now_ist   # mark HOLD start
                    _hold_start_changed = "SET"
            else:
                if symbol in self._hold_start:
                    self._hold_start.pop(symbol, None)   # reset on directional
                    _hold_start_changed = "CLEAR"

        # Persist hold_start_ts so a restart recovers the real HOLD-start time
        # instead of approximating it from an order's filled_at (see
        # _restore_hold_start and CLAUDE.md 2026-07-09 "Persist _hold_start").
        if _hold_start_changed is not None:
            try:
                self._persist_hold_start(symbol, now_ist if _hold_start_changed == "SET" else None)
            except Exception as e:
                logger.error("[PAPER] hold_start persistence error %s: %s", symbol, e)

        # ── HOLD / NON-DIRECTIONAL path ───────────────────────────────────────
        if is_hold:
            # Exit profitable positions on HOLD; exit all if HOLD too long
            try:
                self._maybe_exit_on_hold(symbol, now_ist, result)
            except Exception as e:
                logger.error("[PAPER] hold-exit error %s: %s", symbol, e)
            return

        # ── Signal flip: BUY_CE<->BUY_PE, or a DIRECTIONAL<->THETA conflict
        # on the same option side (see _FLIP_PAIRS/_conflicts_with_new_signal
        # for exactly which pairs count) ───────────────────────────────────
        prev_dir = prev.get("direction", "")
        if (prev_dir, signal_direction) in _FLIP_PAIRS:
            # Flip requires configurable score threshold (default 95)
            # We pass signal_score and let _handle_signal_flip read per-user thresholds
            try:
                self._handle_signal_flip(symbol, signal_score, signal_direction)
            except Exception as e:
                logger.error("[PAPER] signal flip error %s: %s", symbol, e)
            # After closing the flip, continue to open in new direction below

        # ── Validate tradeable opportunity ────────────────────────────────────
        top_opp = result.get("top_opportunity")
        if not top_opp:
            logger.info("[PAPER] %s %s: no top_opportunity in result — skipping", symbol, signal_direction)
            return

        strike      = top_opp.get("strike")
        option_type = str(top_opp.get("type", "")).upper()
        raw_ltp     = float(top_opp.get("ltp", 0) or 0)

        # ── Fill-price consensus (2026-11-02) ────────────────────────────────
        # The signal may be up to 180 s old and the cached chain can disagree
        # with the live WS tick by tens of percent (2026-11-02: ₹131.10 vs
        # ₹160.53 on the same contract → instant TP after the fill). Resolve
        # the price from independent sources and refuse to fill if they clash.
        if strike and option_type in ("CE", "PE"):
            resolved = get_fill_price(symbol, int(strike), option_type)
            if not resolved["ok"]:
                fetch_metrics.incr_fill_refusal(resolved["reason"])
                logger.error(
                    "[PAPER] FILL BLOCKED at dispatch: %s %d%s — reason=%s sources=[%s]",
                    symbol, int(strike), option_type, resolved["reason"],
                    _format_sources(resolved["sources"]),
                )
                return
            # NB (2026-11-05 live): this is the *dispatch preview* for every user
            # every cycle, not a fill. It used to call observe_fill(max(ages)),
            # which inflated fill_prices to 1 831 with zero orders created and
            # pushed fill_ltp_age_p99 to ~170 s. Fills are observed once the order
            # row is written (see _process_signal_for_user).
            live_price = resolved["price"]
            if raw_ltp > 0:
                drift_pct = abs(live_price - raw_ltp) / max(raw_ltp, 0.01) * 100
                if drift_pct > 1:
                    logger.info(
                        "[PAPER] fill price resolved at dispatch: top_opp=₹%.2f "
                        "resolved=₹%.2f (drift %.1f%%, %s)",
                        raw_ltp, live_price, drift_pct, resolved["reason"],
                    )
            raw_ltp = live_price

        ltp = _normalize_ltp(raw_ltp, symbol)

        if not strike or option_type not in ("CE", "PE") or ltp <= 0:
            logger.info("[PAPER] %s %s: invalid opportunity strike=%s opt=%s ltp=%.2f — skipping",
                        symbol, signal_direction, strike, option_type, ltp)
            return

        expiry_str = self._get_nearest_expiry(symbol)
        if not expiry_str:
            logger.info("[PAPER] %s: no live expiry in chain cache — skipping", symbol)
            return

        # ── EXPIRY VALIDATION GATE (session 34) ──────────────────────────────
        # If the chain is stale with an expired contract, the nearest expiry will
        # be in the past.  Filling against stale LTPs of expired options causes
        # immediate SL_HIT within seconds once the monitoring tick reads the true
        # ~₹0 value.  Block dispatch completely — a service restart is required
        # to pull a fresh chain with the current weekly expiry.
        _expiry_date = _expiry_str_to_date(expiry_str)
        _today_ist   = datetime.now(IST).date()
        if _expiry_date and _expiry_date < _today_ist:
            logger.warning(
                "[PAPER] EXPIRY GATE BLOCKED: %s expiry=%s is in the PAST (today IST=%s). "
                "Chain is stale with expired contracts — dispatch refused. "
                "Service restart required to fetch fresh chain.",
                symbol, expiry_str, _today_ist,
            )
            return
        # ─────────────────────────────────────────────────────────────────────

        adx       = float((result.get("regime_details") or {}).get("adx_value", 0) or 0)
        signal_id = f"{symbol}|{signal_direction}|{int(strike)}|{now_ist.strftime('%Y-%m-%d')}"

        payload = {
            "symbol":           symbol,
            "strike":           int(strike),
            "option_type":      option_type,
            "ltp":              ltp,
            "expiry":           expiry_str,
            "signal_direction": signal_direction,
            "signal_score":     signal_score,
            "adx":              adx,
            "signal_id":        signal_id,
            "result":           result,
            # 2026-07-13 Phase 3: THETA_CE/THETA_PE open a written/short
            # position; every other direction (BUY_CE/BUY_PE) is unchanged.
            "transactiontype":  "SELL" if signal_direction in ("THETA_CE", "THETA_PE") else "BUY",
        }

        try:
            self._dispatch_to_all_users(payload)
        except Exception as e:
            logger.error("[PAPER] dispatch error: %s", e)

    # ─────────────────────────────────────────────────────────────────────────
    # APScheduler job — every 10 seconds (registered in app_factory.py as
    # "paper_trading_monitor"; this docstring previously said 30s — stale)
    # ─────────────────────────────────────────────────────────────────────────

    def monitoring_tick(self) -> None:
        try:
            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                # Pre-fetch all user configs once to avoid repeated DB round-trips
                cur.execute("SELECT * FROM paper_auto_config")
                user_cfgs: dict[str, dict] = {
                    str(r["user_id"]): dict(r) for r in cur.fetchall()
                }
                self._check_pending_orders(cur)
                # Flush fast-path SL moves BEFORE checking open orders so the slow-path
                # reads the latest stoploss, not the pre-trail value still in DB.
                self._flush_pending_sl_updates(cur)
                self._check_open_orders(cur, user_cfgs)
                # Rebuild WS fast-path cache so next ticks use fresh TP/SL values + trailing config.
                self._refresh_position_cache(cur, user_cfgs)
                conn.commit()
        except Exception as e:
            import traceback as _tb
            logger.error("[PAPER] monitoring_tick error: %s\n%s", e, _tb.format_exc())

    # ─────────────────────────────────────────────────────────────────────────
    # WebSocket fast-path monitoring (sub-millisecond TP/SL on each tick)
    # ─────────────────────────────────────────────────────────────────────────

    def on_tick_fast_path(self, tick: dict) -> None:
        """Called from data_worker on every WS option tick. O(1) in-memory check."""
        token = str(tick.get("token", ""))
        price = float(tick.get("price_rupees", 0) or 0)
        if not token or price <= 0:
            return
        with self._cache_lock:
            entries = list(self._token_position_map.get(token, []))
        for entry in entries:
            tp   = entry["tp"]
            sl   = entry["sl"]
            fill = entry.get("fill_price", 0)
            is_short = entry.get("is_short", False)

            # ── Bad-tick sanity guard ─────────────────────────────────────────
            # Reject any tick where price is implausibly low relative to the
            # entry fill. A genuine intraday option move of >90% in a single
            # WebSocket tick (sub-second) is physically impossible — it signals
            # a corrupted/stale tick from the exchange feed. Without this guard
            # a single ₹13.85 tick on a ₹1451 option wipes the position.
            # NOTE (Phase 2): for a THETA/short position, a large legitimate
            # premium decay can also trip this — see the mirrored note on the
            # slow-path guard in _check_open_orders; flagged for Phase 3.
            if fill > 0 and price < fill * 0.10:
                logger.warning(
                    "[PAPER] BAD TICK rejected: order=%d price=₹%.2f fill=₹%.2f "
                    "(%.1f%% of entry — threshold 10%%)",
                    entry["id"], price, fill, price / fill * 100,
                )
                continue

            _tp_hit, _tp_price, _tp_reason = _tp_exit(is_short, price, tp)
            if _tp_hit:
                # 2026-11-02: near-TP (>=98%) now books the OBSERVED price and a
                # distinct reason; a true target touch still fills at the limit.
                self._queue_fast_close(entry["id"], _tp_price, _tp_reason)
            elif _is_sl_hit(is_short, price, sl):
                # 2026-07-10 fix: same as the slow-path monitor — trailing_active
                # only means the trail/breakeven logic has fired at least once,
                # not that the SL actually sits at/above entry. Check the real
                # SL level instead (see the slow-path comment for full context).
                exit_reason = "BREAKEVEN_HIT" if _is_breakeven_locked(is_short, sl, fill) else "SL_HIT"
                # 2026-07-24: exit at the STATED SL PRICE not at live LTP.
                # A real broker stop-loss order executes at/near the SL price
                # regardless of when we observe it. Using live LTP with 10s
                # monitoring gaps creates massive "paper" slippage (e.g. SL=220
                # but LTP=110 at next observation → 44% breach). This is the
                # single largest source of paper P&L distortion.
                _sl_exit = sl  # stated stop price → realistic broker execution
                self._queue_fast_close(entry["id"], _sl_exit, exit_reason)
            elif entry.get("order_source") == "ALGO" and fill > 0 and _is_trailing_candidate(is_short, price, fill, sl):
                # ── Fast-path in-memory trailing SL ─────────────────────────────────
                # Updates cache immediately so the next tick uses the tighter SL.
                # Also queues the new SL for DB write in monitoring_tick (10s) so
                # a server restart does not revert to the original stoploss.
                new_sl = self._fast_trail_sl(entry, price, fill, sl)
                if new_sl is not None and _sl_improves(is_short, new_sl, sl):
                    with self._cache_lock:
                        entry["sl"] = new_sl
                        entry["trailing_active"] = True
                        self._pending_sl_updates[entry["id"]] = (new_sl, True)

    @staticmethod
    def _fast_trail_sl(entry: dict, ltp: float, fill: float, current_sl: float) -> Optional[float]:
        """
        Compute a tighter SL using in-cache trailing config.
        Returns the new SL if it improves on current_sl (upward-only for
        longs, downward-only for shorts), else None.
        Mirrors the slow-path logic in _maybe_move_to_breakeven / _maybe_trail_sl
        but runs on every WS tick for sub-second SL updates.
        """
        is_short = entry.get("is_short", False)

        # 1. Capital-based breakeven trail (mirrors _maybe_move_to_breakeven)
        be_pct  = entry.get("be_trig_pct", 5.0)
        be_dist = (be_pct / 100.0) * fill              # % of entry price (not TP distance)
        triggered = (ltp <= fill - be_dist) if is_short else (ltp >= fill + be_dist)
        if triggered:
            candidate = ltp + be_dist if is_short else ltp - be_dist
            new_sl = round(_sl_anchor(is_short, fill, candidate), 2)
            if _sl_improves(is_short, new_sl, current_sl):
                return new_sl

        # 2. Capital-based percentage trailing (mirrors _maybe_trail_sl)
        if entry.get("trail_enabled", True):
            trig_pct = entry.get("trail_trig_pct", 20.0)
            dist_pct = max(entry.get("trail_dist_pct", 5.0), _MIN_TRAILING_DISTANCE_PCT)
            profit_pct = ((fill - ltp) if is_short else (ltp - fill)) / fill * 100
            if profit_pct >= trig_pct:
                # 2026-07-10 fix: floored at fill — see _maybe_trail_sl's
                # comment for full context (same bug, same fix, mirrored path).
                # 2026-07-13: mirrored with a ceiling-at-entry for shorts.
                candidate = ltp + (fill * dist_pct / 100) if is_short else ltp - (fill * dist_pct / 100)
                new_sl = round(_sl_anchor(is_short, fill, candidate), 2)
                if _sl_improves(is_short, new_sl, current_sl):
                    return new_sl

        return None

    def _queue_fast_close(self, order_id: int, exit_price: float, reason: str) -> None:
        # Evict from cache immediately to prevent duplicate queue entries for the same order
        with self._cache_lock:
            for token, entries in list(self._token_position_map.items()):
                self._token_position_map[token] = [e for e in entries if e["id"] != order_id]
        self._close_queue.put((order_id, exit_price, reason))

    def _drain_close_queue(self) -> None:
        """Background daemon thread — drains _close_queue and writes DB closes."""
        while True:
            try:
                order_id, exit_price, reason = self._close_queue.get(timeout=1.0)
            except queue.Empty:
                continue
            try:
                self._fast_close(order_id, exit_price, reason)
            except Exception as e:
                # _fast_close propagates DB errors here. Order is already evicted from cache.
                # monitoring_tick slow-path will close it within 10s — acceptable gap.
                logger.error("[PAPER-FAST] close failed order=%d (slow-path fallback active): %s", order_id, e)
            finally:
                self._close_queue.task_done()

    def _fast_close(self, order_id: int, exit_price: float, reason: str) -> None:
        """DB write for fast-path WS close. Concurrent-safe via status='open' guard.

        Raises on DB error so _drain_close_queue can log and rely on monitoring_tick fallback.
        """
        with auth.get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            cur.execute(
                "SELECT * FROM paper_orders WHERE id = %s AND status = 'open'",
                (order_id,),
            )
            order = cur.fetchone()
            if not order:
                return  # already closed by slow-path monitoring or manual close
            _close_order(cur, dict(order), exit_price, reason)
            conn.commit()
            logger.info("[PAPER-FAST] %s order=%d @ ₹%.2f", reason, order_id, exit_price)

    def _refresh_position_cache(self, cur, user_cfgs: dict = None) -> None:
        """Rebuild token→position map from DB + live greeks_chain. Called by monitoring_tick."""
        cur.execute(
            "SELECT id, user_id, symbol, strikeprice, optiontype, stoploss, target_price, "
            "fill_price, order_source, trailing_active, transactiontype "
            "FROM paper_orders WHERE status = 'open'"
        )
        rows = cur.fetchall()
        cache = engine_state.cache
        if not cache:
            return
        new_map: dict[str, list] = {}
        for row in rows:
            symbol = str(row["symbol"])
            strike = int(float(row["strikeprice"] or 0))
            opt    = str(row["optiontype"] or "").upper()
            token  = self._lookup_token_in_chain(cache, symbol, strike, opt)
            if not token:
                # Token not in greeks_chain — this strike won't get fast-path SL/TP checks.
                # It's also likely to return raw_ltp=None in _check_open_orders.
                # Log as WARNING so this shows up and can be investigated.
                logger.warning(
                    "[PAPER-FAST] SL/TP BLIND: %s %d%s order=%d not in greeks_chain — "
                    "SL=%.2f TP=%.2f cannot be monitored via fast-path OR slow-path",
                    symbol, strike, opt, int(row["id"]),
                    float(row["stoploss"] or 0), float(row["target_price"] or 0),
                )
                continue
            cfg = (user_cfgs or {}).get(str(row["user_id"]), {})
            tp_val   = float(row["target_price"] or 0)
            fill_val = float(row["fill_price"] or 0)
            is_short = _is_short(row)
            entry = {
                "id":                 int(row["id"]),
                "user_id":            str(row["user_id"]),
                "tp":                 tp_val,
                "sl":                 float(row["stoploss"] or 0),
                "fill_price":         fill_val,
                "order_source":       str(row["order_source"] or ""),
                "trailing_active":    bool(row.get("trailing_active")),
                "is_short":           is_short,
                # Trailing SL config — kept in cache for sub-second fast-path updates
                "tp_dist":            max(0.0, (fill_val - tp_val) if is_short else (tp_val - fill_val)),
                "be_trig_pct":        float(cfg.get("breakeven_sl_trigger_pct", 5.0) or 5.0),
                "trail_enabled":      bool(cfg.get("trailing_sl_enabled", True)),
                "trail_trig_pct":     float(cfg.get("trailing_sl_trigger_pct", 20.0) or 20.0),
                "trail_dist_pct":     float(cfg.get("trailing_sl_distance_pct", 5.0) or 5.0),
            }
            new_map.setdefault(token, []).append(entry)
        with self._cache_lock:
            self._token_position_map = new_map
        logger.debug("[PAPER-FAST] cache refreshed: %d tokens, %d positions",
                     len(new_map), sum(len(v) for v in new_map.values()))

    def _flush_pending_sl_updates(self, cur) -> None:
        """Batch-write fast-path trailing SL moves to DB. Called by monitoring_tick every 10s."""
        with self._cache_lock:
            pending = dict(self._pending_sl_updates)
            self._pending_sl_updates.clear()
        if not pending:
            return
        failed: dict[int, tuple] = {}
        for order_id, (new_sl, trailing_active) in pending.items():
            try:
                cur.execute(
                    """
                    UPDATE paper_orders
                    SET stoploss = %s, trailing_active = %s, updated_at = NOW()
                    WHERE id = %s AND status = 'open'
                    """,
                    (new_sl, trailing_active, order_id),
                )
            except Exception as e:
                logger.error("[PAPER] _flush_pending_sl_updates order=%d: %s", order_id, e)
                failed[order_id] = (new_sl, trailing_active)
        if failed:
            # Re-queue failed updates so the next monitoring_tick retries them.
            # Use setdefault to keep any newer fast-path value that may have arrived
            # while we were flushing.
            with self._cache_lock:
                for oid, v in failed.items():
                    self._pending_sl_updates.setdefault(oid, v)
        logger.debug("[PAPER] Flushed %d fast-path SL update(s) to DB (%d failed/re-queued)",
                     len(pending) - len(failed), len(failed))

    @staticmethod
    def _lookup_token_in_chain(cache, symbol: str, strike: int, opt: str) -> str:
        """Return the WS token string for symbol+strike+optionType, or '' if not found."""
        sc = getattr(cache, "symbols", {}).get(symbol)
        if not sc:
            return ""
        entry = _find_chain_entry(sc, strike, opt)
        return str(entry.get("token", "") or "") if entry else ""

    # ─────────────────────────────────────────────────────────────────────────
    # DISPATCH — iterate all users with auto-exec enabled
    # ─────────────────────────────────────────────────────────────────────────

    def _dispatch_to_all_users(self, payload: dict) -> None:
        """Fan-out to every user whose auto_execute_enabled = TRUE."""
        try:
            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                cur.execute(
                    """
                    SELECT pac.user_id,
                           pac.max_daily_loss_pct, pac.max_drawdown_pct,
                           pac.max_concurrent_orders, pac.capital_per_signal_pct,
                           pac.max_lots_per_order, pac.min_signal_score,
                           pac.default_tp_pct, pac.default_sl_pct, pac.signal_cooldown_secs,
                           pac.trailing_sl_enabled, pac.trailing_sl_trigger_pct,
                           pac.trailing_sl_distance_pct, pac.min_rr_ratio,
                           pac.post_sl_cooldown_secs, pac.post_sl_score_threshold,
                           pac.use_analytics_tp_sl,
                           pac.max_consecutive_losses, pac.max_single_trade_loss_pct,
                           pac.daily_target_pct, pac.win_streak_boost_enabled,
                           pac.breakeven_sl_trigger_pct, pac.hold_exit_profit_pct,
                           pac.hold_exit_minutes, pac.flip_score_threshold,
                           pac.revenge_cooldown_hours, pac.revenge_cooldown_until,
                           pac.profit_cooldown_secs, pac.loss_cooldown_secs,
                           pac.max_daily_algo_trades
                    FROM paper_auto_config pac
                    JOIN user_beta_access uba
                      ON uba.user_id = pac.user_id AND uba.is_active = TRUE
                    WHERE pac.auto_execute_enabled = TRUE
                    """
                )
                configs = cur.fetchall()
                if not configs:
                    logger.info("[PAPER] no auto-enabled users — toggle Auto ON in settings")
                for cfg in configs:
                    user_id = str(cfg["user_id"])
                    # SAVEPOINT per user: without it, any statement error (a
                    # constraint violation, a check violation on the balance, a
                    # partial unique-index conflict) aborts the whole
                    # transaction and every later user's order in the same
                    # cycle is silently lost.
                    try:
                        cur.execute("SAVEPOINT dispatch_user")
                    except Exception:
                        pass
                    try:
                        # Re-fetch auto_execute_enabled in case the user toggled OFF
                        # between the initial SELECT and this point in the loop.
                        cur.execute(
                            "SELECT auto_execute_enabled FROM paper_auto_config WHERE user_id = %s",
                            (user_id,),
                        )
                        _fresh = cur.fetchone()
                        if not _fresh or not _fresh["auto_execute_enabled"]:
                            logger.info("[PAPER] Skipping user=%s — disabled since dispatch started", user_id)
                            cur.execute("RELEASE SAVEPOINT dispatch_user")
                            continue
                        # Check daily target — auto-disable if reached
                        if self._check_daily_target_reached(cur, user_id, cfg):
                            cur.execute("RELEASE SAVEPOINT dispatch_user")
                            continue
                        self._process_signal_for_user(cur, payload, cfg)
                        # Dynamic TP refresh for existing same-direction positions
                        self._maybe_update_existing_position(cur, payload, cfg)
                        cur.execute("RELEASE SAVEPOINT dispatch_user")
                    except Exception as ue:
                        logger.error("[PAPER] user %s error (rolled back to savepoint): %s", user_id, ue)
                        try:
                            cur.execute("ROLLBACK TO SAVEPOINT dispatch_user")
                            cur.execute("RELEASE SAVEPOINT dispatch_user")
                        except Exception as _rb:
                            logger.error("[PAPER] savepoint rollback failed: %s", _rb)
                conn.commit()
                # Prime fast-path cache immediately so new ALGO orders get
                # WS tick coverage from the next tick, not 10s later.
                try:
                    cur.execute("SELECT * FROM paper_auto_config")
                    _all_cfgs = {str(r["user_id"]): dict(r) for r in cur.fetchall()}
                    self._refresh_position_cache(cur, _all_cfgs)
                except Exception as _cfe:
                    logger.warning("[PAPER] cache prime after dispatch failed: %s", _cfe)
        except Exception as e:
            logger.error("[PAPER] _dispatch_to_all_users: %s", e)

    def _check_daily_target_reached(self, cur, user_id: str, cfg: dict) -> bool:
        """Return True (and disable auto-exec) if daily P&L target is hit.

        Uses start-of-day balance as the denominator (current balance minus today's
        realised P&L) so the threshold is stable: "4% of what I started today with",
        not "4% of whatever remains after earlier intraday losses/wins".
        """
        daily_target_pct = float(cfg.get("daily_target_pct", 5.0))
        if daily_target_pct <= 0:
            return False
        cur.execute(
            """
            SELECT COALESCE(SUM(pnl), 0) AS daily_pnl
            FROM paper_orders
            WHERE user_id = %s AND status = 'complete'
              AND DATE(closed_at AT TIME ZONE 'Asia/Kolkata') = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
            """,
            (user_id,),
        )
        daily_pnl = float(cur.fetchone()["daily_pnl"] or 0)
        if daily_pnl <= 0:
            return False
        acct = _get_or_create_account(cur, user_id)
        current_balance = float(acct["virtual_balance"])
        # Start-of-day balance = current cash minus today's realised P&L.
        # This is the stable, consistent reference: the same ₹ profit reads as
        # the same % regardless of intraday balance fluctuations during the day.
        start_of_day_balance = current_balance - daily_pnl
        pnl_pct = daily_pnl / max(start_of_day_balance, 1) * 100
        if pnl_pct >= daily_target_pct:
            cur.execute(
                """
                UPDATE paper_auto_config
                SET auto_execute_enabled = FALSE,
                    auto_disabled_by_target_date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date,
                    auto_disabled_reason = %s,
                    auto_disabled_at = NOW()
                WHERE user_id = %s
                """,
                (f"daily_target {pnl_pct:.2f}% >= {daily_target_pct:.2f}%", user_id),
            )
            logger.info(
                "[PAPER] Daily target %.1f%% reached (got %.1f%% on start-of-day ₹%.0f) — "
                "auto-exec disabled user=%s",
                daily_target_pct, pnl_pct, start_of_day_balance, user_id,
            )
            return True

        # Target NOT reached. Self-heal: if auto_disabled_by_target_date is today (can
        # happen after a config/denominator change makes the recalculated % drop below
        # the threshold), clear the stale flag and re-enable so the block disappears
        # from the UI without the user having to wait until tomorrow's morning reset.
        disabled_date = cfg.get("auto_disabled_by_target_date")
        if disabled_date:
            try:
                from src.utils import clock as _clock
                today_ist = _clock.ist_today()  # host clock is UTC - must not be used here
                if hasattr(disabled_date, "date"):
                    d = disabled_date.date()
                else:
                    import datetime as _dt
                    d = _dt.datetime.strptime(str(disabled_date), "%Y-%m-%d").date()
                if d == today_ist:
                    cur.execute(
                        """
                        UPDATE paper_auto_config
                        SET auto_execute_enabled = TRUE,
                            auto_disabled_by_target_date = NULL,
                            auto_disabled_reason = NULL,
                            auto_disabled_at = NULL
                        WHERE user_id = %s
                        """,
                        (user_id,),
                    )
                    logger.info(
                        "[PAPER] Daily target gate self-healed: %.1f%% < limit %.1f%% — "
                        "stale disable flag cleared, auto-exec re-enabled user=%s",
                        pnl_pct, daily_target_pct, user_id,
                    )
            except Exception as _e:
                logger.warning("[PAPER] daily target self-heal check failed: %s", _e)
        return False

    def _morning_reset_auto_exec(self) -> None:
        """Re-enable auto-exec for users disabled by daily target on a previous day.

        Called at 9:10 AM IST by APScheduler AND once on startup.
        Only re-enables rows where auto_disabled_by_target_date is NOT NULL and
        is from a previous IST day — users who manually disabled (date = NULL) are untouched.
        """
        try:
            with auth.get_db() as conn:
                cur = conn.cursor()
                cur.execute(
                    """
                    UPDATE paper_auto_config
                    SET auto_execute_enabled = TRUE,
                        auto_disabled_by_target_date = NULL,
                        auto_disabled_reason = NULL,
                        auto_disabled_at = NULL
                    WHERE auto_execute_enabled = FALSE
                      AND auto_disabled_by_target_date IS NOT NULL
                      AND auto_disabled_by_target_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                    """,
                )
                count = cur.rowcount

                # 2026-11-04 (P5): Gate 4B measures drawdown from the *lifetime*
                # peak balance, so one bad run blocked auto-exec forever. When the
                # user allows it, re-anchor the peak to today's balance so the gate
                # measures today's risk instead of a months-old high-water mark.
                cur.execute(
                    """
                    UPDATE paper_trading_accounts a
                    SET peak_balance = a.virtual_balance
                    FROM paper_auto_config c
                    WHERE c.user_id = a.user_id
                      AND COALESCE(c.drawdown_reset_daily, TRUE) = TRUE
                      AND a.peak_balance IS DISTINCT FROM a.virtual_balance
                      AND a.virtual_balance > 0
                    """,
                )
                dd_reset = cur.rowcount
                conn.commit()
            if count:
                logger.info("[PAPER] Morning reset: re-enabled auto-exec for %d user(s)", count)
            if dd_reset:
                logger.info("[PAPER] Morning reset: re-anchored peak balance for %d account(s)", dd_reset)
        except Exception as e:
            logger.error("[PAPER] _morning_reset_auto_exec error: %s", e)

    def _process_signal_for_user(self, cur, payload: dict, cfg: dict) -> None:
        """Full pipeline for one user: safety → TP/SL → R:R → size → place order."""
        user_id  = str(cfg["user_id"])
        symbol   = payload["symbol"]
        ltp      = payload["ltp"]
        lot_size = get_lot_size(symbol)
        transactiontype = payload.get("transactiontype", "BUY")
        is_short = _is_short(transactiontype)

        # ── Final price validation before order placement (2026-11-02) ────────
        # Re-read the cache one last time and require independent sources to
        # agree. This is deliberately stricter than the old "drift > 2% → use
        # the chain" rule, which silently accepted a 22% disagreement.
        _strike     = payload["strike"]
        _opt_type   = payload["option_type"]
        _freshness  = _get_live_ltp_freshness(symbol, _strike, _opt_type)
        # 2026-11-04 (P1): a MARKET fill requires a price that is actually live.
        # Live telemetry: p50 fill age was 97 s. If both the chain and the WS tick
        # are older than the budget, one targeted quote is fetched; if that also
        # fails, the fill is refused rather than priced on stale data.
        _resolved   = get_fill_price(
            symbol, _strike, _opt_type,
            max_age=_FILL_MAX_AGE_MARKET, allow_quote_fetch=True,
        )

        # ── STALENESS / EXPIRY BLOCK ─────────────────────────────────────────
        _STALE_HARD_BLOCK_SECS = 1800  # 30 minutes
        _chain_age = _freshness.get("chain_age_secs")
        _chain_state = _freshness.get("chain_state")
        if _chain_state == "EXPIRED":
            logger.error(
                "[PAPER] EXPIRED CHAIN BLOCK: user=%s %s %d%s — the cached chain's own "
                "expiry is in the past; refusing new fills until a fresh chain is fetched",
                user_id, symbol, _strike, _opt_type,
            )
            return
        if _chain_age is not None and _chain_age > _STALE_HARD_BLOCK_SECS:
            logger.error(
                "[PAPER] STALENESS HARD BLOCK: user=%s %s %d%s — "
                "chain_age=%.0fs (>%ds limit). "
                "Refusing new fill. Service restart may be required to refresh chain.",
                user_id, symbol, _strike, _opt_type,
                _chain_age, _STALE_HARD_BLOCK_SECS,
            )
            return
        if not _resolved["ok"]:
            fetch_metrics.incr_fill_refusal(_resolved["reason"])
            logger.error(
                "[PAPER] FILL BLOCKED user=%s %s %d%s — reason=%s sources=[%s]",
                user_id, symbol, _strike, _opt_type, _resolved["reason"],
                _format_sources(_resolved["sources"]),
            )
            return
        # 2026-11-04 (live): this recorded the MAX source age, so every fill looked
        # ~90s stale in /api/health even when it filled on a 0s WS tick. The age of
        # the source actually used now comes straight from the resolver.
        # 2026-11-05 (live): the sample is recorded when the order row is written,
        # not here - this code runs for every user on every cycle, gated or not.
        _fill_age_secs = _resolved.get("age")
        _drift_pct = abs(_resolved["price"] - ltp) / max(ltp, 0.01) * 100
        if _drift_pct > 1:
            logger.info(
                "[PAPER] fill price resolved user=%s: payload=₹%.2f resolved=₹%.2f "
                "(drift %.1f%%, %s, sources=[%s])",
                user_id, ltp, _resolved["price"], _drift_pct, _resolved["reason"],
                _format_sources(_resolved["sources"]),
            )
        ltp = _normalize_ltp(_resolved["price"], symbol)
        # 2026-11-04 (A2 fix): the gates must judge the price we are about to fill
        # at, not the (possibly 30-180 s old) payload value.
        payload = {**payload, "ltp": ltp}
        _fill_source = _resolved.get("reason") or "unknown"
        _fill_age_ms = int(_fill_age_secs * 1000) if _fill_age_secs is not None else None
        # ─────────────────────────────────────────────────────────────────────

        # ── Safety gates 1-9 ──────────────────────────────────────────────────
        ok, reason = self._safety_check(cur, user_id, payload, cfg)
        if not ok:
            logger.info("[PAPER] blocked user=%s: %s", user_id, reason)
            return

        # ── Analytics-based TP / SL (strictly targets[0]) ─────────────────────
        # 2026-11-04 (P2): `tp_sl_mode` decides who owns the risk.
        #   managed (default) — analytics refines TP/SL (never widening the SL
        #                       beyond the user's default_sl_pct)
        #   fixed             — the engine uses the user's percentages verbatim
        _tp_sl_mode = str(cfg.get("tp_sl_mode") or "managed").lower()
        use_analytics = bool(cfg.get("use_analytics_tp_sl", True)) and _tp_sl_mode != "fixed"
        if use_analytics:
            tp1, tp2, tp3, sl_price, rr, source = _calc_tp_sl_from_analytics(
                payload.get("result", {}), ltp, cfg, is_short=is_short
            )
        else:
            tp1, sl_price = _pct_fallback_tp_sl(
                ltp, cfg, is_short=is_short, respect_user=(_tp_sl_mode == "fixed")
            )
            tp2 = tp3 = 0.0
            if is_short:
                rr = (ltp - tp1) / (sl_price - ltp) if (sl_price - ltp) > 0 else 0.0
            else:
                rr = (tp1 - ltp) / (ltp - sl_price) if (ltp - sl_price) > 0 else 0.0
            source = "CONFIG"

        # ── P2 at entry: the user's stop ceiling ──────────────────────────────
        if _tp_sl_mode == "managed":
            _p2_sl_pct = float(cfg.get("default_sl_pct") or 0)
            _capped_sl, _was_capped = _cap_stop_to_user_pct(ltp, sl_price, is_short, _p2_sl_pct)
            if _was_capped:
                _dist_before = abs(ltp - sl_price)
                sl_price = _capped_sl
                _gross = (ltp - tp1) if is_short else (tp1 - ltp)
                _cap = abs(ltp - sl_price)
                rr = (_gross / _cap) if _cap > 0 else rr
                logger.info(
                    "[PAPER] managed stop capped user=%s: analytics distance ₹%.2f "
                    "> user %.2f%% (₹%.2f) — SL=₹%.2f, R:R=%.2f",
                    user_id, _dist_before, _p2_sl_pct, _cap, sl_price, rr,
                )
                # The user's ceiling now outranks the engine's noise floor. Say so
                # loudly: a stop tighter than the floor will be shaken out by normal
                # spread, and that is the user's explicit configuration.
                try:
                    _floor = _min_distance_floor(ltp, 0.0, 0.0)
                except Exception:
                    _floor = 0.0
                if _floor and _cap < _floor:
                    logger.warning(
                        "[PAPER] user=%s stop ₹%.2f is INSIDE the noise floor ₹%.2f "
                        "(default_sl_pct=%.2f%% < %.2f%%) — honouring the user setting, "
                        "expect noise stops",
                        user_id, _cap, _floor, _p2_sl_pct, (_floor / ltp * 100.0) if ltp else 0.0,
                    )

        # ── TP/SL sanity: must satisfy TP > entry > SL > 0 (long) or
        # SL > entry > TP > 0 (short) ──────────────────────────────────────────
        _tp_sl_valid = (sl_price > ltp > tp1 > 0) if is_short else (tp1 > ltp > sl_price > 0)
        if ltp > 0 and not _tp_sl_valid:
            default_tp, default_sl = _pct_fallback_tp_sl(
                ltp, cfg, is_short=is_short, respect_user=(_tp_sl_mode == "fixed")
            )
            logger.warning(
                "[PAPER] TP/SL invalid for user=%s (tp=%.2f entry=%.2f sl=%.2f) — "
                "falling back to config defaults (tp=%.2f sl=%.2f)",
                user_id, tp1, ltp, sl_price, default_tp, default_sl,
            )
            tp1, sl_price = default_tp, default_sl
            tp2 = tp3 = 0.0
            if is_short:
                rr = (ltp - tp1) / (sl_price - ltp) if (sl_price - ltp) > 0 else 0.0
            else:
                rr = (tp1 - ltp) / (ltp - sl_price) if (ltp - sl_price) > 0 else 0.0
            source = "CONFIG_FALLBACK"

        # ── Gate 6: R:R filter ────────────────────────────────────────────────
        min_rr = float(cfg.get("min_rr_ratio", 1.0))
        if rr < min_rr:
            logger.info("[PAPER] blocked user=%s: R:R %.2f < min %.1f", user_id, rr, min_rr)
            return

        # ── Position sizing ───────────────────────────────────────────────────
        account   = _get_or_create_account(cur, user_id)
        available = float(account["virtual_balance"])

        _exp_date = _expiry_str_to_date(payload.get("expiry", ""))
        dte       = (_exp_date - datetime.now(IST).date()).days if _exp_date else 999

        lots = _calculate_lots(
            available, ltp, lot_size,
            payload["signal_score"], payload["adx"], cfg, dte,
            strike=payload["strike"], transactiontype=transactiontype,
        )

        # Win streak boost: +10% lots if last 3 trades are all wins
        if bool(cfg.get("win_streak_boost_enabled", False)) and bool(cfg.get("sizing_boost_enabled", False)):
            streak = _get_consecutive_wins(cur, user_id)
            if streak >= 3:
                lots = max(1, min(round(lots * 1.1), int(cfg["max_lots_per_order"])))
                logger.debug("[PAPER] Win streak %d: lots boosted user=%s", streak, user_id)

        if lots < 1:
            logger.info(
                "[PAPER] blocked user=%s: capital_per_signal_pct %.2f%% of %.0f = %.0f "
                "cannot afford one lot at %.2f (need %.0f)",
                user_id, float(cfg.get("capital_per_signal_pct") or 0), available,
                available * float(cfg.get("capital_per_signal_pct") or 0) / 100,
                ltp, ltp * lot_size,
            )
            return

        # Constraining resource: margin for a short (written) position,
        # premium cost for a long — matches _calculate_lots's own branch.
        trade_cost = _short_margin_required(payload["strike"], lot_size, lots) if is_short else ltp * lots * lot_size
        if trade_cost > available:
            logger.debug("[PAPER] blocked user=%s: insufficient capital %.0f < %.0f",
                        user_id, available, trade_cost)
            return

        # ── Gate 10: Max single trade potential loss ──────────────────────────
        potential_loss = abs(ltp - sl_price) * lots * lot_size
        max_loss_pct   = float(cfg.get("max_single_trade_loss_pct", 2.0))
        max_loss_amt   = available * max_loss_pct / 100
        if potential_loss > max_loss_amt:
            logger.info("[PAPER] blocked user=%s: single trade loss ₹%.0f > limit ₹%.0f",
                       user_id, potential_loss, max_loss_amt)
            return

        # ── Gate 11: OI Microstructure confirmation ──────────────────────────
        oi_verdict = _get_oi_gate_verdict(symbol, payload.get("signal_direction", ""))
        if oi_verdict == "OPPOSE":
            logger.info(
                "[PAPER] Gate11 OI-OPPOSE: user=%s %s %s — entry queued as pending",
                user_id, symbol, payload.get("signal_direction", ""),
            )
            create_order(
                cur=cur,
                user_id=user_id,
                symbol=symbol,
                strike=payload["strike"],
                option_type=payload["option_type"],
                expiry=payload["expiry"],
                lots=lots,
                lot_size=lot_size,
                limit_price=ltp,
                stoploss=sl_price,
                target_price=tp1,
                tp2_price=tp2,
                tp3_price=tp3,
                original_sl=sl_price,
                rr_at_entry=round(rr, 4),
                tp_sl_source=source,
                order_source="ALGO",
                ordertype="MARKET",
                signal_id=payload["signal_id"],
                signal_score=payload["signal_score"],
                signal_direction=payload["signal_direction"],
                adx_at_signal=payload["adx"],
                fill_immediately=False,  # no balance deduction until OI confirms
                transactiontype=transactiontype,
                fill_source=_fill_source,
                fill_age_ms=_fill_age_ms,
            )
            fetch_metrics.observe_fill(_fill_age_secs)
            return

        # ── Latency injection: record realistic execution delay (50-200ms) ──────
        # Do NOT sleep — this function runs inside the outer _dispatch_to_all_users
        # DB connection; sleeping holds the connection slot for every user in the loop.
        latency_ms = random.randint(50, 200)

        # ── Place MARKET order (immediate fill) ───────────────────────────────
        create_order(
            cur=cur,
            user_id=user_id,
            symbol=symbol,
            strike=payload["strike"],
            option_type=payload["option_type"],
            expiry=payload["expiry"],
            lots=lots,
            lot_size=lot_size,
            limit_price=ltp,
            stoploss=sl_price,
            target_price=tp1,
            tp2_price=tp2,
            tp3_price=tp3,
            original_sl=sl_price,
            rr_at_entry=round(rr, 4),
            tp_sl_source=source,
            order_source="ALGO",
            ordertype="MARKET",
            signal_id=payload["signal_id"],
            signal_score=payload["signal_score"],
            signal_direction=payload["signal_direction"],
            adx_at_signal=payload["adx"],
            fill_immediately=True,
            fill_price=ltp,
            fill_latency_ms=latency_ms,
            transactiontype=transactiontype,
            fill_source=_fill_source,
            fill_age_ms=_fill_age_ms,
        )
        fetch_metrics.observe_fill(_fill_age_secs)
        logger.info(
            "[PAPER] ALGO order: user=%s %s %d%s x%dL @ ₹%.2f "
            "TP=₹%.2f SL=₹%.2f R:R=%.2f latency=%dms src=%s",
            user_id, symbol, payload["strike"], payload["option_type"],
            lots, ltp, tp1, sl_price, rr, latency_ms, source,
        )

    def _maybe_update_existing_position(self, cur, payload: dict, cfg: dict) -> None:
        """
        Strike-matched TP/SL refresh: raises TP and SL for the open ALGO position
        whose strike + option_type exactly match the current signal.

        Rules (applied independently for TP and SL):
          • Strike-bound (P0 fix): only updates positions matching the current signal's
            strikeprice + optiontype — prevents 24000CE analytics contaminating 23900CE.
          • Upward-only: never lowers TP or SL dynamically.
          • 4-point noise gate: skips changes < 4 pts (filters bid/ask noise).
          • Stops once trailing_active = True: trailing engine owns SL at that point;
            TP is locked so the trade isn't chasing a moving target while trailing.
        """
        result = payload.get("result") or {}
        if not result:
            return
        user_id       = str(cfg["user_id"])
        signal_strike = float(payload.get("strike", 0))
        signal_opt    = str(payload.get("option_type", "")).upper()
        is_short      = _is_short(payload.get("transactiontype", "BUY"))

        cur.execute(
            """
            SELECT id, fill_price, stoploss, target_price, signal_score,
                   tp_sl_source, trailing_active
            FROM paper_orders
            WHERE user_id = %s AND symbol = %s AND signal_direction = %s
              AND strikeprice = %s AND optiontype = %s
              AND status = 'open' AND order_source = 'ALGO'
            """,
            (user_id, payload["symbol"], payload["signal_direction"],
             signal_strike, signal_opt),
        )
        ltp = float(payload.get("ltp", 0))

        # 2026-11-04 (P2): in 'fixed' mode the engine never rewrites an open
        # position's TP/SL - the user's numbers are the contract.
        if str(cfg.get("tp_sl_mode") or "managed").lower() == "fixed":
            return

        # Managed mode: never widen the stop beyond the user's own risk budget.
        _user_sl_pct = float(cfg.get("default_sl_pct") or 0) or None

        for order in cur.fetchall():
            fill_price = float(order["fill_price"] or 0)
            if fill_price <= 0:
                continue

            trailing_active = bool(order.get("trailing_active"))
            current_tp  = float(order["target_price"] or 0)
            current_sl  = float(order["stoploss"]     or 0)
            current_src = str(order.get("tp_sl_source") or "CONFIG")

            # Read directly from trade_structure (always current-cycle analytics,
            # never the frozen entry-time exit_strategy) so the open position tracks
            # the live model state on every 10s refresh cycle.
            ts        = result.get("trade_structure") or {}
            new_tp    = float(ts.get("target_price")    or 0)
            new_sl    = float(ts.get("stop_loss_price") or 0)
            tp_source = str(ts.get("target_source")     or "ANALYTICS_TS")
            # Same sanity bounds as _calc_tp_sl_from_analytics
            if new_tp and ((new_tp < fill_price * 0.5) if is_short else (new_tp > fill_price * 1.5)):
                new_tp = 0.0
            if new_sl and ((new_sl <= fill_price * 1.03) if is_short else (new_sl < fill_price * 0.02 or new_sl >= fill_price * 0.97)):
                new_sl = 0.0
            # 2026-11-04 (P2): the analytics stop may tighten but never risk more
            # than the user configured in default_sl_pct.
            if new_sl and _user_sl_pct:
                _risk_cap = fill_price * _user_sl_pct / 100.0
                new_sl = (min(new_sl, fill_price + _risk_cap) if is_short
                          else max(new_sl, fill_price - _risk_cap))

            # ── TP: always runs, even after trailing activates.
            # Rules:
            #   • Analytics ↔ CONFIG: analytics always wins regardless of direction
            #     (CONFIG/UI defaults are often wildly wrong — 80% fallback, UI 1.80× preset).
            #     No noise gate applied here — we WANT to correct bad defaults immediately.
            #   • Analytics → Analytics: upward-only, 4-pt noise gate
            #     (prevents minor recalculation noise from yo-yoing a legitimate TP)
            #   • CONFIG → CONFIG: upward-only (safety — don't widen on recalc)
            _src_is_analytics = tp_source not in ("CONFIG", "CONFIG_FALLBACK")
            _cur_is_config    = current_src in ("CONFIG", "CONFIG_FALLBACK")
            _tp_valid_direction = (new_tp < fill_price) if is_short else (new_tp > fill_price)
            _tp_refines = (current_tp - new_tp) >= 2.0 if is_short else (new_tp - current_tp) >= 2.0
            _should_update_tp = (
                _tp_valid_direction
                and (
                    (_src_is_analytics and _cur_is_config)               # analytics replaces CONFIG — always, any direction
                    or (_src_is_analytics and _tp_refines)  # analytics refines toward profit, 2-pt gate
                    # CONFIG_FALLBACK is intentionally excluded: it fires at default_tp_pct (80%)
                    # whenever analytics is temporarily unavailable, and must never be allowed
                    # to overwrite a lower but correct analytics TP during a refresh cycle.
                )
            )
            if _should_update_tp:
                cur.execute(
                    "UPDATE paper_orders SET target_price = %s, tp_sl_source = %s, updated_at = NOW() WHERE id = %s",
                    (new_tp, tp_source, order["id"]),
                )
                _log_event(cur, order["id"], user_id, "TP_UPDATED", {
                    "old_tp": current_tp, "new_tp": new_tp,
                    "source": tp_source, "score": payload["signal_score"],
                })
                logger.info("[PAPER] TP upgraded order=%d: ₹%.2f → ₹%.2f (src=%s)",
                            order["id"], current_tp, new_tp, tp_source)

            # ── SL: upward-only, 2-pt gate — PAUSED once trailing activates.
            # After trailing_active = True, the trailing engine owns SL exclusively.
            # Competing updates from model state would undercut or fight the trail.
            # 2026-07-10: also requires the position to be in genuine profit
            # (ltp > fill_price). compute_trade_structure() recomputes its SL fresh
            # off the CURRENT spot/ATR every cycle, not anchored to entry — on a
            # flat or losing trade this naturally drifts tighter over time as
            # structure/ATR is re-measured from today's price, silently eroding a
            # wide, correct entry-time invalidity level into a noise-level stop
            # with zero relation to the trade actually moving favorably. Real
            # trailing (_maybe_trail_sl, above) already owns the legitimate
            # in-profit tightening case — this path must not duplicate/precede it
            # on a trade that isn't winning.
            _sl_valid_direction = (new_sl > fill_price) if is_short else (new_sl < fill_price)
            _sl_refines = (current_sl - new_sl) >= 2.0 if is_short else (new_sl - current_sl) >= 2.0
            # 2026-11-02: require a genuine 1% profit before the model-state SL
            # is allowed to overwrite the entry SL. Previously any positive
            # tick qualified, which let a structure recomputed from a *new*
            # spot erode a wide, correct entry stop on a trade that had barely
            # moved — the SL then belonged to a different market than the entry.
            _profit_pct = (((fill_price - ltp) if is_short else (ltp - fill_price))
                           / fill_price * 100) if fill_price > 0 else 0.0
            _in_profit = _profit_pct >= 1.0
            if (not trailing_active and new_sl > 0 and _sl_valid_direction
                    and _sl_refines and _in_profit):
                cur.execute(
                    "UPDATE paper_orders SET stoploss = %s, updated_at = NOW() WHERE id = %s",
                    (new_sl, order["id"]),
                )
                _log_event(cur, order["id"], user_id, "SL_UPDATED_DYNAMIC", {
                    "old_sl": current_sl, "new_sl": new_sl,
                    "source": tp_source, "score": payload["signal_score"],
                })
                logger.info("[PAPER] SL dynamic upgrade order=%d: ₹%.2f → ₹%.2f",
                            order["id"], current_sl, new_sl)

    # ─────────────────────────────────────────────────────────────────────────
    # SAFETY CHECKS (Gates 1-9)
    # ─────────────────────────────────────────────────────────────────────────

    def _safety_check(self, cur, user_id: str, payload: dict, cfg: dict) -> tuple[bool, str]:
        score     = payload["signal_score"]
        symbol    = payload["symbol"]
        strike    = payload["strike"]
        opt       = payload["option_type"]
        now_ist   = datetime.now(IST)
        now_time  = now_ist.time()

        # Gate 0: Revenge-trading cooldown timer
        cooldown_until = cfg.get("revenge_cooldown_until")
        if cooldown_until is not None:
            if isinstance(cooldown_until, str):
                cooldown_until = datetime.fromisoformat(cooldown_until)
            if cooldown_until.tzinfo is None:
                cooldown_until = IST.localize(cooldown_until)
            if now_ist < cooldown_until:
                remaining = int((cooldown_until - now_ist).total_seconds() / 60)
                return False, (
                    f"revenge cooldown active — {remaining} min remaining "
                    f"(resets at {cooldown_until.astimezone(IST).strftime('%H:%M')} IST)"
                )
            else:
                # Cooldown expired — clear it
                cur.execute(
                    "UPDATE paper_auto_config SET revenge_cooldown_until = NULL WHERE user_id = %s",
                    (user_id,),
                )

        # Gate 7A: No entries before market opens (midnight–09:15 IST).
        # Gates 7 and 8 together cover 09:15–10:15 and 15:00+ but left this
        # pre-market window completely unprotected.  Signals can arrive at any
        # time from the 180s cycle, so without this check a trade could fill
        # at 02:00 IST against overnight chain data.
        if now_time < _MARKET_OPEN_TIME:
            return False, f"pre-market (IST {now_time.strftime('%H:%M')}, market opens 09:15)"

        # Gate 7: No entries in first 60 minutes of market (9:15-10:15)
        # Empirically: 09:15-10:15 window = 0–50% win rate, -₹197K total across
        # 23 real ALGO trades. Opening noise + stale overnight chain data = bad fills.
        if _MARKET_OPEN_TIME <= now_time < _OPENING_NOISE_END:
            return False, f"no entries before {_OPENING_NOISE_END} (opening noise window)"

        # Gate 8: No new entries at or after 3:00 PM
        if now_time >= _NO_NEW_ENTRY_TIME:
            return False, f"no new entries at or after 15:00 IST (got {now_time.strftime('%H:%M')})"

        # Gate 8B: stale candles. ADX/ATR/structure are computed from
        # intraday_candles_5m + the in-memory live bar. On 2026-11-02 the candle
        # REST feed was rejected all morning, so Gate 13 was evaluating a
        # five-hour-old ADX. If the newest bar is more than 10 minutes old
        # during the session, no direction can be justified.
        try:
            _cache = engine_state.cache
            _sc = _cache.symbols.get(symbol) if _cache else None
            if _sc is not None and not getattr(_sc, "ohlc", None) is None and not _sc.ohlc.empty:
                from src.utils import clock as _clock
                _last_bar = _sc.ohlc["time"].iloc[-1]
                _bar_age = _clock.age_secs(_last_bar, assume_tz=IST)
                if _bar_age is not None and _bar_age > 600:
                    return False, (
                        f"STALE_CANDLES: last 5m bar is {_bar_age/60:.0f} min old "
                        f"(>10 min) — indicators cannot be trusted"
                    )
        except Exception as _candle_err:
            logger.debug("[PAPER] candle freshness check skipped: %s", _candle_err)

        # DTE for expiry-aware gates
        _exp_date = _expiry_str_to_date(payload.get("expiry", ""))
        dte = (_exp_date - now_ist.date()).days if _exp_date else 999

        # Gate 1: Minimum signal score — raised on expiry day when expiry_day_min_score is set
        expiry_min = float(cfg.get("expiry_day_min_score") or 0)
        min_score  = expiry_min if (dte == 0 and expiry_min > 0) else float(cfg["min_signal_score"])
        if score < min_score:
            label = "expiry-day" if (dte == 0 and expiry_min > 0) else "min"
            return False, f"score {score:.0f} < {label} score {min_score:.0f}"

        # Gate 2: Max concurrent open positions
        cur.execute(
            "SELECT COUNT(*) AS cnt FROM paper_orders WHERE user_id = %s AND status = 'open'",
            (user_id,),
        )
        if cur.fetchone()["cnt"] >= int(cfg["max_concurrent_orders"]):
            return False, "max concurrent orders reached"

        # Gate 3: No duplicate at the exact same strike + option type. Checks
        # ANY order_source (not just ALGO) — an ALGO signal must not stack a
        # second position on top of one the user already opened manually at
        # the same strike, and vice versa (see the MANUAL-side check added to
        # open_position/place_manual_order in routes_paper_trading.py).
        cur.execute(
            """
            SELECT COUNT(*) AS cnt FROM paper_orders
            WHERE user_id = %s AND symbol = %s
              AND strikeprice = %s AND optiontype = %s
              AND status IN ('open', 'open pending')
            """,
            (user_id, symbol, float(strike), opt),
        )
        if cur.fetchone()["cnt"] > 0:
            return False, f"already open position at {symbol} {strike}{opt}"

        # Gate 3B: Exit-type-aware per-strike cooldown, with a thesis-aware bypass.
        # SL_HIT uses loss_cooldown_secs (longer — be cautious after a loss).
        # Profitable exits (TARGET_HIT, BREAKEVEN_HIT, etc.) use profit_cooldown_secs —
        # unless the prior exit was one of _THESIS_INTACT_EXITS, in which case a bounded,
        # immediate re-entry is allowed instead of waiting out the flat cooldown (see
        # CLAUDE.md "Entry Decision Engine research" for the reasoning).
        cur.execute(
            """
            SELECT exit_reason FROM paper_orders
            WHERE user_id = %s AND symbol = %s
              AND strikeprice = %s AND optiontype = %s
              AND order_source = 'ALGO' AND status = 'complete'
            ORDER BY closed_at DESC LIMIT 1
            """,
            (user_id, symbol, float(strike), opt),
        )
        _last_close = cur.fetchone()
        if _last_close:
            _exit_reason = (_last_close.get("exit_reason") or "")

            _bypass_cooldown = False
            if _exit_reason in _THESIS_INTACT_EXITS:
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM paper_orders
                    WHERE user_id = %s AND symbol = %s
                      AND strikeprice = %s AND optiontype = %s
                      AND order_source = 'ALGO'
                      AND DATE(created_at AT TIME ZONE 'Asia/Kolkata') = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                    """,
                    (user_id, symbol, float(strike), opt),
                )
                _same_strike_today = cur.fetchone()["cnt"]
                if _same_strike_today < _THESIS_REENTRY_CAP:
                    _oi_verdict = _get_oi_gate_verdict(symbol, payload.get("signal_direction", ""))
                    if _oi_verdict != "OPPOSE":
                        _bypass_cooldown = True
                        logger.info(
                            "[PAPER] thesis-aware re-entry: user=%s %s %s%s — skipping cooldown "
                            "(prior exit=%s, re-entry %d/%d, OI verdict=%s)",
                            user_id, symbol, strike, opt, _exit_reason,
                            _same_strike_today, _THESIS_REENTRY_CAP, _oi_verdict,
                        )

            if not _bypass_cooldown:
                _cooldown_secs = (
                    int(float(cfg.get("loss_cooldown_secs") or 600))
                    if _exit_reason in ("SL_HIT", "MAX_LOSS_EXIT")
                    else int(float(cfg.get("profit_cooldown_secs") or 180))
                )
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM paper_orders
                    WHERE user_id = %s AND symbol = %s
                      AND strikeprice = %s AND optiontype = %s
                      AND order_source = 'ALGO' AND status = 'complete'
                      AND closed_at > NOW() - (%s * INTERVAL '1 second')
                    """,
                    (user_id, symbol, float(strike), opt, _cooldown_secs),
                )
                if cur.fetchone()["cnt"] > 0:
                    return False, (
                        f"cooldown {_cooldown_secs}s active for {symbol} {strike}{opt} "
                        f"(last: {_exit_reason})"
                    )

        # Gate 3C: Max daily ALGO trades per strike (prevents unlimited same-strike recycling)
        _max_daily = int(float(cfg.get("max_daily_algo_trades") or 0))
        if _max_daily > 0:
            cur.execute(
                """
                SELECT COUNT(*) AS cnt FROM paper_orders
                WHERE user_id = %s AND symbol = %s
                  AND strikeprice = %s AND optiontype = %s
                  AND order_source = 'ALGO'
                  AND DATE(created_at AT TIME ZONE 'Asia/Kolkata') = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                """,
                (user_id, symbol, float(strike), opt),
            )
            if cur.fetchone()["cnt"] >= _max_daily:
                return False, (
                    f"max {_max_daily} ALGO trades/day reached for {symbol} {strike}{opt}"
                )

        # Gate 4: Daily loss limit
        # Uses start-of-day balance as the denominator for consistency with the
        # daily target check — stable reference so the same ₹ loss reads as the
        # same % regardless of intraday balance fluctuations.
        cur.execute(
            """
            SELECT COALESCE(SUM(pnl), 0) AS daily_pnl
            FROM paper_orders
            WHERE user_id = %s AND status = 'complete'
              AND DATE(closed_at AT TIME ZONE 'Asia/Kolkata') = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
            """,
            (user_id,),
        )
        today_pnl = float(cur.fetchone()["daily_pnl"] or 0)
        if today_pnl < 0:
            acct    = _get_or_create_account(cur, user_id)
            current_balance = float(acct["virtual_balance"])
            start_of_day_balance = current_balance - today_pnl  # today_pnl is negative here
            loss_pct = abs(today_pnl) / max(start_of_day_balance, 1) * 100
            if loss_pct >= float(cfg["max_daily_loss_pct"]):
                return False, f"daily loss {loss_pct:.1f}% ≥ limit {cfg['max_daily_loss_pct']}%"

        # Gate 4B: Max drawdown from peak equity
        # Uses equity = cash + unrealized P&L so that open positions' current
        # value is counted, preventing a false drawdown trigger when premium
        # was legitimately debited for a position still holding value.
        max_dd = float(cfg.get("max_drawdown_pct", 20.0))
        if max_dd > 0:
            acct = _get_or_create_account(cur, user_id)
            peak = float(acct.get("peak_balance") or INITIAL_VIRTUAL_BALANCE)
            cash = float(acct["virtual_balance"])
            equity = cash + _calc_unrealized_pnl(cur, user_id)
            if peak > 0:
                dd_pct = (peak - equity) / peak * 100
                if dd_pct >= max_dd:
                    return False, f"max drawdown {dd_pct:.1f}% ≥ limit {max_dd}%"

        # Gate 5: Post-SL safety — after SL_HIT in this symbol, require higher score
        post_sl_cooldown  = int(float(cfg.get("post_sl_cooldown_secs") or 600))
        post_sl_threshold = float(cfg.get("post_sl_score_threshold") or 95.0)
        cur.execute(
            """
            SELECT MAX(closed_at) AS last_sl_hit
            FROM paper_orders
            WHERE user_id = %s AND symbol = %s AND exit_reason = 'SL_HIT'
              AND closed_at > NOW() - (%s * INTERVAL '1 second')
            """,
            (user_id, symbol, post_sl_cooldown),
        )
        row = cur.fetchone()
        if row and row["last_sl_hit"] and score < post_sl_threshold:
            return False, (
                f"post-SL safety: need score≥{post_sl_threshold:.0f}, "
                f"got {score:.0f} (recent SL hit on {symbol})"
            )

        # Gate 9: Max consecutive losses TODAY — cross-day losses don't count
        max_consec = int(float(cfg.get("max_consecutive_losses") or 3))
        cur.execute(
            """
            SELECT pnl FROM paper_orders
            WHERE user_id = %s AND status = 'complete'
              AND DATE(closed_at AT TIME ZONE 'Asia/Kolkata') = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
            ORDER BY closed_at DESC LIMIT %s
            """,
            (user_id, max_consec + 1),
        )
        consec_losses = 0
        for r in cur.fetchall():
            if float(r["pnl"] or 0) < 0:
                consec_losses += 1
            else:
                break
        if consec_losses >= max_consec:
            cooldown_hours = float(cfg.get("revenge_cooldown_hours", 2.0))
            cooldown_until = now_ist + timedelta(hours=cooldown_hours)
            cur.execute(
                "UPDATE paper_auto_config SET revenge_cooldown_until = %s WHERE user_id = %s",
                (cooldown_until, user_id),
            )
            logger.info(
                "[PAPER] Gate 9: %d consecutive losses — revenge cooldown %.1fh until %s user=%s",
                consec_losses, cooldown_hours, cooldown_until.strftime("%H:%M"), user_id,
            )
            return False, (
                f"max consecutive losses ({consec_losses}) hit — "
                f"auto-exec paused for {cooldown_hours:.0f}h (until "
                f"{cooldown_until.strftime('%H:%M')} IST)"
            )

        # Gate 12: Trend Exhaustion Freeze — two complementary conditions,
        # whichever lasts longer:
        #
        # 12a (original): ADX still elevated → block same (symbol, signal_direction)
        #     until ADX drops back below 45.  Self-clearing by construction.
        #
        # 12b (new): 30-minute time window after the last TREND_EXHAUSTION_EXIT.
        #     Empirical basis: post-exhaustion re-entries within 30 min average
        #     -₹13,278/trade vs -₹1,655 for clean trades.  The 30-min window
        #     covers the ADX decay period (55→37 takes 10-30 min) during which
        #     the market has already reversed but the signal hasn't caught up.
        #     Only fires when exhaustion dict is non-empty (real engine payloads
        #     always have this; default test payloads with result={} don't, so
        #     existing test cursor sequences stay unaffected).
        _EXHAUSTION_COOLDOWN_MINS = 30
        if bool(cfg.get("exhaustion_exit_enabled", True)):
            exhaustion = (payload.get("result") or {}).get("exhaustion") or {}
            adx_elevated = exhaustion.get("status") == "EXHAUSTION"

            if adx_elevated:
                # 12a: ADX still > 45 — block if any exhaustion exit happened today.
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM paper_orders
                    WHERE user_id = %s AND symbol = %s AND signal_direction = %s
                      AND exit_reason = 'TREND_EXHAUSTION_EXIT'
                      AND DATE(closed_at AT TIME ZONE 'Asia/Kolkata') = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                    """,
                    (user_id, symbol, payload.get("signal_direction", "")),
                )
                if cur.fetchone()["cnt"] > 0:
                    return False, (
                        f"trend exhaustion freeze: {payload.get('signal_direction', '')} was exited on "
                        f"ADX exhaustion (ADX {exhaustion.get('adx_level', '?')}) — frozen until ADX clears"
                    )

            elif bool(exhaustion):
                # 12b: ADX has dipped back below 45, but enforce minimum cooldown.
                # Only runs when the signal payload contains exhaustion data (all
                # real engine signals do). closed_at is UTC timestamptz; NOW()
                # comparison is timezone-safe.
                cur.execute(
                    """
                    SELECT MAX(closed_at) AS last_exit FROM paper_orders
                    WHERE user_id = %s AND symbol = %s AND signal_direction = %s
                      AND exit_reason = 'TREND_EXHAUSTION_EXIT'
                      AND closed_at >= NOW() - INTERVAL '%s minutes'
                      AND DATE(closed_at AT TIME ZONE 'Asia/Kolkata') = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                    """,
                    (user_id, symbol, payload.get("signal_direction", ""), _EXHAUSTION_COOLDOWN_MINS),
                )
                row = cur.fetchone()
                last_exit = row["last_exit"] if row else None
                if last_exit is not None:
                    import math
                    elapsed_secs = (datetime.now(tz=last_exit.tzinfo) - last_exit).total_seconds()
                    remaining = math.ceil((_EXHAUSTION_COOLDOWN_MINS * 60 - elapsed_secs) / 60)
                    return False, (
                        f"trend exhaustion cooldown: {remaining}m remaining "
                        f"(ADX now {exhaustion.get('adx_level', '?')}, was elevated)"
                    )

        # Gate 13: Block DIRECTIONAL entries in ranging (low-ADX) markets.
        # Gate 13 / 13B: ADX sweet-spot gate.  No DB query — ADX is in the
        # in-memory signal payload which is always present at dispatch time.
        # THETA trades are excluded — premium selling is profitable in ranges
        # AND in exhausted high-ADX markets (theta decay is the mechanism).
        _signal_dir = payload.get("signal_direction", "")
        if _signal_dir in ("BUY_CE", "BUY_PE"):
            # adx_15m lives inside result["hybrid_adx"], not at the top level of result.
            _result = payload.get("result") or {}
            _adx_live = float(
                (_result.get("hybrid_adx") or {}).get("adx_15m")
                or _result.get("adx_15m")  # legacy fallback
                or 0
            )
            if _adx_live < _MIN_ADX_DIRECTIONAL:
                return False, (
                    f"Gate 13: ADX {_adx_live:.1f} < {_MIN_ADX_DIRECTIONAL:.0f} "
                    f"(ranging market — DIRECTIONAL blocked until ADX≥{_MIN_ADX_DIRECTIONAL:.0f})"
                )
            if _adx_live > _MAX_ADX_DIRECTIONAL:
                return False, (
                    f"Gate 13B: ADX {_adx_live:.1f} > {_MAX_ADX_DIRECTIONAL:.0f} "
                    f"(approaching/in exhausted trend — DIRECTIONAL blocked)"
                )

        return True, ""

    # ─────────────────────────────────────────────────────────────────────────
    # MONITORING: fill PENDING limit orders
    # ─────────────────────────────────────────────────────────────────────────

    def _check_pending_orders(self, cur) -> None:
        """Fill MANUAL limit orders where LTP ≤ limit price; expire stale ones."""
        cur.execute(
            """
            SELECT id, user_id, symbol, strikeprice, optiontype,
                   quantity, price, stoploss, target_price, lots, lotsize,
                   transactiontype
            FROM paper_orders
            WHERE status = 'open pending' AND order_source = 'MANUAL'
              AND created_at > NOW() - INTERVAL '30 minutes'
            """
        )
        for order in cur.fetchall():
            raw_ltp = _get_live_ltp(order["symbol"], int(float(order["strikeprice"])), order["optiontype"])
            if raw_ltp is not None:
                ltp = _normalize_ltp(raw_ltp, order["symbol"])
                limit_met = ltp >= float(order["price"]) if _is_short(order) else ltp <= float(order["price"])
                if limit_met:
                    # 2026-07-10 fix: Gate 2 (max concurrent open positions) was
                    # only checked at pending-order CREATION time, never
                    # re-checked at FILL time. A user under the cap when
                    # several pending orders were created (across different
                    # strikes, each individually cap-compliant at that moment)
                    # could end up with more than max_concurrent_orders open
                    # positions if those pending orders later filled together —
                    # no evidence this has happened yet (checked live history,
                    # zero violations), but the fix is cheap and directly
                    # protects Gate 2's entire purpose. Skips (leaves pending
                    # for a later retry) rather than cancelling outright.
                    if not _under_concurrent_cap(cur, order["user_id"]):
                        continue
                    _fill_order(cur, order, ltp)

        cur.execute(
            """
            UPDATE paper_orders
            SET status = 'cancelled', orderstatus = 'cancelled',
                exit_reason = 'EXPIRED', updatetime = %s
            WHERE status = 'open pending' AND order_source = 'MANUAL'
              AND created_at <= NOW() - INTERVAL '30 minutes'
            """,
            (_now_str(),),
        )

        # ── OI-gated ALGO pending orders: fill when OI confirms ──────────────
        cur.execute(
            """
            SELECT id, user_id, symbol, strikeprice, optiontype,
                   quantity, price, stoploss, target_price, lots, lotsize,
                   signal_direction, transactiontype
            FROM paper_orders
            WHERE status = 'open pending' AND order_source = 'ALGO'
              AND created_at > NOW() - INTERVAL '5 minutes'
            """
        )
        for order in cur.fetchall():
            verdict = _get_oi_gate_verdict(
                order["symbol"], order.get("signal_direction") or ""
            )
            if verdict in ("CONFIRM", "NEUTRAL"):
                raw_ltp = _get_live_ltp(
                    order["symbol"],
                    int(float(order["strikeprice"])),
                    order["optiontype"],
                )
                if raw_ltp:
                    # Same Gate 2 re-check as the MANUAL pending path above.
                    if not _under_concurrent_cap(cur, order["user_id"]):
                        continue
                    fill_ltp = _normalize_ltp(raw_ltp, order["symbol"])
                    _fill_order(cur, order, fill_ltp)
                    logger.info(
                        "[PAPER] OI gate confirmed: order=%d %s %s @ ₹%.2f (verdict=%s)",
                        order["id"], order["symbol"],
                        order.get("signal_direction", ""), fill_ltp, verdict,
                    )

        # Expire OI-pending ALGO orders that waited > 5 min with no confirmation
        cur.execute(
            """
            UPDATE paper_orders
            SET status = 'cancelled', orderstatus = 'cancelled',
                exit_reason = 'OI_GATE_TIMEOUT', updatetime = %s
            WHERE status = 'open pending' AND order_source = 'ALGO'
              AND created_at <= NOW() - INTERVAL '5 minutes'
            """,
            (_now_str(),),
        )

    # ─────────────────────────────────────────────────────────────────────────
    # MONITORING: exit on TP / SL / EOD + trail SL upward
    # ─────────────────────────────────────────────────────────────────────────

    def _check_open_orders(self, cur, user_cfgs: dict) -> None:
        """
        For each open (filled) position — evaluated in this order:
          1. Friday EOD (15:15)
          2. Expiry-day auto-close (14:30)
          3. EOD square-off (15:20)
          4. TP hit
          5. SL hit
          6. Pre-EOD partial-profit exit (15:00–15:14, ≥50% towards TP)
        3.5. Trend exhaustion exit (unconditional, any P&L — see Gate 12)
          7. ITM delta exit (delta > 0.8, DTE ≤ 2)
          8. Breakeven SL move
          9. Trailing SL update
         10. OI exhaustion SL tighten
        """
        now_ist     = datetime.now(IST)
        today       = now_ist.date()
        now_time    = now_ist.time()
        is_eod      = now_time >= _EOD_SQUAREOFF_TIME
        is_friday   = now_ist.weekday() == 4   # 0=Mon … 4=Fri
        is_fri_eod  = is_friday and now_time >= _FRIDAY_EOD_TIME
        is_pre_eod  = _PRE_EOD_START <= now_time < _PRE_EOD_END

        # Pre-fetch virtual balances so per-trade loss gate has account context.
        cur.execute("SELECT user_id, virtual_balance FROM paper_trading_accounts")
        _user_balances: dict = {str(r["user_id"]): float(r["virtual_balance"] or 0)
                                for r in cur.fetchall()}

        cur.execute(
            """
            SELECT id, user_id, symbol, strikeprice, optiontype,
                   fill_price, averageprice, stoploss, original_sl,
                   target_price, quantity, lots, lotsize,
                   signal_direction, order_source, trailing_active,
                   expirydate, transactiontype
            FROM paper_orders
            WHERE status = 'open'
            """
        )
        orders = cur.fetchall()

        for order in orders:
            symbol   = order["symbol"]
            strike   = int(float(order["strikeprice"]))
            opt_type = order["optiontype"]
            sl       = float(order["stoploss"] or 0)
            tp       = float(order["target_price"] or 0)
            fill     = float(order.get("fill_price") or order.get("averageprice") or 0)
            uid      = str(order["user_id"])
            cfg      = user_cfgs.get(uid, {})
            is_short = _is_short(order)

            # Parse expiry
            expiry_date = _expiry_str_to_date(order.get("expirydate", ""))
            dte = (expiry_date - today).days if expiry_date else 999

            raw_ltp = _get_live_ltp(symbol, strike, opt_type, order.get("expirydate"))

            # ── 1. Friday EOD — close before weekend ──────────────────────────
            if is_fri_eod:
                ltp = (_normalize_ltp(raw_ltp, symbol) if raw_ltp else fill) or fill
                _close_order(cur, order, ltp, "FRIDAY_EOD")
                continue

            # ── 2. Expiry day auto-close (30 min before EOD) ─────────────────
            if dte <= 0 and now_time >= _EXPIRY_CLOSE_TIME:
                ltp = (_normalize_ltp(raw_ltp, symbol) if raw_ltp else fill) or fill
                _close_order(cur, order, ltp, "EXPIRY_DAY_AUTO_CLOSE")
                continue

            # ── 3. Standard EOD square-off ───────────────────────────────────
            if is_eod:
                ltp = (_normalize_ltp(raw_ltp, symbol) if raw_ltp else fill) or fill
                _close_order(cur, order, ltp, "EOD_SQUARE_OFF")
                continue

            if raw_ltp is None:
                _BLIND_WARN  = 5   # ~50s  — escalate to error
                _BLIND_FLAG  = 20  # ~200s — covers one full chain refresh cycle
                _oid = order["id"]
                self._blind_ticks[_oid] = self._blind_ticks.get(_oid, 0) + 1
                _bt = self._blind_ticks[_oid]
                _blind_mins = float(cfg.get("blind_close_minutes") or 15)
                if _bt >= max(_BLIND_FLAG, int(_blind_mins * 60 / 10)):
                    # 2026-11-04 (P3): a position with no price for
                    # `blind_close_minutes` is closed explicitly as an ESTIMATE
                    # (last known price, else the fill). Leaving it open was the
                    # "trade never closes" complaint; silently flattening at 0
                    # P&L was the older one. This books the best known price and
                    # records BLIND_CLOSE_EST so the P&L stays auditable.
                    _est = self._last_ltp.get(_oid) or float(order.get("fill_price") or 0)
                    _close_order(cur, order, _est, "BLIND_CLOSE_EST")
                    _log_event(cur, order["id"], uid, "BLIND_CLOSE_EST", {
                        "blind_ticks": _bt, "estimated_price": _est,
                        "sl": sl, "tp": tp,
                    })
                    logger.error(
                        "[PAPER] BLIND_CLOSE_EST: order=%d %s %d%s had no price for %d "
                        "ticks (~%ds) - closed at estimated %.2f (SL=%.2f TP=%.2f)",
                        _oid, symbol, strike, opt_type, _bt, _bt * 10, _est, sl, tp,
                    )
                    self._blind_ticks.pop(_oid, None)
                    self._blind_flagged.discard(_oid)
                    self._last_ltp.pop(_oid, None)
                    continue
                if _bt >= _BLIND_FLAG:
                    # Flag it loudly before the watchdog fires; EOD/expiry
                    # square-off remains the hard backstop.
                    if _oid not in self._blind_flagged:
                        self._blind_flagged.add(_oid)
                        logger.error(
                            "[PAPER] POSITION UNMONITORED: order=%d %s %d%s has had no "
                            "price for %d ticks (~%ds). SL=%.2f TP=%.2f are NOT being "
                            "enforced. EOD/expiry square-off still applies.",
                            _oid, symbol, strike, opt_type, _bt, _bt * 10, sl, tp,
                        )
                else:
                    (logger.error if _bt >= _BLIND_WARN else logger.warning)(
                        "[PAPER] SL/TP BLIND [%d/%d ticks]: order=%d %s %d%s not in greeks_chain — "
                        "SL=%.2f TP=%.2f unmonitored",
                        _bt, _BLIND_FLAG, _oid, symbol, strike, opt_type, sl, tp,
                    )
                continue

            # Valid LTP received — reset blind-tick counter for this order
            self._blind_ticks.pop(order["id"], None)
            self._blind_flagged.discard(order["id"])
            ltp = _normalize_ltp(raw_ltp, symbol)

            # ── 3.5 Trend exhaustion exit (unconditional, any P&L) ────────────
            if self._maybe_exit_on_trend_exhaustion(cur, order, ltp, symbol, cfg):
                continue

            # ── Bad-tick sanity guard (slow path) ────────────────────────────
            # NOTE (2026-07-13, Phase 2): this guard rejects ltp < 10% of fill
            # regardless of direction. For a THETA/short position, a large
            # legitimate premium decay (the whole point of the trade) can
            # also fall below this threshold near expiry — not yet
            # re-verified against real short-position data; flagged for the
            # Phase 3 gate re-verification pass rather than changed blindly here.
            fill_price = float(order.get("fill_price") or 0)
            # 2026-11-04 (P3): the old guard rejected any price below 10% of the
            # entry, which is a *legitimate* outcome for a short (premium decay)
            # and for OTM contracts near expiry; a stale/bad tick then froze the
            # position's monitoring entirely. Reject only genuinely impossible
            # values: a non-positive price, or a >50x jump against the entry.
            if ltp <= 0.01 or (fill_price > 0 and ltp > fill_price * 50):
                logger.warning(
                    "[PAPER] BAD TICK (slow path) rejected: order=%d ltp=%.2f fill=%.2f "
                    "(implausible vs entry)", order["id"], ltp, fill_price,
                )
                continue
            self._last_ltp[order["id"]] = ltp

            # ── 3.6 Per-trade max loss on unrealized P&L ─────────────────────
            # Mirrors Gate 10's entry-time check but applied continuously so a
            # position that runs past the max-single-trade loss threshold is
            # force-exited, not just blocked at entry. Uses the same
            # max_single_trade_loss_pct config field (% of virtual_balance).
            # Does NOT block other trades — only applies a per-strike cooldown
            # via Gate 3B (same loss_cooldown_secs used after SL_HIT).
            _max_loss_pct = float(cfg.get("max_single_trade_loss_pct", 0) or 0)
            if _max_loss_pct > 0 and fill > 0:
                _v_balance = _user_balances.get(uid, 0)
                _max_loss_amt = _v_balance * _max_loss_pct / 100
                qty = int(order.get("quantity") or
                          int(order.get("lots", 1)) * int(order.get("lotsize", 1)))
                _unrealized = (ltp - fill) * qty if not is_short else (fill - ltp) * qty
                if _max_loss_amt > 0 and _unrealized <= -_max_loss_amt:
                    _close_order(cur, order, ltp, "MAX_LOSS_EXIT")
                    _log_event(cur, order["id"], uid, "MAX_LOSS_EXIT", {
                        "unrealized_pnl": round(_unrealized, 2),
                        "max_loss_limit": round(-_max_loss_amt, 2),
                        "ltp": ltp,
                    })
                    logger.info(
                        "[PAPER] MAX_LOSS_EXIT: order=%d user=%s %s %d%s "
                        "unrealized=₹%.0f limit=₹%.0f (%.1f%% of balance)",
                        order["id"], uid, symbol, strike, opt_type,
                        _unrealized, -_max_loss_amt, _max_loss_pct,
                    )
                    continue

            # ── 4. TP hit ─────────────────────────────────────────────────────
            _tp_hit, _tp_price, _tp_reason = _tp_exit(is_short, ltp, tp)
            if _tp_hit:
                if _tp_reason == "NEAR_TP_CAPTURE":
                    _log_event(cur, order["id"], uid, "NEAR_TP_CAPTURE", {
                        "observed_ltp": ltp, "target_price": tp,
                        "capture_pct": round(ltp / tp * 100, 2) if tp else None,
                    })
                _close_order(cur, order, _tp_price, _tp_reason)
                continue

            # ── 5. SL hit (BREAKEVEN_HIT if the SL was already at or above entry) ──
            # 2026-07-10 fix: was gated on trailing_active alone, but that flag
            # only means "_maybe_trail_sl or _maybe_move_to_breakeven has fired
            # at least once" — it says nothing about where the SL actually
            # ended up. _maybe_trail_sl's own trail formula (new_sl = ltp -
            # fill*distance_pct/100) lands BELOW entry whenever a user's
            # trailing_sl_distance_pct >= trailing_sl_trigger_pct (confirmed
            # live: 5 of 6 real configs have this, e.g. trigger=20/distance=30)
            # — so trailing_active was True while sl sat well below fill_price,
            # and real losing trades (down to -4.8%) got labeled BREAKEVEN_HIT
            # purely because the flag was set, contradicting this line's own
            # comment ("if the SL was already at or above entry"). Now checks
            # the actual stored SL against fill_price, matching the comment.
            if _is_sl_hit(is_short, ltp, sl):
                exit_reason = "BREAKEVEN_HIT" if _is_breakeven_locked(is_short, sl, fill_price) else "SL_HIT"
                # 2026-07-24: exit at STATED SL PRICE not live LTP (same fix as fast-path).
                # A real broker stop-loss order executes at/near the SL price.
                # Closing at LTP creates massive paper slippage from 180s chain
                # refresh gaps (orders 87/88: SL=220 → closed at 110, -₹345K error).
                _sl_exit = sl
                _close_order(cur, order, _sl_exit, exit_reason)
                continue

            # ── 5b. HOLD timeout check ─────────────────────────────────────────
            # Also enforced here (not only in _maybe_exit_on_hold) so the timer
            # fires even if no new HOLD signal arrives from the signal engine.
            with self._state_lock:
                hold_start = self._hold_start.get(symbol)
            if hold_start is not None:
                hold_mins = (now_ist - hold_start).total_seconds() / 60.0
                _hold_exit_mins = int(float(cfg.get("hold_exit_minutes") or 5))
                if hold_mins >= _hold_exit_mins:
                    _close_order(cur, order, ltp, "HOLD_TIMEOUT")
                    _log_event(cur, order["id"], uid, "HOLD_TIMEOUT", {
                        "hold_minutes": round(hold_mins, 1), "ltp": ltp,
                    })
                    logger.info(
                        "[PAPER] HOLD_TIMEOUT monitoring_tick: %s %.1fmin >= %dmin, "
                        "closing order=%d @ ₹%.2f",
                        symbol, hold_mins, _hold_exit_mins, order["id"], ltp,
                    )
                    continue

            # ── 6. Pre-EOD partial-profit exit ────────────────────────────────
            if is_pre_eod and fill > 0:
                # 2026-11-04 (B4): progress must be measured in the position's
                # own direction; the long formula was applied to shorts too.
                if is_short:
                    progress_pct = ((fill - ltp) / (fill - tp) * 100) if (fill - tp) > 0 else 0.0
                else:
                    progress_pct = ((ltp - fill) / (tp - fill) * 100) if (tp - fill) > 0 else 0.0
                if progress_pct >= 50.0:
                    _close_order(cur, order, ltp, "PRE_EOD_TP_PROGRESS")
                    _log_event(cur, order["id"], uid, "PRE_EOD_EXIT", {
                        "progress_pct": round(progress_pct, 1), "ltp": ltp, "tp": tp,
                    })
                    continue

            # ── 8-10. SL management (only for ALGO orders) ───────────────────
            if order.get("order_source") == "ALGO" and fill > 0:
                self._maybe_move_to_breakeven(cur, order, ltp, fill, sl, cfg)
                # Re-read sl in case breakeven moved it
                sl = float(order.get("stoploss") or sl)
                self._maybe_trail_sl(cur, order, ltp, fill, sl, cfg)
                self._maybe_exit_on_oi_exhaustion(cur, order, ltp, fill, symbol)
                self._maybe_tighten_on_exhaustion(cur, order, ltp, fill, sl, symbol)

        # 2026-11-04 (P6): expose how many positions are currently unmonitored.
        try:
            from scripts.engine.fetch_metrics import fetch_metrics as _fm
            _fm.set_blind_positions(len(self._blind_flagged))
        except Exception:
            pass

    def _maybe_exit_on_trend_exhaustion(
        self, cur, order: dict, ltp: float, symbol: str, cfg: dict
    ) -> bool:
        """
        Unconditional exit (regardless of P&L) when ADX-based trend
        exhaustion (calculate_exhaustion(), ADX > 45 — see
        src/strategies/generators/base_scorer.py) is active for this symbol.

        Toggle: exhaustion_exit_enabled (default True). When disabled,
        _maybe_tighten_on_exhaustion's existing ADX-trigger becomes the
        fallback — that mechanism only tightens SL on an in-profit position,
        the pre-existing behavior before this method was added.

        Applies to both DIRECTIONAL and THETA/short positions in this symbol
        — a violent trend move is reversal risk for a fresh long and
        breakout risk for a fresh theta-short alike. Gate 12 in
        _safety_check separately freezes re-entry in the SAME
        (symbol, signal_direction) until exhaustion clears.

        Returns True if the order was closed (caller should skip further
        checks on it this tick).
        """
        if not bool(cfg.get("exhaustion_exit_enabled", True)):
            return False
        with self._state_lock:
            result = self._last_result.get(symbol, {})
        exhaustion = result.get("exhaustion") or {}
        if exhaustion.get("status") != "EXHAUSTION":
            return False
        uid = str(order["user_id"])
        _close_order(cur, order, ltp, "TREND_EXHAUSTION_EXIT")
        _log_event(cur, order["id"], uid, "TREND_EXHAUSTION_EXIT", {
            "adx_level": exhaustion.get("adx_level"), "ltp": ltp,
        })
        logger.info(
            "[PAPER] Trend exhaustion exit: order=%d %s @ ₹%.2f (ADX=%s)",
            order["id"], order.get("signal_direction", ""), ltp, exhaustion.get("adx_level"),
        )
        return True

    # ─────────────────────────────────────────────────────────────────────────
    # SL MANAGEMENT
    # ─────────────────────────────────────────────────────────────────────────

    def _maybe_move_to_breakeven(
        self, cur, order: dict, ltp: float, fill: float, current_sl: float, cfg: dict
    ) -> None:
        """
        Capital-based breakeven + trailing SL (unified).

        Trigger: when LTP reaches entry × (1 + trigger_pct/100).
          trigger_distance = trigger_pct% × entry_price (NOT % of TP distance).
          This means: "activate when profit = trigger_pct% of deployed capital."

        Example  entry=100  trigger_pct=5%:
          trigger_distance = 5 pts   trigger_price = 105
          LTP 105 → SL 100  (breakeven — locks zero loss)
          LTP 110 → SL 105  (locks +5)
          LTP 115 → SL 110  (locks +10)

        Updates order["stoploss"] in-place so the subsequent _maybe_trail_sl
        call sees the correct current SL without a round-trip to the DB.
        """
        is_short = _is_short(order)
        tp = float(order.get("target_price") or 0)
        if fill <= 0 or (tp >= fill if is_short else tp <= fill):
            return  # no valid TP defined — skip breakeven

        tp_distance      = fill - tp if is_short else tp - fill   # kept for log only
        trigger_pct      = float(cfg.get("breakeven_sl_trigger_pct", 5.0))
        trigger_distance = (trigger_pct / 100.0) * fill   # % of entry price (capital-based)
        trigger_price    = fill - trigger_distance if is_short else fill + trigger_distance

        if (ltp > trigger_price) if is_short else (ltp < trigger_price):
            return  # not yet reached trigger level

        # Trail at fixed distance from LTP; anchored at entry (never worse than breakeven)
        candidate = ltp + trigger_distance if is_short else ltp - trigger_distance
        new_sl = round(_sl_anchor(is_short, fill, candidate), 2)
        if not _sl_improves(is_short, new_sl, current_sl):
            return  # SL would not improve — upward-only (long) / downward-only (short) rule

        is_initial_be = not _is_breakeven_locked(is_short, current_sl, fill)
        event_name    = "BREAKEVEN_SL_SET" if is_initial_be else "TRAILING_SL_UPDATED"
        uid           = str(order["user_id"])

        cur.execute(
            """
            UPDATE paper_orders
            SET stoploss = %s, trailing_active = TRUE, updated_at = NOW()
            WHERE id = %s
            """,
            (new_sl, order["id"]),
        )
        # Update in-memory dict so _maybe_trail_sl sees the correct sl
        order["stoploss"] = new_sl

        _log_event(cur, order["id"], uid, event_name, {
            "entry":            fill,
            "tp":               tp,
            "tp_distance":      round(tp_distance, 2),
            "trigger_pct":      trigger_pct,
            "trigger_distance": round(trigger_distance, 2),
            "ltp":              ltp,
            "old_sl":           current_sl,
            "new_sl":           new_sl,
        })
        logger.debug(
            "[PAPER] %s: order=%d SL ₹%.2f→₹%.2f "
            "(LTP=₹%.2f entry=₹%.2f TP=₹%.2f trail_dist=%.2f)",
            event_name, order["id"], current_sl, new_sl, ltp, fill, tp, trigger_distance,
        )

    def _maybe_trail_sl(
        self, cur, order: dict, ltp: float, fill: float, current_sl: float, cfg: dict
    ) -> None:
        """Trail SL toward locked-in profit (upward for longs, downward for shorts)."""
        if not cfg.get("trailing_sl_enabled", True):
            return

        is_short = _is_short(order)
        trigger_pct  = float(cfg.get("trailing_sl_trigger_pct",  20.0))
        distance_pct = max(float(cfg.get("trailing_sl_distance_pct",  5.0)), _MIN_TRAILING_DISTANCE_PCT)

        profit_pct = ((fill - ltp) if is_short else (ltp - fill)) / fill * 100 if fill > 0 else 0
        if profit_pct < trigger_pct:
            return

        # SL trails at a fixed capital-based distance: fill × distance_pct%
        # 2026-07-10 fix: floored at fill (entry) for longs — without this, any
        # user config with trailing_sl_distance_pct >= trailing_sl_trigger_pct
        # (confirmed live: 5 of 6 real production configs, e.g. trigger=20%/
        # distance=30%) places new_sl BELOW entry at the moment trailing
        # first activates, defeating the entire point of a "trailing" stop —
        # it's supposed to guarantee no worse than breakeven once engaged,
        # not just be a slightly-adjusted regular SL. This was the root cause
        # of real losing trades (down to -4.8%) getting trailing_active=TRUE
        # while still exposed to a loss; the exit-reason mislabeling this
        # caused (BREAKEVEN_HIT on a real loss) was fixed separately — this
        # closes the actual risk-exposure gap, not just its symptom.
        # 2026-07-13: mirrored with a ceiling-at-entry invariant for shorts.
        candidate = ltp + (fill * distance_pct / 100) if is_short else ltp - (fill * distance_pct / 100)
        new_sl = round(_sl_anchor(is_short, fill, candidate), 2)
        if not _sl_improves(is_short, new_sl, current_sl):
            return

        uid = str(order["user_id"])
        cur.execute(
            """
            UPDATE paper_orders
            SET stoploss = %s, trailing_active = TRUE, updated_at = NOW()
            WHERE id = %s
            """,
            (new_sl, order["id"]),
        )
        _log_event(cur, order["id"], uid, "TRAILING_SL_UPDATED", {
            "old_sl": current_sl, "new_sl": new_sl,
            "ltp": ltp, "profit_pct": round(profit_pct, 2),
        })
        logger.debug("[PAPER] Trail SL: order=%d ₹%.2f→₹%.2f (LTP=₹%.2f +%.1f%%)",
                    order["id"], current_sl, new_sl, ltp, profit_pct)

    def _maybe_exit_on_oi_exhaustion(
        self, cur, order: dict, ltp: float, fill: float, symbol: str
    ) -> None:
        """
        Immediate full exit when OI strongly opposes the open position in profit.
        Two independent triggers — either alone is sufficient:

          • OI microstructure OPPOSE (AND gate — both buildup+migration must conflict):
              BUY_CE: FRESH_SELL + DOWNWARD = institutional distribution
              BUY_PE: FRESH_BUY  + UPWARD   = shorts covering into rally

          • Futures OI strong opposition (high-confidence reversal):
              BUY_CE: SHORT_BUILDUP in futures = bears adding futures longs at higher strikes
              BUY_PE: LONG_BUILDUP  in futures = bulls building futures against the put trade

        Fires only when in profit — never exits a losing position on OI alone.
        Explicitly short-position-agnostic: this mechanism's BUY_CE/BUY_PE OI
        interpretation doesn't have a validated short-side equivalent yet, so
        it no-ops for any written/theta position rather than misapplying
        long-side OI logic to a short.
        """
        if _is_short(order):
            return
        if ltp <= fill:
            return
        direction = str(order.get("signal_direction", ""))
        if not direction.startswith("BUY_"):
            return

        # Trigger 1: OI microstructure gate (existing AND logic — strict)
        micro_oppose = _get_oi_gate_verdict(symbol, direction) == "OPPOSE"

        # Trigger 2: Futures OI strong opposition pattern from latest signal result
        with self._state_lock:
            fut_pattern = self._last_result.get(symbol, {}).get("futures_oi_pattern", "NEUTRAL")
        is_ce = direction.endswith("_CE")
        futures_oppose = (
            (is_ce     and fut_pattern == "SHORT_BUILDUP")
            or (not is_ce and fut_pattern == "LONG_BUILDUP")
        )

        if not micro_oppose and not futures_oppose:
            return

        exit_source = []
        if micro_oppose:
            exit_source.append("OI_MICRO")
        if futures_oppose:
            exit_source.append(f"FUT_{fut_pattern}")
        source_tag = "_".join(exit_source)

        _close_order(cur, order, ltp, f"EXHAUSTION_{source_tag}")
        _log_event(cur, order["id"], str(order["user_id"]), "OI_EXHAUSTION_EXIT", {
            "ltp": ltp, "fill_price": fill, "direction": direction,
            "profit_pct": round((ltp - fill) / fill * 100, 2),
            "source": source_tag, "futures_oi_pattern": fut_pattern,
        })
        logger.info(
            "[PAPER] OI exhaustion exit: order=%d %s @ ₹%.2f entry=₹%.2f +%.1f%% [%s]",
            order["id"], direction, ltp, fill, (ltp - fill) / fill * 100, source_tag,
        )

    def _maybe_tighten_on_exhaustion(
        self, cur, order: dict, ltp: float, fill: float, current_sl: float, symbol: str
    ) -> None:
        """
        Tighten SL to LTP×0.95 to lock profit when exhaustion is detected.
        Two independent triggers — either alone is sufficient:

          • ADX exhaustion: calculate_exhaustion() returns status=="EXHAUSTION" (ADX > 45).
            Previously broken — was checking is_exhausted/exhausted/trend_exhausted keys
            which don't exist in the output. Now correctly reads status field.

          • Futures OI moderate opposition:
              BUY_CE: LONG_UNWINDING = longs quietly exiting futures (soft reversal)
              BUY_PE: SHORT_COVERING = shorts quietly covering futures (soft reversal)
            Weaker than SHORT_BUILDUP/LONG_BUILDUP (which trigger full exit above),
            so only tightens rather than closes.

        No trade_type gate — exhaustion is independent of signal state.
        Fires only when in profit and tight_sl improves on current_sl.

        2026-07-13: mechanically mirrored for short/theta positions (profit
        check and tighten-formula direction only) — the ADX/futures-OI
        TRIGGER conditions themselves are reused as-is and have not yet been
        separately validated as meaningful for a premium-selling position;
        flagged for the Phase 3 gate re-verification pass.
        """
        is_short = _is_short(order)
        if (ltp >= fill) if is_short else (ltp <= fill):
            return

        with self._state_lock:
            result = self._last_result.get(symbol, {})

        # Trigger 1: ADX > 45 exhaustion — fixed key lookup (was is_exhausted, doesn't exist)
        exhaustion = result.get("exhaustion") or {}
        adx_exhausted = exhaustion.get("status") == "EXHAUSTION"

        # Trigger 2: Futures OI moderate opposition (weaker signal → tighten, not exit)
        direction = str(order.get("signal_direction", ""))
        fut_pattern = result.get("futures_oi_pattern", "NEUTRAL")
        is_ce = direction.endswith("_CE")
        futures_weak_oppose = (
            (is_ce     and fut_pattern == "LONG_UNWINDING")
            or (not is_ce and fut_pattern == "SHORT_COVERING")
        )

        if not adx_exhausted and not futures_weak_oppose:
            return

        # 2026-07-10 fix: floored at fill — same bug class as _maybe_trail_sl/
        # _fast_trail_sl, caught live on a real order (id 439) during this
        # session's verification pass: entry=69.00, ltp=69.9 (+1.3% — the only
        # gate is `ltp > fill`, no minimum profit margin), tight_sl computed
        # as ltp*0.95=66.41 — 3.75% BELOW entry — while setting
        # trailing_active=TRUE. The 5%-of-current-price tighten distance
        # exceeds the actual profit whenever profit is under 5%, placing the
        # "tightened" stop below entry despite the position nominally being
        # in profit. Floored so this can only lock in >= breakeven, matching
        # the same invariant applied to the other two trailing mechanisms.
        # 2026-07-13: mirrored with a ceiling-at-entry for shorts.
        tight_candidate = ltp * 1.05 if is_short else ltp * 0.95
        tight_sl = round(_sl_anchor(is_short, fill, tight_candidate), 2)
        if not _sl_improves(is_short, tight_sl, current_sl):
            return

        uid = str(order["user_id"])
        source_parts = []
        if adx_exhausted:
            source_parts.append(f"ADX={exhaustion.get('adx_level', '?')}")
        if futures_weak_oppose:
            source_parts.append(f"FutOI={fut_pattern}")

        cur.execute(
            """
            UPDATE paper_orders
            SET stoploss = %s, trailing_active = TRUE, updated_at = NOW()
            WHERE id = %s
            """,
            (tight_sl, order["id"]),
        )
        _log_event(cur, order["id"], uid, "EXHAUSTION_SL_TIGHTEN", {
            "old_sl": current_sl, "new_sl": tight_sl, "ltp": ltp,
            "source": ", ".join(source_parts),
        })
        logger.info("[PAPER] Exhaustion tighten: order=%d SL ₹%.2f→₹%.2f [%s]",
                   order["id"], current_sl, tight_sl, ", ".join(source_parts))

    # ─────────────────────────────────────────────────────────────────────────
    # HOLD SIGNAL HANDLING
    # ─────────────────────────────────────────────────────────────────────────

    def _persist_hold_start(self, symbol: str, hold_start_ts) -> None:
        """
        Mirror self._hold_start[symbol] to the paper_hold_state table so a
        restart recovers the real HOLD-start time instead of approximating it
        from an open order's filled_at (see _maybe_exit_on_hold). Pass a
        datetime to record HOLD starting; pass None to clear it (signal went
        directional again). Added 2026-07-09 — see CLAUDE.md.
        """
        with auth.get_db() as conn:
            cur = conn.cursor()
            if hold_start_ts is not None:
                cur.execute(
                    """
                    INSERT INTO paper_hold_state (symbol, hold_start_ts, updated_at)
                    VALUES (%s, %s, NOW())
                    ON CONFLICT (symbol) DO UPDATE
                        SET hold_start_ts = EXCLUDED.hold_start_ts, updated_at = NOW()
                    """,
                    (symbol, hold_start_ts),
                )
            else:
                cur.execute("DELETE FROM paper_hold_state WHERE symbol = %s", (symbol,))
            conn.commit()

    def _maybe_exit_on_hold(self, symbol: str, now_ist: datetime, result: dict) -> None:
        """
        Called whenever HOLD / non-directional signal arrives.

        Rules (per user config):
          • If position profit ≥ hold_exit_profit_pct% towards TP → HOLD_PROFIT_EXIT
          • If HOLD has persisted ≥ hold_exit_minutes → HOLD_TIMEOUT (exit ALL)
        """
        with self._state_lock:
            hold_start = self._hold_start.get(symbol)

        try:
            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)

                # Restore hold_start from paper_hold_state after a restart — this is
                # the real HOLD-start time, recorded when the signal first went HOLD
                # (see on_signal_received / _persist_hold_start), not an approximation.
                if hold_start is None:
                    cur.execute(
                        "SELECT hold_start_ts FROM paper_hold_state WHERE symbol = %s",
                        (symbol,),
                    )
                    _row = cur.fetchone()
                    if _row and _row.get("hold_start_ts"):
                        hold_start = _row["hold_start_ts"]
                        if hasattr(hold_start, "tzinfo") and hold_start.tzinfo is None:
                            hold_start = IST.localize(hold_start)
                        with self._state_lock:
                            self._hold_start[symbol] = hold_start
                        logger.debug(
                            "[PAPER] HOLD start restored from paper_hold_state for %s: %s",
                            symbol, hold_start,
                        )

                # Single query — fetch open positions + per-user config.
                # filled_at is a fallback for hold_start reconstruction only if
                # paper_hold_state had no row (e.g. a HOLD period that started
                # before this table existed).
                cur.execute(
                    """
                    SELECT po.id, po.user_id, po.symbol, po.strikeprice, po.optiontype,
                           po.fill_price, po.stoploss, po.target_price,
                           po.quantity, po.lots, po.lotsize, po.filled_at,
                           po.transactiontype,
                           pac.hold_exit_profit_pct, pac.hold_exit_minutes,
                           pac.auto_execute_enabled
                    FROM paper_orders po
                    JOIN paper_auto_config pac ON pac.user_id = po.user_id
                    WHERE po.symbol = %s AND po.status = 'open'
                    """,
                    (symbol,),
                )
                orders = cur.fetchall()

                # Fallback: restore hold_start from the oldest open order's filled_at.
                # Guard: if filled_at is already beyond hold_exit_minutes, start the clock
                # fresh from NOW so we don't immediately HOLD_TIMEOUT on restart — that would
                # be a side-effect of process restart, not a genuine timeout signal.
                if hold_start is None and orders:
                    filled_times = [
                        o["filled_at"] for o in orders if o.get("filled_at") is not None
                    ]
                    if filled_times:
                        oldest = min(filled_times)
                        if hasattr(oldest, "tzinfo") and oldest.tzinfo is None:
                            oldest = IST.localize(oldest)
                        _hold_exit_mins = int(float(
                            (orders[0].get("hold_exit_minutes") or 5)
                        ))
                        _age_mins = (now_ist - oldest).total_seconds() / 60.0
                        if _age_mins >= _hold_exit_mins:
                            # Position already older than hold window — start fresh so the
                            # current HOLD signal begins a new hold window instead of
                            # immediately force-closing on the first HOLD after a restart.
                            hold_start = now_ist
                            logger.info(
                                "[PAPER] HOLD start reset for %s: filled_at was %.0fmin ago "
                                "(> hold_exit %dmin) — starting fresh hold clock",
                                symbol, _age_mins, _hold_exit_mins,
                            )
                        else:
                            hold_start = oldest
                            logger.debug(
                                "[PAPER] HOLD start restored from filled_at for %s: %s (%.0fmin ago)",
                                symbol, hold_start, _age_mins,
                            )
                        with self._state_lock:
                            self._hold_start[symbol] = hold_start

                hold_minutes = (now_ist - hold_start).total_seconds() / 60.0 if hold_start else 0.0

                for order in orders:
                    if not order.get("auto_execute_enabled"):
                        continue

                    strike   = int(float(order["strikeprice"]))
                    opt_type = order["optiontype"]
                    fill     = float(order.get("fill_price") or 0)
                    tp       = float(order.get("target_price") or 0)
                    is_short = _is_short(order)

                    raw_ltp = _get_live_ltp(symbol, strike, opt_type, order.get("expirydate"))
                    if raw_ltp is None:
                        continue
                    ltp = _normalize_ltp(raw_ltp, symbol)

                    hold_exit_mins = int(float(order.get("hold_exit_minutes") or 5))
                    hold_exit_pct  = float(order.get("hold_exit_profit_pct") or 40.0)

                    uid = str(order["user_id"])

                    # HOLD timeout: exit everything if HOLD has been active too long
                    if hold_minutes >= hold_exit_mins:
                        _close_order(cur, order, ltp, "HOLD_TIMEOUT")
                        _log_event(cur, order["id"], uid, "HOLD_TIMEOUT", {
                            "hold_minutes": round(hold_minutes, 1),
                            "ltp": ltp,
                        })
                        logger.info("[PAPER] HOLD_TIMEOUT %s: %.1fmin ≥ %dmin, closing order=%d",
                                   symbol, hold_minutes, hold_exit_mins, order["id"])
                        continue

                    # HOLD profit exit: if already >= X% towards TP
                    _tp_valid = (tp < fill and ltp < fill) if is_short else (tp > fill and ltp > fill)
                    if fill > 0 and _tp_valid:
                        progress_pct = ((fill - ltp) / (fill - tp) * 100) if is_short else ((ltp - fill) / (tp - fill) * 100)
                        if progress_pct >= hold_exit_pct:
                            _close_order(cur, order, ltp, "HOLD_PROFIT_EXIT")
                            _log_event(cur, order["id"], uid, "HOLD_PROFIT_EXIT", {
                                "progress_pct": round(progress_pct, 1),
                                "hold_exit_pct": hold_exit_pct,
                                "ltp": ltp, "tp": tp,
                            })
                            logger.info(
                                "[PAPER] HOLD_PROFIT_EXIT %s: %.1f%% towards TP ≥ %.1f%%, "
                                "closing order=%d @ ₹%.2f",
                                symbol, progress_pct, hold_exit_pct, order["id"], ltp,
                            )

                conn.commit()
        except Exception as e:
            logger.error("[PAPER] _maybe_exit_on_hold %s: %s", symbol, e)

    # ─────────────────────────────────────────────────────────────────────────
    # SIGNAL FLIP — close all ALGO orders when direction reverses
    # ─────────────────────────────────────────────────────────────────────────

    def _handle_signal_flip(self, symbol: str, new_score: float, new_direction: str) -> None:
        """
        Close open ALGO orders when direction reverses — only for users with
        auto_execute currently enabled (fixed 2026-07-09: previously a
        separate "eligible users" query correctly filtered by
        auto_execute_enabled=TRUE, but the orders query fetched every open
        order regardless, and a user missing from that filtered dict fell
        back to a default 95.0 threshold — meaning a user who had DISABLED
        auto-execution could still have their position closed by a flip. Now
        it's one JOIN, and auto_execute_enabled=FALSE is skipped explicitly,
        not by omission from a lookup dict. See CLAUDE.md.).

        Per-user flip_score_threshold applies: if new signal score <
        threshold, the flip is suppressed for that user (no close, no new
        position).

        2026-07-15: new_direction determines which open orders actually
        conflict, via _conflicts_with_new_signal() — no longer a blanket
        "close every non-short order." Only reached at all when
        (prev_direction, new_direction) matched _FLIP_PAIRS, so a pure
        THETA_CE<->THETA_PE drift never calls this in the first place.
        """
        try:
            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)

                cur.execute(
                    """
                    SELECT po.id, po.user_id, po.symbol, po.strikeprice, po.optiontype,
                           po.fill_price, po.averageprice, po.stoploss, po.target_price,
                           po.quantity, po.lots, po.lotsize, po.status, po.transactiontype,
                           pac.flip_score_threshold, pac.auto_execute_enabled
                    FROM paper_orders po
                    JOIN paper_auto_config pac ON pac.user_id = po.user_id
                    WHERE po.symbol = %s
                      AND po.status IN ('open', 'open pending')
                      AND po.order_source = 'ALGO'
                    """,
                    (symbol,),
                )
                orders = cur.fetchall()
                closed = 0
                for order in orders:
                    uid = str(order["user_id"])
                    if not order.get("auto_execute_enabled"):
                        logger.debug("[PAPER] Flip skipped for user=%s: auto_execute disabled", uid)
                        continue
                    if not _conflicts_with_new_signal(order, new_direction):
                        # 2026-07-15: e.g. a new BUY_CE has no bearing on an
                        # open THETA_PE (same bullish lean, meant to coexist)
                        # -- only the option-type-matched opposite bet
                        # actually conflicts. See _conflicts_with_new_signal.
                        logger.debug("[PAPER] Flip skipped for order=%d: no conflict with new signal=%s", order["id"], new_direction)
                        continue
                    threshold = float(order.get("flip_score_threshold") or 95.0)
                    if new_score < threshold:
                        logger.info("[PAPER] Flip suppressed for user=%s: score %.0f < threshold %.0f",
                                   uid, new_score, threshold)
                        continue

                    if order["status"] == "open pending":
                        cur.execute(
                            """
                            UPDATE paper_orders
                            SET status = 'cancelled', orderstatus = 'cancelled',
                                exit_reason = 'SIGNAL_FLIP', updatetime = %s
                            WHERE id = %s
                            """,
                            (_now_str(), order["id"]),
                        )
                        _log_event(cur, order["id"], uid, "CANCELLED", {"reason": "SIGNAL_FLIP"})
                    else:
                        raw = _get_live_ltp(symbol, int(float(order["strikeprice"])), order["optiontype"])
                        ltp = _normalize_ltp(raw, symbol) if raw else float(
                            order.get("fill_price") or order.get("averageprice") or 0
                        )
                        if ltp > 0:
                            _close_order(cur, order, ltp, "SIGNAL_FLIP")
                    closed += 1

                conn.commit()
                if closed:
                    logger.info("[PAPER] SIGNAL_FLIP %s: closed/cancelled %d order(s) (score=%.0f)",
                               symbol, closed, new_score)
        except Exception as e:
            logger.error("[PAPER] signal flip error: %s", e)

    # ─────────────────────────────────────────────────────────────────────────
    # HELPER: nearest expiry from live cache
    # ─────────────────────────────────────────────────────────────────────────

    def _get_nearest_expiry(self, symbol: str) -> Optional[str]:
        cache = engine_state.cache
        if not cache:
            return None
        sc = cache.symbols.get(symbol)
        if not sc:
            return None
        try:
            with cache.lock:
                chain = list(sc.greeks_chain)
        except Exception:
            return None
        if not chain:
            return None
        raw = chain[0].get("expiry") or chain[0].get("expiry_date")
        if not raw:
            return None
        try:
            if hasattr(raw, "strftime"):
                return raw.strftime("%Y-%m-%d")
            s = str(raw)
            if len(s) == 10 and s[4] == "-":
                return s
            converted = _expiry_from_angel(s)
            return converted if converted and converted != s else str(raw)
        except Exception:
            return str(raw)


# ─────────────────────────────────────────────────────────────────────────────
# Config-%-based TP/SL — shared by all 3 fallback call sites below
# ─────────────────────────────────────────────────────────────────────────────

def _pct_fallback_tp_sl(ltp: float, cfg: dict, is_short: bool = False,
                        respect_user: bool = False) -> tuple[float, float]:
    """
    Config-%-based TP/SL (default_tp_pct / default_sl_pct), floored at
    _min_distance_floor(ltp, atr_value=0, abs_delta=0) — i.e. just the flat
    10pt / 12%-of-premium components, since no ATR/delta context exists at
    this fallback layer.

    2026-11-04 (P2): `respect_user=True` (the new `tp_sl_mode='fixed'`) applies
    the configured percentages verbatim — a user who sets a 6 % stop gets a 6 %
    stop, no 12 % floor, no R:R auto-scaling. The floor stays for the 'managed'
    mode, where the engine owns the risk.
    """
    tp_pct = float(cfg.get("default_tp_pct", 35)) / 100
    sl_pct = float(cfg.get("default_sl_pct", 20)) / 100
    tp1 = ltp * (1 - tp_pct if is_short else 1 + tp_pct)
    sl_price = ltp * (1 + sl_pct if is_short else 1 - sl_pct)
    if respect_user:
        # Honour the user's numbers exactly; only guard against a degenerate 0.
        tp1 = max(0.05, tp1)
        sl_price = max(0.05, sl_price)
        return round(tp1, 2), round(sl_price, 2)
    floor = _min_distance_floor(ltp, 0.0, 0.0)
    if abs(ltp - sl_price) < floor:
        sl_price = ltp + floor if is_short else ltp - floor
    if abs(tp1 - ltp) < floor:
        tp1 = ltp - floor if is_short else ltp + floor
    # Auto-scale TP to satisfy min_rr_ratio after SL floor is applied.
    # Fixes users whose configured TP (e.g. 5%) would produce R:R < min_rr_ratio
    # (e.g. 1.0) after the 12% SL floor raises the effective SL distance —
    # confirmed 2026-07-28: users 53caae77 (TP=5%) and 25f56e2e (TP=11%)
    # perpetually failed Gate 6 on the config fallback path.
    sl_dist = abs(ltp - sl_price)
    min_rr = float(cfg.get("min_rr_ratio", 1.0))
    min_tp_dist = sl_dist * min_rr
    if abs(tp1 - ltp) < min_tp_dist:
        tp1 = ltp - min_tp_dist if is_short else ltp + min_tp_dist
    return round(tp1, 2), round(sl_price, 2)


# ─────────────────────────────────────────────────────────────────────────────
# Analytics: TP / SL from signal engine output
# ─────────────────────────────────────────────────────────────────────────────

def _calc_tp_sl_from_analytics(
    result: dict, ltp: float, cfg: dict, is_short: bool = False
) -> tuple[float, float, float, float, float, str]:
    """
    Derive TP tiers and SL from signal engine analytics.

    Priority for TP:
      1. exit_strategy.targets[0].price  — FIRST target (strictly)
      2. trade_structure.target_price
      3. Fallback: config default_tp_pct%

    Priority for SL:
      1. exit_strategy.invalidity_level / premium_sl
      2. trade_structure.stop_loss_price
      3. Fallback: config default_sl_pct%

    R:R:  exit_strategy.rr_ratio used directly (no recalculation);
           only recomputed if rr_ratio not provided.

    is_short (2026-07-13, Phase 2): when True, every comparison below is
    mirrored for a written/theta position — TP is a premium DECAY below ltp,
    SL is a premium RISE above ltp. Defaults to False (long), so every
    existing caller that doesn't pass this is byte-identical to before.

    Returns (tp1, tp2, tp3, sl, rr, source)
      tp1 = active TP (first analytics target)
      tp2 = second target (stored for display)
      tp3 = third target (stored for display)
    """
    tp1 = tp2 = tp3 = sl = None
    source = "CONFIG"
    rr = 0.0

    es = result.get("exit_strategy") or {}
    ts = result.get("trade_structure") or {}

    # ── TP from exit_strategy.targets list (preferred — most accurate) ────────
    targets = es.get("targets") or []
    for i, t in enumerate(targets[:3]):
        price = float(t.get("price") or t.get("premium_level") or 0)
        if (price < ltp) if is_short else (price > ltp):
            if i == 0:
                tp1 = price
                source = "ANALYTICS_TARGETS"
            elif i == 1:
                tp2 = price
            elif i == 2:
                tp3 = price

    # ── SL from invalidity level (option-premium SL from analytics) ───────────
    sl_raw = float(es.get("invalidity_level") or es.get("premium_sl") or 0)
    if (sl_raw > ltp) if is_short else (0 < sl_raw < ltp):
        sl = sl_raw

    # ── Fallback TP from trade_structure ─────────────────────────────────────
    if not tp1:
        _tp = float(ts.get("target_price") or 0)
        if (_tp < ltp) if is_short else (_tp > ltp):
            tp1 = _tp
            source = "ANALYTICS_TS"
    if not sl:
        _sl = float(ts.get("stop_loss_price") or 0)
        if (_sl > ltp) if is_short else (0 < _sl < ltp):
            sl = _sl

    # ── Sanity bounds ──────────────────────────────────────────────────────────
    # Max 50% gain — SMC zone projections for intraday options don't reliably
    # exceed this; values above almost always indicate a stale or wrong-strike
    # result. Long: gain is tp1 above ltp, capped at 1.5×. Short: gain is ltp
    # decaying toward tp1, capped at the mirror-image 0.5× floor.
    # (Note: ltp here is fill_price / entry price, not current market price.)
    if tp1 and ((tp1 < ltp * 0.5) if is_short else (tp1 > ltp * 1.5)):
        tp1 = None
        tp2 = None
        tp3 = None
    # near-zero-equivalent / within-3%-of-entry SL is treated as noise (valid
    # SMC invalidity zones are 3-7% away); long has an additional near-zero
    # floor since premium can't go negative on that side.
    if sl and ((sl <= ltp * 1.03) if is_short else (sl < ltp * 0.02 or sl >= ltp * 0.97)):
        sl = None

    # ── Config fallbacks (last resort — analytics should always win) ──────────
    if not tp1 or not sl:
        _fb_tp1, _fb_sl = _pct_fallback_tp_sl(ltp, cfg, is_short=is_short)
    if not tp1:
        tp1 = _fb_tp1
        source = "CONFIG_FALLBACK"
    if not sl:
        sl = _fb_sl

    tp1 = round(float(tp1), 2)
    tp2 = round(float(tp2), 2) if tp2 else 0.0
    tp3 = round(float(tp3), 2) if tp3 else 0.0
    sl  = round(float(sl),  2)

    # ── R:R: always recompute from the FINAL tp1/sl actually being used ──────
    # 2026-07-14 fix: previously trusted es.rr_ratio (the signal engine's own
    # pre-computed estimate) directly as the value Gate 6 checks against
    # min_rr_ratio. But the Sanity bounds section above (TP capped at 1.5x,
    # SL rejected as noise, config fallbacks) can swap out either leg AFTER
    # es.rr_ratio was computed, so the two numbers can diverge — live-data
    # audit (2026-07-14) found TARGET_HIT trades averaging a real R:R of 0.43
    # despite presumably clearing a "min R:R 1.0" gate. Recomputing directly
    # from tp1/sl/ltp closes that gap: Gate 6 now checks the R:R that's
    # actually executed, not a stale pre-override estimate.
    # Cap at 10:1 — values above this almost always mean the analytics SL is
    # unrealistically tight (SMC zone only a few points from entry), which
    # would trigger on noise and give a false impression of a high-quality
    # setup.
    if is_short:
        rr = round((ltp - tp1) / (sl - ltp), 4) if (sl - ltp) > 0 else 0.0
    else:
        rr = round((tp1 - ltp) / (ltp - sl), 4) if (ltp - sl) > 0 else 0.0
    rr = round(min(rr, 10.0), 4)

    return tp1, tp2, tp3, sl, rr, source


# ─────────────────────────────────────────────────────────────────────────────
# Module-level helpers shared with routes_paper_trading.py
# ─────────────────────────────────────────────────────────────────────────────

def _normalize_ltp(ltp: float, symbol: str = "") -> float:
    """Last-resort guard against a price that is still in paise.

    Since 2026-11-02 the only producer of paise values is the WebSocket tick,
    and `data_worker._on_tick` converts it at the boundary against a
    known-rupee reference (`price_formatter.normalise_ws_tick`). Everything
    else (batch REST, greeks REST, DB) is already rupees. This function is
    therefore an assertion, not a conversion: if it ever fires, some path has
    bypassed the boundary and that is a bug worth logging loudly.
    """
    if ltp >= 300_000:
        normalized = round(ltp / 100.0, 2)
        logger.warning(
            "[PAPER] LTP still in paise at the paper engine (%s %.0f -> ₹%.2f) — "
            "a price path bypassed the WS unit boundary",
            symbol, ltp, normalized,
        )
        return normalized
    return ltp


def _under_concurrent_cap(cur, user_id: str) -> bool:
    """
    Re-check Gate 2 (max concurrent open positions) at pending-order FILL
    time, not just at creation time — see the 2026-07-10 fix note at both
    call sites in _check_pending_orders for the full scenario this closes.
    """
    cur.execute(
        "SELECT COUNT(*) AS cnt FROM paper_orders WHERE user_id = %s AND status = 'open'",
        (user_id,),
    )
    open_count = cur.fetchone()["cnt"]
    cur.execute(
        "SELECT max_concurrent_orders FROM paper_auto_config WHERE user_id = %s",
        (user_id,),
    )
    row = cur.fetchone()
    cap = int(row["max_concurrent_orders"]) if row and row.get("max_concurrent_orders") else 3
    return open_count < cap


def _get_or_create_account(cur, user_id: str) -> dict:
    """Return paper_trading_accounts row, creating on first use."""
    cur.execute(
        "SELECT id, virtual_balance, peak_balance FROM paper_trading_accounts WHERE user_id = %s",
        (user_id,),
    )
    row = cur.fetchone()
    if row:
        return row
    cur.execute(
        """
        INSERT INTO paper_trading_accounts (user_id, virtual_balance, peak_balance)
        VALUES (%s, %s, %s)
        ON CONFLICT (user_id) DO NOTHING
        RETURNING id, virtual_balance, peak_balance
        """,
        (user_id, INITIAL_VIRTUAL_BALANCE, INITIAL_VIRTUAL_BALANCE),
    )
    row = cur.fetchone()
    if row:
        return row
    cur.execute(
        "SELECT id, virtual_balance, peak_balance FROM paper_trading_accounts WHERE user_id = %s",
        (user_id,),
    )
    return cur.fetchone()


def _calc_unrealized_pnl(cur, user_id: str) -> float:
    """Sum unrealized P&L across all open orders for a user using live chain LTPs.

    Returns 0.0 for any order whose LTP is not currently available in the chain
    (conservative — treats unknown positions as contributing no value either way).
    """
    cur.execute(
        """
        SELECT id, symbol, strikeprice, optiontype, fill_price, lots, lotsize, transactiontype
        FROM paper_orders
        WHERE user_id = %s AND status = 'open'
        """,
        (user_id,),
    )
    rows = cur.fetchall()
    total = 0.0
    for row in rows:
        raw_ltp = _get_live_ltp(
            row["symbol"],
            int(float(row["strikeprice"])),
            row["optiontype"],
        )
        if raw_ltp is None:
            continue
        ltp  = _normalize_ltp(raw_ltp, row["symbol"])
        fill = float(row["fill_price"] or 0)
        qty  = int(row["lots"] or 1) * int(row["lotsize"] or 1)
        is_s = (row.get("transactiontype") or "BUY").upper() == "SELL"
        pnl  = (fill - ltp) * qty if is_s else (ltp - fill) * qty
        total += pnl
    return total


_FILL_CONSENSUS_PCT = 2.0      # two *equally fresh* sources must agree within this
_FILL_MAX_WS_AGE = 30.0        # a WS tick older than this is not a live price
_FILL_MAX_CHAIN_AGE = 180.0    # one REST cycle
# Phase 4 (2026-11-03): once the whole chain streams, a fresh tick and a
# minute-old batch value are *expected* to differ in a moving market. The
# fresher source wins as long as it is materially fresher and not implausible.
_FILL_FRESH_WS_AGE = 5.0
_FILL_CHAIN_OLDER_BY = 10.0
_FILL_MAX_WS_DRIFT_PCT = 25.0

# 2026-11-04 (P1): a MARKET fill must be priced on data that is actually fresh.
# Live telemetry showed fill_ltp_age_p50 = 97 s (p99 = 180 s) — the consensus
# gate only required the sources to *agree*, and two equally stale sources agree
# perfectly. Anything older than this budget is either refreshed with one
# targeted quote or the fill is refused.
_FILL_MAX_AGE_MARKET = 5.0
_QUOTE_TTL_SECS = 3.0
_QUOTE_CACHE: dict[str, tuple[float, float]] = {}   # token -> (price, monotonic ts)


def _fetch_single_quote(symbol: str, strike: int, option_type: str):
    """One-token REST quote for a stale contract (P1).

    Returns (price, token) or (None, token). Cached for `_QUOTE_TTL_SECS` so a
    dispatch burst for the same contract cannot spam the broker. Also writes the
    price back into the chain entry so the rest of the cycle sees it.
    """
    import time as _t

    cache = engine_state.cache
    if not cache:
        return None, None
    sc = cache.symbols.get(symbol)
    if sc is None:
        return None, None
    entry = _find_chain_entry(sc, strike, option_type)
    token = str((entry or {}).get("token", "") or "")
    if not token:
        return None, None

    now = _t.monotonic()
    hit = _QUOTE_CACHE.get(token)
    if hit and (now - hit[1]) <= _QUOTE_TTL_SECS:
        return hit[0], token

    engine = engine_state.engine
    client = getattr(engine, "api_client", None) if engine else None
    if client is None:
        return None, token
    try:
        from scripts.engine.rate_limiter import angelone_limiter
        angelone_limiter.acquire()
    except Exception:
        pass
    try:
        from scripts.engine.fetch_metrics import fetch_metrics
        fetch_metrics.incr_rest("quote")
    except Exception:
        pass
    try:
        data = client.get_batch_market_data("NFO", [token], apply_paise_conversion=False)
        info = (data or {}).get(token) or {}
        price = float(info.get("ltp") or 0)
        if price <= 0:
            return None, token
        _QUOTE_CACHE[token] = (price, now)
        if len(_QUOTE_CACHE) > 256:
            _QUOTE_CACHE.clear()
        if entry is not None:
            with cache.lock:
                entry["ltp"] = price
                entry["ltp_source"] = "QUOTE"
                entry["ltp_age_secs"] = 0
                entry["batch_ts"] = datetime.now(IST)
        return price, token
    except Exception as exc:
        logger.debug("[PAPER] targeted quote failed for %s %d%s: %s",
                     symbol, strike, option_type, exc)
        return None, token


def _cap_stop_to_user_pct(ltp: float, sl_price: float, is_short: bool, user_sl_pct: float):
    """P2: clamp a stop so the risk never exceeds the user's own default_sl_pct.

    `managed` mode means "analytics may refine, but never widen past the user's
    stop". 2026-11-05 (live): the cap existed only in the dynamic refresh, so a
    first fill ignored it - three users configured at 5 %, 20 % and 30 % all
    received the analytics stop of -10.7 %.

    Returns (stop, was_capped).
    """
    if not user_sl_pct or float(user_sl_pct) <= 0 or ltp <= 0 or sl_price <= 0:
        return sl_price, False
    cap = float(ltp) * float(user_sl_pct) / 100.0
    dist = abs(float(ltp) - float(sl_price))
    if dist <= cap:
        return sl_price, False
    return ((float(ltp) + cap) if is_short else (float(ltp) - cap)), True


def _resolve_fill_price(chain_ltp, chain_age, ws_ltp=None, ws_age=None, quote_ltp=None,
                        max_age=None):
    """Decide whether we have a trustworthy price to fill at.

    2026-11-02: the engine filled at a chain premium of ₹131.10 while the WS
    tick for the same contract said ₹160.53, and the position closed 0.4 s
    later. Nothing compared the two sources.

    2026-11-03 (Phase 4): the whole near-month chain now streams, so the WS
    tick is the authoritative price and the REST batch is a reconciliation
    input. Rules:

    * no usable source                → refuse ("no_price")
    * exactly one source              → accept only if that source is fresh
    * a fresh WS tick + an older chain→ use the WS price ("fresher_ws"), unless
                                        the divergence is implausible (>25%),
                                        which means a corrupt tick ("implausible_ws")
    * two sources of similar age that disagree by >2% → refuse
      ("source_disagreement") — that is a genuine anomaly, not staleness
    * sources that agree → fill at the freshest one

    2026-11-04 (P1): `max_age` sets the freshness budget for a MARKET fill. A
    price older than that is refused ("stale_market_fill") even when the sources
    agree — agreement between two stale feeds is not evidence of a live price.

    Returns {ok, price, reason, sources} where sources is a list of
    (name, value, age) for the audit log.
    """
    sources = []
    if chain_ltp and float(chain_ltp) > 0:
        sources.append(("chain", float(chain_ltp), chain_age))
    if ws_ltp and float(ws_ltp) > 0:
        sources.append(("ws", float(ws_ltp), ws_age))
    if quote_ltp and float(quote_ltp) > 0:
        sources.append(("quote", float(quote_ltp), 0.0))

    def _fresh(name, age):
        if age is None:
            return False
        if name == "ws":
            return age <= _FILL_MAX_WS_AGE
        if name == "chain":
            return age <= _FILL_MAX_CHAIN_AGE
        return age <= 10.0

    def _accept(price, reason, age):
        """Apply the (optional) market-fill freshness budget to the chosen price.

        2026-11-04 live bug: the age used to be re-derived by matching the price
        value, so when the chain and the WS tick carried the *same* price
        (chain=₹209.55 164s, ws=₹209.55 0s) it picked the chain's age and refused
        a perfectly fresh fill. The caller now passes the age it actually used.
        """
        if max_age is None:
            return {"ok": True, "price": price, "reason": reason, "sources": sources,
                    "age": age}
        if age is None or age > max_age:
            return {"ok": False, "price": None, "reason": "stale_market_fill",
                    "sources": sources, "age": age}
        return {"ok": True, "price": price, "reason": reason, "sources": sources,
                "age": age}

    if not sources:
        return {"ok": False, "price": None, "reason": "no_price", "sources": sources,
                "age": None}

    if len(sources) == 1:
        name, value, age = sources[0]
        if _fresh(name, age):
            return _accept(value, "single_source", age)
        return {"ok": False, "price": None, "reason": "stale_single_source",
                "sources": sources, "age": age}

    # A materially fresher WS tick outranks an older chain/batch value.
    ws = next((s for s in sources if s[0] == "ws"), None)
    chain = next((s for s in sources if s[0] == "chain"), None)
    if (ws is not None and chain is not None
            and ws[2] is not None and chain[2] is not None
            and ws[2] <= _FILL_FRESH_WS_AGE
            and chain[2] >= ws[2] + _FILL_CHAIN_OLDER_BY):
        drift_pct = abs(ws[1] - chain[1]) / chain[1] * 100 if chain[1] > 0 else 999.0
        if drift_pct <= _FILL_MAX_WS_DRIFT_PCT:
            return _accept(ws[1], "fresher_ws", ws[2])
        return {"ok": False, "price": None, "reason": "implausible_ws", "sources": sources,
                "age": ws[2]}

    values = [v for _, v, _ in sources]
    lo, hi = min(values), max(values)
    spread_pct = (hi - lo) / lo * 100 if lo > 0 else 999.0
    if spread_pct <= _FILL_CONSENSUS_PCT:
        name, value, _age = min(sources, key=lambda s: (s[2] if s[2] is not None else 9e9))
        return _accept(value, "consensus", _age)

    return {"ok": False, "price": None, "reason": "source_disagreement",
            "sources": sources, "age": None}


def _format_sources(sources):
    return ", ".join(
        f"{n}=₹{v:.2f}" + (f" ({a:.0f}s)" if a is not None else "")
        for n, v, a in sources
    )


def _find_chain_entry(sc, strike: int, option_type: str, expiry=None):
    """O(1) contract lookup with a linear fallback.

    Phase 1 (2026-11-03): every LTP read used to scan the whole chain. The
    cache now maintains `chain_by_key`, so this is a dict get on the hot path.

    2026-11-04 (P3): `expiry` makes the lookup contract-exact. The chain only
    holds the near-month expiry, so an open position in another expiry used to
    be priced off a *different contract* (same strike, different expiry) - or,
    once that strike rolled off, returned None and went blind. Passing the
    position's expiry now yields None for a foreign contract instead of the
    wrong price.
    """
    if sc is None:
        return None
    key = (int(strike), str(option_type).upper())
    entry = None
    index = getattr(sc, "chain_by_key", None)
    if index:
        entry = index.get(key)
    if entry is None:
        for candidate in list(getattr(sc, "greeks_chain", None) or []):
            try:
                if (int(float(candidate.get("strikePrice", 0))) == key[0]
                        and str(candidate.get("optionType", "")).upper() == key[1]):
                    entry = candidate
                    break
            except (TypeError, ValueError):
                continue
    if entry is None or not expiry:
        return entry
    if hasattr(expiry, "year"):
        want = expiry
    else:
        want = _expiry_str_to_date(str(expiry))
    if want is None:
        return entry  # unparseable order expiry: fall back to strike matching
    have = _expiry_str_to_date(str(entry.get("expiry") or entry.get("expiry_date") or ""))
    if have is not None and have != want:
        return None
    return entry


def _get_live_ltp(symbol: str, strike: int, option_type: str,
                  expiry=None) -> Optional[float]:
    """Read live LTP from the engine's in-memory option chain cache (raw, no normalization).

    Freshness model:
    - Each chain entry carries ``websocket_ts`` (set/updated on every WS tick).
    - The REST cycle refreshes the whole chain every ~180s and sets
      ``sc.last_fetch_time["greeks"]``.
    - We always return the best available price, but emit a WARNING when the
      data is provably stale so callers can decide how to handle it.  The raw
      LTP value is still returned (not None) — blocking on stale data in paper
      trading would needlessly prevent fills; callers that care about freshness
      should call ``_get_live_ltp_freshness()`` separately.
    """
    cache = engine_state.cache
    if not cache:
        return None
    sc = cache.symbols.get(symbol)
    if not sc:
        return None
    try:
        with cache.lock:
            chain = list(sc.greeks_chain)
            chain_fetched_at = (sc.last_fetch_time or {}).get("greeks")
    except Exception:
        return None

    from src.utils import clock

    chain_age_secs = clock.age_secs(chain_fetched_at)

    entry = _find_chain_entry(sc, strike, option_type, expiry)
    if entry is None:
        # 2026-11-04 (P3): no chain entry (strike rolled off / foreign expiry).
        # The WS tick cache is an independent source for the same contract.
        ws_ltp, _ws_age = _get_ws_ltp(symbol, strike, option_type, expiry)
        return ws_ltp
    if entry is not None:
        ltp = entry.get("ltp")
        if ltp and float(ltp) > 0:
            # Determine freshness source for logging
            ws_ts = entry.get("websocket_ts")
            ws_age_secs = clock.age_secs(ws_ts) if ws_ts is not None else None

            if ws_age_secs is not None and ws_age_secs < 30:
                source_tag = f"WS-fresh ({ws_age_secs:.0f}s)"
            elif chain_age_secs is not None and chain_age_secs < 90:
                source_tag = f"REST-fresh ({chain_age_secs:.0f}s)"
            elif chain_age_secs is not None and chain_age_secs >= 90:
                source_tag = f"REST-STALE ({chain_age_secs:.0f}s)"
                logger.warning(
                    "[PAPER] STALE LTP: %s %d%s — chain age %.0fs (REST cycle ~180s), "
                    "WS age %s — using ₹%.2f but fill accuracy degraded",
                    symbol, strike, option_type,
                    chain_age_secs,
                    f"{ws_age_secs:.0f}s" if ws_age_secs is not None else "unknown",
                    float(ltp),
                )
            else:
                source_tag = "age-unknown"

            logger.debug(
                "[PAPER] LTP %s %d%s = ₹%.2f [%s]",
                symbol, strike, option_type, float(ltp), source_tag,
            )
            return float(ltp)
    return None


def _get_live_ltp_freshness(symbol: str, strike: int, option_type: str,
                            expiry=None) -> dict:
    """Return LTP + freshness metadata for a chain entry.

    Returns a dict with keys:
      ltp (float|None), ws_age_secs (float|None), chain_age_secs (float|None),
      is_ws_fresh (bool), is_rest_fresh (bool), is_stale (bool)
    """
    cache = engine_state.cache
    result = {"ltp": None, "ws_age_secs": None, "chain_age_secs": None,
              "is_ws_fresh": False, "is_rest_fresh": False, "is_stale": True}
    if not cache:
        return result
    sc = cache.symbols.get(symbol)
    if not sc:
        return result
    try:
        with cache.lock:
            chain = list(sc.greeks_chain)
            chain_fetched_at = (sc.last_fetch_time or {}).get("greeks")
    except Exception:
        return result

    from src.utils import clock

    chain_age = clock.age_secs(chain_fetched_at)
    result["chain_age_secs"] = chain_age

    entry = _find_chain_entry(sc, strike, option_type, expiry)
    if entry is not None:
        ltp_val = entry.get("ltp")
        if ltp_val and float(ltp_val) > 0:
            result["ltp"] = float(ltp_val)
        ws_ts = entry.get("websocket_ts")
        if ws_ts is not None:
            ws_age = clock.age_secs(ws_ts)
            if ws_age is not None:
                result["ws_age_secs"] = ws_age
                result["is_ws_fresh"] = ws_age < 30
        result["is_rest_fresh"] = chain_age is not None and chain_age < 90
        result["is_stale"] = not result["is_ws_fresh"] and not result["is_rest_fresh"]
        result["chain_state"] = getattr(sc, "chain_state", None)
        result["ltp_source"] = entry.get("ltp_source")
        result["ltp_age_secs"] = entry.get("ltp_age_secs")
    return result


def _get_ws_ltp(symbol: str, strike: int, option_type: str, expiry=None):
    """Last *real* websocket tick for a contract: (ltp, age_secs) or (None, None).

    `sc.live_prices` is written only by `DataWorker._on_tick`, so it is a
    genuinely independent second price source (unlike `websocket_ts` on the
    chain entry, which the REST rebuild also touches).
    """
    from src.utils import clock

    cache = engine_state.cache
    if not cache:
        return None, None
    sc = cache.symbols.get(symbol)
    if not sc:
        return None, None
    entry = _find_chain_entry(sc, strike, option_type, expiry)
    token = str(entry.get("token", "") or "") if entry else ""
    try:
        with cache.lock:
            lp = dict(sc.live_prices.get(token, {})) if token else {}
    except Exception:
        return None, None
    if not lp:
        return None, None
    ltp = lp.get("ltp")
    if not ltp or float(ltp) <= 0:
        return None, None
    return float(ltp), clock.age_secs(lp.get("ts"))


def get_fill_price(symbol: str, strike: int, option_type: str, quote_ltp=None,
                   max_age: float | None = None, allow_quote_fetch: bool = False):
    """Resolve a trustworthy fill price from independent sources.

    Wraps `_resolve_fill_price` with the live cache reads. Callers (ALGO
    dispatch, ALGO fill, manual market order) must refuse to trade when
    `ok` is False.

    2026-11-04 (P1): with `max_age` set (market fills) the price must be at most
    that old. When both the chain and the WS tick are older, one targeted quote
    is fetched (`allow_quote_fetch`) instead of trading on stale data.
    """
    freshness = _get_live_ltp_freshness(symbol, strike, option_type)
    ws_ltp, ws_age = _get_ws_ltp(symbol, strike, option_type)
    chain_age = freshness.get("chain_age_secs")
    ltp_age = freshness.get("ltp_age_secs")
    # A carried-forward chain price can be older than the chain object itself.
    if ltp_age is not None and (chain_age is None or ltp_age > chain_age):
        chain_age = ltp_age

    if allow_quote_fetch and max_age is not None and quote_ltp is None:
        _ages = [a for a in (ws_age, chain_age) if a is not None]
        if not _ages or min(_ages) > max_age:
            _q, _tok = _fetch_single_quote(symbol, strike, option_type)
            if _q:
                quote_ltp = _q
                # the quote write-back refreshes the chain entry too
                ws_ltp, ws_age = _get_ws_ltp(symbol, strike, option_type)

    return _resolve_fill_price(
        freshness.get("ltp"), chain_age,
        ws_ltp, ws_age, quote_ltp, max_age=max_age,
    )


def _tp_exit(is_short: bool, ltp: float, tp: float):
    """Resolve a take-profit exit honestly.

    Returns (hit, exit_price, reason).

    * price at/through the target  → fill at the target (limit-order model)
    * price within the 2% capture  → fill at the OBSERVED price, reason
      NEAR_TP_CAPTURE (the previous code booked the full target even though the
      market only reached 98% of it, overstating P&L and making exit_price
      disagree with what actually traded)
    """
    if not (tp and tp > 0):
        return False, None, None
    if is_short:
        if ltp <= tp:
            return True, tp, "TARGET_HIT"
        if ltp <= tp * (2.0 - _TP_CAPTURE_PCT):
            return True, ltp, "NEAR_TP_CAPTURE"
        return False, None, None
    if ltp >= tp:
        return True, tp, "TARGET_HIT"
    if ltp >= tp * _TP_CAPTURE_PCT:
        return True, ltp, "NEAR_TP_CAPTURE"
    return False, None, None


def _get_oi_gate_verdict(symbol: str, direction: str) -> str:
    """OI Microstructure gate verdict for entry and exit logic.

    Returns 'OPPOSE' when BOTH buildup AND oi_migration strongly contradict the
    signal direction — smart money is positioned against the trade.
    Returns 'CONFIRM' when at least one signal supports the direction.
    Returns 'NEUTRAL' when inconclusive — never blocks on ambiguity.

    BUY_CE (bullish): OPPOSE if FRESH_SELL+DOWNWARD; CONFIRM if UPWARD or FRESH_BUY/COVERING
    BUY_PE (bearish): OPPOSE if FRESH_BUY+UPWARD;   CONFIRM if DOWNWARD or FRESH_SELL/PROFIT_BOOKING
    THETA_*: always NEUTRAL — OI gate not applicable to premium-collection trades

    A GEX gamma-regime/pin-strike extension was added and then removed the
    same day (2026-07-09) — see CLAUDE.md "Removed GEX extension from Gate
    11" for why. This function is OI-microstructure only again, as it was
    originally.
    """
    if not direction.startswith("BUY_"):
        return "NEUTRAL"
    is_ce = direction.endswith("_CE")
    cache = engine_state.cache
    if not cache:
        return "NEUTRAL"
    sc = cache.symbols.get(symbol)
    if not sc or not getattr(sc, "oi_microstructure", None):
        return "NEUTRAL"
    try:
        with cache.lock:
            micro = dict(sc.oi_microstructure)
    except Exception:
        return "NEUTRAL"
    buildup = micro.get("buildup_interpretation", "NEUTRAL")
    oi_migration = micro.get("positioning_state", {}).get("oi_migration", "NEUTRAL")

    if is_ce:
        if oi_migration == "DOWNWARD" and buildup in ("FRESH_SELL", "PROFIT_BOOKING"):
            return "OPPOSE"
        if oi_migration == "UPWARD" or buildup in ("FRESH_BUY", "COVERING"):
            return "CONFIRM"
    else:  # BUY_PE
        if oi_migration == "UPWARD" and buildup in ("FRESH_BUY", "COVERING"):
            return "OPPOSE"
        if oi_migration == "DOWNWARD" or buildup in ("FRESH_SELL", "PROFIT_BOOKING"):
            return "CONFIRM"
    return "NEUTRAL"


def _calculate_lots(
    available: float,
    entry_price: float,
    lot_size: int,
    signal_score: float,
    adx: float,
    cfg: dict,
    dte: int = 999,
    strike: float = 0,
    transactiontype: str = "BUY",
) -> int:
    """
    Lots = floor(available × capital_pct × score_mult × adx_mult / cost_per_lot)
    Capped at max_lots_per_order from config. Reduced on expiry day (DTE=0) when configured.

    score_mult: ≥95 → 1.5× | ≥85 → 1.3× | ≥70 → 1.1× | else 1.0×
    adx_mult:   ≥40 → 1.3× | ≥30 → 1.1× | else 1.0×

    cost_per_lot is premium cost (entry_price × lot_size) for a long position,
    or margin required (strike × lot_size × NAKED_SHORT_MARGIN_PCT) for a
    short — margin, not premium, is the constraining resource for a written
    option.
    """
    capital_pct  = float(cfg["capital_per_signal_pct"]) / 100.0
    base_capital = available * capital_pct
    # 2026-11-04 (P4): the score/ADX multipliers used to multiply the user's
    # capital_per_signal_pct by up to 1.95x without their consent. They are now
    # opt-in (`sizing_boost_enabled`, default FALSE) and the boost is capped at
    # 1.5x in total.
    if bool(cfg.get("sizing_boost_enabled", False)):
        score_mult = 1.5 if signal_score >= 95 else (1.3 if signal_score >= 85 else
                     (1.1 if signal_score >= 70 else 1.0))
        adx_mult   = 1.3 if adx >= 40 else (1.1 if adx >= 30 else 1.0)
    else:
        score_mult = adx_mult = 1.0
    risk_capital = base_capital * score_mult * adx_mult
    _boost_cap = base_capital * 1.5 if bool(cfg.get("sizing_boost_enabled", False)) else base_capital
    risk_capital = min(risk_capital, _boost_cap)
    is_short     = _is_short(transactiontype)
    cost_per_lot = _short_margin_required(strike, lot_size, 1) if is_short else (entry_price * lot_size)
    if cost_per_lot <= 0:
        return 0
    lots = int(risk_capital / cost_per_lot)
    # 2026-11-04 (P4): no `max(1, ...)` floor for longs - forcing a lot when the
    # premium budget cannot afford it silently exceeded capital_per_signal_pct.
    # For a SHORT the cost is *margin* (collateral, not risk), so one lot is
    # allowed when the account can post it; otherwise theta could never trade.
    final_lots = min(lots, int(cfg["max_lots_per_order"]))
    if is_short and final_lots < 1 and available >= cost_per_lot:
        final_lots = 1

    # Expiry-day lot reduction: cut position size on DTE=0 to limit gamma risk
    reduction_pct = float(cfg.get("expiry_day_lot_reduction_pct") or 0)
    if reduction_pct > 0 and dte == 0 and final_lots > 0:
        final_lots = max(1, round(final_lots * (1 - reduction_pct / 100)))
        logger.info("[PAPER] expiry-day lot reduction %.0f%% -> %d lots", reduction_pct, final_lots)

    return final_lots


def _get_consecutive_wins(cur, user_id: str, look_back: int = 10) -> int:
    """Count how many of the most recent completed trades are all wins (no loss in between)."""
    cur.execute(
        """
        SELECT pnl FROM paper_orders
        WHERE user_id = %s AND status = 'complete'
        ORDER BY closed_at DESC LIMIT %s
        """,
        (user_id, look_back),
    )
    streak = 0
    for row in cur.fetchall():
        if float(row["pnl"] or 0) > 0:
            streak += 1
        else:
            break
    return streak


def _expiry_str_to_date(expiry_angel: str) -> Optional[date]:
    """Parse Angel expiry string (DD-MON-YYYY) to Python date, or None on failure."""
    iso = _expiry_from_angel(expiry_angel)
    if iso and len(iso) == 10:
        try:
            return datetime.strptime(iso, "%Y-%m-%d").date()
        except Exception:
            return None
    return None


def _now_str() -> str:
    return datetime.now(IST).strftime("%d-%b-%Y %H:%M:%S")


def _expiry_to_angel(expiry_ymd: str) -> str:
    """YYYY-MM-DD → DD-MON-YYYY (AngelOne format, uppercase month)."""
    try:
        return datetime.strptime(expiry_ymd, "%Y-%m-%d").strftime("%d-%b-%Y").upper()
    except Exception:
        return expiry_ymd


def _expiry_from_angel(expiry_angel: str) -> Optional[str]:
    """DD-Mon-YYYY (or DD-MON-YYYY) → YYYY-MM-DD."""
    if not expiry_angel:
        return None
    try:
        return datetime.strptime(expiry_angel, "%d-%b-%Y").strftime("%Y-%m-%d")
    except Exception:
        pass
    # Try common Angel variants
    for fmt in ("%d%b%Y", "%d-%B-%Y"):
        try:
            return datetime.strptime(expiry_angel, fmt).strftime("%Y-%m-%d")
        except Exception:
            pass
    return expiry_angel


def _fill_order(cur, order: dict, fill_price: float) -> None:
    """Transition a PENDING limit order to 'open' (filled)."""
    user_id       = str(order["user_id"])
    quantity      = order["quantity"]
    is_short      = _is_short(order)
    strike        = float(order.get("strikeprice", 0) or 0)
    lot_size      = int(order.get("lotsize", 0) or 0)
    lots          = int(order.get("lots", 0) or 0)
    balance_delta = _entry_balance_delta(is_short, fill_price, quantity, strike, lot_size, lots)
    now_s         = _now_str()

    cur.execute(
        """
        UPDATE paper_orders SET
            status = 'open', orderstatus = 'open',
            averageprice = %s, filledshares = %s, unfilledshares = 0,
            fill_price = %s, filled_at = NOW(),
            filltime = %s, updatetime = %s
        WHERE id = %s AND status = 'open pending'
        """,
        (round(fill_price, 2), quantity, round(fill_price, 2), now_s, now_s, order["id"]),
    )
    if cur.rowcount == 0:
        # Order was already filled or cancelled concurrently — skip balance debit.
        logger.warning("[PAPER] _fill_order skipped order=%d — already filled or status changed", order["id"])
        return
    cur.execute(
        "UPDATE paper_trading_accounts SET virtual_balance = virtual_balance + %s WHERE user_id = %s",
        (balance_delta, user_id),
    )
    _log_event(cur, order["id"], user_id, "FILLED",
               {"fill_price": fill_price, "balance_delta": balance_delta, "is_short": is_short})
    logger.info("[PAPER] Order %d FILLED @ ₹%.2f user=%s", order["id"], fill_price, user_id)


def _close_order(cur, order: dict, exit_price: float, exit_reason: str) -> None:
    """Close a filled order, compute P&L, return proceeds/margin to virtual balance."""
    user_id    = str(order["user_id"])
    quantity   = order["quantity"]
    fill_price = float(order.get("fill_price") or order.get("averageprice") or 0)
    is_short   = _is_short(order)

    if is_short:
        strike  = float(order.get("strikeprice", 0) or 0)
        lot_size = int(order.get("lotsize", 0) or 0)
        lots     = int(order.get("lots", 0) or 0)
        margin   = _short_margin_required(strike, lot_size, lots)
        pnl      = fill_price * quantity - exit_price * quantity
        balance_credit = margin - exit_price * quantity
    else:
        pnl = exit_price * quantity - fill_price * quantity
        balance_credit = exit_price * quantity
    pnl_basis = fill_price * quantity
    pnl_pct   = (pnl / pnl_basis * 100) if pnl_basis > 0 else 0.0
    now_s     = _now_str()

    cur.execute(
        """
        UPDATE paper_orders SET
            status = 'complete', orderstatus = 'complete',
            exit_price = %s, exit_reason = %s, closed_at = NOW(),
            pnl = %s, pnl_pct = %s, updatetime = %s
        WHERE id = %s AND status = 'open'
        """,
        (round(exit_price, 2), exit_reason,
         round(pnl, 2), round(pnl_pct, 4), now_s, order["id"]),
    )
    if cur.rowcount == 0:
        # Order was already closed by a concurrent code path (monitoring tick + signal hook).
        # Skip balance credit to prevent double-crediting the virtual account.
        logger.warning("[PAPER] _close_order skipped order=%d — already closed (concurrent write guard)", order["id"])
        return
    cur.execute(
        """
        UPDATE paper_trading_accounts
        SET virtual_balance = virtual_balance + %s,
            peak_balance    = GREATEST(peak_balance, virtual_balance + %s)
        WHERE user_id = %s
        """,
        (balance_credit, balance_credit, user_id),
    )
    _log_event(cur, order["id"], user_id, "CLOSED", {
        "exit_price": exit_price, "exit_reason": exit_reason,
        "pnl": round(pnl, 2), "pnl_pct": round(pnl_pct, 2),
    })
    logger.info("[PAPER] Order %d %-18s @ ₹%.2f  P&L=₹%.0f (%.1f%%) user=%s",
               order["id"], exit_reason, exit_price, pnl, pnl_pct, user_id)
    _publish_close_event(user_id, {
        "type": "paper_order_closed",
        "order_id": order["id"],
        "symbol": order.get("symbol"),
        "strike": int(float(order["strikeprice"])) if order.get("strikeprice") is not None else None,
        "option_type": order.get("optiontype"),
        "exit_price": round(exit_price, 2),
        "exit_reason": exit_reason,
        "pnl": round(pnl, 2),
        "pnl_pct": round(pnl_pct, 2),
        "closed_at": now_s,
    })


def _log_event(cur, order_id: int, user_id: str, event_type: str, data: dict) -> None:
    try:
        cur.execute(
            """
            INSERT INTO paper_order_events (order_id, user_id, event_type, event_data)
            VALUES (%s, %s, %s, %s)
            """,
            (order_id, user_id, event_type, json.dumps(data)),
        )
    except Exception as e:
        logger.error("[PAPER-EVENT] audit write failed order=%d event=%s: %s", order_id, event_type, e)


def create_order(
    cur,
    user_id: str,
    symbol: str,
    strike: int,
    option_type: str,
    expiry: str,
    lots: int,
    lot_size: int,
    limit_price: float,
    stoploss: float,
    target_price: float,
    tp2_price: float = 0,
    tp3_price: float = 0,
    original_sl: float = 0,
    rr_at_entry: float = 0,
    tp_sl_source: str = "CONFIG",
    order_source: str = "MANUAL",
    ordertype: str = "LIMIT",
    signal_id: Optional[str] = None,
    signal_score: float = 0,
    signal_direction: str = "",
    adx_at_signal: float = 0,
    fill_immediately: bool = False,
    fill_price: Optional[float] = None,
    fill_latency_ms: int = 0,
    transactiontype: str = "BUY",
    fill_source: str | None = None,
    fill_age_ms: int | None = None,
) -> int:
    """
    Insert a paper_orders row.  Returns the new id.
    Called by routes_paper_trading.py (MANUAL orders) and
    _process_signal_for_user (ALGO orders).
    """
    now           = datetime.now(IST)
    quantity      = lots * lot_size
    is_short      = _is_short(transactiontype)
    orderid       = f"PT-{now.strftime('%Y%m%d%H%M%S')}-{uuid.uuid4().hex[:6].upper()}"
    tradingsymbol = f"{symbol}{now.strftime('%d%b%y').upper()}{strike}{option_type}"
    expiry_angel  = _expiry_to_angel(expiry)

    if fill_immediately and fill_price is not None and fill_price > 0:
        status      = "open"
        avg_price   = fill_price
        filled      = quantity
        unfilled    = 0
        fill_time_s = _now_str()
        filled_at   = now
        actual_fill = fill_price
    else:
        status      = "open pending"
        avg_price   = 0
        filled      = 0
        unfilled    = quantity
        fill_time_s = ""
        filled_at   = None
        actual_fill = None

    cur.execute(
        """
        INSERT INTO paper_orders (
            user_id, variety, ordertype, ordertag, producttype,
            price, triggerprice, quantity, disclosedquantity, duration,
            squareoff, stoploss, trailingstoploss, tradingsymbol,
            transactiontype, exchange, symboltoken, instrumenttype,
            strikeprice, optiontype, expirydate, lotsize, cancelsize,
            averageprice, filledshares, unfilledshares, orderid, text,
            status, orderstatus, updatetime, exchtime, exchorderupdatetime,
            fillid, filltime, parentorderid,
            symbol, lots, target_price, order_source,
            signal_id, signal_score, signal_direction, adx_at_signal,
            fill_price, filled_at, updated_at,
            original_sl, rr_at_entry, tp_sl_source,
            tp2_price, tp3_price, fill_latency_ms,
            fill_source, fill_age_ms
        ) VALUES (
            %s, 'NORMAL', %s, %s, 'INTRADAY',
            %s, 0, %s, 0, 'DAY',
            %s, %s, 0, %s,
            %s, 'NFO', '', 'OPTIDX',
            %s, %s, %s, %s, 0,
            %s, %s, %s, %s, '',
            %s, %s, %s, '', '',
            '', %s, '',
            %s, %s, %s, %s,
            %s, %s, %s, %s,
            %s, %s, NOW(),
            %s, %s, %s,
            %s, %s, %s,
            %s, %s
        )
        RETURNING id
        """,
        (
            user_id, ordertype, (signal_id or "")[:50],
            round(limit_price, 2), quantity,
            round(target_price, 2), round(stoploss, 2), tradingsymbol,
            transactiontype.upper() if transactiontype else "BUY",
            float(strike), option_type, expiry_angel, lot_size,
            round(avg_price, 2), filled, unfilled, orderid,
            status, status, _now_str(),
            fill_time_s,
            symbol, lots, round(target_price, 2), order_source,
            signal_id, round(signal_score, 2), signal_direction, round(adx_at_signal, 2),
            actual_fill, filled_at,
            round(original_sl, 2), round(rr_at_entry, 4), tp_sl_source,
            round(tp2_price, 2), round(tp3_price, 2), fill_latency_ms,
            fill_source, fill_age_ms,
        ),
    )
    row    = cur.fetchone()
    new_id = row["id"]

    if fill_immediately and fill_price is not None and fill_price > 0:
        balance_delta = _entry_balance_delta(is_short, fill_price, quantity, strike, lot_size, lots)
        cur.execute(
            "UPDATE paper_trading_accounts SET virtual_balance = virtual_balance + %s WHERE user_id = %s",
            (balance_delta, user_id),
        )

    _log_event(cur, new_id, user_id,
               "CREATED_AND_FILLED" if fill_immediately else "CREATED",
               {
                   "order_source":   order_source,
                   "entry_price":    fill_price or limit_price,
                   "signal_score":   signal_score,
                   "tp_sl_source":   tp_sl_source,
                   "rr_at_entry":    rr_at_entry,
                   "tp2_price":      tp2_price,
                   "tp3_price":      tp3_price,
                   "fill_latency_ms": fill_latency_ms,
               })
    return new_id
