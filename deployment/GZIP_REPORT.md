# LEVERAGE - Gzip compression at the Nginx layer

Status: **implemented in the repo, tested locally, NOT committed, NOT deployed.** Separate from commit `52f1dca`.
Nothing on the production server was touched, reloaded or restarted. No FastAPI, database, auth, market-data or WebSocket code changed.

## 1. What was found

| | `deployment/nginx_leverage.conf` | `nginx.conf` (repo root of `StockMarket/StockMarket`) |
|---|---|---|
| Used for | Lightsail host (leveragx.tech): TLS, static assets from `/opt/leverage/frontend`, 10 s micro-cache for public `/api/`, WebSockets | docker-compose Nginx container: one `location /` proxy to the app, WebSocket location |
| Compression before | none | none |

FastAPI has no `GZipMiddleware` (checked), so nothing was compressed anywhere (measured: 100 % of bytes on the wire).

## 2. Files changed (exactly three)

| File | Change |
|---|---|
| `StockMarket/StockMarket/deployment/nginx_leverage.conf` | +20 lines: gzip block in the `server {}`; `proxy_set_header Accept-Encoding ""` in the three proxied HTTP locations (uncached user/auth, micro-cached `/api/`, `/logos/`) |
| `StockMarket/StockMarket/nginx.conf` | +17 lines: same gzip block; same `Accept-Encoding ""` line in `location /` |
| `StockMarket/StockMarket/backend/tests/test_nginx_gzip.py` | new, 5 static tests (see 6) |

(`deployment/GZIP_REPORT.md` is this report.) Docs such as `deployment_guide.md` section 12 hold a third copy of the Nginx config; they were left alone (see 8).

## 3. The configuration and why

```nginx
gzip on;
gzip_comp_level 4;
gzip_min_length 1024;
gzip_vary on;
gzip_proxied any;
gzip_types text/plain text/css text/xml text/javascript application/javascript application/json
           application/manifest+json application/xml application/rss+xml image/svg+xml;
# plus, in every proxied HTTP location:
proxy_set_header Accept-Encoding "";
```

* **Nginx, not FastAPI**: one compressor, no extra Python CPU/memory in the single Gunicorn worker.
* **Types**: `text/html` is always included once `gzip on`. The list adds CSS, JS (both MIME spellings: Python on Linux reports `text/javascript`, older setups `application/javascript`), JSON, XML, plain text, SVG. PNG/JPEG/ICO/WOFF/WOFF2 and everything else are not listed, so they pass through untouched (verified with synthetic files).
* **Level 4**: on this app's static files the output is 24.5 % of the original at level 4, 23.5 % at level 5 and 23.1 % at level 6, while CPU is +10 % at level 5 and +47 % at level 6 relative to level 4. API JSON is compressed on every request (the micro-cache stores the plain body), so CPU matters on a 1 GB box.
* **Minimum 1024 B**: `/api/health` (82 B), `/api/stocks-version`, `/api/csrf-token`, `/api/auth/me` and similar are sent as-is; compressing them saves nothing. This also means nothing token-like is compressed (the only compressed "user" responses are lists such as closed trades, which contain no secret and no reflected input, so BREACH is not a practical concern).
* **`gzip_vary on`**: adds `Vary: Accept-Encoding` on eligible responses so shared caches never hand a gzip body to a client that cannot decode it.
* **`gzip_proxied any`**: compress proxied responses even when the request carries a `Via` header (CDNs/corporate proxies); default `off` would silently skip those clients.
* **`proxy_set_header Accept-Encoding ""`**: the app always answers plain, so (a) double compression is impossible even if someone later adds app-level compression, and (b) the micro-cache (key has no encoding) can never store a gzip body and serve it to a plain client. It does not change the cache key, TTL or hit behaviour (verified, section 5).
* **WebSocket locations are not touched**: the 101 upgrade response has no body and gzip does not act on frames. Verified that the socket works and delivers ticks through the new config.
* Cache-Control, expires, ETag/Last-Modified handling, security headers, timeouts, micro-cache settings: unchanged.

## 4. Measurements (before = original config, after = new config, same Nginx 1.27.5, same backend)

Method: real `nginx:1.27-alpine` containers (the image `docker-compose.yml` pins) on localhost proxying to the local dev backend; test copies of the two configs differ from the repo files only in upstream address, TLS lines and the HTTP-to-HTTPS redirect block. Four instances ran side by side: prod-style before/after and compose-style before/after. Page sets are the exact resources each page loads (guest, live mode). Browser numbers come from the in-app browser's Resource Timing with the cache bypassed (`transferSize` includes headers).

### Transfer per page, cold load (browser-measured)

