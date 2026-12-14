"""Tests for scripts.engine.gex_engine — no test coverage existed before
this session despite this module computing GEX/DEX/VEX/Charm every ~180s
live cycle for both symbols. Focus: the decimal-string OI regression found
2026-07-10 (same bug class as the 2026-06-29 strikeprice/camelCase fix and
the 2026-07-07 chain_analytics.py fix) plus basic sanity for each function.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.gex_engine import (
    calc_per_strike_gex, calc_agg_gex, calc_max_pain, find_pin_strike,
    detect_gamma_flip, calc_per_strike_dex, calc_agg_dex, calc_agg_vex_charm,
    calc_agg_theta_vega, compute_all_gex, compute_all_vex_dex,
)


def _opt(strike, opt_type, oi=1000, gamma=0.001, delta=0.5, iv=15.0):
    return {
        "strikePrice": strike, "optionType": opt_type, "oi": oi,
        "gamma": gamma, "delta": delta if opt_type == "CE" else -delta,
        "impliedVolatility": iv,
    }


def _chain(spot=24000, step=100, span=500):
    chain = []
    strike = spot - span
    while strike <= spot + span:
        chain.append(_opt(strike, "CE"))
        chain.append(_opt(strike, "PE"))
        strike += step
    return chain


def test_calc_per_strike_gex_basic():
    result = calc_per_strike_gex(_opt(24000, "CE", oi=1000, gamma=0.002), lot_size=75)
    assert result["strike"] == 24000
    assert result["oi"] == 1000
    assert result["gex"] == round(abs(0.002) * 1000 * 75, 2)


def test_calc_per_strike_gex_decimal_string_oi_does_not_crash():
    result = calc_per_strike_gex({"strikePrice": "24000.000000", "optionType": "CE", "oi": "91.00", "gamma": 0.002})
    assert result["oi"] == 91
    assert result["strike"] == 24000


def test_calc_agg_gex_decimal_string_chain_does_not_crash():
    chain = [
        {"strikePrice": "24000.00", "optionType": "CE", "oi": "500.00", "gamma": 0.001},
        {"strikePrice": "24000.00", "optionType": "PE", "oi": "600.00", "gamma": 0.001},
    ]
    result = calc_agg_gex(chain, lot_size=75)
    assert result["call_gex"] > 0
    assert result["put_gex"] > 0


def test_calc_max_pain_decimal_string_oi_does_not_crash():
    chain = [
        {"strikePrice": "24000.00", "optionType": "CE", "oi": "1000.00"},
        {"strikePrice": "24100.00", "optionType": "PE", "oi": "2000.00"},
    ]
    result = calc_max_pain(chain)
    assert result["max_pain_strike"] is not None


def test_find_pin_strike_decimal_string_oi_does_not_crash():
    chain = [{"strikePrice": "24000.00", "optionType": "CE", "oi": "5000.00", "gamma": 0.01}]
    result = find_pin_strike(chain, spot=24000, dte=1)
    assert result["pin_strike"] == 24000


def test_find_pin_strike_far_from_expiry_returns_none():
    chain = _chain()
    result = find_pin_strike(chain, spot=24000, dte=10)
    assert result["pin_strike"] is None


def test_detect_gamma_flip_decimal_string_oi_does_not_crash():
    chain = [
        {"strikePrice": "23900.00", "optionType": "CE", "oi": "100.00", "gamma": 0.01},
        {"strikePrice": "24100.00", "optionType": "PE", "oi": "100.00", "gamma": 0.01},
    ]
    result = detect_gamma_flip(chain, spot=24000)
    assert "current_zone" in result


def test_calc_per_strike_dex_decimal_string_oi_does_not_crash():
    result = calc_per_strike_dex({"strikePrice": "24000.00", "optionType": "CE", "oi": "1000.00", "delta": 0.5})
    assert result["oi"] == 1000
    assert result["dex"] == round(0.5 * 1000 * 65, 2)  # DEFAULT_LOT_SIZE (NIFTY)


def test_calc_agg_dex_basic():
    chain = [_opt(24000, "CE", oi=1000, delta=0.5), _opt(24000, "PE", oi=800, delta=0.4)]
    result = calc_agg_dex(chain)
    assert isinstance(result["net_dex"], float)


def test_calc_agg_vex_charm_decimal_string_oi_does_not_crash():
    chain = [{"strikePrice": "24000.00", "optionType": "CE", "oi": "1000.00", "impliedVolatility": 15.0}]
    result = calc_agg_vex_charm(chain, spot=24000, dte=5)
    assert "vex" in result and "charm" in result


def test_compute_all_gex_end_to_end_decimal_string_chain():
    chain = [
        {"strikePrice": "24000.00", "optionType": "CE", "oi": "1000.00", "gamma": 0.01, "expiry": "28-JUL-2026"},
        {"strikePrice": "24000.00", "optionType": "PE", "oi": "1200.00", "gamma": 0.01, "expiry": "28-JUL-2026"},
    ]
    result = compute_all_gex(chain, spot=24000)
    assert result["symbol"] == "NIFTY"
    assert result["max_pain"]["max_pain_strike"] is not None


def test_compute_all_vex_dex_end_to_end_decimal_string_chain():
    chain = [
        {"strikePrice": "24000.00", "optionType": "CE", "oi": "1000.00", "delta": 0.5, "impliedVolatility": 15.0, "expiry": "28-JUL-2026"},
        {"strikePrice": "24000.00", "optionType": "PE", "oi": "900.00", "delta": -0.4, "impliedVolatility": 16.0, "expiry": "28-JUL-2026"},
    ]
    result = compute_all_vex_dex(chain, spot=24000)
    assert "dex" in result and "vex" in result and "charm" in result and "theta_vega" in result


def test_calc_agg_theta_vega_basic():
    chain = [
        {"strikePrice": 24000, "optionType": "CE", "oi": 1000, "theta": -4.0918, "vega": 2.2967},
        {"strikePrice": 24000, "optionType": "PE", "oi": 800, "theta": -3.5, "vega": 2.1},
    ]
    result = calc_agg_theta_vega(chain, lot_size=75)
    assert result["call_theta"] == round(-4.0918 * 1000 * 75, 2)
    assert result["put_theta"] == round(-3.5 * 800 * 75, 2)
    assert result["net_theta"] == round(result["call_theta"] + result["put_theta"], 2)
    assert result["call_vega"] == round(2.2967 * 1000 * 75, 2)
    assert result["put_vega"] == round(2.1 * 800 * 75, 2)
    assert result["net_vega"] == round(result["call_vega"] + result["put_vega"], 2)


def test_calc_agg_theta_vega_decimal_string_oi_does_not_crash():
    chain = [{"strikePrice": "24000.00", "optionType": "CE", "oi": "91.00", "theta": "-4.091800", "vega": "2.296700"}]
    result = calc_agg_theta_vega(chain)
    assert result["net_theta"] != 0
    assert result["net_vega"] != 0


def test_calc_agg_theta_vega_missing_fields_default_to_zero():
    chain = [{"strikePrice": 24000, "optionType": "CE", "oi": 1000}]
    result = calc_agg_theta_vega(chain)
    assert result == {"net_theta": 0.0, "call_theta": 0.0, "put_theta": 0.0, "net_vega": 0.0, "call_vega": 0.0, "put_vega": 0.0}


def test_calc_agg_theta_vega_empty_chain():
    result = calc_agg_theta_vega([])
    assert result["net_theta"] == 0.0
    assert result["net_vega"] == 0.0
