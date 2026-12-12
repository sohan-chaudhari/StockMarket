# LEVERAGE — Backend Integration Plan (new `fronted/` replaces old `frontend/`)

Decision: `StockMarket/fronted/` is FINAL. We shift straight from the old frontend to the new one and
connect it to the existing backend + existing PostgreSQL data (real stocks, real candles, real logos).
The old `frontend/` folder is NOT connected to the new one; it just stops being served.

## STATUS (updated 2026-12-10)
- Phase 0 DONE (db dump 774 MB verified, alembic c9f1a2b3d4e5 = code head, fronted/ committed on feat/new-frontend).
- Phase 1 DONE (backend FRONTEND_DIR / LOGOS_DIR env vars; backend serves fronted/).
- Phase 2 DONE (js/config.js, js/api.js, js/data-service.js; `?mock=0|1` switch).
- Phase 3 DONE (real 5.8k instruments cached in IndexedDB, real indices, 172-stock working set, search, tape, logos via /logos/<SYM>.svg).
  Notes: pages boot through `LEVERAGE_DATA.run(fn)`; mock random-walk is off in live mode; fundamentals (P/E, ROE, AI score, rating, target) are null -> shown as dashes (Phase 11);
  market-cap tags only exist for tickers in movers lists; SECTORS / sector dropdown / charts / watchlist / positions still mock (Phases 5-8).
- Phase 4 DONE (js/live-feed.js: /ws/dashboard ticks into INDICES/STOCKS/extras, reconnect + REST fallback, backend market status).
- Phase 5 PARTIAL: overview.html and the dashboard NIFTY minichart use real candles via LEVERAGE_DATA.getSeries (1D/1W/1M/1Y/All), real 52W range, real ticker news.
- Phase 5 DONE for chart.html: real candles for 5m/15m/30m/1h/1D/1W/1M/3M/6M/1Y/ALL (30m/1h built from 5m on NSE session boundaries), forming candle from the live feed,
  older daily bars paged in on scroll-left, IST axis + crosshair labels. Time convention: intraday = real UTC epoch, daily/weekly/monthly = UTC midnight of the IST date (what chart-pro expects).
- Phase 6 DONE (see API_AUDIT.md): shared data layer (D.swr / D.poll / D.quotes / movers from the socket push / real sector indices + sector leaders), Market page, Stocks page
  (live columns: volume, volume ratio, RSI because the backend has no P/E / AI score), dashboard heatmap + side-panel movers. Market page: ~1 request / 30 s after load (was 8 / 15 s).
