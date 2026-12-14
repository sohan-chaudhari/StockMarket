# Live verification — paper-trading auto-execution (P0–P7)

Everything that must be checked against a **live market**, in the order it should be run.
Written 2026-11-04 after the P0–P7 deploy so nothing depends on memory next session.

> **The rule this file exists for:** a unit test proves the code does what we wrote.
> Only a live session proves it does what we *meant* — the 04-NOV run found three defects
> (fill freshness matched by price value, `fill_ltp_age` reporting `max(ages)`, and
> `tick_stall_max_ms` counting the overnight silence) that 33 passing tests had not caught.

---

## 0. One command

On the AWS box, market open:

```bash
cd /opt/options && source venv/bin/activate && export PYTHONPATH=/opt/options
python scripts/audit/live_verify.py --minutes 390      # whole session
python scripts/audit/live_verify.py --json             # machine readable
```

Exit code `0` = no failures. `WARN` and `SKIP` do not fail the run (they need judgement).

Then the deeper audit, which replays every order against the observed premium series:

```bash
python scripts/audit/paper_reconcile.py --days 1        # today
python scripts/audit/paper_reconcile.py --days 7        # rolling week
```

Reports land in `reports/paper_reconcile_<ts>.md`.

---

## 1. Process & market data (P6, I1–I29)

| # | Check | Command | PASS |
|---|---|---|---|
| 1.1 | Unit active | `systemctl is-active options-trading` | `active` |
| 1.2 | Scheduler alive | `curl -s localhost:5001/api/health \| jq .jobs` | `scheduler_running: true`, ~17 jobs |
| 1.3 | No critical breaker | `... \| jq .circuit_breakers` | `greeks`/`login`/`ltp`/`market_data` all `CLOSED`. `index_historical_data` may open briefly on cold start |
| 1.4 | Ready | `curl -s -o /dev/null -w '%{http_code}' localhost:5001/api/ready` | `200` after 09:30 (503 while `websocket: stale`, i.e. before open) |
| 1.5 | Ticks flowing | `... \| jq .fetch_metrics.option_ticks` | thousands after 09:15 — the whole chain is streaming |
| 1.6 | Queue healthy | `... \| jq .fetch_metrics.queue_depth` | depth ~0, `queue_drops: 0` |
| 1.7 | Per-tick cost | `... \| jq .fetch_metrics.tick_ms_per_tick_p99` | **< 5 ms** (p50 ~0.3 ms) |
| 1.8 | Tick stall | `... \| jq .fetch_metrics.tick_stall_max_ms` | **< 2 000 ms**. Was **6 700–9 000 ms** before — this is the open item |
| 1.9 | Metric honesty | `... \| jq .fetch_metrics.tick_gap_last_ms` | small while open; grows after 15:30 (out-of-session gaps must **not** raise `tick_stall_max_ms`) |
| 1.10 | Broker auth | `grep -c AG8001 logs/trading.log` | `0` (924 on 2026-11-02 was the failure mode) |

## 2. Chain & signals (I1–I5, I21–I24)

| # | Check | Command | PASS |
|---|---|---|---|
| 2.1 | Signal age honest | `curl -s .../api/signals \| jq '.latest.signal_age_secs, .latest.chain_state'` | age ≤ 300 s, `chain_state` `LIVE` (never all-day `UNKNOWN`) |
| 2.2 | Chain guard quiet | `grep CHAIN-GUARD logs/trading.log \| tail` | only if a greeks fetch genuinely failed (chain age > 300 s) |
| 2.3 | Priced against | `/api/signals` → `latest.top_opportunity.ltp_source`, `provenance.spot_source` | `WS` / `WS_SPOT` (not `DB`, not `BATCH` on a live band strike) |
| 2.4 | Model State gating | UI → Model State with `signal = NO_SIGNAL` | entry zones / thesis / targets / decay show `--` or "no active setup", never a preserved thesis |
| 2.5 | Option chain ticking | UI → Chain Analytics, watch the ATM row for 10 s | LTP updates ≥ 1/s, not every 20 s |
| 2.6 | Chain window logged | `grep CHAIN-WINDOW logs/trading.log \| tail -2` | CE/PE counts and strike ranges; near-expiry asymmetry is broker-defined, not a bug |

## 3. Fill integrity (P1) — the core of the audit

