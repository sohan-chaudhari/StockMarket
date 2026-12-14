"""
Regression harness for src/strategies/analyzers/trade_orchestrator.py — added
2026-07-10 as the safety net for the SL/TP source-list redesign (see
CLAUDE.md "Redesign SL/TP source list"). No test coverage existed for this
module before this file, despite it pricing every live trade.

These tests capture CURRENT behavior (as of the pre-redesign baseline) so
each subsequent phase (dead-code fix, source removals, new modifiers/sources)
can be diffed against a known-good starting point rather than guessed at.
Two tests are explicitly marked as documenting KNOWN GAPS that later phases
are expected to close — they should start failing (in the "good" direction)
once those phases land, at which point they should be updated, not treated
as regressions.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

import pytest

from src.strategies.analyzers.trade_orchestrator import compute_trade_structure


def _base_kwargs(**overrides):
    kwargs = dict(
        signal_type="BUY_CE",
        entry_spot=23500.0,
        entry_price=100.0,
        entry_delta=0.5,
        smc_data={
            "nearest_zones": {},  # KNOWN DEAD TODAY — see test_nearest_zones_based_sources_never_fire_today
            "order_blocks": [
                {"type": "BULLISH", "top": 23400.0, "bottom": 23350.0, "mitigated": False},
            ],
            "fvgs": [],
            "last_swing_low": 23300.0,
            "last_swing_high": 23700.0,
        },
        global_smc={},
        oi_data={"put_wall": 23300.0, "call_wall": 23700.0, "walls_quality": 60},
        microstructure={},
        gex_data={"gamma_flip": {"nearest_flip_below": 23200.0, "nearest_flip_above": 23800.0}},
        regime_data={"atr_value": 100.0, "regime": "TRENDING_BULLISH", "chop_count": 0, "adx_15m": 30.0},
        eife_data={"context": {"gamma_regime": "NEUTRAL_GAMMA", "days_to_expiry": 2, "max_pain_strike": 23320.0}},
        iv_context="NORMAL",
        vix=15.0,
        today_open=23400.0,
        today_high=23800.0,
        today_low=23200.0,
        prev_close=23450.0,
        lot_size=75,
    )
    kwargs.update(overrides)
    return kwargs


class TestBaselineShape:
    """The overall result shape compute_trade_structure() must always produce."""

    def test_result_has_all_expected_top_level_keys(self):
        result = compute_trade_structure(**_base_kwargs())
        for key in (
            "entry_price", "target_price", "target_source", "stop_loss_price",
            "stop_loss", "targets", "invalidity_level", "invalidity_index_level",
            "invalidity_source", "rr_ratio", "expected_gain_pct", "risk_reward",
            "market_context",
        ):
            assert key in result, f"missing key: {key}"

    def test_stop_loss_is_below_entry_for_buy_ce(self):
        result = compute_trade_structure(**_base_kwargs())
        assert result["stop_loss_price"] < result["entry_price"]

    def test_at_least_one_target_produced(self):
        result = compute_trade_structure(**_base_kwargs())
        assert len(result["targets"]) >= 1
        assert result["targets"][0]["premium_level"] > result["entry_price"]

    def test_targets_are_sorted_by_tier(self):
        result = compute_trade_structure(**_base_kwargs())
        tiers = [t["tier"] for t in result["targets"]]
        assert tiers == [f"T{i+1}" for i in range(len(tiers))]


class TestCurrentlyLiveSources:
    """Sources confirmed firing today — pre-redesign baseline."""

    def test_raw_order_blocks_source_fires(self):
        """The one currently-working SMC source (Source 2 in _gather_sl_candidates,
        reads smc_data['order_blocks'] directly, NOT via nearest_zones)."""
        from src.strategies.analyzers.trade_orchestrator import _gather_sl_candidates
        b = _base_kwargs()
        cands = _gather_sl_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        assert "SMC_OB" in [c.source for c in cands]


class TestKnownGapsPreRedesign:
    """KNOWN GAPS — document broken/dead behavior that later phases are
    expected to fix. These tests should start FAILING once Phase 0 lands
    (in the good direction) — at that point, update or remove them rather
    than treating the failure as a regression."""

    def test_nearest_zones_based_sources_never_fire_today(self):
        """KNOWN GAP (Phase 0 target): SMCExtractor.get_nearest_zones() is
        never called anywhere in the live pipeline, so smc_data['nearest_zones']
        is always {} in production. This means SL Source 1 and TP Sources 1+2
        (SMC_OB/SMC_FVG via nearest_zones) never contribute a candidate today,
        even though real order blocks and FVGs exist in smc_data. Once Phase 0
        wires get_nearest_zones() in, this test's premise (nearest_zones={})
        stops being realistic and this test should be removed."""
        from src.strategies.analyzers.trade_orchestrator import _gather_tp_candidates
        b = _base_kwargs()
        b["smc_data"]["nearest_zones"] = {}  # explicit — this IS the live default
        cands = _gather_tp_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        sources = [c.source for c in cands]
        assert "SMC_FVG" not in sources
        assert set(sources) <= {"OI_WALL", "GAMMA_FLIP", "DAILY_RANGE"}


class TestRemovedSourcesNeverAppear:
    """2026-07-10: max-pain and swing-point sources were removed entirely
    (user decision — see CLAUDE.md 'Redesign SL/TP source list'). These must
    never appear as a candidate source again, under any input."""

    def test_max_pain_never_appears_even_with_matching_inputs(self):
        from src.strategies.analyzers.trade_orchestrator import _gather_sl_candidates, _gather_tp_candidates
        b = _base_kwargs()
        # eife_data still has days_to_expiry<=3 and a max_pain_strike aligned
        # with entry_spot — if the source still existed, this would trigger it.
        sl_cands = _gather_sl_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        tp_cands = _gather_tp_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        assert "MAX_PAIN" not in [c.source for c in sl_cands]
        assert "MAX_PAIN" not in [c.source for c in tp_cands]

    def test_smc_swing_never_appears_even_with_matching_inputs(self):
        from src.strategies.analyzers.trade_orchestrator import _gather_sl_candidates, _gather_tp_candidates
        b = _base_kwargs()  # smc_data has last_swing_low/high populated
        sl_cands = _gather_sl_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        tp_cands = _gather_tp_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        assert "SMC_SWING" not in [c.source for c in sl_cands]
        assert "SMC_SWING" not in [c.source for c in tp_cands]

    def test_result_reasoning_never_mentions_removed_sources(self):
        result = compute_trade_structure(**_base_kwargs())
        assert result["stop_loss"]["source"] not in ("MAX_PAIN", "SMC_SWING")
        for t in result["targets"]:
            assert t["source"] not in ("MAX_PAIN", "SMC_SWING")


class TestOiWallQualityRecalibration:
    """2026-07-10: _OI_WALL_MIN_QUALITY was 50, but oi_scanner.py's real
    walls_quality formula (top-strike-OI / total-OI per side, across a real
    ~80-strike single-expiry chain) never produces anything near 50 in
    practice — live-measured this session at NIFTY 7.0-7.8, BANKNIFTY
    9.3-9.6. The old threshold made Source 3 (OI_WALL via oi_data) permanently
    dead; every live TP/SL fell through to ATR_EXT. New threshold (12) sits
    just above the observed ambient band."""

    def test_elevated_quality_above_new_threshold_now_qualifies(self):
        # 15 is comfortably above both the observed ambient band (7-9.6) and
        # the new threshold (12) — genuinely elevated concentration.
        from src.strategies.analyzers.trade_orchestrator import _gather_tp_candidates
        b = _base_kwargs()
        b["oi_data"] = {"put_wall": 23300.0, "call_wall": 23700.0, "walls_quality": 15.0}
        cands = _gather_tp_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        assert "OI_WALL" in [c.source for c in cands]

    def test_ambient_baseline_quality_still_excluded(self):
        # 9.3 is a real observed BANKNIFTY ambient reading — intentionally
        # still below the new threshold, since ambient dispersion shouldn't
        # qualify as a genuine wall (only elevated-above-ambient should).
        from src.strategies.analyzers.trade_orchestrator import _gather_tp_candidates
        b = _base_kwargs()
        b["oi_data"] = {"put_wall": 23300.0, "call_wall": 23700.0, "walls_quality": 9.3}
        cands = _gather_tp_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        assert "OI_WALL" not in [c.source for c in cands]

    def test_threshold_constant_matches_recalibrated_value(self):
        from src.strategies.analyzers.trade_orchestrator import _OI_WALL_MIN_QUALITY
        assert _OI_WALL_MIN_QUALITY == 12


class TestFallbackPaths:
    def test_weak_confluence_fallback_when_no_candidates_qualify(self):
        result = compute_trade_structure(
            **_base_kwargs(
                smc_data={"nearest_zones": {}, "order_blocks": [], "fvgs": [],
                          "last_swing_low": 0, "last_swing_high": 0},
                oi_data={}, gex_data={},
                eife_data={"context": {"gamma_regime": "NEUTRAL_GAMMA", "days_to_expiry": 99, "max_pain_strike": None}},
                today_high=None, today_low=None, prev_close=None,
            )
        )
        assert result["stop_loss"]["source"] == "WEAK_CONFLUENCE"
        assert result["stop_loss"]["warning"] is not None

    def test_atr_fallback_targets_when_no_tp_candidates_qualify(self):
        result = compute_trade_structure(
            **_base_kwargs(
                smc_data={"nearest_zones": {}, "order_blocks": [], "fvgs": [],
                          "last_swing_low": 0, "last_swing_high": 0},
                oi_data={}, gex_data={},
                eife_data={"context": {"gamma_regime": "NEUTRAL_GAMMA", "days_to_expiry": 99, "max_pain_strike": None}},
                today_high=None, today_low=None, prev_close=None,
            )
        )
        assert all(t["source"] == "ATR_EXT" for t in result["targets"])
        assert len(result["targets"]) == 3  # tier 1/2/3 fallback fills


class TestPhase2Modifiers:
    """New score modifiers added 2026-07-10 — HTF alignment, discount zone,
    RSI confirmation, daily RSI, ADX-scaled momentum. Test at the
    _score_candidate level directly since that's where the logic lives."""

    def _score(self, **overrides):
        # Tested on the TP side (is_tp=True) so the unrelated SL-only ">35%
        # loss" halving penalty (correct existing behavior, see
        # _score_candidate's tail) doesn't confound these modifier deltas —
        # that penalty only applies when is_tp=False.
        from src.strategies.analyzers.trade_orchestrator import LevelCandidate, _score_candidate
        cand = LevelCandidate(source="SMC_OB", level=23600.0, source_subtype="5m", distance_pts=100.0)
        kwargs = dict(
            cand=cand, all_cands=[cand], entry_spot=23500.0, atr_value=100.0,
            regime="UNKNOWN", chop_count=0, gamma_regime="NEUTRAL_GAMMA",
            iv_context="NORMAL", vix=15.0, abs_delta=0.5, entry_price=100.0,
            is_tp=True, is_bullish_bias=True,
        )
        kwargs.update(overrides)
        _score_candidate(**kwargs)
        return cand.score

    def test_defaults_produce_same_score_as_pre_phase2(self):
        # No new kwargs passed at all (mtf_alignment=0.0, discount_zone=None,
        # rsi=None, daily_rsi=None, adx_15m=None are all the function defaults)
        # -> must equal the score with the old flat-regime-boost baseline.
        score_with_defaults = self._score(regime="UNKNOWN")
        assert score_with_defaults == 50.0 + _SMC_OB_5M_WEIGHT_FOR_TEST()

    def test_htf_alignment_bonus_applied_and_capped(self):
        base = self._score(mtf_alignment=0.0)
        boosted = self._score(mtf_alignment=30.0)  # raw +30 -> halved=15, capped at 8
        assert boosted - base == pytest.approx(8.0)

    def test_htf_alignment_penalty_applied_and_capped(self):
        base = self._score(mtf_alignment=0.0)
        penalized = self._score(mtf_alignment=-30.0)
        assert base - penalized == pytest.approx(8.0)

    def test_discount_zone_bonus_for_bullish_bias_buying_cheap(self):
        base = self._score(discount_zone=None, is_bullish_bias=True)
        boosted = self._score(discount_zone=0.2, is_bullish_bias=True)  # cheap half
        assert boosted - base == pytest.approx(5.0)

    def test_discount_zone_no_bonus_for_bullish_bias_buying_rich(self):
        base = self._score(discount_zone=None, is_bullish_bias=True)
        same = self._score(discount_zone=0.8, is_bullish_bias=True)  # rich half — no bonus
        assert same == base

    def test_discount_zone_bonus_for_bearish_bias_selling_rich(self):
        base = self._score(discount_zone=None, is_bullish_bias=False)
        boosted = self._score(discount_zone=0.8, is_bullish_bias=False)
        assert boosted - base == pytest.approx(5.0)

    def test_rsi_room_to_run_bonus(self):
        base = self._score(rsi=None)
        boosted = self._score(rsi=50.0)  # squarely in the 40-60 zone
        assert boosted - base == pytest.approx(5.0)

    def test_rsi_overbought_penalty_for_bullish_bias(self):
        base = self._score(rsi=None, is_bullish_bias=True)
        penalized = self._score(rsi=80.0, is_bullish_bias=True)
        assert base - penalized == pytest.approx(5.0)

    def test_rsi_oversold_penalty_for_bearish_bias(self):
        base = self._score(rsi=None, is_bullish_bias=False)
        penalized = self._score(rsi=15.0, is_bullish_bias=False)
        assert base - penalized == pytest.approx(5.0)

    def test_rsi_overbought_no_penalty_for_bearish_bias(self):
        # RSI=80 is fine for a fresh short (not chasing), only penalizes longs
        base = self._score(rsi=None, is_bullish_bias=False)
        same = self._score(rsi=80.0, is_bullish_bias=False)
        assert same == base

    def test_daily_rsi_alignment_bonus(self):
        base = self._score(daily_rsi=None, is_bullish_bias=True)
        boosted = self._score(daily_rsi=60.0, is_bullish_bias=True)
        assert boosted - base == pytest.approx(3.0)

    def test_daily_rsi_no_bonus_when_misaligned(self):
        base = self._score(daily_rsi=None, is_bullish_bias=True)
        same = self._score(daily_rsi=40.0, is_bullish_bias=True)  # bearish daily, bullish trade
        assert same == base

    def test_adx_scaled_momentum_stronger_trend_scores_higher(self):
        weak = self._score(regime="TRENDING_BULLISH", adx_15m=15.0)
        strong = self._score(regime="TRENDING_BULLISH", adx_15m=45.0)
        assert strong > weak

    def test_adx_scaled_momentum_falls_back_to_flat_bonus_when_adx_missing(self):
        score = self._score(regime="TRENDING_BULLISH", adx_15m=None)
        no_regime = self._score(regime="UNKNOWN", adx_15m=None)
        assert score - no_regime == pytest.approx(10.0)


