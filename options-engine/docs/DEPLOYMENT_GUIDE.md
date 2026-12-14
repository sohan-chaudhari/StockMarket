# Deployment Guide — Options Trading v1

## Overview

Deploy on **AWS Lightsail** ($5/mo: 1 GB RAM, 40 GB SSD). Single server runs: PostgreSQL, Gunicorn (Flask app + background engine), Nginx (reverse proxy + static files).

**Prerequisites:** GitHub account, AWS account, domain name (techdomains or any provider), AngelOne API credentials, Telegram bot token, SMTP email credentials.

**Time:** ~1-2 hours.

---

## 1. Create Lightsail Instance

1. Go to https://lightsail.aws.amazon.com → **Create instance**
2. Settings:
   - **Location:** Mumbai (ap-south-1) — closest to India
   - **Platform:** Linux/Unix
   - **Blueprint:** OS Only → **Ubuntu 24.04 LTS**
   - **Size:** $5/month (1 GB RAM, 40 GB SSD)
   - **Instance name:** `options-trading-prod`
3. Click **Create instance**, wait ~2 min for green dot.

## 2. Static IP

Lightsail → **Networking** → **Create static IP** → attach to your instance → note the IP.

## 3. Open Firewall Ports

Instance → **Networking** → **IPv4 Firewall** → add:

| Application | Protocol | Port | Source |
|---|---|---|---|
| HTTP | TCP | 80 | 0.0.0.0/0 |
| HTTPS | TCP | 443 | 0.0.0.0/0 |

## 4. Connect via SSH

Download your key from Lightsail → **Account** → **SSH keys**, then:

```bash
ssh -i /path/to/lightsail.pem ubuntu@YOUR_STATIC_IP
```

## 5. Initial Server Setup

```bash
# Update packages
sudo apt update && sudo apt upgrade -y

# Install dependencies
sudo apt install -y python3 python3-pip python3-venv \
  postgresql postgresql-contrib nginx git certbot python3-certbot-nginx \
  nodejs npm htop

# Verify
python3 --version   # 3.10+
psql --version      # 16+
nginx -v            # 1.24+
node --version      # 20+
```

## 6. Setup PostgreSQL

```bash
sudo systemctl start postgresql
sudo systemctl enable postgresql
sudo -u postgres psql
```

Inside psql:
```sql
CREATE DATABASE options_trading_production;
CREATE USER postgres WITH PASSWORD '22140808';
GRANT ALL PRIVILEGES ON DATABASE options_trading_production TO postgres;
\q
```

Enable password auth:
```bash
sudo sed -i 's/local   all             postgres                                peer/local   all             postgres                                md5/' /etc/postgresql/16/main/pg_hba.conf
sudo systemctl restart postgresql
# Test: psql -U postgres -d options_trading_production -h localhost
```

Optimize for 1 GB RAM:
```bash
sudo sed -i \
  -e 's/^shared_buffers = .*/shared_buffers = 256MB/' \
  -e 's/^effective_cache_size = .*/effective_cache_size = 768MB/' \
  -e 's/^work_mem = .*/work_mem = 4MB/' \
  -e 's/^maintenance_work_mem = .*/maintenance_work_mem = 64MB/' \
  -e 's/^max_connections = .*/max_connections = 50/' \
  -e 's/^wal_buffers = .*/wal_buffers = 1MB/' \
  /etc/postgresql/16/main/postgresql.conf
sudo systemctl restart postgresql
```

## 7. Deploy the Code

```bash
cd /opt
sudo mkdir -p /opt/options
sudo chown ubuntu:ubuntu /opt/options
git clone git@github.com:Taksh-Shah/Options-Auto-Execution-Model-PaperTrading.git /opt/options
cd /opt/options
```

### 7.1 Python virtual env

```bash
python3 -m venv venv
source venv/bin/activate
pip install --upgrade pip setuptools wheel
pip install -e .
```

### 7.2 Environment file

```bash
nano /opt/options/.env
```

Paste (fill in your real values):
```ini
# Database
DB_PASSWORD=22140808

# AngelOne API
ANGEL_API_KEY=your_angel_api_key
ANGEL_CLIENT_ID=your_angel_client_id
ANGEL_PASSWORD=your_angel_password
ANGEL_TOTP_SECRET=your_angel_totp_secret

# Telegram
TELEGRAM_BOT_TOKEN=your_telegram_bot_token
TELEGRAM_CHAT_ID=your_telegram_chat_id

# Authentication (generate with: python -c "import secrets; print(secrets.token_hex(32))")
JWT_SECRET_KEY=your_generated_key

# Email
SMTP_SERVER=smtp.gmail.com
SMTP_PORT=587
SENDER_EMAIL=your_email@gmail.com
SENDER_PASSWORD=your_app_password

# Override app environment
APP_ENV=production
```

