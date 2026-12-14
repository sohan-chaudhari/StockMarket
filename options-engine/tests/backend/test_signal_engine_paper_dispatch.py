"""
Regression tests for the 2026-07-09 dispatch-bypass fix in
scripts/engine/signal_engine.py.

Before the fix, resolve_paper_dispatch_signal's logic injected a regime-based
direction into the paper-trading engine on ANY suppressed (NO_SIGNAL/NO_TRADE)
signal_generator output, regardless of how far Layer 1's own E2 two-cycle
confirmation or Fix-A trade-type stabilization was from actually confirming
it — silently bypassing both mechanisms. This test proves the fix only
injects when Layer 1 itself is exactly one cycle from clearing.
"""

import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from scripts.engine.signal_engine import resolve_paper_dispatch_signal, resolve_theta_dispatch_signal


def _base_result(**overrides):
    result = {
        "top_opportunity": {"strike": 23500, "type": "CE", "ltp": 120.0},
        "total_score": 72.0,
        "theta_score": 0.0,
        "raw_trade_type": "DIRECTIONAL",
        "signal": "NO_SIGNAL",
        "regime_details": {"regime": "TRENDING_BULLISH"},
        "_e2_confirm_next_direction": None,
        "_stabilization_near_confirm": False,
    }
    result.update(overrides)
    return result


class TestScoreAndTypeGate:
    def test_below_score_threshold_never_dispatches(self):
        result = _base_result(total_score=59.0, theta_score=0.0, signal="BUY_CE")
        assert resolve_paper_dispatch_signal(result) is None

    def test_non_directional_raw_type_never_dispatches(self):
        result = _base_result(raw_trade_type="THETA", signal="THETA_CE")
        assert resolve_paper_dispatch_signal(result) is None

    def test_no_top_opportunity_never_dispatches(self):
        result = _base_result(top_opportunity=None, signal="BUY_CE")
        assert resolve_paper_dispatch_signal(result) is None


class TestOiFlowFloorBlocksDispatch:
    """
    2026-07-15: signal_generator.py's OI/Flow hard floor sets
    result["oi_flow_block_reason"] when a DIRECTIONAL entry's OI or Flow
    pillar is below 20% of its max. This must block dispatch unconditionally
    -- including when the E2/stabilization injection logic would otherwise
    fire, since the floor is about positioning/flow quality, not confirmation
    timing, and a coincidental "one cycle from confirming" state must never
    bypass it.
    """

    def test_already_confirmed_signal_still_blocked_when_floor_set(self):
        # Without oi_flow_block_reason this would pass through unchanged
        # (see TestAlreadyConfirmedSignal below) -- with it set, must be None.
        result = _base_result(signal="BUY_CE", oi_flow_block_reason="LOW OI")
        assert resolve_paper_dispatch_signal(result) is None

    def test_low_flow_reason_also_blocks(self):
        result = _base_result(signal="BUY_CE", oi_flow_block_reason="LOW FLOW")
        assert resolve_paper_dispatch_signal(result) is None

    def test_combined_reason_also_blocks(self):
        result = _base_result(signal="BUY_CE", oi_flow_block_reason="LOW OI & LOW FLOW")
        assert resolve_paper_dispatch_signal(result) is None

    def test_e2_confirm_next_direction_cannot_bypass_the_floor(self):
        # The exact edge case the floor's own docstring calls out: E2 being
        # "one cycle from confirming" must not let a coincidental injection
        # slip past the OI/Flow block.
        result = _base_result(
            signal="NO_SIGNAL",
            oi_flow_block_reason="LOW OI",
            _e2_confirm_next_direction="BUY_CE",
        )
        assert resolve_paper_dispatch_signal(result) is None

    def test_stabilization_near_confirm_cannot_bypass_the_floor(self):
        result = _base_result(
            signal="NO_SIGNAL",
            oi_flow_block_reason="LOW FLOW",
            _stabilization_near_confirm=True,
        )
        assert resolve_paper_dispatch_signal(result) is None

    def test_none_reason_does_not_block(self):
        # Sanity: the field being present-but-None (the common case) must not
        # accidentally block every dispatch.
        result = _base_result(signal="BUY_CE", oi_flow_block_reason=None)
        assert resolve_paper_dispatch_signal(result) is result


class TestAlreadyConfirmedSignal:
    def test_directional_signal_passes_through_unchanged(self):
        result = _base_result(signal="BUY_CE")
        out = resolve_paper_dispatch_signal(result)
        assert out is result
        assert out["signal"] == "BUY_CE"


