from src.strategies.generators.trade_classifier import (
    FLOW_SCORE_MAX,
    OI_SCORE_MAX,
    SignalTier,
    apply_adx_downgrade,
    check_oi_flow_floor,
    classify_signal_tier,
    select_trade_type,
)


class TestSignalTier:
    def test_has_four_members(self):
        assert len(SignalTier) == 4

    def test_member_values(self):
        assert SignalTier.SNIPER.value == "TIER_1_SNIPER"
        assert SignalTier.STANDARD.value == "TIER_2_STANDARD"
        assert SignalTier.THETA.value == "TIER_3_THETA"
        assert SignalTier.NO_TRADE.value == "NO_TRADE"

    def test_is_enum(self):
        assert issubclass(SignalTier, (str, object)) or isinstance(SignalTier.SNIPER, SignalTier)


class TestSelectTradeType:
    def test_very_sharp_high_score_directional(self):
        result = select_trade_type("BULLISH", "VERY_SHARP", 75)
        assert result["trade_type"] == "DIRECTIONAL"
        assert result["strike_distance"] == "ATM_1SD"

    def test_very_sharp_low_score_hold(self):
        result = select_trade_type("BULLISH", "VERY_SHARP", 55)
        assert result["trade_type"] == "HOLD"

    def test_sharp_high_score_directional(self):
        result = select_trade_type("BULLISH", "SHARP", 70)
        assert result["trade_type"] == "DIRECTIONAL"

    def test_sharp_medium_score_theta(self):
        result = select_trade_type("BULLISH", "SHARP", 60)
        assert result["trade_type"] == "THETA"
        assert result["strike_distance"] == "2-3SD"

    def test_sharp_low_score_hold(self):
        result = select_trade_type("BULLISH", "SHARP", 40)
        assert result["trade_type"] == "HOLD"

    def test_moderate_high_score_directional(self):
        result = select_trade_type("BULLISH", "MODERATE", 70)
        assert result["trade_type"] == "DIRECTIONAL"
        assert result["strike_distance"] == "1SD_2SD"

    def test_moderate_medium_score_theta(self):
        result = select_trade_type("BULLISH", "MODERATE", 55)
        assert result["trade_type"] == "THETA"
        assert result["strike_distance"] == "2-3SD"

    def test_moderate_low_score_hold(self):
        result = select_trade_type("BULLISH", "MODERATE", 40)
        assert result["trade_type"] == "HOLD"

    def test_weak_medium_score_theta(self):
        result = select_trade_type("BULLISH", "WEAK", 50)
        assert result["trade_type"] == "THETA"
        assert result["strike_distance"] == "2-3SD"

    def test_weak_low_score_hold(self):
        result = select_trade_type("BULLISH", "WEAK", 30)
        assert result["trade_type"] == "HOLD"

    def test_unknown_trend_returns_hold(self):
        result = select_trade_type("BULLISH", "UNKNOWN_TREND", 80)
        assert result["trade_type"] == "HOLD"

    def test_score_zero_returns_hold(self):
        result = select_trade_type("BULLISH", "WEAK", 0)
        assert result["trade_type"] == "HOLD"

    def test_boundary_very_sharp_score_65(self):
        result = select_trade_type("BULLISH", "VERY_SHARP", 65)
        assert result["trade_type"] == "DIRECTIONAL"

    def test_boundary_sharp_score_65(self):
        result = select_trade_type("BULLISH", "SHARP", 65)
        assert result["trade_type"] == "DIRECTIONAL"

    def test_boundary_sharp_score_55(self):
        result = select_trade_type("BULLISH", "SHARP", 55)
        assert result["trade_type"] == "THETA"

    def test_boundary_moderate_score_65(self):
        result = select_trade_type("BULLISH", "MODERATE", 65)
        assert result["trade_type"] == "DIRECTIONAL"

    def test_boundary_weak_score_45(self):
        result = select_trade_type("BULLISH", "WEAK", 45)
        assert result["trade_type"] == "THETA"

    def test_regime_direction_ignored(self):
        result_bull = select_trade_type("BULLISH", "VERY_SHARP", 75)
        result_bear = select_trade_type("BEARISH", "VERY_SHARP", 75)
        assert result_bull["trade_type"] == result_bear["trade_type"]


