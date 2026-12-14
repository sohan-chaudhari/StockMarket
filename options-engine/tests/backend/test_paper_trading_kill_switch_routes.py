"""
Tests for the paper-trading master kill-switch (config.yaml:
paper_trading_enabled) at the route level -- added 2026-07-14.

Both manual order-placement routes (POST /paper/open, POST /paper/orders/manual)
check is_paper_trading_enabled() before doing anything else, returning 403 when
disabled. Uses @wraps(f)'s __wrapped__ to call the route bodies directly inside
a Flask test_request_context, bypassing the real @auth.require_auth JWT/DB
flow entirely -- there's no existing Flask-test-client fixture for these
routes in this codebase, and building one is out of scope for this change;
this is the minimal, isolated way to test the route body itself.
"""

import os
import sys
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from flask import Flask, request

import scripts.server.routes_paper_trading as rpt

app = Flask(__name__)


def _make_conn_cm(cur):
    """A context-manager mock matching auth.get_db()'s usage pattern."""
    conn = MagicMock()
    conn.cursor.return_value = cur
    cm = MagicMock()
    cm.__enter__ = MagicMock(return_value=conn)
    cm.__exit__ = MagicMock(return_value=False)
    return cm

_OPEN_BODY = {
    "symbol": "NIFTY", "expiry": "2026-07-14", "strike": 24000,
    "option_type": "CE", "lots": 1,
}
_MANUAL_BODY = {
    **_OPEN_BODY, "limit_price": 50.0, "stoploss": 40.0, "target_price": 60.0,
}


class TestOpenPositionKillSwitch:
    def test_blocked_when_disabled(self):
        with app.test_request_context(json=_OPEN_BODY):
            request.current_user = {"user_id": "test_user"}
            with patch("scripts.server.routes_paper_trading.is_paper_trading_enabled", return_value=False):
                resp, status = rpt.open_position.__wrapped__()
        assert status == 403
        assert "disabled" in resp.get_json()["error"].lower()

    def test_not_blocked_when_enabled(self):
        # Enabled must pass the kill-switch and beta-access gate, then fail
        # for an unrelated validation reason (bad symbol) -- proves neither
        # gate unconditionally 403s when both are satisfied.
        cur = MagicMock()
        conn_cm = _make_conn_cm(cur)
        with app.test_request_context(json={**_OPEN_BODY, "symbol": "INVALID"}):
            request.current_user = {"user_id": "test_user"}
            with patch("scripts.server.routes_paper_trading.is_paper_trading_enabled", return_value=True), \
                 patch("scripts.server.routes_paper_trading.auth.get_db", return_value=conn_cm), \
                 patch("scripts.server.routes_paper_trading._user_has_beta_access", return_value=True):
                resp, status = rpt.open_position.__wrapped__()
        assert status == 400
        assert "symbol" in resp.get_json()["error"].lower()


class TestManualOrderKillSwitch:
    def test_blocked_when_disabled(self):
        with app.test_request_context(json=_MANUAL_BODY):
            request.current_user = {"user_id": "test_user"}
            with patch("scripts.server.routes_paper_trading.is_paper_trading_enabled", return_value=False):
                resp, status = rpt.place_manual_order.__wrapped__()
        assert status == 403
        assert "disabled" in resp.get_json()["error"].lower()

    def test_not_blocked_when_enabled(self):
        cur = MagicMock()
        conn_cm = _make_conn_cm(cur)
        with app.test_request_context(json={**_MANUAL_BODY, "symbol": "INVALID"}):
            request.current_user = {"user_id": "test_user"}
            with patch("scripts.server.routes_paper_trading.is_paper_trading_enabled", return_value=True), \
                 patch("scripts.server.routes_paper_trading.auth.get_db", return_value=conn_cm), \
                 patch("scripts.server.routes_paper_trading._user_has_beta_access", return_value=True):
                resp, status = rpt.place_manual_order.__wrapped__()
        assert status == 400
        assert "symbol" in resp.get_json()["error"].lower()


class TestGetConfigExposesSystemFlag:
    """GET /api/paper/config surfaces the system-wide kill-switch alongside
    the per-user settings, read-only, not part of _CONFIG_FIELDS (so PUT
    can't be used to set it -- it's controlled only by config.yaml)."""

    _CFG_ROW = {
        "auto_execute_enabled": True, "max_daily_loss_pct": 2.0, "max_drawdown_pct": 10.0,
        "max_concurrent_orders": 2, "capital_per_signal_pct": 10.0, "max_lots_per_order": 5,
        "min_signal_score": 95.0, "default_tp_pct": 20.0, "default_sl_pct": 20.0,
        "signal_cooldown_secs": 60, "auto_disabled_by_target_date": None,
    }

    def _get_config_response(self, system_enabled: bool, user_has_access: bool = True):
        cur = MagicMock()
        conn_cm = _make_conn_cm(cur)
        with app.test_request_context():
            request.current_user = {"user_id": "test_user"}
            with patch("scripts.server.routes_paper_trading.auth.get_db", return_value=conn_cm), \
                 patch("scripts.server.routes_paper_trading._get_or_create_config", return_value=self._CFG_ROW), \
                 patch("scripts.server.routes_paper_trading._user_has_beta_access", return_value=user_has_access), \
                 patch("scripts.server.routes_paper_trading.is_paper_trading_enabled", return_value=system_enabled):
                resp = rpt.get_config.__wrapped__()
        return resp.get_json()

    def test_system_enabled_true(self):
        assert self._get_config_response(True)["system_enabled"] is True

    def test_system_enabled_false(self):
        assert self._get_config_response(False)["system_enabled"] is False

    def test_system_enabled_not_in_put_whitelist(self):
        # Read-only: must never be settable via PUT /api/paper/config.
        assert "system_enabled" not in rpt._CONFIG_FIELDS

    def test_user_has_access_true(self):
        assert self._get_config_response(True, user_has_access=True)["user_has_access"] is True

    def test_user_has_access_false(self):
        assert self._get_config_response(True, user_has_access=False)["user_has_access"] is False

    def test_user_has_access_not_in_put_whitelist(self):
        assert "user_has_access" not in rpt._CONFIG_FIELDS


class TestBetaAccessGate:
    """POST routes should 403 with a 'beta access' message when the user
    has not redeemed a code (even if the kill-switch is enabled)."""

    def _blocked_by_beta(self, route_fn, body):
        cur = MagicMock()
        conn_cm = _make_conn_cm(cur)
        with app.test_request_context(json=body):
            request.current_user = {"user_id": "test_user"}
            with patch("scripts.server.routes_paper_trading.is_paper_trading_enabled", return_value=True), \
                 patch("scripts.server.routes_paper_trading.auth.get_db", return_value=conn_cm), \
                 patch("scripts.server.routes_paper_trading._user_has_beta_access", return_value=False):
                resp, status = route_fn.__wrapped__()
        return resp.get_json(), status

    def test_open_position_blocked_without_access(self):
        body, status = self._blocked_by_beta(rpt.open_position, _OPEN_BODY)
        assert status == 403
        assert "beta" in body["error"].lower()

    def test_manual_order_blocked_without_access(self):
        body, status = self._blocked_by_beta(rpt.place_manual_order, _MANUAL_BODY)
        assert status == 403
        assert "beta" in body["error"].lower()