| # | Check | Command | PASS |
|---|---|---|---|
| 3.1 | Provenance recorded | `fill_source`, `fill_age_ms` on every order created after 2026-11-04 13:36 IST | never NULL |
| 3.2 | Freshness | `select max(fill_age_ms) from paper_orders where created_at > today` | **≤ 5 000 ms** (was 97 000–180 000 ms) |
| 3.3 | Source mix | `select fill_source, count(*) ... group by 1` | `fresher_ws`, `consensus`, occasionally `quote` — **`stale_single_source` should not appear** |
| 3.4 | Refusals | `/api/health` → `fetch_metrics.fill_refusals` | `{}` in normal conditions. `stale_market_fill` means the gate refused to trade a stale price — correct, but investigate if frequent |
| 3.5 | Fill vs observed premium | `paper_reconcile.py --days 1` | `FILL_OUTSIDE_BAR: 0` (baseline before P1: 7 in 7 days) |
| 3.6 | Fill log line | `grep "FILL BLOCKED" logs/trading.log \| tail -3` | shows `sources=[chain=₹… (Ns), ws=₹… (Ns)]` so the reason is auditable |

## 4. TP/SL ownership (P2)

| # | Check | Command | PASS |
|---|---|---|---|
| 4.1 | Geometry | `select id, fill_price, original_sl, target_price from paper_orders where created_at > today` | long: `sl < fill < tp`; short: inverted |
| 4.2 | `fixed` mode | set a user to `fixed`, wait for one order | `original_sl` / `target_price` equal their configured `default_sl_pct` / `default_tp_pct` **exactly**, and `_maybe_update_existing_position` never rewrites them |
| 4.3 | `managed` cap | same signal, two users with different `default_sl_pct` | same fill, different `original_sl` — the analytics stop is capped by each user's own % (04-NOV: ₹226.65 fill → ₹215.32 vs ₹202.84) |
| 4.4 | No inversion | `paper_reconcile.py --days 1` | `TP_SL_INVERTED: 0` |
| 4.5 | No risk widening | same | `SL_WIDENED_GT_25PCT: 0` (trailing toward profit is fine) |
| 4.6 | Manual order | place one manual order in the UI | TP/SL come from the user's %, not from analytics |

## 5. Exit integrity (P3)

| # | Check | Command | PASS |
|---|---|---|---|
| 5.1 | No instant round trips | `select id, extract(epoch from (closed_at - filled_at)) from paper_orders where closed_at > today` | none under 60 s except a genuine `SIGNAL_FLIP`/`TREND_EXHAUSTION_EXIT` (and note it) |
| 5.2 | Exit price honest | `paper_reconcile.py --days 1` | `EXIT_OUTSIDE_BAR: 0` for market-style exits |
| 5.3 | Stop hit at the stop | closed `SL_HIT` / `BREAKEVEN_HIT` rows | `exit_price` = the stated stop (limit semantics), not a price far beyond |
| 5.4 | Blind watchdog | `/api/health` → `fill_metrics.blind_positions` | `0`; any `BLIND_CLOSE_EST` in the log names the order and the age of its last price |
| 5.5 | Expiry handling | on expiry day after 14:30 | everything closed, reason `EXPIRY_DAY_AUTO_CLOSE`, no position priced off the next expiry |
| 5.6 | EOD | after 15:00 | no new entries (Gate 8); after 15:30 no open positions or a logged reason |

## 6. Sizing (P4)

| # | Check | PASS |
|---|---|---|
| 6.1 | `lots ≤ max_lots_per_order` for every user | never exceeded |
| 6.2 | `sizing_boost_enabled = false` (default) | lots follow `capital_per_signal_pct`, not score/ADX multipliers |
| 6.3 | Small budget | blocked **with a reason in the log**, never silently forced to 1 lot |
| 6.4 | Shorts | may take 1 lot when the margin is affordable (otherwise THETA never trades) |

## 7. Auto-execution state (P5)

| # | Check | Command | PASS |
|---|---|---|---|
| 7.1 | Reason persisted | `select auto_execute_enabled, auto_disabled_reason, auto_disabled_at from paper_auto_config` | off ⇒ reason non-null |
| 7.2 | UI explains | `/api/paper/exec-status` for an auto-enabled user | `ACTIVE`, or `BLOCKED` **with the gate named** (`TREND_EXHAUSTION`, `DAILY_LOSS_LIMIT`, …) |
| 7.3 | Drawdown resets | `select drawdown_reset_daily from paper_auto_config` | `true`; `peak_balance` re-anchors each morning so a lifetime peak cannot block forever |
| 7.4 | Day boundary | `select now(), (now() at time zone 'Asia/Kolkata')::date` | gates compare IST dates (the 2026-07-22 bug) |

## 8. Trace (P7)

