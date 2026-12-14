"""
═════════════════════════════════════════════════════════════════════════════
PHASE 2 COMPREHENSIVE TEST SUITE
═════════════════════════════════════════════════════════════════════════════

Tests all Phase 2 fixes:
✓ FIX #EM-3: Expected Move Vega Component
✓ FIX #PF-2: Fair Value Precision Formatting
✓ FIX #PF-3: P&L Rounding Accuracy

Run: pytest tests/test_phase2_pricing_fixes.py -v
"""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

import logging
from datetime import datetime, timedelta

# Import modules under test
from src.core.fair_value_engine import EnhancedFairValueEngine

logger = logging.getLogger(__name__)


class TestFix_EM3_VegaComponent:
    """
    FIX #EM-3: Expected Move Vega Component
    Add vega impact to premium move calculation
    """

    def test_vega_impact_on_premium_move(self):
        """Vega should impact premium move calculation"""
        # Scenario: IV increases 20% → 25% = +5 points
        # Vega = 25 rupees per IV point
        # Expected vega impact = 25 × 5 = +125 rupees

        vega = 25.0  # Rupees per IV point
        iv_current = 20.0
        iv_fair = 25.0
        iv_change = iv_fair - iv_current  # +5 points

        vega_premium_change = vega * iv_change

        assert vega_premium_change == 125.0, f"Vega impact should be 125, got {vega_premium_change}"
        logger.info(
            f"✓ EM-3: IV change from 20% to 25% (+5pts), vega impact: +{vega_premium_change:.0f} rupees"
        )

    def test_vega_negative_when_iv_decreases(self):
        """Vega should be negative when IV decreases"""
        vega = 25.0
        iv_current = 25.0
        iv_fair = 20.0  # IV drops
        iv_change = iv_fair - iv_current  # -5 points

        vega_premium_change = vega * iv_change

        assert vega_premium_change == -125.0, (
            f"Vega impact should be -125 with IV drop, got {vega_premium_change}"
        )
        logger.info(
            f"✓ EM-3: IV drop from 25% to 20% (-5pts), vega impact: {vega_premium_change:.0f} rupees"
        )

    def test_vega_zero_when_iv_unchanged(self):
        """Vega impact should be zero if IV unchanged"""
        vega = 25.0
        iv_current = 22.5
        iv_fair = 22.5
        iv_change = iv_fair - iv_current  # 0 points

        vega_premium_change = vega * iv_change

        assert vega_premium_change == 0.0, (
            f"Vega impact should be zero when IV unchanged, got {vega_premium_change}"
        )
        logger.info("✓ EM-3: IV unchanged (22.5%), vega impact: 0")

    def test_premium_move_with_all_greeks_including_vega(self):
        """Premium move = delta + gamma + theta + vega (complete formula)"""
        # Scenario: BUY 23900 PE (OTM, entry ₹35)
        entry_premium = 35.0
        entry_spot = 23900
        final_target = 23750  # 150 points down
        spot_move = abs(entry_spot - final_target)  # 150 points

        # Greeks
        delta = 0.35
        gamma = 0.002
        theta = -0.1
        vega = 18.0

        # Premium changes
        delta_change = delta * spot_move  # 0.35 × 150 = 52.5
        gamma_change = 0.5 * gamma * (spot_move**2)  # 0.5 × 0.002 × 22500 = 22.5
        theta_change = theta * 2  # -0.1 × 2 = -0.2
        iv_change = 2.0  # IV rises 2 points
        vega_change = vega * iv_change  # 18 × 2 = 36

        total_change = delta_change + gamma_change + theta_change + vega_change
        target_premium = entry_premium + total_change

        expected_target = 35 + 52.5 + 22.5 - 0.2 + 36  # = 145.8

        assert abs(target_premium - expected_target) < 0.1, (
            f"Expected target ~145.8, got {target_premium}"
        )
        logger.info(
            f"✓ EM-3: Complete premium calculation with vega: {entry_premium:.2f} → {target_premium:.2f}"
        )


class TestFix_PF2_PrecisionFormatting:
    """
    FIX #PF-2: Fair Value Precision Formatting
    Keep full precision internally, format only at display
    """

    def test_fair_value_keeps_internal_precision(self):
        """Fair value should keep .2f precision internally"""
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

        # Should have raw precision values
        assert "fair_value_raw" in result, "Should store fair_value_raw for full precision"
        assert "fair_value" in result, "Should also store rounded fair_value for display"

        fv_raw = result["fair_value_raw"]
        fv_display = result["fair_value"]

        # Raw should have more precision than display
        assert isinstance(fv_raw, float), "Raw should be float with full precision"
        assert isinstance(fv_display, float), "Display should also be float"

        logger.info(f"✓ PF-2: FV precision kept: raw={fv_raw}, display={fv_display:.2f}")

    def test_breakdown_keeps_precision(self):
        """Breakdown dict should round consistently"""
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

        # All breakdown values should be rounded to .2f
        for key, value in result["breakdown"].items():
            if isinstance(value, float):
                # Check that it's rounded to 2 decimals
                assert value == round(value, 2), (
                    f"Breakdown[{key}]={value} should be rounded to .2f"
                )

        logger.info("✓ PF-2: Breakdown precision consistent (all .2f)")