| Page | Before | After | Ratio | Saved |
|---|---|---|---|---|
| chart.html (36 files incl. 800 KB drawing engine) | 2,428 KB | 599 KB | 24.7 % | 1,829 KB |
| Dashboard / index.html (26 files) | 625 KB | 189 KB | 30.3 % | 435 KB |
| Overview (SBIN, 25 files) | 691 KB | 206 KB | 29.8 % | 485 KB |
| Stocks (18 files) | 382 KB | 111 KB | 29.1 % | 271 KB |
| Market (20 files) | 374 KB | 110 KB | 29.4 % | 264 KB |

Body bytes (headers excluded, Python client) agree: chart 2,417.6 -> 588.4 KB, dashboard 617.1 -> 181.6, overview 683.8 -> 198.4, stocks 377.1 -> 106.1, market 368.1 -> 104.1. All 49 distinct files together: 2,675 KB -> 658 KB (24.6 %). The same figures came out of both config variants and match an offline zlib level-4 simulation to the byte.

### Overview and other API JSON

| Endpoint | Before | After | Ratio |
|---|---|---|---|
| `/api/stock-data/range/paginated?ticker=SBIN&limit=520` (Overview daily bars) | 71.5 KB | 18.8 KB | 26 % |
| `/api/stock-data/intraday/paginated?...SBIN&interval=5m&limit=160` | 16.9 KB | 3.2 KB | 19 % |
| `/api/news/search/SBIN` | 11.9 KB | 4.8 KB | 41 % |
| `/api/market-movers` | 36.1 KB | 7.3 KB | 20 % |
| `/api/screener?page_size=500` (Stocks) | 45.1 KB | 10.2 KB | 23 % |
| `/api/sector-leaders` | 2.1 KB | 0.6 KB | 30 % |
| `/api/news/search/market` | 12.4 KB | 5.2 KB | 42 % |

Largest static files: `drawings.js` 797.5 -> 154.7 KB (19 %), `indicators.js` 407.0 -> 93.6 KB, `drawing-core.js` 168.3 -> 41.0 KB, `lightweight-charts.js` 157.2 -> 51.0 KB.

WebSocket traffic is not affected (not compressed, not changed).

### Gzip CPU and memory (Nginx container cgroup counters, 4 concurrent clients)

| Target | gzip off | gzip on, client accepts gzip | gzip on, client does not accept gzip |
|---|---|---|---|
| 800 KB script | 2.6 ms CPU/request | 17.8 ms | 2.5 ms |
| 72 KB script | 0.8 ms | 3.4 ms | 0.5 ms |
| 9 KB HTML | 0.38 ms | 0.39 ms | 0.26 ms |
| 37 KB API JSON (micro-cached) | 0.13 ms | 0.57 ms | 0.13 ms |
| 46 KB API JSON (micro-cached) | 0.13 ms | 0.73 ms | 0.15 ms |

* Extra cost is about 0.4-0.6 ms per API response and about 15 ms for the one 800 KB script, only for clients that accept gzip; others see no change. Latency on loopback (no real network): the 800 KB script was faster at p50 (34 ms vs 40 ms), but small API responses were about 0.7-0.9 ms slower at p50 (1.3 -> 2.1 ms for movers, 1.2 -> 1.9 ms for the screener) because compression time is not offset by transfer time on localhost. Over a real connection 4-5x fewer bytes outweighs that.
* Memory: with 32 concurrent clients, peak Nginx container memory rose by 6.6 MB with gzip on vs 3.6 MB with it off (+3 MB), negligible against 1 GB.
* Cost of the heavy static files can be removed entirely with `gzip_static` (see 8).

## 5. Response-header verification

(Run against the prod-style instance with the new config. The compose-style instance matched in the size, header-comparison and 304 checks; the Accept-Encoding edge cases and binary-file checks were run on the prod-style instance only.)

| Client sends | Result |
|---|---|
| `Accept-Encoding: gzip, deflate, br` | `Content-Encoding: gzip`, `Vary: Accept-Encoding`, no `Content-Length` (chunked), body gunzips byte-identical to the plain response for all 12 URLs tested |
| `identity`, none, `gzip;q=0`, `br` only | plain body, `Content-Length` present, `Vary: Accept-Encoding` still present |
| `gzip;q=0.5, br`, `GZIP` | gzip |
| HEAD with gzip | `Content-Encoding: gzip`, `Vary` |
| Responses < 1 KB (`/api/health`, `/api/csrf-token`) | not compressed, no `Vary` |
| PNG, WOFF2, ICO (synthetic 6 KB files) | not compressed, no `Vary`, type headers unchanged |
| WebSocket upgrade `/ws/dashboard` | `101 Switching Protocols`, no `Content-Encoding`; the app's own socket stayed open and received ticks |

