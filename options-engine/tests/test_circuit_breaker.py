"""Tests for circuit breaker module."""
import sys
import time
from pathlib import Path
from unittest.mock import MagicMock, patch

import pybreaker
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

pytestmark = pytest.mark.auth


# ── Circuit breaker module ──────────────────────────────────────────────────────


class TestCircuitBreakerModule:
    def test_breakers_import(self):
        from scripts.engine.circuit_breaker import (
            ALL_BREAKERS,
            greeks_cb,
            historical_data_cb,
            login_cb,
            ltp_cb,
            market_data_cb,
        )
        assert login_cb.name == "login"
        assert market_data_cb.name == "market_data"
        assert historical_data_cb.name == "historical_data"
        assert greeks_cb.name == "greeks"
        assert ltp_cb.name == "ltp"
        assert len(ALL_BREAKERS) == 5

    def test_initial_state_closed(self):
        from scripts.engine.circuit_breaker import login_cb
        assert not isinstance(login_cb.state, pybreaker.CircuitOpenState)
        assert not isinstance(login_cb.state, pybreaker.CircuitHalfOpenState)

    def test_get_breaker_states_all_closed(self):
        from scripts.engine.circuit_breaker import get_breaker_states
        states = get_breaker_states()
        assert all(v == "CLOSED" for v in states.values())
        assert set(states.keys()) == {"login", "market_data", "historical_data", "greeks", "ltp"}


# ── Circuit breaker lifecycle ──────────────────────────────────────────────────


class TestCircuitBreakerLifecycle:
    def test_opens_after_fail_max(self):
        cb = pybreaker.CircuitBreaker(fail_max=2, reset_timeout=60,
                                       throw_new_error_on_trip=False)
        assert not isinstance(cb.state, pybreaker.CircuitOpenState)

        with pytest.raises(ZeroDivisionError):
            cb.call(lambda: 1 / 0)
        assert not isinstance(cb.state, pybreaker.CircuitOpenState)

        with pytest.raises(ZeroDivisionError):
            cb.call(lambda: 1 / 0)
        assert isinstance(cb.state, pybreaker.CircuitOpenState)

    def test_circuit_breaker_error_when_open(self):
        cb = pybreaker.CircuitBreaker(fail_max=1, reset_timeout=60,
                                       throw_new_error_on_trip=False)

        with pytest.raises(ZeroDivisionError):
            cb.call(lambda: 1 / 0)

        with pytest.raises(pybreaker.CircuitBreakerError):
            cb.call(lambda: "should not be called")

    def test_resets_on_success(self):
        cb = pybreaker.CircuitBreaker(fail_max=2, reset_timeout=60)

        with pytest.raises(ValueError):
            cb.call(lambda: exec("raise ValueError('test')"))
        assert cb.fail_counter == 1

        cb.call(lambda: "ok")
        assert cb.fail_counter == 0

    def test_half_open_probe_success_closes(self):
        cb = pybreaker.CircuitBreaker(fail_max=1, reset_timeout=0.5,
                                       success_threshold=1, throw_new_error_on_trip=False)

        with pytest.raises(ValueError):
            cb.call(lambda: exec("raise ValueError('test')"))
        assert isinstance(cb.state, pybreaker.CircuitOpenState)

        time.sleep(0.6)

        # call() auto-transitions from OPEN -> HALF_OPEN on timeout expiry,
        # then closes on success
        cb.call(lambda: "ok")
        assert not isinstance(cb.state, pybreaker.CircuitOpenState)

    def test_half_open_probe_failure_reopens(self):
        cb = pybreaker.CircuitBreaker(fail_max=1, reset_timeout=0.5,
                                       success_threshold=1, throw_new_error_on_trip=False)

        with pytest.raises(ValueError):
            cb.call(lambda: exec("raise ValueError('test')"))
        assert isinstance(cb.state, pybreaker.CircuitOpenState)

        time.sleep(0.6)

        # call() auto-transitions to HALF_OPEN, probe fails -> reopens
        with pytest.raises(ValueError):
            cb.call(lambda: exec("raise ValueError('test2')"))
        assert isinstance(cb.state, pybreaker.CircuitOpenState)


# ── Listener ────────────────────────────────────────────────────────────────────


class TestCircuitBreakerListener:
    def test_state_change_logged_and_sets_gauge(self):
        from scripts.engine.circuit_breaker import _LoggingListener

        listener = _LoggingListener()
        cb = pybreaker.CircuitBreaker(
            fail_max=1, reset_timeout=60, name="test_listener",
            listeners=[listener], throw_new_error_on_trip=False,
        )

        with patch("scripts.engine.circuit_breaker.logger") as mock_logger, \
             patch("scripts.engine.circuit_breaker.circuit_breaker_open") as mock_gauge:
            with pytest.raises(ValueError):
                cb.call(lambda: exec("raise ValueError('test')"))

            mock_logger.warning.assert_called_once()
            mock_gauge.labels.assert_called_once_with(breaker="test_listener")


