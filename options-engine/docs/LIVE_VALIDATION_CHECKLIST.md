# LEVERAGE — Live Market Validation Checklist

> **How to use this file.** When the market is open and you say "run the checklist",
> I SSH into `ubuntu@100.76.158.118`, run §1 → §10 in order, and for every row record
> the observed value and PASS/FAIL. Any FAIL is investigated before moving on.
> Branch under test: **`fix/chain-freshness-integrity`**. `main` remains untouched.
>
> Server: `/opt/options`, systemd `options-trading`, gunicorn `wsgi:app`, DB
> `options_trading_production`. Host + DB session: host `Etc/UTC`, app pool pinned
> `Asia/Kolkata`.

```bash
# every section assumes this preamble
ssh -i "C:\Users\TK\Downloads\LightsailDefaultKey-ap-south-1.pem" ubuntu@100.76.158.118
cd /opt/options && source venv/bin/activate
# read-only DB helper
set -a && . ./.env && set +a
q() { PGPASSWORD="$DB_PASSWORD" psql -h localhost -U postgres -d options_trading_production -tAc "$1"; }
```

---

## 0. Coverage map — which section verifies which change

Every change shipped on this branch is covered by at least one section below.
Full file-level map: `AGENTS.md` §0B.

| Section | Verifies | Programme / phase |
|---|---|---|
| §1 pre-open | service, probes, jobs, breakers, restored chain age, app DB timezone | 2026-11-02 P1, P3, P7 |
| §2 open | live handle/JWT, chain state, **zero `Invalid Token`**, expiry correctness, option feed | 2026-11-02 P1 |
| §2b fetch performance | full-chain streaming, mode-3 band, tick throughput, `greeks_fetch_ms`, REST budget, fill freshness | 2026-11-03 fetch P0–P6 |
| §3 chain prices | paise/rupee boundary, deep-ITM, no ₹0/100×, carry-forward, chain age | 2026-11-02 P2, P3 |
| §4 model state | one spot + `price_provenance`, strike near spot, TP/SL/validity, `STALE_CANDLES`, hysteresis | 2026-11-02 P5 |
| §5 GEX / OI | ATM ±7 dynamic window, full-chain walls, SPOT line, **PW readability**, DEX/VEX/Charm | 2026-11-02 P6 + 2026-11-03 follow-up |
| §6 entries | fill consensus (`fresher_ws`), no instant fills, gate reasons, manual-order gates, savepoint isolation | 2026-11-02 P4 + 2026-11-03 fetch P4 |
| §7 exits | live marks, tick-live TP/SL, honest exit price, no ₹0 P&L, no fabricated flatten, EOD/expiry | 2026-11-02 P4, P7 |
| §8 transparency | ticking `AsOf`, no +330 min, real chain state, honest STREAMING, panels degrade | 2026-11-02 P3, P7 |
| §9 candles | gap detector correctness, no 30-day refetch, breaker closed, bars written, indicators move | 2026-11-03 follow-up |
| §10 ops | same process all day, no worker kills, error budget, retention, bundle hash, suite green | 2026-11-02 P7 + 2026-11-03 fetch P1/P5 |
| §11/§12 | rollback and the merge gate | — |

---

## 1. Pre-open (09:00–09:15 IST)

| # | Check | Command | Expected | Pass/Fail |
|---|---|---|---|---|
| 1.1 | Service state | `systemctl is-active options-trading; systemctl show options-trading -p NRestarts` | `active`, `NRestarts=0` | |
| 1.2 | Liveness | `curl -s -o /dev/null -w '%{http_code}' localhost:5001/api/health` | `200` | |
| 1.3 | Readiness | `curl -s -o /dev/null -w '%{http_code}' localhost:5001/api/ready` | `503` before open (WS quiet); `200` within ~2 min of open | |
| 1.4 | Jobs registered | `curl -s localhost:5001/api/health \| python3 -c "import json,sys;print(json.load(sys.stdin)['jobs']['job_count'])"` | `16` (incl. `cleanup_history`) | |
| 1.5 | Breakers | health `circuit_breakers` | all `CLOSED` at open | |
| 1.6 | Chain restored + aged | `grep "persisted greeks_cache" logs/trading.log \| tail -1` | shows `state=` and a sane `age` (>0 at 09:00) | |
| 1.7 | App DB timezone | `python -c "from src.database.db_manager import get_db_manager as g;print(g().execute_query('show timezone',fetch='one'))"` | `{'TimeZone': 'Asia/Kolkata'}` | |
| 1.8 | No startup traceback | `grep -E "Traceback\|CRITICAL" logs/trading.log \| tail -5` | none from the new process | |

---

## 2. Open + first chain refresh (09:15–09:22 IST)

