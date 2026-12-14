"""
Unit Tests for Enhanced Fair Value Engine.
==========================================
Tests Black-Scholes calculator, all 6 adjustment modules,
the main orchestrator, and the Tuesday Decay Projector.

Run: python -m pytest tests/test_fair_value_engine.py -v
  or: python tests/test_fair_value_engine.py
"""

import os
import sys
from datetime import datetime, timedelta

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from src.core.adjustments.fii_adjustment import FIIAdjustment
from src.core.adjustments.iv_skew_adjustment import IVSkewAdjustment
from src.core.adjustments.momentum_adjustment import MomentumAdjustment
from src.core.adjustments.oi_adjustment import OIAdjustment
from src.core.adjustments.orderflow_adjustment import OrderFlowAdjustment
from src.core.adjustments.spread_adjustment import SpreadAdjustment
from src.core.black_scholes import BlackScholesCalculator, calculate_time_to_expiry
from src.core.fair_value_engine import EnhancedFairValueEngine
from src.core.tuesday_decay_projector import TuesdayDecayProjector

PASS = 0
FAIL = 0


def check(name, condition, detail=""):
    global PASS, FAIL
    if condition:
        print(f"  [PASS] {name}")
        PASS += 1
    else:
        print(f"  [FAIL] {name} | {detail}")
        FAIL += 1


def section(title):
    print(f"\n{'=' * 55}")
    print(f"  {title}")
    print("=" * 55)


# ─────────────────────────────────────────────────────────────
# 1. Black-Scholes Calculator
# ─────────────────────────────────────────────────────────────
section("1. Black-Scholes Calculator")

bs = BlackScholesCalculator()

# Standard call price
r = bs.calculate_option_price(S=23300, K=23300, T=5 / 365, r=0.065, sigma=0.20, option_type="CE")
check("ATM Call price > 0", r["price"] > 0)
check("Call delta in (0, 1)", 0 < r["delta"] < 1)
check("Gamma > 0", r["gamma"] > 0)
check("Theta < 0 (time decay)", r["theta"] < 0)
check("Vega > 0", r["vega"] > 0)

# Standard put price
p = bs.calculate_option_price(S=23300, K=23300, T=5 / 365, r=0.065, sigma=0.20, option_type="PE")
check("ATM Put price > 0", p["price"] > 0)
check("Put delta in (-1, 0)", -1 < p["delta"] < 0)

# Put-call parity (approximate for very short DTE)
r_parity = bs.calculate_option_price(
    S=23300, K=23300, T=5 / 365, r=0.065, sigma=0.20, option_type="CE"
)
p_parity = bs.calculate_option_price(
    S=23300, K=23300, T=5 / 365, r=0.065, sigma=0.20, option_type="PE"
)
parity = abs(r_parity["price"] - p_parity["price"])
check("Put-call parity near 0 for ATM", parity < 300, f"diff={parity:.2f}")

# OTM option
otm = bs.calculate_option_price(S=23300, K=24000, T=5 / 365, r=0.065, sigma=0.20, option_type="CE")
check("Deep OTM call price < ATM call", otm["price"] < r["price"])
check("OTM call delta < ATM call delta", otm["delta"] < r["delta"])

# Expired option
exp = bs.calculate_option_price(S=23300, K=23200, T=0, r=0.065, sigma=0.20, option_type="PE")
check("Expired PE = max(0, K-S)", abs(exp["price"] - 0.0) < 0.01, f"price={exp['price']}")

# IV solver
iv_solved = bs.calculate_implied_volatility(
    market_price=150, S=23300, K=23300, T=5 / 365, r=0.065, option_type="CE", initial_guess=0.20
)
check("IV solver returns >0", iv_solved > 0)
check("IV solver in [0.01, 5.0]", 0.01 <= iv_solved <= 5.0, f"iv={iv_solved:.4f}")

# Time to expiry helper
t_future = calculate_time_to_expiry(datetime.now() + timedelta(days=3))
check("T > 0 for future expiry", t_future > 0)
t_past = calculate_time_to_expiry(datetime.now() - timedelta(hours=1))
check("T = 0 for past expiry", t_past == 0)


# ─────────────────────────────────────────────────────────────
# 2. Adjustment Modules
# ─────────────────────────────────────────────────────────────
section("2. Momentum Adjustment")
mom = MomentumAdjustment()

r_mom_strong = mom.calculate_adjustment(adx=45, option_type="PE", trend_direction="DOWN")
check(
    "ADX 45 + aligned PE = +8%",
    r_mom_strong["multiplier"] == 1.08,
    f"mult={r_mom_strong['multiplier']}",
)
check("Adjustment pct = 8.0", r_mom_strong["adjustment_pct"] == 8.0)

