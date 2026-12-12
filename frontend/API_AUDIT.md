# API call audit — old frontend (`StockMarket/StockMarket/frontend`) and what we do better

Read-only audit, 2026-12-10. Sources: every `fetch`, `setInterval`, `WebSocket` in the old pages, plus the
backend decorators (`main.py`) and live responses from the running backend.

## 1. What each old page calls

| Page | Calls (endpoint → how often) | Notes |
|---|---|---|
| **home / dashboard** (`dashboard.js`, `index.js`, `ws.js`, `nav.js`) | `/ws/dashboard` (one socket) · `POST /api/live-prices` index strip: on load, then every **30 s** only if the socket was silent for 12 s · `GET /api/market-movers?cap=` on load + every **10 s** unless the socket is up (WS pushes movers) · `GET /api/watchlist` + `POST /api/live-prices` every **15 s** · `GET /api/scanx/news/market-sentiment` every **2 min** · news every **2 min** · `GET /api/top-9-history` · `GET /api/auth/me` · `/api/options/status` · chart: `/api/stock-data/*` | `index.js` runs its own `updatePrices()` every 15 s with a *different* ticker list than `dashboard.js`. |
| **markets.html** | every **15 s** (`refreshAll`): `market-movers`, `sector-leaders`, `market-internals`, `fii-dii`, and **four separate `POST /api/live-prices`** (sector indices, global indices, SENSEX, India VIX) = **8 requests / 15 s** · plus its **own second WebSocket** (`connectSectorWS`) that already streams the sector indices, SENSEX and VIX every ~2 s | `PageCache` (localStorage, stale-while-revalidate) softens it: fii-dii TTL 1 h, others 15–60 s. |
| **stocks.html** (movers lists) | every **10 s**: `GET /api/market-movers?cap&sector` **then** `POST /api/live-prices` with every ticker from the four lists (up to ~60) | No cache, no socket. The second call is redundant: movers already carry `current_price` / `prev_close` / change. |
| **stocks.js** (all pages) | `GET /api/stocks-version` then `GET /api/all-stocks` (1.3 MB) | Good pattern (version-gated). |
| **screener.html** | `GET /api/screener?…&page=&page_size=` on every filter change + every **60 s** while visible | Server-side filtering/paging. |
| **watchlist.html** | `POST /api/live-prices` every **5 s** for the whole list | The socket already carries the same tickers on the dashboard. |
| **overview.html** | `POST /api/live-prices` for **one ticker every 15 s**; `GET /api/watchlist`; news: `/api/news/search/<T>` then up to two fallbacks (`search` again, `/api/news/ticker/<T>`); `/api/csrf-token` | Socket already subscribed to this ticker. |
| **portfolio.html** | `portfolio/summary` every 30 s, `live-prices` every 10 s for open positions, `open-positions` ×2, `closed-positions`, `transactions`, `history`, `csrf-token` ×3, `auth/me` | |
| **nav.js** (every page) | `POST /api/live-prices` after each search (debounced) for the visible result rows; `/api/auth/logout` | `all-stocks` already holds a price + % per stock. |
| **page-cache.js** | dedupes `/api/csrf-token` (it was requested 3× per load), SWR cache in `localStorage` (max 40 keys), `/api/auth/me` rehydrate | |

Backend limits worth knowing: only `POST /api/live-prices` is rate-limited (**120 / minute / client**); `sector-leaders`
is cached server-side (30 s); `market-movers` answers in ~30 ms warm; `all-stocks` is 1.3 MB / 5.8 k rows;
`market-internals` is ~20 KB / 0.3 s; `fii-dii` changes once a day (and is currently `stale: true`).

## 2. What is wasteful (ranked by impact)

1. **Polling what the socket already pushes.** The socket sends price ticks for every subscribed ticker, `market_movers`
   every 30 s and `market_status`. Yet markets / stocks / watchlist / overview each poll REST for the same values.