| # | Check | Command | Expected | Pass/Fail |
|---|---|---|---|---|
| 2.1 | First successful fetch | `grep "Greeks data found" logs/trading.log \| tail -2` | `169` (NIFTY) / `201` (BANKNIFTY) contracts, today's expiry | |
| 2.2 | Chain state | `grep "chain state" logs/trading.log \| tail -3` | `→ LIVE` (no `FROZEN`/`EXPIRED`) | |
| 2.3 | **No Invalid Token** | `grep -c "Invalid Token" logs/$(date +%F)/app.log` | `0` (this was 924 on 2 Nov) | |
| 2.4 | Handles are live | `grep -E "auth failure\|still failing after re-login" logs/trading.log \| tail -3` | empty | |
| 2.5 | Strike band subscribed | `grep "strike-band window" logs/trading.log \| tail -2` | `ATM <n> ±7 … 30 contracts tick-live` | |
| 2.6 | Chain expiry is today | `q "select symbol, chain_data #>> '{0,expiry}', cached_at from greeks_cache"` | NIFTY `03NOV2026`, `cached_at` within 3 min | |
| 2.7 | Spot ticking | `grep "CACHE-SNAP" logs/trading.log \| tail -1` | NIFTY near the live index, `last_tick` small | |

---

## 2b. Fetch performance (Phases 0–6, 2026-11-03)

| # | Check | Command | Expected | Pass/Fail |
|---|---|---|---|---|
| 2b.1 | Whole chain streaming | `grep "option feed:" logs/trading.log \| tail -2` | `N/N contracts streaming (+N/-0)` — N ≈ 169 (NIFTY) | |
| 2b.2 | Band on mode 3 | same log line | `15 strikes at mode 3 (live OI)` | |
| 2b.3 | Live OI on the band | UI GEX/OI tiles vs REST OI | OI changes between two reads < 60 s apart | |
| 2b.4 | Tick throughput | `curl -s localhost:5001/api/health \| python3 -c "import json,sys;d=json.load(sys.stdin)['fetch_metrics'];print(d['ticks_per_sec'],d['queue_depth'],d['queue_max'])"` | ticks/s > 0; queue_depth small; `queue_drops` 0 | |
| 2b.5 | Per-tick cost | same payload | `tick_ms_per_tick_p99` < 5 ms | |
| 2b.6 | Chain fetch speed | same payload | `greeks_fetch_ms` < 2000 (was 11 600) | |
| 2b.7 | REST budget | same payload | `rest_calls_per_min` < ~10 | |
| 2b.8 | Fill freshness | same payload | `fill_ltp_age_p99` < 5 s | |
| 2b.9 | No fabricated spread | UI / chain payload for a strike with no depth | bid/ask absent, not `price ±1 %` | |
| 2b.10 | Spot endpoint | `curl -s -H "Authorization: Bearer <jwt>" localhost:5001/api/analytics/spot/NIFTY` | `{spot, state, age_secs}` | |

---

## 3. Option-chain price correctness

| # | Check | Command / page | Expected | Pass/Fail |
|---|---|---|---|---|
| 3.1 | Chain LTPs move | compare two `strike_oi_history` snapshots 3 min apart: `q "select strike,option_type,ltp,computed_at from strike_oi_history where symbol='NIFTY' order by computed_at desc limit 10"` | ATM strikes differ between snapshots | |
| 3.2 | No ₹0 / absurd premiums | same query | every `ltp > 0`, ATM premium in a plausible band (e.g. 30–400) | |
| 3.3 | No 100× values | same query | no premium > ~2000 at ATM | |
| 3.4 | Deep-ITM sanity | UI Option Chain, deepest ITM strike | LTP ≥ intrinsic (spot − strike) | |
| 3.5 | Unit boundary | `grep "LTP still in paise" logs/trading.log` | empty (assertion should never fire) | |
| 3.6 | Carry-forward rare | `grep -c "carried forward" logs/trading.log` | small (0–5 per hour); a large count = batch throttling | |
| 3.7 | WS band fresh | UI: chain header shows `· Ns old` | < 60 s during the session | |

---

## 4. Model State (strike → targets → invalidity)

| # | Check | Where | Expected | Pass/Fail |
|---|---|---|---|---|
| 4.1 | Priced-against line | Home → Model State | shows `spot <n> (WS_SPOT) · entry BATCH` | |
| 4.2 | Strike near spot | Model State / Signal Diagnostic | selected strike within ±3 strikes of spot | |
| 4.3 | Targets sane | Model State | TP1 > entry (BUY) and R:R ≥ configured min | |
| 4.4 | Invalidity sane | Model State | SL below entry for long, above for short; ≥ 10 pts / 12 % | |
| 4.5 | Stale premium excluded | `grep "STALE_CANDLES" logs/trading.log` | only if candles genuinely lag; not persistent | |
| 4.6 | Hysteresis resets | `grep "expiry changed" logs/trading.log` | at most once per rollover | |
| 4.7 | No 5-hour-old ADX | Signal Diagnostic panel | ADX 15m changes through the day | |

