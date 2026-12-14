import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from src.strategies.analyzers.regime_scorer import calculate_regime_score


def test_trending_adx_25_scores_7_5():
    score, pros, cons = calculate_regime_score(25, "TRENDING_BULLISH", False)
    assert score == 7.5


def test_trending_adx_43_3_scores_35():
    score, pros, cons = calculate_regime_score(43.3, "TRENDING_BULLISH", False)
    assert score == pytest.approx(35.0, abs=0.1)


def test_trending_adx_20_scores_0():
    score, pros, cons = calculate_regime_score(20, "TRENDING_BULLISH", False)
    assert score == 0


def test_no_trend_returns_0():
    score, pros, cons = calculate_regime_score(15, "RANGING", False)
    assert score == 0
    assert any("No Trend" in c for c in cons)


def test_exhaustion_adx_55_reduces_15pct():
    score, pros, cons = calculate_regime_score(55, "TRENDING_BULLISH", True)
    expected = min(35, max(0, (55 - 20) * 1.5)) * 0.85
    assert score == expected
    assert any("Exhaustion" in c for c in cons)


def test_parabolic_adx_65_does_not_below_15():
    score, pros, cons = calculate_regime_score(65, "TRENDING_BULLISH", True)
    assert score >= 15
    assert any("Parabolic" in c for c in cons)


def test_parabolic_adx_65_less_than_no_exhaustion():
    score_exh, _, _ = calculate_regime_score(65, "TRENDING_BULLISH", True)
    score_no, _, _ = calculate_regime_score(65, "TRENDING_BULLISH", False)
    assert score_exh < score_no


def test_exhaustion_not_applied_when_not_confirmed():
    score, pros, cons = calculate_regime_score(55, "TRENDING_BULLISH", False)
    expected = min(35, max(0, (55 - 20) * 1.5))
    assert score == expected


def test_trending_adds_pros():
    score, pros, cons = calculate_regime_score(30, "TRENDING_BULLISH", False)
    assert any("Elevated Momentum" in p for p in pros)
