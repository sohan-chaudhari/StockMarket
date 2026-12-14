"""Tests for src.core.fair_value_engine — core pricing and fair-value calculation."""

from datetime import datetime, timedelta

import pytest

from src.core.fair_value_engine import EnhancedFairValueEngine


@pytest.fixture
def engine():
    return EnhancedFairValueEngine()


@pytest.fixture
def base_kwargs():
    """Standard keyword arguments for calculate_fair_value."""
    return {
        "strike": 23100.0,
        "option_type": "CE",
        "expiry_datetime": datetime.now() + timedelta(days=7),
        "futures_price": 23200.0,
        "spot_price": 23150.0,
        "current_iv": 18.5,
        "bid": 145.0,
        "ask": 155.0,
        "ltp": 150.0,
        "strike_oi": 75000,
        "oi_change_pct": 2.5,
        "risk_free_rate": 0.065,
        "historical_iv_avg": 19.0,
        "avg_oi_nearby": 65000,
        "adx": 22,
        "trend_direction": "NEUTRAL",
        "fii_futures_net": 250.0,
    }


class TestEnhancedFairValueEngine:
    def test_invalid_prices_returns_error_dict(self, engine, base_kwargs):
        """futures_price <= 0 should return error result."""
        kwargs = {**base_kwargs, "futures_price": 0}
        result = engine.calculate_fair_value(**kwargs)
        assert result.get("verdict") in ("NO_DATA", "INVALID_DATA", "ERROR")

    def test_out_of_range_price_returns_error(self, engine, base_kwargs):
        """futures_price < 100 should return error result."""
        kwargs = {**base_kwargs, "futures_price": 50}
        result = engine.calculate_fair_value(**kwargs)
        assert result.get("verdict") in ("NO_DATA", "INVALID_DATA", "ERROR")

    def test_valid_call_returns_fair_value(self, engine, base_kwargs):
        """A valid call option should produce a positive fair value."""
        result = engine.calculate_fair_value(**base_kwargs)
        assert result.get("fair_value", 0) > 0
        assert result.get("current_market", 0) == 150.0

    def test_valid_put_returns_fair_value(self, engine, base_kwargs):
        """A valid put option should produce a positive fair value."""
        kwargs = {**base_kwargs, "option_type": "PE", "strike": 23200}
        result = engine.calculate_fair_value(**kwargs)
        assert result.get("fair_value", 0) > 0

    def test_result_contains_verdict(self, engine, base_kwargs):
        """Result dict should include a verdict field."""
        result = engine.calculate_fair_value(**base_kwargs)
        assert "verdict" in result

    def test_result_contains_breakdown(self, engine, base_kwargs):
        """Result dict should include a breakdown dict."""
        result = engine.calculate_fair_value(**base_kwargs)
        assert isinstance(result.get("breakdown"), dict)

    def test_expired_option_handled_gracefully(self, engine, base_kwargs):
        """Option that has expired should not crash."""
        kwargs = {**base_kwargs, "expiry_datetime": datetime.now() - timedelta(days=1)}
        result = engine.calculate_fair_value(**kwargs)
        assert result is not None
        assert "verdict" in result

    def test_iv_affects_fair_value(self, engine, base_kwargs):
        """Higher IV should produce higher fair value (call option)."""
        low_iv = {**base_kwargs, "current_iv": 10.0}
        high_iv = {**base_kwargs, "current_iv": 30.0}
        result_low = engine.calculate_fair_value(**low_iv)
        result_high = engine.calculate_fair_value(**high_iv)
        assert result_high.get("fair_value", 0) >= result_low.get("fair_value", 0)
