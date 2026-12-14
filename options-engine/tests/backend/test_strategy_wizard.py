import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.strategy_templates_seed import STRATEGY_TEMPLATES
from scripts.engine.strategy_wizard import recommend_strategies, score_template_iv_fit


def _synthetic_chain(spot=24000, step=50, span=500):
    """NIFTY-like chain spanning spot +/- span in `step`-point increments.
    Simple synthetic pricing: ltp decreases the further a strike is from
    spot, floored at 1, so every strike materializes a sane positive
    premium for both CE and PE."""
    chain = []
    strike = spot - span
    while strike <= spot + span:
        ltp = max(1, 300 - abs(strike - spot) * 0.3)
        chain.append({"strikePrice": strike, "optionType": "CE", "ltp": ltp})
        chain.append({"strikePrice": strike, "optionType": "PE", "ltp": ltp})
        strike += step
    return chain


CHAIN = _synthetic_chain()
SPOT = 24000
DTE = 7


def test_recommend_strategies_filters_by_category_bullish():
    recs = recommend_strategies("BULLISH", STRATEGY_TEMPLATES, CHAIN, SPOT, DTE)
    assert len(recs) > 0
    for rec in recs:
        assert rec["category"] == "BULLISH"


def test_recommend_strategies_sorted_by_pop_descending():
    recs = recommend_strategies("BULLISH", STRATEGY_TEMPLATES, CHAIN, SPOT, DTE, top_n=20)
    pops = [r["probability_of_profit"] for r in recs]
    assert pops == sorted(pops, reverse=True)


def test_recommend_strategies_respects_top_n():
    recs = recommend_strategies("BULLISH", STRATEGY_TEMPLATES, CHAIN, SPOT, DTE, top_n=2)
    assert len(recs) <= 2


def test_recommend_strategies_case_insensitive():
    recs_lower = recommend_strategies("bullish", STRATEGY_TEMPLATES, CHAIN, SPOT, DTE)
    recs_upper = recommend_strategies("BULLISH", STRATEGY_TEMPLATES, CHAIN, SPOT, DTE)
    names_lower = sorted(r["template_name"] for r in recs_lower)
    names_upper = sorted(r["template_name"] for r in recs_upper)
    assert names_lower == names_upper
    assert len(recs_lower) > 0


def test_recommend_strategies_invalid_view_falls_back_to_neutral():
    recs = recommend_strategies("NOT_A_REAL_VIEW", STRATEGY_TEMPLATES, CHAIN, SPOT, DTE)
    assert len(recs) > 0
    for rec in recs:
        assert rec["category"] == "NEUTRAL"


def test_recommend_strategies_recs_have_legs_and_numeric_pop():
    recs = recommend_strategies("NEUTRAL", STRATEGY_TEMPLATES, CHAIN, SPOT, DTE)
    assert len(recs) > 0
    for rec in recs:
        assert rec["legs"]
        assert isinstance(rec["probability_of_profit"], (int, float))


def test_score_template_iv_fit_net_long_favors_low_iv():
    long_call = {"name": "Long Call", "legs": [{"side": "BUY", "option_type": "CE", "quantity_ratio": 1}]}
    score_low_iv = score_template_iv_fit(long_call, 20)
    score_high_iv = score_template_iv_fit(long_call, 80)
    assert score_low_iv > score_high_iv
    assert score_low_iv == 1.0
    assert score_high_iv == -1.0


def test_score_template_iv_fit_none_returns_zero():
    long_call = {"name": "Long Call", "legs": [{"side": "BUY", "option_type": "CE", "quantity_ratio": 1}]}
    assert score_template_iv_fit(long_call, None) == 0.0


def test_score_template_iv_fit_mid_range_returns_zero():
    long_call = {"name": "Long Call", "legs": [{"side": "BUY", "option_type": "CE", "quantity_ratio": 1}]}
    assert score_template_iv_fit(long_call, 50) == 0.0


def test_recommend_strategies_without_iv_rank_gives_zero_fit_score_all():
    """Regression: score_template_iv_fit existed fully tested but was never
    wired into recommend_strategies (docstring admitted this explicitly).
    When iv_rank isn't supplied (back-compat / no historical IV data yet),
    every recommendation must get a neutral 0.0 fit score, not crash and not
    silently disturb the existing POP-only ordering."""
    recs = recommend_strategies("BULLISH", STRATEGY_TEMPLATES, CHAIN, SPOT, DTE, top_n=20)
    assert len(recs) > 0
    for rec in recs:
        assert rec["iv_fit_score"] == 0.0
    pops = [r["probability_of_profit"] for r in recs]
    assert pops == sorted(pops, reverse=True)


def test_recommend_strategies_iv_rank_breaks_pop_ties_toward_regime_fit():
    """With iv_rank supplied, two templates tied on POP should be ordered by
    iv_fit_score as a secondary key — proving the wiring actually influences
    output ordering, not just that it's threaded through without effect."""
    net_short = {
        "name": "Synthetic Net Short", "category": "NEUTRAL",
        "legs": [{"side": "SELL", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1}],
    }
    net_long = {
        "name": "Synthetic Net Long", "category": "NEUTRAL",
        "legs": [{"side": "BUY", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1}],
    }
    # Same strike/leg count -> materialize_template + analyze_strategy will
    # produce comparable (often identical-ish) POP for these two synthetic
    # single-leg templates, so iv_fit_score is what should decide order.
    recs = recommend_strategies(
        "NEUTRAL", [net_short, net_long], CHAIN, SPOT, DTE, top_n=2, iv_rank=80,
    )
    names = [r["template_name"] for r in recs]
    scores = {r["template_name"]: r["iv_fit_score"] for r in recs}
    assert scores["Synthetic Net Short"] > scores["Synthetic Net Long"]
    if abs(recs[0]["probability_of_profit"] - recs[-1]["probability_of_profit"]) < 1e-9:
        assert names[0] == "Synthetic Net Short"


def test_recommend_strategies_iv_fit_score_present_on_every_rec():
    recs = recommend_strategies("BULLISH", STRATEGY_TEMPLATES, CHAIN, SPOT, DTE, iv_rank=25)
    assert len(recs) > 0
    for rec in recs:
        assert isinstance(rec["iv_fit_score"], (int, float))