class TestLiquiditySweepSource:
    """New SL source added 2026-07-10 — see CLAUDE.md 'Redesign SL/TP source list'."""

    def test_bullish_sweep_below_entry_becomes_sl_candidate_for_buy_ce(self):
        from src.strategies.analyzers.trade_orchestrator import _gather_sl_candidates
        b = _base_kwargs()
        b["smc_data"]["liquidity_sweeps"] = [{"type": "BULLISH", "level": 23350.0, "time": "x"}]
        cands = _gather_sl_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        sweep_cands = [c for c in cands if c.source == "LIQUIDITY_SWEEP"]
        assert len(sweep_cands) == 1
        assert sweep_cands[0].level == 23350.0

    def test_bearish_sweep_above_entry_becomes_sl_candidate_for_buy_pe(self):
        from src.strategies.analyzers.trade_orchestrator import _gather_sl_candidates
        b = _base_kwargs(signal_type="BUY_PE")
        b["smc_data"]["liquidity_sweeps"] = [{"type": "BEARISH", "level": 23650.0, "time": "x"}]
        cands = _gather_sl_candidates(
            "BUY_PE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, False, "DEBIT",
        )
        sweep_cands = [c for c in cands if c.source == "LIQUIDITY_SWEEP"]
        assert len(sweep_cands) == 1
        assert sweep_cands[0].level == 23650.0

    def test_wrong_direction_sweep_is_ignored(self):
        from src.strategies.analyzers.trade_orchestrator import _gather_sl_candidates
        b = _base_kwargs()  # BUY_CE wants a BULLISH sweep, not BEARISH
        b["smc_data"]["liquidity_sweeps"] = [{"type": "BEARISH", "level": 23350.0, "time": "x"}]
        cands = _gather_sl_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        assert "LIQUIDITY_SWEEP" not in [c.source for c in cands]

    def test_no_sweeps_produces_no_candidate(self):
        from src.strategies.analyzers.trade_orchestrator import _gather_sl_candidates
        b = _base_kwargs()
        b["smc_data"]["liquidity_sweeps"] = []
        cands = _gather_sl_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        assert "LIQUIDITY_SWEEP" not in [c.source for c in cands]


