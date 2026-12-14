"""
Tests for routes_paper_trading._refresh_fast_path_cache_now — added
2026-07-10, found while auditing the full Model State TP/SL -> auto-execution
pipeline for staleness gaps.

Previously, PUT /orders/<id> (modify_order) set a `_force_cache_refresh` flag
on the paper trading engine, with a comment claiming this made the change
"enforced immediately" instead of waiting for the next monitoring_tick. But
monitoring_tick's own code never actually checked that flag anywhere — it
refreshes the WS fast-path cache unconditionally every 10s regardless. So a
manual TP/SL edit could still be enforced by a stale fast-path cache entry
for up to ~10s, contradicting the comment's promise. Replaced with a direct,
synchronous call to the same _refresh_position_cache the monitoring job uses.
"""

import os
import sys
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from scripts.server.routes_paper_trading import _refresh_fast_path_cache_now


def _make_conn_cm(cur):
    """A context-manager mock matching auth.get_db()'s usage pattern."""
    conn = MagicMock()
    conn.cursor.return_value = cur
    cm = MagicMock()
    cm.__enter__ = MagicMock(return_value=conn)
    cm.__exit__ = MagicMock(return_value=False)
    return cm


class TestRefreshFastPathCacheNow:
    def test_fetches_real_user_configs_not_none(self):
        """Regression: passing user_cfgs=None to _refresh_position_cache would
        silently fall back to default trailing-SL percentages for every
        cached position instead of each user's actual configured values."""
        cfg_row = {"user_id": "user_1", "trailing_sl_trigger_pct": 7.0, "trailing_sl_distance_pct": 3.0}
        cur = MagicMock()
        cur.fetchall.return_value = [cfg_row]
        conn_cm = _make_conn_cm(cur)

        mock_engine = MagicMock()
        with patch("scripts.server.auth.get_db", return_value=conn_cm), \
             patch("scripts.server.paper_trading_engine.get_paper_engine", return_value=mock_engine):
            _refresh_fast_path_cache_now()

        mock_engine._refresh_position_cache.assert_called_once()
        call_args = mock_engine._refresh_position_cache.call_args
        passed_user_cfgs = call_args.args[1]
        assert passed_user_cfgs == {"user_1": cfg_row}
        assert passed_user_cfgs is not None

    def test_uses_a_fresh_connection_not_the_route_connection(self):
        cur = MagicMock()
        cur.fetchall.return_value = []
        conn_cm = _make_conn_cm(cur)

        mock_engine = MagicMock()
        with patch("scripts.server.auth.get_db", return_value=conn_cm) as mock_get_db, \
             patch("scripts.server.paper_trading_engine.get_paper_engine", return_value=mock_engine):
            _refresh_fast_path_cache_now()

        mock_get_db.assert_called_once()

    def test_calls_refresh_position_cache_with_correct_cursor(self):
        cur = MagicMock()
        cur.fetchall.return_value = []
        conn_cm = _make_conn_cm(cur)

        mock_engine = MagicMock()
        with patch("scripts.server.auth.get_db", return_value=conn_cm), \
             patch("scripts.server.paper_trading_engine.get_paper_engine", return_value=mock_engine):
            _refresh_fast_path_cache_now()

        passed_cur = mock_engine._refresh_position_cache.call_args.args[0]
        assert passed_cur is cur

    def test_multiple_users_configs_all_included(self):
        rows = [
            {"user_id": "user_1", "trailing_sl_trigger_pct": 20.0},
            {"user_id": "user_2", "trailing_sl_trigger_pct": 5.0},
        ]
        cur = MagicMock()
        cur.fetchall.return_value = rows
        conn_cm = _make_conn_cm(cur)

        mock_engine = MagicMock()
        with patch("scripts.server.auth.get_db", return_value=conn_cm), \
             patch("scripts.server.paper_trading_engine.get_paper_engine", return_value=mock_engine):
            _refresh_fast_path_cache_now()

        passed_user_cfgs = mock_engine._refresh_position_cache.call_args.args[1]
        assert set(passed_user_cfgs.keys()) == {"user_1", "user_2"}
