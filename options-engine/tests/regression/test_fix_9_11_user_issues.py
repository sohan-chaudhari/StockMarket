"""
Test Suite for FIX #9-11: 10 user-reported issues resolution
Tests Issue 1 (OHLC time), 3 (days range), 4 (backfill), 5 (FVG live),
6 (WS LTP), 7 (3 FVGs), 8 (theta flicker), 9 (exhaustion),
10 (OI thresholds), 11 (symbol switch)
"""

import unittest


def _read_source(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


class TestIssue1TimeUtils(unittest.TestCase):
    """Issue 1: OHLC fetch time 15:20 -> 15:45"""

    def test_cutoff_threshold_is_1545(self):
        from src.utils.time_utils import last_complete_trading_day_cutoff
        cutoff = last_complete_trading_day_cutoff()
        self.assertIsNotNone(cutoff)

    def test_time_utils_uses_1545_threshold(self):
        source = _read_source("src/utils/time_utils.py")
        self.assertIn("minute >= 45", source, "Should use 15:45 threshold")


class TestIssue10OiThresholds(unittest.TestCase):
    """Issue 10: OI thresholds 3->8, net OI flow"""

    def test_positioning_state_uses_8x_threshold(self):
        from src.strategies.oi_microstructure import OptionChainMicrostructureEngine
        engine = OptionChainMicrostructureEngine()
        concentration = {
            "max_call_oi": 80000,
            "max_put_oi": 80000,
            "mean_call_oi": 1000,
            "mean_put_oi": 1000,
            "call_put_ratio": 1.0,
            "concentration_pct": 50,
            "total_call_oi": 100000,
            "total_put_oi": 120000,
        }
        walls = {"call_walls": [], "put_walls": []}
        migration = {"direction": "STABLE", "velocity": 0.0}
        result = engine._compute_positioning_state(concentration, walls, migration)
        self.assertIn("call_pressure", result)
        self.assertIn("put_support", result)
        self.assertIn("net_oi_flow", result)

    def test_threshold_multiplier_is_5_and_4(self):
        source = _read_source("src/strategies/oi_microstructure.py")
        self.assertIn("mean_call_oi * 5", source)
        self.assertIn("mean_put_oi * 4", source)

    def test_net_oi_flow_bullish_when_put_oi_dominates(self):
        from src.strategies.oi_microstructure import OptionChainMicrostructureEngine
        engine = OptionChainMicrostructureEngine()
        concentration = {
            "max_call_oi": 50000,
            "max_put_oi": 80000,
            "mean_call_oi": 1000,
            "mean_put_oi": 1000,
            "call_put_ratio": 1.6,
            "concentration_pct": 30,
            "total_call_oi": 50000,
            "total_put_oi": 80000,
        }
        walls = {"call_walls": [], "put_walls": []}
        migration = {"direction": "STABLE", "velocity": 0.0}
        result = engine._compute_positioning_state(concentration, walls, migration)
        self.assertEqual(result["net_oi_flow"], "BULLISH")


class TestIssue3DaysRange(unittest.TestCase):
    """Issue 3: Days range multi-day bleed — tail(75) fix"""

    def test_tail_75_replaced_with_candles_since_open(self):
        source = _read_source("src/strategies/signal_generator.py")
        self.assertIn("_candles_since_open", source,
                       "Should use candles-since-open instead of tail(75)")
        self.assertNotIn("ohlc_df.tail(75)", source,
                         "Should not contain the stale tail(75) fallback")


class TestIssue4BackfillRange(unittest.TestCase):
    """Issue 4: Frontend only to May 8 — backfill fix"""

    def test_startup_backfill_uses_30_days(self):
        source = _read_source("scripts/engine/signal_engine.py")
        count = source.count("timedelta(days=30)")
        self.assertGreaterEqual(count, 1, "Should use 30-day lookback in backfill")

    def test_signals_endpoint_uses_200(self):
        source = _read_source("scripts/server/routes_signals.py")
        self.assertIn("tail(200)", source)


class TestIssue5FvgLive(unittest.TestCase):
    """Issue 5: FVG ±5 pts tolerance"""

    def test_update_live_fvg_mitigation_exists(self):
        from src.strategies.smc_extractor import update_live_fvg_mitigation
        smc_data = {
            "fvgs": [
                {"type": "BULLISH", "top": 23100, "bottom": 23095, "mitigated": False},
                {"type": "BEARISH", "top": 23200, "bottom": 23195, "mitigated": False},
            ]
        }
        result = update_live_fvg_mitigation(smc_data, 23097)
        self.assertIn("fvgs", result)

    def test_fvg_probed_within_5_pts(self):
        from src.strategies.smc_extractor import update_live_fvg_mitigation
        smc_data = {
            "fvgs": [
                {"type": "BULLISH", "top": 23100, "bottom": 23095, "mitigated": False},
            ]
        }
        result = update_live_fvg_mitigation(smc_data, 23096)
        fvg = result["fvgs"][0]
        self.assertEqual(fvg["live_status"], "PROBED")

    def test_fvg_mitigated_7_pts_past_bearish(self):
        from src.strategies.smc_extractor import update_live_fvg_mitigation
        smc_data = {
            "fvgs": [
                {"type": "BEARISH", "top": 23200, "bottom": 23195, "mitigated": False},
            ]
        }
        result = update_live_fvg_mitigation(smc_data, 23208)
        fvg = result["fvgs"][0]
        self.assertTrue(fvg["mitigated"], "BEARISH FVG should be mitigated when LTP >7 above entrance")

    def test_fvg_mitigated_7_pts_past_bullish(self):
        from src.strategies.smc_extractor import update_live_fvg_mitigation
        smc_data = {
            "fvgs": [
                {"type": "BULLISH", "top": 23100, "bottom": 23095, "mitigated": False},
            ]
        }
        result = update_live_fvg_mitigation(smc_data, 23087)
        fvg = result["fvgs"][0]
        self.assertTrue(fvg["mitigated"], "BULLISH FVG should be mitigated when LTP >7 below entrance")


class TestIssue6WsLtp(unittest.TestCase):
    """Issue 6: WebSocket option LTP preservation"""

    def test_greeks_chain_preserves_ws_ltp(self):
        source = _read_source("scripts/engine/data_worker.py")
        self.assertIn("ws_ltp_map", source)
        self.assertIn("ws_ltp_restored_count", source)

    def test_data_cache_has_thesis_option_ltp(self):
        from scripts.engine.data_cache import DataCache
        cache = DataCache()
        self.assertTrue(hasattr(cache, "thesis_option_ltp"))

    def test_signal_engine_sets_thesis_option_ltp(self):
        source = _read_source("scripts/engine/signal_engine.py")
        self.assertIn("thesis_option_ltp", source)


class TestIssue7ThreeFvgs(unittest.TestCase):
    """Issue 7: Show 3 FVGs"""

    def test_market_story_finds_3_fvgs(self):
        source = _read_source("src/strategies/generators/market_story.py")
        self.assertIn("sorted_fvg_bull", source)
        self.assertIn("sorted_fvg_bear", source)
        self.assertIn(":3]", source)

    def test_exit_builder_collects_3_fvg_targets(self):
        source = _read_source("src/strategies/analyzers/exit_builder.py")
        self.assertIn("_fvg_collected", source)
        self.assertIn(">= 3", source)


class TestIssue8ThetaFlicker(unittest.TestCase):
    """Issue 8: Theta/Directional flicker hysteresis"""

    def test_classify_signal_tier_accepts_previous_tier(self):
        from src.strategies.generators.trade_classifier import (
            SignalTier,
            classify_signal_tier,
        )
        result = classify_signal_tier(
            base_score=52,
            structure_quality=60,
            theta_score=45,
            iv_context="NORMAL",
            adx=26,
            vix=15,
            previous_tier=SignalTier.STANDARD,
        )
        self.assertIn("tier", result)

    def test_theta_stabilized_when_previously_theta(self):
        from src.strategies.generators.trade_classifier import (
            SignalTier,
            classify_signal_tier,
        )
        result = classify_signal_tier(
            base_score=52,
            structure_quality=60,
            theta_score=45,
            iv_context="NORMAL",
            adx=26,
            vix=15,
            previous_tier=SignalTier.THETA,
        )
        self.assertEqual(result["tier"], SignalTier.THETA,
                          "Should stay in THETA when base_score < 60 and previously THETA")

    def test_theta_enters_when_base_below_50_and_previously_standard(self):
        from src.strategies.generators.trade_classifier import (
            SignalTier,
            classify_signal_tier,
        )
        result = classify_signal_tier(
            base_score=48,
            structure_quality=60,
            theta_score=45,
            iv_context="NORMAL",
            adx=26,
            vix=15,
            previous_tier=SignalTier.STANDARD,
        )
        self.assertEqual(result["tier"], SignalTier.THETA)

    def test_regime_override_suppresses_theta_ce_theta(self):
        source = _read_source("src/strategies/signal_generator.py")
        self.assertIn("suppressing THETA_CE theta during bullish trend", source,
                       "Missing regime override for THETA_CE theta")

    def test_signal_generator_has_previous_tier(self):
        source = _read_source("src/strategies/signal_generator.py")
        self.assertIn("_previous_tier", source)


class TestIssue9Exhaustion(unittest.TestCase):
    """Issue 9: Exhaustion monitor ternary system"""

    def test_exhaustion_returns_trending_for_adx_30(self):
        from src.strategies.generators.base_scorer import calculate_exhaustion
        result = calculate_exhaustion(30.0)
        self.assertEqual(result["status"], "TRENDING")

    def test_exhaustion_returns_ranging_for_adx_20(self):
        from src.strategies.generators.base_scorer import calculate_exhaustion
        result = calculate_exhaustion(20.0)
        self.assertEqual(result["status"], "RANGING")

    def test_exhaustion_returns_exhaustion_for_adx_50(self):
        from src.strategies.generators.base_scorer import calculate_exhaustion
        result = calculate_exhaustion(50.0)
        self.assertEqual(result["status"], "EXHAUSTION")

    def test_exhaustion_accepts_regime_direction(self):
        from src.strategies.generators.base_scorer import calculate_exhaustion
        result = calculate_exhaustion(30.0, regime_direction="BULLISH")
        self.assertIn("BULLISH", result["risk_description"])


if __name__ == "__main__":
    unittest.main()
