# Live market issues — 2026-11-03 (market open, NIFTY expiry day)

Diagnosis performed on the live AWS box (`/opt/options`, branch
`fix/chain-freshness-integrity` @ `d8f914c`, gunicorn restarted 02:57 UTC / 08:27 IST).

**Reported symptom:** Model State showed `23300CE @ ₹98.0`, `Priced against spot
23516.8 (WS_SPOT)`, TP/SL built from ₹98, and the values did not update.

**What the server actually had at 09:23 IST**

| Source | Value |
|---|---|
| `/api/signals` (live) | `23550 CE @ ₹75.60`, spot **23587.35** (`WS_SPOT`), `last_cycle_at 09:23:00`, score 100, ADX 71.1 |
| `greeks_cache` | `03NOV2026`, 136 contracts, `last_close 23587.30`, cached 09:21:34 |
| `strike_oi_history` | 23350 CE: **₹172.50 @ 09:15:35**, ₹208.75 @ 09:18:32, ₹226.35 @ 09:21:34 |
| `signal_archive` | 09:15:12 → **23300 CE @ ₹98.05**; 09:21:40 → 23600 CE; 09:21:50 → 23550 CE |
| `fetch_metrics` | 77 915 ticks (60 202 option), 23.9 t/s, queue 0, `greeks_fetch_ms 338`, `rest_calls_per_min 0.42`, refusals `{stale_single_source: 2}` |
| `Invalid Token` today | **0** |

So the pipeline is live and correct **now**; the stale screen is a real defect that
produced one wrong signal in the first minute after open.

---

## I1 — Signal generated from the overnight chain (root cause of the bad 23300CE price)

At 09:15:12 the signal cycle ran **before** the first successful greeks fetch (09:15:30).
`sc.greeks_chain` was the chain restored from `greeks_cache` at startup — yesterday's
LTPs — while `current_spot_ws` was the live 23516.8. Result: a "DIRECTIONAL BUY_CE
23300CE @ ₹98.05" computed by mixing a live index with overnight premiums.

Evidence: 23350 CE was ₹172.50 at 09:15:35, so 23300 CE (further ITM) could not
legitimately be ₹98.

Why the existing guards did not catch it:

* The paper engine's expiry gate allowed it (same expiry, 03NOV2026).
* The paper engine's staleness gate **did** block the fill (`stale_single_source: 2`)
  — the trade was never placed — but nothing blocked the *signal/UI*.
* `signal_generator`'s stale-premium guard keys on `ltp_age_secs`, which is absent on a
  DB-restored chain → the guard could not fire.
* `_process_cycle_for_symbol` never consults `chain_state` / `chain_age_secs`.

**Fix:** a chain guard at the top of `_process_cycle_for_symbol` — during market hours a
cycle is skipped (no ranking, no archive, no dispatch) unless the chain is
`LIVE`/`DEGRADED` **and** its age ≤ 300 s. Combined with the load-time stamping (I4) and
the ranking filter (I3/I4), a stale chain can no longer produce an actionable signal.

---

## I2 — A preserved `latest_signal` keeps old strikes/premiums on screen

