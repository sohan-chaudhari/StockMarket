"""Tests for scripts.engine.flow_engine — no test coverage existed before
this session despite this module computing PCR/HHI/IV-skew/OI-walls/micro-ATM
every live cycle. Focus: the decimal-string OI/volume regression found
2026-07-10 (same bug class as the 2026-06-29 strikeprice/camelCase fix and
the 2026-07-07 chain_analytics.py fix)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.flow_engine import (
    calc_pcr, calc_hhi_raw, calc_iv_skew, find_walls_hybrid, filter_micro_atm,
)


def test_calc_pcr_basic():
    chain = [
        {"optionType": "CE", "oi": 1000, "volume": 200},
        {"optionType": "PE", "oi": 2000, "volume": 300},
    ]
    result = calc_pcr(chain)
    assert result["pcr"] == round(2000 / 1000, 4)
    assert result["call_oi"] == 1000 and result["put_oi"] == 2000


def test_calc_pcr_decimal_string_oi_volume_does_not_crash():
    chain = [
        {"optionType": "CE", "oi": "1000.00", "volume": "200.00"},
        {"optionType": "PE", "oi": "2000.00", "volume": "300.00"},
    ]
    result = calc_pcr(chain)
    assert result["call_oi"] == 1000
    assert result["put_oi"] == 2000
    assert result["call_volume"] == 200
    assert result["put_volume"] == 300


def test_calc_hhi_raw_decimal_string_oi_does_not_crash():
    chain = [
        {"strikePrice": "24000.00", "oi": "5000.00"},
        {"strikePrice": "24100.00", "oi": "3000.00"},
    ]
    result = calc_hhi_raw(chain)
    assert result["hhi"] > 0
    assert 24000 in result["top_strikes"]


def test_calc_iv_skew_basic():
    chain = [
        {"optionType": "CE", "strikePrice": 24100, "impliedVolatility": 14.0},
        {"optionType": "PE", "strikePrice": 23900, "impliedVolatility": 16.0},
    ]
    result = calc_iv_skew(chain, spot=24000)
    assert result["skew_type"] in ("STEEP", "INVERTED", "FLAT")


def test_find_walls_hybrid_decimal_string_oi_does_not_crash():
    chain = [
        {"strikePrice": "24000.00", "optionType": "CE", "oi": "10000.00"},
        {"strikePrice": "24000.00", "optionType": "PE", "oi": "8000.00"},
    ]
    result = find_walls_hybrid(chain, spot=24000)
    assert result["call_walls"] or result["put_walls"]


def test_filter_micro_atm_decimal_string_oi_volume_does_not_crash():
    chain = [
        {"strikePrice": "24000.00", "optionType": "CE", "bid": "10.0", "ask": "10.5", "volume": "150.00", "oi": "5000.00"},
    ]
    result = filter_micro_atm(chain, spot=24000)
    assert len(result) == 1
    assert result[0]["volume"] == 150
    assert result[0]["oi"] == 5000
