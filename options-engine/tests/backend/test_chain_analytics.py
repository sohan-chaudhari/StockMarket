import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.chain_analytics import (
    compute_chain_analytics, screen_chain, near_atm_oi_snapshot_rows,
    _moneyness, _intrinsic_value, _pop_from_delta, compute_synthetic_futures_price,
)


def test_moneyness_call_and_put():
    spot = 24000
    assert _moneyness(23000, spot, "CE") == "ITM"
    assert _moneyness(25000, spot, "CE") == "OTM"
    assert _moneyness(23000, spot, "PE") == "OTM"
    assert _moneyness(25000, spot, "PE") == "ITM"
    assert _moneyness(24000, spot, "CE") == "ATM"
    assert _moneyness(24000, spot, "PE") == "ATM"


def test_intrinsic_value():
    assert _intrinsic_value(23000, 24000, "CE") == 1000  # ITM call
    assert _intrinsic_value(25000, 24000, "CE") == 0      # OTM call
    assert _intrinsic_value(25000, 24000, "PE") == 1000  # ITM put
    assert _intrinsic_value(23000, 24000, "PE") == 0      # OTM put


def test_compute_chain_analytics_intrinsic_time_split():
    spot = 24000
    chain = [
        {"strikePrice": 23000, "optionType": "CE", "ltp": 1080, "oi": 1000, "bid": 1078, "ask": 1082},
        {"strikePrice": 23000, "optionType": "PE", "ltp": 5, "oi": 2000, "bid": 4, "ask": 6},
    ]
    result = compute_chain_analytics(chain, spot)
    ce_row = next(r for r in result["rows"] if r["option_type"] == "CE")
    pe_row = next(r for r in result["rows"] if r["option_type"] == "PE")

    # ITM call: intrinsic = spot - strike = 1000, time value = ltp - intrinsic = 80
    assert ce_row["intrinsic_value"] == 1000
    assert ce_row["time_value"] == 80
    assert ce_row["moneyness"] == "ITM"

    # Deep OTM put: intrinsic = 0, all of ltp is time value
    assert pe_row["intrinsic_value"] == 0
    assert pe_row["time_value"] == 5
    assert pe_row["moneyness"] == "OTM"


def test_compute_chain_analytics_strike_pcr():
    spot = 24000
    chain = [
        {"strikePrice": 24000, "optionType": "CE", "ltp": 100, "oi": 500},
        {"strikePrice": 24000, "optionType": "PE", "ltp": 100, "oi": 1500},
    ]
    result = compute_chain_analytics(chain, spot)
    row = result["strike_pcr"][0]
    assert row["call_oi"] == 500
    assert row["put_oi"] == 1500
    assert row["pcr"] == 3.0


def test_compute_chain_analytics_zero_call_oi_pcr_is_none():
    chain = [{"strikePrice": 24000, "optionType": "PE", "ltp": 100, "oi": 500}]
    result = compute_chain_analytics(chain, 24000)
    assert result["strike_pcr"][0]["pcr"] is None


def test_compute_chain_analytics_skips_invalid_rows():
    chain = [
        {"strikePrice": 0, "optionType": "CE", "ltp": 1, "oi": 1},
        {"strikePrice": 24000, "optionType": "XX", "ltp": 1, "oi": 1},
        {"strikePrice": 24000, "optionType": "CE", "ltp": 100, "oi": 500},
    ]
    result = compute_chain_analytics(chain, 24000)
    assert len(result["rows"]) == 1


def _screener_chain():
    return [
        {"strikePrice": 24000, "optionType": "CE", "ltp": 100, "oi": 500, "oi_change": 5000, "oi_buildup": "LONG_BUILDUP", "impliedVolatility": 12.0},
        {"strikePrice": 24100, "optionType": "CE", "ltp": 80, "oi": 300, "oi_change": -2000, "oi_buildup": "LONG_UNWINDING", "impliedVolatility": 25.0},
        {"strikePrice": 23900, "optionType": "PE", "ltp": 60, "oi": 400, "oi_change": 8000, "oi_buildup": "SHORT_BUILDUP", "impliedVolatility": 18.0},
        {"strikePrice": 24200, "optionType": "PE", "ltp": 40, "oi": 200, "oi_change": 100, "oi_buildup": "NEUTRAL", "impliedVolatility": 14.0},
    ]


def test_screen_chain_filters_by_option_type():
    rows = screen_chain(_screener_chain(), 24000, option_type="PE")
    assert all(r["option_type"] == "PE" for r in rows)
    assert len(rows) == 2


def test_screen_chain_filters_by_buildup():
    rows = screen_chain(_screener_chain(), 24000, buildup="LONG_BUILDUP")
    assert len(rows) == 1
    assert rows[0]["strike"] == 24000


def test_screen_chain_filters_by_iv_range():
    rows = screen_chain(_screener_chain(), 24000, min_iv=15, max_iv=20)
    assert len(rows) == 1
    assert rows[0]["strike"] == 23900


def test_screen_chain_min_oi_change():
    rows = screen_chain(_screener_chain(), 24000, min_oi_change=1000)
    strikes = {r["strike"] for r in rows}
    assert strikes == {24000, 23900}