`signal_engine` intentionally preserves `latest_signal` between cycles ("FIX #3 signal
persistence") and replaces it only when the signal label changes, is actionable, or the
previous one is >5 min old. When the generator is suppressed (stabilization/E2 gates,
or the new cycle is `NO_SIGNAL`), the UI keeps showing the **previous strike, premium,
TP and invalidity** with a fresh `last_cycle_at` — so the panel looks live while the
numbers are minutes old. That is exactly what happened between 09:15:12 and ~09:21:40.

**Fix:** expose the signal's own age and the chain state on `/api/signals`
(`signal_age_secs`, `chain_state`, `chain_age_secs`) and render a warning in Model State
when the signal is preserved (>120 s) or the chain is not live. The preserved data is not
deleted (an actionable signal must survive a slow cycle), but it can no longer be
mistaken for a current price.

Related: `_consecutive_no_signal` is a single engine-level counter shared by NIFTY and
BANKNIFTY cycles, so one symbol's `BUY_CE` resets the other's NO_SIGNAL count and
preservation can last longer than the intended 2 cycles. Made per-symbol (I6).

---

## I3 — Carry-forward treated an unknown age as fresh

`_carry_forward_missing()` carries a previous premium when `age is None` (no `batch_ts`
and no `websocket_ts` on the old entry). A DB-restored entry has neither, so an
overnight price could be carried into the new chain labelled `CARRY_FORWARD` with
`ltp_age_secs = None` — which then bypassed the generator's `>300 s` stale filter.

**Fix:** when the age is unknown, fall back to the previous chain's own age
(`chain_fetched_at`); only carry if that is ≤ 600 s, otherwise mark `MISSING`.

---

## I4 — DB-restored chain carries no source/age metadata

`_load_persisted_greeks()` restores `greeks_chain` but each entry has only `ltp` (and a
JSON-serialised `websocket_ts` from the previous session). Nothing records that the value
came from disk or how old it is.

**Fix:** on load, stamp every entry with `ltp_source="DB"`, `ltp_age_secs=<age from
cached_at>` and `batch_ts=cached_at`.

---

## I5 — Live websocket ticks did not update the price's source/age label

`_on_tick` writes `ltp`, `websocket_ts`, `oi`, `bid`, `ask` but leaves `ltp_source` /
`ltp_age_secs` from the last REST injection. The API therefore reported
`ltp_source: BATCH, ltp_age_secs: 0` for a contract that was actually ticking.

**Fix:** set `ltp_source="WS"`, `ltp_age_secs=0` on every tick.

---

## I6 — `_consecutive_no_signal` shared across symbols

`SignalEngine._consecutive_no_signal` counts NO_SIGNAL cycles for whichever symbol ran
last. With NIFTY and BANKNIFTY alternating, the counter is reset by the other symbol, so
"2 consecutive NO_SIGNAL cycles" can take much longer than 20 s (and preservation lasts
correspondingly). Made a per-symbol dict.

---

## I7 — `fetch_metrics.tick_ms_per_tick_p99` was smaller than p50

The percentile helper indexed an unsorted sample list (`p50=0.081 ms, p99=0.039 ms`).
Cosmetic only, but it makes the metric untrustworthy.

**Fix:** sort samples before selecting the percentile.

---

## I8 — `signal_archive.timestamp` written naive into a TIMESTAMPTZ column

`insert_signal_archive` passes `pd.Timestamp.now()` (naive host time = UTC) into
`TIMESTAMPTZ`. With the app pool pinned to `Asia/Kolkata`, Postgres interprets it as IST
and stores an instant 5 h 30 m earlier — archive rows appear "in the future/at the wrong
time" when queried against `now()`. (Existing rows are affected; only new writes are
fixed.)

**Fix:** stamp the archive with an IST-aware timestamp (`datetime.now(IST)`), matching
the column type.

---

## I9 — Option chain is asymmetric for the near expiry (broker window)

Current `03NOV2026` chain: **CE 48 contracts (23350–25700)**, **PE 88 contracts
(20050–25000)** — 136 total, not 2×strikes. Deep-ITM calls below 23350 are not returned
by AngelOne's `optionGreek` endpoint for this expiry. Not our parsing bug, but it means:

* CE signals can only ever select strikes ≥ 23350 on this expiry.
* Chain size changes during the day (129 → 135 → 148 contracts at different fetches).

**Action:** log CE/PE counts and ranges on every chain fetch (diagnostic), and treat the
window as broker-defined. No behaviour change.

---

## I10 — Model State did not show the signal's age

The panel shows `Priced against spot …` (added 2026-11-03) but not how old the signal
itself is, so a preserved signal looked current.

**Fix:** show `signal as of HH:MM:SS (Ns)` in the same line, amber when >120 s.

---

## I11 — Every `signal_engine` log line was missing from `logs/trading.log`

`app_factory._setup_logging()` installs `_NoEngineFilter` (drops records named
`signal_engine*`) on every `logging.StreamHandler` on root — but `FileHandler` and
`RotatingFileHandler` **are** `StreamHandler` subclasses, so the filter was installed on
the `logs/trading.log` writer too. Result: the entire engine trail (`[CHAIN-GUARD]`,
`option feed: … contracts streaming`, `[CHAIN-WINDOW]`, `[CACHE-SNAP]`, signal-cycle
warnings) never reached the production log. The live diagnosis had to be reconstructed
from the DB because of this.

