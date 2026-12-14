"""
Tests for SMCExtractor._attach_ob_quality — added 2026-07-10 (Phase 3 of the
trade_orchestrator SL/TP redesign). Combines volume_ratio + impulse_pct
(already attached in detect_order_blocks) with an FVG-overlap check into a
composite 0-100ish "quality" field per order block, mirroring the scale
already used by oi_data's walls_quality.
"""

import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from src.strategies.smc_extractor import SMCExtractor


def _ob(ob_type="BULLISH", top=100.0, bottom=95.0, volume_ratio=1.0, impulse_pct=0.0):
    return {
        "type": ob_type,
        "top": top,
        "bottom": bottom,
        "time": "2026-07-10T10:00:00",
        "mitigated": False,
        "volume_ratio": volume_ratio,
        "impulse_pct": impulse_pct,
    }


def _fvg(fvg_type="BULLISH", top=99.0, bottom=96.0):
    return {"type": fvg_type, "top": top, "bottom": bottom, "time": "2026-07-10T10:00:00"}


class TestAttachObQuality:
    def test_baseline_quality_with_no_bonuses(self):
        extractor = SMCExtractor()
        obs = extractor._attach_ob_quality([_ob(volume_ratio=1.0, impulse_pct=0.0)], [])
        assert obs[0]["quality"] == 50.0

    def test_high_volume_ratio_raises_quality(self):
        extractor = SMCExtractor()
        obs = extractor._attach_ob_quality([_ob(volume_ratio=2.0, impulse_pct=0.0)], [])
        assert obs[0]["quality"] == 65.0  # 50 + min(20, (2.0-1.0)*15) = 50+15

    def test_volume_ratio_bonus_caps_at_20(self):
        extractor = SMCExtractor()
        obs = extractor._attach_ob_quality([_ob(volume_ratio=5.0, impulse_pct=0.0)], [])
        assert obs[0]["quality"] == 70.0  # 50 + min(20, 4.0*15=60) = 50+20

    def test_large_impulse_raises_quality(self):
        extractor = SMCExtractor()
        obs = extractor._attach_ob_quality([_ob(volume_ratio=1.0, impulse_pct=1.5)], [])
        assert obs[0]["quality"] == 65.0  # 50 + min(20, 1.5*10=15) = 50+15

    def test_impulse_bonus_caps_at_20(self):
        extractor = SMCExtractor()
        obs = extractor._attach_ob_quality([_ob(volume_ratio=1.0, impulse_pct=5.0)], [])
        assert obs[0]["quality"] == 70.0  # 50 + min(20, 50) = 50+20

    def test_negative_impulse_pct_treated_as_magnitude(self):
        extractor = SMCExtractor()
        obs = extractor._attach_ob_quality([_ob(volume_ratio=1.0, impulse_pct=-1.5)], [])
        assert obs[0]["quality"] == 65.0

    def test_overlapping_same_direction_fvg_adds_bonus(self):
        extractor = SMCExtractor()
        obs = extractor._attach_ob_quality(
            [_ob(ob_type="BULLISH", top=100.0, bottom=95.0)],
            [_fvg(fvg_type="BULLISH", top=99.0, bottom=96.0)],
        )
        assert obs[0]["quality"] == 60.0  # 50 + 10 overlap bonus

    def test_non_overlapping_fvg_no_bonus(self):
        extractor = SMCExtractor()
        obs = extractor._attach_ob_quality(
            [_ob(ob_type="BULLISH", top=100.0, bottom=95.0)],
            [_fvg(fvg_type="BULLISH", top=200.0, bottom=190.0)],
        )
        assert obs[0]["quality"] == 50.0

    def test_opposite_direction_fvg_overlap_ignored(self):
        extractor = SMCExtractor()
        obs = extractor._attach_ob_quality(
            [_ob(ob_type="BULLISH", top=100.0, bottom=95.0)],
            [_fvg(fvg_type="BEARISH", top=99.0, bottom=96.0)],
        )
        assert obs[0]["quality"] == 50.0

    def test_quality_caps_at_100(self):
        extractor = SMCExtractor()
        obs = extractor._attach_ob_quality(
            [_ob(ob_type="BULLISH", top=100.0, bottom=95.0, volume_ratio=5.0, impulse_pct=5.0)],
            [_fvg(fvg_type="BULLISH", top=99.0, bottom=96.0)],
        )
        assert obs[0]["quality"] == 100.0  # 50+20+20+10 = 100, capped

    def test_missing_volume_ratio_and_impulse_pct_default_gracefully(self):
        extractor = SMCExtractor()
        ob = {"type": "BULLISH", "top": 100.0, "bottom": 95.0, "time": "x", "mitigated": False}
        obs = extractor._attach_ob_quality([ob], [])
        assert obs[0]["quality"] == 50.0

    def test_multiple_obs_scored_independently(self):
        extractor = SMCExtractor()
        obs = extractor._attach_ob_quality(
            [_ob(volume_ratio=1.0, impulse_pct=0.0), _ob(volume_ratio=2.0, impulse_pct=0.0)], []
        )
        assert obs[0]["quality"] == 50.0
        assert obs[1]["quality"] == 65.0
