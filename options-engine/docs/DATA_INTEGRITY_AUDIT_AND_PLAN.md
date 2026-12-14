# LEVERAGE — Market-Data Integrity Audit & Multi-Phase Remediation Plan

| Field | Value |
|---|---|
| Branch | `fix/chain-freshness-integrity` (cut from `main` @ `a817ae0`) |
| Audit date | 2026-11-02 |
| Deployed commit on AWS | `a817ae0` — "Live-site audit: implement S1-S11 and P1-P10" (2026-10-30), branch `main`, clean tree |
| Server | `ubuntu@100.76.158.118` (`/opt/options`), systemd `options-trading`, gunicorn `scripts.server.wsgi:app` |
| Server clock / DB clock | **`Etc/UTC` both** (`timedatectl`; `SHOW timezone` → `Etc/UTC`) |
| Status | **IMPLEMENTED + PUSHED + DEPLOYED to AWS on the branch (2026-11-02 ~21:00 IST).** `main` is untouched. Live-market validation pending (next session is Tue 2026-11-03, a NIFTY expiry day). |

---

## 0. Implementation status (2026-11-02)

All seven phases are implemented on `fix/chain-freshness-integrity`, each committed
separately with its own failing→passing test group.

| Phase | Commit | Scope | New tests | Suite |
|---|---|---|---|---|
| 1 | `a0c181e` | live broker handle/JWT, chain state machine, self-heal, scrip reload, no silent zeroing, honest `ws_ts`, focused token | +32 | 1117 pass |
| 2 | `3890cec` | one price unit (paise at the WS boundary, reference-resolved), one lot size (NIFTY 65) | +13 | 1130 pass |
| 3 | `ab82d5c` | one clock, UTC-correct provenance, real chain state on `/chain-analytics`, pinned DB session TZ | +17 | 1147 pass |
| 4 | `cce2d74` | 3-source fill consensus, honest TP exits, manual-order gates, BLIND flag, SAVEPOINT | +24 | 1171 pass |
| 5 | `2a0d376` | one spot, stale-premium exclusion, price provenance, STALE_CANDLES gate, hysteresis reset, SL drift guard | +8 | 1179 pass |
| 6 | `fcbcaa3` | full-chain walls, spot-anchored band, visible Call/Put wall, OI band + state | +12 | 1191 pass |
| 7 | *(this commit)* | ticking `AsOf`, paper-chain polling + stale-autofill block, null P&L, honest labels, tick-based STREAMING, degrading panels, `/api/ready`, retention job, gunicorn threads | +19 | 1210 pass |

Baseline at `a817ae0`: **1085 passed / 5 pre-existing failures** (`test_analyzers_exit_builder.py`).
Final: **1210 passed / same 5 failures**, `tests/` non-backend set identical to base (33 failures, 0 new).

### 2026-11-03 follow-ups (requested after review)

| Item | What changed |
|---|---|
| **`check_optimized_gaps()`** | Rewritten. The expected series is anchored to a 5-minute boundary (`date_trunc('hour', …)`) instead of inheriting `NOW()`'s seconds, excludes the in-progress bar (`NOW() - 5 min`), and filters the session in IST. Previously the equality join could never match, so *every* slot was reported as a gap → a 30-day refetch on every startup → the historical breaker kept opening. |
| **GEX/OI window = ATM ±7** | `strike_band(width=7)` returns the exact 15-strike list; `compute_all_gex` returns the display profile limited to it while walls are still computed on the **full** chain; DEX/VEX/Charm and the OI heatmap use the same `band.strikes`; the chart filters by the exact list. Re-anchored on spot every 180 s cycle. |
| **TP/SL tick-live for the band** | `DataWorker._subscribe_strike_band()` subscribes the 15 ATM strikes (30 CE+PE tokens) to the websocket and only adds/removes the delta as spot moves, so `on_tick_fast_path` evaluates TP/SL against real ticks for every tradeable strike — previously only the single focused ATM contract streamed and everything else was up to 180 s old. `AngelOneClient.unsubscribe_tokens()` added. |
| **Live validation** | `docs/LIVE_VALIDATION_CHECKLIST.md` — 10 sections, ~70 PASS/FAIL checks to run on the server during market hours. |

### 2026-11-03 (later) — fetch-performance programme (Phases 0–6)

| Phase | What changed |
|---|---|
| 0 Instrument | `scripts/engine/fetch_metrics.py` + `fetch_metrics` block in `/api/health`: ticks/s, queue depth/high-water/drops, per-tick p50/p99, REST calls per endpoint and per minute, chain-fetch duration, fill-price age p50/p99, refusals by reason. |
| 1 Compute debt | O(1) token index in `ScripMaster` (was a pandas full-frame scan per contract × ~170); O(1) contract index (`chain_by_key`/`chain_by_token`, was a linear scan per LTP read); shallow chain copy per 10 s cycle (was `deepcopy`); lazy `%s` logging in the tick hot path; tick-queue depth guard (drops the oldest beyond 20 000). |
| 2 Full-chain WS | `_sync_option_subscriptions()` subscribes **every** near-month contract (delta-managed) instead of only ATM ±7. REST batch demoted to a 300 s reconciliation. |
| 3 Live OI | ATM ±7 → mode 3 (SnapQuote) so OI + depth are pushed; the rest stay mode 2. Mode changes unsubscribe the old mode first. `_on_tick` now writes `oi`/`bid`/`ask` from real fields (it previously **fabricated** bid/ask as price ±1 %). |
| 4 Fill gate | A materially fresher WS tick wins over an older batch value (`fresher_ws`, drift ≤25 %); two equally fresh sources that disagree still refuse; a corrupt tick (>25 % drift) refuses as `implausible_ws`. On 2026-11-02's numbers the fill would now use the true ₹160.53 instead of the stale ₹131.10. |
| 5 REST discipline | `scripts/engine/rate_limiter.py` — one process-wide 3 req/s token bucket used by greeks, candles, market-data batches and vol surface; removed the fixed 0.5 s/2 s sleeps; candle REST merge 120 s → 300 s. |
| 6 Client | New `/api/analytics/spot/<symbol>` (spot + state + age); the shared spot hook polls it every 15 s while visible instead of fetching the whole OI heatmap every 5 s. |

Tests: `tests/backend/test_fetch_optimization.py` (27) + updated feed/band/gate tests.
Suite: **1258 passed** / same 5 pre-existing failures.

### Verified during implementation (would have prevented 2026-11-02)

* `tests/backend/test_trading_integrity.py::TestResolveFillPrice::test_live_2026_11_02_case_is_blocked`
  replays the exact numbers (chain ₹131.10 vs WS ₹160.53) and asserts the fill is refused.
* `test_engine_constructor_completes_and_builds_core_state` guards the property-vs-`__init__`
  structure that a bad edit briefly broke during Phase 1–4 review.
* `test_chain_analytics_freshness` asserts the endpoint no longer returns the literal `"live"`.
* `test_age_of_ist_aware_timestamp_is_correct` pins the UTC-host freshness maths.

### Deployed-state verification (2026-11-02, after deploy)