**Fix:** filter application moved to `_apply_engine_log_filter()`, which skips any
`FileHandler`. Verified live: 18 296 `signal_engine` records and
`[NIFTY] option feed: 132/132 contracts streaming (+132/-0/-0) — 15 strikes at mode 3,
spot 23613.5` now appear.

---

## I12 — Every engine record was written to the log file twice

`src/utils/logger.py` attaches the shared `trading.log` handler to **root** *and*
directly to the named logger. With `propagate=True`, each record is emitted once by the
logger's own handler and again through root — every engine line appeared exactly twice,
doubling I/O and halving log retention.

**Fix:** the direct attach now happens only when `logger.propagate` is `False`.
(`addHandler` de-duplicates within one logger, which is why the duplication was invisible
in code review.)

---

## I13 — Per-tick trace logs rotated the log every ~2 minutes

Whole-chain streaming produces ~130 ticks/s; the `[WB-TICK]`, `[BACKEND_RECV]`,
`[WB-INDEX]`, `[WEBSOCKET→CHAIN]` DEBUG lines (3 per tick at entry, plus one per price
change) generated **10 MB every ~2 minutes**. With `backup_count=14` that is a ~30-minute
history — the 09:15 evidence was gone before it could be read.

**Fix:** those per-tick traces are now behind `WS_TRACE=1` (module-level
`_WS_TRACE`). Everything diagnostic (`[CHAIN-WINDOW]`, `option feed:`, `[CHAIN-GUARD]`,
`[GREEKS]`, `[PAPER]`, signal cycle) stays at INFO and is always written.

---

## I14 — The 5m candle pipeline was starved by a 15 s circuit-breaker loop

**Symptom:** the chart's candlesticks disappeared. `intraday_candles_5m` for
2026-11-03 held only **4 bars per symbol (09:15–09:30)** while the clock was at 09:45.

**Root cause:** `circuit_breaker.py` defined `index_historical_data_cb` **twice** — the
second definition (`reset_timeout=15`) silently replaced the first (120 s). Every 15 s the
breaker half-opened, called AngelOne, got `Access denied because of exceeding access rate`,
and re-opened. Compounding it:

* `historical_fetcher` set a **20 s** cooldown on a rate limit — shorter than the broker's
  window, so the next probe always failed.
* `_fetch_index_data` called `get_historical_data(..., skip_cooldown=True)`, bypassing the
  cooldown entirely.
* `_sync_single_option` (the option SMC builder) uses the same endpoint, so
  `sc.options_smc` was also empty — the option premium chart had no candles either.

**Fix:** one breaker definition, `reset_timeout=120`; rate-limit cooldown 120 s;
`skip_cooldown` only on a cold start (no candles yet); the "breaker is open" warning is
throttled to one line per minute (callers retry several times a second).

Verified live: all six breakers **CLOSED**, `status: ok`, and a successful
`fetch_historical_all` in 14 s.

---

## I15 — Tick-built candles never reached the database

`intraday_candles_5m` was written **only** by the REST candle merge inside
`_fetch_index_data`. Whenever that path was unavailable (I14), the bars accumulated in
`sc.ohlc` from websocket ticks never reached the DB — so any restart or page reload
rebootstrapped the chart from a DB that stopped at 09:30, and the session's candles
appeared to vanish.

**Fix:** new `DataWorker._persist_live_candles()` job (60 s, market hours) upserts the
closed 5m index bars from `sc.ohlc` via the existing `insert_optimized_candles`
(`ON CONFLICT DO UPDATE`). It is independent of the REST historical endpoint.

Verified live: `[LIVE-CANDLE-PERSIST] NIFTY: upserted 5 closed bars (last 09:50:00)` every
minute, and the DB now grows past 09:30 (8 bars and rising).

---

## I16 — The chart kept a stale zoom after a history bootstrap

If the store held only a few live bars and then received the full history, `OptionsChart`
kept its previous fit flag and rendered the new candles off-screen — visually identical to
"the candles were dropped".

**Fix:** `OptionsChart` re-fits when the candle count jumps more than 3× and logs
`[CHART-REFIT]`; it also warns `[CHART-DROP]` if rows fail to format.

---

## I17 — Chain premiums were tick-live on the server but polled by the browser

