import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.portfolio_analytics import (
    compute_portfolio_greeks, positions_to_strategy_legs, _find_option,
)


def _chain():
    return [
        {"strikePrice": 24000, "optionType": "CE", "delta": 0.55, "gamma": 0.002, "theta": -8.5, "vega": 12.0},
        {"strikePrice": 24000, "optionType": "PE", "delta": -0.45, "gamma": 0.002, "theta": -7.5, "vega": 12.0},
        {"strikePrice": 24100, "optionType": "CE", "delta": 0.40, "gamma": 0.0018, "theta": -7.0, "vega": 11.0},
    ]


def test_find_option_matches_strike_and_type():
    opt = _find_option(_chain(), 24000, "CE")
    assert opt["delta"] == 0.55


def test_find_option_no_match_returns_none():
    assert _find_option(_chain(), 25000, "CE") is None


def test_compute_portfolio_greeks_single_position():
    positions = [{"id": 1, "symbol": "NIFTY", "strike": 24000, "option_type": "CE", "lots": 2, "lot_size": 75}]
    result = compute_portfolio_greeks(positions, {"NIFTY": _chain()})
    lot_value = 2 * 75
    assert result["aggregate"]["delta"] == round(0.55 * lot_value, 4)
    assert result["aggregate"]["theta"] == round(-8.5 * lot_value, 4)
    assert result["positions"][0]["found"] is True


def test_compute_portfolio_greeks_aggregates_multiple_positions():
    positions = [
        {"id": 1, "symbol": "NIFTY", "strike": 24000, "option_type": "CE", "lots": 1, "lot_size": 75},
        {"id": 2, "symbol": "NIFTY", "strike": 24000, "option_type": "PE", "lots": 1, "lot_size": 75},
    ]
    result = compute_portfolio_greeks(positions, {"NIFTY": _chain()})
    # long call + long put at same strike -> deltas partially offset (0.55 - 0.45) * 75
    expected_delta = round((0.55 - 0.45) * 75, 4)
    assert result["aggregate"]["delta"] == expected_delta


def test_compute_portfolio_greeks_position_not_found_in_chain():
    positions = [{"id": 1, "symbol": "NIFTY", "strike": 99999, "option_type": "CE", "lots": 1, "lot_size": 75}]
    result = compute_portfolio_greeks(positions, {"NIFTY": _chain()})
    assert result["positions"][0]["found"] is False
    assert result["positions"][0]["delta"] is None
    assert result["aggregate"]["delta"] == 0.0


def test_compute_portfolio_greeks_symbol_not_in_chains_dict():
    positions = [{"id": 1, "symbol": "BANKNIFTY", "strike": 51000, "option_type": "CE", "lots": 1, "lot_size": 35}]
    result = compute_portfolio_greeks(positions, {"NIFTY": _chain()})  # no BANKNIFTY chain provided
    assert result["positions"][0]["found"] is False


def test_compute_portfolio_greeks_empty_positions():
    result = compute_portfolio_greeks([], {"NIFTY": _chain()})
    assert result["aggregate"] == {"delta": 0.0, "gamma": 0.0, "theta": 0.0, "vega": 0.0}
    assert result["positions"] == []


def test_positions_to_strategy_legs_basic():
    positions = [{"strike": 24000, "option_type": "CE", "fill_price": 150.5, "lots": 2}]
    legs = positions_to_strategy_legs(positions)
    assert legs == [{"side": "BUY", "option_type": "CE", "strike": 24000, "quantity": 2, "premium": 150.5}]


def test_positions_to_strategy_legs_handles_db_column_naming():
    # raw paper_orders row shape (lowercase DB columns)
    positions = [{"strikeprice": "24100", "optiontype": "PE", "averageprice": 80.0, "lots": 1}]
    legs = positions_to_strategy_legs(positions)
    assert legs[0]["strike"] == 24100
    assert legs[0]["option_type"] == "PE"
    assert legs[0]["premium"] == 80.0


def test_positions_to_strategy_legs_skips_invalid_rows():
    positions = [
        {"strike": 0, "option_type": "CE", "fill_price": 100, "lots": 1},        # invalid strike
        {"strike": 24000, "option_type": "XX", "fill_price": 100, "lots": 1},    # invalid type
        {"strike": 24000, "option_type": "CE", "fill_price": 100, "lots": 1},    # valid
    ]
    legs = positions_to_strategy_legs(positions)
    assert len(legs) == 1


def test_positions_to_strategy_legs_empty_input():
    assert positions_to_strategy_legs([]) == []
