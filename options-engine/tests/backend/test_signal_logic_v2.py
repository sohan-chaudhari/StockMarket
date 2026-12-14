import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from src.strategies.generators.base_scorer import (
    calculate_adaptive_threshold,
    check_iv_with_structure_override,
)
from src.strategies.generators.trade_classifier import SignalTier, classify_signal_tier


def test_iv_guard_sniper_mode():
    """Verify that Elite Structure allows high IV entries (Sniper Mode)."""

    # scenario: High IV (85), Elite Structure (90), Trending (ADX 30)
    result = check_iv_with_structure_override(
        iv_rank=85, structure_quality=90, signal_strength=75, adx=30, vix=22
    )

    assert result["decision"] == "SNIPER_MODE"
    assert result["iv_context"] == "HIGH_IV_OPPORTUNITY"
    assert result["adjustment"] == 10


def test_iv_guard_rejection():
    """Verify that High IV without structure is rejected."""

    # scenario: High IV (85), Low Structure (50)
    result = check_iv_with_structure_override(
        iv_rank=85, structure_quality=50, signal_strength=40, adx=15, vix=25
    )

    assert result["decision"] == "REJECT"
    assert result["adjustment"] == -30


def test_adaptive_threshold_vix():
    """Verify threshold rises in high VIX (safety), lowers in low VIX."""
    base_threshold = 60

    # High VIX (22) -> +5 adj (harder to enter during volatile)
    res_high = calculate_adaptive_threshold(
        vix=22, days_since_last_trade=0, current_time=pd.Timestamp("2026-03-14 11:00"),
        base_threshold=base_threshold
    )
    # Low VIX (11) -> -5 adj (easier to enter during calm)
    res_low = calculate_adaptive_threshold(
        vix=11, days_since_last_trade=0, current_time=pd.Timestamp("2026-03-14 11:00"),
        base_threshold=base_threshold
    )

    assert res_high["threshold"] > 60
    assert res_low["threshold"] < 60


def test_signal_tier_classification():
    """Verify classification levels."""

    # Sniper
    res_sniper = classify_signal_tier(
        base_score=85, structure_quality=90, theta_score=10, iv_context="NORMAL"
    )
    assert res_sniper["tier"] == SignalTier.SNIPER
    assert res_sniper["position_size_multiplier"] == 1.5

    # Theta
    res_theta = classify_signal_tier(
        base_score=40, structure_quality=40, theta_score=45, iv_context="NORMAL"
    )
    assert res_theta["tier"] == SignalTier.THETA
    assert res_theta["position_size_multiplier"] == 0.5


if __name__ == "__main__":
    # Run tests manually
    try:
        test_iv_guard_sniper_mode()
        print("PASSED: test_iv_guard_sniper_mode")
        test_iv_guard_rejection()
        print("PASSED: test_iv_guard_rejection")
        test_adaptive_threshold_vix()
        print("PASSED: test_adaptive_threshold_vix")
        test_signal_tier_classification()
        print("PASSED: test_signal_tier_classification")
        print("\nALL ALPHA CORE LOGIC TESTS PASSED!")
    except Exception as e:
        print(f"TEST FAILED: {e}")
        import traceback

        traceback.print_exc()
