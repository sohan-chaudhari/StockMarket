import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

DEPLOY_DIR = Path(__file__).parent.parent / "deploy"


# ── Supervisor config tests ──────────────────────────────────────────

SUPERVISOR_CONF = DEPLOY_DIR / "supervisor" / "options-trading.conf"


def _read_supervisor():
    return SUPERVISOR_CONF.read_text(encoding="utf-8") if SUPERVISOR_CONF.exists() else ""


class TestSupervisorConfig:
    def test_supervisor_config_exists(self):
        assert SUPERVISOR_CONF.exists()

    def test_supervisor_command_uses_wsgi(self):
        conf = _read_supervisor()
        assert "wsgi:app" in conf
        assert "gunicorn" in conf

    def test_supervisor_autorestart_enabled(self):
        conf = _read_supervisor()
        assert "autorestart=true" in conf

    def test_supervisor_log_rotation(self):
        conf = _read_supervisor()
        assert "stdout_logfile_maxbytes=" in conf
        assert "stdout_logfile_backups=" in conf
        assert "stderr_logfile_maxbytes=" in conf
        assert "stderr_logfile_backups=" in conf

    def test_supervisor_stopwaitsecs_matches_gunicorn(self):
        conf = _read_supervisor()
        assert "stopwaitsecs=30" in conf

    def test_supervisor_has_stopasgroup(self):
        conf = _read_supervisor()
        assert "stopasgroup=true" in conf
        assert "killasgroup=true" in conf


# ── Nginx config tests ───────────────────────────────────────────────

NGINX_CONF = DEPLOY_DIR / "nginx" / "options-trading.conf"


def _read_nginx():
    return NGINX_CONF.read_text(encoding="utf-8") if NGINX_CONF.exists() else ""


class TestNginxConfig:
    def test_nginx_config_exists(self):
        assert NGINX_CONF.exists()

    def test_nginx_api_proxy_to_localhost_5001(self):
        conf = _read_nginx()
        assert "127.0.0.1:5001" in conf or "options_api" in conf

    def test_nginx_proxy_buffering_off(self):
        conf = _read_nginx()
        assert "proxy_buffering off" in conf

    def test_nginx_ssl_listen(self):
        conf = _read_nginx()
        assert "listen 443 ssl" in conf

    def test_nginx_http_redirect(self):
        conf = _read_nginx()
        assert "return 301 https://" in conf


# ── Deploy script tests ──────────────────────────────────────────────

DEPLOY_SCRIPT = DEPLOY_DIR / "deploy.sh"


def _read_deploy():
    return DEPLOY_SCRIPT.read_text(encoding="utf-8") if DEPLOY_SCRIPT.exists() else ""


class TestDeployScript:
    def test_deploy_script_exists(self):
        assert DEPLOY_SCRIPT.exists()

    def test_deploy_set_euo(self):
        script = _read_deploy()
        assert "set -euo pipefail" in script

    def test_deploy_git_pull(self):
        script = _read_deploy()
        assert "git pull" in script

    def test_deploy_pip_install(self):
        script = _read_deploy()
        assert "pip install" in script

    def test_deploy_frontend_build(self):
        script = _read_deploy()
        assert "npm run build" in script

    def test_deploy_alembic_upgrade(self):
        script = _read_deploy()
        assert "alembic upgrade head" in script

    def test_deploy_config_check(self):
        script = _read_deploy()
        assert "config/config.yaml" in script

    def test_deploy_supervisor_restart(self):
        script = _read_deploy()
        assert "supervisorctl restart" in script

    def test_deploy_log_dir(self):
        script = _read_deploy()
        assert "LOG_DIR" in script or "mkdir -p" in script
