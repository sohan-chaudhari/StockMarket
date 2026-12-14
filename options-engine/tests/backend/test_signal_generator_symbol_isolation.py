"""
Regression test for the 2026-07-09 cross-symbol state-clobbering fix.

SignalGenerator is a single long-lived instance shared across
NIFTY/BANKNIFTY/FINNIFTY (signal_engine.py calls analyze_market() for every
symbol through the same self.generator each cycle). Before this fix, its
hysteresis/stabilization/lifecycle attributes (_trade_state, _frozen,
_previous_tier, _prev_signal_direction, etc.) were flat instance attributes,
so processing one symbol silently reset another symbol's state on the very
next cycle. This test exercises _checkout_symbol_state/_checkin_symbol_state
directly (the real analyze_market pipeline has too many external
dependencies to drive cheaply here) and proves state now survives
interleaving with a different symbol.
"""

import os
import sys

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from src.strategies.signal_generator import SignalGenerator


class MockRegimeDetector:
    def detect_regime(self, *args, **kwargs):
        return "TRENDING"


class MockIVService:
    def get_iv(self, *args, **kwargs):
        return 20.0


@pytest.fixture
def signal_gen():
    return SignalGenerator(regime_detector=MockRegimeDetector(), iv_service=MockIVService())


class TestSymbolStateIsolation:
    def test_state_survives_interleaved_symbol(self, signal_gen):
        """NIFTY's mutated state must survive a BANKNIFTY cycle running in between."""
        signal_gen._checkout_symbol_state("NIFTY")
        signal_gen._trade_state = "ACTIVE"
        signal_gen._frozen = {"signal_key": "BUY_CE|DIRECTIONAL|23500|CE"}
        signal_gen._previous_tier = "TIER_1_SNIPER"
        signal_gen._prev_signal_direction[(23500, "CE")] = "BUY_CE"
        signal_gen._checkin_symbol_state("NIFTY")

        # A different symbol's cycle runs on the same shared generator instance.
        signal_gen._checkout_symbol_state("BANKNIFTY")
        assert signal_gen._trade_state == "IDLE", "BANKNIFTY must start from fresh defaults, not NIFTY's state"
        assert signal_gen._frozen is None
        assert signal_gen._previous_tier is None
        signal_gen._trade_state = "COMPLETE"
        signal_gen._previous_tier = "TIER_2_STANDARD"
        signal_gen._checkin_symbol_state("BANKNIFTY")

        # Back to NIFTY — its state must be exactly as left, not reset and not
        # polluted by whatever BANKNIFTY's cycle just did.
        signal_gen._checkout_symbol_state("NIFTY")
        assert signal_gen._trade_state == "ACTIVE"
        assert signal_gen._frozen == {"signal_key": "BUY_CE|DIRECTIONAL|23500|CE"}
        assert signal_gen._previous_tier == "TIER_1_SNIPER"
        assert signal_gen._prev_signal_direction == {(23500, "CE"): "BUY_CE"}

    def test_new_symbol_starts_from_true_defaults_not_polluted_scratch(self, signal_gen):
        """A third symbol seen for the first time must start clean, even after
        two other symbols have already mutated the shared scratch attributes."""
        signal_gen._checkout_symbol_state("NIFTY")
        signal_gen._trade_state = "FADING"
        signal_gen._smoothed_score[(23500, "CE")] = 87.5
        signal_gen._checkin_symbol_state("NIFTY")

        signal_gen._checkout_symbol_state("BANKNIFTY")
        signal_gen._trade_state = "COMPLETE"
        signal_gen._checkin_symbol_state("BANKNIFTY")

        signal_gen._checkout_symbol_state("FINNIFTY")
        assert signal_gen._trade_state == "IDLE"
        assert signal_gen._smoothed_score == {}

    def test_dict_valued_state_is_independent_per_symbol(self, signal_gen):
        """_smoothed_score/_prev_cycle_score/_prev_oi_snapshot must be separate
        dict instances per symbol, not the same mutable object leaking across."""
        signal_gen._checkout_symbol_state("NIFTY")
        signal_gen._smoothed_score[(23500, "CE")] = 91.0
        signal_gen._checkin_symbol_state("NIFTY")

        signal_gen._checkout_symbol_state("BANKNIFTY")
        assert (23500, "CE") not in signal_gen._smoothed_score
        signal_gen._smoothed_score[(57000, "CE")] = 42.0
        signal_gen._checkin_symbol_state("BANKNIFTY")

        signal_gen._checkout_symbol_state("NIFTY")
        assert signal_gen._smoothed_score == {(23500, "CE"): 91.0}