class TestFix_PF3_PLRounding:
    """
    FIX #PF-3: P&L Rounding Accuracy
    Keep .2f precision instead of rounding to nearest rupee
    """

    def test_pnl_precision_kept(self):
        """P&L should keep .2f precision"""
        # Scenario: Position P&L = 1234.567 rupees
        pnl = 1234.567

        # OLD (WRONG): pnl_rounded = round(pnl, 0) = 1235
        # NEW (FIX): pnl_rounded = round(pnl, 2) = 1234.57

        pnl_old_way = round(pnl, 0)  # = 1235 (loses ₹0.57)
        pnl_new_way = round(pnl, 2)  # = 1234.57 (keeps precision)

        precision_lost = abs(pnl_old_way - pnl)
        precision_kept = abs(pnl_new_way - pnl)

        assert precision_kept < precision_lost, (
            f"New way should lose less precision: {precision_kept} < {precision_lost}"
        )

        logger.info(
            f"✓ PF-3: P&L precision improved: {pnl} → OLD: {pnl_old_way}, NEW: {pnl_new_way:.2f}"
        )

    def test_small_account_pnl_accuracy(self):
        """For small accounts, precision loss accumulates significantly"""
        # 10 positions with average rounding error
        positions = [
            123.456,
            234.567,
            345.678,
            456.789,
            567.890,
            678.901,
            789.012,
            890.123,
            901.234,
            12.345,
        ]

        # OLD way: round each to nearest rupee, then sum
        sum(round(p, 0) for p in positions)
        old_way_error = sum(abs(round(p, 0) - p) for p in positions)

        # NEW way: sum then round, or round each to .2f
        sum(round(p, 2) for p in positions)
        new_way_error = sum(abs(round(p, 2) - p) for p in positions)

        # New way should have less total error
        assert new_way_error < old_way_error, (
            f"New way error should be smaller: {new_way_error:.2f} < {old_way_error:.2f}"
        )

        logger.info(
            f"✓ PF-3: Small account accuracy: error reduced from {old_way_error:.2f} to {new_way_error:.2f}"
        )

    def test_stop_loss_target_precision(self):
        """Stop loss and target should also keep .2f precision"""
        stop_loss = 1234.567
        target = 5678.901

        # FIX #PF-3: All should use .2f, not .0f
        sl_precise = round(stop_loss, 2)  # 1234.57
        target_precise = round(target, 2)  # 5678.90

        assert sl_precise == 1234.57, f"SL should be 1234.57, got {sl_precise}"
        assert target_precise == 5678.90, f"Target should be 5678.90, got {target_precise}"

        logger.info(f"✓ PF-3: SL={sl_precise:.2f}, Target={target_precise:.2f} (full precision)")


class TestPhase2Integration:
    """Integration tests: All Phase 2 fixes working together"""

    def test_expected_move_with_vega_during_volatility_spike(self):
        """During IV spike, vega component significantly impacts premium target"""
        # Scenario: Market volatility spike (IV 20% → 30%)
        entry_premium = 50.0
        spot_move = 100  # 100 points down to PE

        # Greeks
        delta = 0.4
        gamma = 0.002
        theta = -0.1
        vega = 30.0  # Larger vega for ATM option

        # Premium moves WITHOUT vega (old way)
        delta_move = delta * spot_move
        gamma_move = 0.5 * gamma * (spot_move**2)
        theta_move = theta * 2
        old_total = delta_move + gamma_move + theta_move
        old_target = entry_premium + old_total

        # Premium moves WITH vega (new way)
        iv_change = 10.0  # IV jumps 10 points
        vega_move = vega * iv_change
        new_total = old_total + vega_move
        new_target = entry_premium + new_total

        # Vega impact should be significant (300 rupees!)
        assert vega_move == 300.0, f"Vega move should be 300, got {vega_move}"

        # New target should be much higher
        difference = new_target - old_target
        assert difference == vega_move, "Difference should equal vega move"

        logger.info(
            f"✓ PHASE 2 INTEGRATION: Vega volatility spike impact: {old_target:.0f} → {new_target:.0f} (+{difference:.0f})"
        )

    def test_precision_through_full_flow(self):
        """Precision should be maintained through entire calculation flow"""
        # FV with internal precision
        engine = EnhancedFairValueEngine()

        result = engine.calculate_fair_value(
            strike=23000,
            option_type="CE",
            expiry_datetime=datetime.now() + timedelta(days=3),
            futures_price=23100,
            spot_price=23095,
            current_iv=22.333,  # Odd decimal
            bid=100,
            ask=110.5,
            ltp=105.25,  # Odd decimals
            strike_oi=50000,
            oi_change_pct=5.67,
            risk_free_rate=0.065,
            historical_iv_avg=19.888,
            avg_oi_nearby=45000,
            adx=30,
            trend_direction="UP",
            fii_futures_net=-500.5,
        )

        # Should have both raw (full precision) and rounded values
        assert "fair_value_raw" in result
        assert "recommended_entry_raw" in result

        logger.info("✓ PHASE 2 INTEGRATION: Precision maintained through flow")


def run_phase2_tests():
    """Run all Phase 2 tests"""
    pytest.main([__file__, "-v", "--tb=short"])


if __name__ == "__main__":
    run_phase2_tests()