def test_screen_chain_min_oi_change_decimal_string_does_not_crash():
    """Regression (2026-07-10): oi_change was deliberately left un-cast in
    compute_chain_analytics on 2026-07-07 with the reasoning "it's never
    passed through int() so it can't raise ValueError" — true, but missed
    that screen_chain's min_oi_change filter does `r["oi_change"] >= min_oi_change`,
    a str/float comparison that raises TypeError in Python whenever AngelOne's
    feed returns oi_change as a decimal string ('91.00'), same bug class as
    strikePrice/oi elsewhere in this file. Reachable directly from the
    Screener UI's "Min OI Δ" filter box."""
    chain = [
        {"strikePrice": "24000.00", "optionType": "CE", "ltp": 100, "oi": "500.00", "oi_change": "5000.00", "impliedVolatility": 12.0},
        {"strikePrice": "24100.00", "optionType": "CE", "ltp": 80, "oi": "300.00", "oi_change": "-2000.00", "impliedVolatility": 25.0},
    ]
    rows = screen_chain(chain, 24000, min_oi_change=1000)
    assert len(rows) == 1
    assert rows[0]["strike"] == 24000
    assert rows[0]["oi_change"] == 5000


def test_screen_chain_sorts_descending_by_default():
    rows = screen_chain(_screener_chain(), 24000, sort_by="oi_change")
    changes = [r["oi_change"] for r in rows]
    assert changes == sorted(changes, reverse=True)


def test_screen_chain_respects_limit():
    rows = screen_chain(_screener_chain(), 24000, limit=2)
    assert len(rows) == 2


def test_screen_chain_invalid_sort_field_falls_back_safely():
    # Should not raise even if a caller passes a non-whitelisted sort field
    rows = screen_chain(_screener_chain(), 24000, sort_by="strikePrice; DROP TABLE")
    assert len(rows) == 4


