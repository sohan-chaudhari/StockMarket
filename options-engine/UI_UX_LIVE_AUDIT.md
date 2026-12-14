# Live-site UI/UX audit — leveragequant.tech

**Date:** 2026-10-30 · **Method:** real headless Chromium against the deployed site with a real session (not mocks, not route stubs)
**Coverage:** 78 page-captures — 31 routes × desktop 1440 / tablet 1024, 16 routes × mobile 390 — plus 7 hero shots at 2× and three targeted probes
**Screenshots:** kept **outside the repo** (they contain real account data) at `%TEMP%\opencode\audit-live\`

This is a *visual and structural* audit of what a user actually sees, to sit alongside
`UI_UX_FINAL_AUDIT_REPORT.md` (which audited the code). Everything below is reproduced
against the live deployment, with the measurement quoted.

---

## Verdict

The design system itself is sound — exactly **two font families** (Inter 179 elements,
Space Grotesk 162), real tokens, zero `NaN`/`undefined`/`null` leakage anywhere, and only
**one** stray 401 across 78 navigations (auth is solid). The GEX, Volatility Regime and
Flow pages look genuinely institutional.

The problems are concentrated in three places: **the global header at narrow widths**,
**the option chain on mobile**, and **empty/pre-market states**. One live endpoint is
outright broken.

| | count |
|---|---|
| Severity 1 (breaks use) | 3 |
| Severity 2 (clearly wrong, visible) | 5 |
| Severity 3 (polish / consistency) | 10 |

---

## S1 — Every mobile page is 189px wider than the screen

**Evidence.** All 16 mobile routes report `scrollWidth 579` against `clientWidth 390`
— identical 189px on every single page, so it is one shared cause, not page content.

The culprit is the global header's right cluster, which ends at exactly the page width:

```
div   {text: "STREAMINGMarket Closedtaksh.pdeu@gmail.c"}  right = 579  width = 273
button{text: "taksh.pdeu@gmail.com"}                      right = 579  width = 136
```

**Impact.** On a 390px phone the whole product needs horizontal panning, on every page.
In the chain capture the account pill is half off-screen — the menu that holds *Redeem
Code / Logout / Delete Account* is effectively unreachable on mobile.

**Cause.** `.global-header` lays out three clusters in one non-wrapping flex row with
fixed gaps and no `min-width: 0` on the children, so the row's min-content width (579px)
becomes the document width.

**Fix.** At ≤640px: let the row wrap (or drop the `EXP · IV` cluster and the
`Market Closed` text into the context bar directly below, where that data is already
rendered), give each cluster `min-width: 0`, and keep the account button pinned.

---

## S2 — Nav dropdowns were clipped into the 32px strip *(reported by you — FIXED)*

**Evidence (before).** `.nav-strip-groups` computed `overflowX: auto` **and
`overflowY: auto`**; the group menu measured rect `top 144 → bottom 218` but
`elementFromPoint` at its centre returned the `<header>` — the panel was never painted.
The strip's own `scrollHeight 114` vs `clientHeight 32` let it scroll vertically, which is
exactly the "it comes in the scrolling of the header" symptom.

**Cause.** `overflowX: 'auto'` — my own RS-01 fix for the 900–1080px squeeze. Per spec,
setting one axis to `auto` forces the other to compute to `auto` as well, turning the
strip into a clip box. The dropdowns are `position: absolute; top: 100%` children of it.

**Fix (shipped).** `overflowX` removed, `flexWrap: 'wrap'` added — same no-sideways-scroll
guarantee, no clipping. Verified at runtime on the live page: menu `paintedAtCentre`
`false → true`, page overflow stays 0 at 1440. Guard test added
(`uiFoundations.test.js` → *"the nav strip is not a scroll container"*), which fails on the
old markup.

---

## S3 — `GET /api/paper/signal-diagnostic` returns 500 on the live server

**Evidence.** Captured 3× at `500 {"error":"Failed to fetch signal diagnostic"}` — once per
viewport. The panel is built to fail silently, so users see nothing rather than an error:
the whole Signal Diagnostics feature is simply dead.

**Likely cause.** The handler is a single `try/except` around reads of
`engine._last_result`. A service restart empties that in-memory dict until the first
signal cycle repopulates it — so the endpoint 500s from restart until the first cycle.
The traceback is in `journalctl -u options-trading` (`Error in GET /api/paper/signal-diagnostic`).

**Fix.** Guard for an empty/absent `_last_result` and return a well-formed
`{"status":"NO_DATA"}` payload instead of raising. Verify once during market hours.

---

## S4 — Mobile option chain is not readable as a chain

**Evidence.** The table is **1342px wide** at desktop into a contained
`overflowX: auto` panel (correct there). At 390px the strike column and the entire PUTS
half fall outside the viewport, and there is no visual affordance that anything is missing.

**Impact.** The chain's whole point is the mirrored CE↔PE read around the strike. On a phone
you see the left third of the CALLS side and nothing else.

**Fix.** Either a sticky Strike column with independently scrollable CALLS/PUTS halves, or
a mobile-specific row layout (per-strike card: strike in the middle, CE left, PE right).
This is the one finding that needs design, not a patch.

---

## S5 — Auth pages carry no brand, and the primary colour contradicts the system

**Evidence.**
* `Login` CTA is blue `#4A7FB3` (the design-system accent — correct).
* `Signup` CTA is **teal/green** — a different primary for the same action, one click apart.
* No LEVERAGE lockup on any auth page, even though `Leverage_Horizontal_White.svg` is
  already in the same bundle (`dist/assets/`). It only mounts in `GlobalMarketHeader`,
  which auth routes bypass.
