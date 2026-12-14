import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))


NGINX_CONF = Path(__file__).parent.parent / "deploy" / "nginx" / "options-trading.conf"


def _read_conf():
    return NGINX_CONF.read_text(encoding="utf-8") if NGINX_CONF.exists() else ""


class TestNginxStaticServing:
    def test_nginx_config_exists(self):
        assert NGINX_CONF.exists(), "Nginx config file missing"

    def test_static_root_points_to_dist(self):
        conf = _read_conf()
        assert "frontend/dist" in conf, "Nginx root must point to frontend/dist"

    def test_spa_fallback_present(self):
        conf = _read_conf()
        assert "try_files $uri $uri/ /index.html" in conf, (
            "Nginx must have SPA fallback for React Router"
        )

    def test_assets_cache_headers(self):
        conf = _read_conf()
        assert "/assets/" in conf, "Nginx must have location /assets/ for cache headers"
        assert "expires 1y" in conf
        assert "immutable" in conf

    def test_api_not_served_as_static(self):
        conf = _read_conf()
        assert "location /api/" in conf, "Nginx must proxy /api/ to gunicorn"
        assert "proxy_pass" in conf, "/api/ must be proxied, not served as static"
