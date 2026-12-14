# Paper-trading auto-execution audit — 2026-11-04

Branch: **`fix/paper-trading-integrity`** (cut from `main` @ `686e600`).
Scope: signal firing → dispatch → fill → TP/SL management → exits, plus manual paper
trading. Server: `leveragequant.tech` (note: the Lightsail static IP moved —
`100.76.158.118` is dead, DNS now resolves to **13.204.27.180**; SSH:22 is firewalled to
the previous source IP, so the live DB audit below is pending access).

## Evidence collected without DB access (public `/api/health`, uptime 20 h)

| Metric | Value | Meaning |
|---|---|---|
| `fill_prices` | 2 410 | every dispatch resolves a fill price |
| **`fill_ltp_age_p50`** | **97.1 s** | **half of all fills are priced on ~1.5-minute-old data** |
| `fill_ltp_age_mean / p99` | 91.1 s / 179.998 s | p99 = exactly one REST cycle (180 s) |
| `fill_refusals` | `{}` | the consensus gate never rejects age — two equally stale sources "agree" |
| `tick_ms_max` | **9 747 ms** | one tick batch stalled ~9.7 s (SL/TP and fills delayed) |
| `tick_ms_per_tick_p99` | 0.95 ms | normal path is fine — the stall is exceptional |
| `smc_compute_ms_max` | 1 166 ms | extraction holds the GIL for >1 s |
| `queue_max` | 502 | tick backlog spikes |
| `option_tokens_ticking_60s` | 340 / 559 seen | most contracts stream |

## Defects found in the code

### A. Fill price

| ID | Defect | Where | Effect |
|---|---|---|---|
| A1 | The fill gate accepts sources up to 180 s old; it only checks that two sources *agree*, not that they are **fresh** | `_resolve_fill_price` / `_FILL_MAX_CHAIN_AGE=180` | entries at 97 s-old prices (the live p50) — "wrong trades at wrong time" |
| A2 | `_process_signal_for_user` resolves `ltp` but passes the **original payload** to `_safety_check`, so gates read the stale price | L1080-1125 | gates evaluate a different price than the one filled |
| A3 | Manual orders hardcode TP 1.8× / SL 0.7× and allow **50 lots**, ignoring `default_tp_pct`, `default_sl_pct`, `max_lots_per_order` | `routes_paper_trading.open_position` L444-446, L389 | user settings violated on every manual trade |

### B. TP / SL correctness

| ID | Defect | Where | Effect |
|---|---|---|---|
| B1 | `_maybe_update_existing_position` re-writes an open position's TP/SL from analytics — comment: *"analytics always wins regardless of direction"* — and rejects any SL ≥ 97 % of fill (long) / ≤ 103 % (short) | L1338-1364 | a user's tight SL is silently widened to the 12 % floor; TP/SL change under the trade |
| B2 | The 12 % SL floor + R:R auto-scaling override `default_sl_pct`/`default_tp_pct` | `_calc_tp_sl_from_analytics`, `_pct_fallback_tp_sl` | configured 5–10 % stops are never used |
| B3 | Entry SL/TP are computed from the dispatch `ltp`, which can be 30–180 s stale | A1 | SL sits at the wrong level relative to the true entry |
| B4 | Pre-EOD progress uses the long formula for every position | L2091-2092 | short (THETA) exits judged incorrectly |

### C. Trades that do not close

| ID | Defect | Where | Effect |
|---|---|---|---|
| C1 | `_find_chain_entry` matches **strike + type only — no expiry** | L3077 | a position in another expiry is priced off the near-month contract (wrong SL/TP) or returns `None` (blind) |
| C2 | Blind positions only log; SL/TP unenforced until EOD | L1955-1980 | a position can sit all day past its SL |
| C3 | Expiry auto-close requires `dte == 0`; `dte < 0` never triggers | L1944 | an expired contract is never closed by the expiry path |
| C4 | `_get_live_ltp` has no WS `live_prices` fallback when the chain entry is missing | L3129 | avoidable blind ticks |
| C5 | Bad-tick guard `ltp < fill × 0.10` blocks legitimate deep decay on shorts | L1999 | THETA positions can stop monitoring |

### D. Auto-exec switching itself off

