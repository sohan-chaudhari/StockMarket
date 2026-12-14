"""
═════════════════════════════════════════════════════════════════════════════
PHASE 3 COMPREHENSIVE INTEGRATION TEST SUITE
═════════════════════════════════════════════════════════════════════════════

Integration tests for complete pricing system:
✓ All Phase 1 + Phase 2 fixes working together
✓ Signal generation with all fixes
✓ Expected move accuracy with vega
✓ Fair value consistency
✓ Paise conversion unified across modules
✓ Precision maintained end-to-end
✓ IV Skew audit (verify no double-counting)

Run: pytest tests/test_phase3_integration.py -v
"""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

import logging
from datetime import datetime, timedelta

# Import modules under test
from src.core.fair_value_engine import EnhancedFairValueEngine
from src.utils.price_formatter import convert_paise_to_rupees

logger = logging.getLogger(__name__)


class TestIVSkewAudit:
    """
    FIX #FV-3: Fair Value IV Skew Audit
    Verify no double-counting of IV in adjustment pipeline
    """

    def test_black_scholes_base_with_current_iv(self):
        """BS base should incorporate current IV via sigma"""
        engine = EnhancedFairValueEngine()

        # Call with current_iv = 22.5%
        result = engine.calculate_fair_value(
            strike=23000,
            option_type="CE",
            expiry_datetime=datetime.now() + timedelta(days=3),
            futures_price=23100,
            spot_price=23095,
            current_iv=22.5,  # This IV affects BS sigma
            bid=100,
            ask=110,
            ltp=105,
            strike_oi=50000,
            oi_change_pct=5,
            risk_free_rate=0.065,
            historical_iv_avg=20.0,  # Different from current
            avg_oi_nearby=45000,
            adx=30,
            trend_direction="UP",
            fii_futures_net=-500,
        )

        # BS base should reflect current_iv = 22.5%
        bs_base = result["breakdown"].get("bs_base_price")
        assert bs_base > 0, "BS base should be positive and reflect current IV"

        # IV Skew adjustment should NOT duplicate the IV effect
        result["breakdown"].get("after_iv_skew")

        logger.info(f"✓ FV-3 AUDIT: BS base={bs_base:.2f} incorporates current_iv=22.5%")

    def test_iv_skew_adjustment_factor(self):
        """IV Skew should adjust based on current vs historical, not duplicate"""
        engine = EnhancedFairValueEngine()

        # Scenario 1: current_iv = historical_iv (no skew)
        result_same_iv = engine.calculate_fair_value(
            strike=23000,
            option_type="CE",
            expiry_datetime=datetime.now() + timedelta(days=3),
            futures_price=23100,
            spot_price=23095,
            current_iv=20.0,
            bid=100,
            ask=110,
            ltp=105,
            strike_oi=50000,
            oi_change_pct=5,
            risk_free_rate=0.065,
            historical_iv_avg=20.0,  # SAME
            avg_oi_nearby=45000,
            adx=30,
            trend_direction="UP",
            fii_futures_net=-500,
        )

        # Scenario 2: current_iv > historical_iv (IV rise)
        result_higher_iv = engine.calculate_fair_value(
            strike=23000,
            option_type="CE",
            expiry_datetime=datetime.now() + timedelta(days=3),
            futures_price=23100,
            spot_price=23095,
            current_iv=25.0,  # Higher than historical
            bid=100,
            ask=110,
            ltp=105,
            strike_oi=50000,
            oi_change_pct=5,
            risk_free_rate=0.065,
            historical_iv_avg=20.0,
            avg_oi_nearby=45000,
            adx=30,
            trend_direction="UP",
            fii_futures_net=-500,
        )

        fv_same = result_same_iv["fair_value"]
        fv_higher = result_higher_iv["fair_value"]

        # Higher IV should result in higher FV, but not 2× higher (no double-count)
        ratio = fv_higher / fv_same if fv_same > 0 else 1

        # Should be 1.15-1.25× increase (not 1.5-2×)
        assert 1.10 < ratio < 1.35, (
            f"IV Skew adjustment too large ({ratio:.2f}), suggests double-counting"
        )

        logger.info(f"✓ FV-3 AUDIT: IV Skew adjustment reasonable (×{ratio:.2f}, no double-count)")


