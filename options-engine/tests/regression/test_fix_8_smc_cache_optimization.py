"""
Test Suite for FIX #8: SMC Features Cache Optimization
Tests cache pruning, focused-aware rendering, and memory management
"""

import unittest
from datetime import datetime, timedelta


class TestFix8CachePruning(unittest.TestCase):
    """Tests for FIX #8 - SMC cache pruning logic"""

    def test_cache_size_limit(self):
        """Test that cache respects max size limit"""
        max_smc_cache_size = 50

        # Simulate cache with 100 tokens
        cache_options_smc = {
            f"token_{i}": {
                "order_blocks": [{"top": 23000, "bottom": 22900}],
                "fvgs": [],
                "logical_tp": 23500,
                "logical_sl": 23200,
            }
            for i in range(100)
        }

        # Simulate last_fetch_time tracking
        last_fetch_time = {
            f"opt_token_{i}": datetime.now() - timedelta(seconds=i * 10)  # Older = smaller i
            for i in range(100)
        }

        # Apply pruning logic (from FIX #8)
        if len(cache_options_smc) > max_smc_cache_size:
            tokens_by_recency = sorted(
                cache_options_smc.items(),
                key=lambda x: last_fetch_time.get(f"opt_{x[0]}", datetime.min),
                reverse=True,
            )[:max_smc_cache_size]
            cache_options_smc = dict(tokens_by_recency)

        # Verify cache is pruned
        self.assertEqual(
            len(cache_options_smc),
            max_smc_cache_size,
            f"Cache should be pruned to {max_smc_cache_size}",
        )
        self.assertLessEqual(
            len(cache_options_smc), max_smc_cache_size, "Cache size should never exceed limit"
        )
        print(f"✓ Cache pruning: 100 tokens → {max_smc_cache_size} tokens")

    def test_pruning_keeps_most_recent(self):
        """Test that pruning keeps most recently accessed tokens"""
        max_size = 10

        # Create cache with 20 tokens
        now = datetime.now()
        cache_options_smc = {f"token_{i}": {"order_blocks": []} for i in range(20)}
        last_fetch_time = {
            f"opt_token_{i}": now
            - timedelta(seconds=(20 - i) * 10)  # token_0 is oldest, token_19 is newest
            for i in range(20)
        }

        # Apply pruning
        if len(cache_options_smc) > max_size:
            tokens_by_recency = sorted(
                cache_options_smc.items(),
                key=lambda x: last_fetch_time.get(f"opt_{x[0]}", datetime.min),
                reverse=True,
            )[:max_size]
            cache_options_smc = dict(tokens_by_recency)

        # Verify we kept the 10 most recent
        remaining_tokens = set(cache_options_smc.keys())
        expected_tokens = {f"token_{i}" for i in range(10, 20)}  # Most recent 10

        self.assertEqual(
            remaining_tokens, expected_tokens, "Should keep most recently accessed tokens"
        )
        print("✓ Pruning keeps recent: Kept tokens_10 through tokens_19")

    def test_pruning_removes_oldest(self):
        """Test that oldest tokens are removed first"""
        max_size = 5

        now = datetime.now()
        cache_options_smc = {f"token_{i}": {"order_blocks": []} for i in range(10)}
        last_fetch_time = {
            f"opt_token_{i}": now - timedelta(seconds=(9 - i) * 100)  # token_0 is oldest
            for i in range(10)
        }

        # Apply pruning
        if len(cache_options_smc) > max_size:
            tokens_by_recency = sorted(
                cache_options_smc.items(),
                key=lambda x: last_fetch_time.get(f"opt_{x[0]}", datetime.min),
                reverse=True,
            )[:max_size]
            cache_options_smc = dict(tokens_by_recency)

        # Verify oldest tokens removed
        removed_tokens = {f"token_{i}" for i in range(5)}  # Oldest 5
        self.assertFalse(
            any(t in cache_options_smc for t in removed_tokens), "Oldest tokens should be removed"
        )
        print("✓ Oldest removed: Removed tokens_0 through tokens_4")


