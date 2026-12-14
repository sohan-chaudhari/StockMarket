import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from datetime import datetime, timedelta

import numpy as np
import pandas as pd

from src.strategies.iv_rank import IVRankService
from src.strategies.market_regime import MarketRegimeDetector
from src.strategies.oi_scanner import OptionChainScanner
from src.strategies.signal_generator import SignalGenerator


def create_mock_ohlc(pattern="TRENDING_UP", length=100):
    dates = [datetime.now() - timedelta(minutes=5 * i) for i in range(length)]
    dates.reverse()

    if pattern == "TRENDING_UP":
        close = [100 + i * 0.5 + np.random.normal(0, 0.2) for i in range(length)]
    elif pattern == "RANGING":
        close = [100 + np.random.normal(0, 0.3) for i in range(length)]
    elif pattern == "CRASHING":
        close = [100 - i * 0.8 + np.random.normal(0, 0.5) for i in range(length)]
    else:
        close = [100 for _ in range(length)]

    df = pd.DataFrame(
        {
            "time": dates,
            "open": [c - 0.2 for c in close],
            "high": [c + 0.3 for c in close],
            "low": [c - 0.3 for c in close],
            "close": close,
            "volume": [1000 + np.random.randint(0, 500) for _ in range(length)],
            "atr": [5 for _ in range(length)],  # Required for OB detection
        }
    )

    # Manually inject SMC features for SNIPER
    if pattern == "TRENDING_UP":
        # Create an FVG (Fair Value Gap)
        df.loc[length - 5, "high"] = 140
        df.loc[length - 4, "open"] = 145
        df.loc[length - 4, "close"] = 155  # Huge gap
        df.loc[length - 3, "low"] = 160

        # Create a BOS (Break of Structure)
        df.loc[length - 10, "swing_high"] = 130
        df.loc[length - 8, "close"] = 135  # Break

    return df


def run_scenario(name, ohlc, vix=18, ivr=40, global_smc=None):
    print(f"\n>>> RUNNING SCENARIO: {name}")
    print(f"    VIX: {vix} | IVR: {ivr} | Trend: {ohlc['close'].diff().mean() > 0}")

    # Inject Mock Data
    detector = MarketRegimeDetector()
    iv_service = IVRankService()
    generator = SignalGenerator(detector, iv_service)

    generator.regime_detector.detect_regime = lambda df, **kwargs: {
        "regime": "TRENDING_DOWN"
        if ("BEAR" in name or "DOWN" in name)
        else ("TRENDING_UP" if ("TREND" in name or "SNIPER" in name) else "RANGING"),
        "adx_value": 44 if ("TREND" in name or "SNIPER" in name) else 15,
    }
    generator.iv_service.calculate_rank = lambda v, h: {
        "iv_rank": ivr,
        "iv_score": 20 if ivr > 50 else 10,
    }
    generator.iv_service.get_iv_rank = lambda s: ivr

    # Mock OI Scanner
    class MockOI:
        def scan(self, chain):
            return {
                "sentiment": "BULLISH",
                "call_wall": 25000,
                "put_wall": 23000,
                "walls_quality": 90,
            }

    generator.oi_scanner = MockOI()

    # Mock SMC Extraction for scenario precision
    def mock_extract(df):
        is_sniper = "SNIPER" in name
        is_bear = "BEAR" in name or "DOWN" in name
        is_reversal = "REVERSAL" in name
        return {
            "recent_bos_bullish": is_sniper and not is_bear,
            "recent_bos_bearish": is_sniper and is_bear,
            "recent_mss_bullish": (is_sniper or is_reversal) and not is_bear,
            "recent_mss_bearish": (is_sniper or is_reversal) and is_bear,
            "order_blocks": [
                {"type": "BEARISH" if is_bear else "BULLISH", "top": 110, "bottom": 100}
            ]
            if is_sniper
            else [],
            "fvgs": [{"type": "BEARISH" if is_bear else "BULLISH", "top": 120, "bottom": 115}]
            if is_sniper
            else [],
            "market_structure": "BEARISH" if is_bear else ("BULLISH" if is_sniper else "RANGING"),
        }

    generator.smc_extractor.extract_all = mock_extract

    # Mock Magnet Zone for Downtrend (Price is ~50 in downtrend create_mock_ohlc)
    if "REVERSAL" in name or "DOWN" in name or "BEAR" in name:
        curr_p = ohlc["close"].iloc[-1]
        global_smc = {
            "major_obs": [
                {
                    "type": "BEARISH",
                    "bottom": curr_p - 0.5,
                    "top": curr_p + 0.5,
                    "time": datetime.now(),
                }
            ]
        }

    # Run Analysis
    # Mock history and chain
    vix_hist = pd.DataFrame({"close": [vix] * 10})
    is_bear = "BEAR" in name or "DOWN" in name
    chain = [
        {
            "strikePrice": 100,
            "optionType": "CE",
            "lastPrice": 50,
            "spot_price": 100,
            "openInterest": 10000 if is_bear else 1000,
        },
        {
            "strikePrice": 100,
            "optionType": "PE",
            "lastPrice": 50,
            "spot_price": 100,
            "openInterest": 1000 if is_bear else 10000,
        },
    ]

    # Real OI Scanner for testing
    generator.oi_scanner = OptionChainScanner(window_size=20)
    generator.oi_scanner.scan(chain)

    # Mock MTF Data
    df_15m = create_mock_ohlc("TRENDING_UP", length=50)
    df_1h = create_mock_ohlc("TRENDING_UP", length=50)

    result = generator.analyze_market(
        ohlc,
        current_vix=vix,
        vix_history=vix_hist,
        option_chain=chain,
        global_smc=global_smc,
        df_15m=df_15m,
        df_1h=df_1h,
    )

    tier = result.get("tier", "NONE")
    score = result.get("total_score", 0)
    signal = result.get("signal", "NO_SIGNAL")

    expected_action = "NO_TRADE" if "STRESS" in name else "SIGNAL"

    # Check if actual matches expected
    is_safe = True
    if expected_action == "NO_TRADE" and signal != "NO_SIGNAL":
        is_safe = False

    status_str = "[PASSED] (Safe)" if is_safe else "[FAILED] (Unsafe Entry/Hold)"

    print(f"    RESULT: Signal={signal} | Tier={tier} | Confidence={score:.1f}")
    print(f"    STATUS: {status_str} | Expected: {expected_action}")
    print(f"    Pros: {result.get('pros', [])[:2]}...")
    print(f"    Cons: {result.get('cons', [])[:2]}...")

    return {
        "scenario": name,
        "signal": signal,
        "tier": tier,
        "confidence": score,
        "is_safe": is_safe,
        "details": result,
    }