Caching behaviour compared against the original config (all headers except Date, Content-Length, ETag, Content-Encoding, Vary, X-Cache-Status, Expires; 14 URLs x 2 client types x 2 variants): identical `Cache-Control`, status, content type and other headers. Only two expected differences: `Accept-Ranges` is dropped on compressed responses (standard Nginx behaviour; the app does not use range requests) and the CSRF cookie value is random per call.
* ETag becomes weak (`W/"..."`) on gzip responses. Conditional requests still work: `If-None-Match` and `If-Modified-Since` return 304 for static files in both encodings, including a gzip client presenting the plain client's ETag.
* Micro-cache: a gzip client's MISS filled the cache and the next plain client got a plain HIT. Same keys and TTL as before.
* The remaining 200 on `/logos/*.svg` conditional requests is existing behaviour (the backend does not answer conditionals even when called directly).

## 6. Regression tests

* `nginx -t` on real Nginx 1.27.5 for all four configs: OK.
* Browser (in-app browser through the gzip instance): Dashboard (tape, news, mini-chart), Market (heatmap tiles, movers), Stocks (150 rows), Overview (price, 52W, chart), News (20 cards), Portfolio (signed out redirects to login, as before), Chart (495 bars, timeframes 15m/5m/1W switch, drawing engine script 155 KB on the wire / 798 KB decoded, executes): all rendered with zero console errors. The only two console errors were my own deliberate bad-email POST returning a clean 422 JSON.
* POST through Nginx (CSRF cookie + token + JSON body): works, response passes through uncompressed.
* Python: `tests/test_nginx_security_headers.py` (23) and new `tests/test_nginx_gzip.py` (5) pass: 28 passed. The new tests fail against the original configs (3 failed), so they do pin the change. They check: gzip on, level 4-5, min length, `gzip_vary`, text types present, image/font/binary types absent, upstream Accept-Encoding cleared in every proxied HTTP location, WebSocket locations untouched, no `GZipMiddleware` in `main.py`.
* Not run: signed-in flows through Nginx (test-account credentials are per-origin; the auth endpoints are tiny and below the compression threshold), TLS (the test used HTTP; gzip is applied after TLS termination).

## 7. Deploy / verify / rollback (for you to run, nothing was run on the server)

Deploy (production host):
1. Back up: `sudo cp /etc/nginx/sites-available/<site> /etc/nginx/sites-available/<site>.bak-pre-gzip`
2. Copy the new `deployment/nginx_leverage.conf` into place.
3. `sudo nginx -t` and only if OK `sudo systemctl reload nginx` (graceful, no dropped connections).
4. Check: `curl -sI -H 'Accept-Encoding: gzip' https://leveragx.tech/js/data-service.js | grep -i -E 'content-encoding|vary'` (expect `gzip` and `Accept-Encoding`), the same without the header (expect neither `Content-Encoding`), and `curl -s -H 'Accept-Encoding: gzip' https://leveragx.tech/api/market-movers --compressed | head -c 200` for a working API body.
5. Compose deployment: `docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload`.

Rollback (either way takes seconds):
* Not yet deployed: `git checkout -- StockMarket/StockMarket/nginx.conf StockMarket/StockMarket/deployment/nginx_leverage.conf` and delete `backend/tests/test_nginx_gzip.py` and this report.
* Deployed: restore the `.bak-pre-gzip` file (or comment out the `gzip*` lines and the `Accept-Encoding ""` lines), then `sudo nginx -t && sudo systemctl reload nginx`. Browsers simply receive plain bodies again; nothing is stored client-side that depends on gzip.

## 8. Remaining limitations and notes

* **Host-level defaults not inspected.** Debian/Ubuntu's stock `/etc/nginx/nginx.conf` already contains `gzip on;` (text/html only). The server-level directives here override that for this site, but run `sudo nginx -T | grep -n gzip` after deploying to confirm there are no conflicting `gzip_types` elsewhere.
* **Static files are compressed per request.** Level 4 costs about 15 ms CPU for the 800 KB drawing engine and 40 ms for a whole cold chart page, spread over first-time visitors only (static assets are cached 30 days in the browser). A cheap future improvement is precompressed files + `gzip_static on;` at deploy time (module present in the stock Debian/Ubuntu/alpine builds). Not done: it needs a deploy-step change, which was out of scope.
* Brotli (about 15 % smaller than gzip) needs an extra Nginx module; not added (no new dependencies).
* The dev server on port 8000 (without Nginx) is still uncompressed, by design.
* Pre-existing, unrelated observation (from reading the config, not tested): in `nginx_leverage.conf`, locations that set their own `add_header` (static assets, `/api/`) do not inherit the server-level security headers, because Nginx replaces rather than merges `add_header` per level. Left unchanged.
* `deployment_guide.md` (section 12) and root `DEPLOYMENT_GUIDE.md` still show an Nginx example without gzip; a server built from those docs would not compress until the block is added there.
* Fresh page loads are the case this helps; repeat visits already avoid most downloads (30-day cache + IndexedDB candle cache from the previous change).