class TestObQualityScoring:
    """Phase 3 (2026-07-10): raw order blocks (Source 2 in _gather_sl_candidates)
    now carry a composite quality score in source_subtype ("raw:<q>") instead
    of the flat "raw" tag, and _score_candidate weights them accordingly."""

    def test_raw_ob_carries_quality_from_order_block_dict(self):
        from src.strategies.analyzers.trade_orchestrator import _gather_sl_candidates
        b = _base_kwargs()
        b["smc_data"]["order_blocks"] = [
            {"type": "BULLISH", "top": 23400.0, "bottom": 23350.0, "mitigated": False, "quality": 84.0},
        ]
        cands = _gather_sl_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        ob_cand = [c for c in cands if c.source == "SMC_OB"][0]
        assert ob_cand.source_subtype == "raw:84.0"

    def test_raw_ob_without_quality_field_falls_back_to_plain_raw_tag(self):
        from src.strategies.analyzers.trade_orchestrator import _gather_sl_candidates
        b = _base_kwargs()  # fixture OB has no "quality" key
        cands = _gather_sl_candidates(
            "BUY_CE", 23500.0, 100.0, 0.5,
            b["smc_data"], b["oi_data"], {}, b["gex_data"], b["eife_data"],
            b["regime_data"], 23200.0, 23800.0, 23450.0, True, "DEBIT",
        )
        ob_cand = [c for c in cands if c.source == "SMC_OB"][0]
        assert ob_cand.source_subtype == "raw"

    def _score_raw_ob(self, subtype):
        from src.strategies.analyzers.trade_orchestrator import LevelCandidate, _score_candidate
        cand = LevelCandidate(source="SMC_OB", level=23400.0, source_subtype=subtype, distance_pts=100.0)
        _score_candidate(
            cand=cand, all_cands=[cand], entry_spot=23500.0, atr_value=100.0,
            regime="UNKNOWN", chop_count=0, gamma_regime="NEUTRAL_GAMMA",
            iv_context="NORMAL", vix=15.0, abs_delta=0.5, entry_price=100.0,
            is_tp=True,
        )
        return cand.score

    def test_high_quality_raw_ob_scores_above_flat_5m_weight(self):
        flat = self._score_raw_ob("raw")
        high_quality = self._score_raw_ob("raw:98.0")
        assert high_quality > flat

    def test_low_quality_raw_ob_scores_below_flat_5m_weight(self):
        flat = self._score_raw_ob("raw")
        low_quality = self._score_raw_ob("raw:20.0")
        assert low_quality < flat

    def test_quality_score_matches_oi_wall_scaling_formula(self):
        # Same "q/7 capped at 14" formula already used for OI_WALL quality.
        score = self._score_raw_ob("raw:98.0")
        assert score == pytest.approx(50.0 + min(14, 98.0 / 7))

    def test_malformed_quality_suffix_falls_back_to_flat_weight(self):
        flat = self._score_raw_ob("raw")
        malformed = self._score_raw_ob("raw:not-a-number")
        assert malformed == flat