2. **Four `live-prices` POSTs for one page** (markets): they can be one request with 14 tickers.
3. **Two sockets per tab** on markets.html (DashboardWS + `connectSectorWS`). Each socket costs a server subscription slot (LRU of 500).
4. **`stocks.html` double call** (movers → live-prices) every 10 s, with no cache.
5. **Polling while nobody is looking**: several pages keep polling when the tab is hidden (some pause, some don't) and
   when the **market is closed** (prices cannot change). Hidden/closed pages should poll at most once.
6. **`fii-dii` fetched every 15 s** on markets (saved only by PageCache TTL) although it changes once a day.
7. **Per-keystroke price lookups for search**, although `all-stocks` already carries `basePrice` + `changePercent`.
8. **Three news endpoints in a chain** for one ticker (cold-cache fallbacks).
9. **Cache in `localStorage`** (synchronous JSON parse of up to 2 MB on the main thread; 5 MB quota). `cache.js` (IndexedDB) exists but only the charts use it.
10. **No back-off**: a failing endpoint is retried at full rate; a 429 on `live-prices` is not handled.

## 3. What the new frontend already does better (Phases 2–5)

* one `LEVERAGE_API` client: CSRF fetched once, GET retry/back-off, identical in-flight GETs shared, 401/429 events;
* **one** WebSocket per tab, subscriptions managed centrally (`D.watch`), REST only as a fallback while the socket is down;
* instruments cached in **IndexedDB** keyed by `/api/stocks-version`; logos from `/logos/<SYM>.svg`;
* chart candles cached 60 s per symbol/timeframe, intraday ranges derived client-side (30m/1h from 5m), older bars paged on demand.

## 4. Optimization design for Phase 6 and later (what we build)

**A. One shared data layer (`data-service.js`)**
* `D.swr(key, url, {ttl, market:'open'|'always'})` — stale-while-revalidate in memory **+ IndexedDB** (instant paint on revisit), in-flight dedupe, exponential back-off, one result shared by every widget that asks.
* `D.poll(name, fn, {open, closed, hidden})` — central scheduler: **paused when the tab is hidden**, **slower or stopped when the market is closed** (one fetch on load only), resumes with a refresh when the tab returns, jitter so tabs don't sync.
* `D.quotes(symbols)` — **coalesces** every symbol requested in the same tick into **one** `POST /api/live-prices`, 3 s result cache, chunks of ≤ 100, honours the 120/min limit with back-off on 429.
* Movers: consume the socket's **`market_movers`** push (`cap=all`); REST only for the first paint, and for `cap` / `sector` variants, each cached per variant (the old dashboard's per-cap cache idea).

**B. Per page**
* **Market page:** 1 REST call for the 14 index/global/VIX tickers (via `D.quotes`) + `sector-leaders` (30 s, SWR) + `market-internals` (60 s, SWR) + `fii-dii` (6 h, SWR) + movers from the socket. Sector index ticks come from the *same* socket (subscribe the 11 sector indices only while this page is open). ≈ **1–2 requests / 30 s instead of 8 / 15 s**, and none when hidden or closed.
* **Stocks page:** one `/api/screener` (server filter/sort/page) as the source of truth; filters sent to the server; list prices updated from the socket for the visible rows only; no `live-prices` call. Real sector list from the screener data.
* **Search:** answer from the cached instrument list (already has price + %), refine the first 8 visible rows from the socket.
* **Overview / chart:** symbol subscribed on the socket; no 15 s polling; news = one endpoint (`/api/news/search/<T>`) with a single retry.
* **Watchlist / portfolio (later):** subscribe the list's symbols on the socket; no 5 s polling.

**C. Backend suggestions (not applied — your call)**
* `GET /api/market-overview` returning movers + sector indices + sector-leaders + VIX + internals summary in one cached response (saves ~5 round-trips per market-page load).
* Include `sector`/`cap` in `/api/all-stocks` (saves joining against the screener) and add `cap` to the screener rows.
* Make `/api/fii-dii` say when data is stale (`stale: true` already exists) with its date, so the UI can label it.

