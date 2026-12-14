# LEVERAGE — Paper Trading Integration: Complete Technical Reference

> Last updated: 2026-06-27  
> Engine version: v3.0  
> Status: Production-ready for paper trading; awaiting market-open live validation

---

## Table of Contents

1. [What Is Built](#1-what-is-built)
2. [System Architecture](#2-system-architecture)
3. [Database Schema](#3-database-schema)
4. [Backend Engine](#4-backend-engine)
5. [WebSocket Fast-Path (Real-Time TP/SL)](#5-websocket-fast-path)
6. [API Endpoints](#6-api-endpoints)
7. [Frontend](#7-frontend)
8. [Auto-Execution Flow — End to End](#8-auto-execution-flow)
9. [Manual Trading Flow](#9-manual-trading-flow)
10. [Safety Gates Reference](#10-safety-gates-reference)
11. [Exit Reasons Reference](#11-exit-reasons-reference)
12. [Market-Open Checklist for Monday](#12-market-open-checklist)
13. [Deployment to leveragequant.tech](#13-deployment)
14. [What to Watch on First Market Day](#14-what-to-watch)

---

## 1. What Is Built

A fully integrated paper trading system embedded directly in the LEVERAGE Options Analytics dashboard. It runs alongside the live signal engine and shares its real-time data (WebSocket ticks, options chain, signal scores).

**Key capabilities:**
- **Auto-execution** — signal engine fires → paper order is placed automatically with analytically derived TP/SL
- **Manual trades** — user places MARKET or LIMIT orders via the frontend form
- **Real-time TP/SL** — WebSocket tick callback closes positions in under 1ms (no DB polling)
- **30-second monitoring** — APScheduler job handles EOD exits, trailing SL, HOLD logic, pending limit fills
- **10 configurable safety gates** — per-user risk controls (score threshold, concurrent limit, daily loss, drawdown, etc.)
- **15 exit reasons** — full granularity for performance attribution in the History tab
- **Performance analytics** — Sharpe ratio, win rate, profit factor, drawdown, streaks, per-period P&L chart

---

## 2. System Architecture

```
AngelOne WebSocket
       │
       ▼
data_worker._on_tick()
       │
       ▼  engine._on_position_tick_callback
       │
       ├──────────────────────────────────────────────────┐
       │                                                  │
       ▼                                                  ▼
PositionManager.on_websocket_tick()          PaperTradingEngine.on_tick_fast_path()
  (live real-money positions)                  (paper positions — sub-ms TP/SL)
                                                         │
                                               _token_position_map lookup (O(1))
                                                         │
                                               _close_queue.put(order_id, price, reason)
                                                         │
                                               pt-close-worker daemon thread
                                                         │
                                               PostgreSQL UPDATE paper_orders


signal_engine.on_signal()
       │
       ▼
PaperTradingEngine.on_signal_received(symbol, result)
       │
  for each user with auto_execute_enabled = TRUE:
       │
  Gate 0..10 checks (all configurable per user)
       │
  create_order() → INSERT paper_orders
       │
  _refresh_position_cache() → rebuilds _token_position_map


APScheduler (every 30 seconds)
       │
PaperTradingEngine.monitoring_tick()
       ├── _check_pending_orders()    — fill LIMIT orders when LTP crosses limit price
       ├── _check_open_orders()       — TP/SL/EOD/pre-EOD/Friday/expiry day exits
       │       └── _maybe_trail_sl() — upward-only trailing SL updates
       ├── _maybe_exit_on_hold()      — HOLD signal handling per symbol
       ├── _check_daily_target()      — auto-disable when daily profit target hit
       └── _refresh_position_cache() — rebuilds WS fast-path cache
```

**Process model:** Single Gunicorn worker (`workers=1`). The signal engine, APScheduler, and paper trading engine all live in the same process. SSE uses `threading.Event` — process-local, so multi-worker would break it. **Never increase workers.**

---

## 3. Database Schema

**Tables (all in PostgreSQL, managed by Alembic):**

### `paper_orders` — Single source of truth (59 columns)

| Column group | Columns |
|---|---|
| Identity | `id`, `user_id`, `order_type` (ALGO/MANUAL), `status` (pending/open/closed/cancelled) |
| Instrument | `symbol`, `strikeprice`, `optiontype`, `expiry`, `tradingsymbol`, `token` |
| Order params | `price` (limit), `quantity`, `lots`, `lotsize`, `averageprice`, `fill_price` |
| TP/SL | `target_price`, `stoploss`, `tp2_price`, `tp3_price`, `rr_ratio` |
| Analytics source | `analytics_tp`, `analytics_sl`, `trade_structure`, `signal_score` |
| Trailing | `trailing_active`, `trailing_sl_pct`, `breakeven_sl_trigger_pct` |
| EOD metadata | `eod_square_off`, `closed_at`, `exit_reason`, `exit_price` |
| P&L | `realised_pnl`, `brokerage` |
| Signal context | `signal_direction`, `signal_strength`, `entry_reason` |
| Timestamps | `created_at`, `filled_at`, `updated_at` |

### `paper_auto_config` — Per-user auto-execution settings (32 columns)

All 10 safety gates + TP/SL fallbacks + trailing config + HOLD config + daily automation settings. One row per user. Created automatically on first login.

### `paper_trading_accounts` — Virtual balance

| Column | Purpose |
|---|---|
| `virtual_balance` | Current balance (starts at ₹10L) |
| `peak_balance` | All-time high balance (used for drawdown gate 4B) |

### `paper_order_events` — Audit trail

Every significant event (order opened, SL updated, trailing activated, gate block) is written here with a JSON payload.

### Migrations

| # | Description |
|---|---|
| 004 | Initial paper trading tables (legacy positions/history) |
| 005 | `paper_orders` as single source of truth |
| 006 | Additional columns (analytics TP/SL, trade structure) |
| 007 | Safety gate columns (gates 3B, 4B, 9, 10) |
| 008 | `peak_balance` for drawdown tracking |
| 009 | `revenge_cooldown_hours` column |
| 010 | 6 performance indexes on `paper_orders` |
| 011 | Drops orphan `paper_positions` + `paper_trade_history` tables |

---

## 4. Backend Engine

**File:** `scripts/server/paper_trading_engine.py` (1,756 lines)

### Singleton Pattern

```python
_paper_engine: Optional[PaperTradingEngine] = None

def get_paper_engine() -> PaperTradingEngine:
    global _paper_engine
    if _paper_engine is None:
        _paper_engine = PaperTradingEngine()
    return _paper_engine
```

### Key Methods

| Method | Called by | What it does |
|---|---|---|
| `on_signal_received(symbol, result)` | `signal_engine.py` | Receives every signal; forks to all auto-enabled users; runs all gates; places order |
| `monitoring_tick()` | APScheduler (30s) | Fills limit orders; checks TP/SL/EOD; trails SL; handles HOLD; rebuilds WS cache |
| `on_tick_fast_path(tick)` | `app_factory.py` WS callback | Sub-ms TP/SL check using in-memory cache; queues DB write |
| `_process_signal_for_user(user_id, cfg, symbol, result)` | `on_signal_received` | Gate checks 0-10; creates order if all pass |
| `_check_open_orders(cur, user_cfgs)` | `monitoring_tick` | Loops all open orders; exits on TP/SL/EOD/HOLD/expiry |
| `_maybe_trail_sl(cur, order, ltp)` | `_check_open_orders` | TP-relative breakeven trail + optional % trail |
| `_refresh_position_cache(cur)` | `monitoring_tick` | Rebuilds `_token_position_map` from live open orders |
| `_drain_close_queue()` | Daemon thread | Drains `_close_queue`; writes `_fast_close()` to DB |

### Lot Sizing

```python
LOT_SIZES = {"NIFTY": 75, "BANKNIFTY": 30, "FINNIFTY": 40}

# Capital allocation
capital_pct = cfg["capital_per_signal_pct"] / 100        # e.g. 5%
allocated    = account["virtual_balance"] * capital_pct  # e.g. ₹50,000
lots         = max(1, int(allocated / (ltp * lot_size)))
lots         = min(lots, cfg["max_lots_per_order"])       # capped

# Win streak boost: +10% lots if last 3 trades were all profitable
```

### TP/SL Priority

1. `exit_strategy.targets[0].price` — signal analytics first target (strictly)
2. `exit_strategy.invalidity_level` — option-premium SL
3. `trade_structure` — SMC + OI computed level
4. Config fallback: `default_tp_pct` / `default_sl_pct` % of fill price

### Breakeven + Trailing SL

```
trigger_distance = (breakeven_sl_trigger_pct / 100) × (TP − entry)
Fires when: LTP ≥ entry + trigger_distance
After fire: SL = max(current_sl, LTP − trigger_distance)   ← upward-only
```

When `trailing_active = TRUE` and SL is subsequently hit → exit reason is `BREAKEVEN_HIT` (not `SL_HIT`).

---

## 5. WebSocket Fast-Path

**Why:** The APScheduler tick runs every 30 seconds. If NIFTY moves 20 points in 5 seconds, TP/SL is missed for up to 30s. The fast-path catches it in under 1ms.

**How the callback chain is wired** (`app_factory.py`):

```python
# 1. Original PositionManager callback
engine._on_position_tick_callback = on_websocket_tick_for_positions

# 2. Paper engine wraps it — both get every tick
_prev_tick_cb = engine._on_position_tick_callback

def _ws_tick_with_paper(tick_data: dict):
    _prev_tick_cb(tick_data)                     # → PositionManager
    _pt_engine.on_tick_fast_path(tick_data)      # → PaperEngine

engine._on_position_tick_callback = _ws_tick_with_paper
```

**Fast-path execution** (`on_tick_fast_path`):

```python
token = tick["token"]
price = tick["price_rupees"]

with self._cache_lock:
    entries = self._token_position_map.get(token, [])  # O(1)

for entry in entries:
    if entry["tp"] > 0 and price >= entry["tp"]:
        self._queue_fast_close(entry["id"], price, "TARGET_HIT")
    elif entry["sl"] > 0 and price <= entry["sl"]:
        self._queue_fast_close(entry["id"], price, "SL_HIT")
```

**Background close worker** (daemon thread, runs for app lifetime):

```python
def _drain_close_queue(self):
    while True:
        order_id, price, reason = self._close_queue.get()
        self._fast_close(order_id, price, reason)

def _fast_close(self, order_id, price, reason):
    with auth.get_db() as conn:
        cur = conn.cursor()
        cur.execute(
            "UPDATE paper_orders SET status='closed', exit_price=%s, exit_reason=%s, ... "
            "WHERE id=%s AND status='open'",   # concurrent-close guard
            (price, reason, order_id)
        )
        if cur.rowcount == 0:
            return   # already closed by monitoring tick — no double credit
```

**Cache invalidation:** `_token_position_map` is rebuilt every 30s by `monitoring_tick` → `_refresh_position_cache`. A new order placed via API also calls `_refresh_position_cache` immediately.

**Startup cache prime:** On app start, `monitoring_tick()` is called once immediately after the APScheduler job is registered (not waiting 30s for first tick).

**Token resolution:** `_refresh_position_cache` scans `cache.greeks_chain` to find the WS subscription token for each open position's `(symbol, strike, optionType)`. If the token can't be resolved (e.g. strike not in live chain), a debug log is emitted and that position falls back to 30s monitoring — still correct, just slower.

---

## 6. API Endpoints

All routes are under `/api/paper/`. All require JWT auth (`X-Auth-Token` header).

**File:** `scripts/server/routes_paper_trading.py` (1,250 lines)

| Method | Path | What it returns |
|---|---|---|
| `GET` | `/api/paper/account` | `{virtual_balance, realised_pnl, unrealised_pnl, open_positions, today_realised}` |
| `GET` | `/api/paper/positions` | Array of open position objects with LTP, unrealised P&L |
| `POST` | `/api/paper/open` | Place MARKET paper trade manually (legacy endpoint) |
| `POST` | `/api/paper/close/<id>` | Force-close an open position at current LTP |
| `GET` | `/api/paper/history` | Closed trades + 17-field stats object (Sharpe, win rate, etc.) |
| `GET` | `/api/paper/config` | User's auto-execution config (all 32 fields) |
| `PUT` | `/api/paper/config` | Update config; disabling auto-exec cancels all ALGO pending orders |
| `GET` | `/api/paper/orders` | Full order book — all statuses; filterable by `?status=open` etc |
| `POST` | `/api/paper/orders/manual` | Place MARKET or LIMIT manual order with explicit TP/SL |
| `PUT` | `/api/paper/orders/<id>` | Modify TP, SL, or limit price on an open/pending order |
| `DELETE` | `/api/paper/orders/<id>` | Cancel a pending LIMIT order |
| `GET` | `/api/paper/chain/<symbol>` | Live options chain for the trade form (CE + PE strikes) |
| `GET` | `/api/paper/export` | Download closed trades as CSV; `?date=YYYY-MM-DD` for single day |
| `GET` | `/api/paper/stats` | 17 performance stats (Sharpe, profit factor, win rate, streaks) |
| `GET` | `/api/paper/trends` | P&L series for chart — `?period=daily\|weekly\|monthly` |

---

## 7. Frontend

**All components in:** `frontend/src/features/paper-trading/`

### PaperTradingPanel.jsx (909 lines) — Main container

- **Position in layout:** Immediately after EIFEPanel (signal synthesis); before streaming/archive tab strip
- **Polls every 5 seconds:** account, positions, open orders, stats
- **3 tabs:** Positions | Order Book | History
- **Controls:** `Auto OFF/ON` toggle (calls `PUT /api/paper/config`) · `+ New Trade` (opens manual order form) · `⚙` settings (opens AutoExecSettings inline)
- **Trade form:** Symbol selector → Strike selector (from live chain) → MARKET/LIMIT → Lots → TP/SL → Submit
- **Settings panel (inline):** All 32 config fields grouped into sections: Entry Controls, TP/SL Fallbacks, Trailing SL, Post-SL Safety, Breakeven & Flip, HOLD Handling, Safety Gates, Daily Automation

### PaperOrderBook.jsx (563 lines) — Order management

- Shows all orders; 5 filter tabs: All | Open | Pending | Closed | Cancelled
- Inline TP/SL modification (editable fields per row)
- Cancel (pending) / Close (open) action buttons
- Displays: symbol, strike, type, lots, fill price, current LTP, unrealised P&L, entry/exit reason

### PaperTradingHistory.jsx (476 lines) — Performance analytics

- **9 stat cards:** Win Rate, Sharpe Ratio, Profit Factor, Best Trade, Worst Trade, Win Streak, Loss Streak, Avg Hold Time, ALGO vs Manual split
- **Recharts AreaChart:** Cumulative P&L curve with period selector (daily / weekly / monthly)
- **Exit reason breakdown:** Bar chart of all 15 exit reasons
- **Auto-refresh:** Polls every 5s while History tab is active
- **CSV export:** Button calls `GET /api/paper/export`

### Zustand Store — `frontend/src/stores/paperTradingStore.js`

```js
{
  account: { virtual_balance, realised_pnl, unrealised_pnl, open_positions, today_realised },
  positions: [],
  orders: [],
  config: { auto_execute_enabled, min_signal_score, ... all 32 fields },
  stats: { win_rate, sharpe_ratio, profit_factor, ... 17 fields },
  history: { trades: [], ...stats },
  trends: { daily: [], weekly: [], monthly: [] },
}
```

### API Service — `frontend/src/services/paperTradingApi.js`

All 15 endpoints wrapped with `fetch` + JWT header injection from `authStore`.

---

## 8. Auto-Execution Flow — End to End

```
1. Market opens (9:15 AM IST)
   AngelOne WebSocket connects → data_worker receives ticks

2. Signal engine runs every N seconds
   signal_engine.on_signal() → computes score, direction, trade_structure, exit_strategy

3. Signal score ≥ threshold (typically 80–95)
   signal_engine calls PaperTradingEngine.on_signal_received(symbol, result)

4. Engine iterates all users with auto_execute_enabled = TRUE
   For each user: _process_signal_for_user(user_id, cfg, symbol, result)

5. Gate checks (in order, all must pass):
   Gate 0  Revenge cooldown not active
   Gate 1  signal_score ≥ cfg["min_signal_score"]
   Gate 2  open orders < cfg["max_concurrent_orders"]
   Gate 3  no open order at this exact strike
   Gate 3B per-strike cooldown not active
   Gate 4  today's realised loss < cfg["max_daily_loss_pct"]
   Gate 4B drawdown from peak_balance < cfg["max_drawdown_pct"]
   Gate 5  if last trade was SL_HIT: score ≥ post_sl_score_threshold
   Gate 6  R:R ratio ≥ cfg["min_rr_ratio"]
   Gate 7  time ≥ 9:20 AM IST (market open noise buffer)
   Gate 8  time < 3:00 PM IST (no new entries after cutoff)
   Gate 9  consecutive SL hits < cfg["max_consecutive_losses"]
   Gate 10 potential loss ≤ cfg["max_single_trade_loss_pct"] × balance

6. All gates pass → create_order() called
   - Resolves TP/SL from analytics (4-level priority cascade)
   - Resolves strike from signal result; looks up expiry
   - INSERTs paper_orders row with status='open' (MARKET) or status='pending' (LIMIT)
   - Calls _refresh_position_cache() to add to WS fast-path map immediately

7. Order is live
   Every WS tick: on_tick_fast_path() checks LTP vs TP/SL in O(1)
   Every 30s: monitoring_tick() runs full check (trailing SL, EOD, HOLD, etc.)

8. Exit triggered (TP/SL/EOD/HOLD/flip)
   paper_orders: status → 'closed', exit_price, exit_reason, closed_at, realised_pnl
   paper_trading_accounts: virtual_balance and peak_balance updated
   paper_order_events: audit event written
   _token_position_map: entry evicted in next 30s refresh
```

---

## 9. Manual Trading Flow

1. User clicks **+ New Trade** in the frontend
2. Selects Symbol (NIFTY/BANKNIFTY/FINNIFTY) → Strike (from live chain) → CE/PE
3. Enters lots, TP, SL, order type (MARKET/LIMIT with limit price)
4. Submits → `POST /api/paper/orders/manual`
5. Backend creates `paper_orders` row (`order_type = 'MANUAL'`)
6. For MARKET: status immediately `open`, fill_price = current LTP
7. For LIMIT: status `pending`; monitoring_tick fills it when LTP crosses limit price (within 30s)
8. Both paths: added to WS fast-path cache; TP/SL monitored identically to ALGO orders

---

## 10. Safety Gates Reference

| Gate | Config field | Default | What blocks |
|---|---|---|---|
| 0 | `revenge_cooldown_hours` | — | Cooldown after consecutive losses |
| 1 | `min_signal_score` | 95 | Signal below threshold |
| 2 | `max_concurrent_orders` | 3 | Too many open positions |
| 3 | _(strike match check)_ | — | Duplicate at same strike |
| 3B | `strike_cooldown_seconds` | 300 | Re-entry too soon on same strike |
| 4 | `max_daily_loss_pct` | — | Daily loss limit exceeded |
| 4B | `max_drawdown_pct` | — | Drawdown from peak balance exceeded |
| 5 | `post_sl_score_threshold` | 95 | After a SL hit, requires higher confidence |
| 6 | `min_rr_ratio` | 1.0 | Risk:Reward below threshold |
| 7 | _(hardcoded 9:20 AM)_ | — | Market open noise period |
| 8 | _(hardcoded 3:00 PM)_ | — | No new entries after cutoff |
| 9 | `max_consecutive_losses` | 3 | Too many consecutive SL hits |
| 10 | `max_single_trade_loss_pct` | 2 | Single-trade loss % too large |

---

## 11. Exit Reasons Reference

| Exit Reason | Triggered by |
|---|---|
| `TARGET_HIT` | LTP ≥ tp (fast-path or monitoring tick) |
| `SL_HIT` | LTP ≤ sl AND trailing_active = FALSE |
| `BREAKEVEN_HIT` | LTP ≤ sl AND trailing_active = TRUE (sl was moved to breakeven) |
| `EOD_SQUARE_OFF` | LTP 3:20 PM — standard end of day |
| `FRIDAY_EOD` | 3:15 PM on Friday |
| `EXPIRY_DAY_AUTO_CLOSE` | 2:30 PM on expiry day |
| `ITM_DELTA_EXIT` | 2:45 PM expiry day, delta > 0.8 |
| `PRE_EOD_TP_PROGRESS` | 3:00–3:14 PM, ≥50% of TP range captured |
| `SIGNAL_FLIP` | Signal direction reverses (CE→PE or PE→CE) with score ≥ flip_score_threshold |
| `HOLD_PROFIT_EXIT` | Signal is HOLD, position ≥ hold_exit_profit_pct% towards TP |
| `HOLD_TIMEOUT` | Signal stayed HOLD longer than hold_exit_minutes |
| `MANUAL_CLOSE` | User clicked Close in frontend (or `POST /api/paper/close/<id>`) |
| `CANCELLED` | User cancelled a pending LIMIT order |
| `EXPIRED` | Pending LIMIT order sat unfilled > 30 minutes |
| `USER_DISABLED` | User turned off auto-execution while order was open |

---

## 12. Market-Open Checklist for Monday

Run through this **before 9:15 AM IST Monday**:

### Backend
- [ ] Backend running: `python serve_windows.py` (check `logs/backend_dev_err.log` — look for `"[PAPER] monitoring job registered"` and `"[PAPER] WS fast-path monitoring wired"`)
- [ ] `alembic current` → should show `011` (all migrations applied)

### Frontend
- [ ] Frontend running: `cd frontend && npm run dev`
- [ ] Open `http://localhost:5173`
- [ ] Scroll to Paper Trading section (just below the EIFE signal panel)

### Enable Auto-Execution
- [ ] Click **"Auto OFF"** button in Paper Trading panel → it should flip to **"Auto ON"** (green)
- [ ] Click **⚙ settings** → review Min Signal Score (start conservative: 80–85 is reasonable for initial testing; default 95 may block all trades if engine rarely hits that score)
- [ ] Confirm Max Concurrent Orders = 2–3 for first day

### At Market Open
- [ ] Watch `logs/backend_dev_err.log` for: `[WS] Connected` (AngelOne WebSocket live)
- [ ] Within minutes of 9:15: watch for `[PAPER] signal received` and `[PAPER] Gate X blocked` or `[PAPER] order placed` messages
- [ ] If a trade fires: check Order Book tab — it should appear with status `open` and LTP ticking

### If Nothing Happens
- The signal score may be below your Min Signal Score setting — lower it temporarily to 70 to confirm the pipeline is live
- Check `[PAPER] Gate 1 blocked: score=XX < threshold=YY` in logs to confirm signals are reaching the engine but being filtered

---

## 13. Deployment to leveragequant.tech

The production infrastructure is already fully configured.

**Files:**
- `Dockerfile` — Multi-stage: Node 20 builds frontend, Python 3.10 serves backend
- `docker-compose.yml` — PostgreSQL 15 + app container
- `deploy/nginx/options-trading.conf` — nginx reverse proxy for `leveragequant.tech`
- `gunicorn_config.py` — `workers=1`, `worker_class=gthread`, `threads=4`

**Deployment sequence (when ready):**

```bash
# 1. Run migrations on production DB
alembic upgrade head

# 2. Build and start
docker-compose up -d --build

# 3. Verify
curl https://leveragequant.tech/api/status
curl https://leveragequant.tech/api/paper/account  # needs auth header
```

**Recommended deploy criteria:**
- Paper trade for 1–2 full market weeks
- Win Rate > 40%, Profit Factor > 1.2, Sharpe > 0.5 over ≥ 20 closed trades
- No unexpected crashes or missed TP/SL exits during a full week
- Manually verify the CSV export matches what you see in the History tab

---

## 14. What to Watch on First Market Day

### Things most likely to need attention

**1. AngelOne WebSocket subscription scope**
The fast-path cache only works for tokens that are actively subscribed in the WS feed. If the live chain doesn't include the exact strike that was traded (e.g. far OTM), the fast-path won't fire — the position falls back to 30s monitoring. This is safe but slower. Watch for `[PAPER-FAST] no WS token for ... — falling back to 30s monitor` in logs.

**2. Signal score calibration**
The default `min_signal_score = 95` is conservative. The engine may generate scores of 75–90 on most days. If you see no trades on Day 1, check Gate 1 blocks in logs and lower the threshold. Don't go below 65 — below that the signal has low directional confidence.

**3. TP/SL analytics availability**
The TP/SL cascade falls back to config defaults if signal analytics don't provide levels. Watch for `[PAPER] CONFIG_FALLBACK` in logs — this means `exit_strategy` was missing from the signal result. The trade still executes but with percentage-based TP/SL (less precise).

**4. HOLD signal handling**
When the signal engine outputs `HOLD`, the paper engine handles it via `_maybe_exit_on_hold()`. On the first day: watch that open positions don't get closed prematurely if the signal briefly hits HOLD. The `hold_exit_minutes` (default 5 min) controls this.

**5. Expiry day (Thursday)**
If you're live on a Thursday, the expiry-day exits fire at 2:30 PM. Make sure open positions are correctly auto-closed. Watch `exit_reason = 'EXPIRY_DAY_AUTO_CLOSE'` in the Order Book.

### Not expected to need attention (confirmed working)
- Concurrent close guard (double-credit prevention) ✅
- BREAKEVEN_HIT vs SL_HIT labeling ✅
- Trailing SL upward-only enforcement ✅
- Config validation (50–100 range for all score fields) ✅
- History auto-refresh (5s polling while tab open) ✅
- Startup fast-path cache prime (no 30s blind window) ✅
- All 136 unit tests passing ✅
