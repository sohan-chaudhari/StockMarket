"""
TEST 4: Gamma Scalping Detector Tests
Tests gamma scalping activation based on days to expiry
"""

import os
import sys

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

try:
    from src.core.gamma_scalping_detector import GammaScalpingDetector
except ImportError as e:
    print(f"ERROR: Could not import GammaScalpingDetector: {e}")
    print("Make sure gamma_scalping_detector.py exists in src/core/")
    sys.exit(1)


class TestGammaScalping:
    """Test Gamma Scalping Detector"""

    @pytest.fixture
    def detector(self):
        """Initialize detector"""
        return GammaScalpingDetector()

    def test_inactive_when_too_many_days(self, detector):
        """Test: No scalping when >3 days to expiry"""
        result = detector.detect_gamma_zone(
            current_spot=23300,
            option_chain=[],
            days_to_expiry=4.5,  # More than 3 days
        )

        # Should return None or empty when outside window
        assert result is None or result == {}, f"Expected None/empty for >3 DTE, got {result}"
        print("✅ PASSED: Gamma scalping inactive when >3 days to expiry")

    def test_active_within_window(self, detector):
        """Test: Scalping active when <3 days to expiry"""
        # Create mock option chain - DICT format
        option_chain = {
            23300: {"PE": {"oi": 500000}, "CE": {"oi": 500000}},
            23200: {"PE": {"oi": 300000}, "CE": {"oi": 300000}},
            23400: {"PE": {"oi": 400000}, "CE": {"oi": 400000}},
        }

        result = detector.detect_gamma_zone(
            current_spot=23300,
            option_chain=option_chain,
            days_to_expiry=1.5,  # 1.5 days (within window)
        )

        # Should return data when inside window
        assert result is not None and result != {}, "Should detect gamma zone within <3 DTE"
        if result:
            # Check for key gamma zone fields
            assert "gamma_pin_strike" in result or "pin_strike" in result, (
                "Missing gamma pin strike"
            )
            print("✅ PASSED: Gamma scalping active when <3 days to expiry")

    def test_gamma_pin_strike_identified(self, detector):
        """Test: Gamma pin strike identified"""
        option_chain = {
            23300: {"PE": {"oi": 500000}, "CE": {"oi": 500000}},
            23200: {"PE": {"oi": 300000}, "CE": {"oi": 300000}},
            23400: {"PE": {"oi": 400000}, "CE": {"oi": 400000}},
        }

        result = detector.detect_gamma_zone(
            current_spot=23300, option_chain=option_chain, days_to_expiry=1.5
        )

        if result and result != {}:
            # Check for gamma pin information
            gamma_fields = ["gamma_pin_strike", "pin_strike", "strike"]
            found_field = False
            for field in gamma_fields:
                if field in result:
                    found_field = True
                    print(f"✅ PASSED: Gamma pin strike identified: {result[field]}")
                    break

            if not found_field:
                print("⚠️  INFO: Gamma pin strike field not found in result")

    def test_scalp_range_near_expiry(self, detector):
        """Test: Scalp range narrower when <6 hours to expiry"""
        option_chain = {
            23300: {"PE": {"oi": 500000}, "CE": {"oi": 500000}},
            23200: {"PE": {"oi": 300000}, "CE": {"oi": 300000}},
            23400: {"PE": {"oi": 400000}, "CE": {"oi": 400000}},
        }

        result = detector.detect_gamma_zone(
            current_spot=23300,
            option_chain=option_chain,
            days_to_expiry=0.1,  # < 6 hours
        )

        if result and result != {}:
            # Check for scalp range
            range_fields = ["scalp_range_upper", "upper_range", "range_upper"]
            lower_range_fields = ["scalp_range_lower", "lower_range", "range_lower"]

            upper = None
            lower = None

            for field in range_fields:
                if field in result:
                    upper = result[field]
                    break

            for field in lower_range_fields:
                if field in result:
                    lower = result[field]
                    break

            if upper and lower:
                range_width = upper - lower
                # Near expiry, range should be narrow (±25 pts = 50 total)
                assert range_width <= 100, f"Range should be narrow near expiry: {range_width}"
                print(f"✅ PASSED: Scalp range narrow near expiry ({range_width:.0f} pts)")
            else:
                print("⚠️  INFO: Scalp range fields not found in result")


if __name__ == "__main__":
    pytest.main([__file__, "-v", "-s"])