* No Terms/Privacy link on signup (compliance gap for an account-creating flow).
* The signup CTA is disabled until the password rules pass, but still *looks* enabled.
* Password rules are 11px, ✕-glyphed, on 17px rows — the densest thing on the page.

**Fix.** Brand lockup + a supporting panel on the auth shell; one primary colour for both
CTAs; Terms/Privacy; a visibly-disabled CTA with the reason stated.

---

## S6 — Pre-market state reads as a broken product

**Evidence.** Captured at 07:28 IST (pre-market). Home renders **39 em-dashes** and
`No active opportunity`, with no explanation:

```
SWING HIGH --   SWING LOW --   OI SUPPORT --   OI RESIST --   CALL WALL --
PUT WALL --     CALL PRESSURE --  PUT SUPPORT --  OI MIGRATION --  CONCENTRATION --
-- / 100 COHERENCE   OI --  REGIME --  FLOW --  IV --  STRUCTURE --  FUT OI --  BASIS --
```

Mixed messaging too: *"No entry zones computed yet — waiting for a live signal cycle"*
(good copy) sits directly above three more dead `-- --` rows.

**Fix.** One explicit pre-market state for the dashboard — "Market closed · opens 09:15
IST · showing last session's close" — rather than 39 dashes. This is the first screen a
user sees if they log in before the bell.

---

## S7 — Provenance reads "unknown time" wherever it appears

**Evidence.** `Data as of unknown time` (page header) and `Chain as of unknown time`
(panel header) on chain/gex/screener at every width; the screener table adds
`AS OF UNKNOWN TIME` a third time. The `/api/eife` payload I captured carries **no
`provenance` key at all**.

So either the backend isn't emitting provenance for these routes, or `as_of` is null
outside market hours. Either way the user-facing result is a label that says nothing —
worse than omitting it.