class TestSuppressedSignalGating:
    def test_suppressed_far_from_confirming_does_not_dispatch(self):
        """Cycle 1 of a 10-cycle stabilization window — must NOT inject."""
        result = _base_result(
            signal="NO_SIGNAL",
            _e2_confirm_next_direction=None,
            _stabilization_near_confirm=False,
        )
        assert resolve_paper_dispatch_signal(result) is None

    def test_e2_one_cycle_from_confirming_injects_e2_direction(self):
        result = _base_result(
            signal="NO_SIGNAL",
            regime_details={"regime": "TRENDING_BEARISH"},  # would suggest BUY_PE
            _e2_confirm_next_direction="BUY_CE",  # but E2 says CE is what's pending
            top_opportunity={"strike": 23500, "type": "CE", "ltp": 120.0},
        )
        out = resolve_paper_dispatch_signal(result)
        assert out is not None
        # E2's specific pending direction wins over the regime guess.
        assert out["signal"] == "BUY_CE"
        assert out["trade_type"] == "DIRECTIONAL"

    def test_stabilization_one_cycle_from_confirming_injects_from_regime(self):
        result = _base_result(
            signal="NO_SIGNAL",
            regime_details={"regime": "TRENDING_BULLISH"},
            _stabilization_near_confirm=True,
            top_opportunity={"strike": 23500, "type": "CE", "ltp": 120.0},
        )
        out = resolve_paper_dispatch_signal(result)
        assert out is not None
        assert out["signal"] == "BUY_CE"

    def test_sell_direction_e2_hint_does_not_leak_into_buy_injection(self):
        """_e2_confirm_next_direction of THETA_CE/THETA_PE must not be treated
        as a BUY direction to inject — those belong to the theta path, not
        this DIRECTIONAL-only dispatch."""
        result = _base_result(
            signal="NO_SIGNAL",
            regime_details={"regime": "SIDEWAYS"},
            _e2_confirm_next_direction="THETA_CE",
            _stabilization_near_confirm=False,
        )
        assert resolve_paper_dispatch_signal(result) is None

    def test_sideways_regime_with_no_e2_hint_does_not_dispatch(self):
        result = _base_result(
            signal="NO_SIGNAL",
            regime_details={"regime": "SIDEWAYS"},
            _stabilization_near_confirm=True,
        )
        assert resolve_paper_dispatch_signal(result) is None

    def test_mismatched_option_type_blocks_injection(self):
        """top_opportunity is a PE but regime/E2 says inject BUY_CE — must not
        place the wrong trade."""
        result = _base_result(
            signal="NO_SIGNAL",
            regime_details={"regime": "TRENDING_BULLISH"},
            _stabilization_near_confirm=True,
            top_opportunity={"strike": 23500, "type": "PE", "ltp": 120.0},
        )
        assert resolve_paper_dispatch_signal(result) is None


def _theta_result(**overrides):
    result = {
        "top_opportunity": {"strike": 23500, "type": "CE", "ltp": 45.0},
        "raw_trade_type": "THETA",
        "theta_score": 45.0,
        "signal": "THETA_CE",
    }
    result.update(overrides)
    return result


class TestResolveThetaDispatchSignal:
    """resolve_theta_dispatch_signal() — the Phase 3 counterpart to
    resolve_paper_dispatch_signal(), added 2026-07-13. Deliberately single-leg
    only: THETA_CE/THETA_PE dispatch, THETA_STRANGLE/etc. never do (that's
    Phase 4, explicitly deferred)."""

    def test_theta_ce_above_threshold_dispatches(self):
        result = _theta_result()
        assert resolve_theta_dispatch_signal(result) is result

    def test_theta_pe_above_threshold_dispatches(self):
        result = _theta_result(signal="THETA_PE", top_opportunity={"strike": 23000, "type": "PE", "ltp": 40.0})
        assert resolve_theta_dispatch_signal(result) is result

    def test_below_score_threshold_never_dispatches(self):
        result = _theta_result(theta_score=19.9)
        assert resolve_theta_dispatch_signal(result) is None

    def test_exactly_at_threshold_dispatches(self):
        result = _theta_result(theta_score=20.0)
        assert resolve_theta_dispatch_signal(result) is not None

    def test_non_theta_raw_type_never_dispatches(self):
        result = _theta_result(raw_trade_type="DIRECTIONAL")
        assert resolve_theta_dispatch_signal(result) is None

    def test_no_top_opportunity_never_dispatches(self):
        result = _theta_result(top_opportunity=None)
        assert resolve_theta_dispatch_signal(result) is None

    def test_strangle_signal_never_dispatches(self):
        """Dual-leg strangle/spread signals are explicitly out of scope for
        this phase — must not dispatch even with a qualifying theta_score."""
        result = _theta_result(signal="THETA_STRANGLE")
        assert resolve_theta_dispatch_signal(result) is None

    def test_wide_strangle_signal_never_dispatches(self):
        result = _theta_result(signal="THETA_WIDE_STRANGLE")
        assert resolve_theta_dispatch_signal(result) is None

    def test_credit_spread_signal_never_dispatches(self):
        result = _theta_result(signal="THETA_CREDIT_SPREAD")
        assert resolve_theta_dispatch_signal(result) is None

    def test_no_signal_never_dispatches(self):
        result = _theta_result(signal="NO_SIGNAL")
        assert resolve_theta_dispatch_signal(result) is None

    def test_directional_signal_with_theta_raw_type_never_dispatches(self):
        """Defensive: raw_trade_type THETA but signal still says BUY_CE
        (shouldn't happen given signal_generator's own invariants, but this
        function must not accidentally dispatch a directional-looking signal
        through the theta path)."""
        result = _theta_result(signal="BUY_CE")
        assert resolve_theta_dispatch_signal(result) is None
