import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.iv_regime import detect_iv_regime, EXPANSION, CRUSH, STABLE


def _rows(ivs):
    # detect_iv_regime expects DESC-by-time ordering (most recent first),
    # matching db_manager.load_flow_history's real ORDER BY computed_at DESC.
    return [{"atm_iv": v} for v in ivs]


def test_expansion_detected_when_iv_rises_past_threshold():
    # current=18.4, reference (5 back)=15.0 -> +22.67% >= 15% threshold
    ivs = [18.4, 17.9, 17.0, 16.5, 15.8, 15.0, 14.8, 14.5]
    result = detect_iv_regime(_rows(ivs), window=5, threshold_pct=15.0)
    assert result["regime"] == EXPANSION
    assert result["current_iv"] == 18.4
    assert result["reference_iv"] == 15.0


def test_crush_detected_when_iv_falls_past_threshold():
    # current=12.0, reference=15.0 -> -20% <= -15% threshold
    ivs = [12.0, 12.8, 13.5, 14.0, 14.5, 15.0, 15.2, 15.5]
    result = detect_iv_regime(_rows(ivs), window=5, threshold_pct=15.0)
    assert result["regime"] == CRUSH


def test_stable_when_change_below_threshold():
    ivs = [15.5, 15.4, 15.3, 15.2, 15.1, 15.0, 14.9, 14.8]
    result = detect_iv_regime(_rows(ivs), window=5, threshold_pct=15.0)
    assert result["regime"] == STABLE


def test_stable_at_exact_threshold_boundary_uses_inclusive_expansion():
    # exactly +15% should classify as EXPANSION (>=), not STABLE
    ivs = [11.5, 0, 0, 0, 0, 10.0]
    result = detect_iv_regime(_rows(ivs), window=5, threshold_pct=15.0)
    assert result["pct_change"] == 15.0
    assert result["regime"] == EXPANSION


def test_insufficient_history_returns_stable_with_no_reference():
    ivs = [15.0, 14.8, 14.5]  # only 3 points, window=5
    result = detect_iv_regime(_rows(ivs), window=5, threshold_pct=15.0)
    assert result["regime"] == STABLE
    assert result["reference_iv"] is None
    assert result["current_iv"] == 15.0


def test_empty_history():
    result = detect_iv_regime([], window=5, threshold_pct=15.0)
    assert result["regime"] == STABLE
    assert result["current_iv"] is None
    assert result["reference_iv"] is None


def test_all_null_iv_values():
    rows = [{"atm_iv": None}, {"atm_iv": None}]
    result = detect_iv_regime(rows, window=5, threshold_pct=15.0)
    assert result["current_iv"] is None


def test_skips_null_values_within_series():
    # nulls interspersed should be filtered out before indexing
    rows = [{"atm_iv": 18.0}, {"atm_iv": None}, {"atm_iv": 17.0}, {"atm_iv": 16.0},
            {"atm_iv": 15.5}, {"atm_iv": 15.0}, {"atm_iv": None}, {"atm_iv": 14.5}]
    result = detect_iv_regime(rows, window=5, threshold_pct=10.0)
    # after filtering nulls: [18.0, 17.0, 16.0, 15.5, 15.0, 14.5] -> current=18.0, ref(index5)=14.5
    assert result["current_iv"] == 18.0
    assert result["reference_iv"] == 14.5


def test_decimal_type_values_handled():
    from decimal import Decimal
    rows = [{"atm_iv": Decimal("18.4")}, {"atm_iv": Decimal("17.0")}, {"atm_iv": Decimal("16.5")},
            {"atm_iv": Decimal("16.0")}, {"atm_iv": Decimal("15.5")}, {"atm_iv": Decimal("15.0")}]
    result = detect_iv_regime(rows, window=5, threshold_pct=15.0)
    assert result["current_iv"] == 18.4
    assert isinstance(result["current_iv"], float)


def test_zero_reference_iv_does_not_crash():
    ivs = [10.0, 0, 0, 0, 0, 0]
    result = detect_iv_regime(_rows(ivs), window=5, threshold_pct=15.0)
    assert result["regime"] == STABLE
    assert result["pct_change"] == 0.0


def test_custom_window_and_threshold():
    ivs = [20.0, 19.0, 18.0, 17.0]  # window=2 -> current=20, reference=18 -> +11.1%
    result = detect_iv_regime(_rows(ivs), window=2, threshold_pct=10.0)
    assert result["regime"] == EXPANSION
    assert result["reference_iv"] == 18.0
