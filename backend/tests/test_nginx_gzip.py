"""Static checks for the Nginx gzip configuration (nginx.conf and deployment/nginx_leverage.conf).

Compression is done at the Nginx layer only -- FastAPI has no GZipMiddleware (test_gzip_not_in_app below
guards that, because Nginx + an app-level compressor would double-compress and could put gzip bodies into
the micro-cache). Like test_nginx_security_headers.py this parses the config text instead of running Nginx;
the real behaviour (headers, ratios, 304s, WebSocket upgrade) was verified against nginx:1.27-alpine.
"""
import os
import re
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
CONFS = {
    "nginx.conf": os.path.join(ROOT, "deployment", "nginx.docker.conf"),   # the Docker nginx config (was <repo>/nginx.conf)
    "deployment/nginx_leverage.conf": os.path.join(ROOT, "deployment", "nginx_leverage.conf"),
}
MAIN_PY = os.path.join(ROOT, "backend", "main.py")


def _read(path):
    with open(path, "r", encoding="utf-8") as f:
        text = f.read()
    return re.sub(r"#[^\n]*", "", text)  # drop comments


def _directive(text, name):
    m = re.search(r"^\s*" + re.escape(name) + r"\s+([^;]+);", text, re.M)
    return m.group(1).strip() if m else None


class NginxGzipConfigTests(unittest.TestCase):
    def test_gzip_enabled_with_moderate_settings(self):
        for name, path in CONFS.items():
            t = _read(path)
            self.assertEqual(_directive(t, "gzip"), "on", name)
            self.assertIn(int(_directive(t, "gzip_comp_level")), (4, 5), name)
            self.assertGreaterEqual(int(_directive(t, "gzip_min_length")), 256, name)
            self.assertEqual(_directive(t, "gzip_vary"), "on", name)

    def test_text_types_compressed_and_binaries_excluded(self):
        for name, path in CONFS.items():
            types = _directive(_read(path), "gzip_types").split()
            for must in ("text/css", "text/javascript", "application/javascript", "application/json",
                         "application/xml", "text/xml", "image/svg+xml"):
                self.assertIn(must, types, "%s: %s missing" % (name, must))
            self.assertNotIn("*", types, name)
            for never in ("image/png", "image/jpeg", "image/gif", "image/x-icon", "image/webp",
                          "font/woff", "font/woff2", "application/octet-stream", "application/zip"):
                self.assertNotIn(never, types, "%s: %s must not be gzipped" % (name, never))

    def test_every_proxied_http_location_asks_upstream_for_plain_bodies(self):
        # Upstream must answer uncompressed so Nginx is the only compressor (no double gzip, plain micro-cache).
        for name, path in CONFS.items():
            t = _read(path)
            blocks = re.findall(r"location\s+[^{]+\{([^{}]*)\}", t)
            http_blocks = [b for b in blocks if "proxy_pass" in b and "Upgrade" not in b]
            self.assertTrue(http_blocks, name)
            for b in http_blocks:
                self.assertRegex(b, r'proxy_set_header\s+Accept-Encoding\s+""\s*;', name)

    def test_websocket_locations_not_touched(self):
        for name, path in CONFS.items():
            t = _read(path)
            for b in re.findall(r"location\s+[^{]+\{([^{}]*)\}", t):
                if "Upgrade" in b:
                    self.assertNotIn("gzip", b, name)
                    self.assertNotIn("Accept-Encoding", b, name)

    def test_gzip_not_in_app(self):
        with open(MAIN_PY, "r", encoding="utf-8") as f:
            src = f.read()
        self.assertNotIn("GZipMiddleware", src)


if __name__ == "__main__":
    unittest.main()