- Phase 7 DONE (full flow verified live on 2026-12-10 with a real e-mailed code and reset link: register -> verify -> auto sign-in -> reload keeps session -> logout invalidates -> login (wrong password rejected) -> forgot -> reset -> old password rejected, reset link single-use): LEVERAGE_DATA.auth (login / register / verify / resend / forgot / reset / logout / refresh),
  login.html + register.html + the header sign-in dialog on real /api/auth/*, new verify-email.html + reset-password.html (the pages the backend's e-mails link to), header shows the real user + balance,
  session marker so guests make no /api/auth/me call, 401 -> guest. Password rule = server rule (12+ chars, upper, lower, digit, symbol). Social sign-in is not available (toast).
- Phase 8 DONE (tested live with the test account on 2026-12-10): watchlist on /api/watchlist (guests: default list kept in the browser), portfolio + positions + P&L bar on /api/portfolio/*,
  paper orders via LEVERAGE_DATA.orders.place/close/setLevels (server price, full cost, NSE hours only, idempotent client_order_id, 3 SL/TP edits), TP/SL fills pushed over /ws/user,
  portfolio.html redirects guests to login. The Auto-Execute switch is not supported by the server (switch locked on).
  Limit orders (added later, see docs/architecture/ADR-012): the server keeps them (funds reserved, filled by the engine when the price is reached even with every tab closed, expired at 15:30 IST).
  The Limit button is only offered once `GET /api/trade/pending-orders` answers (an older server would ignore `order_type` and fill at market); it needs Alembic `e7c3a9d1b5f2`, until then the server answers 503 and the button stays hidden.
- Phase 9 DONE: news on /api/news/search/<ticker|keyword|market> + market mood (/api/scanx/news/market-sentiment); News page (server-side search, filters), dashboard Top News (refresh 2 min, 10 min after the bell),
  overview ticker news share the same mapper/cache; headlines are HTML-escaped; unknown/empty results show an empty state.
- Phase 10 SKIPPED by the owner (2026-12-10): options (chain, expiries, contracts, signals) and mutual funds are built by a friend and will be dropped in directly.
  Until then options.html, mf.html, the dashboard 'Options Signals' / 'Mutual Funds' panels and the 'Chain' buttons stay on demo data. When the friend's code arrives it can use the existing layer:
  LEVERAGE_API (CSRF, retries), LEVERAGE_DATA.quotes/watch (live prices over the one socket), D.swr / D.poll (cache + hidden-tab/market-closed rules), and the backend's /api/options/* routes.
  Still simulated: option panels, mutual funds, calendar. Unknown symbols show a 'not found' state (e.g. TATAMOTORS was renamed).
  Price alerts are real but client-side (no backend alerts API yet): one browser bucket per signed-in user (+ guest), searchable over all ~5.8k instruments, checked in the open tab only (js/mock-data.js "Price alerts", js/tool-panels.js "Alerts"). Server-side alerts need a table + /api/alerts + a checker next to the aggregator.
  Static files are cached 1 h by the backend: every js/css reference now carries ?v=<version>; run `python tools/bump-version.py` after changing any js/css file.

## Ground facts (from the exploration)
- Backend = FastAPI (`StockMarket/StockMarket/backend`), serves a static folder at `/` + all `/api/*` + WS.
  Old frontend works because it is served by the backend (same origin, no CORS, HttpOnly cookie + CSRF).
- Use ONE backend: the `leverage-dev` copy (= live copy + 86 newer commits, same 3 Alembic migrations, same schema).
  Never run two backends (one AngelOne session, one DB).
- New frontend = hardcoded data in `js/mock-data.js` (`LEVERAGE_DATA`) + localStorage. Every page reads through it.
- Backend gaps (no API yet): mutual funds, price alerts, calendar events, fundamentals (P/E, P/B, ROE, div yield,
  market cap), options signals.
- Backend writes into `frontend/logos` at startup and seeds from `frontend/stocks*.json` -> the old folder must stay
  in place until those paths are made configurable.
- Backend e-mails link to `FRONTEND_URL/verify-email.html`, `/reset-password.html`, `/login.html`.
  The new frontend has NO verify-email / reset-password / forgot-password pages yet -> must be built before cutover.
- Chart times from backend are real UTC epoch (intraday) or `YYYY-MM-DD` (daily). The new chart/drawing code uses
  IST-as-UTC (+19800 s). Daily `range` returns max ~500 bars. `/api/live-prices` limit 120/min. WS cap 500 tickers.
- Backend `MIDCAP` is a Kotak ETF, not NIFTY Midcap 100 -> map index symbols explicitly.

## Safety rules (apply to every phase)
1. Backup first (Phase 0). 2. Read-only features before write features. 3. Feature flag `useMock` until Phase 12.
4. Each phase = small, tested, reversible. 5. Test trading with a test account only.
6. Old `frontend/` folder is not deleted/renamed until Phase 12 step "decouple".

---

## Phase 0 — Safety net & decisions (no code)
- Fresh `pg_dump -Fc` of `stock_data` (PostgreSQL 17 tools) -> verify with `pg_restore -l` + sha256. Keep the 2026-12-08 dump too.
- Record `alembic current` for the DB and `alembic heads` for the code (must match).
- Commit `fronted/` to its own git branch (it is currently untracked) so we can always roll back.
- Confirm: only the leverage-dev backend will run; old backend stays stopped.
- Done when: backup verified, alembic matches, branch created.

## Phase 1 — Backend serves the new frontend (2-line, backward-compatible backend change)
- `main.py`: `FRONTEND_DIR = os.getenv("FRONTEND_DIR", <old default>)`, `LOGOS_DIR = os.getenv("LOGOS_DIR", <old logos>)`,
  use `LOGOS_DIR` in `/logos/{file}` and `_logos_dir()`. Defaults keep today's behaviour exactly.
- Run backend from leverage-dev with `FRONTEND_DIR=...\fronted`, `LOGOS_DIR=...\frontend\logos`, `FRONTEND_URL=http://127.0.0.1:8000`.
- Verify: `/api/health` 200, `/` shows new index (still mock), `/logos/SBIN.svg` returns a real SVG, unknown ticker gets initials SVG.
- Rollback: unset env vars -> old frontend served again.

## Phase 2 — API client + data-service skeleton
- `js/config.js` (`useMock` flag, endpoints), `js/api.js` (fetch wrapper: same-origin, JSON, timeouts, retry for GET,
  CSRF token fetch/refresh for POST/DELETE, 401 -> logged-out handling, unified errors).
- `js/data-service.js`: same public surface as `LEVERAGE_DATA`, plus `ready()` promise; pages boot after `ready()`.
- Loading / empty / error UI helpers (skeletons) used by all pages.
- Verify: with `useMock=true` everything works as today; with `false` pages show loading then empty (no crash).

## Phase 3 — Instruments, logos, search, ticker tape
- Load `/api/all-stocks` (5,784), cache by `/api/stocks-version` (IndexedDB/localStorage). Map to STOCKS/INDICES shape.
- Explicit index map: NIFTY, SENSEX, BANKNIFTY, FINNIFTY, MIDCAP(NIFTY MIDCAP 100) — resolve the symbol clash.
- `logoUrl(ticker)`: stock.logo (skip gstatic/favicon) -> `/logos/T.svg` -> initials; use it everywhere (tape, watchlist, tables, search, overview).
- Header search runs client-side over all 5.8k stocks (symbol/name/sector); ticker tape from real indices + top movers.
- Verify: search "bank", "tata", logos load, tape shows real prices.

## Phase 4 — Live prices
- `js/live-feed.js`: `/ws/dashboard` with reconnect/backoff, ping, pagehide/pageshow; `subscribe` only visible tickers
  (tape, watchlist, movers, current symbol, open positions); `price_update` -> cache -> `onTick` listeners.
- Fallback: `POST /api/live-prices` polling (respect 120/min). Market status from `/api/time`, `/api/sessions/today`, WS `market_status`.
- Green/red flash on change; stale-data indicator when market closed.
- Verify: prices tick during market hours; after-hours shows last close; reconnect works after killing WS.

## Phase 5 — Real charts (biggest)
- `chart-page.js`: timeframe map -> endpoints (intraday 1m/5m/15m/30m/1h; daily `range`; `weekly`; `monthly`; 4h derived by backend).
- Convert times (+19800) so axis is IST; keep `window._chartCandles` shape so drawings/indicators work unchanged.
- Lazy-load older bars on scroll-left (`/paginated`, `/history-before`); forming candle from live ticks using WS `ts`; reconnect recovery via `/candle/latest`.
- IndexedDB candle cache (market-aware TTL) ported from old `cache.js`.
- Also real series for overview.html and the dashboard NIFTY mini-chart (replace `generateSeries/generateHistory`).
- Verify: SBIN/RELIANCE/NIFTY on every timeframe, symbol switch, drawings persist, no gaps/dup bars.

## Phase 6 — Market data pages
- stocks.html (all-stocks + `/api/screener` for filters/paging), market.html (`/api/market-movers`, `/market-internals`,
  `/sector-leaders`, `/fii-dii`), dashboard panels, Watchlist/Top-Movers side panel.
- 52-week high/low + avg volume computed from daily candles where needed.
- Verify: numbers match old site (open old pages' data via API for comparison).

## Phase 7 — Auth & account (must be done before cutover)
- Real login/register against `/api/auth/*`; NEW pages in new design: verify-email (OTP), forgot-password, reset-password.
- `FRONTEND_URL` env so e-mail links point to the new site (`/verify-email.html`, `/reset-password.html`, `/login.html`).
- `getUser()/getBalance()` from `/api/auth/me` (virtual_balance); logged-out UX (guards on portfolio/trade, redirect to login); logout.
- Verify: register -> email OTP -> login -> refresh keeps session -> logout.

## Phase 8 — Watchlist, portfolio, trading
- Watchlist: `/api/watchlist`, `/add`, `/remove` (logged-out: local only).
- Portfolio + positions panel: `/api/portfolio/summary|open-positions|closed-positions|transactions|history`.
- Orders: `POST /api/trade/place-order` (ticker, LONG/SHORT, qty, entry, TP, SL, `client_order_id` for idempotency),
  `/close-position`, `/set-limits`; `/ws/user` for execution events -> toasts.
  Limit orders: the same `place-order` with `order_type: "LIMIT"` + `limit_price`; `GET /api/trade/pending-orders`, `POST /api/trade/cancel-order {order_id}`;
  `/ws/user` also pushes `order_filled` with `order_type: "LIMIT_ENTRY"` and `order_expired`.
- Auto-Execute: SL/TP execution is server-side -> replace the local toggle with server truth (or remove).
- Verify with a TEST account: place, edit SL/TP, close, double-click protection, error messages.

## Phase 9 — News
- `/api/news/search/{q}`, `/api/news/ticker/{t}`, `/api/scanx/news/*` (sentiment labels). news.html, overview news tab, dashboard news.

## Phase 10 — Options
- `/api/options/status|underlyings|expiries|chain|candles|contract`; options.html, chart option-chain panel, overview of a contract.

## Phase 11 — Gaps (decide per item with the owner)
- Mutual funds: label "Demo" or hide until friend's API exists. Price alerts: client-side (localStorage) or new endpoint.
- Calendar: market holidays/session only (no earnings feed). Fundamentals / "Our analysis" / options signals: hide or compute from candles.

## Phase 12 — Hardening & cutover
- Remove mock as default (keep `?mock=1` dev only or delete). Offline / error / rate-limit (429) states. Performance pass.
- Production: serve `fronted/` (nginx root or `FRONTEND_DIR`), CSP `img-src` add `https://s3-symbol-logo.tradingview.com`, secure cookies on HTTPS.
- Decouple old folder: make seed/logo scripts use `LOGOS_DIR`/new paths, move logos, then rename old folder `frontend_legacy`.
- Update `FRONTEND_SETUP.md` / `DEPLOYMENT_GUIDE.md`. Final regression of every page. Rollback = point `FRONTEND_DIR` back.

## Open decisions for the owner
1. DB: connect to real `stock_data` directly (with the Phase-0 backup) — recommended given the same schema; or a restored copy.
2. Hosting: backend serves `fronted/` via env (recommended).
3. Phase-11 gap handling (hide vs demo vs build).
4. Commit `fronted/` to git (recommended).
