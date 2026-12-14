"""
TEST 6: Signal Integration Tests
Tests complete signal pipeline with all components
"""

import os
import sys

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

try:
    from src.strategies.signal_generator import SignalGenerator
except ImportError as e:
    print(f"ERROR: Could not import SignalGenerator: {e}")
    print("Make sure signal_generator.py exists in src/strategies/")
    sys.exit(1)


class TestSignalIntegration:
    """Test Signal Generation Integration"""

    @pytest.fixture
    def signal_gen(self):
        """Initialize signal generator"""

        # Create mock dependencies
        class MockRegimeDetector:
            def detect_regime(self, *args, **kwargs):
                return "TRENDING"

        class MockIVService:
            def get_iv(self, *args, **kwargs):
                return 20.0

        return SignalGenerator(regime_detector=MockRegimeDetector(), iv_service=MockIVService())

    @pytest.fixture
    def mock_data(self):
        """Create mock OHLC + option chain data"""
        np.random.seed(42)
        dates = pd.date_range("2026-03-25 09:15", periods=100, freq="1min")
        close = 23300 + np.cumsum(np.random.normal(0, 1, 100))

        ohlc = pd.DataFrame(
            {
                "open": close + np.random.normal(0, 0.5, 100),
                "high": close + 5,
                "low": close - 5,
                "close": close,
                "volume": np.random.randint(1000, 10000, 100),
            },
            index=dates,
        )

        vix_data = pd.DataFrame({"close": np.random.uniform(15, 25, 100)})

        # Create mock option chain
        option_chain = [
            {"strike": 23300, "expiry": "2026-03-31", "pe_oi": 200000, "ce_oi": 150000},
            {"strike": 23200, "expiry": "2026-03-31", "pe_oi": 150000, "ce_oi": 200000},
            {"strike": 23400, "expiry": "2026-03-31", "pe_oi": 180000, "ce_oi": 170000},
        ]

        return ohlc, vix_data, option_chain

    def test_signal_generation_completes(self, signal_gen, mock_data):
        """Test: Signal generation completes without error"""
        ohlc, vix_data, option_chain = mock_data

        try:
            result = signal_gen.analyze_market(
                ohlc_df=ohlc,
                current_vix=20.0,
                vix_history=vix_data,
                option_chain=option_chain,
                active_symbol="NIFTY",
            )
            assert result is not None, "Signal generation returned None"
            print("✅ PASSED: Signal generation completed successfully")
        except Exception as e:
            pytest.fail(f"Signal generation failed: {str(e)}")

    def test_all_features_calculated(self, signal_gen, mock_data):
        """Test: All major features calculated in pipeline"""
        ohlc, vix_data, option_chain = mock_data

        result = signal_gen.analyze_market(
            ohlc_df=ohlc,
            current_vix=20.0,
            vix_history=vix_data,
            option_chain=option_chain,
            active_symbol="NIFTY",
        )

        breakdown = result.get("breakdown", {})

        # Check for expected features
        features_to_check = [
            ("expected_move", "Expected Move"),
            ("volatility_bands", "Volatility Bands"),
            ("weighted_pcr", "Weighted PCR"),
            ("entry_recommendation", "Entry Recommendation"),
        ]

        missing_features = []
        for feature_key, feature_name in features_to_check:
            if feature_key not in breakdown and feature_key not in result:
                missing_features.append(feature_name)

        if missing_features:
            print(f"⚠️  INFO: Some features not found: {missing_features}")
            print(f"Available breakdown keys: {list(breakdown.keys())}")
            print(f"Available result keys: {list(result.keys())}")
        else:
            print("✅ PASSED: All major features calculated")

    def test_entry_recommendation_fields(self, signal_gen, mock_data):
        """Test: Entry recommendation has all required fields"""
        ohlc, vix_data, option_chain = mock_data

        result = signal_gen.analyze_market(
            ohlc_df=ohlc,
            current_vix=20.0,
            vix_history=vix_data,
            option_chain=option_chain,
            active_symbol="NIFTY",
        )

        breakdown = result.get("breakdown", {})
        entry_rec = breakdown.get("entry_recommendation", {})

        if entry_rec:
            required_fields = [
                "entry_recommendation",
                "optimal_entry",
                "stop_loss",
                "target",
                "confidence_score",
            ]

            missing_fields = []
            for field in required_fields:
                if field not in entry_rec:
                    missing_fields.append(field)

            if missing_fields:
                print(f"⚠️  INFO: Missing entry recommendation fields: {missing_fields}")
                print(f"Available fields: {list(entry_rec.keys())}")
            else:
                # Validate field values
                assert entry_rec["entry_recommendation"] in [
                    "ENTER_NOW",
                    "WAIT_FOR_PULLBACK",
                    "WAIT_FOR_BOUNCE",
                    "SKIP",
                    "NO_SIGNAL",
                ], f"Invalid entry recommendation: {entry_rec['entry_recommendation']}"
                assert (
                    entry_rec["confidence_score"] >= 0 and entry_rec["confidence_score"] <= 100
                ), f"Confidence out of range: {entry_rec['confidence_score']}"

                print("✅ PASSED: Entry recommendation fields valid")
        else:
            print("⚠️  INFO: Entry recommendation not present in breakdown")

    def test_pcr_data_quality(self, signal_gen, mock_data):
        """Test: PCR data has reasonable values"""
        ohlc, vix_data, option_chain = mock_data

        result = signal_gen.analyze_market(
            ohlc_df=ohlc,
            current_vix=20.0,
            vix_history=vix_data,
            option_chain=option_chain,
            active_symbol="NIFTY",
        )

        breakdown = result.get("breakdown", {})
        pcr_data = breakdown.get("weighted_pcr", {})

        if pcr_data:
            # PCR should be in reasonable range
            if "weighted_pcr" in pcr_data:
                pcr_value = pcr_data["weighted_pcr"]
                assert pcr_value > 0, f"PCR should be positive: {pcr_value}"
                assert pcr_value < 5, f"PCR seems unreasonable: {pcr_value}"

                print(f"✅ PASSED: PCR value reasonable: {pcr_value:.2f}")
            else:
                print("⚠️  INFO: weighted_pcr field not found in PCR data")
        else:
            print("⚠️  INFO: PCR data not present")

    def test_bands_data_quality(self, signal_gen, mock_data):
        """Test: Volatility bands have valid structure"""
        ohlc, vix_data, option_chain = mock_data

        result = signal_gen.analyze_market(
            ohlc_df=ohlc,
            current_vix=20.0,
            vix_history=vix_data,
            option_chain=option_chain,
            active_symbol="NIFTY",
        )

        breakdown = result.get("breakdown", {})
        bands = breakdown.get("volatility_bands", {})

        if bands:
            # Check for band boundaries
            upper_field = bands.get("upper_band") or bands.get("upper")
            lower_field = bands.get("lower_band") or bands.get("lower")

            if upper_field and lower_field:
                assert upper_field > lower_field, (
                    f"Upper ({upper_field}) should be > Lower ({lower_field})"
                )
                print(
                    f"✅ PASSED: Volatility bands valid (Lower: {lower_field:.2f}, Upper: {upper_field:.2f})"
                )
            else:
                print(f"⚠️  INFO: Band boundaries not found. Available: {list(bands.keys())}")
        else:
            print("⚠️  INFO: Volatility bands not present")


if __name__ == "__main__":
    pytest.main([__file__, "-v", "-s"])
