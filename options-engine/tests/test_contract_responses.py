"""Contract tests: validate every JSON API endpoint returns the expected response shape."""

from __future__ import annotations

import sys
import threading
from datetime import datetime
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

from tests.response_models import (
    AlphaMetricsResponse,
    AuthErrorResponse,
    AuthMessageResponse,
    FiiDataResponse,
    FocusTokenResponse,
    FullIndexHistoryResponse,
    GlobalMarketsResponse,
    HealthResponse,
    HistoryResponse,
    InstrumentsResponse,
    MeResponse,
    OptionChainResponse,
    PingResponse,
    PollingStatusResponse,
    PriceConsistencyResponse,
    SignalArchiveResponse,
    SignalsResponse,
    SignupResponse,
    StatusResponse,
)

# ═══════════════════════════════════════════════════════════════════════
# Mock data seeders
# ═══════════════════════════════════════════════════════════════════════


def _make_vix_df() -> pd.DataFrame:
    return pd.DataFrame({
        "time": pd.date_range("2024-01-01", periods=10, freq="D"),
        "open": np.random.uniform(13, 15, 10),
        "high": np.random.uniform(14, 16, 10),
        "low": np.random.uniform(12, 14, 10),
        "close": np.random.uniform(13, 15, 10),
    })


def _make_nifty_ohlc() -> pd.DataFrame:
    return pd.DataFrame({
        "time": pd.date_range("2024-01-01", periods=250, freq="h"),
        "open": np.random.uniform(23000, 24000, 250),
        "high": np.random.uniform(23100, 24100, 250),
        "low": np.random.uniform(22900, 23900, 250),
        "close": np.random.uniform(23000, 24000, 250),
    })


def _make_greeks_chain() -> list[dict]:
    return [
        {
            "strikePrice": 23400,
            "optionType": "PE",
            "ltp": 50.0,
            "expiry": "2024-01-25",
            "delta": -0.3,
            "gamma": 0.01,
            "theta": -0.5,
            "vega": 0.2,
            "iv": 14.5,
        },
        {
            "strikePrice": 23500,
            "optionType": "CE",
            "ltp": 45.0,
            "expiry": "2024-01-25",
            "delta": 0.35,
            "gamma": 0.01,
            "theta": -0.4,
            "vega": 0.18,
            "iv": 14.0,
        },
    ]


def _make_latest_signal() -> dict:
    return {
        "tier": "A",
        "total_score": 75,
        "adaptive_threshold": 50,
        "breakdown": {
            "regime": 20, "base_score": 30, "iv_adj": 5, "iv_context": "NORMAL",
            "structure_quality": 10, "theta": 5, "oi_score": 5, "atr_value": 0.5, "inst_flow": 0,
        },
        "hybrid_adx": {"adx_15m": 25, "adx_5m": 30, "trend_strength": "MODERATE", "is_confirmed": True},
        "trade_type": "BUY", "strike_distance": "1SD",
        "market_story": {"today_open": 23400, "today_low": 23350, "today_high": 23500},
        "institutional_flow": {},
        "index_smc": {},
        "theta_score": 0, "theta_recommendation": None,
        "spread_details": {}, "trend_momentum": {}, "hysteresis_status": {},
        "risk_reward": {}, "exhaustion": {}, "vix_context": {},
        "entry_prices": {}, "exit_strategy": {}, "key_levels": {},
        "oi_details": {},
        "tuesday_decay_projection": None,
    }


def _seed_cache(cache):
    cache._sse_event = threading.Event()
    cache.lock = threading.Lock()
    cache.vix_ohlc = _make_vix_df()
    cache.next_day_prediction = {"direction": "UP", "confidence": 60}
    cache.gift_nifty_ltp = 23450.0
    cache.gift_nifty_premium = -50.0
    cache.fii_data = {"nifty_close": 23400}
    cache.last_fii_fetch = datetime.now()
    cache.greeks_chain = _make_greeks_chain()
    cache.live_prices = {}
    cache.live_prices_update_count = 0
    # Per-symbol cache
    sc = MagicMock()
    sc.spot_ltp = 23500.0
    sc.daily_high = 23600.0
    sc.daily_low = 23400.0
    sc.daily_date = datetime.now().date()
    sc.ohlc = _make_nifty_ohlc()
    sc.nifty_15m = pd.DataFrame()
    sc.nifty_1h = pd.DataFrame()
    sc.latest_signal = _make_latest_signal()
    sc.oi_microstructure = {
        "max_call_oi_strike": 23500, "max_put_oi_strike": 23400,
        "call_put_ratio": 0.8, "concentration_pct": 15,
        "buildup_interpretation": "NEUTRAL", "migration_direction": "STABLE",
        "migration_velocity": 0,
    }
    sc.greeks_chain = _make_greeks_chain()
    sc.decision_logs = []
    sc.greeks_status = "READY"
    sc.focused_token = None
    sc.options_smc = {}
    sc.last_fetch_time = {
        "nifty_5m": datetime.now(), "vix": datetime.now(),
        "greeks": datetime.now(), "options": datetime.now(),
    }
    cache.symbols = {"NIFTY": sc}


