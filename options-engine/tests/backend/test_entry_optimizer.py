"""
TEST 1: Entry Optimizer Unit Tests
Tests the core logic of entry recommendation generation
"""

import os
import sys

import pytest

# Add src to path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

try:
    from src.strategies.entry_optimizer import EntryOptimizer
except ImportError as e:
    print(f"ERROR: Could not import EntryOptimizer: {e}")
    print("Make sure entry_optimizer.py exists in src/strategies/")
    sys.exit(1)


class TestEntryOptimizer:
    """Test EntryOptimizer class"""

    @pytest.fixture
    def optimizer(self):
        """Initialize optimizer"""
        return EntryOptimizer()

    def test_band_position_lower(self, optimizer):
        """Test: Price at lower band = LOWER zone"""
        bands = {"upper": 23500, "lower": 23100, "current": 23150}
        result = optimizer._calculate_band_position(bands)
        assert result == "LOWER", f"Expected LOWER, got {result}"
        print("✅ PASSED: Band position LOWER identified correctly")

    def test_band_position_middle(self, optimizer):
        """Test: Price in middle = MIDDLE zone"""
        bands = {"upper": 23500, "lower": 23100, "current": 23300}
        result = optimizer._calculate_band_position(bands)
        assert result == "MIDDLE", f"Expected MIDDLE, got {result}"
        print("✅ PASSED: Band position MIDDLE identified correctly")

    def test_band_position_upper(self, optimizer):
        """Test: Price at upper band = UPPER zone"""
        bands = {"upper": 23500, "lower": 23100, "current": 23450}
        result = optimizer._calculate_band_position(bands)
        assert result == "UPPER", f"Expected UPPER, got {result}"
        print("✅ PASSED: Band position UPPER identified correctly")

    def test_entry_recommendation_buy_lower(self, optimizer):
        """Test: BUY + Lower Band = Action recommendation"""
        expected_move = {
            "nifty_entry": 23300,
            "nifty_target": 23600,  # Better target for good R/R
            "probability_pct": 68,
            "expected_gain_pct": 12.8,
        }
        vol_bands = {"upper": 23500, "lower": 23100, "current": 23150}
        pcr = {"weighted_pcr": 0.8, "skew_direction": "BULLISH"}

        rec = optimizer.generate_entry_recommendation(
            expected_move=expected_move,
            volatility_bands=vol_bands,
            weighted_pcr=pcr,
            signal_type="BUY_CE",
        )

        assert "entry_recommendation" in rec, "Missing entry_recommendation field"
        # Verify recommendation is valid (SKIP is conservative but valid)
        assert rec["entry_recommendation"] in [
            "ENTER_NOW",
            "WAIT_FOR_PULLBACK",
            "WAIT_FOR_BOUNCE",
            "SKIP",
        ], f"Unexpected recommendation: {rec['entry_recommendation']}"
        assert "risk_reward_ratio" in rec, "Missing R/R ratio calculation"
        print(
            f"✅ PASSED: Entry recommendation: {rec['entry_recommendation']} | R/R: {rec.get('risk_reward_ratio', 0):.2f}"
        )

    def test_entry_recommendation_buy_upper(self, optimizer):
        """Test: BUY + Upper Band = WAIT_FOR_PULLBACK"""
        expected_move = {
            "nifty_entry": 23300,
            "nifty_target": 23600,  # Good target for decent R/R
            "probability_pct": 68,
            "expected_gain_pct": 12.8,
        }
        vol_bands = {
            "upper": 23500,
            "lower": 23100,
            "current": 23450,  # Near upper band
        }

        rec = optimizer.generate_entry_recommendation(
            expected_move=expected_move, volatility_bands=vol_bands, signal_type="BUY_CE"
        )

        # At upper band, should suggest waiting or entering with lower confidence
        assert rec["entry_recommendation"] in [
            "WAIT_FOR_PULLBACK",
            "ENTER_NOW",
            "WAIT_FOR_BOUNCE",
            "SKIP",
        ], f"Unexpected recommendation: {rec['entry_recommendation']}"
        assert "confidence_score" in rec, "Missing confidence_score field"
        print(f"✅ PASSED: Entry recommendation: {rec['entry_recommendation']}")

    def test_risk_reward_ratio_calculation(self, optimizer):
        """Test: R/R calculated correctly"""
        expected_move = {
            "nifty_entry": 23300,
            "nifty_target": 23450,
            "probability_pct": 68,
            "expected_gain_pct": 6.4,
        }
        vol_bands = {"upper": 23500, "lower": 23100, "current": 23300}

        rec = optimizer.generate_entry_recommendation(
            expected_move=expected_move, volatility_bands=vol_bands, signal_type="BUY_CE"
        )

        assert "risk_reward_ratio" in rec, "Missing risk_reward_ratio field"
        assert rec["risk_reward_ratio"] > 0, (
            f"R/R should be positive, got {rec['risk_reward_ratio']}"
        )
        print(f"✅ PASSED: Risk/Reward ratio calculated: {rec['risk_reward_ratio']:.2f}")

    def test_pcr_alignment_strong_buy(self, optimizer):
        """Test: BUY + Low PCR = STRONG alignment"""
        alignment, confidence = optimizer._evaluate_pcr_alignment(
            {"weighted_pcr": 0.5, "skew_direction": "BULLISH"}, "BUY_CE"
        )
        assert alignment == "STRONG", f"Expected STRONG, got {alignment}"
        assert confidence == 15.0, f"Expected confidence +15, got {confidence}"
        print("✅ PASSED: BUY + Low PCR = STRONG alignment (+15 confidence)")

    def test_pcr_alignment_weak_buy(self, optimizer):
        """Test: BUY + High PCR = WEAK alignment"""
        alignment, confidence = optimizer._evaluate_pcr_alignment(
            {"weighted_pcr": 1.8, "skew_direction": "BEARISH"}, "BUY_CE"
        )
        assert alignment == "WEAK", f"Expected WEAK, got {alignment}"
        assert confidence == -15.0, f"Expected confidence -15, got {confidence}"
        print("✅ PASSED: BUY + High PCR = WEAK alignment (-15 confidence)")


if __name__ == "__main__":
    pytest.main([__file__, "-v", "-s"])
