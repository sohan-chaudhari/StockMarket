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