LTP was already streaming for 138/148 contracts (age 0 s, 158 ticks/s), but the browser
received option prices only through the 3.8 s `/api/option_chain` poll — and each
`/api/signals` poll carried **676 KB**.

**Fix:** the existing SSE stream now carries a compact chain delta:

```
chain: [[token, ltp, oi], …]     # whole chain on the first frame, then only movers
```

* `providers.build_chain_delta()` diffs (ltp, oi) per token.
* Throttled to 0.4 s (2.5 Hz). The diff signature advances **only when the frame is
  actually sent**, so a suppressed push can never swallow deltas.
* Frontend `createPriceStream(..., onChain)` → `marketStore.patchGreeksLtp()`, which
  patches chain rows in place (`ltp_source: WS`, age 0) and returns the previous array
  untouched when nothing changed, so quiet cycles cost no re-render.

**Measured** (pseudo-test at 150 ticks/s, 148 contracts, 10 s): bootstrap 3.6 KB,
2.5 frames/s, ~44 entries/frame, **2.7 KB/s**, 0.35 ms CPU/s — vs ~178 KB/s of polling.

**Verified live:** 9 chain frames in 6 s carrying 139 distinct tokens at 0.75 KB/s;
LTPs moved between samples (e.g. token 54062 ₹80.55 → ₹78.65).

---

## I18 — Five 5m candles per symbol were flat at yesterday's close

`intraday_candles_5m` held **10:00–10:25 IST at NIFTY 23,440.8 / BANKNIFTY 55,002.2**
— exactly the 2026-11-02 closes — while the live spot was 23,629 / 55,496 and the
tick-built bars in memory were correct (`[CANDLE-NEW-BAR] 10:00 open=23632.55`). One
outlier bar then poisoned `[TODAY_RANGE] low=23440.8`, the intraday vol bands and the
chart.

Three defects fed it:

1. An index tick carrying an **option premium** (BANKNIFTY bar opened at `844.65`) — a
   raw tick with no reference falls through the legacy "> 500 ⇒ paise" heuristic.
2. The exchange candle REST frame was merged/inserted even when it was **not today's
   session** (AngelOne answers `AB1012` when its clock lags and `historical_fetcher`
   then retreats a day). Live: `dropped 18 REST bars that disagreed >0.5%`.
3. `_persist_live_candles` only re-asserted the last 6 bars, so a bad row survived.

**Fixes:** index ticks >3 % away from spot are rejected and counted in
`fetch_metrics.rejected_ticks`; the REST frame may only contribute **today's** bars while
the market is open, and may never overwrite a live bar whose close disagrees by >0.5 %;
the persist job now re-asserts **every tick-built bar of the session** each minute, which
self-healed today's rows (no flat/outlier bars remain).

---

## I19 — Chart showed only the last few bars

The time scale was fitted once when a handful of bars existed and never re-fitted, so
after the full history arrived the same `barSpacing` showed only the last ~4 candles. The
history payload was also 9 200 bars / **1.18 MB every 60 s**.

**Fixes:** the chart re-fits whenever the candle count changes materially; the endpoint
takes `?days=` and defaults to **20 sessions** → 980 rows / 127 KB / 125 ms.

---

## I20 — Low-strike CE columns were blank

AngelOne's `optionGreek` response is asymmetric for the near expiry (03NOV2026: **48 CE
from 23350 up**, 94 PE from 20050 up), so every CE column below that window rendered as
`—`.

**Fix:** `_backfill_missing_contracts()` adds the broker-omitted near-ATM contracts from
the scrip master (real tokens only, chain ≥ 20 contracts, ±15 strikes) and the batch quote
prices them. Greeks stay empty for those rows — honest `—` rather than a hidden row.
Verified live: `[CHAIN-FILL] NIFTY: added 9 broker-omitted contracts`, chain 161
contracts, lowest CE 22100, and `23500 CE = ₹159.50 / OI 6.93 M` now visible.

---

## I21 — Option Chain premiums stepped every ~20 s

The reported "premiums are ~20 s delayed" was the **analytics Option Chain page**.
`ChainAnalyticsSection` reads its own store (`analyticsStore.chainAnalytics`) and polls
`/api/analytics/chain-analytics/<symbol>` on a **20 000 ms** interval — confirmed in the
access log: one request every exactly 20 s. The SSE chain push (I17) only patched
`marketStore.greeks`, so this table never moved between polls.

