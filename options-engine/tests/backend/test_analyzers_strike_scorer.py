import sys
from pathlib import Path
from unittest.mock import MagicMock

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from src.strategies.analyzers.strike_scorer import compute_theta_sell_strikes


def _make_chain():
    return [{"strikePrice": "23400", "optionType": "CE", "tradeVolume": "100"}]


def test_no_theta_no_strikes():
    result = compute_theta_sell_strikes(20, {}, "BULLISH", _make_chain(), {}, MagicMock())
    assert result == set()


def test_no_recommendation_no_strikes():
    theta_result = {"recommendation": None}
    result = compute_theta_sell_strikes(35, theta_result, "BULLISH", _make_chain(), {}, MagicMock())
    assert result == set()


def test_calls_spread_selector_with_strangle():
    spread_selector = MagicMock()
    spread_selector.select_strangle.return_value = {
        "call_leg": {"strikePrice": "23500"},
        "put_leg": {"strikePrice": "23300"},
    }
    theta_result = {"recommendation": "STRANGLE"}
    oi_data = {"call_wall": 24000, "put_wall": 23000}
    result = compute_theta_sell_strikes(
        35, theta_result, "BULLISH", _make_chain(), oi_data, spread_selector, atr=150
    )
    assert (23500, "CE") in result
    assert (23300, "PE") in result
    spread_selector.select_strangle.assert_called_once()