---

## 5. GEX / OI pages (±7 strikes, dynamic)

| # | Check | Where | Expected | Pass/Fail |
|---|---|---|---|---|
| 5.1 | Exactly 15 strikes | Gamma Exposure chart + Strike-Level GEX table | 15 rows = ATM ±7 | |
| 5.2 | Window is spot-anchored | `q "select ..."` not needed — UI | middle row = ATM, SPOT line drawn on chart | |
| 5.3 | Window moves with NIFTY | watch after a 100+ pt move | window shifts, old edge strikes drop, new ones appear | |
| 5.4 | Walls can be outside the window | Gamma page tiles `Call Wall` / `Put Wall` | values may sit outside the 15 visible strikes (that is correct) | |
| 5.5 | Put Wall readable | Gamma page | `PW` label + line clearly visible (light orange) | |
| 5.6 | Call Wall tick visible | Zone ruler | Call Wall / Max Pain markers have visible stems | |
| 5.7 | OI heatmap matches | OI Heatmap page | same 15 strikes, title says `ATM ±7 strikes` | |
| 5.8 | DEX/VEX/Charm follow | those three pages | chart window follows spot, wall lines drawn | |
| 5.9 | Band API shape | *(after login)* `/api/analytics/gex/NIFTY` | `band.strikes` length 15, `call_wall`/`put_wall` present | |

---

## 6. Paper trading — entries

| # | Check | Command / page | Expected | Pass/Fail |
|---|---|---|---|---|
| 6.1 | Orders created | `q "select id,strikeprice,optiontype,fill_price,target_price,stoploss,rr_at_entry,tp_sl_source,created_at from paper_orders where created_at > now() - interval '1 hour' order by id desc limit 10"` | fills near the live premium (within 2 %) | |
| 6.2 | **No instant closes** | `q "select id,exit_reason,round(extract(epoch from closed_at-filled_at)) secs,pnl from paper_orders where filled_at > now() - interval '1 hour' and status='complete' order by id desc limit 10"` | no row with `secs < 5` (2 Nov had six at 0–1 s) | |
| 6.3 | Consensus gate active | `grep -E "FILL BLOCKED\|source_disagreement" logs/trading.log \| tail -5` | either empty (sources agree) or blocking with both prices logged | |
| 6.4 | Gate blocks explained | `grep "blocked user=" logs/trading.log \| tail -10` | reasons quote a real gate (`Gate 13`, `STALE_CANDLES`, `R:R`, `score`) | |
| 6.5 | Manual order guards | Paper ticket → try a past expiry (curl) | `400 expiry … is in the past` | |
| 6.6 | Stale autofill blocked | leave ticket > 60 s, pick a strike | warning, limit/SL/TP **not** filled | |
| 6.7 | One user's error isolated | `grep "rolled back to savepoint" logs/trading.log` | absent; if present, other users still got orders | |

---

## 7. Paper trading — TP / SL / exits (the core question)

| # | Check | Command / page | Expected | Pass/Fail |
|---|---|---|---|---|
| 7.1 | Position marks live | Paper Trading → positions | `current_price` changes every few seconds for in-window strikes | |
| 7.2 | TP/SL evaluated on ticks | `grep "PAPER-FAST\] cache refreshed" logs/trading.log \| tail -1` | token map non-empty while a position is open | |
| 7.3 | Exit price honest | `q "select id,exit_reason,exit_price,target_price,stoploss,pnl_pct from paper_orders where status='complete' order by id desc limit 10"` | `TARGET_HIT` → exit ≈ target; `NEAR_TP_CAPTURE` → exit = observed LTP | |
| 7.4 | No fabricated 0-P&L flatten | `grep "POSITION UNMONITORED" logs/trading.log` | absent; if present the position is flagged, not closed | |
| 7.5 | Missing price shows unknown | Paper Order Book | `LTP N/A` row shows P&L `—`, **not** `₹0 / 0.00 %` | |
| 7.6 | EOD/expiry closes work | after 14:30 / 15:20 | `EXPIRY_DAY_AUTO_CLOSE` / `EOD_SQUARE_OFF` present | |
| 7.7 | Expiry-day gates | Signal Diagnostic | lot reduction + `expiry_day_min_score` visible if configured | |
| 7.8 | Fill gate reasons | `curl -s localhost:5001/api/health \| python3 -c "import json,sys;print(json.load(sys.stdin)['fetch_metrics']['fill_refusals'])"` | `{}` or only rare `implausible_ws` / `source_disagreement`; `no_price` = 0 during session | |