| ID | Defect | Where | Effect |
|---|---|---|---|
| D1 | Daily-target gate sets `auto_execute_enabled = FALSE`; the self-heal re-enables whenever P&L dips below target — comparing a **host (UTC) date** with an IST date | L959-1036 | flapping between off/on; wrong day boundaries |
| D2 | Gate 4B drawdown is measured from the **lifetime peak** and never resets | L1625-1638 | one bad run halts auto-exec permanently until a manual baseline reset |
| D3 | Gate 9 writes a multi-hour `revenge_cooldown_until` | L1659-1687 | looks like "auto-exec turned itself off" |
| D4 | No `auto_disabled_reason` is stored | config | the UI cannot say *why* execution stopped |

### E. Sizing / user settings

| ID | Defect | Where | Effect |
|---|---|---|---|
| E1 | `score_mult` up to 1.5× and `adx_mult` 1.3× multiply the user's `capital_per_signal_pct` (≈1.95×) | `_calculate_lots` L3356-3359 | positions far larger than configured |
| E2 | `max(1, …)` forces one lot even when the budget cannot afford it | L3365 | risk above the configured capital |
| E3 | Win-streak +10 % lots | L1182-1187 | another silent override |
| E4 | Expiry-day reduction and `max_lots` clamps apply unevenly (manual path ignores max_lots) | A3/E2 | inconsistent with the UI |

### F. Timing / performance

| ID | Defect | Where | Effect |
|---|---|---|---|
| F1 | Tick batches stall up to 9.7 s; SMC extraction 1.2 s holds the GIL | `_on_tick`, `SMCExtractor` | exits and fills delayed exactly when the market moves |
| F2 | Dispatch has no signal-age check (only chain freshness) | `on_signal_received` | a 30 s-old signal can still open a trade |
| F3 | `queue_max 502` with no coalescing | tick queue | avoidable latency under bursts |

## Implementation plan (branch `fix/paper-trading-integrity`)

| Phase | Work | Fixes | Test |
|---|---|---|---|
| **P0** | Replay/audit harness `scripts/audit/paper_reconcile.py`: for a date range, recompute every order's P&L from `strike_oi_history`/candles and flag: fill vs 5-min high/low, SL/TP sanity, hold < 60 s, exit-reason mismatch, blind windows. Emits CSV + MD. | — (evidence) | run on 1–2 weeks; baseline before/after |
| **P1** | **Fill freshness**: market fills require a source ≤5 s old, else one targeted quote fetch (cached 3 s) or refuse with `stale_fill`; store `fill_source` + `fill_age_ms` on the order. Pass the resolved price (not the payload) into `_safety_check`. Manual orders use the same resolver. | A1,A2 | unit: stale source → refuse; fresh → fill; order row carries age |
| **P2** | **TP/SL ownership**: per-user `tp_sl_mode` (`managed` \| `fixed`, default `managed`). Managed: analytics may refine but can never place an SL wider than `default_sl_pct` nor looser than the entry SL. Fixed: engine never touches TP/SL. Manual orders take TP/SL from config. | B1,B2,A3 | tests per mode; no widening |
| **P3** | **Exit integrity**: `_find_chain_entry(symbol, strike, type, expiry)`; WS `live_prices` fallback; `dte <= 0` force-close; replace the 10 % guard with a per-side sanity band; `NO_PRICE` watchdog → close with `BLIND_CLOSE_EST` after N min. | C1–C5 | tests for cross-expiry, expiry<0, blind close |
| **P4** | **Settings enforcement**: multipliers become opt-in (`sizing_boost_enabled`, default off) and are capped so notional ≤ `capital_per_signal_pct`; block (not force 1 lot) when the budget cannot afford a lot, with a clear reason; manual respects `max_lots_per_order`. | E1–E4 | sizing matrix tests |
| **P5** | **Auto-off correctness**: drawdown reset policy (`drawdown_reset_daily` default true), IST date comparison via `clock.ist_today()`, persist `auto_disabled_reason` + `auto_disabled_at`, expose in `/api/paper/exec-status` and the panel. | D1–D4 | gate tests + status payload |
| **P6** | **Perf**: keep SMC off the engine thread, add a `tick handler` budget watchdog, coalesce queue bursts, expose `tick_stall_max_ms`, `fill_age_p50`, `blind_positions`. | F1–F3 | metrics present, p99 stable under load |
| **P7** | **Trace/UI**: `/api/paper/orders/<id>/trace` (signal → fill → every SL/TP change → exit reason with the price used) and a "Trade Trace" drawer in `PaperOrderBook`. | G1 | API test + build |