def _seed_engine(engine, cache):
    engine.current_regime = "BULLISH"
    engine.api_client = MagicMock()
    engine.api_client.get_active_expiries.return_value = ["2024-01-25", "2024-02-25"]
    engine.db = MagicMock()
    engine.db.get_latest_candle_time.return_value = datetime.now()
    engine.db.get_optimized_ohlc.return_value = pd.DataFrame()
    engine.db.execute_query.return_value = []
    engine.db.get_signal_history.return_value = []
    engine.global_smc = {"major_obs": []}
    engine.supported_indices = {"NIFTY": "99926000", "BANKNIFTY": "99926009"}
    engine.ticker_map = {"NIFTY": 1, "BANKNIFTY": 2}
    engine.position_manager = MagicMock()


# ═══════════════════════════════════════════════════════════════════════
# Fixtures
# ═══════════════════════════════════════════════════════════════════════


@pytest.fixture(autouse=True)
def _mock_db_manager(monkeypatch):
    """Mock get_db_manager so routes that call it directly get a MagicMock."""
    mock_db = MagicMock()
    mock_db.get_optimized_ohlc.return_value = pd.DataFrame()
    mock_db.execute_query.return_value = []
    mock_db.get_signal_history.return_value = []
    mock_db.initialize_user_manual_positions_table.return_value = None
    monkeypatch.setattr(
        "src.database.db_manager.get_db_manager",
        lambda: mock_db,
    )
    return mock_db


@pytest.fixture
def app():
    import scripts.server.engine_state as es

    es.engine = MagicMock()
    es.cache = MagicMock()
    _seed_cache(es.cache)
    _seed_engine(es.engine, es.cache)

    from flask import Flask
    from functools import wraps

    def mock_require_auth(f):
        @wraps(f)
        def decorated(*args, **kwargs):
            from flask import request
            request.current_user = {"user_id": "test-user-id", "email": "test@test.com", "role": "viewer"}
            return f(*args, **kwargs)
        return decorated

    with (
        patch("scripts.server.auth.require_auth", mock_require_auth),
        patch("scripts.server.engine_state.flask_logger"),
        patch("src.core.async_event_loop_manager.initialize_async_event_loop"),
        patch("scripts.engine.signal_engine.SignalEngine"),
    ):
        from scripts.server.routes_auth import register_routes as reg_auth
        from scripts.server.routes_control import register_routes as reg_control
        from scripts.server.routes_data import register_routes as reg_data
        from scripts.server.routes_health import register_routes as reg_health
        from scripts.server.routes_metrics import metrics_bp
        from scripts.server.routes_signals import register_routes as reg_signals
        from scripts.server.routes_status import register_routes as reg_status

        app = Flask(__name__)
        app.config["POSITION_MANAGER"] = MagicMock()
        app.config["SIGNAL_ENGINE"] = es.engine

        reg_health(app)
        reg_control(app)
        reg_status(app)
        reg_signals(app)
        reg_data(app)
        reg_auth(app, limiter=None)
        app.register_blueprint(metrics_bp)

        from flask import jsonify as _jsonify

        @app.errorhandler(404)
        def _handle_404(e):
            return _jsonify({"error": "Not found", "code": 404, "detail": "The requested resource does not exist"}), 404

        @app.errorhandler(405)
        def _handle_405(e):
            return _jsonify({"error": "Method not allowed", "code": 405, "detail": str(e)}), 405

    return app


# ═══════════════════════════════════════════════════════════════════════
# Simple GET endpoints (parametrized)
# ═══════════════════════════════════════════════════════════════════════

SIMPLE_GET_ENDPOINTS = [
    ("/api/health", HealthResponse),
    ("/api/ping", PingResponse),
    ("/api/global_markets", GlobalMarketsResponse),
    ("/api/fii_data", FiiDataResponse),
    ("/api/instruments", InstrumentsResponse),
    ("/api/polling_status", PollingStatusResponse),
    ("/api/price_consistency", PriceConsistencyResponse),
]


@pytest.mark.parametrize("path,model_cls", SIMPLE_GET_ENDPOINTS)
def test_simple_get_endpoints(client, path, model_cls):
    resp = client.get(path)
    data = resp.get_json()
    assert data is not None, f"{path} returned non-JSON: {resp.data[:200]}"
    try:
        model_cls.model_validate(data)
    except Exception as e:
        pytest.fail(f"{path} failed validation: {e}\nResponse body: {data}")


# ═══════════════════════════════════════════════════════════════════════
# Complex GET endpoints
# ═══════════════════════════════════════════════════════════════════════

def test_status_endpoint(client):
    resp = client.get("/api/status")
    data = resp.get_json()
    assert data is not None
    StatusResponse.model_validate(data)
    assert isinstance(data["regime"], str)
    assert isinstance(data["signal_tier"], str)
    assert isinstance(data["breakdown"], dict)