| # | Check | PASS |
|---|---|---|
| 8.1 | API | `GET /api/paper/orders/<id>/trace` → 200, `events[]` with created/filled → every SL/TP change → exit + the price used |
| 8.2 | Scoping | the endpoint returns 404 for another user's order (verified 04-NOV) |
| 8.3 | UI | Paper Trading → Order Book → the document icon opens the trace drawer |

## 9. Reconciliation (P0)

| # | Check | PASS |
|---|---|---|
| 9.1 | `paper_reconcile.py --days 1` | no `FILL_OUTSIDE_BAR`, no `TP_SL_INVERTED`, no `PNL_MISMATCH` |
| 9.2 | `--days 7` | flags only from before the deploy cutoff |
| 9.3 | `PNL_MISMATCH` | recomputed P&L equals stored P&L for every closed row |

---

## Session routine (times are IST)

| Time | What |
|---|---|
| **09:10** | `alembic current` = expected head · service active · `live_verify.py` (will show SKIPs, that is fine) |
| **09:20** | first ticks: `option_ticks` climbing, `chain_state LIVE`, no `[CHAIN-GUARD]` |
| **09:25** | no signals should have been *actionable* against an overnight chain (Gate 7 + chain guard) |
| **10:15** | Gate 7 opens — first fills possible. Immediately check 3.1–3.6 |
| **10:30** | `live_verify.py --minutes 90` — first real PASS/FAIL |
| **every 30 min** | `fill_refusals`, `blind_positions`, `queue_depth`, `tick_stall_max_ms` |
| **14:30** | expiry-day auto-close (if expiry day) |
| **15:05** | Gate 8: no new entries |
| **15:35** | `live_verify.py --minutes 390` + `paper_reconcile.py --days 1` → fill the sign-off table |
| **after close** | `tick_stall_max_ms` must **not** grow with the overnight silence |

## Sign-off (fill in each session)

| Date | `fill_age` max | refusals | `FILL_OUTSIDE_BAR` | `TP_SL_INVERTED` | blind | stall max | verdict |
|---|---|---|---|---|---|---|---|
| 2026-11-04 (partial, post-deploy) | 75 ms | `{}` | 0 | 0 | 0 | 6 691 ms (pre-fix on the metric) | P1/P2 proven; session ended by the 15:30 close |
| **2026-11-05 (10:43-10:55, live)** | **986 ms** (median 49) | `{}` | **0** | **0** | **0** | 2 157 ms | **28 checks passed / 0 failed / 1 warning** — P1, P2-at-entry, P6, P7 all proven on 10 real orders; +₹28 295 net |

### Session log — 2026-11-05 (market open, 10:43-10:55 IST)

**Two defects found by the run itself, both fixed and redeployed the same hour:**

1. **`fill_prices` counted dispatch previews, not fills.** `/api/health` showed
   `fill_prices = 1 831` and `fill_ltp_age_p99 = 169.9 s` while only a handful of orders
   existed. `observe_fill()` was called in `on_signal_received` (once per user per cycle,
   before any gate) and again in `_process_signal_for_user` before the safety check — and the
   dispatch copy still used `max(ages)`. The sample is now taken where the order row is written,
   and `_resolve_fill_price` returns the `age` of the price it chose so no caller can re-derive
   it wrongly. After redeploy: `fills = 4` (matching the DB), `age p50 = p99 = 0.0 s`.

2. **The user's stop ceiling was not applied at entry.** Three users configured at 5 %, 20 % and
   30 % all received the analytics stop of −10.7 % on the 10:47 fill. The `managed` cap existed
   only in `_maybe_update_existing_position`, so the first fill always ignored it. Fixed with
   `_cap_stop_to_user_pct()` in the entry path. **Proof, four minutes later:** same signal, same
   fill ₹154.00, four different stops — ₹146.30 (5 %), ₹147.84 (4 %), ₹137.72 (30 %), ₹137.72
   (20 %), each logged as `[PAPER] managed stop capped …`.

   Consequence captured in the log: a stop inside the engine's 12 % noise floor now logs
   `stop ₹7.70 is INSIDE the noise floor ₹18.48 … honouring the user setting, expect noise stops`.
   The user's configuration wins, loudly.

**Not a defect — the exhaustion exits were real.** Orders 482-488 closed with
`TREND_EXHAUSTION_EXIT` 15-121 s after entry. ADX was 40.5 at signal time and 45.8 at the exit
(`Market Regime ADX(15m)=62.5` a minute later): the trend genuinely accelerated. Cost of the four
15-second round trips: −₹5 792; the three breakeven-locked trades in the same window earned
+₹38 269. Re-entry was then correctly frozen by the gate (`cooldown 180s active … TREND_EXHAUSTION_EXIT`).