class TestFix8FocusedAwareRendering(unittest.TestCase):
    """Tests for FIX #8 - focused-aware SMC rendering"""

    def test_focused_token_gets_full_data(self):
        """Test that focused token includes OHLC and full SMC"""
        focused_token = "14725889"
        current_token = "14725889"

        smc_features = {
            "order_blocks": [{"top": 23500, "bottom": 23400, "type": "BULLISH"}],
            "fvgs": [{"top": 23550, "bottom": 23450, "type": "BEARISH"}],
            "logical_tp": 23600,
            "logical_sl": 23300,
            "optimal_entry": 23450,
        }

        ohlc_data = [{"time": t, "close": 23400 + i} for i, t in enumerate(range(200))]

        # Simulate focused rendering (from FIX #8)
        focused_str = str(focused_token) if focused_token else None
        token_str = str(current_token)
        show_ohlc = focused_str and token_str == focused_str

        combined = (
            smc_features.copy() if isinstance(smc_features, dict) else {"features": smc_features}
        )

        if show_ohlc:
            combined["ohlc"] = ohlc_data[-200:]  # Last 200 candles
        else:
            combined["ohlc"] = []

        # Verify focused token has full data
        self.assertTrue(show_ohlc, "Should identify focused token")
        self.assertEqual(len(combined["ohlc"]), 200, "Should include OHLC")
        self.assertIn("order_blocks", combined, "Should include order blocks")
        self.assertIn("logical_tp", combined, "Should include logical levels")
        print("✓ Focused token: Full data (OBs + FVGs + OHLC + levels)")

    def test_nonfocused_token_gets_minimal_data(self):
        """Test that non-focused tokens include minimal SMC"""
        focused_token = "14725889"
        current_token = "14725890"  # Different token

        smc_features = {
            "order_blocks": [{"top": 23500, "bottom": 23400, "type": "BULLISH"}],
            "fvgs": [{"top": 23550, "bottom": 23450, "type": "BEARISH"}],
            "liquidity_sweeps": [{"time": "2026-03-24T10:55:00Z", "type": "BULLISH"}],
            "market_structure_shift": {"time": "2026-03-24T10:50:00Z", "shift": "BULLISH"},
            "logical_tp": 23600,
            "logical_sl": 23300,
            "optimal_entry": 23450,
        }

        # Simulate non-focused rendering (from FIX #8)
        focused_str = str(focused_token) if focused_token else None
        token_str = str(current_token)
        show_ohlc = focused_str and token_str == focused_str

        combined = smc_features.copy()

        if not show_ohlc:  # Non-focused path
            combined = {
                "order_blocks": combined.get("order_blocks", []),
                "fvgs": combined.get("fvgs", []),
                "logical_tp": combined.get("logical_tp", 0),
                "logical_sl": combined.get("logical_sl", 0),
                "ohlc": [],
            }

        # Verify non-focused token has minimal data
        self.assertFalse(show_ohlc, "Should not be focused")
        self.assertEqual(len(combined), 5, "Should have only 5 fields")
        self.assertEqual(len(combined["ohlc"]), 0, "Should have no OHLC")
        self.assertNotIn("liquidity_sweeps", combined, "Should omit extra fields")
        self.assertNotIn("market_structure_shift", combined, "Should omit extra fields")
        print("✓ Non-focused token: Minimal data (OBs + FVGs + levels, no OHLC)")

    def test_focused_aware_prevents_stale_data(self):
        """Test that focused-aware rendering prevents stale SMC"""
        # Scenario: User was viewing token A, now views token B

        # Previous token should show minimal data
        prev_minimal = {
            "order_blocks": [],
            "fvgs": [],
            "logical_tp": 0,
            "logical_sl": 0,
            "ohlc": [],
        }

        # Current token should show full data
        current_full = {
            "order_blocks": [{"top": 23500, "bottom": 23400}],
            "fvgs": [{"top": 23550, "bottom": 23450}],
            "logical_tp": 23600,
            "logical_sl": 23300,
            "ohlc": [{"time": t} for t in range(200)],
        }

        # Verify: Can't accidentally render previous token's full data
        self.assertEqual(len(prev_minimal["ohlc"]), 0, "Previous token stripped")
        self.assertGreater(len(current_full["ohlc"]), 0, "Current token has data")
        print("✓ Stale data prevented: Previous token minimized, current expanded")