**Fix:** `compute_chain_analytics` rows now carry the contract `token`;
`analyticsStore.patchChainLtp()` applies the SSE `[token, ltp, oi]` deltas to the table
(recomputing `time_value` against the row's intrinsic value); `App.jsx` feeds both stores
from the same SSE frame; the analytics poll drops 20 s → **5 s**, which now only refreshes
the derived fields (Greeks / IV / moneyness).

**Verified live:** 152 of 152 analysable table rows share their token with the SSE delta
stream (100 %), and the stream carries ~2.2 chain frames/s → premiums land in the table at
~0.45 s cadence instead of 20 s.

---

## I22/I23 — ATM moved but ITM/OTM were frozen

**Symptom:** premiums near the money updated every second; every other strike sat still.

**Measured:** `websocket_ts` advanced for only **6 of 167** NIFTY contracts in 15 s, while
**176 of 198** BANKNIFTY contracts were ticking. Two separate defects:

1. **I22 — strikes outside ATM ±7 were on Quote (mode 2).** Quote is only pushed when the
   contract actually trades, so illiquid ITM/OTM rows update every 30 s or slower.
   The nearest 85 tokens per symbol are now **SnapQuote (mode 3)** — a per-second
   snapshot regardless of trades (`SNAP_TOKENS_PER_SYMBOL` overrides the budget).

2. **I23 — the subscription bookkeeping was global across symbols.** `_option_tokens` and
   `_option_modes` were single engine-wide containers, so when BANKNIFTY synced it saw
   every NIFTY token as "not wanted" and unsubscribed the lot
   (`[BANKNIFTY] option feed: 198/198 (+198/-157)`). NIFTY was left with only the ATM
   contracts that `_refresh_focused_token` re-subscribes — precisely the reported symptom.
   Both are now **per-symbol dicts**.

**Verified live after deploy:**

```
[NIFTY]     option feed: 158/158 streaming — 85/158 at mode 3
[BANKNIFTY] option feed: 198/198 streaming — 85/198 at mode 3
NIFTY      168 contracts → 158 ticked in 15 s (was 6), 49 LTP changes
BANKNIFTY  198 contracts → 144 ticked in 15 s
SSE        15 chain frames / 6 s carrying 158 distinct tokens
fetch_metrics.option_tokens_ticking_60s = 333 / 356
```

Also fixed while diagnosing: `subscribe_tokens()` built `correlation_id` from
`int(time.time())` (one-second resolution), so the 50-token chunks of one subscription all
shared an id and the broker honoured only the first.

---

## I25 — Time Decay rows "coming and going"

Once the decay premiums became tick-live (I24), the panel re-ranked on every frame: it sorted
by `decay_pct` — a value the websocket rewrites 2.5×/second — then took the top 5, so rows
swapped places and entries churned.

**A — rank by a stable key.** Selection now uses the server-computed `selling_score`
(premium patches never touch it), tie-broken by strike, so the display order no longer
depends on a live value.

**B — carry the membership.** The shown keys are kept in a ref: a challenger must beat the
weakest incumbent by **6 points** before it displaces it, and a row leaves only when it stops
passing the user's filters. The payload gained `generated_at`, and the header now reads
`Exp … · N strikes · selection HH:MM · premiums live` — the set is a snapshot, the numbers
are live.

The selector is a pure module (`decaySelection.js`) with 6 unit tests: ranking stability, no
reorder when decay changes, the margin, filter-driven drops, and the empty case.

---

## I26 — Chart lost its candles again; stale entry zones with no signal

**1. The chart held only a handful of bars, with visible gaps** (the candles themselves
were correct — the exchange REST and our DB agree, e.g. 12:05 C 23,694.45 → 12:10 O
23,646.75, and `market_data` confirms the spot really did drop 23,697 → 23,659 there).

`mergeIndexOhlc` refuses incoming bars older than the earliest bar it already holds, and
the guard was `existing.length > 1`. When two live SSE candles landed **before** the REST
bootstrap, the entire 980-bar history was discarded — leaving a few candles and gaps (the
time axis is continuous, so missing bars render as holes).

**Fix:** the guard only applies once a real history is held (≥ 100 bars). The window still
cannot creep backwards afterwards (covered by a new test).

**2. Model State rendered Optimal/Chase/Pullback premiums with `signal = NO_SIGNAL`.**
`entry_prices` are deliberately preserved across cycles by the engine, and the panel
rendered them unconditionally. Verified live: `signal NO_SIGNAL`, `top_opportunity None`,
yet `entry_prices.entries.optimal.price = 85.25`.

**Fix:** the zones are gated on `isActiveSignal`, and the empty state now says
*"No active setup — entry zones withheld."*

---

## I27 — Gaps survived a clean payload; withheld rows still listed

**1. The chart kept its holes even though the API was complete.** `OptionsChart` has a fast
path: when the incoming array length equals the last render it only calls
`candle.update(last)`. A history refresh that **backfills a middle bar** (or corrects an
OHLC) keeps the length identical, so those bars never reached the canvas — the server was
right, the chart wasn't listening.

**Fix:** the store now bumps `index_ohlc_rev` on every **batch** merge (single SSE candles
deliberately do not, so the fast path still handles ticks), the panel passes it down, and
the chart forces the full `setData()` path when the revision changes.

**2. The zones were still listed.** `hasEntries` gated the *message* but `entryKeys.map`
rendered the three tiers unconditionally, so "No active setup — entry zones withheld." sat
directly above `OPTIMAL 85.3 / CHASE 86.6 / PULLBACK 84.2`.

**Fix:** the rows are rendered only when `hasEntries`.

**Verified:** payload `999 rows / 39 today / no gaps / last 12:25`; bundle contains both
markers; backend unchanged (no restart needed for data — the frontend was rebuilt and
redeployed).

---

## I28 — SMC optimisation (P1–P5)

**Audit:** `/api/signals` was 648 KB every ~3 s and **55 % of it was SMC that only changes
once per 5m bar**; `latest` carried `index_smc` (253 KB) and `tuesday_decay_projection`
(60 KB) *also* served at the top level / by `/api/status`; `SMCExtractor.extract_all` cost
**764 ms** per 30-day frame; each option token pulled **30 days of candles over REST**,
focused every 60 s — which kept the `historical_data` breaker open and `/api/ready` at 503.

| Phase | Change | Effect |
|---|---|---|
| P1 | Focused refresh 60 s → **one 5m bar**; extraction skipped when the exchange returns the same last bar (marker `smcbar_<token>`); stale-token rotation only once per **15 min** per symbol (it ran every 120 s cycle) | ~760 ms of GIL time per cycle removed; ≈1 REST call/min saved |
| P2 | Refresh window **30 d → 5 d** (30 d only on a token's first load) | extraction ~760 → ~200 ms |
| P3 | `latest` no longer duplicates `index_smc` / `tuesday_decay_projection`; `index_smc` + `global_smc` sent **only when their etag changes** | 648 KB → **21 KB** steady |
| P4 | `smc_computes`, `smc_cache_hits`, `smc_cache_hit_pct`, `smc_compute_ms_avg/_max`, `rest_calls["smc"]` on `/api/health` | the pipeline is observable |
| P5 | First tick seeds `options_ohlc[token]`, so options build their own 5m bars; `_sync_single_option` falls back to them when REST returns empty | SMC keeps producing under rate limits |

**Measured after deploy:**

```
/api/signals   cold 290 KB / 653 ms   →   steady 21 KB / 20 ms   (smc_unchanged: true)
REST total     8 calls / 180 s = 2.67/min   (smc ≈ 0.67/min)
SMC extraction 216–234 ms (5-day refresh window; was 764 ms on 30 days)
steady poll    67 KB with smc_unchanged (options_smc carries the focused OHLC)
breakers       none open     /api/ready 200 (was 503 most of the session)
ticks          287/s, 368 contracts ticking, queue 0
```

---

## I29 — Model State still showed a preserved thesis with no signal

The entry zones were withheld (I26), but the panel still rendered **Premium Track
76.4 / 79.2 (+3.6 %), Invalidity ₹89.2 @ 23 858 and Target Tiers T1/T2/T3** on a
`HOLD · --` model.

Cause: the engine deliberately preserves `exit_strategy` across cycles, so the payload still
carried `exit_strategy.status = "ACTIVE"`, `entry_price = 76.4` and 3 targets while
`latest.signal = "NO_SIGNAL"`. The panel's only guard was `es.status === 'NO_TRADE'`, which
the preserved block does not set.

**Fix:** the same `isActiveSignal` rule used for the entry zones now gates everything
price-bearing — `currentPremium`, `targets`, `fvgs`, the Thesis block and the `entry …`
part of the provenance line. A non-active model shows *"No active trade — market in
observation state"* and `--`.

Live confirmation of the condition: `signal: NO_SIGNAL`, `top_opportunity: True`,
`exit_strategy.status: ACTIVE`, `entry_price: 76.4`, `targets: 3` — all now suppressed in
the UI.

---

## What is *not* broken (verified live)

| Check | Result |
|---|---|
| Whole-chain websocket feed | 60 202 option ticks, 23.9 t/s, queue 0, drops 0 |
| Chain fetch speed | `greeks_fetch_ms = 338` (was 11 600) |
| REST budget | 0.42 calls/min |
| `Invalid Token` | 0 |
| Chain state / expiry | `LIVE`, `03NOV2026` |
| Fill gate | blocked the stale 09:15 fill (`stale_single_source`) — no bad trade |
| Spot | ticking (23 585.8 at 09:21:34) |
| GEX/OI band | 15 strikes, mode 3, OI moving (4.0M → 4.3M on 23350 CE) |

## Fix plan (this session)

1. I1 guard + I3/I4 stamping + I5 labels + I6 per-symbol counter + I7 sort + I8 aware timestamp + I9 diagnostic + I2/I10 API+UI age.
2. Tests for each; `tests/backend/` must stay at the same 5 pre-existing failures.
3. Deploy on the branch (pull + restart), re-verify with the live checks above.

---

## Verification after deployment (branch `fix/chain-freshness-integrity` @ `a67eeda`)

| Check | Result |
|---|---|
| Service | active, `NRestarts=0`, 16 jobs, `/api/health` 200, `/api/ready` 200 |
| Engine logs in `trading.log` | **18 296** `signal_engine` records (was 0) — I11 fixed |
| Duplicate records | none — I12 fixed |
| Log growth | **544 KB / 120 s** (was ~10 MB / 120 s) — ~8.5 h retention (was ~30 min) |
| `[CHAIN-WINDOW] NIFTY` | `CE 48 (23350–25700) | PE 94 (20050–25200)` — confirms the asymmetry (I9) |
| `option feed` NIFTY | `132/132 contracts streaming (+132/-0/-0) — 15 strikes at mode 3, spot 23613.5` |
| `option feed` BANKNIFTY | `177/177 contracts streaming — 15 strikes at mode 3, spot 55421.8` |
| `/api/signals` freshness | `signal_age_secs 9.0`, `chain_state LIVE`, `chain_age_secs 157.6` |
| Live signal | `BUY_CE`, score 100, `top_opportunity 23600 CE @ 68.5`, **`ltp_source WS`, `ltp_age_secs 0`** |
| Provenance | `spot 23615.65 (WS_SPOT)`, `entry_price 68.5 (WS)`, age 0 — I2/I5 fixed |
| Chain fetch cadence | `greeks_cache` 04:10:01 → 04:13:02 (180 s) — healthy |
| Fill gate | `{stale_single_source: 1}`, no bad fills; Gate 7 blocks entries before 10:15 |
| Queue / drops | 0 / 0, `p99 0.82 ms` |
| `Invalid Token` | 0 |
| Breakers | `historical_data` + `index_historical_data` OPEN — AngelOne historical rate limit at startup (pre-existing, self-closes; unrelated to chain freshness) |

**Still to confirm after 10:15 IST** (Gate 7 opens entries at 10:15): the first ALGO
fills of the day must price at the live premium (`fill_price` within 2 % of the WS/chain
value), with `fill_refusals` empty or only `implausible_ws`.

## Follow-ups (not fixed here)

* `flask_backend`'s per-SSE-push DEBUG lines (`SSE pushing …`) are now the largest
  remaining log contributor (~13 lines/s). Gate them the same way if retention becomes a
  problem again.
* `greeks_fetch_ms` occasionally peaks above the 2 000 ms target (2 607 ms observed)
  because the metric also covers the BANKNIFTY chain; the NIFTY fetch was 949 ms.



