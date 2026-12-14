#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────
# Deploy options-trading to production (AWS Lightsail)
# ─────────────────────────────────────────────────────────────────────
# Usage:
#   bash deploy/deploy.sh              # deploy main branch
#
# Prerequisites (one-time — see DEPLOYMENT_GUIDE.md):
#   1. AWS Lightsail Ubuntu 24.04 instance with static IP
#   2. Domain A-record pointing to static IP
#   3. SSH access configured
#   4. PostgreSQL, Nginx, Python 3.10+, Node 20+ installed
#   5. /opt/options/ cloned from git
#   6. production.yaml symlinked to config.yaml
#   7. .env populated with secrets
#   8. SSL cert obtained via certbot
#   9. systemd service created
# ─────────────────────────────────────────────────────────────────────

set -euo pipefail

APP_DIR="/opt/options"
VENV_DIR="$APP_DIR/venv"
LOG_DIR="$APP_DIR/logs"
BRANCH="${1:-main}"

echo "=== Deploying options-trading ($BRANCH) ==="
echo "Started at: $(date)"

cd "$APP_DIR"

# 1. Pull latest code
git fetch origin
git checkout "$BRANCH"
git pull origin "$BRANCH"

# 2. Install/update Python dependencies
source "$VENV_DIR/bin/activate"
pip install --no-cache-dir -e .

# 3. Build frontend
cd "$APP_DIR/frontend"
npm ci
npm run build

# 4. Ensure config symlink
cd "$APP_DIR/config"
if [ ! -f config.yaml ]; then
    ln -sf production.yaml config.yaml
    echo "Symlinked production.yaml -> config.yaml"
fi

# 5. Run database migrations
cd "$APP_DIR"
source "$VENV_DIR/bin/activate"
python scripts/setup_database.py

# 6. Install logrotate config (idempotent, safe to run every deploy)
sudo cp "$APP_DIR/deploy/logrotate/options-trading" /etc/logrotate.d/options-trading

# 7. Ensure log directories
mkdir -p "$LOG_DIR"

# 8. Restart application (systemd)
sudo systemctl restart options-trading

echo "=== Deploy complete ==="
echo "Finished at: $(date)"
sudo systemctl status options-trading --no-pager | head -15