def _SMC_OB_5M_WEIGHT_FOR_TEST():
    from src.strategies.analyzers.trade_orchestrator import _SMC_OB_5M_WEIGHT
    return _SMC_OB_5M_WEIGHT


class TestSellSideMirrorsCorrectly:
    """Sanity check that BUY_PE (or SELL_ side) doesn't silently mirror wrong."""

    def test_buy_pe_stop_loss_is_above_entry(self):
        b = _base_kwargs(signal_type="BUY_PE")
        b["smc_data"] = {
            "nearest_zones": {}, "order_blocks": [
                {"type": "BEARISH", "top": 23650.0, "bottom": 23600.0, "mitigated": False},
            ],
            "fvgs": [], "last_swing_low": 23300.0, "last_swing_high": 23700.0,
        }
        result = compute_trade_structure(**b)
        assert result["stop_loss_price"] > result["entry_price"]
        assert result["targets"][0]["premium_level"] > result["entry_price"]  # premium still gains on a correct PE move


class TestMinDistanceFloor:
    """
    2026-07-14: _min_distance_floor() — hybrid minimum SL/TP distance (flat
    points / %-of-premium / ATR-scaled, whichever is widest). Direct unit
    tests for the helper's boundary behavior before testing its effect on
    selection below.
    """

    def _floor(self, entry_price, atr_value, abs_delta):
        from src.strategies.analyzers.trade_orchestrator import _min_distance_floor
        return _min_distance_floor(entry_price, atr_value, abs_delta)

    def test_flat_floor_dominates_for_cheap_premium_calm_market(self):
        # entry=50, atr=10, delta=0.3 -> atr_floor=1.5, pct_floor=6.0, flat=10
        assert self._floor(50.0, 10.0, 0.3) == pytest.approx(10.0)

    def test_pct_floor_dominates_for_expensive_premium(self):
        # entry=200, atr=10, delta=0.3 -> atr_floor=1.5, pct_floor=24.0, flat=10
        assert self._floor(200.0, 10.0, 0.3) == pytest.approx(24.0)

    def test_atr_floor_dominates_in_high_volatility(self):
        # entry=100, atr=200, delta=0.5 -> atr_floor=50.0, pct_floor=12.0, flat=10
        assert self._floor(100.0, 200.0, 0.5) == pytest.approx(50.0)

    def test_zero_atr_falls_back_to_flat_or_pct(self):
        assert self._floor(50.0, 0.0, 0.3) == pytest.approx(10.0)
        assert self._floor(200.0, 0.0, 0.3) == pytest.approx(24.0)