---

## 8. Transparency / staleness UI

| # | Check | Where | Expected | Pass/Fail |
|---|---|---|---|---|
| 8.1 | Age ticks | any analytics page header | `Data as of HH:MM:SS (Ns ago)` increments every second | |
| 8.2 | Age is not +330 min | same | age < 180 s during the session | |
| 8.3 | Chain state shown | Option Chain header | `Near Month (LIVE)`, not a hardcoded "Live" | |
| 8.4 | Frozen chain is visible | (if it happens) | banner `Chain state: FROZEN` + `previous cycle` marker in amber | |
| 8.5 | STREAMING is real | header badge | `STREAMING` only while ticks arrive; `DELAYED` if the feed pauses >15 s | |
| 8.6 | Diagnostic panels | Paper Trading panel | always render (warning row if the endpoint fails) | |
| 8.7 | Watchlist header | Watchlist page | does **not** say "Awaiting first data cycle" forever | |

---

## 9. Candles / indicators (the `check_optimized_gaps` fix)

| # | Check | Command | Expected | Pass/Fail |
|---|---|---|---|---|
| 9.1 | Gaps detected correctly | `python -c "from src.database.db_manager import get_db_manager as g;db=g();print(len(db.check_optimized_gaps(1,30)))"` | small (only genuine missing bars), **not** ~2 000 | |
| 9.2 | No 30-day refetch on restart | `grep "Syncing .* potential gaps" logs/trading.log \| tail -2` | absent or a small number, not `2250` | |
| 9.3 | Historical breaker stays closed | health `circuit_breakers` | `historical_data: CLOSED` through the day | |
| 9.4 | Today's bars written | `q "select count(*), max(time) from intraday_candles_5m where ticker_id=1 and time::date = (now() at time zone 'Asia/Kolkata')::date"` | count grows; max(time) within ~5 min | |
| 9.5 | Indicators update | Technical Signals page | values change intraday | |

---

## 10. Ops / health at close

| # | Check | Command | Expected | Pass/Fail |
|---|---|---|---|---|
| 10.1 | Still the same process | `systemctl show options-trading -p NRestarts -p ActiveEnterTimestamp` | `NRestarts=0`, started before open | |
| 10.2 | No WORKER TIMEOUT | `grep -E "WORKER TIMEOUT\|SIGKILL" logs/gunicorn.error.log \| tail -3` | nothing from today | |
| 10.3 | Error budget | `grep -c '"level": "ERROR"' logs/trading.log` | only known AngelOne rate-limit lines | |
| 10.4 | Retention ran/will run | health job `cleanup_history.next_run` | 03:15 next day | |
| 10.5 | DB history bounded | `q "select count(*) from strike_oi_history"` | grows as expected, no runaway | |
| 10.6 | Frontend bundle | `curl -s https://leveragequant.tech/ \| grep assets/index` | matches the deployed build | |
| 10.7 | Test suite still green | `python -m pytest tests/backend/ -q` (off-hours) | `1222 passed, 5 failed` (known) | |

---

## 11. Rollback (only if a P0 fails)

```bash
cd /opt/options
git checkout main
# restore the previous frontend if the UI is implicated
rm -rf frontend/dist && mv frontend/dist.bak-1793633258 frontend/dist
sudo systemctl restart options-trading
curl -s -o /dev/null -w '%{http_code}\n' localhost:5001/api/health
```

Rollback restores the exact code that served the site before 2026-11-02 21:00 IST.
No database migration was applied by this branch, so there is nothing to undo in the DB.

---

## 12. What "pass" means overall

The branch is mergeable to `main` only when **all** of the following hold for one full
session:

1. `Invalid Token` = 0, chain state `LIVE` (never an unexplained all-day `UNKNOWN`/`FROZEN`).
2. Zero orders that close in < 5 s with a P&L that cannot be explained by the observed price.
3. GEX/OI show exactly ATM ±7 and the window moves with NIFTY.
4. TP/SL exit prices are the stated price (target/SL) or the observed price (`NEAR_TP_CAPTURE`), never a fabricated number.
5. No `WORKER TIMEOUT`/`SIGKILL`; `NRestarts=0`.
6. UI ages are < 180 s during the session and no page claims "live" while frozen.
7. **Fetch performance targets met** (`fetch_metrics`): `greeks_fetch_ms < 2 000`,
   `tick_ms_per_tick_p99 < 5`, `queue_drops = 0`, `rest_calls_per_min < 10`,
   `fill_ltp_age_p99 < 5 s`, whole chain reported streaming, 15 strikes at mode 3.

Any item that fails gets fixed on the branch, re-deployed, and this checklist re-run from §1.
