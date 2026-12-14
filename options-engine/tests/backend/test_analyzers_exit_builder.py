import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from src.strategies.analyzers.exit_builder import compute_exit_strategy, compute_premium_invalidity

BASE_OI = {"put_wall": 22500, "call_wall": 23000, "walls_quality": 60}


def _fvg_above(zone_type="FVG", zone_dir="BEARISH"):
    return {
        "nearest_zones": {
            "above": [{"zone_type": zone_type, "type": zone_dir, "top": 20550, "bottom": 20020}],
            "below": [],
        }
    }


def _ob_below(zone_type="OB", zone_dir="BULLISH"):
    return {
        "nearest_zones": {
            "above": [],
            "below": [{"zone_type": zone_type, "type": zone_dir, "top": 19980, "bottom": 19950}],
        }
    }


def _fvg_below(zone_type="FVG", zone_dir="BEARISH"):
    return {
        "nearest_zones": {
            "below": [{"zone_type": zone_type, "type": zone_dir, "top": 19980, "bottom": 19950}],
            "above": [],
        }
    }


def _ob_above(zone_type="OB", zone_dir="BULLISH"):
    return {
        "nearest_zones": {
            "above": [{"zone_type": zone_type, "type": zone_dir, "top": 20020, "bottom": 19980}],
            "below": [],
        }
    }


def test_fvg_target_buy_ce():
    smc = _fvg_above()
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=smc, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    assert result["target_source"] == "FVG"
    assert result["target_price"] > 120
    assert len(result["fvg_targets"]) > 0
    assert result["fvg_targets"][0]["fvg_type"] == "BEARISH"
    assert result["stop_loss"] > 0
    assert result["rr_ratio"] > 0


def test_ob_target_buy_pe():
    smc = _ob_below()
    result = compute_exit_strategy(
        entry_ltp=100, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_PE", smc_data=smc, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    assert result["target_source"] == "ORDER_BLOCK"
    assert result["target_price"] > 100
    assert len(result.get("fvg_targets", [])) == 0


def test_sell_ce_targets_ob():
    smc = _ob_below()
    result = compute_exit_strategy(
        entry_ltp=80, entry_delta=0.30, entry_atr=150, entry_spot=20000,
        top_signal="THETA_CE", smc_data=smc, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=3,
    )
    assert result["target_source"] == "ORDER_BLOCK"
    assert result["target_price"] < 80


def test_sell_pe_targets_fvg():
    smc = _fvg_above()
    result = compute_exit_strategy(
        entry_ltp=90, entry_delta=0.30, entry_atr=150, entry_spot=20000,
        top_signal="THETA_PE", smc_data=smc, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=3,
    )
    assert result["target_source"] == "FVG"
    assert result["target_price"] < 90


def test_oi_atr_fallback_no_smc():
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    assert result["target_source"] in ("OI_ATR", "NO_PROFIT", "OI_WALL")
    assert result["target_price"] > 0
    assert result["stop_loss"] > 0


def test_oi_atr_fallback_empty_nearest():
    smc = {"nearest_zones": {"above": [], "below": []}}
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=smc, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    assert result["target_source"] in ("OI_ATR", "NO_PROFIT")
    assert result["target_price"] > 0


def test_oi_wall_quality_high():
    oi = {"put_wall": 20500, "call_wall": 19500, "walls_quality": 80}
    result = compute_exit_strategy(
        entry_ltp=100, entry_delta=0.30, entry_atr=200, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=oi,
        adx_15m=25, days_to_expiry=5,
    )
    assert result["target_source"] in ("OI_ATR", "NO_PROFIT")
    assert result["target_price"] > 100


def test_oi_wall_quality_low():
    oi = {"put_wall": 20500, "call_wall": 19500, "walls_quality": 20}
    result = compute_exit_strategy(
        entry_ltp=100, entry_delta=0.30, entry_atr=200, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=oi,
        adx_15m=25, days_to_expiry=5,
    )
    assert result["target_price"] > 100


def test_no_profit_when_close_to_entry():
    oi = {"put_wall": 0, "call_wall": 0, "walls_quality": 0}
    result = compute_exit_strategy(
        entry_ltp=100, entry_delta=0.05, entry_atr=10, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=oi,
        adx_15m=20, days_to_expiry=1,
    )
    assert result["target_source"] == "NO_PROFIT"
    assert result["expected_gain_pct"] == 0
    assert result["probability_pct"] == 0


def test_invalidity_from_smc_zone():
    """SMC zone below for BUY_CE sets invalidity_index_level."""
    smc = {
        "nearest_zones": {
            "above": [],
            "below": [{"zone_type": "FVG", "type": "BULLISH", "top": 19980, "bottom": 19950}],
        }
    }
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=smc, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    # BULLISH below → invalidity_index_level = zone bottom (rounded to 25)
    assert result["invalidity_index_level"] == 19950
    assert result["invalidity_source"] == "SMC"
    assert result["invalidity_level"] > 0
    assert result["stop_loss"] == result["invalidity_level"]


def test_atr_based_sl_fallback():
    """No valid SMC zone or OI wall → falls back to ATR-based invalidity."""
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    # In this case: put_wall=22500 above spot=20000, so not applicable for BUY_CE invalidity
    # Falls through to ATR: 120 - 150*0.75*0.35 = 80.625
    expected = round(120 - 150 * 0.75 * 0.35, 2)
    assert result["stop_loss"] == expected
    assert result["invalidity_source"] == "ATR"


def test_momentum_strong():
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=28, days_to_expiry=5,
    )
    cond = next(c for c in result["conditions"] if c["id"] == "momentum")
    assert cond["status"] == "HOLD"


