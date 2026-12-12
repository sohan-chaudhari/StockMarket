# LEVERAGE

Indian stock-market paper-trading and charting platform: a FastAPI + PostgreSQL backend with the AngelOne live
feed, a vanilla-JS frontend served by that backend, and a separate news / sentiment service.

## Layout

```
leverage-dev/
├── backend/            FastAPI app (main.py), routers, services, Alembic + SQL migrations, tests/
├── frontend/           the web UI the backend serves (plain HTML/CSS/JS, no build step)
├── news-sentiment/     News Sentiment service (FastAPI, FinBERT, Playwright scrapers) on port 8003
├── assets/logos/       stock logos served at /logos/<SYMBOL>.svg (the backend also writes new ones here)
├── deployment/         nginx configs, docker-compose.yml, production cutover guide, server scripts
├── scripts/            setup_db.py; scripts/legacy/ = old one-off tools kept for reference
├── docs/               architecture reports, setup guides, diagrams (docs/legacy/ = superseded copies)
├── frontend-legacy/    the previous frontend (not served any more)
├── start_all.py        starts the backend (8000) and the news service (8003)
├── AGENTS.md           session-by-session change log
└── .venv/              local Python environment (not in git; see .venv-requirements.lock.txt)
```

## Run locally

1. Python environment (once):
   ```powershell
   py -3.13 -m venv .venv
   .venv\Scripts\python.exe -m pip install -r .venv-requirements.lock.txt --extra-index-url https://download.pytorch.org/whl/cpu
   ```
2. Settings: `backend/.env` (database, JWT, AngelOne keys; `FRONTEND_DIR` / `LOGOS_DIR` default to
   `frontend/` and `assets/logos/`) and `news-sentiment/.env`. Neither is in git.
3. Start both services:
   ```powershell
   .venv\Scripts\python.exe start_all.py
   ```
   Open http://127.0.0.1:8000 (the UI and `/api/*` share one origin).

## Tests

```powershell
cd backend
..\.venv\Scripts\python.exe -m pytest -q tests
```

After changing any `frontend/js` or `frontend/css` file, run `python frontend/tools/bump-version.py` so browsers load it.

## Deploying

The production server (Lightsail, nginx + systemd) is described in `docs/DEPLOYMENT_GUIDE.md`; switching it to the
new frontend is `deployment/NEW_FRONTEND_CUTOVER.md`.