r_mom_conflict = mom.calculate_adjustment(adx=45, option_type="CE", trend_direction="DOWN")
check(
    "ADX 45 + CE + DOWN = penalty",
    r_mom_conflict["multiplier"] < 1.0,
    f"mult={r_mom_conflict['multiplier']}",
)

r_mom_ranging = mom.calculate_adjustment(adx=15, option_type="PE", trend_direction="NEUTRAL")
check("ADX 15 ranging = no adj", r_mom_ranging["multiplier"] == 1.0)
check("Classified as RANGING", r_mom_ranging["trend_classification"] == "RANGING")


section("3. OI Adjustment")
oi_adj = OIAdjustment()

r_oi_high = oi_adj.calculate_adjustment(
    strike_oi=60000, avg_oi_nearby=30000, oi_change_pct=5, option_type="PE"
)
check(
    "High OI ratio = compression", r_oi_high["multiplier"] < 1.0, f"mult={r_oi_high['multiplier']}"
)
check("Classified HIGH", r_oi_high["oi_classification"] == "HIGH")

r_oi_low = oi_adj.calculate_adjustment(
    strike_oi=8000, avg_oi_nearby=30000, oi_change_pct=0, option_type="PE"
)
check(
    "Low OI = illiquidity premium", r_oi_low["multiplier"] > 1.0, f"mult={r_oi_low['multiplier']}"
)

r_oi_vel = oi_adj.calculate_adjustment(
    strike_oi=30000, avg_oi_nearby=30000, oi_change_pct=15, option_type="PE"
)
check("Fast OI rise = small premium", r_oi_vel["multiplier"] > 1.0)


section("4. FII Adjustment")
fii = FIIAdjustment()

r_fii_bear = fii.calculate_adjustment(fii_futures_net=-850, option_type="PE")
check(
    "FII very strong SHORT + PE = premium",
    r_fii_bear["multiplier"] > 1.0,
    f"mult={r_fii_bear['multiplier']}",
)
check("FII bias = BEARISH", r_fii_bear["fii_bias"] == "BEARISH")
check("Strength = VERY_STRONG", r_fii_bear["strength"] == "VERY_STRONG")

r_fii_conflict = fii.calculate_adjustment(fii_futures_net=-850, option_type="CE")
check("FII SHORT + CE = penalty", r_fii_conflict["multiplier"] < 1.0)

r_fii_neutral = fii.calculate_adjustment(fii_futures_net=50, option_type="PE")
check("FII near zero = neutral", r_fii_neutral["multiplier"] == 1.0)


section("5. IV Skew Adjustment")
iv_sk = IVSkewAdjustment()

r_rich = iv_sk.calculate_adjustment(
    current_iv=26, historical_iv_avg=20, strike=23000, spot=23300, option_type="PE"
)
check("Rich IV = discount", r_rich["multiplier"] < 1.0, f"mult={r_rich['multiplier']}")
check("Classified RICH/VERY_RICH", r_rich["iv_classification"] in ("RICH", "VERY_RICH"))

r_cheap = iv_sk.calculate_adjustment(
    current_iv=15, historical_iv_avg=20, strike=23300, spot=23300, option_type="CE"
)
check("Cheap IV = premium", r_cheap["multiplier"] > 1.0)

r_otm_skew = iv_sk.calculate_adjustment(
    current_iv=20, historical_iv_avg=20, strike=23600, spot=23300, option_type="PE"
)
check(
    "OTM PE skew = premium",
    r_otm_skew["multiplier"] > 1.0,
    f"mult={r_otm_skew['multiplier']}, moneyness={r_otm_skew['moneyness']}",
)


section("6. Spread Adjustment")
sp = SpreadAdjustment()

r_sp_wide = sp.calculate_adjustment(bid=80, ask=90, ltp=85)
check("Wide spread = premium", r_sp_wide["multiplier"] > 1.0, f"spread={r_sp_wide['spread_pct']}%")
check("Classified WIDE/VERY_WIDE", r_sp_wide["spread_classification"] in ("WIDE", "VERY_WIDE"))
check("Recommended entry between bid/ask", 80 <= r_sp_wide["recommended_entry"] <= 90)

r_sp_tight = sp.calculate_adjustment(bid=84.5, ask=85.5, ltp=85)
check("Tight spread = no premium", r_sp_tight["multiplier"] == 1.0)


section("7. OrderFlow Adjustment")
of = OrderFlowAdjustment()

strong_buy_depth = {
    "buy": [{"price": 85, "quantity": 500, "orders": 10}] * 5,
    "sell": [{"price": 86, "quantity": 100, "orders": 2}] * 5,
}
r_of_buy = of.calculate_adjustment(strong_buy_depth)
check(
    "Strong buy imbalance = premium", r_of_buy["multiplier"] > 1.0, f"mult={r_of_buy['multiplier']}"
)
check("Imbalance > 25%", r_of_buy["imbalance_pct"] > 25)