class TestSlTpHardFloorExclusion:
    """
    2026-07-14: the SL/TP noise floor used to be a soft scoring penalty
    (max(0.5, pts/noise_floor) for SL; a complete no-op for TP), so a
    strong-source candidate sitting well inside it could still win selection
    on raw score. Now a hard exclusion applied at _select_best_sl /
    _select_targets, mirroring how the existing "too far" case already
    works. Real live-data audit found median original SL 8.37pts with an 18%
    tail under 5pts before this fix.
    """

    def test_sl_candidate_inside_floor_is_excluded_in_favor_of_farther_one(self):
        from src.strategies.analyzers.trade_orchestrator import (
            LevelCandidate, _select_best_sl, _index_to_premium, _min_distance_floor,
        )
        entry_price, entry_spot, entry_delta, atr_value = 100.0, 23500.0, 0.5, 100.0
        abs_delta = abs(entry_delta)
        floor = _min_distance_floor(entry_price, atr_value, abs_delta)

        # Strong-source candidate (score 90, would win under the old soft
        # penalty) whose level converts to a premium distance INSIDE the floor.
        close_level = entry_spot - 5
        close_premium = _index_to_premium(close_level, entry_price, entry_spot, entry_delta, atr_value)
        assert abs(close_premium - entry_price) < floor, "test setup: candidate must be inside the floor"
        cand_close = LevelCandidate(source="GAMMA_FLIP", level=close_level, score=90.0, distance_pts=5.0)

        # Weaker-source candidate that clears the floor comfortably.
        far_level = entry_spot - 60
        far_premium = _index_to_premium(far_level, entry_price, entry_spot, entry_delta, atr_value)
        assert abs(far_premium - entry_price) >= floor, "test setup: candidate must clear the floor"
        cand_far = LevelCandidate(source="DAILY_RANGE", level=far_level, score=52.0, distance_pts=60.0)

        best = _select_best_sl([cand_close, cand_far], entry_price, entry_spot, entry_delta, atr_value, "DEBIT")
        assert best.source == "DAILY_RANGE"

    def test_sl_falls_back_to_weak_confluence_when_nothing_clears_floor(self):
        from src.strategies.analyzers.trade_orchestrator import LevelCandidate, _select_best_sl
        entry_price, entry_spot, entry_delta, atr_value = 100.0, 23500.0, 0.5, 100.0
        cand_close = LevelCandidate(source="GAMMA_FLIP", level=entry_spot - 5, score=90.0, distance_pts=5.0)
        best = _select_best_sl([cand_close], entry_price, entry_spot, entry_delta, atr_value, "DEBIT")
        assert best.source == "WEAK_CONFLUENCE"

    def test_weak_confluence_fallback_distance_respects_floor(self):
        from src.strategies.analyzers.trade_orchestrator import _weak_confluence_fallback, _min_distance_floor
        entry_price, atr_value, abs_delta = 100.0, 5.0, 0.3   # low ATR
        floor = _min_distance_floor(entry_price, atr_value, abs_delta)
        fb = _weak_confluence_fallback(entry_price, abs_delta, atr_value, "DEBIT")
        assert abs(fb.premium_level - entry_price) == pytest.approx(floor, abs=0.01)

    def test_tp_candidate_inside_floor_is_excluded_in_favor_of_farther_one(self):
        from src.strategies.analyzers.trade_orchestrator import (
            LevelCandidate, _select_targets, _index_to_premium, _min_distance_floor,
        )
        entry_price, entry_spot, entry_delta, atr_value = 100.0, 23500.0, 0.5, 100.0
        abs_delta = abs(entry_delta)
        floor = _min_distance_floor(entry_price, atr_value, abs_delta)
        best_sl = LevelCandidate(source="WEAK_CONFLUENCE", level=0, premium_level=75.0, score=20)

        close_level = entry_spot + 5
        close_premium = _index_to_premium(close_level, entry_price, entry_spot, entry_delta, atr_value)
        assert abs(close_premium - entry_price) < floor, "test setup: candidate must be inside the floor"
        cand_close = LevelCandidate(source="SMC_FVG", level=close_level, score=90.0, distance_pts=5.0)

        far_level = entry_spot + 60
        far_premium = _index_to_premium(far_level, entry_price, entry_spot, entry_delta, atr_value)
        assert abs(far_premium - entry_price) >= floor, "test setup: candidate must clear the floor"
        cand_far = LevelCandidate(source="DAILY_RANGE", level=far_level, score=52.0, distance_pts=60.0)

        tiers = _select_targets(
            [cand_close, cand_far], best_sl, entry_price, entry_spot, entry_delta, atr_value, "BUY_CE",
        )
        assert tiers[0].source == "DAILY_RANGE"

    def test_fallback_target_tier1_respects_floor_on_low_atr(self):
        from src.strategies.analyzers.trade_orchestrator import _fallback_target, _min_distance_floor
        entry_price, abs_delta, atr_value = 100.0, 0.3, 5.0  # low ATR: 0.8x multiplier alone would undercut the floor
        floor = _min_distance_floor(entry_price, atr_value, abs_delta)
        t1 = _fallback_target(1, entry_price, abs_delta, atr_value, "BUY_CE")
        assert abs(t1.premium_level - entry_price) >= floor - 0.01