def test_signals_endpoint(client):
    resp = client.get("/api/signals")
    data = resp.get_json()
    assert data is not None
    SignalsResponse.model_validate(data)
    assert isinstance(data["latest"], dict)
    assert isinstance(data["history"], list)
    assert isinstance(data["options_smc"], dict)


def test_option_chain_endpoint(client):
    resp = client.get("/api/option_chain")
    data = resp.get_json()
    assert data is not None
    OptionChainResponse.model_validate(data)


def test_oi_microstructure_endpoint(client):
    resp = client.get("/api/oi_microstructure")
    data = resp.get_json()
    assert data is not None
    assert isinstance(data, dict)


def test_history_endpoint(client):
    resp = client.get("/api/history")
    data = resp.get_json()
    assert data is not None
    if isinstance(data, list):
        HistoryResponse.model_validate(data)
    else:
        assert "error" in data or "status" in data


def test_alpha_metrics_endpoint(client):
    resp = client.get("/api/alpha_metrics")
    data = resp.get_json()
    assert data is not None
    assert isinstance(data, list)
    if data:
        AlphaMetricsResponse.model_validate(data)


def test_signal_archive_endpoint(client):
    resp = client.get("/api/signal_archive")
    data = resp.get_json()
    assert data is not None
    assert isinstance(data, list)
    if data:
        SignalArchiveResponse.model_validate(data)


def test_full_index_history_endpoint(client):
    resp = client.get("/api/full_index_history")
    data = resp.get_json()
    assert data is not None
    assert isinstance(data, list)
    FullIndexHistoryResponse.model_validate(data)


# ═══════════════════════════════════════════════════════════════════════
# POST control endpoints
# ═══════════════════════════════════════════════════════════════════════

def test_focus_token(client):
    resp = client.post("/api/focus_token", json={"token": "26000"})
    data = resp.get_json()
    assert data is not None
    FocusTokenResponse.model_validate(data)


# ═══════════════════════════════════════════════════════════════════════
# Auth endpoints (with DB mocking)
# ═══════════════════════════════════════════════════════════════════════

@pytest.fixture
def client(app):
    with app.test_client() as c:
        yield c


@pytest.fixture
def auth_client(app):
    with app.test_client() as c:
        yield c


def test_auth_signup_shapes(auth_client):
    """Validate signup returns the expected shape (even if DB fails, it's an error)."""
    resp = auth_client.post("/api/auth/signup", json={
        "full_name": "Test", "email": "test@test.com", "password": "StrongP@ss1",
    })
    data = resp.get_json()
    assert data is not None
    assert "message" in data or "error" in data
    if resp.status_code == 201:
        SignupResponse.model_validate(data)
    else:
        AuthErrorResponse.model_validate(data)


def test_auth_login_shape(auth_client):
    resp = auth_client.post("/api/auth/login", json={
        "email": "test@test.com", "password": "wrong",
    })
    data = resp.get_json()
    assert data is not None
    assert "error" in data
    AuthErrorResponse.model_validate(data)


def test_auth_logout_shape(auth_client):
    resp = auth_client.post("/api/auth/logout")
    data = resp.get_json()
    assert data is not None
    assert "message" in data or "error" in data


def test_auth_me_shape(auth_client):
    resp = auth_client.get("/api/auth/me")
    data = resp.get_json()
    assert data is not None
    assert "user" in data or "error" in data
    if resp.status_code == 200:
        MeResponse.model_validate(data)


def test_auth_verify_email_shape(auth_client):
    resp = auth_client.post("/api/auth/verify-email", json={"token": "invalid"})
    data = resp.get_json()
    assert data is not None
    assert "message" in data or "error" in data


def test_auth_forgot_password_shape(auth_client):
    resp = auth_client.post("/api/auth/forgot-password", json={"email": "test@test.com"})
    data = resp.get_json()
    assert data is not None
    assert "message" in data or "error" in data
    if "message" in data:
        AuthMessageResponse.model_validate(data)
    else:
        AuthErrorResponse.model_validate(data)


def test_auth_reset_password_shape(auth_client):
    resp = auth_client.post("/api/auth/reset-password", json={
        "token": "bad", "new_password": "NewP@ss1",
    })
    data = resp.get_json()
    assert data is not None
    assert "message" in data or "error" in data


def test_auth_delete_account_shape(auth_client):
    resp = auth_client.post("/api/auth/delete-account", json={"confirm": False})
    data = resp.get_json()
    assert data is not None
    assert "message" in data or "error" in data


# ═══════════════════════════════════════════════════════════════════════
# Error handler contract tests
# ═══════════════════════════════════════════════════════════════════════

def test_404_error_shape(client):
    resp = client.get("/api/nonexistent")
    assert resp.status_code == 404
    data = resp.get_json()
    assert data is not None
    assert "error" in data


def test_405_error_shape(client):
    resp = client.post("/api/health")
    assert resp.status_code == 405
    data = resp.get_json()
    assert data is not None
    assert "error" in data



