def calculate_regime_score(adx, regime, is_confirmed):
    """
    Calculate regime score (0-35) with trend exhaustion guards.
    Returns (regime_score, pros, cons).
    """
    pros = []
    cons = []
    regime_score = 0

    if "TRENDING" in regime:
        regime_score = min(35, max(0, (adx - 20) * 1.5))

        if adx > 50 and is_confirmed:
            regime_score *= 0.85
            cons.append(
                f"Momentum Exhaustion Detected: ADX ({adx:.1f}) — 15% regime reduction"
            )
        if adx > 60 and is_confirmed:
            regime_score = max(15, regime_score)
            cons.append(f"Parabolic Climax (ADX > {adx:.1f}) — regime floored at 15")

    if "TRENDING" in regime:
        pros.append(f"Elevated Momentum Regime: {regime} (ADX: {adx:.1f})")
    else:
        cons.append(f"No Trend: Market is {regime} (ADX: {adx:.1f})")

    return regime_score, pros, cons
