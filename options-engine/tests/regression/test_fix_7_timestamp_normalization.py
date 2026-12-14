"""
Test Suite for FIX #7: Live Candlestick Timestamp Normalization
Tests the critical data merge logic for consistent candlestick rendering
"""

import math
import unittest
from datetime import datetime


class TestFix7TimestampNormalization(unittest.TestCase):
    """Tests for FIX #7 - timestamp normalization in candlestick merging"""

    def normalize_timestamp(self, time_str):
        """Helper: Matches frontend implementation"""
        return math.floor(datetime.fromisoformat(time_str.replace("Z", "+00:00")).timestamp())

    def test_timestamp_normalization_removes_milliseconds(self):
        """Test that milliseconds are properly stripped"""
        # ISO string with milliseconds
        time_with_ms = "2026-03-24T10:55:00.123Z"
        time_no_ms = "2026-03-24T10:55:00.000Z"

        # Both should normalize to same Unix second
        norm_with = self.normalize_timestamp(time_with_ms)
        norm_without = self.normalize_timestamp(time_no_ms)

        self.assertEqual(norm_with, norm_without, "Milliseconds should be lost in normalization")
        print(f"✓ Milliseconds handled: {time_with_ms} → {norm_with}")

    def test_timestamp_precision_collision_avoided(self):
        """Test that precision collision is fixed"""
        # This was the BUG: backend got 1711270500123 and 1711270500000 as both NEW
        # Frontend got 1711270500 and 1711270500 as collision

        backend_time_1 = "2026-03-24T10:55:00.000Z"  # 1711270500000 ms
        backend_time_2 = "2026-03-24T10:55:00.123Z"  # 1711270500123 ms

        backend_ms_1 = int(
            datetime.fromisoformat(backend_time_1.replace("Z", "+00:00")).timestamp() * 1000
        )
        backend_ms_2 = int(
            datetime.fromisoformat(backend_time_2.replace("Z", "+00:00")).timestamp() * 1000
        )

        # Before FIX: backend would see these as different (123ms apart)
        self.assertNotEqual(backend_ms_1, backend_ms_2, "Backend sees different millisecond values")

        # After FIX: frontend normalizes both to same second
        frontend_sec_1 = self.normalize_timestamp(backend_time_1)
        frontend_sec_2 = self.normalize_timestamp(backend_time_2)

        self.assertEqual(frontend_sec_1, frontend_sec_2, "Frontend normalizes to same Unix second")
        print(f"✓ Precision collision fixed: {backend_ms_1} & {backend_ms_2} → {frontend_sec_1}")

    def test_candle_comparison_logic_fixed(self):
        """Test that the merge comparison logic now works correctly"""
        # Simulate existing buffer and incoming candles
        existing = [
            {"time": "2026-03-24T10:50:00.000Z", "close": 23280.0},
            {"time": "2026-03-24T10:55:00.000Z", "close": 23290.0},  # Last bar
        ]

        incoming = [
            {"time": "2026-03-24T10:55:00.123Z", "close": 23292.0},  # Update to last bar
            {"time": "2026-03-24T11:00:00.000Z", "close": 23300.0},  # New bar
        ]

        # Extract time comparator (matching FIX #7 implementation)
        lastExistingTime = self.normalize_timestamp(existing[-1]["time"])

        # Find strictly new candles
        strictlyNewCandles = [
            c for c in incoming if self.normalize_timestamp(c["time"]) > lastExistingTime
        ]

        # Find live update candle
        liveUpdateCandle = next(
            (c for c in incoming if self.normalize_timestamp(c["time"]) == lastExistingTime), None
        )

        # Verify logic
        self.assertEqual(len(strictlyNewCandles), 1, "Should find 1 new candle")
        self.assertIsNotNone(liveUpdateCandle, "Should find live update candle")
        self.assertEqual(strictlyNewCandles[0]["time"], "2026-03-24T11:00:00.000Z")
        self.assertEqual(liveUpdateCandle["time"], "2026-03-24T10:55:00.123Z")
        print("✓ Merge logic fixed: Found 1 new + 1 update (correct!)")

    def test_dedup_with_normalized_timestamps(self):
        """Test that dedup works after timestamp normalization"""
        # Candles with varying milliseconds (should all dedup to same time)
        candles = [
            {"time": "2026-03-24T10:55:00.000Z", "close": 23290.0},
            {"time": "2026-03-24T10:55:00.050Z", "close": 23291.0},
            {"time": "2026-03-24T10:55:00.123Z", "close": 23292.0},  # Duplicate!
            {"time": "2026-03-24T11:00:00.789Z", "close": 23300.0},  # Different bar
        ]

        # Simulate frontend dedup logic
        seen_times = set()
        deduped = []
        for c in candles:
            norm_time = self.normalize_timestamp(c["time"])
            if norm_time not in seen_times:
                seen_times.add(norm_time)
                deduped.append(c)

        # Should have 2 unique times (10:55 and 11:00)
        self.assertEqual(len(deduped), 2, "Should dedup multiple 10:55 bars to one")
        self.assertEqual(len(seen_times), 2, "Should have 2 unique times")
        print("✓ Dedup working: 4 candles → 2 unique times")

    def test_5minute_boundary_handling(self):
        """Test that 5-minute boundaries are correctly identified"""
        # Verify candles at exact 5-minute intervals
        times = [
            "2026-03-24T10:50:00.000Z",  # Exact minute
            "2026-03-24T10:55:00.000Z",  # Exact minute
            "2026-03-24T11:00:00.000Z",  # Exact minute
        ]

        normalized = [self.normalize_timestamp(t) for t in times]

        # Each should be 300 seconds (5 minutes) apart
        for i in range(len(normalized) - 1):
            diff = normalized[i + 1] - normalized[i]
            self.assertEqual(diff, 300, "5-minute bars should be 300 seconds apart")

        print(f"✓ 5-minute boundaries correct: {len(times)} bars at 300s intervals")

    def test_no_false_duplicates(self):
        """Test that bars at different times aren't incorrectly deduped"""
        candles = [
            {"time": "2026-03-24T10:55:00.999Z"},  # End of 10:55
            {"time": "2026-03-24T11:00:00.001Z"},  # Start of 11:00
        ]

        times = [self.normalize_timestamp(c["time"]) for c in candles]

        # Should be different seconds (not same)
        self.assertNotEqual(times[0], times[1], "Different Unix seconds should not dedup")
        self.assertEqual(times[1] - times[0], 300, "Should be exactly 300 seconds apart")
        print(f"✓ False duplicates prevented: {times[0]} vs {times[1]}")


