import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.strategy_engine import compute_payoff_curve, compute_theoretical_price_curve


def _bull_call_spread():
    return [
        {"side": "BUY", "option_type": "CE", "strike": 24000, "quantity": 1, "premium": 150.0, "iv": 12.0},
        {"side": "SELL", "option_type": "CE", "strike": 24200, "quantity": 1, "premium": 60.0, "iv": 13.0},
    ]


def test_zero_dte_matches_expiry_intrinsic_curve():
    legs = _bull_call_spread()
    spot, lot_size = 24000, 75
    expiry_curve = compute_payoff_curve(legs, spot, lot_size)
    theo_curve = compute_theoretical_price_curve(legs, spot, lot_size, dte_remaining=0, iv_shock_pct=0)
    assert len(expiry_curve) == len(theo_curve)
    for e, t in zip(expiry_curve, theo_curve):
        assert abs(e["price"] - t["price"]) < 0.01
        assert abs(e["pnl"] - t["pnl"]) < 1.0  # small floating point tolerance from BS vs pure intrinsic


def test_positive_dte_shows_more_time_value_than_expiry():
    # At the money, an unexpired debit spread should show a smaller loss
    # than its full at-expiry loss (extrinsic value hasn't decayed to zero).
    legs = _bull_call_spread()
    spot, lot_size = 24000, 75
    expiry_curve = compute_payoff_curve(legs, spot, lot_size)
    theo_curve = compute_theoretical_price_curve(legs, spot, lot_size, dte_remaining=5, iv_shock_pct=0)

    expiry_atm = min(expiry_curve, key=lambda c: abs(c["price"] - spot))
    theo_atm = min(theo_curve, key=lambda c: abs(c["price"] - spot))
    assert theo_atm["pnl"] > expiry_atm["pnl"]  # less negative = smaller loss


def test_iv_shock_changes_pnl_for_unexpired_position():
    legs = _bull_call_spread()
    spot, lot_size = 24000, 75
    base = compute_theoretical_price_curve(legs, spot, lot_size, dte_remaining=5, iv_shock_pct=0)
    shocked = compute_theoretical_price_curve(legs, spot, lot_size, dte_remaining=5, iv_shock_pct=10)

    base_atm = min(base, key=lambda c: abs(c["price"] - spot))
    shocked_atm = min(shocked, key=lambda c: abs(c["price"] - spot))
    assert base_atm["pnl"] != shocked_atm["pnl"]


def test_negative_iv_shock_does_not_crash_even_at_extreme_values():
    legs = _bull_call_spread()
    # A -50 point shock against low base IVs (12/13) would go deeply negative
    # without the sigma floor — must not raise or produce NaN.
    curve = compute_theoretical_price_curve(legs, 24000, 75, dte_remaining=5, iv_shock_pct=-50)
    assert len(curve) > 0
    assert all(isinstance(c["pnl"], float) for c in curve)


def test_curve_covers_all_leg_strikes_with_margin():
    legs = [
        {"side": "BUY", "option_type": "PE", "strike": 20000, "quantity": 1, "premium": 10.0, "iv": 20.0},
        {"side": "SELL", "option_type": "CE", "strike": 28000, "quantity": 1, "premium": 5.0, "iv": 20.0},
    ]
    curve = compute_theoretical_price_curve(legs, 24000, 75, dte_remaining=5)
    prices = [c["price"] for c in curve]
    assert min(prices) <= 20000 * 0.95
    assert max(prices) >= 28000 * 1.05


def test_missing_leg_iv_falls_back_to_default_iv():
    legs = [{"side": "BUY", "option_type": "CE", "strike": 24000, "quantity": 1, "premium": 150.0}]  # no 'iv' key
    curve = compute_theoretical_price_curve(legs, 24000, 75, dte_remaining=5, default_iv=18.0)
    assert len(curve) > 0  # should not raise despite missing iv


def test_single_leg_naked_call():
    legs = [{"side": "BUY", "option_type": "CE", "strike": 24000, "quantity": 1, "premium": 150.0, "iv": 15.0}]
    curve = compute_theoretical_price_curve(legs, 24000, 75, dte_remaining=10, iv_shock_pct=0)
    # Deep ITM should be profitable, deep OTM should approach -premium*lot_size
    deep_itm = max(curve, key=lambda c: c["price"])
    deep_otm = min(curve, key=lambda c: c["price"])
    assert deep_itm["pnl"] > 0
    assert deep_otm["pnl"] < 0
    assert deep_otm["pnl"] > -150.0 * 75 - 1  # bounded loss for a long option, small BS-tail tolerance