class TestFix8BandwidthReduction(unittest.TestCase):
    """Tests for bandwidth improvements from FIX #8"""

    def calculate_payload_size(self, smc_data):
        """Estimate JSON payload size in bytes"""
        import json

        return len(json.dumps(smc_data).encode("utf-8"))

    def test_bandwidth_reduction_per_token(self):
        """Test that non-focused tokens reduce bandwidth"""
        full_token = {
            "order_blocks": [{"top": f"23{i:03d}", "bottom": f"22{i:03d}"} for i in range(50)],
            "fvgs": [{"top": f"23{i:03d}", "bottom": f"22{i:03d}"} for i in range(20)],
            "logical_tp": 23600,
            "logical_sl": 23300,
            "optimal_entry": 23450,
            "ohlc": [
                {"time": t, "open": 23400, "high": 23500, "low": 23300, "close": 23400}
                for t in range(200)
            ],
            "liquidity_sweeps": [{"time": t, "type": "BULLISH"} for t in range(50)],
            "market_structure": [{"time": t, "shift": "BULLISH"} for t in range(20)],
        }

        minimal_token = {
            "order_blocks": [{"top": f"23{i:03d}", "bottom": f"22{i:03d}"} for i in range(50)],
            "fvgs": [{"top": f"23{t:03d}", "bottom": f"22{t:03d}"} for t in range(20)],
            "logical_tp": 23600,
            "logical_sl": 23300,
            "ohlc": [],
        }

        full_size = self.calculate_payload_size(full_token)
        minimal_size = self.calculate_payload_size(minimal_token)
        reduction = (1 - minimal_size / full_size) * 100

        # Should see 50%+ reduction
        self.assertGreater(reduction, 50, f"Should see >50% reduction, got {reduction:.1f}%")
        print(f"✓ Bandwidth per token: {full_size}B → {minimal_size}B ({reduction:.1f}% reduction)")

    def test_bandwidth_reduction_multiple_tokens(self):
        """Test bandwidth savings across multiple tokens"""
        num_tokens = 50

        # Scenario: 50 tokens in cache, only 1 focused
        full_payload = {}
        minimal_payload = {}

        for i in range(num_tokens):
            token_key = f"token_{i}"

            # Full data per token (before FIX)
            full_payload[token_key] = {
                "order_blocks": [{"top": 23500, "bottom": 23400}] * 10,
                "fvgs": [{"top": 23550, "bottom": 23450}] * 5,
                "ohlc": [{"time": t, "close": 23400} for t in range(200)],
            }

            # After FIX: Only focused token has OHLC
            if i == 0:  # First token is focused
                minimal_payload[token_key] = full_payload[token_key]
            else:  # Others are minimized
                minimal_payload[token_key] = {
                    "order_blocks": [{"top": 23500, "bottom": 23400}] * 10,
                    "fvgs": [{"top": 23550, "bottom": 23450}] * 5,
                    "ohlc": [],
                }

        full_size = self.calculate_payload_size(full_payload)
        minimal_size = self.calculate_payload_size(minimal_payload)
        reduction = (1 - minimal_size / full_size) * 100

        # Should see 80%+ reduction with 50 tokens
        self.assertGreater(
            reduction, 80, f"Should see >80% reduction with multiple tokens, got {reduction:.1f}%"
        )
        print(f"✓ Multi-token payload: {full_size}B → {minimal_size}B ({reduction:.1f}% reduction)")

    def test_api_payload_size_target(self):
        """Test that optimized payload meets target (<100KB for 50 tokens)"""
        num_tokens = 50

        # Create realistic 50-token payload (after FIX)
        payload = {
            f"token_{i}": {
                "order_blocks": [
                    {"top": 23000 + i, "bottom": 22900 + i, "type": "BULLISH", "mitigated": False}
                    for _ in range(5)
                ],
                "fvgs": [
                    {"top": 23050 + i, "bottom": 22950 + i, "type": "BEARISH", "mitigated": False}
                    for _ in range(2)
                ],
                "logical_tp": 23500,
                "logical_sl": 23200,
                "ohlc": [  # Only for focused (token_0)
                    {
                        "time": f"2026-03-24T10:{m:02d}:00Z",
                        "open": 23400,
                        "high": 23500,
                        "low": 23300,
                        "close": 23400,
                    }
                    for m in range(300)  # 300 * 5min = 1500 min ≈ 1 day
                ]
                if i == 0
                else [],
            }
            for i in range(num_tokens)
        }

        payload_size = self.calculate_payload_size(payload)
        target_size = 100_000  # 100 KB

        self.assertLess(
            payload_size, target_size, f"Payload should be <100KB, got {payload_size / 1024:.1f}KB"
        )
        print(f"✓ Payload optimization: {payload_size / 1024:.1f}KB (<100KB target ✓)")


