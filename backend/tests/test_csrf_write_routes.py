"""Every cookie-authenticated write route the browser can call must carry the CSRF double-submit check.

Added with the new-frontend cutover (Phase D, 2026-12-11): DELETE /api/watchlist/remove,
POST /api/trade/close-position, POST /api/trade/set-limits and the legacy /api/trade/open and
/api/trade/close had no CSRF dependency while every other write route did.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import main  # noqa: E402

CSRF_CHECKS = {"validate_csrf", "_csrf"}

MUST_HAVE_CSRF = {
    ("DELETE", "/api/watchlist/remove"),
    ("POST", "/api/trade/close-position"),
    ("POST", "/api/trade/set-limits"),
    ("POST", "/api/trade/place-order"),
    ("POST", "/api/watchlist/add"),
    ("POST", "/api/trade/open"),
    ("POST", "/api/trade/close"),
}


def _dependency_names(route):
    names = set()
    stack = list(route.dependant.dependencies)
    while stack:
        dep = stack.pop()
        if dep.call is not None:
            names.add(getattr(dep.call, "__name__", ""))
        stack.extend(dep.dependencies)
    return names


class CsrfWriteRoutesTest(unittest.TestCase):
    def test_write_routes_validate_csrf(self):
        found = {}
        for route in main.app.routes:
            methods = getattr(route, "methods", None) or set()
            for m in methods:
                key = (m, getattr(route, "path", ""))
                if key in MUST_HAVE_CSRF:
                    found[key] = _dependency_names(route)
        missing_routes = MUST_HAVE_CSRF - set(found)
        self.assertFalse(missing_routes, f"routes not registered: {sorted(missing_routes)}")
        without = sorted(k for k, deps in found.items() if not (deps & CSRF_CHECKS))
        self.assertEqual(without, [], f"write routes without a CSRF check: {without}")


if __name__ == "__main__":
    unittest.main()