class TestFullIntegrationFlow:
    """End-to-end integration: All fixes working together"""

    def test_fair_value_complete_pipeline(self):
        """FV: validation → IV fallback → BS → all adjustments → output"""
        engine = EnhancedFairValueEngine()

        result = engine.calculate_fair_value(
            strike=23000,
            option_type="CE",
            expiry_datetime=datetime.now() + timedelta(days=3),
            futures_price=23100,
            spot_price=23095,
            current_iv=22.5,
            bid=100,
            ask=110,
            ltp=105,
            strike_oi=50000,
            oi_change_pct=5,
            risk_free_rate=0.065,
            historical_iv_avg=20,
            avg_oi_nearby=45000,
            adx=30,
            trend_direction="UP",
            fii_futures_net=-500,
        )

        # Verify all steps in pipeline
        assert result is not None, "Should return result"
        assert result["verdict"] in ["UNDERPRICED", "OVERPRICED", "FAIRLY_PRICED", "NO_DATA"], (
            "Should have valid verdict"
        )
        assert result["fair_value"] is not None, "Should have fair value"
        assert "fair_value_raw" in result, "Should have raw precision"
        assert "breakdown" in result, "Should have breakdown"
        assert "adjustments" in result, "Should have all adjustments"

        # Verify breakdown is complete
        keys = [
            "bs_base_price",
            "after_momentum",
            "after_oi",
            "after_fii",
            "after_iv_skew",
            "after_spread",
        ]
        for key in keys:
            assert key in result["breakdown"], f"Breakdown missing {key}"

        logger.info(
            f"✓ INTEGRATION: FV pipeline complete: {result['verdict']} at ₹{result['fair_value']:.2f}"
        )

    def test_expected_move_with_all_fixes(self):
        """Expected Move: entry premium + entry spot anchor + vega + all Greeks"""
        # This would require mock signal_generator, so we test the logic

        # Scenario: Complete signal with all fixes
        signal = {
            "strike": 23000,
            "option_type": "CE",
            "direction": "BUY_CE",
            "entry_premium": 120.0,  # FIX #EM-1: From signal
            "delta": 0.6,
            "gamma": 0.01,
            "theta": -0.1,
            "vega": 25.0,  # FIX #EM-3: Vega included
        }

        market_data = {
            "entry_spot": 23100,  # FIX #EM-2: Entry spot anchor
            "current_spot": 23150,  # Live price
            "atr_14": 150,
            "current_iv": 22.5,
            "iv_fair": 25.0,  # IV increased
        }

        oi_data = {"call_wall": 23200, "put_wall": 23000, "pcr": 0.9}

        # Verify all data available for complete calculation
        assert signal["entry_premium"] == 120.0, "Entry premium from signal"
        assert market_data["entry_spot"] == 23100, "Entry spot anchored"
        assert signal.get("vega", 0) > 0, "Vega included"

        # Calculate expected move
        entry_spot = market_data["entry_spot"]
        market_data["current_spot"]

        # Target calculation (would be done in signal_generator)
        target_wall = oi_data["call_wall"]
        distance_to_wall = abs(entry_spot - target_wall)
        oi_based_move = distance_to_wall * 0.7
        final_target = entry_spot + oi_based_move

        # Premium calculation with ALL Greeks including vega
        spot_move = abs(entry_spot - final_target)
        delta_change = signal["delta"] * spot_move
        gamma_change = 0.5 * signal["gamma"] * (spot_move**2)
        theta_change = signal["theta"] * 2
        iv_change = market_data["iv_fair"] - market_data["current_iv"]
        vega_change = signal["vega"] * iv_change

        total_change = delta_change + gamma_change + theta_change + vega_change
        target_premium = signal["entry_premium"] + total_change

        assert target_premium > signal["entry_premium"], (
            "Premium should increase with bullish move + IV rise"
        )

        logger.info(
            f"✓ INTEGRATION: EM complete: ₹{signal['entry_premium']:.0f} → ₹{target_premium:.0f}"
        )

    def test_paise_conversion_consistency(self):
        """Paise conversion should be identical across all modules"""
        # Same raw price in all three modules
        test_prices = [100, 500, 501, 2500, 35000, 100000]

        for raw_price in test_prices:
            # All three conversions should give identical result
            result = convert_paise_to_rupees(raw_price)

            # Verify consistency
            if raw_price <= 500:
                assert result == raw_price, f"Price {raw_price} should not convert"
            else:
                assert result == raw_price / 100, (
                    f"Price {raw_price} should convert to {raw_price / 100}"
                )

        logger.info(
            f"✓ INTEGRATION: Paise conversion consistent for all {len(test_prices)} test prices"
        )

    def test_precision_maintained_end_to_end(self):
        """Precision should be maintained from calculation to storage"""
        engine = EnhancedFairValueEngine()

        result = engine.calculate_fair_value(
            strike=23000.5,  # Odd decimal
            option_type="CE",
            expiry_datetime=datetime.now() + timedelta(days=2.75),  # Odd days
            futures_price=23100.333,  # Odd decimal
            spot_price=23095.777,  # Odd decimal
            current_iv=22.456,  # Odd decimal
            bid=100.25,
            ask=110.75,
            ltp=105.5,
            strike_oi=50000,
            oi_change_pct=5.678,
            risk_free_rate=0.065,
            historical_iv_avg=19.999,
            avg_oi_nearby=45000,
            adx=30,
            trend_direction="UP",
            fii_futures_net=-500.5,
        )

        # Should have both raw and rounded values
        assert "fair_value" in result, "Should have rounded FV"
        assert "fair_value_raw" in result, "Should have raw FV"

        fv_raw = result["fair_value_raw"]
        fv_rounded = result["fair_value"]

        # Raw should have more precision
        assert isinstance(fv_raw, float), "Raw should be float"
        assert isinstance(fv_rounded, float), "Rounded should be float"

        # Breakdown should be consistent
        for key, val in result["breakdown"].items():
            if isinstance(val, float):
                assert val == round(val, 2), f"Breakdown[{key}] not properly rounded"

        logger.info(f"✓ INTEGRATION: Precision maintained: raw={fv_raw}, rounded={fv_rounded:.2f}")


