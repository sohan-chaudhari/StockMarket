"""SEC-01 for the frontend that is actually served (<repo>/frontend): the login JWT must never reach page JavaScript.

The session lives in an HttpOnly cookie set by /api/auth/login. Page code must not read, store or send the token:
no `access_token`, no `Authorization: Bearer`, nothing token-like in local / session storage, the user WebSocket
authenticates with the cookie (it sends an empty token), and API calls go same-origin with cookies + the CSRF header.
(test_sec01_browser_token_exposure.py keeps the same checks for the old frontend in frontend-legacy/.)
"""
import re
import unittest
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[2] / "frontend"
VENDOR = {"lightweight-charts.js"}          # third-party bundle, not our code


def _sources():
    files = [p for p in FRONTEND.rglob("*") if p.suffix in (".js", ".html") and p.name not in VENDOR]
    return {p: p.read_text(encoding="utf-8", errors="replace") for p in files}


class NewFrontendTokenExposureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.src = _sources()

    def test_frontend_is_present(self):
        self.assertTrue((FRONTEND / "index.html").is_file(), f"expected the served frontend at {FRONTEND}")
        self.assertGreater(len(self.src), 10)

    def test_no_access_token_anywhere(self):
        offenders = sorted(p.name for p, t in self.src.items() if "access_token" in t)
        self.assertEqual(offenders, [], f"files referencing access_token: {offenders}")

    def test_no_bearer_authorization_header(self):
        offenders = sorted(p.name for p, t in self.src.items() if re.search(r"Bearer\s|['\"]Authorization['\"]", t))
        self.assertEqual(offenders, [], f"files building an Authorization / Bearer header: {offenders}")

    def test_nothing_token_like_is_stored_in_web_storage(self):
        pat = re.compile(r"(?:local|session)Storage\.setItem\(\s*[^,]*(?:token|jwt|auth)[^,]*,", re.I)
        offenders = sorted(p.name for p, t in self.src.items() if pat.search(t))
        self.assertEqual(offenders, [], f"files storing a token-like key in web storage: {offenders}")

    def test_signed_in_marker_holds_no_secret(self):
        ds = (FRONTEND / "js" / "data-service.js").read_text(encoding="utf-8")
        self.assertIn("global.localStorage.setItem(MARK, '1')", ds, "the signed-in marker must be a constant, never the token")

    def test_user_socket_authenticates_with_the_cookie(self):
        lf = (FRONTEND / "js" / "live-feed.js").read_text(encoding="utf-8")
        self.assertIn("sock.send(JSON.stringify({ token: '' }))", lf)
        sent = re.findall(r"JSON\.stringify\(\{\s*token:\s*([^,}\s]+)", lf)
        self.assertTrue(sent and all(v == "''" for v in sent), f"socket token values must all be '': {sent}")

    def test_api_calls_are_same_origin_with_csrf(self):
        api = (FRONTEND / "js" / "api.js").read_text(encoding="utf-8")
        self.assertIn("credentials: 'same-origin'", api)
        self.assertIn("headers['X-CSRF-Token'] = token", api)


if __name__ == "__main__":
    unittest.main()