**Open question for the owner (strategy, not a bug):** should `TREND_EXHAUSTION_EXIT` skip
positions younger than ~60 s? As configured it guarantees the spread loss on any trade entered
just before an ADX acceleration, which is what cost ₹5 792 today. **Owner decision (2026-11-05):
no grace period** — keep the protective exit and investigate ADX stability separately.

### Unexercised paths — driven end-to-end in a QA sandbox (2026-11-05, 11:22-11:57 IST)

The three paths that no real event had triggered were driven through the **live engine** using a
throwaway account (`qa-sandbox@local.invalid`, deleted afterwards; no real user touched).

| Path | Setup | Result |
|---|---|---|
| **P3 `BLIND_CLOSE_EST`** | open position on strike 99999 (not in the chain), `blind_close_minutes=1` | escalated `SL/TP BLIND [19/20 ticks]` → closed **`BLIND_CLOSE_EST`** after 192 s at the estimated ₹100.00, P&L 0, event logged |
| **P2 short / THETA** — take-profit | `SELL` 24350 CE filled ₹176.09, TP ₹174.33 | **`TARGET_HIT`** at exactly ₹174.33, **+₹114.40 (+1.00 %)** — profit on decay, i.e. the long formula inverted |
| **P2 short / THETA** — stop-loss | `SELL` 24350 CE filled ₹159.32, SL ₹161.00 | **`SL_HIT`** at exactly ₹161.00, **−₹109.20 (−1.05 %)** — stop above entry, correct side |
| **P5 daily drawdown re-anchor** | balance ₹1 00 000, peak ₹1 50 000 (33.33 % drawdown) | `_morning_reset_auto_exec()` → peak re-anchored to ₹1 00 000, **drawdown 33.33 % → 0.00 %**, gate unblocked |
| **P5 auto-off reason** | disabled with `auto_disabled_by_target_date` = yesterday | morning reset **re-enabled** it and cleared `auto_disabled_reason` / `auto_disabled_at` |

Also learned while doing it (matters for THETA viability, not a defect): naked-short margin is
`NAKED_SHORT_MARGIN_PCT = 0.15` of **strike notional**, i.e. **₹2 37 412 for one lot of 24350 CE** —
about 24 % of a ₹10 L account per lot. A THETA position therefore needs a large budget.

Cosmetic fix shipped from the same run: the `BLIND_CLOSE_EST` log printed `ticks*10` as
"~200min" (20 ticks ≈ 200 **seconds**); it now says seconds.

## If something fails

| Symptom | First thing to check |
|---|---|
| `stale_market_fill` refuses every dispatch | `[PAPER] FILL BLOCKED` sources list — is the contract genuinely quiet (mode 2, no trades)? Is `rest_calls["quote"]` incrementing? On 04-NOV the cause was matching the age by *price value*, fixed in `0b77aed` |
| `fill_age_ms` NULL on new rows | code deployed without migration 020, or the service was not restarted |
| TP/SL differ from the user's settings | their `tp_sl_mode` (`managed` may tighten, never widen) and `default_sl_pct` |
| A position sits unpriced | `blind_positions` and `BLIND_CLOSE_EST` in the log; check the contract's expiry against the chain window |
| Config save returns 500 | a `_CONFIG_FIELDS` key with no migration column — `pytest tests/backend/test_paper_integrity.py::TestConfigFieldsHaveStorage` |
| Auto-exec is off and nobody knows why | `paper_auto_config.auto_disabled_reason`, then `/api/paper/exec-status` |
| `tick_stall_max_ms` looks enormous | is the market open? `tick_gap_last_ms` grows after close by design |

## Known limits (do not report as regressions)

1. **`tick_stall_max_ms` 6.7–9.0 s under load** — the real remaining lag source. Next piece of work: move heavy per-tick work off the handler thread / coalesce bursts, then enforce a budget that logs when exceeded.
2. **Near-expiry chain is asymmetric** (03-NOV: 48 CE / 94 PE) — broker-defined; CE signals can only pick from the CE window.
3. **Strikes outside ATM ±7** still carry REST LTP between reconciles; the band is the traded window.
4. **THETA execution is still unproven live** — `theta_score` has never reached the 40 dispatch threshold on a real cycle.
5. `index_historical_data` breaker opens on cold start while the candle burst is rate-limited; it self-closes.