**Fix.** Return a real `as_of` (fall back to the last snapshot's `computed_at`), and when
there genuinely is none say "last session close" rather than "unknown". Also render it
**once** per page, not three times.

---

## S8 — Legacy deep links show the raw slug as the page title

**Evidence.** Line 159 of `AnalyticsDashboard.jsx` is `title={current?.label || slug}`,
but `current` is looked up in `SECTIONS`, which holds only the 14 canonical entries. Every
legacy alias therefore renders with `slug` as its H1 — screenshots confirm a page whose
title is literally **`gex`**, another **`dealer-positioning`**, another **`flow`** —
and no group subtitle.

Affected: `gex`, `dex`, `vex`, `charm`, `greeks`, `dealer-positioning`, `key-levels`,
`flow`, `oi-heatmap`, `intraday-charts`, `fii-dii`, `iv-analytics`, `vol-surface`,
`expected-move`, `liquidity`.

The earlier audit passed these as "map to audited components" **without loading them** —
this is what that assumption cost.

**Fix.** Add a `label`/`group` alias map for the legacy slugs (or resolve the canonical
slug and read its label).

---

## S9 — Numbers are left-aligned in the Screener, right-aligned in the Chain

Two tables in the same product, same job, opposite conventions. Right-alignment with
tabular figures is the norm for magnitudes; the Screener's left-aligned LTP/IV/Delta/Theta/
Vega/OI columns make comparison a scanning exercise.

**Fix.** One alignment rule in `DataTable` — numeric columns right, text left.

---

## S10 — Raw enums reach the UI

`LONG_BUILDUP` / `SHORT_BUILDUP` as badge text in the Screener; `HOLD -1SD` in Model State.
These are internal identifiers, not labels.

**Fix.** Map to "Long buildup" / "Short buildup" at the render boundary.

---

## S11 — Polish register

| # | Finding | Evidence |
|---|---|---|
| P1 | **Negative zero** in the chain's OI-change column: `▼ -0%` many rows | screenshot |
| P2 | **13 contrast failures on the chain**, all the `▼ -x%` cells, ratio **4.03:1** vs 4.5 required (12px) | probe2 |
| P3 | **Fragmented type scale**: 10px(79), 10.4px(63), 11px(89), 11.2px(10), 11.36px(18), 12px, 12.48px, 13.6px, 15.2px, 16px — rem drift, not tokens. **143 elements under 11px** on Home alone | metrics |
| P4 | **Three stacked header bars** duplicate spot price, expiry and IV, consuming ~170px of a 900px viewport (19%) before any data | screenshots |
| P5 | Raw keyboard hint text `[ prev. ] next / search ⌘K jump ? shortcuts` rendered at ~10px in the page header — reads as debug output | screenshots |
| P6 | **Placeholder-as-label**: Screener's Advanced filters (`Min IV`, `Max IV`, `Min OI Δ`) lose meaning as soon as you type | screenshot |
| P7 | **20 equal-weight template pills** in Strategy Builder, no grouping or search | screenshot |
| P8 | Strategy Builder's leg-editor column headers (SIDE/TYPE/STRIKE/QTY/PREMIUM) don't line up with their inputs | screenshot |
| P9 | `IV RANK 85` and `IV PERCENTILE 78` shown side by side as peer gauges with no explanation of the difference | screenshot |
| P10 | Copy artifacts: `45 trading day(s)`; Home chart x-axis produces a hybrid tick `11:00 Oct`; four overlapping `MAGNET DOWNSIDE` callouts collide with the price axis | screenshots |

---

## What is working well — worth protecting

* **Two font families, used consistently** (Inter for prose, Space Grotesk for numerics).
* **Zero `NaN` / `undefined` / `null`** rendered across all 78 captures.
* **Auth is solid**: one 401, on the pre-login boot only, across 78 navigations.
* **No page-level overflow at desktop or tablet** on any of the 31 routes.
* **Volatility Regime** is the strongest page: narrative card with an orange accent,
  clear metric hierarchy (12.97% as the largest type), explanatory insight banner.
* **Empty states that do exist are good** — *"No positions — portfolio Greeks will appear
  here once you have paper trades open."*
* Errors are surfaced honestly (`Chain as of …` rather than a fake timestamp).

---

## Fixed in this branch (all of S1–S11 and P1–P10)

| ID | Fix | How it was verified |
|---|---|---|
| S1 | Phone header: `min-width:0` on the clusters, secondary halves (`EXP/IV`, `Market Closed`, change %, account email) dropped at ≤640, brand panel hidden | page overflow **189px → 0** at 390 on every route; account menu still reachable |
| S2 | Nav dropdowns were clipped by `overflowX: 'auto'` → `flexWrap` instead | `elementFromPoint` at menu centre: `<header>` → the menu |
| S3 | `signal-diagnostic` 500: it selected `revenge_cooldown_until` from `paper_trading_accounts`, but that column is on `paper_auto_config` (migration 009) → `UndefinedColumn` → generic 500. Now read from config, plus a naive-timestamp fix and a self-describing error payload | 5 regression tests, incl. a source guard on the query |
| S4 | Phone chain: columns chosen in JS (5 per row), `minWidth:0`, tighter padding, compact OI (L/Cr); expiry chips wrap | 5 cells/row, headers `OI·LTP·Strike·LTP·OI`, panel scroll **55px → 0** |
| S5 | Auth shell: brand panel at ≥900 with the lockup + capability list, inline lockup below, product/legal footer; **17** hardcoded call-teal accents replaced with `--accent-*` steps of the real accent | brand rendered, zero `79,209,197` in auth, CTA sampled as the accent hue |
| S6 | Closed-market notice above the dashboard ("08:23 IST — panels show the last completed data cycle… opens 09:15 IST") | present with a CLOSED status stub, absent when open |
| S7 | `AsOf` says "Awaiting first data cycle" instead of "unknown time"; the chain no longer prints a second copy | 0 "unknown time", ≤1 "as of" on the chain |
| S8 | `SECTION_TITLES` map: 15 legacy deep links get a real title/group instead of the raw slug | `/analytics/gex` H1 = "Gamma Exposure" |
| S9 | Numeric screener columns right-aligned, strike left | 9/10 cells right-aligned, strike left |
| S10 | `LONG_BUILDUP` → "Long buildup" in badges and the filter | no enum identifiers in the body text |
| S11/P1 | `fmtPct` negative zero: `(-0.4).toFixed(0)` = `"-0"`; rounded first, no arrow on a flat change | 0 `-0%` occurrences |
| P2 | Chain change cells: text-only `--instrument-*-text` tokens (fills keep the originals) | worst ratio **4.03 → 6.61** |
| P3 | Type scale snapped to tokens: **31 → 6** distinct sizes on Home | measured in-browser |
| P4 | Context bar no longer reprints spot; tighter padding | ~10px of chrome |
| P5 | Keyboard hints labelled "Keys", dropped below 1200px | — |
| P6 | Screener filters have real labels instead of placeholder-only | 6 labels found |
| P7 | Template wall gets a name/description filter | filter present |
| P8 | Leg editor: header and rows share one grid template | identical `gridTemplateColumns` |
| P9 | IV Rank vs IV Percentile each explain themselves | both captions present |
| P10 | `45 day(s)` → pluralised; chart x-axis handles all 5 tick types (no more `11:00 Oct`); magnet labels capped to one per side | — |

### Verification

`frontend/scripts/verify_fixes.mjs` renders the real components against the Vite
dev server with the synthetic fixtures, and asserts each fix with its measurement:

```
26/26 checks passed
```

Full suites on this branch:

```
frontend   171 passed, 1 failed (pre-existing signalStore.mergeIndexOhlc)
backend    1085 passed, 5 failed (pre-existing exit_builder dead code), 1 skipped
build      clean, single bundle warning (pre-existing)
```

## Still open — genuinely needs you

1. **Real Terms / Privacy documents.** The auth footer states the product and legal
   posture but does not link to documents that do not exist. Add the pages and the
   anchors once the text exists; a dead legal link is worse than an honest line.
2. **S9 could not be reproduced from code.** `DataTable` already defaulted to
   `textAlign: right`, yet the deployed screener rendered left-aligned numbers — so
   something differs between the deployed bundle and this source. The current build
   is verified right-aligned; if the server still shows left after deploying, that
   points at a stale `dist/`.
3. **P4 is a 10px win, not a redesign.** The three stacked bars still cost ~160px of
   a 900px viewport. Properly fixing it means merging the context bar into the top
   bar or collapsing it on scroll — a layout decision, not a patch.
4. **Mobile trade-off made deliberately.** The phone chain drops OI-change, IV, time
   value and the Greek columns to keep strike + OI + LTP. If those matter more on a
   phone than the mirrored read, the alternative is per-strike cards.
5. **The account email is hidden below 640px** (icon-only button) to buy the header
   its width back. The identity is still in the dropdown.