class TestPerStrikeDirectionHysteresisIsolation:
    """
    2026-07-10 fix: _prev_signal_direction/_direction_pending/_direction_pend_count
    (the C1 hysteresis deadband + C2 direction-change debounce, explicitly
    labeled "per-strike signal" in the code's own comment) were flat scalars
    despite running inside a loop over up to 10 strikes/cycle (top 5 CE + top
    5 PE by trade volume). Whichever strike was processed LAST each cycle
    silently overwrote the debounce state used for EVERY strike's comparison
    next cycle — and "last" changes cycle-to-cycle as volume ranking shifts,
    so this wasn't even consistently the same strike contaminating itself.
    _smoothed_score/_prev_cycle_score (same function, same loop) already used
    the correct (strike, type)-keyed dict pattern — this fix applies the same
    pattern to the three C1/C2 attributes.
    """

    def test_attrs_are_dicts_not_shared_scalars(self, signal_gen):
        assert isinstance(signal_gen._prev_signal_direction, dict)
        assert isinstance(signal_gen._direction_pending, dict)
        assert isinstance(signal_gen._direction_pend_count, dict)

    def test_two_strikes_direction_state_independent_same_cycle(self, signal_gen):
        # Simulates two strikes processed in the same per-strike loop pass —
        # setting one strike's direction must not affect the other's.
        ce_key = (23500, "CE")
        pe_key = (23500, "PE")
        signal_gen._prev_signal_direction[ce_key] = "BUY_CE"
        signal_gen._direction_pending[ce_key] = "BUY_PE"
        signal_gen._direction_pend_count[ce_key] = 2

        assert signal_gen._prev_signal_direction.get(pe_key) is None
        assert signal_gen._direction_pending.get(pe_key) is None
        assert signal_gen._direction_pend_count.get(pe_key, 0) == 0

        signal_gen._prev_signal_direction[pe_key] = "BUY_PE"
        assert signal_gen._prev_signal_direction[ce_key] == "BUY_CE"  # untouched

    def test_last_strike_processed_does_not_overwrite_earlier_strikes(self, signal_gen):
        # Directly reproduces the bug scenario: processing strike A then strike
        # B then strike C in one cycle (as the real per-strike loop does) must
        # leave each strike's own debounce counter intact, not just C's.
        keys = [(23400, "CE"), (23450, "CE"), (23500, "CE")]
        for i, k in enumerate(keys):
            signal_gen._direction_pend_count[k] = i + 1

        assert signal_gen._direction_pend_count[(23400, "CE")] == 1
        assert signal_gen._direction_pend_count[(23450, "CE")] == 2
        assert signal_gen._direction_pend_count[(23500, "CE")] == 3

    def test_checkin_checkout_preserves_per_strike_dict_across_symbol_switch(self, signal_gen):
        signal_gen._checkout_symbol_state("NIFTY")
        signal_gen._prev_signal_direction[(23400, "CE")] = "BUY_CE"
        signal_gen._prev_signal_direction[(23500, "PE")] = "BUY_PE"
        signal_gen._checkin_symbol_state("NIFTY")

        signal_gen._checkout_symbol_state("BANKNIFTY")
        assert signal_gen._prev_signal_direction == {}
        signal_gen._prev_signal_direction[(57000, "CE")] = "BUY_CE"
        signal_gen._checkin_symbol_state("BANKNIFTY")

        signal_gen._checkout_symbol_state("NIFTY")
        assert signal_gen._prev_signal_direction == {
            (23400, "CE"): "BUY_CE",
            (23500, "PE"): "BUY_PE",
        }