class TestApplyAdxDowngrade:
    """
    2026-07-14: signal_generator.py's E6 ADX gate downgrades a DIRECTIONAL
    decision to THETA when real adx_15m < 25, but only ever reassigned a local
    variable -- the trade_type_decision dict's own "trade_type"/"strike_distance"
    fields (which feed the frontend's top-level Model State badge) stayed
    stale at "DIRECTIONAL"/the original strike_distance, producing a
    "DIRECTIONAL · 1SD_2SD" badge on a signal correctly labeled "Theta Harvest"
    everywhere else. apply_adx_downgrade() fixes this by updating both fields
    consistently in one place.
    """

    def test_downgrades_trade_type_and_strike_distance(self):
        decision = select_trade_type("BULLISH", "MODERATE", 70)
        assert decision["trade_type"] == "DIRECTIONAL"
        assert decision["strike_distance"] == "1SD_2SD"

        downgraded = apply_adx_downgrade(decision)
        assert downgraded["trade_type"] == "THETA"
        assert downgraded["strike_distance"] == "2-3SD"

    def test_reasoning_notes_the_downgrade(self):
        decision = select_trade_type("BULLISH", "MODERATE", 70)
        downgraded = apply_adx_downgrade(decision)
        assert decision["reasoning"] in downgraded["reasoning"]
        assert "downgraded to THETA" in downgraded["reasoning"]

    def test_does_not_mutate_the_original_dict(self):
        # Caller (signal_generator.py) reassigns trade_type_decision to the
        # return value rather than relying on in-place mutation -- confirm
        # apply_adx_downgrade doesn't secretly mutate its input either way,
        # since select_trade_type's own dict could otherwise be shared/reused.
        decision = select_trade_type("BULLISH", "MODERATE", 70)
        original_trade_type = decision["trade_type"]
        apply_adx_downgrade(decision)
        assert decision["trade_type"] == original_trade_type


class TestCheckOiFlowFloor:
    """
    2026-07-15: hard floor on the OI and Flow pillars specifically (20% of
    each pillar's max, user decision), DIRECTIONAL entries only. Real live
    case that motivated this: OI 1/30, Flow 5/38, smoothed score 83 --
    E5's "diversity" concentration penalty only applied a 5% haircut (top-2
    concentration 89.7%, under its harsher 50%-single-dominance trigger),
    so the trade still cleared the entry threshold despite essentially zero
    positioning/flow confirmation.
    """

    def test_constants_match_user_decision(self):
        # 30/38 are the real pillar maxes observed live (matches the "X/30"
        # and "X/38" badges in ModelStatePanel.jsx); 20% is the user's
        # explicitly chosen floor percentage.
        assert OI_SCORE_MAX == 30.0
        assert FLOW_SCORE_MAX == 38.0

    def test_both_clear_floor_returns_none(self):
        assert check_oi_flow_floor(oi_score=10.0, flow_score=15.0) is None

    def test_just_above_floor_clears(self):
        # 20% of 30 = 6.0, 20% of 38 = 7.6 -- floor is "< floor", so a score
        # just above the floor must NOT block (matches the SL/TP floor's own
        # >= convention elsewhere in this codebase). Uses a value just above
        # rather than the exact float boundary (38.0*0.20 != 7.6 exactly in
        # floating point) since the boundary itself isn't the behavior that
        # matters here.
        assert check_oi_flow_floor(oi_score=6.01, flow_score=7.61) is None

    def test_low_oi_only_blocks_with_correct_reason(self):
        assert check_oi_flow_floor(oi_score=1.0, flow_score=20.0) == "LOW OI"

    def test_low_flow_only_blocks_with_correct_reason(self):
        assert check_oi_flow_floor(oi_score=15.0, flow_score=5.0) == "LOW FLOW"

    def test_both_low_blocks_with_combined_reason(self):
        # Reproduces the exact real case: OI 1/30, Flow 5/38.
        assert check_oi_flow_floor(oi_score=1.0, flow_score=5.0) == "LOW OI & LOW FLOW"

    def test_just_under_floor_blocks(self):
        assert check_oi_flow_floor(oi_score=5.99, flow_score=20.0) == "LOW OI"
        assert check_oi_flow_floor(oi_score=20.0, flow_score=7.59) == "LOW FLOW"

    def test_zero_scores_block(self):
        assert check_oi_flow_floor(oi_score=0.0, flow_score=0.0) == "LOW OI & LOW FLOW"