empty_depth = {"buy": [], "sell": []}
r_of_empty = of.calculate_adjustment(empty_depth)
check("Empty depth = neutral + NO_DATA", r_of_empty["multiplier"] == 1.0)
check("Classification = NO_DATA", r_of_empty["classification"] == "NO_DATA")


# ─────────────────────────────────────────────────────────────
# 3. Full Fair Value Engine Integration Test
# ─────────────────────────────────────────────────────────────
section("8. Full Fair Value Engine — Integration")
engine = EnhancedFairValueEngine()

expiry_future = datetime.now() + timedelta(days=4)
expiry_future = expiry_future.replace(hour=15, minute=30, second=0, microsecond=0)

result = engine.calculate_fair_value(
    strike=23300,
    option_type="PE",
    expiry_datetime=expiry_future,
    futures_price=23250,
    spot_price=23250,
    current_iv=22.5,
    bid=82.0,
    ask=86.0,
    ltp=84.0,
    strike_oi=45000,
    oi_change_pct=10.0,
    risk_free_rate=0.065,
    historical_iv_avg=20.0,
    avg_oi_nearby=32000,
    adx=44,
    trend_direction="DOWN",
    fii_futures_net=-820,
)

check("Returns fair_value > 0", result["fair_value"] > 0, f"fv={result['fair_value']}")
check("Verdict is valid", result["verdict"] in ("UNDERPRICED", "OVERPRICED", "FAIRLY_PRICED"))
check("Breakdown has 6 steps", len(result["breakdown"]) >= 6)
check("Greeks: delta key exists", "delta" in result["greeks"])
check("Greeks: theta < 0", result["greeks"]["theta"] < 0)
check("Confidence 0-100", 0 <= result["confidence_score"] <= 100)
check("Recommended entry > 0", result["recommended_entry"] > 0)
check("Time to expiry > 0", result["time_to_expiry_days"] > 0)
check("Timestamp key exists", "timestamp" in result)

# With depth data
depth_data = {
    "buy": [{"price": 84, "quantity": 200, "orders": 5}] * 5,
    "sell": [{"price": 85, "quantity": 300, "orders": 7}] * 5,
}
r_with_depth = engine.calculate_fair_value(
    strike=23300,
    option_type="PE",
    expiry_datetime=expiry_future,
    futures_price=23250,
    spot_price=23250,
    current_iv=22.5,
    bid=82,
    ask=86,
    ltp=84,
    strike_oi=45000,
    oi_change_pct=0,
    risk_free_rate=0.065,
    historical_iv_avg=20.0,
    avg_oi_nearby=32000,
    adx=30,
    trend_direction="NEUTRAL",
    fii_futures_net=0,
    depth_data=depth_data,
)
check(
    "With depth: adjustments has orderflow key",
    r_with_depth["adjustments"].get("orderflow") is not None,
)

# Expired option
expired_dt = datetime.now() - timedelta(hours=1)
r_exp = engine.calculate_fair_value(
    strike=23300,
    option_type="PE",
    expiry_datetime=expired_dt,
    futures_price=23250,
    spot_price=23250,
    current_iv=22.5,
    bid=0,
    ask=0,
    ltp=50,
    strike_oi=0,
    oi_change_pct=0,
    risk_free_rate=0.065,
    historical_iv_avg=20.0,
    avg_oi_nearby=1,
    adx=25,
    trend_direction="DOWN",
    fii_futures_net=0,
)
check("Expired option: verdict = EXPIRED", r_exp["verdict"] == "EXPIRED")
check("Expired: confidence = 0", r_exp["confidence_score"] == 0)


# ─────────────────────────────────────────────────────────────
# 4. Tuesday Decay Projector
# ─────────────────────────────────────────────────────────────
section("9. Tuesday Decay Projector")
proj = TuesdayDecayProjector()

strikes_data = [
    {
        "strike": 23300,
        "option_type": "PE",
        "ltp": 85,
        "iv": 22,
        "theta": -2.5,
        "oi": 40000,
        "volume": 12000,
    },
    {
        "strike": 23500,
        "option_type": "PE",
        "ltp": 40,
        "iv": 22,
        "theta": -1.5,
        "oi": 25000,
        "volume": 7000,
    },
    {
        "strike": 23000,
        "option_type": "PE",
        "ltp": 180,
        "iv": 22,
        "theta": -3.0,
        "oi": 55000,
        "volume": 16000,
    },
    {
        "strike": 23300,
        "option_type": "CE",
        "ltp": 80,
        "iv": 20,
        "theta": -2.0,
        "oi": 35000,
        "volume": 9000,
    },
    {
        "strike": 22800,
        "option_type": "PE",
        "ltp": 30,
        "iv": 22,
        "theta": -1.2,
        "oi": 20000,
        "volume": 5000,
    },
]

