"""
Tests for the E5 velocity gate fix (2026-07-29, session 31).

Root cause: _prev_cycle_score stores the RAW pre-EMA eval_score (can exceed 100,
e.g., 111 when multiple pillar scores compound), while total_confidence is
post-EMA capped at max(0, min(100, ...)).  The old gate compared these apples-to-
oranges values:

    if _prev >= entry_threshold and total_confidence < _prev - 5:

When _prev=111 and total_confidence=100 (genuinely max-strength signal), the gate
fired because 100 < 106, even though the signal was still at its MAXIMUM possible
value.  This blocked every valid NIFTY DIRECTIONAL trade during the session
(10:15-15:00 IST on 2026-07-29).

Fix: add `and total_confidence < entry_threshold + 10` so the gate only fires when
the signal has declined close to the entry threshold — not when total_confidence is
still well above it.

NOTE: calculate_adaptive_threshold() caps entry_threshold at max(50, min(70, ...)),
so entry_threshold is always 50-70.  With the fix, for any total_confidence >= 80,
the gate can never fire (80 < 70+10=80 is False).  Score=100 always passes.
"""

import os
import sys

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))


# ---------------------------------------------------------------------------
# Pure boolean reproduction of the gate condition (before and after fix)
# ---------------------------------------------------------------------------

def _old_gate(prev, total_confidence, entry_threshold):
    """Old (buggy) velocity gate condition."""
    return (
        prev >= entry_threshold
        and total_confidence < prev - 5
    )


def _new_gate(prev, total_confidence, entry_threshold):
    """New (fixed) velocity gate condition."""
    return (
        prev >= entry_threshold
        and total_confidence < prev - 5
        and total_confidence < entry_threshold + 10
    )


class TestVelocityGateFix:
    """Verifies the E5 velocity gate does not block max-strength signals."""

    # ------------------------------------------------------------------
    # Core bug scenario — the exact values observed on 2026-07-29 10:40 IST
    # ------------------------------------------------------------------

    def test_max_strength_signal_not_blocked(self):
        """
        _prev=111 (raw eval spike above 100), total_confidence=100 (capped max),
        entry_threshold=70 (highest possible from adaptive threshold).
        Old gate: fires (blocks trade). New gate: does NOT fire.
        """
        prev, tc, threshold = 111, 100, 70
        assert _old_gate(prev, tc, threshold) is True, "Old gate should fire (demonstrating the bug)"
        assert _new_gate(prev, tc, threshold) is False, "New gate must NOT fire for max-strength signal"

    def test_max_strength_low_threshold_not_blocked(self):
        """
        Same raw spike, lower threshold (50 = minimum adaptive threshold).
        total_confidence=100 >= 50+10=60, gate must NOT fire.
        """
        prev, tc, threshold = 111, 100, 50
        assert _old_gate(prev, tc, threshold) is True   # was buggy
        assert _new_gate(prev, tc, threshold) is False  # fixed

    def test_max_strength_mid_threshold_not_blocked(self):
        """
        Typical threshold=65, raw spike=108, total_confidence=100.
        Gate must NOT fire — signal is at ceiling.
        """
        prev, tc, threshold = 108, 100, 65
        assert _new_gate(prev, tc, threshold) is False

    # ------------------------------------------------------------------
    # Genuine declining signal near threshold — gate SHOULD still fire
    # ------------------------------------------------------------------

    def test_genuine_declining_signal_blocked(self):
        """
        Signal dropped from 78 to 69 (above threshold 65 but declining toward it).
        Both old and new gate fire — correct behavior preserved.
        """
        prev, tc, threshold = 78, 69, 65
        assert _old_gate(prev, tc, threshold) is True
        assert _new_gate(prev, tc, threshold) is True

    def test_threshold_boundary_blocks_declining(self):
        """
        Signal at exactly threshold+9 (= 79 for threshold=70) that dropped 8 pts.
        New gate: 79 < 70+10=80 → True → fires. Correct (borderline territory).
        """
        prev, tc, threshold = 87, 79, 70
        assert _new_gate(prev, tc, threshold) is True

    def test_signal_above_threshold_plus_10_not_blocked(self):
        """
        Signal at 95 that dropped from 102 (raw). total_confidence=95 >= threshold+10=80.
        New gate: 95 < 80 → False → does NOT fire. Signal still strong.
        """
        prev, tc, threshold = 102, 95, 70
        assert _old_gate(prev, tc, threshold) is True   # old fired incorrectly
        assert _new_gate(prev, tc, threshold) is False  # new correctly passes

    # ------------------------------------------------------------------
    # Boundary cases
    # ------------------------------------------------------------------

    def test_exactly_at_threshold_plus_10_boundary(self):
        """
        total_confidence == entry_threshold + 10 exactly.
        Condition is strict-less-than, so NOT < means gate does NOT fire.
        """
        threshold = 65
        tc = threshold + 10  # = 75
        prev = 90
        assert _new_gate(prev, tc, threshold) is False  # 75 < 75 is False

    def test_one_below_threshold_plus_10_fires(self):
        """total_confidence one below entry_threshold + 10 — gate fires."""
        threshold = 65
        tc = threshold + 10 - 1  # = 74
        prev = 90
        assert _new_gate(prev, tc, threshold) is True   # 74 < 75 is True

    def test_prev_below_threshold_gate_never_fires(self):
        """
        If _prev < entry_threshold (signal wasn't above threshold last cycle),
        the gate should never fire regardless of total_confidence.
        """
        prev, tc, threshold = 60, 50, 65  # prev=60 < threshold=65
        assert _new_gate(prev, tc, threshold) is False

    def test_no_velocity_change_gate_never_fires(self):
        """
        Score stayed constant (prev == total_confidence).
        total_confidence < prev - 5 is False → gate never fires.
        """
        prev, tc, threshold = 80, 80, 65
        assert _new_gate(prev, tc, threshold) is False

    def test_small_decline_within_5pts_not_blocked(self):
        """
        Score fell by 4 pts (within the 5-pt grace window).
        total_confidence < prev - 5 is False → gate never fires.
        """
        prev, tc, threshold = 80, 76, 65  # 76 < 75? No: 80-5=75, 76 not < 75
        assert _new_gate(prev, tc, threshold) is False

    def test_decline_of_exactly_5_pts_not_blocked(self):
        """
        Score fell by exactly 5 pts. total_confidence < prev - 5 requires
        strictly-less, so decline of 5 is NOT gated (must be > 5).
        """
        prev, tc, threshold = 80, 75, 65  # 75 < 75 is False
        assert _new_gate(prev, tc, threshold) is False