# ── get_breaker_states ─────────────────────────────────────────────────────────


class TestGetBreakerStates:
    def test_state_name_helper(self):
        from scripts.engine.circuit_breaker import _state_name

        cb = pybreaker.CircuitBreaker(fail_max=2, reset_timeout=60)

        assert _state_name(pybreaker.CircuitOpenState(cb)) == "OPEN"
        assert _state_name(pybreaker.CircuitClosedState(cb)) == "CLOSED"
        assert _state_name(pybreaker.CircuitHalfOpenState(cb, None)) == "HALF_OPEN"


# ── Integration with AngelOneClient ────────────────────────────────────────────


class TestAngelOneClientIntegration:
    def test_login_wraps_generate_session(self):
        from src.api.angelone_client import AngelOneClient

        client = AngelOneClient.__new__(AngelOneClient)
        client.config = {"api_key": "test", "client_id": "test", "password": "test", "totp_secret": "test"}
        client.smart_api = MagicMock()
        client.smart_api.generateSession.side_effect = Exception("API down")

        result = client.login()
        assert result is False

    def test_get_ltp_handles_circuit_breaker_error(self):
        from src.api.angelone_client import AngelOneClient

        client = AngelOneClient.__new__(AngelOneClient)
        client.smart_api = MagicMock()
        client.smart_api.ltpData.side_effect = Exception("API error")

        result = client.get_ltp("NSE", "token123")
        assert result is None

    def test_get_historical_data_handles_circuit_breaker_error(self):
        from src.api.angelone_client import AngelOneClient

        client = AngelOneClient.__new__(AngelOneClient)
        client.smart_api = MagicMock()
        client.smart_api.getCandleData.side_effect = Exception("API error")

        result = client.get_historical_data("NSE", "token123")
        assert result is None

    def test_get_quote_handles_circuit_breaker_error(self):
        from src.api.angelone_client import AngelOneClient

        client = AngelOneClient.__new__(AngelOneClient)
        client.smart_api = MagicMock()
        client.smart_api.getMarketData.side_effect = Exception("API error")

        result = client.get_quote("NSE", "token123")
        assert result is None


# ── Integration with historical_fetcher ────────────────────────────────────────


class TestHistoricalFetcherIntegration:
    def test_returns_empty_dataframe_when_circuit_open(self):
        import pandas as pd

        cb = pybreaker.CircuitBreaker(fail_max=1, reset_timeout=60,
                                       throw_new_error_on_trip=False)

        with patch("scripts.engine.historical_fetcher.historical_data_cb", cb):
            with pytest.raises(ValueError):
                cb.call(lambda: exec("raise ValueError('test')"))

            from scripts.engine.historical_fetcher import fetch_historical_data

            api = MagicMock()
            cache = MagicMock()
            cache.is_cooling.return_value = False
            worker = MagicMock()
            worker.historical_lock = MagicMock()
            worker.last_historical_call = MagicMock()
            worker.last_historical_call.total_seconds.return_value = 10.0

            result = fetch_historical_data(api, cache, worker, "token", "FIVE_MINUTE", 5)
            assert isinstance(result, pd.DataFrame)
            assert result.empty


# ── Integration with greeks_fetcher ────────────────────────────────────────────


class TestGreeksFetcherIntegration:
    def test_returns_empty_list_when_circuit_open(self):

        cb = pybreaker.CircuitBreaker(fail_max=1, reset_timeout=60,
                                       throw_new_error_on_trip=False)

        with patch("scripts.engine.greeks_fetcher.greeks_cb", cb):
            with pytest.raises(ValueError):
                cb.call(lambda: exec("raise ValueError('test')"))

            from scripts.engine.greeks_fetcher import fetch_option_greeks

            api_client = MagicMock()
            api_client.get_active_expiries.return_value = ["26FEB2026"]
            cache = MagicMock()
            cache.is_cooling.return_value = False

            result = fetch_option_greeks(
                api_client, "test_token", {"api_key": "test"}, "NIFTY", cache
            )
            assert result == []


# ── Health endpoint integration ────────────────────────────────────────────────


class TestHealthEndpointIntegration:
    def test_health_returns_circuit_breakers_field(self):
        from flask import Flask

        import scripts.server.engine_state as es
        from scripts.server.routes_health import register_routes

        es.cache = MagicMock()
        es.engine = MagicMock()
        es.engine.api_client = MagicMock()
        es.engine.api_token = "valid"
        es.engine.db = MagicMock()

        app = Flask(__name__)
        register_routes(app)

        with app.test_client() as client:
            resp = client.get("/api/health")
        data = resp.get_json()
        assert "circuit_breakers" in data
        assert data["circuit_breakers"]["login"] == "CLOSED"
        assert data["circuit_breakers"]["market_data"] == "CLOSED"
        assert data["circuit_breakers"]["historical_data"] == "CLOSED"
        assert data["circuit_breakers"]["greeks"] == "CLOSED"
        assert data["circuit_breakers"]["ltp"] == "CLOSED"
