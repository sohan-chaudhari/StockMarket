import sys
from pathlib import Path
from datetime import datetime
from decimal import Decimal

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.multi_straddle import (
    parse_combo_string,
    merge_combo_premium_series,
    build_multi_combo_series,
)


def _row(strike, option_type, computed_at, ltp, oi=1000, oi_change=0):
    return {
        "strike": strike,
        "option_type": option_type,
        "computed_at": computed_at,
        "oi": oi,
        "oi_change": oi_change,
        "ltp": Decimal(str(ltp)),
    }


# ===== parse_combo_string =====

def test_parse_combo_string_basic():
    assert parse_combo_string("24000:24000,24100:23900") == [(24000, 24000), (24100, 23900)]


def test_parse_combo_string_skips_malformed_segments():
    result = parse_combo_string("24000:24000,garbage,24100:23900")
    assert result == [(24000, 24000), (24100, 23900)]


def test_parse_combo_string_caps_at_six():
    pairs = [f"{24000 + i * 100}:{24000 + i * 100}" for i in range(8)]
    raw = ",".join(pairs)
    result = parse_combo_string(raw)
    assert len(result) == 6
    assert result == [(24000 + i * 100, 24000 + i * 100) for i in range(6)]


def test_parse_combo_string_empty():
    assert parse_combo_string("") == []


# ===== merge_combo_premium_series =====

def test_merge_combo_premium_series_sums_matching_bucket():
    ce_rows = [_row(24000, "CE", datetime(2026, 7, 3, 9, 30, 5), "150.5")]
    pe_rows = [_row(24000, "PE", datetime(2026, 7, 3, 9, 30, 42), "45.25")]

    result = merge_combo_premium_series(ce_rows, pe_rows)

    assert len(result) == 1
    assert result[0]["premium"] == 195.75
    assert isinstance(result[0]["premium"], float)


def test_merge_combo_premium_series_excludes_unmatched_bucket():
    ce_rows = [
        _row(24000, "CE", datetime(2026, 7, 3, 9, 30, 5), "150.5"),
        _row(24000, "CE", datetime(2026, 7, 3, 9, 31, 5), "151.0"),
    ]
    pe_rows = [_row(24000, "PE", datetime(2026, 7, 3, 9, 30, 42), "45.25")]

    result = merge_combo_premium_series(ce_rows, pe_rows)

    assert len(result) == 1
    assert result[0]["premium"] == 195.75


def test_merge_combo_premium_series_empty_inputs():
    ce_rows = [_row(24000, "CE", datetime(2026, 7, 3, 9, 30, 5), "150.5")]
    assert merge_combo_premium_series([], []) == []
    assert merge_combo_premium_series(ce_rows, []) == []
    assert merge_combo_premium_series([], ce_rows) == []


def test_merge_combo_premium_series_sorted_ascending():
    ce_rows = [
        _row(24000, "CE", datetime(2026, 7, 3, 9, 32, 5), "160.0"),
        _row(24000, "CE", datetime(2026, 7, 3, 9, 30, 5), "150.5"),
        _row(24000, "CE", datetime(2026, 7, 3, 9, 31, 5), "155.0"),
    ]
    pe_rows = [
        _row(24000, "PE", datetime(2026, 7, 3, 9, 32, 42), "42.0"),
        _row(24000, "PE", datetime(2026, 7, 3, 9, 30, 42), "45.25"),
        _row(24000, "PE", datetime(2026, 7, 3, 9, 31, 42), "44.0"),
    ]

    result = merge_combo_premium_series(ce_rows, pe_rows)

    times = [p["time"] for p in result]
    assert times == sorted(times)
    assert len(result) == 3
    assert result[0]["premium"] == 195.75
    assert result[1]["premium"] == 199.0
    assert result[2]["premium"] == 202.0


# ===== build_multi_combo_series =====

def test_build_multi_combo_series_labels_straddle_and_strangle():
    combos = [(24000, 24000), (24100, 23900)]
    rows_by_strike_type = {
        (24000, "CE"): [_row(24000, "CE", datetime(2026, 7, 3, 9, 30, 5), "150.5")],
        (24000, "PE"): [_row(24000, "PE", datetime(2026, 7, 3, 9, 30, 42), "45.25")],
        (24100, "CE"): [_row(24100, "CE", datetime(2026, 7, 3, 9, 30, 5), "100.0")],
        (23900, "PE"): [_row(23900, "PE", datetime(2026, 7, 3, 9, 30, 42), "60.0")],
    }

    result = build_multi_combo_series(combos, rows_by_strike_type)

    assert set(result.keys()) == {"24000", "24100/23900"}
    assert result["24000"][0]["premium"] == 195.75
    assert result["24100/23900"][0]["premium"] == 160.0


def test_build_multi_combo_series_excludes_empty_combo():
    combos = [(24000, 24000), (25000, 25000)]
    rows_by_strike_type = {
        (24000, "CE"): [_row(24000, "CE", datetime(2026, 7, 3, 9, 30, 5), "150.5")],
        (24000, "PE"): [_row(24000, "PE", datetime(2026, 7, 3, 9, 30, 42), "45.25")],
        # 25000 CE/PE rows don't overlap in any bucket -> merge produces []
        (25000, "CE"): [_row(25000, "CE", datetime(2026, 7, 3, 9, 30, 5), "10.0")],
        (25000, "PE"): [_row(25000, "PE", datetime(2026, 7, 3, 10, 45, 0), "8.0")],
    }

    result = build_multi_combo_series(combos, rows_by_strike_type)

    assert "24000" in result
    assert "25000" not in result
    assert list(result.keys()) == ["24000"]
