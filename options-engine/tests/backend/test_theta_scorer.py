"""
Tests for ThetaScorer.calculate_theta_opportunity_score.

History: the OI-wall gate (`oi_walls_quality < N`) was added, then
recalibrated from 50 to 12 on 2026-07-10 after live data showed 50 could
never clear (observed walls_quality 7.0-9.6). That recalibration reasoned
"set the threshold just above the observed ambient ceiling (~9.6)" — but a
threshold placed just above the entire observed range can, by construction,
still never clear under real conditions. Confirmed live 2026-07-15:
theta_score was 0.0 on every single live cycle for both symbols, and the
real walls_quality computed against the actual cached NIFTY chain that day
was 8.6 — still below 12. The gate was removed entirely 2026-07-15 rather
than attempting a third guess at the number; oi_walls_quality is now an
unused parameter kept for backward compatibility with existing callers.
"""

import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from src.strategies.theta_scorer import ThetaScorer


class TestOiWallGateRemoved:
    def _favorable_inputs(self, oi_walls_quality):
        # VIX high, ranging market, high IV rank — everything else maximally
        # favorable so oi_walls_quality's (lack of) effect is the only thing
        # under test.
        return dict(vix=20.0, adx=10.0, iv_rank=80.0, oi_walls_quality=oi_walls_quality)

    def test_low_walls_quality_no_longer_zeroes_score(self):
        # 8.6 is today's real live-observed NIFTY value — the exact reading
        # that used to force theta_score to 0 under the old >=12 gate.
        scorer = ThetaScorer()
        result = scorer.calculate_theta_opportunity_score(**self._favorable_inputs(8.6))
        assert result["theta_score"] > 0
        assert result["recommendation"] is not None
        assert "OI walls weak" not in result["reasoning"]

    def test_zero_walls_quality_no_longer_zeroes_score(self):
        # The old gate's most aggressive case — walls_quality=0 — must no
        # longer force theta_score to 0 either, proving the gate is gone
        # entirely, not just loosened.
        scorer = ThetaScorer()
        result = scorer.calculate_theta_opportunity_score(**self._favorable_inputs(0.0))
        assert result["theta_score"] > 0

    def test_high_walls_quality_gives_identical_score_to_low(self):
        # Since oi_walls_quality no longer participates in the calculation
        # at all, any value should produce the same result given otherwise
        # identical inputs.
        scorer = ThetaScorer()
        low = scorer.calculate_theta_opportunity_score(**self._favorable_inputs(0.0))
        high = scorer.calculate_theta_opportunity_score(**self._favorable_inputs(99.0))
        assert low["theta_score"] == high["theta_score"]
        assert low["recommendation"] == high["recommendation"]

    def test_best_case_reaches_dispatch_threshold(self):
        # resolve_theta_dispatch_signal() requires theta_score >= 40 --
        # confirm a genuinely favorable (but realistic) combination can
        # actually clear it now that the walls gate can't block it.
        scorer = ThetaScorer()
        result = scorer.calculate_theta_opportunity_score(vix=20.0, adx=10.0, iv_rank=80.0, oi_walls_quality=0.0)
        assert result["theta_score"] >= 40

    def test_trending_market_still_overrides_regardless_of_walls_quality(self):
        # ADX >= 28 forces recommended=None independent of the walls-gate
        # removal.
        scorer = ThetaScorer()
        result = scorer.calculate_theta_opportunity_score(
            vix=20.0, adx=35.0, iv_rank=80.0, oi_walls_quality=20.0,
        )
        assert result["recommendation"] is None

    def test_low_iv_rank_safety_override_still_applies(self):
        # iv_rank < 30 still force-zeroes theta_score -- unrelated to the
        # walls-gate removal, must still work.
        scorer = ThetaScorer()
        result = scorer.calculate_theta_opportunity_score(vix=20.0, adx=10.0, iv_rank=20.0, oi_walls_quality=50.0)
        assert result["theta_score"] == 0
        assert result["recommendation"] is None