### 7.3 Config symlink

```bash
cd /opt/options/config
ln -sf production.yaml config.yaml
```

### 7.4 Add production domain to CORS

Edit `config/config.yaml` and add your production domain to `server.cors_origins`:
```yaml
server:
  cors_origins:
    - http://localhost:5173
    - http://localhost:5001
    - https://yourdomain.com
    - https://www.yourdomain.com
```

### 7.5 Create directories + init DB

```bash
cd /opt/options
mkdir -p logs data
source venv/bin/activate
python scripts/setup_database.py
```

### 7.6 Build frontend

```bash
cd /opt/options/frontend
npm ci
npm run build
# Output goes to frontend/dist/
```

## 8. Setup Nginx

```bash
sudo rm -f /etc/nginx/sites-enabled/default
sudo nano /etc/nginx/sites-available/options
```

Paste (replace `yourdomain.com` with your actual domain):
```nginx
server {
    listen 80;
    server_name yourdomain.com www.yourdomain.com;

    client_max_body_size 10M;

    # ── Static files (frontend build) ─────────────────
    location / {
        root /opt/options/frontend/dist;
        index index.html;
        try_files $uri $uri/ /index.html;
        add_header Cache-Control "public, max-age=3600";
    }

    # ── API proxy to Gunicorn ─────────────────────────
    location /api/ {
        proxy_pass http://127.0.0.1:5001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Accel-Buffering no;   # Required for SSE
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 86400s;                # SSE stays open
    }

    # ── Health check ──────────────────────────────────
    location /health {
        access_log off;
        return 200 "healthy\n";
        add_header Content-Type text/plain;
    }
}
```

Enable:
```bash
sudo ln -s /etc/nginx/sites-available/options /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

## 9. SSL via Certbot

```bash
sudo certbot --nginx -d yourdomain.com -d www.yourdomain.com
```

Follow prompts (enter email, agree, choose redirect HTTP→HTTPS).
Verify auto-renewal:
```bash
sudo certbot renew --dry-run
```

## 10. Setup Domain DNS

With **techdomains** or any DNS provider:
1. Go to your DNS management panel
2. Add **A records** pointing to your Lightsail static IP:

| Type | Name | Value |
|------|------|-------|
| A | `@` | `YOUR_STATIC_IP` |
| A | `www` | `YOUR_STATIC_IP` |

Wait 1-10 min for DNS propagation. Test: `ping yourdomain.com`

## 11. Systemd Service (auto-start)

> **Timezone (verified 2026-11-02):** the instance runs **`Etc/UTC`** and the
> service sets no `TZ`. That is supported by the application (all freshness
> maths goes through `src/utils/clock.py`, and the DB session timezone is pinned
> to `Asia/Kolkata` by the connection pool), but do **not** "fix" it by setting
> `TZ=Asia/Kolkata` without re-running the freshness tests — the two are
> deliberately decoupled.

```bash
sudo nano /etc/systemd/system/options-trading.service
```

```ini
[Unit]
Description=Options Trading App
After=network.target postgresql.service
Wants=postgresql.service

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/opt/options
EnvironmentFile=/opt/options/.env
ExecStart=/opt/options/venv/bin/gunicorn scripts.server.wsgi:app -c gunicorn_config.py
Restart=always
RestartSec=5
# Gunicorn writes its own access/error logs (configured in gunicorn_config.py).
# Do NOT add StandardOutput/StandardError here — it duplicates writes and
# bypasses the RotatingFileHandler / logrotate pipeline.

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable options-trading
sudo systemctl start options-trading
sudo systemctl status options-trading  # Should show active (running)
```

Troubleshoot:
```bash
sudo journalctl -u options-trading -n 50 --no-pager
```

## 12. Log Rotation Setup

The app uses `RotatingFileHandler` (10 MB per file, 2 backups → ~30 MB max for `trading.log`).
Gunicorn access/error logs are rotated externally via `logrotate`.

### 12.1 Install logrotate config (one-time)

```bash
sudo cp /opt/options/deploy/logrotate/options-trading /etc/logrotate.d/options-trading
sudo logrotate --debug /etc/logrotate.d/options-trading  # verify no errors
```

This rotates gunicorn logs daily, keeps 7 days, and compresses old ones.
The deploy script (`deploy/deploy.sh`) copies this file automatically on every deploy.

### 12.2 Verify rotation works

```bash
# Force a test rotation (dry run)
sudo logrotate --debug /etc/logrotate.d/options-trading

