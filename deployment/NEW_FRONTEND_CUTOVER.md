# Production cutover to the new frontend (`<repo>/frontend`)

Prepared 2026-12-11 (Phase G). **Nothing here has been run on the server yet.** Run it yourself, in a quiet
window (after 15:30 IST or on a weekend), on the Lightsail host behind leveragx.tech.

Locally this is already done: `backend/.env` sets `FRONTEND_DIR` (new frontend) and `LOGOS_DIR` (old
`frontend/logos`), and everything was verified on http://127.0.0.1:8000.

## What changes on the server
| Piece | Today | After |
|---|---|---|
| Pages + js/css served by nginx | `/opt/leverage/frontend` | `/opt/leverage/fronted` |
| Stock logos `/logos/*.svg` | `/opt/leverage/frontend/logos` | same folder (the backend still writes new logos there) |
| Missing logo | 404 (static regex) | backend draws an initials badge |
| Backend `FRONTEND_DIR` / `LOGOS_DIR` | unset (= old folder) | `/opt/leverage/fronted` / `/opt/leverage/frontend/logos` |
| e-mail links (`FRONTEND_URL`) | check the value | `https://leveragx.tech` (verify-email.html, reset-password.html, login.html all exist in `fronted/`) |

nginx target file: `deployment/nginx_leverage.fronted.conf` (diff it against `nginx_leverage.conf`: only the two
`root` lines and a new logos location change).

## 0. Backups (on the server)
```bash
TS=$(date +%Y%m%d-%H%M)
sudo -u postgres pg_dump -Fc stock_data > ~/stock_data_$TS.dump && pg_restore -l ~/stock_data_$TS.dump | head -3
sudo cp /etc/nginx/sites-available/leverage ~/nginx_leverage_$TS.conf      # use the real site file name
cp /opt/leverage/backend/.env ~/backend_env_$TS
```

## 1. Code
Bring the repo on the server to the branch that holds this work (it also carries the backend CSRF change of
Phase D), then copy the new frontend next to the old one:
```bash
cd /opt/leverage && git fetch && git status            # deploy the same commit you tested locally
sudo mkdir -p /opt/leverage/fronted
sudo cp -r <repo>/frontend/. /opt/leverage/fronted/     # <repo> = where the server's checkout lives
sudo chown -R ubuntu:ubuntu /opt/leverage/fronted
ls /opt/leverage/fronted/index.html /opt/leverage/fronted/js/config.js
```

## 2. Backend settings (`/opt/leverage/backend/.env`)
```
FRONTEND_DIR=/opt/leverage/fronted
LOGOS_DIR=/opt/leverage/frontend/logos
FRONTEND_URL=https://leveragx.tech
```

## 3. nginx
```bash
sudo cp <repo>/deployment/nginx_leverage.fronted.conf /etc/nginx/sites-available/leverage
sudo nginx -t && sudo systemctl reload nginx
sudo systemctl restart leverage          # picks up the new .env (1 GB box: expect a slow warm-up)
```

## 4. Check (all must pass)
- `curl -sI https://leveragx.tech/js/config.js` → 200; `curl -s https://leveragx.tech/ | grep -o '<title>[^<]*'`
- `curl -sI https://leveragx.tech/logos/RELIANCE.svg` → 200; a made-up `/logos/ZZZZ.svg` → 200 (initials badge)
- In a browser, with `?mock=0` once (the choice is remembered): dashboard prices tick, a chart loads and scrolls back,
  news loads, sector tiles show stocks, login → portfolio → place / close a paper order with the TEST account,
  watchlist add / remove, a verify-email link and a reset-password link open the new pages.
- `/api/health` → 200; nginx error log quiet: `sudo tail -n 50 /var/log/nginx/error.log`

Note: `js/config.js` now defaults to live data (`useMock = false`, changed 2026-12-11); `?mock=1` still shows demo data.

## Rollback (about 1 minute)
```bash
sudo cp ~/nginx_leverage_$TS.conf /etc/nginx/sites-available/leverage && sudo nginx -t && sudo systemctl reload nginx
cp ~/backend_env_$TS /opt/leverage/backend/.env && sudo systemctl restart leverage
```
The old `/opt/leverage/frontend` folder is never modified by this cutover, so rollback is just the two files above.

## Docker (`deployment/docker-compose.yml`) path
Since the repo was flattened (2026-12-12) the image builds from the repo root: `backend/Dockerfile` copies `backend/`,
`frontend/` (the new UI) and `assets/logos/`, so the image serves the new frontend by default
(`docker compose -f deployment/docker-compose.yml up --build`). The live server uses systemd + nginx, not Docker.

## Repo layout note
The server checkout used to have the code under `StockMarket/StockMarket/`. After pulling the flattened layout, the
backend is `<repo>/backend`, the UI `<repo>/frontend`, logos `<repo>/assets/logos`: update any copy/deploy commands
(and the systemd unit's WorkingDirectory) that still point at the old nested paths.