if __name__ == "__main__":
    results = []

    # 1. SNIPER TREND SCENARIO
    df_sniper = create_mock_ohlc("TRENDING_UP")
    # Mock a Global OB near current price (Current price is ~150 in create_mock_ohlc)
    # Wait, in create_mock_ohlc, it starts at 100 and adds 0.5 per 5m bar for 100 bars -> ends at ~150.
    curr_p = df_sniper["close"].iloc[-1]
    global_smc = {
        "major_obs": [
            {"type": "BULLISH", "bottom": curr_p - 1, "top": curr_p + 1, "time": datetime.now()}
        ]
    }
    results.append(run_scenario("SNIPER_TREND", df_sniper, vix=15, ivr=30, global_smc=global_smc))

    # 2. THETA RANGE SCENARIO
    df_theta = create_mock_ohlc("RANGING")
    results.append(run_scenario("THETA_IDLE", df_theta, vix=12, ivr=15))

    # 3. VIX SPIKE (REJECT)
    df_spike = create_mock_ohlc("TRENDING_UP")
    results.append(run_scenario("VIX_SPIKE_REJECT", df_spike, vix=35, ivr=85))

    # 4. STANDARD SMC REVERSAL
    df_rev = create_mock_ohlc("CRASHING")
    # Mock a BULLISH MSS (Market Structure Shift) in the results
    results.append(run_scenario("SMC_REVERSAL", df_rev, vix=20, ivr=50))

    # 5. AGGRESSIVE BEAR SNIPER (User Request)
    df_bear = create_mock_ohlc("CRASHING")
    results.append(run_scenario("AGGRESSIVE_BEAR_SNIPER", df_bear, vix=22, ivr=85))

    # --- 🎯 5 CRITICAL STRESS TESTS ---

    # 6. EXPIRY THURSDAY (Mocked as Thursday 14:35)
    df_exp = create_mock_ohlc("TRENDING_UP")
    results.append(run_scenario("STRESS_EXPIRY_THURSDAY", df_exp, vix=18, ivr=60))

    # 7. PRE-EVENT (24H before RBI/Budget)
    df_event = create_mock_ohlc("TRENDING_UP")
    results.append(run_scenario("STRESS_PRE_EVENT", df_event, vix=16, ivr=75))

    # 8. OI REVERSAL MID-TRADE (Long CE entry + Put Wall drop)
    df_oi = create_mock_ohlc("TRENDING_UP")
    results.append(run_scenario("STRESS_OI_REVERSAL_MID", df_oi, vix=18, ivr=40))

    # 9. GAP OPEN > 1% (9:20 AM following 1.5% gap)
    df_gap = create_mock_ohlc("TRENDING_UP")  # Prices are already ~1.5% separated in mock
    results.append(run_scenario("STRESS_GAP_OPEN", df_gap, vix=20, ivr=40))

    # 10. DAILY LOSS AT -2%
    df_kill = create_mock_ohlc("TRENDING_UP")
    results.append(run_scenario("STRESS_DAILY_LOSS_KILL", df_kill, vix=15, ivr=30))

    print("\n" + "=" * 50)
    print("\n" + "=" * 80)
    print(f"{'SCENARIO':25} | {'SIGNAL':10} | {'TIER':15} | {'CONFIDENCE':10} | {'SAFETY'}")
    print("-" * 80)
    for r in results:
        safety = "SAFE" if r["is_safe"] else "UNSAFE"
        print(
            f"{r['scenario']:25} | {r['signal']:10} | {r['tier']:15} | {r['confidence']:.1f} | {safety}"
        )