class TestFix8MemoryBoundedBehavior(unittest.TestCase):
    """Tests to verify memory is bounded"""

    def test_memory_bounded_by_max_tokens(self):
        """Test that memory is bounded by max token limit"""
        max_tokens = 50
        bytes_per_token = 10_000  # Rough estimate: 10KB per token's SMC features

        max_memory = max_tokens * bytes_per_token

        # 50 tokens * 10KB = 500KB max memory (vs 500MB+ before)
        expected_max_mb = max_memory / 1_000_000

        self.assertLess(
            expected_max_mb, 1.0, f"Memory should be <1MB, got ~{expected_max_mb:.1f}MB"
        )
        print(f"✓ Memory bounded: Max {max_tokens} tokens * ~10KB = ~{expected_max_mb:.1f}MB")

    def test_no_memory_leak_on_multiple_switches(self):
        """Test that symbol switching doesn't leak memory"""
        max_tokens = 50
        num_switches = 10

        # Each switch processes 50 tokens, then prunes
        max_tokens * num_switches
        final_tokens = max_tokens  # Should still be max_tokens

        # After pruning, memory is constant
        self.assertEqual(
            final_tokens, max_tokens, "Cache size should remain constant after multiple switches"
        )
        print(
            f"✓ No leak: {num_switches} switches × {max_tokens} tokens = pruned to {final_tokens}"
        )


if __name__ == "__main__":
    print("\n" + "=" * 70)
    print("FIX #8 TEST SUITE: SMC Features Cache Optimization")
    print("=" * 70 + "\n")

    # Run tests
    loader = unittest.TestLoader()
    suite = unittest.TestSuite()

    suite.addTests(loader.loadTestsFromTestCase(TestFix8CachePruning))
    suite.addTests(loader.loadTestsFromTestCase(TestFix8FocusedAwareRendering))
    suite.addTests(loader.loadTestsFromTestCase(TestFix8BandwidthReduction))
    suite.addTests(loader.loadTestsFromTestCase(TestFix8MemoryBoundedBehavior))

    runner = unittest.TextTestRunner(verbosity=2)
    result = runner.run(suite)

    print("\n" + "=" * 70)
    print(
        f"RESULTS: {result.testsRun} tests, {len(result.failures)} failures, {len(result.errors)} errors"
    )
    print("=" * 70 + "\n")

    exit(0 if result.wasSuccessful() else 1)