# Check current log sizes
du -sh /opt/options/logs/*
```

### 12.3 Expected log sizes (steady state)

| File | Max size | Retention |
|------|----------|-----------|
| `trading.log` | ~10 MB active + 2 × 10 MB rotated | max 30 MB |
| `server.json` | ~10 MB active + 2 × 10 MB rotated | max 30 MB |
| `gunicorn.access.log` | ~10 MB/day | 7 days via logrotate |
| `gunicorn.error.log` | ~1 MB/day | 7 days via logrotate |
| **Total** | | **~120 MB** |

## 13. Verify

```bash
# API health check
curl https://yourdomain.com/api/health

# Watch logs
tail -f /opt/options/logs/trading.log
```

## 14. Deploying Updates (future)

```bash
cd /opt/options
bash deploy/deploy.sh
```

> **Migrations:** `deploy/deploy.sh` currently runs `scripts/setup_database.py`
> (base schema only), **not** `alembic upgrade head`. Run migrations explicitly
> after a pull that adds a revision:
> ```bash
> cd /opt/options && source venv/bin/activate && alembic upgrade head
> ```
> `tests/test_deploy_configs.py::test_deploy_alembic_upgrade` asserts this should
> be part of the script — it is a known gap.
>
> **Probes:** point uptime monitoring at `/api/health` (liveness; 200 while the
> app serves) and alert on `/api/ready` (503 when the feed or a breaker is off).
> Before 2026-11-02 `/api/health` returned 503 for any non-ideal state, so it was
> permanently red after hours.

Or manually:
```bash
cd /opt/options
git pull origin main
source venv/bin/activate
pip install -e .
cd frontend && npm ci && npm run build && cd ..
sudo systemctl restart options-trading
```

## 15. Cost Summary

| Item | Cost |
|---|---|
| Lightsail $5 instance | $5/mo |
| Static IP | Free |
| Domain (techdomains) | ~$10-15/yr |
| SSL (Let's Encrypt) | Free |
| **Total** | **~$5-6/mo** |

## 16. Troubleshooting

**App won't start:** `sudo journalctl -u options-trading -n 50`
- `.env` missing or wrong values
- PostgreSQL not running: `sudo systemctl start postgresql`
- DB not created: re-run `python scripts/setup_database.py`

**502 Bad Gateway:** Gunicorn not running → `sudo systemctl restart options-trading`

**SSL expired:** `sudo certbot renew && sudo systemctl reload nginx`

**Disk full:**

```bash
du -sh /opt/options/logs/*          # check log sizes
sudo logrotate --force /etc/logrotate.d/options-trading  # force rotation
```

If logs are still huge, the app's `RotatingFileHandler` may have stalled due to the previous deduplication issue. Delete old logs safely (app will recreate):

```bash
sudo systemctl stop options-trading
rm -f /opt/options/logs/trading.log.* /opt/options/logs/server.json.*
sudo systemctl start options-trading
```

Git-pulled the latest code first (the deduplication fix prevents recurrence):

---

## 17. Architecture

```
Internet → Cloudflare/DNS
    │
    ▼
Nginx (443/80) ──┬── /*           → frontend/dist/ (static)
                  └── /api/*       → Gunicorn :5001
                                     └── PostgreSQL :5432
                                     └── AngelOne WS (background thread)
```


## 18. Reproducible Deployment

### Pinned dependencies

The following files in `deploy/` capture every dependency of the current working server:

| File | Purpose | Install command |
|------|---------|----------------|
| `deploy/requirements-locked.txt` | Python packages with exact versions | `pip install -r deploy/requirements-locked.txt` |
| `deploy/frontend-packages.txt` | Node.js packages (reference only) | `npm ci` (uses `package-lock.json`) |
| `deploy/system-packages.txt` | System packages | `sudo apt install -y $(cat deploy/system-packages.txt)` |
| `deploy/system-versions.txt` | Tool version snapshot | Reference only |
| `deploy/gunicorn_config.py` | Gunicorn worker configuration | Copied to project root |
| `deploy/nginx/options-trading.conf` | Nginx site configuration | Symlinked to `/etc/nginx/sites-enabled/` |

### Fresh server setup (condensed)

Use the full guide above for details; this is a quick reference for a repeatable deploy:

```bash
# 1. System packages
sudo apt update && sudo apt install -y python3 python3-pip python3-venv   postgresql postgresql-contrib nginx git certbot python3-certbot-nginx   nodejs npm htop

# 2. Clone and setup
cd /opt && sudo mkdir -p options && sudo chown ubuntu:ubuntu options
git clone git@github.com:Taksh-Shah/Options-Auto-Execution-Model-PaperTrading.git /opt/options
cd /opt/options
python3 -m venv venv && source venv/bin/activate
pip install -r deploy/requirements-locked.txt

# 3. Frontend
cd frontend && npm ci && npm run build && cd ..

# 4. Config
cp deploy/gunicorn_config.py .
sudo cp deploy/nginx/options-trading.conf /etc/nginx/sites-available/options
sudo ln -s /etc/nginx/sites-available/options /etc/nginx/sites-enabled/

# 5. Database, SSL, systemd — see sections 6, 9, 11 above
```