def _wide_chain(spot=24000, step=50, count=60):
    chain = []
    for i in range(count):
        strike = spot - (count // 2) * step + i * step
        for opt_type in ("CE", "PE"):
            chain.append({"strikePrice": strike, "optionType": opt_type, "oi": 1000, "oi_change": 10, "ltp": 50})
    return chain


def test_near_atm_oi_snapshot_rows_limits_to_band():
    chain = _wide_chain(spot=24000, step=50, count=60)  # strikes from ~22550 to ~24950
    rows = near_atm_oi_snapshot_rows(chain, 24000, "NIFTY", strike_band=5)
    strikes = {r[1] for r in rows}
    # band=5 means at most 11 strikes on each side of ATM (5 below, ATM, 5 above) x 2 types
    assert len(strikes) <= 11
    assert max(strikes) - min(strikes) <= 5 * 50 * 2 + 50  # generous bound, still far narrower than full chain
    assert len(rows) == len(strikes) * 2  # CE + PE per strike


def test_near_atm_oi_snapshot_rows_row_shape():
    chain = [{"strikePrice": 24000, "optionType": "CE", "oi": 12345, "oi_change": 678, "ltp": 99.5}]
    rows = near_atm_oi_snapshot_rows(chain, 24000, "NIFTY", strike_band=5)
    assert rows == [("NIFTY", 24000, "CE", 12345, 678, 99.5)]


def test_near_atm_oi_snapshot_rows_empty_when_no_spot():
    chain = [{"strikePrice": 24000, "optionType": "CE", "oi": 100}]
    assert near_atm_oi_snapshot_rows(chain, 0, "NIFTY") == []
    assert near_atm_oi_snapshot_rows([], 24000, "NIFTY") == []


def test_pop_from_delta_call_and_put():
    assert _pop_from_delta(0.65) == 65.0
    assert _pop_from_delta(-0.30) == 30.0  # put deltas are negative, POP uses magnitude


def test_pop_from_delta_clamped_at_100():
    assert _pop_from_delta(1.4) == 100.0
    assert _pop_from_delta(-1.4) == 100.0


def test_pop_from_delta_none_and_invalid():
    assert _pop_from_delta(None) is None
    assert _pop_from_delta("not-a-number") is None


def test_compute_chain_analytics_includes_pop_per_row():
    chain = [{"strikePrice": 24000, "optionType": "CE", "ltp": 100, "oi": 500, "delta": 0.52}]
    result = compute_chain_analytics(chain, 24000)
    assert result["rows"][0]["pop"] == 52.0


def test_compute_chain_analytics_includes_greeks_per_row():
    """2026-07-15: delta/gamma/theta/vega forwarded from AngelOne's
    optionGreek feed into each chain row for the option chain / Dealer
    Positioning Greeks display -- previously computed upstream (GEX/DEX/VEX)
    but never surfaced on the chain rows themselves."""
    chain = [{
        "strikePrice": 24000, "optionType": "CE", "ltp": 100, "oi": 500,
        "delta": 0.4924, "gamma": 0.0028, "theta": -4.0918, "vega": 2.2967,
    }]
    result = compute_chain_analytics(chain, 24000)
    row = result["rows"][0]
    assert row["delta"] == 0.4924
    assert row["gamma"] == 0.0028
    assert row["theta"] == -4.09
    assert row["vega"] == 2.3


def test_compute_chain_analytics_greeks_handle_decimal_strings():
    """AngelOne's real feed returns these as decimal strings (e.g.
    '0.492400'), not floats -- same bug class as the 2026-06-29/07-07/07-10
    oi/volume/strikePrice decimal-string crashes. Must not raise."""
    chain = [{
        "strikePrice": "24000.000000", "optionType": "CE", "ltp": "100.00", "oi": "500.00",
        "delta": "0.492400", "gamma": "0.002800", "theta": "-4.091800", "vega": "2.296700",
    }]
    result = compute_chain_analytics(chain, 24000)
    row = result["rows"][0]
    assert row["delta"] == 0.4924
    assert row["theta"] == -4.09


def test_compute_chain_analytics_missing_greeks_default_to_zero():
    chain = [{"strikePrice": 24000, "optionType": "CE", "ltp": 100, "oi": 500}]
    result = compute_chain_analytics(chain, 24000)
    row = result["rows"][0]
    assert row["delta"] == 0.0
    assert row["gamma"] == 0.0
    assert row["theta"] == 0.0
    assert row["vega"] == 0.0


def test_compute_chain_analytics_put_delta_stays_negative():
    chain = [{"strikePrice": 24000, "optionType": "PE", "ltp": 100, "oi": 500, "delta": -0.51}]
    result = compute_chain_analytics(chain, 24000)
    assert result["rows"][0]["delta"] == -0.51


def test_synthetic_futures_price_put_call_parity():
    spot = 24000
    chain = [
        {"strikePrice": 24000, "optionType": "CE", "ltp": 150},
        {"strikePrice": 24000, "optionType": "PE", "ltp": 130},
    ]
    result = compute_synthetic_futures_price(chain, spot)
    assert result["atm_strike"] == 24000
    # F = K + CE - PE = 24000 + 150 - 130 = 24020
    assert result["synthetic_price"] == 24020
    assert result["premium_over_spot"] == 20


def test_synthetic_futures_price_picks_nearest_strike_to_spot():
    spot = 24030
    chain = [
        {"strikePrice": 24000, "optionType": "CE", "ltp": 150},
        {"strikePrice": 24000, "optionType": "PE", "ltp": 130},
        {"strikePrice": 24050, "optionType": "CE", "ltp": 100},
        {"strikePrice": 24050, "optionType": "PE", "ltp": 160},
    ]
    result = compute_synthetic_futures_price(chain, spot)
    assert result["atm_strike"] == 24050  # closer to 24030 than 24000


def test_synthetic_futures_price_missing_pair_returns_none():
    chain = [{"strikePrice": 24000, "optionType": "CE", "ltp": 150}]  # no PE
    assert compute_synthetic_futures_price(chain, 24000) is None


def test_synthetic_futures_price_empty_chain_or_no_spot():
    assert compute_synthetic_futures_price([], 24000) is None
    assert compute_synthetic_futures_price([{"strikePrice": 24000, "optionType": "CE", "ltp": 1}], 0) is None


def test_compute_chain_analytics_includes_synthetic_futures():
    chain = [
        {"strikePrice": 24000, "optionType": "CE", "ltp": 150},
        {"strikePrice": 24000, "optionType": "PE", "ltp": 130},
    ]
    result = compute_chain_analytics(chain, 24000)
    assert result["synthetic_futures"]["synthetic_price"] == 24020


def test_screen_chain_min_iv_percentile():
    rows = screen_chain(_screener_chain(), 24000, min_iv_percentile=90)
    # ivs: 12, 25, 18, 14 -> percentile ranks 25/50/75/100 -> only iv=25 (100th pct) clears 90
    assert all(r["iv"] == 25.0 for r in rows)
    assert len(rows) == 1


def test_screen_chain_max_pain_deviation_filter():
    rows = screen_chain(_screener_chain(), 24000, max_pain_strike=24000, max_pain_deviation_pct=0.1)
    # 0.1% of spot=24000 -> 24-point window -> only the 24000 strike itself (distance 0) clears
    assert all(r["strike"] == 24000 for r in rows)
    assert len(rows) >= 1


def test_screen_chain_volume_breakout_filter():
    chain = [
        {"strikePrice": 24000, "optionType": "CE", "ltp": 100, "oi": 500, "volume": 100},
        {"strikePrice": 24100, "optionType": "CE", "ltp": 80, "oi": 300, "volume": 100},
        {"strikePrice": 23900, "optionType": "PE", "ltp": 60, "oi": 400, "volume": 5000},
    ]
    # mean volume = (100+100+5000)/3 = 1733.3; ratio 2.0 -> threshold ~3466.7 -> only the 5000 row clears
    rows = screen_chain(chain, 24000, min_volume_ratio=2.0)
    assert len(rows) == 1
    assert rows[0]["strike"] == 23900


def test_screen_chain_iv_percentile_field_present_on_all_rows():
    rows = screen_chain(_screener_chain(), 24000)
    assert all("iv_percentile_in_chain" in r for r in rows)
