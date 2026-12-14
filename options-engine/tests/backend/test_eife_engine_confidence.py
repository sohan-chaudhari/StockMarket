"""
Tests for EIFEEngine._calc_confidence's net_delta_oi_zscore wiring — added
2026-07-10. No test coverage existed for eife_engine.py before this session.

net_delta_oi_zscore was computed every cycle, persisted, and displayed on the
dashboard (styled identically to pcr_zscore, which drives pillar2) but had
zero influence on ifs/confidence — purely decorative. Not added as a new
directional pillar (net OI-added alone is ambiguous without price context,
and risks double-counting pillar2's PCR-trend signal); instead treated as
corroborating evidence — confidence rises when it agrees with the overall
vote direction, falls when it contradicts.
"""

import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from scripts.engine.eife_engine import EIFEEngine, CONF_ND_MAX_PCT


def _bullish_pillar(strength=1.0):
    return {"vote": "BULLISH", "strength": strength, "reason": "test"}


def _bearish_pillar(strength=1.0):
    return {"vote": "BEARISH", "strength": strength, "reason": "test"}


class TestNetDeltaOiConfidenceAdjustment:
    def _engine(self):
        return EIFEEngine()

    def test_no_adjustment_when_zscore_not_provided(self):
        eng = self._engine()
        result = eng._calc_confidence([_bullish_pillar()], [None, None], rvol=1.0, hhi_zscore=None)
        assert result["net_oi_delta_impact"] == 0.0

    def test_no_adjustment_when_direction_sign_zero(self):
        eng = self._engine()
        result = eng._calc_confidence(
            [_bullish_pillar()], [None, None], rvol=1.0, hhi_zscore=None,
            net_delta_oi_zscore=2.5, net_direction_sign=0,
        )
        assert result["net_oi_delta_impact"] == 0.0

    def test_agreeing_direction_boosts_confidence(self):
        eng = self._engine()
        base = eng._calc_confidence([_bullish_pillar()], [None, None], rvol=1.0, hhi_zscore=None)
        boosted = eng._calc_confidence(
            [_bullish_pillar()], [None, None], rvol=1.0, hhi_zscore=None,
            net_delta_oi_zscore=2.5, net_direction_sign=1,  # positive nd_z, bullish direction — agree
        )
        assert boosted["net_oi_delta_impact"] > 0
        assert boosted["confidence"] > base["confidence"]

    def test_contradicting_direction_reduces_confidence(self):
        eng = self._engine()
        base = eng._calc_confidence([_bullish_pillar()], [None, None], rvol=1.0, hhi_zscore=None)
        reduced = eng._calc_confidence(
            [_bullish_pillar()], [None, None], rvol=1.0, hhi_zscore=None,
            net_delta_oi_zscore=-2.5, net_direction_sign=1,  # negative nd_z, bullish direction — contradict
        )
        assert reduced["net_oi_delta_impact"] < 0
        assert reduced["confidence"] < base["confidence"]

    def test_bearish_direction_agreement_uses_sign_correctly(self):
        eng = self._engine()
        base = eng._calc_confidence([_bearish_pillar()], [None, None], rvol=1.0, hhi_zscore=None)
        boosted = eng._calc_confidence(
            [_bearish_pillar()], [None, None], rvol=1.0, hhi_zscore=None,
            net_delta_oi_zscore=-2.5, net_direction_sign=-1,  # both negative — agree
        )
        assert boosted["net_oi_delta_impact"] > 0
        assert boosted["confidence"] > base["confidence"]

    def test_adjustment_magnitude_clamped_to_max_pct(self):
        eng = self._engine()
        result = eng._calc_confidence(
            [_bullish_pillar()], [None, None], rvol=1.0, hhi_zscore=None,
            net_delta_oi_zscore=10.0, net_direction_sign=1,  # extreme z, well past clamp range
        )
        assert abs(result["net_oi_delta_impact"]) <= CONF_ND_MAX_PCT + 1e-9

    def test_weak_zscore_below_strength_floor_produces_no_meaningful_adjustment(self):
        eng = self._engine()
        result = eng._calc_confidence(
            [_bullish_pillar()], [None, None], rvol=1.0, hhi_zscore=None,
            net_delta_oi_zscore=0.2, net_direction_sign=1,  # below _zscore_strength's 0.5 floor
        )
        assert result["net_oi_delta_impact"] == 0.0

    def test_zero_total_strength_still_returns_net_oi_delta_impact_key(self):
        eng = self._engine()
        result = eng._calc_confidence([], [None, None], rvol=1.0, hhi_zscore=None)
        assert result["net_oi_delta_impact"] == 0.0
        assert result["confidence"] == 0.0


class TestUpdateRollingStatsDecimalStringChain:
    """Regression (2026-07-10): _update_rolling_stats (which feeds
    net_delta_oi_zscore, tested above) did bare int(o.get("oi")) on live
    chain data — AngelOne's feed can return oi/oi_change/volume as decimal
    strings ('91.00'), same bug class as the 2026-06-29 strikeprice fix and
    the 2026-07-07 chain_analytics.py fix. A crash here would have silently
    killed the whole EIFE cycle for a symbol."""

    def test_decimal_string_chain_does_not_crash(self):
        eng = EIFEEngine()
        chain = [
            {"optionType": "CE", "oi": "1000.00", "oi_change": "50.00", "volume": "200.00"},
            {"optionType": "PE", "oi": "900.00", "oi_change": "-30.00", "volume": "150.00"},
        ]
        result = eng._update_rolling_stats({"pcr_change": 0.01, "hhi": {"hhi": 0.05}}, {}, chain)
        assert "net_delta_oi_zscore" in result
        assert "rvol" in result

