"""
Strategy Wizard — takes a plain-English market view (bullish/bearish/neutral/
expect-big-move/expect-range-bound) and returns ranked, real-numbers strategy
recommendations drawn from the existing 20 strategy templates.

This module does no payoff/margin/Greeks math of its own — it filters
templates by category and delegates to strategy_engine.materialize_template
(resolve abstract strike offsets against a live chain) and
strategy_engine.analyze_strategy (full payoff/Greeks/POP analysis), both of
which already exist and are already tested.
"""

from scripts.engine.strategy_engine import analyze_strategy, materialize_template

VALID_CATEGORIES = {"BULLISH", "BEARISH", "NEUTRAL", "HIGH_IV", "LOW_IV"}


def recommend_strategies(
    market_view: str,
    templates: list[dict],
    chain: list[dict],
    spot: float,
    dte: int,
    symbol: str = "NIFTY",
    avg_iv: float = 15.0,
    top_n: int = 5,
    iv_rank: float | None = None,
) -> list[dict]:
    """Rank candidate strategy templates for a given market view using real
    materialized legs and analysis, returning the top `top_n` by probability
    of profit (descending), with IV-regime fit (score_template_iv_fit) as a
    secondary tiebreaker when iv_rank is supplied — POP stays primary since
    it's the validated, real-data-backed metric."""
    normalized_view = str(market_view or "").strip().upper()
    if normalized_view not in VALID_CATEGORIES:
        normalized_view = "NEUTRAL"

    candidates = [t for t in templates if str(t.get("category", "")).upper() == normalized_view]
    if not candidates:
        candidates = list(templates)

    recommendations = []
    for template in candidates:
        try:
            concrete_legs = materialize_template(template["legs"], chain, spot)
            if not concrete_legs:
                continue
            analysis = analyze_strategy(concrete_legs, spot, dte, symbol, avg_iv)
            recommendations.append({
                "template_name": template["name"],
                "category": template["category"],
                "description": template.get("description", ""),
                "max_profit": analysis["max_profit"],
                "max_profit_unlimited": analysis["max_profit_unlimited"],
                "max_loss": analysis["max_loss"],
                "max_loss_unlimited": analysis["max_loss_unlimited"],
                "probability_of_profit": analysis["probability_of_profit"],
                "net_premium": analysis["net_premium"],
                "breakevens": analysis["breakevens"],
                "legs": concrete_legs,
                "iv_fit_score": score_template_iv_fit(template, iv_rank),
            })
        except Exception:
            # A single bad/unmaterializable template must not take down the
            # whole recommendation list — skip it and keep going.
            continue

    recommendations.sort(key=lambda r: (r["probability_of_profit"], r["iv_fit_score"]), reverse=True)
    return recommendations[:top_n]


def score_template_iv_fit(template: dict, iv_rank: float | None) -> float:
    """Heuristic (not currently wired into recommend_strategies's primary
    sort — POP ranking is primary): how well a template's net long/short leg
    structure fits the current IV regime.

    net_buy_minus_sell = sum(quantity_ratio for BUY legs) - sum(quantity_ratio for SELL legs)

    High IV (iv_rank >= 66): options are expensive, premium-selling
    structures (net-short) are favored -> score = -(net_buy_minus_sell), so
    a more net-short template (more negative net) yields a higher (more
    positive) score.

    Low IV (iv_rank <= 33): options are cheap, premium-buying structures
    (net-long) are favored -> score = net_buy_minus_sell directly, so a more
    net-long template yields a higher score.

    Mid-range IV (33 < iv_rank < 66) or iv_rank is None: no opinion, 0.0.
    """
    if iv_rank is None:
        return 0.0

    net_buy_minus_sell = 0.0
    for leg in template.get("legs", []):
        weight = float(leg.get("quantity_ratio", 1))
        if leg.get("side") == "BUY":
            net_buy_minus_sell += weight
        elif leg.get("side") == "SELL":
            net_buy_minus_sell -= weight

    if iv_rank >= 66:
        return -net_buy_minus_sell
    if iv_rank <= 33:
        return net_buy_minus_sell
    return 0.0
