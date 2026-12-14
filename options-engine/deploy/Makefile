# ─────────────────────────────────────────────────────────────────────
# Common deployment commands for options-trading
# ─────────────────────────────────────────────────────────────────────
# Usage:  make <target>
# ─────────────────────────────────────────────────────────────────────

.PHONY: deploy status logs error-logs restart stop test ssh

deploy:
	bash deploy/deploy.sh

status:
	supervisorctl status

logs:
	tail -f /opt/options-trading/logs/gunicorn.access.log

error-logs:
	tail -f /opt/options-trading/logs/gunicorn.error.log

restart:
	supervisorctl restart options-trading

stop:
	supervisorctl stop options-trading

test:
	cd /opt/options-trading && python -m pytest -v --tb=short -x

ssh:
	ssh -t ubuntu@$$("cat /opt/options-trading/deploy/.ec2_host" 2>/dev/null || echo "localhost")