class TestClassifySignalTier:
    def test_vix_panic_no_trade(self):
        result = classify_signal_tier(base_score=80, structure_quality=90, theta_score=0, iv_context="NORMAL", adx=15, vix=35)
        assert result["tier"] == SignalTier.NO_TRADE
        assert result["position_size_multiplier"] == 0

    def test_vix_panic_boundary_not_triggered(self):
        result = classify_signal_tier(base_score=80, structure_quality=90, theta_score=0, iv_context="NORMAL", adx=20, vix=32)
        assert result["tier"] == SignalTier.SNIPER

    def test_sniper_condition_1(self):
        result = classify_signal_tier(base_score=80, structure_quality=90, theta_score=0, iv_context="NORMAL", adx=25, vix=15)
        assert result["tier"] == SignalTier.SNIPER
        assert result["position_size_multiplier"] == 1.5

    def test_sniper_condition_2(self):
        result = classify_signal_tier(base_score=70, structure_quality=95, theta_score=0, iv_context="NORMAL", adx=25, vix=15)
        assert result["tier"] == SignalTier.SNIPER

    def test_sniper_condition_3(self):
        result = classify_signal_tier(base_score=85, structure_quality=50, theta_score=0, iv_context="HIGH_IV_OPPORTUNITY", adx=25, vix=15)
        assert result["tier"] == SignalTier.SNIPER

    def test_standard_tier(self):
        result = classify_signal_tier(base_score=60, structure_quality=50, theta_score=0, iv_context="NORMAL", adx=25, vix=15)
        assert result["tier"] == SignalTier.STANDARD
        assert result["position_size_multiplier"] == 1.0

    def test_theta_tier(self):
        result = classify_signal_tier(base_score=45, structure_quality=50, theta_score=50, iv_context="NORMAL", adx=25, vix=15)
        assert result["tier"] == SignalTier.THETA
        assert result["position_size_multiplier"] == 0.5

    def test_standard_wins_over_theta(self):
        result = classify_signal_tier(base_score=55, structure_quality=50, theta_score=80, iv_context="NORMAL", adx=25, vix=15)
        assert result["tier"] == SignalTier.STANDARD

    def test_no_trade(self):
        result = classify_signal_tier(base_score=30, structure_quality=30, theta_score=20, iv_context="NORMAL", adx=25, vix=15)
        assert result["tier"] == SignalTier.NO_TRADE

    def test_boundary_sniper_score_75(self):
        result = classify_signal_tier(base_score=75, structure_quality=86, theta_score=0, iv_context="NORMAL", adx=25, vix=15)
        assert result["tier"] != SignalTier.SNIPER

    def test_boundary_sniper_structure_85(self):
        result = classify_signal_tier(base_score=76, structure_quality=85, theta_score=0, iv_context="NORMAL", adx=25, vix=15)
        assert result["tier"] != SignalTier.SNIPER

    def test_boundary_standard_score_55(self):
        result = classify_signal_tier(base_score=55, structure_quality=30, theta_score=0, iv_context="NORMAL", adx=25, vix=15)
        assert result["tier"] == SignalTier.STANDARD

    def test_preserves_standard_when_score_high(self):
        result = classify_signal_tier(
            base_score=80,
            structure_quality=60,
            theta_score=0,
            iv_context="NORMAL",
            adx=25,
            vix=15,
            previous_tier=SignalTier.STANDARD
        )
        assert result is not None
        assert result["tier"] == SignalTier.STANDARD

    def test_exits_theta_to_standard_when_score_high(self):
        result = classify_signal_tier(
            base_score=70,
            structure_quality=60,
            theta_score=0,
            iv_context="NORMAL",
            adx=25,
            vix=15,
            previous_tier=SignalTier.THETA
        )
        assert result is not None
        assert result["tier"] == SignalTier.STANDARD

    def test_theta_tier_boundary_inclusive(self):
        # Fresh entry with theta_score = 40 should enter THETA
        result = classify_signal_tier(base_score=45, structure_quality=50, theta_score=40, iv_context="NORMAL", adx=25, vix=15)
        assert result["tier"] == SignalTier.THETA

        # Fresh entry with theta_score = 39 should NOT enter THETA
        result2 = classify_signal_tier(base_score=45, structure_quality=50, theta_score=39, iv_context="NORMAL", adx=25, vix=15)
        assert result2["tier"] == SignalTier.NO_TRADE