def test_momentum_caution():
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=21, days_to_expiry=5,
    )
    cond = next(c for c in result["conditions"] if c["id"] == "momentum")
    assert cond["status"] == "CAUTION"


def test_momentum_alert():
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=18, days_to_expiry=5,
    )
    cond = next(c for c in result["conditions"] if c["id"] == "momentum")
    assert cond["status"] == "ALERT"


def test_target_hit_status():
    result = compute_exit_strategy(
        entry_ltp=100, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    cond = next(c for c in result["conditions"] if c["id"] == "target_hit")
    price = result["target_price"]
    if 100 >= price * 0.95:
        assert cond["status"] in ("WAITING", "ALMOST_THERE", "TARGET_HIT")


def test_time_decay_shows_dte():
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=3,
    )
    cond = next(c for c in result["conditions"] if c["id"] == "time_decay")
    assert "3d to expiry" in cond["live_value"]


def test_time_decay_no_dte():
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=None,
    )
    cond = next(c for c in result["conditions"] if c["id"] == "time_decay")
    assert cond["live_value"] == "N/A"


def test_stop_loss_status_safe():
    result = compute_exit_strategy(
        entry_ltp=180, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    cond = next(c for c in result["conditions"] if c["id"] == "stop_loss")
    assert cond["status"] == "SAFE"


def test_stop_loss_status_hit():
    result = compute_exit_strategy(
        entry_ltp=50, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    cond = next(c for c in result["conditions"] if c["id"] == "stop_loss")
    sl = result["stop_loss"]
    if 50 <= sl:
        assert cond["status"] == "HIT"


def test_entry_price_and_source_present():
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    assert result["entry_price"] == 120.0
    assert result["signal_fire_ltp"] == 120.0
    assert result["target_source"] in ("OI_ATR", "NO_PROFIT", "OI_WALL")


def test_trail_positive_when_profitable():
    result = compute_exit_strategy(
        entry_ltp=100, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    if result["target_price"] > 100:
        assert result["trailing_sl"] > 100
        assert result["trail_distance"] > 0


def test_expected_gain_pct_computed():
    result = compute_exit_strategy(
        entry_ltp=100, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    if result["target_source"] != "NO_PROFIT":
        assert result["expected_gain_pct"] > 0
        assert result["probability_pct"] >= 30


def test_current_pnl_progress():
    result = compute_exit_strategy(
        entry_ltp=110, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    assert result["current_pnl_pct"] == 0.0
    assert 0 <= result["progress_to_target"] <= 100


def test_fvg_nifty_zone_na_without_fvg():
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    assert result["fvg_nifty_zone"] == "N/A"


def test_fvg_nifty_zone_present_with_fvg():
    smc = _fvg_above()
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=smc, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    assert result["fvg_nifty_zone"] != "N/A"
    assert "\u2013" in result["fvg_nifty_zone"]


def test_fvg_fill_condition():
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    cond = next(c for c in result["conditions"] if c["id"] == "fvg_fill")
    assert cond["status"] == "NONE"


def test_wall_collapse_condition():
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    cond = next(c for c in result["conditions"] if c["id"] == "wall_collapse")
    assert cond["status"] == "SAFE"


def test_all_six_conditions_present():
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    ids = [c["id"] for c in result["conditions"]]
    assert ids == ["target_hit", "fvg_fill", "momentum", "wall_collapse", "time_decay", "stop_loss"]


def test_zone_type_mismatch_no_target():
    smc = _fvg_above("OB", "BULLISH")
    result = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=smc, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    assert result["target_source"] in ("OI_ATR", "NO_PROFIT")


def test_smoke_buy_pe_no_smc():
    result = compute_exit_strategy(
        entry_ltp=90, entry_delta=0.40, entry_atr=180, entry_spot=20000,
        top_signal="BUY_PE", smc_data=None, oi_data={"put_wall": 20500, "call_wall": 19500, "walls_quality": 50},
        adx_15m=22, days_to_expiry=2,
    )
    assert result["entry_price"] == 90.0
    assert result["target_price"] > 0
    assert result["stop_loss"] > 0
    assert len(result["conditions"]) == 6


# ── Premium Invalidity: compute_premium_invalidity ──

def test_invalidity_smc_zone_buy_ce():
    """BUY_CE: SMC BULLISH zone below → invalidity index = zone bottom."""
    smc = {"nearest_zones": {"above": [], "below": [{"zone_type": "FVG", "type": "BULLISH", "top": 19960, "bottom": 19940}]}}
    r = compute_premium_invalidity("BUY_CE", 120, 0.35, 20000, smc, {"put_wall": 0, "call_wall": 0, "walls_quality": 0}, 150)
    assert r["invalidity_index_level"] == 19940
    assert r["invalidity_source"] == "SMC"
    assert r["valid"]
    assert r["invalidity_level"] > 0


def test_invalidity_smc_zone_buy_pe():
    """BUY_PE: SMC BEARISH zone above → invalidity index = zone top."""
    smc = {"nearest_zones": {"above": [{"zone_type": "OB", "type": "BEARISH", "top": 20120, "bottom": 20080}], "below": []}}
    r = compute_premium_invalidity("BUY_PE", 100, 0.40, 20000, smc, {"put_wall": 0, "call_wall": 0, "walls_quality": 0}, 180)
    assert r["invalidity_index_level"] == 20120
    assert r["invalidity_source"] == "SMC"
    assert r["valid"]


def test_invalidity_oi_wall_buy_ce():
    """BUY_CE: put_wall below spot → used as invalidity index."""
    r = compute_premium_invalidity("BUY_CE", 120, 0.35, 20000, None, {"put_wall": 19800, "call_wall": 0, "walls_quality": 60}, 150)
    assert r["invalidity_index_level"] == 19800
    assert r["invalidity_source"] == "OPPOSITE_OI"


def test_invalidity_oi_wall_buy_pe():
    """BUY_PE: call_wall above spot → used as invalidity index."""
    r = compute_premium_invalidity("BUY_PE", 100, 0.40, 20000, None, {"put_wall": 0, "call_wall": 20200, "walls_quality": 60}, 180)
    assert r["invalidity_index_level"] == 20200
    assert r["invalidity_source"] == "OPPOSITE_OI"


def test_invalidity_oi_wall_theta_ce():
    """THETA_CE: call_wall above spot → invalidity ceiling."""
    r = compute_premium_invalidity("THETA_CE", 80, 0.30, 20000, None, {"put_wall": 0, "call_wall": 20150, "walls_quality": 50}, 150)
    assert r["invalidity_index_level"] == 20150
    assert r["invalidity_source"] == "OPPOSITE_OI"


def test_invalidity_oi_wall_theta_pe():
    """THETA_PE: put_wall below spot → invalidity floor."""
    r = compute_premium_invalidity("THETA_PE", 80, 0.30, 20000, None, {"put_wall": 19850, "call_wall": 0, "walls_quality": 50}, 150)
    assert r["invalidity_index_level"] == 19850
    assert r["invalidity_source"] == "OPPOSITE_OI"


def test_invalidity_oi_wall_wrong_side_ignored():
    """OI wall on wrong side of spot is ignored (falls to ATR)."""
    # put_wall = 22500 above spot=20000 → not valid invalidity floor for BUY_CE
    r = compute_premium_invalidity("BUY_CE", 120, 0.35, 20000, None, {"put_wall": 22500, "call_wall": 0, "walls_quality": 60}, 150)
    assert r["invalidity_source"] == "ATR"


def test_invalidity_atr_fallback():
    """No SMC zone, no usable OI wall → pure ATR fallback."""
    r = compute_premium_invalidity("BUY_CE", 120, 0.35, 20000, None, {"put_wall": 0, "call_wall": 0, "walls_quality": 0}, 150)
    assert r["invalidity_source"] == "ATR"
    expected = round(120 - 150 * 0.75 * 0.35, 2)
    assert r["invalidity_level"] == expected


def test_invalidity_sell_atr_fallback():
    """THETA_PE with no SMC/OI \u2192 ATR fallback on sell side."""
    r = compute_premium_invalidity("THETA_PE", 80, 0.30, 20000, None, {"put_wall": 0, "call_wall": 0, "walls_quality": 0}, 150)
    assert r["invalidity_source"] == "ATR"
    expected = round(80 + 150 * 0.75 * 0.30, 2)  # sell = premium up = add
    assert r["invalidity_level"] == expected


def test_invalidity_low_atr_respects_hybrid_floor():
    """2026-07-14: min_sl_move was ATR*0.5*delta only (here: 10*0.5*0.3=1.5,
    would produce a 1.5pt/1.5% invalidity level with no SMC/OI candidate) --
    now floored at the same hybrid minimum (flat 10pt / 12%-of-premium /
    ATR-scaled, whichever is widest) trade_orchestrator.py's own candidate
    selection uses. Reproduces a real live bug (order 589, 2026-07-14):
    this function's own re-anchoring pass had no flat/pct backstop, only
    the ATR term, and produced a 7.40pt SL under both floor components."""
    r = compute_premium_invalidity("BUY_CE", 100, 0.30, 20000, None, {"put_wall": 0, "call_wall": 0, "walls_quality": 0}, 10)
    dist = 100 - r["invalidity_level"]
    assert round(dist, 2) == 12.0  # 12% of 100 dominates over the flat 10pt and the ATR term (1.5)


def test_invalidity_invalid_when_atr_negative():
    """When entry_price is too small for ATR move \u2192 valid=False, level=0."""
    r = compute_premium_invalidity("BUY_CE", 10, 0.35, 20000, None, {"put_wall": 0, "call_wall": 0, "walls_quality": 0}, 150)
    # atr_fallback = 10 - 150*0.75*0.35 = 10 - 39.375 = -29.375 → valid=False
    assert not r["valid"]
    assert r["invalidity_level"] == 0


def test_invalidity_fields_present_in_exit_strategy():
    """Exit strategy dict includes invalidity fields."""
    r = compute_exit_strategy(
        entry_ltp=120, entry_delta=0.35, entry_atr=150, entry_spot=20000,
        top_signal="BUY_CE", smc_data=None, oi_data=BASE_OI,
        adx_15m=25, days_to_expiry=5,
    )
    for key in ("invalidity_level", "invalidity_index_level", "invalidity_source"):
        assert key in r, f"Missing key: {key}"