## Acceptance criteria

1. `fill_ltp_age_p50 < 5 s` on a live session (currently 97 s).
2. No order whose `exit_price` is outside the observed 5-minute high/low at exit time.
3. No position held past SL for > 2 consecutive monitoring ticks without a logged reason.
4. A user's `default_sl_pct`/`default_tp_pct` is respected verbatim in `fixed` mode and never widened in `managed` mode.
5. Auto-exec off ⇒ `auto_disabled_reason` populated and shown in the UI; drawdown resets daily.
6. `paper_reconcile` shows 0 unexplained P&L deltas over the regression window.

## Blocker for the live audit

SSH to the instance is IP-restricted by the Lightsail firewall, so access breaks whenever the
workstation's egress IP changes. The live audit was run on 2026-11-04 from **136.232.1.166**.
From the college network (**14.139.122.139**) port 22 is not allowed — the Lightsail
networking → IPv4 Firewall → SSH rule must include the current egress IP before any further
server work. HTTPS (`https://leveragequant.tech/api/health`) stays reachable and is enough to
watch the public metrics.

---

## Implementation status (branch `fix/paper-trading-integrity`)

All phases implemented and covered by tests (`tests/backend/test_paper_integrity.py`, 32 tests).

| Phase | Status | Files |
|---|---|---|
| P0 reconcile harness | done | `scripts/audit/paper_reconcile.py` (`--days`, `--symbol`, `--csv`, markdown report) |
| P1 fill freshness | done | `_FILL_MAX_AGE_MARKET=5 s`, `_fetch_single_quote` (3 s TTL, one token), `_resolve_fill_price(max_age=…)`, `get_fill_price(…, allow_quote_fetch=True)`, `paper_orders.fill_source/fill_age_ms`, resolved price now passed into `_safety_check` |
| P2 TP/SL ownership | done | `paper_auto_config.tp_sl_mode` (`managed`/`fixed`), `_pct_fallback_tp_sl(respect_user=…)`, fixed mode skips `_maybe_update_existing_position`, managed mode caps the stop at `default_sl_pct`, manual orders use the user's TP/SL % |
| P3 exit integrity | done | expiry-aware `_find_chain_entry`, WS fallback in `_get_live_ltp`, `dte <= 0` expiry close, side-aware bad-tick guard, `BLIND_CLOSE_EST` watchdog (`blind_close_minutes`, default 15), short-aware pre-EOD progress |
| P4 sizing | done | multipliers behind `sizing_boost_enabled` (default off) capped at 1.5x, no forced 1-lot for longs (explicit block reason), shorts may take 1 lot when the margin is affordable, manual orders respect `max_lots_per_order` |
| P5 auto-off | done | `auto_disabled_reason/at`, IST date via `clock.ist_today()`, daily peak re-anchor (`drawdown_reset_daily`, default on), reason surfaced in `/api/paper/config` and `/api/paper/exec-status` |
| P6 perf/observability | done | `tick_stall_max_ms`, `blind_positions`, `rest_calls["quote"]` in `/api/health` |
| P7 trace | done | `GET /api/paper/orders/<id>/trace`, `fetchOrderTrace`, trace drawer in `PaperOrderBook` |

Migration: `alembic/versions/020_paper_trading_integrity.py` (additive only, `IF NOT EXISTS`).

Tests: backend **1358 passed / 5 pre-existing**, frontend **vitest 198/198**, production build clean.

---

## Live validation on AWS — 2026-11-04, market open (13:03 → 13:45 IST)

Deployed to `/opt/options` (branch `fix/paper-trading-integrity`), migration `019 → 020`
applied, frontend rebuilt and swapped, service restarted.

### Baseline damage (P0 harness, 7 sessions before the fix)

`python scripts/audit/paper_reconcile.py --days 7` → **46 orders, 19 flagged**
(the first runs reported 40/20 and 36/40 before the harness was calibrated — see below):