## 5. Phase 6 work list (derived from the above)

1. Data layer: `swr`, `poll`, `quotes`, movers-from-socket, central visibility/market-closed policy.
2. Market page (`market.html`): real sectors, heatmap by sector leaders, advance/decline + MMI, 52-week extremes, FII/DII, VIX, global indices, SENSEX.
3. Stocks page (`stocks.html`): server-side screener with real sectors, honest handling of the fields the backend does not have.
4. Dashboard panels (sector movers, heatmap section, side-panel movers/watchlist) on the same layer.
5. Verification: request counts per page (target: market ≤ 2 req / 30 s, stocks ≤ 1 req / 30 s, none when hidden or market closed).

---

# Part 2 — measured audit of the NEW frontend (2026-12-10, market open, live mode)

Method: each page loaded fresh (warm IndexedDB), 9 s load window + 28–40 s idle window; request counts and
encoded sizes from the browser's Resource Timing, socket traffic from `LEVERAGE_DATA.feed.stats()`, long tasks from
`PerformanceObserver`. Mutual funds, options and the overview "fundamentals" are out of scope (owner's friend adds them).

## Measured

| Page | Ready (first paint) | REST at load | REST idle (30 s) | Static JS+CSS | Socket topics | Socket idle |
|---|---|---|---|---|---|---|
| Dashboard | 1.7 s | 10 req / 425 KB (intraday 327 KB for a mini chart) | 0 | 518 KB | 115 | **15 msg/s, 45 KB/s** |
| Market | 1.3 s | 8 req / 85 KB (screener 45 KB unused) | 1 (`market-movers`, duplicate of the socket push) | 300 KB | 115 | 35 KB/s |
| Stocks | 1.4 s | 7 req / 80 KB | 0 | 293 KB | 123 | 37 KB/s |
| Overview (SBIN) | **3.4 s** | 11 req / **545 KB** (intraday 383 KB to draw ~75 bars) | 1 (15m for the 1W range) | 500 KB | 106 | 45 KB/s |
| Chart | 0.2–1.2 s | 9 req / 158 KB; later +91 / 383 / 211 / 49 KB per timeframe | 0 | **2 270 KB (28 files)** | 107 | similar |
| News | ~1 s | 2 req / 14 KB | 0 | 293 KB | — | — |
| Portfolio (signed in) | 0.14 s warm | 12 req — every portfolio call **twice** + screener 45 KB + movers 36 KB unused | 0 | 293 KB | 50 | 19 KB/s |
| Login | — | 1 req | 0 | 291 KB | — | — |

CPU is fine: 0 long tasks, 60 fps on the heaviest page (stocks, 150 rows, 3 000 DOM nodes). **The cost is bytes and start-up latency, not CPU.**

## Findings, biggest first

1. **No compression anywhere.** Neither FastAPI (no `GZipMiddleware`) nor `nginx.conf` / `deployment/nginx_leverage.conf` has `gzip`/`brotli`.
   Measured gzip savings: all-stocks 1 315 KB → 216 KB, 5m candles 392 → 60 KB, drawings.js 817 → 146 KB, indicators.js 417 → 90 KB.
   Sample of 15 payloads: **3.75 MB → 0.75 MB (-80 %)**. The chart page ships 2.27 MB of JS/CSS uncompressed.
2. **The socket is the heaviest thing on every page** (35–45 KB/s ≈ 2.7 MB/min ≈ 160 MB/h per open tab) because we subscribe 106–123 tickers
   (indices + 45 busiest + all movers + sectors + watchlist + 100 table rows) although a page shows 20–40. Each tick also carries 4 debug
   fields (`_source`, `_exch_ts`, `_received_ts`, `_ts`) = ~35 % of the bytes.
3. **Start-up is a serial chain** (overview waterfall): health 103→122 ms, then nothing until 627 ms, version → screener 667→1077, indices quote at 1524,
   current-ticker quote at 3072, ready at 3382, and only THEN the page's own chart request (3429→3805). First chart paint ≈ 3.9 s.
   Everything except the quote-after-instruments can run in parallel, and the chart request can start with the page.
4. **Over-fetching at load.** Every page downloads the 172-row screener (45 KB) and market movers (33 KB) although only Stocks / Dashboard / side panels use them.
   Overview fetches 383 KB of 5m candles (3 241 bars, 2 months) to draw one session; weekly 211 KB (1 615 bars since 1996) to draw the last year;
   52-week range pulls a second daily series (69 KB) that the chart page also fetches through a different endpoint.
5. **Duplicate calls.** Signed-in pages call open-positions, watchlist, closed-positions and summary twice (hydrate runs from the hydrator AND the auth event);
   Market page re-fetches movers at 30 s although the socket pushes them; 3–4 separate `live-prices` posts per load (indices, sectors, watchlist, ticker).
6. **Chart candles are not cached across pages** (backend sends `no-store`; the browser keeps them only 60 s in memory), so Dashboard → Overview → Chart
   downloads the same SBIN 5m series three times. Daily/weekly/monthly change once a day.
7. **Stocks table repaints 150 rows every 2.8 s** (innerHTML). Cheap today (26 ms) but it drops scroll position / text selection / hover and scales badly with more rows.
8. **Static assets** use `?v=` + `max-age=3600`: after a deploy users can run stale code for up to an hour unless HTML (always revalidated) points to new versions —
   handled by `tools/bump-version.py`; chart libraries (2.2 MB) should be split from pages that don't need them (already true) and cached "immutable" for a year with hashed names.

## Optimization plan per part

**A. Transport (all pages) — highest value, no frontend code**
- Turn on gzip (or brotli) for `application/json`, `text/css`, `application/javascript`, `image/svg+xml` — in nginx (preferred: `gzip on; gzip_types …; gzip_min_length 1024;`) or `GZipMiddleware(minimum_size=1024)` in FastAPI.
- Serve `/js` and `/css` with `Cache-Control: public, max-age=31536000, immutable` once file names are hashed (replace `?v=` bump with build hash); keep HTML `no-cache`.
- (Backend, optional) WebSocket `permessage-deflate` + drop the `_*` debug fields from `price_update`.

**B. Start-up (every page)**
1. Remove the serial `/api/health` probe (the first real call is the probe) and run in parallel: stocks-version + IndexedDB read, indices quote, auth refresh, the page's own data (chart candles, news, movers…).
2. Per-page `NEEDS` also for the screener/movers: load them only on Dashboard (recommendations), Stocks, side-panel pages for movers; never on Portfolio / News / Auth.
3. Collect every symbol the boot needs (indices, sectors, watchlist, positions, URL ticker) and send ONE `live-prices` post.
4. Start the chart/overview data request before `ready` (prefetch from the URL), paint skeleton first.
   Target: ready ≈ 0.6–0.9 s, first chart paint ≈ 1.2 s (today up to 3.9 s).

**C. Live socket**
- Subscribe only what is on screen: tape (≈17) + side panel rows (≈16) + page symbols (Market: 11 sectors; Overview/Chart: the symbol; Stocks: visible rows ≈ 30, rest refreshed from one `screener` call every 60 s) → **≈ 30–45 topics, ~3× less traffic (≈ 12–15 KB/s)**.
- Drop topics when widgets disappear (`D.unwatch` on tab/panel close); pause price re-render when the tab is hidden; throttle UI updates to 1/s per symbol.
- Batch UI work: apply ticks in `requestAnimationFrame`, update only changed cells.

**D. Charts (Overview, Dashboard mini-chart, Chart page)**
- Ask for only what is drawn: `intraday/paginated?limit=150` (2 sessions) for 1D, `limit≈400` for 1W (15m); daily via `range/paginated?limit=300`; weekly/monthly last 400 bars; page older bars on scroll-left (the paginated endpoints already support `before`).
- One daily series shared by Overview (52W range, 1M/1Y/All) and Chart (1D/3M/6M/1Y) — one endpoint, one cache.
- IndexedDB candle cache (market-aware TTL: daily/weekly/monthly 6–12 h, intraday = fetch only `after=<last bar>` via `intraday/since`) so navigating between pages costs ~0 bytes.
- Expected: Overview 545 KB → ~80 KB at load, chart timeframe switches 91–383 KB → ~15–60 KB, repeat visits ≈ 0.

**E. Dashboard / Market / Stocks**
- Dashboard: mini-chart limit as above (327 KB → ~20 KB); screener only if the recommendations panel needs it (it currently shows movers).
- Market: remove the 30 s movers REST when the feed is open; drop the screener load; sectors via socket only.
- Stocks: render with row reuse (update text of changed cells, keep scroll/hover); virtualise beyond ~100 rows; server paging via `/api/screener?page=` when the universe grows.

**F. News** — already 2 requests; add `If-None-Match`/`ETag` on `/api/news/search/market` (backend) or a 2-min server cache header; nothing to change in the page.

**G. Account (Portfolio / watchlist / trading)** — dedupe the double hydrate, fetch closed positions + summary only when the Portfolio page or a dialog needs them, keep the 60 s poll only as a fallback to the `/ws/user` push (5 min is enough), never load screener/movers on Portfolio.

**H. Search** — fully client-side already (3 ms over 5.8 k rows). Only improvement: store the instrument list in IndexedDB as a prebuilt lowercase index to skip the per-load map build (≈ 20 ms).

## Suggested order (value / effort)
1. gzip on the server (minutes, −80 % bytes everywhere)  2. socket topics ≈ 3× less traffic (small)  3. start-up parallelisation + NEEDS for screener/movers (medium, 3.4 s → ~1 s)
4. chart requests with limits + shared daily series + IndexedDB cache (medium, −90 % chart bytes)  5. dedupe signed-in hydrate (tiny)  6. stocks table cell patching (small)  7. hashed asset names + immutable cache at the Phase-12 deploy.

---

## Part 3 - Optimisations applied (items 2-6) and re-measured

Same method as Part 2 (guest, live, market closed for the portfolio check, Resource Timing + `D.feed.stats()`).

| Page | Before | After |
|---|---|---|
| Dashboard | 10 req / 425 KB | 8 req / 74 KB, ready 1.3 s |
| Market | not measured separately | 6 req / 45 KB, socket 11 KB/s, 0 requests while idle (30 s) |
| Stocks | screener + movers + sectors | 4 req / 49 KB, 0 requests in 20 s idle |
| Overview (SBIN) | 11 req / 545 KB | 7 req / 140 KB, ready 1.15 s; switching 1W/1M/1Y/ALL/1D costs 0 extra requests after the first |
| Chart (RELIANCE) | full daily history | 1 request (600 daily bars, 70 KB); a repeat visit makes 0 chart requests (IndexedDB); timeframe switches 0 requests on repeat |
| Portfolio (signed in) | portfolio endpoints called twice | each endpoint once (8 req / 6 KB) |
| Socket | 35-45 KB/s, 106-123 topics | 11-15 KB/s, 48-57 topics |

What changed:
- **Socket topics are scoped** (`D.setWatch(scope, symbols)`): indices, tape, current ticker, movers (top 8 gainers + 8 losers + 12 active + 5 shockers), sector stocks, watchlist, open positions, and the top 40 rows of the stocks table. Leaving a scope drops its topics.
- **Parallel start-up**: probe, instruments, indices/tape quotes, candle prefetch and auth run together; the screener loads only on the Stocks page, movers only where used.
- **Candle store** (`CAND` in data-service.js): one series per symbol and kind (5m, 15m, D, W, M) with a `limit`, memory + IndexedDB, delta refresh, and older-bar paging on every timeframe (chart.html left-edge scroll).
- **Signed-in hydrate** runs once (the `leverage:auth` event no longer triggers a second pass).
- **Stocks table**: rows are built once and only changed cells are written; sort order stays stable until a filter changes or fresh screener data arrives; the screener refreshes once a minute for rows that are not streaming. Scroll position, hover and text selection survive ticks (checked).

Not done / not approved: gzip (item 1) and hashed asset names (item 7). Topic count is above the 35-45 target (48-57) because the tape and movers scopes are always on.

---

## Part 4 - Chart data checked against the `candles` table

Method: for 8 tickers (SBIN, HDFCBANK, ITC, NIFTY, BANKNIFTY, RELIANCE, SYNCOMF, DRREDDY) x 4 ranges, the points the Overview plots were compared with the rows in `candles`, bar by bar (time, open, high, low, close, tolerance half a paisa). Before the fix 26 of 32 matched; after, 30 of 32 (the other two differ only by one extra 2026-09-28 bar the API supplies and the table lacks).

What was wrong and is fixed (frontend only, `js/data-service.js`):
* **1W** was built from the stored 15m series, which is stale in the table (15m/30m/1h stop in Jun-Sep 2026; only 5m and 1D are current) and had a 3-month hole for some tickers (HDFCBANK, ITC). The chart joined September to December and the price axis stretched to September's prices. 1W now uses the table's complete 5m bars (last 5 sessions) grouped to 15 min.
* **Chart page 15m** had the same problem; it is now derived from 5m like 30m and 1h.
* **ALL** showed only ~2 years of daily bars; it now uses the weekly series (back to 1996), falls back to daily for very new listings.
* **1M / 1Y** cut by bar count (22 / 250); now by calendar (30 / 365 days). The 52-week range uses the same 365-day window.
* **Stale cache**: the backend corrects daily bars after the close (SBIN 7 and 8 Dec changed by Rs 4-5), but a copy taken after 15:30 was treated as final, and a copy older than ~10 trading days would have left a permanent hole (the daily `limit` returns the newest N rows). Copies are now re-checked for 2 h after the close, the refresh window re-reads the last 8 daily bars and is sized by the gap, and the IndexedDB key was versioned (`c2|`) so old copies are discarded.
* **ALL line**: single weekly bars far outside both neighbours (e.g. HDFCBANK 2003-03-17 close 38.95 between weeks at 9.7) are skipped for the line only.

Not fixed - data in the table (needs a backend/data job):
* `candles` 15m / 30m / 1h are not being kept up to date (newest rows Jun-Sep 2026); 1W / 1M stored rows are sparse or old for many tickers until the API backfills them on demand.
* Daily rows from Yahoo (`data_source = YFINANCE`, Sep 2025 - mid 2026) have long-decimal values that look dividend-adjusted, while the weekly bars the API serves for the same weeks are raw (SBIN week of 2026-02-23: high 1212.84 in daily vs 1234.70 weekly). 52-week highs derived from those days are therefore ~1-2 % low.
* A few single-week bad prints in the old weekly history (HDFCBANK x5, RELIANCE, DRREDDY).
* 2026-09-28 is missing for a few tickers (HDFCBANK, RELIANCE; 3,345 of ~3,390 have it).

---

## Part 5 - Retention strategy, Overview axis, chart-page tiers

**How the backend serves intraday data (read from `retention_service.py`, `config/retention_policy.py`, `get_intraday_paginated` / `_derived_tf_rows_desc`):** 5m is the only intraday source of truth and is kept for the newest 60 trading sessions; 15m holds sessions 60-120 (made from older 5m), 30m 120-180, 1h 180-365, 4h beyond. A 15m / 30m / 1h request is built by resampling stored 5m first and then filling older timestamps from the stored 15m, 30m, 1h tiers (finer tier wins; interior holes are filled from coarser tiers). Paging back with `before=` follows this correctly.

**Observed backend discrepancy (not changed):** for a "latest page" request (before=None, or `before` within ~2 sessions of now) the running API returns only the newest ~150 bars from 5m and then jumps to the stored 15m rows of September (HDFCBANK, ITC, SBIN 15m: hole 8 Sep -> 3 Dec), although the same `_derived_tf_rows_desc` run directly against the table returns a contiguous page. Pages with `before=` older than ~2 sessions are contiguous. The new frontend therefore never uses the latest-page 15m response.

**Frontend now follows the strategy:**
* Chart page 15m / 30m / 1h = resampled from the 5m store; when 5m is exhausted, older bands are paged from the stored tiers with `before=`. SBIN: 15m reaches 2026-05-18, 30m 2026-03-05, 1h 2025-11-03, no holes, no duplicates.
* **Overview / mini chart ranges are candle sizes, as in the old chart; the x-axis is dates only, never a clock time.** 1D = daily candles (opens on ~6 months), 1W = weekly candles (2 years), 1M = monthly candles (5 years), 1Y = daily candles (last 365 days), All = weekly candles (everything stored). Labels: day-of-month + month name, month names, and the year at January. Each series is scrollable back to the first stored bar: the newest page loads first and older pages are fetched as the chart is scrolled left (`D.getOlderSeries`, `loadOlder` in `chart-helpers.js`), and the chart stops at the first stored bar. Checked bar by bar: the daily series of 8 tickers equals the `candles` 1D rows (572 bars for SBIN back to 2024-08-19, none missing, no value differences); SBIN weekly opens on 400 bars and one scroll fetches the older page, ending at 715 bars back to 2013-04-01. Demo mode keeps its own series and the earlier time-span axis.

---

## Part 6 - Watchlist folders, Market page removed, demo fundamentals blanked

* **Watchlist folders**: new tables `watchlist_folders` / `watchlist_folder_items` (Alembic `d2a7e4b9c1f3`, fresh database backup taken first), routes under `/api/watchlist/folders` (list, create, rename, delete, add / remove a ticker; CSRF on writes; 20 folders, 100 stocks per folder; names unique per user ignoring case). The flat `user_watchlist` stays the "All" list and every star button keeps using it. A stock can sit in several folders; adding it to a folder stars it; un-starring removes it from every folder (server and browser agree). Signed in: stored in the database. Guests and demo mode: kept in the browser (`lv_wl_folders`).
* **Frontend**: `watchlist.html` (folders on the left, live table, add-by-search, per-stock Folders menu, sortable, mobile layout), `D.getFolders / createFolder / renameFolder / deleteFolder / addToFolder / removeFromFolder / hydrateFolders` and the `leverage:watchlist` event in `data-service.js`, folder tabs + "Manage" link in the shared side panel (Dashboard, Overview, Chart). Folders are fetched only on pages that show them (Dashboard, Watchlist, pages with the side panel).
* **Market page removed**: everything on it already lives on the Dashboard (sector heatmap with its stocks, Gainers / Losers / Volume in the side panel); the one thing only Market had, the Advance / Decline count, now sits in the Dashboard heatmap card header. `market.html` redirects to the Dashboard; the nav, footer and "View all" link no longer point to it. Nav: HOME STOCKS OPTIONS MF PORTFOLIO NEWS WATCHLIST.
* **Demo fundamentals blanked in live mode**: the ~30 seed stocks (SBIN, HDFCBANK, ICICIBANK, RELIANCE ...) carried invented P/E, ROE, market cap, AI score, rating, target and stop loss next to real prices (HDFCBANK "target 1,940" at 854). They are null in live mode now: dashes / "not available", and the Dashboard shows real Top Gainers instead of fake recommendations.
* Tests: 9 new backend tests (`test_watchlist_folders.py`); migration tests updated (28 tables, 10 FKs, head resolved dynamically; one of them was already stale after `c9f1a2b3d4e5`).
