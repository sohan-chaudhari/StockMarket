"""Phase 7 — UI transparency and operations.

Failure → fix mapping:
  * test_asof_*            — the age was frozen at response time (F1)
  * test_paper_chain_*     — the ticket loaded the chain once, no age (F7)
  * test_stale_autofill_*  — a stale premium became limit/SL/TP (F7)
  * test_unknown_price_*   — missing LTP rendered as ₹0 / 0.00% (F6)
  * test_labels_*          — hardcoded "live" claims (F7)
  * test_streaming_*       — the badge proved a socket, not ticks (F8)
  * test_panels_*          — diagnostic panels vanished on error (F9)
  * test_health_*          — 503 for non-fatal degradation (H6)
  * test_retention_*       — history tables were never pruned (G8)
  * test_gunicorn_*        — 4 threads for lifetime SSE (H2)
"""

import inspect
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

REPO = Path(__file__).parent.parent.parent
FE = REPO / "frontend" / "src"


def _read(rel):
    return (FE / rel).read_text(encoding="utf-8")


class TestAsOfTicking:
    def test_age_is_recomputed_locally(self):
        src = _read("components/ui/Provenance.jsx")
        assert "setInterval" in src
        assert "Date.parse(asOf)" in src
        assert "liveAge" in src

    def test_state_is_shown(self):
        src = _read("components/ui/Provenance.jsx")
        assert "state.toLowerCase()" in src


class TestPaperChainFreshness:
    def test_chain_is_polled_while_visible(self):
        src = _read("features/paper-trading/PaperTradingPanel.jsx")
        assert "pollWhileVisible(() => loadChain(symbol), 5000)" in src

    def test_chain_age_is_displayed(self):
        src = _read("features/paper-trading/PaperTradingPanel.jsx")
        assert "chainAge" in src and "old" in src

    def test_stale_chain_does_not_autofill(self):
        src = _read("features/paper-trading/PaperTradingPanel.jsx")
        assert "_freshEnough" in src
        assert "chainAgeSecs <= 60" in src

    def test_backend_returns_chain_age_and_state(self):
        import scripts.server.routes_paper_trading as rpt

        src = inspect.getsource(rpt.get_options_chain)
        assert '"as_of"' in src and '"age_secs"' in src and '"state"' in src


class TestUnknownPrice:
    def test_missing_ltp_yields_null_pnl(self):
        import scripts.server.routes_paper_trading as rpt

        row = {"id": 1, "orderid": "X", "symbol": "NIFTY", "strikeprice": 23000,
               "optiontype": "CE", "fill_price": 100.0, "lots": 1, "lotsize": 65,
               "expirydate": "03-NOV-2026", "stoploss": 80, "target_price": 130,
               "order_source": "ALGO"}
        with patch.object(rpt, "_get_live_ltp", return_value=None):
            out = rpt._row_to_position(row)
        assert out["current_price"] is None
        assert out["pnl"] is None
        assert out["pnl_pct"] is None
        assert out["current_value"] is None

    def test_known_ltp_still_computes_pnl(self):
        import scripts.server.routes_paper_trading as rpt

        row = {"id": 1, "orderid": "X", "symbol": "NIFTY", "strikeprice": 23000,
               "optiontype": "CE", "fill_price": 100.0, "lots": 1, "lotsize": 65,
               "expirydate": "03-NOV-2026", "stoploss": 80, "target_price": 130,
               "order_source": "ALGO"}
        with patch.object(rpt, "_get_live_ltp", return_value=120.0):
            out = rpt._row_to_position(row)
        assert out["pnl"] == 1300.0
        assert out["pnl_pct"] == 20.0


class TestHonestLabels:
    def test_no_live_prices_claim_on_ticket(self):
        src = _read("features/paper-trading/PaperTradingPanel.jsx")
        assert "Simulated options · live prices" not in src
        assert "paper money" in src

    def test_chain_header_not_hardcoded_live(self):
        src = _read("features/analytics/sections/ChainAnalyticsSection.jsx")
        assert "Near Month (Live)" not in src
        assert "chain_freshness" in src


class TestStreamingBadge:
    def test_requires_a_recent_tick(self):
        src = _read("features/market-context/GlobalMarketHeader.jsx")
        assert "lastTickAt" in src
        assert "< 15000" in src

    def test_store_tracks_last_tick(self):
        assert "lastTickAt" in _read("stores/marketStore.js")
        assert "lastTickAt: Date.now()" in _read("App.jsx")


class TestPanelsDegrade:
    def test_exec_status_panel_warns_instead_of_hiding(self):
        src = _read("features/paper-trading/ExecStatusPanel.jsx")
        assert "Execution status unavailable" in src

    def test_diagnostic_panel_warns_instead_of_hiding(self):
        src = _read("features/paper-trading/SignalDiagnosticPanel.jsx")
        assert "Signal diagnostics unavailable" in src


class TestHealthSemantics:
    def test_health_is_liveness_and_reports_basis(self):
        import scripts.server.routes_health as rh

        src = inspect.getsource(rh.register_routes)
        assert '"basis"' in src
        assert "components_ok else 503" in src
        assert "/api/ready" in src

    def test_readiness_is_strict(self):
        import scripts.server.routes_health as rh

        src = inspect.getsource(rh.register_routes)
        assert 'code = 200 if payload.get("status") == "ok" else 503' in src


class TestRetention:
    def test_cleanup_history_exists_and_covers_tables(self):
        from src.database.db_manager import DatabaseManager

        assert hasattr(DatabaseManager, "cleanup_history")
        tables = {t for t, _, _ in DatabaseManager._HISTORY_TABLES}
        assert {"strike_oi_history", "gex_history", "eife_history",
                "market_data", "futures_oi_history"} <= tables

    def test_cleanup_is_scheduled(self):
        import scripts.server.app_factory as af

        src = inspect.getsource(af.create_app)
        assert "cleanup_history" in src


class TestGunicornSseCapacity:
    def test_threads_raised_for_long_lived_sse(self):
        src = (REPO / "gunicorn_config.py").read_text(encoding="utf-8")
        assert 'GUNICORN_THREADS", "32"' in src
        assert "max_requests" in src and "100000" in src