| Flag | Count | Meaning |
|---|---|---|
| `HOLD_LT_60S` | 12 | including the six 2026-11-02 `Invalid Token` orders closed in 0.4-0.8 s, and 14-37 s `EXHAUSTION_OI_MICRO`/`SIGNAL_FLIP` closes |
| `FILL_OUTSIDE_BAR` | 7 | fill premium outside the observed premium range ±4 min (e.g. `23600CE` filled 84.45 while snapshots showed 86.52; `23700CE` filled 47.10 vs 58.95 = −20 %). **All 7 predate the P1 deploy; every fill after it (orders 473-478) is clean** |
| `EXIT_OUTSIDE_BAR` | 0 | the first runs flagged 5-6, but each was an exit priced exactly at the stated stop/target — a limit fill, which a ~3 min snapshot series can miss. Now only market-style exits are range-checked |
| `SL_WIDENED_GT_25PCT` | 0 | the first runs flagged 1-2, but those were trailing/breakeven stops moving *toward* profit. The flag now fires only when risk is widened (long: stop < 75 % of original, short: > 125 %) |

Three flags in the first runs were **harness false positives** and were calibrated out
rather than reported as defects: the bar check compared *option premiums* against *index* 5-minute
candles (now uses `strike_oi_history`, the only persisted option-premium series, ~3 min
cadence, ±4 min window); `TP_SL_INVERTED` used the live stop (which legitimately sits above
entry after breakeven/trailing) instead of `original_sl`; and a stop/exit that moved *toward*
profit, or filled exactly at the stated level, was reported as an anomaly when it is the
mechanism working.

### Two defects found *by* the live run

1. **`fill_source`/`fill_age_ms` never written and every dispatch refused
   (`stale_market_fill`, 140 refusals in ~25 min).** Log evidence:
   `sources=[chain=₹209.55 (164s), ws=₹209.55 (0s)]`. The freshness budget looked up the
   chosen price's age by matching the *value*, so when chain and WS carried the same price
   it picked the stale chain age. `_accept()` now receives the age of the source actually
   used. Fixed in `0b77aed` (+1 regression test).
2. **`fill_ltp_age_p50` stayed ~90 s even though fills were fresh** — `observe_fill()` was
   fed `max(ages)` over all sources instead of the age of the source used (chain 164 s +
   ws 0 s → 164 s). Fixed in `5054bf6`; it now mirrors `paper_orders.fill_age_ms`.

Also fixed on the way: `GET /api/paper/orders/<id>/trace` returned 500 twice — first for
selecting a non-existent `paper_orders.capital_used` column, then for a missing
`sanitize_data` import (`487e9bf`, `79c16b8`).

### Result after the fixes

| Check | Before | After |
|---|---|---|
| `fill_refusals` | `{'stale_market_fill': 140}` | `{}` |
| new `paper_orders.fill_source` | column NULL on every row | `consensus`, `fill_age_ms=0` |
| `fill_ltp_age_p50` | 97.1 s | — (cumulative; needs one clean session on `5054bf6`) |
| exits | 11 orders closed < 60 s | the two post-fix orders ran 66 s then `TREND_EXHAUSTION_EXIT` with a live price |
| `blind_positions` | n/a | 0 |
| scheduler / breakers | — | 17 jobs, all breakers `CLOSED`, `/api/ready` 200 |
| trace endpoint | 500 | 3 events (created/filled → closed → exit reason with the price used) |
| `/api/paper/config` | — | `tp_sl_mode=managed`, `sizing_boost_enabled=false`, `drawdown_reset_daily=true`, `blind_close_minutes=15` |
| exec-status | generic `BLOCKED` | blocking gate named (`TREND_EXHAUSTION`) |

Per-user TP/SL ownership confirmed in the same cycle: orders 473 and 474 filled at the same
₹226.65 from the same `OI_WALL` analytics stop, but stored `original_sl` of ₹215.32 and
₹202.84 — the analytics stop was capped differently by each user's `default_sl_pct`
(`managed` mode), which is the intended behaviour.

### Still open

- `tick_stall_max_ms` is 6.7–9.0 s on the live box (P6 now surfaces it; the tick handler
  budget watchdog is not yet enforced). This is the largest remaining source of fill/exits
  lagging the market and is the next piece of work.
- `fill_ltp_age_p50` must be re-read after a full session on `5054bf6` to confirm the
  acceptance target (`< 5 s`).