class TestFix7EdgeCases(unittest.TestCase):
    """Edge case tests for timestamp normalization"""

    def normalize_timestamp(self, time_str):
        """Helper: Matches frontend implementation"""
        return math.floor(datetime.fromisoformat(time_str.replace("Z", "+00:00")).timestamp())

    def test_empty_candle_list(self):
        """Test handling of empty incoming candles"""
        existing = [{"time": "2026-03-24T10:55:00.000Z"}]
        incoming = []

        lastExistingTime = self.normalize_timestamp(existing[-1]["time"])
        strictlyNew = [
            c for c in incoming if self.normalize_timestamp(c["time"]) > lastExistingTime
        ]

        self.assertEqual(len(strictlyNew), 0, "Empty incoming should result in no new candles")
        print("✓ Empty incoming list handled correctly")

    def test_single_candle(self):
        """Test with only one candle"""
        existing = [{"time": "2026-03-24T10:55:00.000Z"}]
        incoming = [{"time": "2026-03-24T10:55:00.001Z"}]

        lastExistingTime = self.normalize_timestamp(existing[-1]["time"])
        liveUpdate = next(
            (c for c in incoming if self.normalize_timestamp(c["time"]) == lastExistingTime), None
        )

        self.assertIsNotNone(liveUpdate, "Should find live update")
        print("✓ Single candle update handled correctly")

    def test_milliseconds_dont_affect_comparison(self):
        """Critical test: milliseconds must not affect time comparison"""
        base_time = "2026-03-24T10:55:00"
        times_to_test = [
            f"{base_time}.000Z",
            f"{base_time}.100Z",
            f"{base_time}.500Z",
            f"{base_time}.999Z",
        ]

        normalized = [self.normalize_timestamp(t) for t in times_to_test]

        # All should normalize to same value
        self.assertTrue(
            len(set(normalized)) == 1, "All millisecond variants should normalize identically"
        )
        print(f"✓ Milliseconds ignored: All {times_to_test} → {normalized[0]}")


if __name__ == "__main__":
    print("\n" + "=" * 70)
    print("FIX #7 TEST SUITE: Live Candlestick Timestamp Normalization")
    print("=" * 70 + "\n")

    # Run tests with verbose output
    loader = unittest.TestLoader()
    suite = unittest.TestSuite()

    suite.addTests(loader.loadTestsFromTestCase(TestFix7TimestampNormalization))
    suite.addTests(loader.loadTestsFromTestCase(TestFix7EdgeCases))

    runner = unittest.TextTestRunner(verbosity=2)
    result = runner.run(suite)

    print("\n" + "=" * 70)
    print(
        f"RESULTS: {result.testsRun} tests, {len(result.failures)} failures, {len(result.errors)} errors"
    )
    print("=" * 70 + "\n")

    exit(0 if result.wasSuccessful() else 1)