| Check | Result |
|---|---|
| server branch / commit | `fix/chain-freshness-integrity` @ `ed5c3ec` (main still `a817ae0`) |
| service | `active`; `NRestarts=0`; new worker started 15:31 UTC |
| `/api/health` | **200** with `basis: degraded` (websocket stale after hours) — previously 503 |
| `/api/ready` | **503** (strict probe, correct after hours) |
| jobs | **16** (was 15) — `cleanup_history` registered for 03:15 |
| circuit breakers | all `CLOSED` (the `index_historical_data` breaker that was OPEN is now closed) |
| app DB session tz | **`Asia/Kolkata`** (verified through the app's own `DatabaseManager`) |
| frontend | new bundle `index-BpbnaPRP.js` served (old was `index-BaP8PsVT.js`) |
| fetch jobs | `fetch_vix` and `fetch_global_markets` advancing normally |
| rollback material | `/opt/options/frontend/dist.bak-1793633258` + `git checkout main` |

Live validation checklist for the next session (Tue 2026-11-03, NIFTY expiry):

1. `grep -c "Invalid Token" logs/2026-11-03/app.log` → expect **0** all day.
2. `grep "chain state" logs/trading.log` → expect `LIVE` after the first 180 s fetch,
   and at most `DEGRADED` on a failed cycle; **never** a silent all-day `UNKNOWN`.
3. `grep -E "FILL BLOCKED|source_disagreement" logs/trading.log` → any hit is the new
   gate catching exactly the 2026-11-02 failure mode; expect few/none.
4. `grep "carried forward" logs/trading.log` → should be rare; a large count means the
   batch response is dropping many tokens (investigate rate limits).
5. `/api/analytics/chain-analytics/NIFTY` → `chain_freshness` should be `LIVE` during
   the session and `chain_fetched_at` non-null; `provenance.age_secs` < 180.
6. GEX page: Call/Put wall numbers should be able to sit **outside** ±350 points of spot;
   the chart should show a SPOT line and follow the index; the Put Wall label must be
   readable.
7. Paper ticket: the chain header must show `· Ns old`; picking a strike after >60 s
   without a refresh must refuse to auto-fill.
8. After close: `python -m pytest tests/backend/ -q` still 1210 passed / 5 known fails.

Rollback (one command block, only if something is wrong):

```bash
cd /opt/options && git checkout main && sudo systemctl restart options-trading
# optional: restore the previous frontend bundle
rm -rf frontend/dist && mv frontend/dist.bak-1793633258 frontend/dist
```

---

### Known follow-ups (not in this branch)

1. Entry-spot anchoring for the dynamic SL (needs a `spot_at_entry` column on `paper_orders`).
2. `paper_orders.filled_at/closed_at` are still naive `TIMESTAMP`; the session TZ is now
   pinned to IST, but a future migration to `TIMESTAMPTZ` would remove the remaining
   ambiguity. Rows written before the pin hold UTC wall-clock.
3. `tests/` (non-backend) has 33 pre-existing failures (nginx/deploy/sse/rt-pipeline) —
   unchanged by this work; `test_deploy_configs.py::test_deploy_alembic_upgrade` still
   documents that `deploy/deploy.sh` should run alembic.
4. One full live session must be validated (checklist above) before merging to `main`.

---

## 0. Reading guide

* §1 is the one-page answer: what is actually broken and why today's trades were wrong.
* §2 is the evidence (live DB, live logs, live HTTP) so nothing below is speculative.
* §3–§8 are the finding register, grouped by layer, each with an ID you can approve/reject.
* §9 is the per-page impact matrix (Home, Model State, Option Chain, GEX, Dealer, Flow, OI, …).
* §10 is the multi-phase implementation plan with the test that must flip from failing → passing per phase.
* §11 is how we validate end-to-end, deploy to AWS, and roll back.

---

## 1. Executive summary — the actual causal chain

The system does not have a "prices are a bit stale" problem. It has a **handle/token lifetime bug** that silently converts the entire market-data pipeline into a frozen snapshot, while the platform continues to generate signals, fill paper orders and present the old numbers as live.

```
process starts → login #1  → engine caches:  api = SmartConnect#1 , auth_token = JWT#1
                              (signal_engine.py:163-166)

50 min later, or on any WS reconnect or session refresh:
   AngelOneClient.login()  →  self.smart_api = SmartConnect#2 , self.auth_token = JWT#2
   (angelone_client.py:143, called from :192, :319, :117)

but the engine NEVER re-reads either handle
   → getCandleData() runs on SmartConnect#1 (dead JWT)   → HTTP 200 / AG8001 "Invalid Token"
   → optionGreek POST sends JWT#1                        → HTTP 200 / status=null "Invalid Token"
   → fetch_option_greeks() returns [] / None
   → _fetch_greeks() logs "preserving cached chain" and RETURNS
   → sc.greeks_chain is never replaced (no TTL, no expiry check, no alert)
   → _greeks_chain_version never increments
   → _compute_eife / _compute_microstructure short-circuit on the version gate
   → so GEX, DEX, VEX, flow, OI walls, expected move, vol surface ALL freeze too
   → signal generator keeps scoring the frozen chain against a live spot
   → paper engine fills at the frozen premium
   → the first fresh WS tick for that contract then triggers TP/SL instantly
```

**Live proof of the last two steps (today, 2026-11-02):**

| order | strike | fill | exit | reason | hold time | P&L |
|---|---|---|---|---|---|---|
| 447 | 23100 PE | ₹152.40 | ₹134.11 | SL_HIT | **0.71 s** | **−₹118,885** |
| 448 | 23000 CE | ₹131.10 | ₹160.53 | TARGET_HIT | **0.42 s** | **+₹191,295** |
| 449 | 23000 CE | ₹131.10 | ₹160.53 | TARGET_HIT | **0.41 s** | +₹57,388 |
| 450 | 23000 CE | ₹131.10 | ₹160.53 | TARGET_HIT | **0.43 s** | +₹19,130 |
| 451 | 23000 CE | ₹131.10 | ₹160.53 | TARGET_HIT | **0.82 s** | +₹191,295 |
| 452 | 23000 CE | ₹131.10 | ₹160.53 | TARGET_HIT | **0.81 s** | +₹19,130 |

Orders 448–450 and 451–452 were **three minutes apart and filled at the identical ₹131.10** while the previous position had just exited at ₹160.53. A premium cannot be both. One of the two numbers is frozen — and the 0.4 s hold proves the fill used a stale price while the WS tick carried the true one.

**And the same session, from the server's own SDK log** (`logs/2026-11-02/app.log`):

* **924 × `AG8001 Invalid Token`** on `getCandleData`, from **09:17 IST to 14:23 IST** — i.e. the entire morning session had **no historical candles**.
* `gunicorn.error.log` — worker **`WORKER TIMEOUT` + `SIGKILL` at 14:26 IST** (recurring: 12 of the last 20 days). Only after that respawn did greeks start working again (first successful fetch 15:29 IST in `trading.log`).
* `gex_history` for NIFTY contains **zero rows between 09:15 and 14:26 IST today** — direct proof the analytical pipeline was frozen while trading continued.

So: the paper engine was trading a **20-hour-old chain**, candles were missing all morning, and everything downstream — strike selection, targets, invalidity, ADX gates, GEX/OI walls, dealer positioning — was computed from that frozen data.

Two additional systemic amplifiers make the same failure recur:

1. **Timezone is UTC on the box, but the freshness code assumes IST** — every freshness age is wrong by +5 h 30 m (provenance) or −5 h 30 m (paper engine, which therefore always reports "WS-fresh").
2. **No self-healing** — a failed fetch is treated as "keep the last good value" forever. Nothing measures age, nothing invalidates, nothing recovers without a process restart.

---

## 2. Evidence collected (all read-only)

### 2.1 Live HTTP

`GET https://leveragequant.tech/api/health` → **503** (`status: degraded`) while the app is actually healthy:

* `components.websocket = "stale"` (expected after hours) — but this alone forces 503.
* `circuit_breakers.index_historical_data = "OPEN"` — from the Invalid-Token storm.
* `fetch_greeks` last duration **11.6 s** / 180 s; `fetch_historical_all` 13.4 s / 120 s; `compute_vol_surface` **41.7 s** / 1800 s.
* `uptime_seconds 13462` at 18:10 IST → process started **14:26 IST** (matches the SIGKILL).

### 2.2 Live DB

| Query | Result |
|---|---|
| `SHOW timezone` | `Etc/UTC` |
| `greeks_cache` NIFTY | 169 contracts, expiry **03NOV2026**, `cached_at 09:59:46Z` (15:29 IST), `last_close 23440.80` |
| `greeks_cache` BANKNIFTY | 201 contracts, expiry **23NOV2026**, `last_close 55002.20` |
| NIFTY chain strike range | **20,050 – 25,200** (85 strikes) — the chain itself is wide enough |
| `market_data` (spot snapshots) today | 23,010 – 23,440.80, avg 23,306.87, n=23 (only after 14:26) |
| `futures_oi_history` today | avg price 23,361.75 (scale correct), **but max 24,753.60** → bad ticks present |
| `gex_history` NIFTY, last 36 h | Nov-1 19:00 → 1 row; Nov-2 14:00 → 12; Nov-2 15:00 → 10. **Nothing 09:15–13:59** |
| Row volumes | `strike_oi_history` 227,852 rows / 40 MB since Jul-17; `gex_history` 5,442; `eife_history` 6,027; `futures_oi_history` 24,492; `market_data` 5,442 |

### 2.3 Live logs

| Log | Finding |
|---|---|
| `logs/2026-11-02/app.log` | **924** `Invalid Token` (AG8001) on `getCandleData`, 03:47→08:53 UTC, ~180/hour |
| `logs/2026-10-29/app.log` | 462 `Invalid Token` — same failure on another session |
| `logs/gunicorn.error.log` | `WORKER TIMEOUT` + `SIGKILL` on 10-14, 10-16, 10-19, 10-21(×2), 10-22, 10-24, 10-27(×2), 10-29, 10-30(×3), 10-31, 11-01, **11-02** |
| `logs/trading.log` | after the 14:26 restart: `✅ Greeks data found! 169 contracts for 03NOV2026` — i.e. it works only after a fresh process |

### 2.4 Static proof of the two stale handles

```python
# scripts/engine/signal_engine.py:163-169   (set once, never refreshed)
self.api_client = self._init_api()
self.api = self.api_client.smart_api        # ← SmartConnect instance
self.auth_token = self.api_client.auth_token  # ← JWT string

# src/api/angelone_client.py:130-146   (rotated on every login)
self.smart_api = SmartConnect(api_key=...)          # NEW instance
data = login_cb.call(lambda: self.smart_api.generateSession(...))
self.auth_token = data["data"]["jwtToken"]          # NEW token
```

```python
# every candle call goes through the FROZEN handle
self.api = self.api_client.smart_api                 # :165
fetch_historical_data(self.api, ...)                 # :513-517 → api.getCandleData(...)
# every greeks call goes through the FROZEN token
fetch_option_greeks(self.api_client, self.auth_token, ...)   # :519-523
```

`login()` call sites that rotate both: `init_websocket()` (`:192`), reconnect monitor (`:319`), `_ensure_session()` after 50 min (`:117`). So the freeze is guaranteed within ~50 minutes of process start, and immediately after any WS reconnect.

---

## 3. Audit method (3 passes, as requested)

| Pass | Focus | Method | Outcome |
|---|---|---|---|
| **1** | Whole-repo static trace of the data path | read every layer: client → worker → cache → DB → routes → paper engine → frontend; cross-checked field names, units, cadence | 30 findings (ingest, units, staleness, persistence) |
| **2** | Live verification against AWS + DB + logs | read-only SSH, HTTP, SQL, log forensics; reproduced today's six orders | confirmed root cause + 6 new findings (worker churn, TZ, provenance, missing candles, bad futures ticks, EIFE freeze) |
| **3** | UI/data-consumption + per-page impact | per-page audit of all 25 analytics surfaces, paper trading, home, plus targeted reads of `greekUtils`/`StrikeProfileChart`/`ZoneRuler`/`Provenance` | 19 UI findings incl. the wall/colour/band defects you flagged |

Nothing in this document is inferred-only; the few items that could not be verified are listed in §12.

---

## 4. Finding register — A. Ingest & auth (root cause layer)

| ID | Problem | Where | Effect |
|---|---|---|---|
| **A1** | `engine.api` (SmartConnect handle) is captured once and never re-read after any re-login | `signal_engine.py:165`, `:513-517` | every `getCandleData` after first re-login → `AG8001 Invalid Token` (**924 today**) |
| **A2** | `engine.auth_token` captured once; the greeks/vol-surface fetchers receive it explicitly | `signal_engine.py:166`, `:519-530` | `optionGreek` returns HTTP 200 + `status:null` → chain frozen |
| **A3** | Two parsing/validation paths for optionGreek (`client.get_option_greeks` vs `greeks_fetcher`) with different checks and different error messages | `angelone_client.py:511-523`, `greeks_fetcher.py:77-103` | inconsistent behaviour, dead code, misleading logs |
| **A4** | A failed greeks fetch **preserves the old chain forever** — no TTL, no expiry check, no counter, no escalation | `data_worker.py:1653-1659` | frozen chain served as live for hours/days (Aug 5–10 incident; today 09:15–14:26) |
| **A5** | The `else` branch that sets `greeks_status = "STALE"` is unreachable | `data_worker.py:1838-1841` | status is `LIVE` forever; `/api/signals` publishes it |
| **A6** | "rate-limited" is logged for token failure, 403, 429, empty payload — four different causes, one message | `data_worker.py:1655` | failures are indistinguishable in logs/alerts |
| **A7** | ScripMaster downloads a fresh file but **never re-parses `self.df`** | `scrip_master.py:27-28, 53-59` | expiries frozen for process lifetime; eventually `expiries=[]` → permanent freeze |
| **A8** | `get_active_expiries()` filters with naive `datetime.now()` (host = UTC) | `scrip_master.py:192` | expiry-day filtering is 5 h 30 m off |
| **A9** | `SignalEngine` startup chain loaded from DB with **no age/expiry validation**, and `last_fetch_time` not restored | `data_worker.py:97-118` | post-restart chain of unknown age; bypasses the staleness gate (`chain_age=None`) |
| **A10** | Token list for the batch call re-resolved per cycle; a stale scrip master silently drops tokens | `data_worker.py:1668-1685` | strikes silently lose LTP/OI (§5) |
| **A11** | `_ensure_session()` refresh is defeated for the two most important endpoints (A1/A2) | `angelone_client.py:109-118` | the "proactive refresh" only refreshes paths that don't matter |

---

## 5. Finding register — B. Units (paise / rupees)

| ID | Problem | Where | Effect |
|---|---|---|---|
| **B1** | Two mutually exclusive conventions live in the same cache: WS = paise÷100, REST = rupees | `data_worker.py:197-198` vs `:1318,1588,1692` | no provenance on a value → a 100× error is undetectable |
| **B2** | Paise heuristic is `price > 500` **after** conversion decision, i.e. any WS tick below ₹5 is left un-scaled | `price_formatter.py:19,45` | ₹4.50 premium stored as `450`; fast-path sees ₹450 |
| **B3** | `_normalize_ltp()` backstop only fires at `>= 300 000` | `paper_trading_engine.py:2841` | cannot catch B2 (450 < 300 000) |
| **B4** | `lookup_option_data()` divides by 100 when `price > 0.30 × spot` | `option_lookup.py:29-35` | corrupts legitimately deep-ITM premiums (NIFTY 15000CE at spot 24000 = ₹9000 → ₹90) |
| **B5** | Signal pricing prefers `lastPrice` over `ltp` | `signal_generator.py:606` | if AngelOne ever adds `lastPrice`, all signal pricing silently switches to a field nobody updates |
| **B6** | Lot size appears as **65** (paper engine), **75** (gex/vol/config/UI tooltip), **25** (production.yaml) | `paper_trading_engine.py:115-120`, `gex_engine.py:11`, `config.yaml:37`, `production.yaml:29` | P&L, GEX magnitude and sizing disagree with each other |
| **B7** | GEX uses `abs(gamma) * oi * lot_size` with no sign/dealer convention and NIFTY lot 75 | `gex_engine.py:20` | net GEX sign is "put − call" only by convention; docs and UI imply dealer exposure |

---

## 6. Finding register — C. Freshness & source-of-truth

| ID | Problem | Where | Effect |
|---|---|---|---|
| **C1** | `_greeks_chain_version` gate freezes EIFE / microstructure when the chain stops changing | `data_worker.py:1386`, `:1451-1452` | analytics silently stop; API still returns `live:true` |
| **C2** | `websocket_ts` is stamped on **every** entry after a REST rebuild, including entries that never saw a tick | `data_worker.py:1784-1789` | the field that claims "WS-fresh" is not a freshness field |
| **C3** | Freshness comparison mixes IST-aware `websocket_ts` with naive `datetime.now()` (UTC host) | `paper_trading_engine.py:2955-2981` | `ws_age ≈ −19 800 s` → **always "WS-fresh"**; `STALE LTP` warning is dead code on the server |
| **C4** | `_get_live_ltp()` falls back to `entry["close"]` (previous session close) | `paper_trading_engine.py:2964` | a mark from yesterday is presented as the live price |
| **C5** | `focused_token` is set once and never re-evaluated | `data_worker.py:1809-1822` | WS watches one contract (possibly expired); rest of chain is REST-only; new ATM never subscribed |
| **C6** | Chain entries missing from a batch response get **no `ltp`/`oi` key** → downstream `0` | `data_worker.py:1697-1709` | partial batch failure shrinks candidate strikes and zeroes OI for those strikes (GEX/PCR/walls distort) |
| **C7** | Spot is seeded from the last DB `last_close` after a restart, and never zeroed when stale (only a WARNING) | `data_worker.py:109-112`, `:1017-1034` | dashboard can show yesterday's close as "live spot" with no age |
| **C8** | `last_close` is overwritten with live spot every greeks cycle | `data_worker.py:1823-1825` | name is misleading; restart seeds `spot_ltp` from the *last observed* price |
| **C9** | `_attach_provenance` assumes naive timestamps are IST | `routes_analytics.py:91-106` | on the UTC box every analytics response is `stale:true` with age ≈ 330 m |
| **C10** | Live payloads carry no `as_of` at all; DB fallbacks carry `computed_at` | `routes_analytics.py:232-238` etc. | live and fallback shapes differ; UI cannot sort them |
| **C11** | `/chain-analytics` hardcodes `chain_freshness="live"`, `chain_fetched_at=None` | `routes_analytics.py:786-787` | the exact configuration that served expired contracts was labelled "live" |
| **C12** | VIX is a daily yfinance close with a hardcoded `15.0` fallback | `data_worker.py:1052-1076` | a synthetic value silently enters theta/regime scoring |
| **C13** | `futures_oi_history` gets no WS-sourced rows (WS is "the only reliable OI source") | `data_worker.py:310-334` vs `:1370` | REST-only series with bad ticks (max 24,753 vs avg 23,361) |

---

## 7. Finding register — D. Trading path

| ID | Problem | Where | Effect |
|---|---|---|---|
| **D1** | Fill price = cached chain LTP with **no cross-check** against the WS quote or a fresh REST quote | `paper_trading_engine.py:530-545`, `:1061-1074` | exactly today's instant TP/SL (§1) |
| **D2** | Fast path closes on a single WS tick with no sanity window beyond `<10% of fill` | `paper_trading_engine.py:643-677` | one bad tick = instant exit at a capped price |
| **D3** | TP exit price is the **target** (`min(ltp,tp)` / `max(ltp,tp)`), not the observed price | `paper_trading_engine.py:662`, `:2380+` | books 100 % of TP when the trade only touched 98 % (`_TP_CAPTURE_PCT`) |
| **D4** | Near-TP capture at 98 % is permanent and undocumented in the order row | `paper_trading_engine.py:212-217` | P&L overstated; audit trail (exit_price) no longer equals the observed price |
| **D5** | Manual market order (`/paper/open`) has **no expiry gate and no staleness gate**; fills at `_get_live_ltp()` | `routes_paper_trading.py:384` | inconsistency with ALGO path (which now has both gates) |
| **D6** | Manual limit order accepts any expiry string from the client | `routes_paper_trading.py:1604-1607` | can create an order for a contract that doesn't exist |
| **D7** | Session-34 staleness block is bypassed when `chain_age` is `None` (post-restart) | `paper_trading_engine.py:1084` + A9 | stale fill on the first cycle after a restart |
| **D8** | `BLIND_CLOSE` closes at fill price (P&L 0) after 20 blind ticks | `paper_trading_engine.py:1914-1922` | an unmonitorable position is silently flattened at zero P&L instead of flagged |
| **D9** | Per-user dispatch loop has no SAVEPOINT | `paper_trading_engine.py:906-937` | one user's DB error aborts the transaction and drops every later user's order |
| **D10** | `_TP_CAPTURE_PCT` + trailing floor interaction can never lock a near-TP gain | `paper_trading_engine.py:210-217` | P&L leakage (already documented in AGENTS) |

---

## 8. Finding register — E. Model state / strike-target-validity

| ID | Problem | Where | Effect |
|---|---|---|---|
| **E1** | `current_price` for the whole analysis = **last 5-min candle close**, while `spot_ref` = `spot_ltp`; two different "current prices" in one result | `signal_generator.py:362` vs `:1686-1690` | strike window, ATR bands, targets and invalidity can be built on a stale bar |
| **E2** | Chain premium used for strike ranking is the frozen `ltp` (A4/C6) | `signal_generator.py:606`, `:951-975` | strike selection ranks on old premiums — the "we are still at 23,000" symptom |
| **E3** | `entry_price = top_opp["ltp"]` feeds `compute_trade_structure`; SL/TP are premium-based off that number | `signal_generator.py:1389,1432,1645` | a stale premium produces wrong targets *and* wrong invalidity |
| **E4** | Dynamic refresh (`_maybe_update_existing_position`) recomputes SL from a **fresh spot** but keeps the original fill | `paper_trading_engine.py:1310-1374` | SL drifts through structure that belonged to a different spot |
| **E5** | Gate 13/13B ADX comes from `hybrid_adx` computed from candles that were not updating today | `paper_trading_engine.py:1715-1731` | gates were evaluating a 5-hour-old ADX |
| **E6** | Model State panel shows no data age for the chain it is scoring | `ModelStatePanel.jsx` | user cannot distinguish "engine stalled" from "market quiet" |
| **E7** | Strike hysteresis (`_last_selected_strike`) persists across a frozen chain | `signal_generator.py:996-1000` | keeps preferring the old strike after the market has moved |

---

## 9. Finding register — F. Analytics & UI (per page)

### 9.1 Cross-cutting

| ID | Problem | Where | Effect |
|---|---|---|---|
| **F1** | `AsOf` renders a **static** `age_secs` with no local clock | `Provenance.jsx:64-88` | if polling fails, "12s ago" stays on screen for hours |
| **F2** | Only 5 of ~25 analytics surfaces render an age; paper trading and home render none | `AnalyticsDashboard.jsx:192`, 4 sections | most pages have no freshness signal at all |
| **F3** | One global provenance slot; last response wins | `provenanceBus.js:16-28` | header age can belong to a different panel (e.g. 15 s iv-rank vs 20 s chain) |
| **F4** | Routes without `<symbol>` get `as_of=null` → banner says "Awaiting first data cycle" | `routes_analytics.py:143-150` | Watchlist page shows this permanently (7 s poll) |
| **F5** | Failed refresh keeps the last table at full fidelity with only a shell error | `ChainAnalyticsSection.jsx:398-400`, `analyticsStore.js:37` | stale table looks current |
| **F6** | Missing LTP → `current_value = cost_basis` → P&L renders ₹0 / 0.00 % | `routes_paper_trading.py:137` | unmonitored position looks flat |
| **F7** | Hardcoded liveness strings: "live prices", "Near Month (Live)", "● streaming" | `PaperTradingPanel.jsx:840`, `ChainAnalyticsSection.jsx:506`, `App.jsx:554` | assertions with no backing |
| **F8** | `STREAMING` derives from socket-open, not tick recency | `GlobalMarketHeader.jsx:227` | heartbeats keep it green on a frozen feed |
| **F9** | `ExecStatusPanel` / `SignalDiagnosticPanel` return `null` on error | `ExecStatusPanel.jsx:89-92`, `SignalDiagnosticPanel.jsx:219` | the "why am I blocked" panel vanishes when the API fails |

### 9.2 Page-by-page

| Page | Problem | Where | Effect |
|---|---|---|---|
| **Home** | spot + P&L with no age; stale badge only exists on non-analytics routes and never re-renders | `App.jsx:438-587` | home looks correct while the engine is frozen |
| **Model State** | scores/TP/SL/invalidity derived from stale premium + stale candle close; no age shown | E1–E3, E6 | every number on the page inherits the stale chain |
| **Option Chain** | raw `greeks_chain` served with no `as_of`; near-month labelled "live"; PREMIUM vs LTP mixtures | `routes_data.py:13-24`, C11 | cannot tell a frozen chain from a live one |
| **Gamma Exposure (GEX)** | **walls computed only from the 15 strikes nearest spot** (`_get_gex_profile(count=15)`) → true walls outside ±7 strikes are never reported | `gex_engine.py:_get_gex_profile` | **the PE/CE walls "missing many strikes" you reported** |
| **Gamma Exposure chart** | chart is re-sliced to `strikeWindow=12` nearest **max-pain**, and no spot line is drawn (`referenceX` = max pain) | `StrikeProfileChart.jsx:47-50`, `GammaExposureSection.jsx:123-129` | band looks frozen around 22–23.5k regardless of where NIFTY is — **the exact symptom you described** |
| **Gamma Exposure legend/ruler** | zone label text uses `--instrument-put` (#DD6B20, low contrast on dark) instead of the existing `--instrument-put-text` (#F2A35C); tick height is `-14px` (invalid CSS) for `side:'above'` | `ZoneRuler.jsx:32,36`, `index.css:83-91` | **Put Wall label colour effectively invisible**; Call Wall / Max Pain ticks render zero-height |
| **Dealer Positioning** | Greeks summary uses lot 75 while paper uses 65; `(last snapshot)` means *source*, not age | `gex_engine.py:11`, `DealerPositioningSection.jsx:116` | magnitude mismatch; stale snapshot indistinguishable |
| **DEX / VEX / Charm** | same walls/slice/age issues as GEX | `greekUtils.js:51-60`, sections | walls truncated to ±7 strikes |
| **Flow** | OI walls come from the frozen chain; PCR/HHI age not shown | `flow_engine.py`, `FlowSection.jsx:124` | flow narrative on old OI |
| **OI Heatmap** | full chain is returned (good) but band + intensities are computed **only from strikes present in the frozen chain**; no spot anchor, no age | `routes_analytics.py:get_oi_heatmap` | heatmap centred on where NIFTY *was* |
| **Screener** | ranks on frozen `ltp`/`iv`/`oi_change` | `chain_analytics.screen_chain` | screening the wrong market |
| **Key Levels** | levels from spot-dependent analytics; `Live Spot` hardcoded | `KeyLevelsSection.jsx:119` | label lies when spot is stale |
| **Vol Surface** | honest (`Surface as of HH:MM`) but uses local-browser timezone; 30-min cadence | `VolSurfaceSection.jsx:154-158` | only page with an age |
| **IV Analytics** | IV history from DB; ATM IV from frozen flow | `routes_analytics.py:460-475` | stale ATM IV |
| **Expected Move** | computed from ATM straddle LTP (frozen chain) | `expected_move_engine.py` | move bands drift from reality |
| **Multi-Straddle / Multi-Strike OI** | history from `strike_oi_history`, written only when EIFE runs — frozen during the incident | `db_manager.py:1315`, `data_worker.py:1538` | charts stop mid-session with no marker |
| **Futures OI** | REST-only persistence; bad ticks (max 24,753 vs avg 23,361) | `data_worker.py:1274-1375` | single-spike distortion; pattern mis-labelled |
| **Technical Signals** | computed from `intraday_candles_5m`, which received **no bars all morning today** | `routes_analytics.py:977-1010` | indicator values stale by hours |
| **FII/DII** | hourly, DB-backed; fine | — | — |
| **Expiry Calendar** | reads scrip master (A7) | `expiry_calendar.py` | new expiries may be missing |
| **Watchlist** | live-enriched LTP from frozen chain; provenance `as_of=null` | `routes_analytics.py:1013` | item prices stale, header says "awaiting first cycle" |
| **Paper Trading – ticket** | chain loaded **once on mount**, no age, LTP copied into limit/SL/TP | `PaperTradingPanel.jsx:45-69,232-241` | order placed on a 20-min-old premium, labelled "live prices" |
| **Paper Trading – positions** | LTP from chain (frozen) / previous close fallback; missing → P&L 0 | C4, F6 | wrong unrealised P&L |
| **Paper Trading – history** | exit_price may be the TP/SL **target**, not the observed price (D3/D4) | `paper_trading_engine.py:662` | P&L audit trail is not the real fill |
| **Strategy Builder / Wizard** | prices a live strategy off a one-shot chain snapshot | `StrategyBuilderSection.jsx:179-186` | premiums can be hours old |
| **Global header** | `STREAMING` from socket state; `market_status` static | `GlobalMarketHeader.jsx:227` | false confidence |

---

## 10. Finding register — G. Database & persistence

| ID | Problem | Where | Effect |
|---|---|---|---|
| **G1** | `market_data`, `option_chain`, `fii_dii_data`, `india_vix`, `calculated_metrics`, `trades`, `signals` exist only in `database/schema.sql`; `alembic upgrade head` never creates them | `schema.sql:6-137` vs `alembic/001` | clean deploy silently loses `market_data` writes |
| **G2** | Migration 015 alters `refresh_tokens`, which no migration creates | `015:16` vs `auth.py:133` | clean-DB migration to head fails |
| **G3** | 18 tables created by runtime DDL (`ensure_*`); `target_metadata = None` | `db_manager.py:954-1103`, `alembic/env.py:16` | production schema not reproducible |
| **G4** | One `try` wraps 8 snapshot writes and logs at DEBUG | `data_worker.py:1518-1540` | one failure skips gex+flow+vex+move+liquidity+market_data+iv+strike_oi invisibly |
| **G5** | `check_optimized_gaps()` always reports ~all slots as gaps (second-level misalignment vs aligned bars) | `db_manager.py:400-414` | every restart triggers a 30-day refetch → historical breaker (OPEN now) |
| **G6** | `get_optimized_ohlc(limit=n)` is `ORDER BY time ASC LIMIT n` | `db_manager.py:424-431` | silently returns the **oldest** n bars |
| **G7** | No DB session timezone pinned; naive `TIMESTAMP` compared with `AT TIME ZONE 'Asia/Kolkata'` | `db_manager.py:234-246`; `paper_trading_engine.py:954,973,1035,1500` | on UTC box every daily gate window shifts 5 h 30 m |
| **G8** | No retention jobs: ~12 k rows/day of INSERT-only history | job registry | unbounded growth (40 MB today, grows forever) |
| **G9** | 4 redundant indexes on `paper_orders`, duplicate PK index on candles | `005:120-123`, `010`, `002:26-29` | write amplification on the hottest tables |
| **G10** | `paper_orders.updated_at` never advanced on close | `paper_trading_engine.py:3268-3278` | stale `updated_at` |

---

## 11. Finding register — H. Deployment / operations

| ID | Problem | Where | Effect |
|---|---|---|---|
| **H1** | Server **UTC**; TZ-dependent code everywhere (see C3, C9, G7) | `timedatectl`, `SHOW timezone` | discussed at length above |
| **H2** | `workers=1`, `threads=4`, long-lived SSE (nginx keeps connections for 86400 s) | `gunicorn_config.py:38-40`, nginx conf | ~4 concurrent dashboards exhaust the worker; then gunicorn `WORKER TIMEOUT` → SIGKILL |
| **H3** | `WORKER TIMEOUT`/SIGKILL 12 of the last 20 days; also OOM | `logs/gunicorn.error.log` | uncontrolled mid-session restarts (today 14:26 IST) |
| **H4** | `max_requests = 10000` recycles the only stateful process | `gunicorn_config.py:49` | engine/WS/scheduler torn down on request count |
| **H5** | `deploy/deploy.sh` runs `setup_database.py`, **not** `alembic upgrade head` | `deploy.sh:56` | migrations applied by hand; drift |
| **H6** | Health returns **503** for non-fatal degradation (open breaker, after-hours WS) | `routes_health.py:86,105` | monitoring permanently red; 503 right now while healthy |
| **H7** | `AGENTS.md` / `ARCHITECTURE.md` describe a different architecture (gevent, multi-worker, hold_start unpersisted) | docs | misleading for future work |
| **H8** | No alerting on `Invalid Token`, chain age, or job "success with zero work" | — | today's outage was invisible for 5 hours |

---

## 12. Not verifiable from this machine

| Item | Why | How we close it |
|---|---|---|
| Whether the *morning* process had a different `.env`/worker class | process already replaced | will be covered by Phase 7 instrumentation |
| Exact upstream reason a batch LTP differed by ~22 % from the WS tick | no per-tick price archive yet | Phase 1 adds a tick/quote audit ring buffer so the next occurrence is provable |
| Whether AngelOne permits concurrent sessions (so the old JWT stays valid) | broker-side policy | irrelevant after A1/A2 fix; both handles always current |
| Clients' concurrent SSE count | no per-connection metrics by user | Phase 7 adds a gauge + alert |

---

## 13. Multi-phase implementation plan

> Branch: `fix/chain-freshness-integrity`. One phase = one reviewable commit series. A phase is **done** only when its "must flip" tests pass, the full backend suite has no new failures, and the acceptance check passes locally. Nothing is pushed to AWS until you say so.

### Phase 1 — Market-data core: one live handle, no silent freeze

**Fixes:** A1, A2, A3, A4, A5, A6, A7, A9, A11, C1, C2, C5, C6, C7.

1. **Single auth source.** Remove `engine.api` / `engine.auth_token` caches; add `AngelOneClient.get_api()` and `get_auth_token()` that always return the current objects, and change every call site (`signal_engine.py:513-530`, `data_worker`, `greeks_fetcher`, `vol_surface_fetcher`) to use them. Both handles can never diverge again.
2. **One optionGreek fetch path.** Delete the duplicate in `angelone_client.get_option_greeks`; keep `greeks_fetcher` as the only implementation; validate `status`, `data`, non-empty list, and expiry match; return a typed result (`ok`, `empty`, `auth_failed`, `rate_limited`, `transport_error`).
3. **Chain freshness state machine** on `SymbolCache`: `{source, fetched_at_utc, age_secs, state: LIVE|DEGRADED|FROZEN|EXPIRED, last_error, consecutive_failures}`.
   * `_fetch_greeks` updates it on success **and** failure.
   * `EXPIRED` when the chain's own expiry `< today IST` → never trade; `FROZEN` when age > `CHAIN_FROZEN_SECS` (default 900).
   * Escalate: WARNING at 300 s, ERROR + state FROZEN at 900 s, one-shot Telegram/health flag at 1800 s.
   * **Self-heal:** force a re-login, re-download + re-parse the scrip master, and retry once when `auth_failed` is detected.
4. **ScripMaster reload.** After `download_instruments()` succeeds, call `load_instruments()` (guarded by a lock) so `self.df` and expiries refresh in-process. Add `refresh()` + `expiry_is_current()`.
5. **Restore freshness on startup.** `_load_persisted_greeks` must set `last_fetch_time["greeks"] = cached_at` and compute the state, so a restart cannot present a chain as fresh.
6. **No silent zeroing.** In `_fetch_greeks` / `_inject_market_data`, build the new chain by merging: for tokens missing from the batch response, carry forward the previous `ltp/oi` **only if** that contract existed in the previous chain and its age is within `CARRY_FORWARD_SECS`; otherwise mark `ltp=None, oi=None, stale=True`. Never write `0` for "unknown".
7. **`websocket_ts` semantics.** Introduce two explicit fields: `ws_ts` (only set by real WS ticks) and `batch_ts` (set by REST injection). All freshness consumers use the right one; `ws_ts` is never fabricated.
8. **Focused token follows the market.** Re-evaluate on every chain refresh: if the current focused contract's expiry ≠ chain expiry, or `|strike − spot| > 2 × strike step`, unsubscribe and re-subscribe the new ATM.

**Must flip (new tests, failing today):**

| Test | Asserts |
|---|---|
| `test_greeks_uses_current_token_after_relogin` | monkeypatch `login()` to rotate the token; the next fetch sends the **new** token |
| `test_historical_uses_current_sdk_after_relogin` | `engine.get_historical_data` uses the current `SmartConnect` instance |
| `test_chain_state_goes_frozen_after_n_failures` | 5 consecutive failures → state FROZEN, ERROR log emitted once |
| `test_chain_state_recovers_without_restart` | a success after FROZEN returns state LIVE and resets counters |
| `test_chain_with_past_expiry_is_expired` | chain expiry yesterday → `EXPIRED`, trading blocked |
| `test_startup_chain_state_uses_cached_at` | DB `cached_at` 3 h old → state FROZEN, not LIVE |
| `test_missing_batch_tokens_are_not_zeroed` | token absent from batch → previous value preserved with `batch_ts`, not `0` |
| `test_websocket_ts_not_stamped_by_rest` | after `_fetch_greeks`, entries without a tick have `ws_ts is None` |
| `test_focused_token_follows_expiry_rollover` | chain expiry changes → new ATM subscribed |
| `test_scrip_master_reloads_after_download` | new expiry appears without restart |

**Acceptance:** on the live box, `grep -c "Invalid Token" app.log` stays 0 across a 50-minute idle window; health shows `chain_state=LIVE` continuously.

---

### Phase 2 — Price units: one explicit convention

**Fixes:** B1, B2, B3, B4, B5, B6.

1. **`MarketPrice` value object** `{value, unit: 'PAISE'|'RUPEES', source: 'WS'|'REST'|'DB', as_of}`; conversion happens **once**, at the boundary where the unit is known:
   * WS handler: always `÷100` (no threshold) because AngelOne WS is documented/observed in paise.
   * REST handlers: never convert.
   * DB: store rupees only.
2. Delete `convert_paise_to_rupees` threshold logic from the WS path; keep a `paise_to_rupees` pure helper. Add a startup self-check that logs index spot and one ATM premium with unit tags.
3. `_normalize_ltp` becomes an assertion + one-time fix-up with an ERROR log (should never fire).
4. `lookup_option_data` drops the `0.30 × spot` heuristic; it trusts the unit tag.
5. `signal_generator` reads `ltp` (never `lastPrice`); if a `lastPrice` field ever appears, ignore it explicitly with a comment + test.
6. **One lot-size constant** (`LOT_SIZES` in a single module, imported by gex/vol/paper/routes/UI via API), value confirmed against the current NSE lot for each index; `production.yaml` and `config.yaml` must agree or be removed.
7. Add a **unit invariant test** that walks every price field in a synthetic chain and asserts `0.05 ≤ ltp ≤ 0.35 × spot`.

**Must flip:** `test_ws_tick_below_5_rupees_converted`, `test_rest_premium_above_500_not_converted`, `test_deep_itm_premium_not_rescaled`, `test_ltp_field_preferred_over_lastprice`, `test_one_lot_size_everywhere`.

---

### Phase 3 — Freshness contract + timezone correctness

**Fixes:** C3, C8, C9, C10, C11, G7, H1.

1. **One clock module** (`src/utils/clock.py`): `now_utc()`, `ist_today()`, `to_utc(dt, assume_tz)`; forbid bare `datetime.now()` in application code (CI grep guard, allowlist for tests).
2. Replace every naive↔aware comparison: `_get_live_ltp`, `_get_live_ltp_freshness`, `_attach_provenance`, `scrip_master`, `signal_archive` timestamps.
3. **Pin the DB session timezone** to `Asia/Kolkata` **or** migrate the naive columns to `TIMESTAMPTZ` — choose one, document it, and add a test that computes the daily-loss window both ways.
4. **Unify provenance**: every analytics response (live *and* DB fallback) carries the same `provenance` object, built from the chain state of Phase 1. Replace `"live": True` booleans with `state` + `age_secs`.
5. `/chain-analytics` returns `chain_freshness = state` (LIVE/DEGRADED/FROZEN/EXPIRED) and always `chain_fetched_at`.
6. `_attach_provenance` uses `now_utc()` and the new clock; no IST assumption.

**Must flip:** `test_ws_freshness_positive_age_on_utc_host`, `test_provenance_age_under_one_cycle`, `test_daily_loss_window_ignores_host_tz`, `test_chain_analytics_reports_frozen_state`, `test_all_analytics_same_provenance_shape`.

---

### Phase 4 — Trading-path integrity

**Fixes:** D1–D10, C4, C6.

1. **Fill-price consensus gate.** At dispatch and at fill, read the price from three sources — cached chain, WS last tick, and (throttled) a direct quote — and require agreement within `FILL_TOLERANCE_PCT` (default 2 %). Disagreement → skip the fill + ERROR log with all three values. This alone would have blocked all six of today's orders.
2. **Remove the `close` fallback** in `_get_live_ltp`; return `None` and let callers decide (no silent yesterday-price marks).
3. **Staleness gate everywhere**, including manual `/paper/open` and `/paper/orders/manual`, using the Phase-1 state (not just age > 1800 s).
4. **Manual path expiry validation**: expiry must equal the chain expiry (or be in `get_active_expiries`) and be ≥ today.
5. **Exit price = observed price.** Keep the 98 % near-TP *trigger* but record `exit_price = min(ltp, tp)` → change to the observed `ltp` with `exit_reason=NEAR_TP_CAPTURE`; store `tp_target` separately.
6. **Bad-tick guard becomes multi-source**: reject a tick only when it disagrees with the batch quote by > X % *and* is not confirmed by a re-read after N seconds.
7. **BLIND_CLOSE** → `BLIND_FLAG` + alert + keep position; never silently flatten at fill price.
8. **SAVEPOINT per user** in `_dispatch_to_all_users`.
9. Paper engine reads `lot_size` from the single constant and stores it on the order (already does) — assert it matches.

**Must flip:** `test_fill_blocked_when_chain_and_ws_disagree`, `test_fill_allowed_when_sources_agree`, `test_manual_order_blocked_on_stale_chain`, `test_manual_order_rejects_past_expiry`, `test_near_tp_records_observed_price`, `test_blind_position_not_flattened_at_zero`, `test_one_user_error_does_not_abort_others`.

---

### Phase 5 — Model state correctness

**Fixes:** E1–E7.

1. **One spot.** `_analyze_market_impl` uses `spot_ltp` (with age) as the single `current_price`; the candle close is used only for indicators, and both are logged with their ages.
2. **Strike universe from the full chain**, ranked on fresh premiums only: any contract whose `ltp` is `None`/stale (Phase 1) is excluded from ranking rather than scored at 0.
3. **Entry/TP/SL/validity provenance**: attach `entry_price_source`, `entry_price_age`, `spot_at_entry`, `spot_source` to `trade_structure` so Model State shows what the numbers were built from.
4. **No dynamic SL drift**: `_maybe_update_existing_position` only tightens when `spot` has moved in the trade's favour and the new SL is derived from a recomputed structure *anchored to the entry spot*.
5. **ADX/candle freshness gate**: if `sc.ohlc`'s last closed bar is older than 10 minutes during market hours, Gate 13/13B return BLOCKED with reason `STALE_CANDLES` (instead of a numeric ADX).
6. **Hysteresis reset** on chain refresh (new expiry or new ATM).

**Must flip:** `test_single_spot_source_used`, `test_stale_premium_excluded_from_ranking`, `test_gate13_blocks_on_stale_candles`, `test_trade_structure_carries_price_provenance`, `test_hysteresis_resets_on_expiry` .

---

### Phase 6 — Analytics correctness (GEX/OI band, walls, colours)

**Fixes:** the wall/band/colour items and F3–F5.

1. **Full-chain walls.** `_get_gex_profile` stops truncating to 15. Compute `call_wall` / `put_wall` (and per-Greek equivalents) from the **full chain**, then build the *display* band separately.
2. **Band anchored on spot.** `summary` gains `spot`, `atm_strike`, `strike_step`; the chart band = `atm_strike ± band_width × step` (default ±10 strikes ≈ ±500 pts), with `referenceX = spot`. Max pain / walls / flips render as labelled reference lines; walls included in `referenceLines` with their own colours.
3. **PE/CE wall visibility.** Use `--instrument-call-text` / `--instrument-put-text` for labels, keep base tokens for bars/ticks; fix `ZoneRuler`'s invalid `height: -14` (use `top`/`bottom` offsets), give ticks 2 px width and a minimum opacity; ensure the wall dots/labels have ≥4.5:1 contrast (add a contrast test).
4. **OI heatmap band** = same ATM-anchored band, with `spot` marked and `age_secs` exposed; option to view full chain.
5. **Dealer/DEX/VEX/Charm** consume the same full-chain wall computation and the same band.
6. **Surface `as_of` on every analytics payload** so each section can render its own age (F2/F3) without relying on the global bus.

**Must flip:** `test_walls_computed_from_full_chain_not_15`, `test_wall_outside_display_band_still_reported`, `test_band_centred_on_spot_after_move`, `test_put_wall_label_contrast`, `test_zone_ruler_tick_renders_for_above_side`, `test_oi_heatmap_band_follows_spot`.

---

### Phase 7 — UI transparency + operations

**Fixes:** F1, F6–F9, H2–H8, G8, G9.

1. **`AsOf` ticks locally** (1 s timer) and turns warning-coloured after one cycle without a refresh; show `state` not just age. Add per-panel `AsOf` to all analytics sections, Model State, Option Chain, paper ticket/positions/history, and home.
2. **Paper chain auto-refresh** (5 s while the ticket is open) + explicit `as_of`; refuse to auto-fill SL/TP from a price older than `CHAIN_MAX_AGE_FOR_TICKET` (e.g. 60 s) and show a "prices are Xs old — refresh" notice.
3. **Honest labels**: remove "live prices", "Near Month (Live)", constant "● streaming"; `STREAMING` = last tick < 5 s (else `DELAYED` / `NO DATA`).
4. **P&L for unknown price** = `null` + "price unavailable", never `0.00 %`.
5. **Failure UI**: `ExecStatusPanel` / `SignalDiagnosticPanel` degrade to a warning row instead of `return null`.
6. **Ops**: gunicorn `worker_class=gevent` (or `gthread` with `threads>=32`) + SSE budget; remove/raise `max_requests`; split `/api/health` (liveness 200) from `/api/ready` (503 on real unavailability); add retention jobs for the history tables; drop redundant indexes; add alerts (`chain_state != LIVE`, `Invalid Token` count, `stale_snapshot`).
7. **Docs**: update `AGENTS.md`, `ARCHITECTURE.md`, `DEPLOYMENT_GUIDE.md` (TZ, alembic, worker model).

**Must flip:** `test_asof_advances_without_new_data`, `test_paper_ticket_blocks_stale_autofill`, `test_streaming_badge_requires_recent_tick`, `test_unknown_price_renders_null_not_zero`, `test_health_liveness_ignores_after_hours_ws`.

---

## 14. Test & verification protocol (applies to every phase)

1. **Before** touching code: run `python -m pytest tests/backend/ -q` and record the baseline (currently 1 065 passed / 5 pre-existing dead-code failures).
2. Write the failing tests **first** for the phase (listed above). Run them: they must fail for the documented reason.
3. Implement. Re-run the phase tests until green. Re-run the full backend suite; the failure set must not grow.
4. `cd frontend && npm run build` for any UI phase (must stay at 0 errors, ~2 281 modules).
5. **Replay the live defect**: a fixture built from today's six orders (`23000 CE fill 131.10`, `WS 160.53`) must now be **blocked** by the fill-consensus gate.
6. Commit per phase with the "before/after" test counts in the message.
7. After all phases: full replay pack (freshness, unit, trading, analytics, UI), then a live-market validation session (≥1 full trading day) with `chain_state`, `Invalid Token`, staleness-block and fill-consensus counters monitored.

---

## 15. Deployment & rollback (only when you approve)

```bash
# local
git add -A && git commit -m "<phase>"
git push -u origin fix/chain-freshness-integrity

# AWS (read-only checks first, then deploy)
ssh -i "C:\Users\TK\Downloads\LightsailDefaultKey-ap-south-1.pem" ubuntu@100.76.158.118
cd /opt/options
git fetch origin && git checkout fix/chain-freshness-integrity && git pull
source venv/bin/activate
alembic upgrade head            # only if the branch adds migrations
cd frontend && npm ci && npm run build && cd ..
sudo systemctl restart options-trading
curl -s http://localhost:5001/api/health
```

* Keep `main` untouched until you say merge.
* Rollback = `git checkout main && sudo systemctl restart options-trading`.
* No destructive SQL, no data migration, no config change on the server without a separate approval.

---

## 16. Appendix — file:line index of the primary defects

| Key | File:line |
|---|---|
| Frozen SDK handle | `scripts/engine/signal_engine.py:165` |
| Frozen JWT | `scripts/engine/signal_engine.py:166`, `:519-530` |
| Token rotation | `src/api/angelone_client.py:143`, `:192`, `:319`, `:117` |
| Chain preserved on failure | `scripts/engine/data_worker.py:1653-1659` |
| Unreachable STALE branch | `scripts/engine/data_worker.py:1838-1841` |
| Chain loaded from DB unvalidated | `scripts/engine/data_worker.py:97-118` |
| Version gate (EIFE freeze) | `scripts/engine/data_worker.py:1386`, `:1451-1452` |
| `websocket_ts` fabrication | `scripts/engine/data_worker.py:1784-1789` |
| Focused token set once | `scripts/engine/data_worker.py:1809-1822` |
| Missing batch tokens | `scripts/engine/data_worker.py:1697-1709` |
| Paise heuristic | `src/utils/price_formatter.py:19,45`; `data_worker.py:197-198` |
| REST no-convert calls | `data_worker.py:1318,1588,1692` |
| `_normalize_ltp` 300 k | `scripts/server/paper_trading_engine.py:2841` |
| 0.30×spot heuristic | `src/strategies/utils/option_lookup.py:29-35` |
| `lastPrice` preference | `src/strategies/signal_generator.py:606` |
| Spot vs candle close | `src/strategies/signal_generator.py:362`, `:1686-1690` |
| WS freshness math | `scripts/server/paper_trading_engine.py:2955-2981` |
| `close` fallback | `scripts/server/paper_trading_engine.py:2964` |
| Fill without consensus | `scripts/server/paper_trading_engine.py:530-545`, `:1061-1074` |
| TP exit at target price | `scripts/server/paper_trading_engine.py:662` |
| Manual order no gates | `scripts/server/routes_paper_trading.py:384`, `:1604-1607` |
| P&L 0 on missing LTP | `scripts/server/routes_paper_trading.py:137` |
| Provenance IST assumption | `scripts/server/routes_analytics.py:91-106` |
| `chain_freshness="live"` | `scripts/server/routes_analytics.py:786-787` |
| GEX profile 15 strikes | `scripts/engine/gex_engine.py:_get_gex_profile` |
| Chart slice on max pain | `frontend/src/features/analytics/StrikeProfileChart.jsx:47-50` |
| Zone ruler colour / height | `frontend/src/features/analytics/ZoneRuler.jsx:32,36`; `frontend/src/index.css:83-91` |
| Static age | `frontend/src/components/ui/Provenance.jsx:64-88` |
| Paper chain one-shot | `frontend/src/features/paper-trading/PaperTradingPanel.jsx:45-69,232-241` |
| Gap checker false positives | `src/database/db_manager.py:400-414` |
| OHLC ASC limit | `src/database/db_manager.py:424-431` |
| No session TZ pin | `src/database/db_manager.py:234-246` |
| Snapshot block try | `scripts/engine/data_worker.py:1518-1540` |
| Worker/SSE config | `gunicorn_config.py:38-49` |
| Deploy without alembic | `deploy/deploy.sh:56` |
| Health 503 | `scripts/server/routes_health.py:86,105` |