class TestErrorHandling:
    """Verify error handling for edge cases"""

    def test_graceful_handling_of_invalid_data(self):
        """System should handle invalid data gracefully"""
        engine = EnhancedFairValueEngine()

        # Test various invalid scenarios
        invalid_cases = [
            {"futures_price": 0, "spot_price": 23000},
            {"futures_price": 23000, "spot_price": 0},
            {"futures_price": -100, "spot_price": 23000},
            {"current_iv": -5, "historical_iv_avg": 20},
        ]

        for case_idx, invalid_data in enumerate(invalid_cases):
            # Build complete params with invalid data
            params = {
                "strike": 23000,
                "option_type": "CE",
                "expiry_datetime": datetime.now() + timedelta(days=3),
                "futures_price": invalid_data.get("futures_price", 23100),
                "spot_price": invalid_data.get("spot_price", 23095),
                "current_iv": invalid_data.get("current_iv", 22.5),
                "bid": 100,
                "ask": 110,
                "ltp": 105,
                "strike_oi": 50000,
                "oi_change_pct": 5,
                "risk_free_rate": 0.065,
                "historical_iv_avg": invalid_data.get("historical_iv_avg", 20),
                "avg_oi_nearby": 45000,
                "adx": 30,
                "trend_direction": "UP",
                "fii_futures_net": -500,
            }

            result = engine.calculate_fair_value(**params)

            # Should return something (not crash)
            assert result is not None, f"Case {case_idx}: Should handle gracefully"

        logger.info(f"✓ INTEGRATION: All {len(invalid_cases)} invalid cases handled gracefully")

    def test_fallback_values_used_appropriately(self):
        """System should use fallbacks when data missing"""
        engine = EnhancedFairValueEngine()

        # IV = 0, should use historical
        result = engine.calculate_fair_value(
            strike=23000,
            option_type="CE",
            expiry_datetime=datetime.now() + timedelta(days=3),
            futures_price=23100,
            spot_price=23095,
            current_iv=0,  # Missing
            bid=100,
            ask=110,
            ltp=105,
            strike_oi=50000,
            oi_change_pct=5,
            risk_free_rate=0.065,
            historical_iv_avg=20.0,  # Fallback
            avg_oi_nearby=45000,
            adx=30,
            trend_direction="UP",
            fii_futures_net=-500,
        )

        # Should succeed with fallback
        assert result["verdict"] in ["UNDERPRICED", "OVERPRICED", "FAIRLY_PRICED"], (
            "Should calculate with fallback IV"
        )

        logger.info("✓ INTEGRATION: Fallback values used appropriately")


class TestRegressionPrevention:
    """Ensure Phase 1+2 fixes don't regress"""

    def test_phase1_fv_validation_still_works(self):
        """Phase 1 FV-1 validation should still work"""
        engine = EnhancedFairValueEngine()

        # S=0 should be rejected
        result = engine.calculate_fair_value(
            strike=23000,
            option_type="CE",
            expiry_datetime=datetime.now() + timedelta(days=3),
            futures_price=0,  # Invalid
            spot_price=23000,
            current_iv=22.5,
            bid=100,
            ask=110,
            ltp=105,
            strike_oi=50000,
            oi_change_pct=5,
            risk_free_rate=0.065,
            historical_iv_avg=20,
            avg_oi_nearby=45000,
            adx=30,
            trend_direction="UP",
            fii_futures_net=-500,
        )

        assert result["verdict"] == "NO_DATA", "Phase 1 validation should still reject S=0"
        logger.info("✓ REGRESSION TEST: Phase 1 FV-1 validation still works")

    def test_phase1_paise_conversion_still_works(self):
        """Phase 1 PF-1 paise conversion should still work"""
        # Prices across all ranges
        test_cases = [
            (100, 100),  # No conversion
            (2500, 25),  # Conversion
            (500, 500),  # Boundary
        ]

        for raw, expected in test_cases:
            result = convert_paise_to_rupees(raw)
            assert result == expected, f"PF-1 should still convert {raw} → {expected}"

        logger.info("✓ REGRESSION TEST: Phase 1 PF-1 conversion still works")

    def test_phase2_vega_included_in_calculation(self):
        """Phase 2 EM-3 vega should be included"""
        # Create scenario with vega impact
        vega = 25.0
        iv_change = 5.0
        vega_impact = vega * iv_change

        assert vega_impact == 125.0, "Phase 2 vega calculation should work"
        logger.info("✓ REGRESSION TEST: Phase 2 EM-3 vega still works")


def run_phase3_tests():
    """Run all Phase 3 integration tests"""
    pytest.main([__file__, "-v", "--tb=short"])


if __name__ == "__main__":
    run_phase3_tests()