preds = proj.project_all_strikes(
    current_datetime=datetime.now(),
    expiry_date=(datetime.now() + timedelta(days=2)).strftime("%Y-%m-%d"),
    strikes_data=strikes_data,
    current_spot=23250,
    expected_spot_tuesday=23100,
    vix=22.5,
)
check("Projections returned", len(preds) == len(strikes_data))
check("All have decay_pct", all("decay_pct" in p for p in preds))
check("All have selling_score 0-100", all(0 <= p["selling_score"] <= 100 for p in preds))
check(
    "All have recommendations",
    all(
        p["recommendation"] in ("EXCELLENT_SELL", "GOOD_SELL", "MODERATE_SELL", "RISKY", "AVOID")
        for p in preds
    ),
)
check("Sorted by decay desc", preds[0]["decay_pct"] >= preds[-1]["decay_pct"])
check("Prob ITM in range 0-100", all(0 <= p["prob_itm"] <= 100 for p in preds))

# UI display
ui_text = proj.generate_ui_display(preds, top_n=3)
check("UI table generated (non-empty)", len(ui_text) > 100)
check("UI table has strike info", any(str(p["strike"]) in ui_text for p in preds))

# Empty input
preds_empty = proj.project_all_strikes(
    current_datetime=datetime.now(),
    expiry_date=(datetime.now() - timedelta(days=1)).strftime("%Y-%m-%d"),
    strikes_data=strikes_data,
    current_spot=23250,
    expected_spot_tuesday=23100,
    vix=22.5,
)
check("Past expiry returns empty list", len(preds_empty) == 0)


# ─────────────────────────────────────────────────────────────
# 5. Stress / Edge Cases
# ─────────────────────────────────────────────────────────────
section("10. Stress & Edge Cases")

# Very short DTE (1 hour to expiry)
short_exp = datetime.now() + timedelta(hours=1)
r_short = engine.calculate_fair_value(
    strike=23300,
    option_type="PE",
    expiry_datetime=short_exp,
    futures_price=23250,
    spot_price=23250,
    current_iv=30,
    bid=2,
    ask=4,
    ltp=3,
    strike_oi=5000,
    oi_change_pct=50,
    risk_free_rate=0.065,
    historical_iv_avg=20,
    avg_oi_nearby=10000,
    adx=50,
    trend_direction="DOWN",
    fii_futures_net=-1200,
)
check(
    "1hr expiry: valid verdict",
    r_short["verdict"] in ("UNDERPRICED", "OVERPRICED", "FAIRLY_PRICED"),
)
check("1hr expiry: price > 0", r_short["fair_value"] > 0)

# Very high IV (VIX spike scenario)
r_high_iv = engine.calculate_fair_value(
    strike=23300,
    option_type="PE",
    expiry_datetime=expiry_future,
    futures_price=23250,
    spot_price=23250,
    current_iv=80,
    bid=300,
    ask=320,
    ltp=310,
    strike_oi=30000,
    oi_change_pct=0,
    risk_free_rate=0.065,
    historical_iv_avg=20,
    avg_oi_nearby=20000,
    adx=30,
    trend_direction="DOWN",
    fii_futures_net=-500,
)
check("High IV panic scenario: no crash", "fair_value" in r_high_iv)
check(
    "High IV: IV skew adj = rich discount",
    r_high_iv["adjustments"]["iv_skew"]["iv_classification"] in ("RICH", "VERY_RICH"),
)

# FII multiplier clamped at 0.85 min
r_clamp = engine.calculate_fair_value(
    strike=23300,
    option_type="CE",
    expiry_datetime=expiry_future,
    futures_price=23250,
    spot_price=23250,
    current_iv=22,
    bid=80,
    ask=84,
    ltp=82,
    strike_oi=30000,
    oi_change_pct=0,
    risk_free_rate=0.065,
    historical_iv_avg=22,
    avg_oi_nearby=30000,
    adx=25,
    trend_direction="NEUTRAL",
    fii_futures_net=-5000,
)
check("FII clamp: multiplier >= 0.85", r_clamp["adjustments"]["fii"]["multiplier"] >= 0.85)


# ─────────────────────────────────────────────────────────────
# Summary
# ─────────────────────────────────────────────────────────────
print(f"\n{'=' * 55}")
print(f"  RESULTS: {PASS} PASSED | {FAIL} FAILED")
print(f"{'=' * 55}")
if FAIL == 0:
    print("  [SUCCESS] ALL TESTS PASSED")
else:
    print(f"  [WARNING] {FAIL} TEST(S) FAILED — Review above")
    sys.exit(1)
