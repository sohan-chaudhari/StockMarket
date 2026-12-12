"""
Liquidity Heatmap — full-chain bid/ask spread + volume/OI depth scoring.

Extends flow_engine.filter_micro_atm (which only covers ATM +-2%) to every
strike in the chain, for a heatmap visualization rather than a trade-form
strike picker.
"""


def _liquidity_score(spread_pct: float, volume: int, oi: int) -> float:
    """0-100 composite score: tighter spread + more volume/OI = more liquid."""
    if spread_pct >= 999:
        return 0.0
    spread_score = max(0.0, 100 - spread_pct * 1000)  # 0% spread -> 100, 10% spread -> 0
    volume_score = min(100.0, (volume / 500) * 100) if volume > 0 else 0.0
    oi_score = min(100.0, (oi / 50000) * 100) if oi > 0 else 0.0
    return round(spread_score * 0.5 + volume_score * 0.3 + oi_score * 0.2, 2)


def compute_liquidity_heatmap(chain: list[dict], spot: float) -> dict:
    rows = []
    for opt in chain:
        strike = int(float(opt.get("strikePrice", 0)))
        if strike <= 0:
            continue
        opt_type = opt.get("optionType", "")
        bid = float(opt.get("bid", 0) or 0)
        ask = float(opt.get("ask", 0) or 0)
        mid = (ask + bid) / 2
        spread_pct = (ask - bid) / mid if mid > 0 else 999
        volume = int(float(opt.get("volume", 0) or 0))
        oi = int(float(opt.get("oi", 0) or 0))
        score = _liquidity_score(spread_pct, volume, oi)
        tier = "HIGH" if score >= 70 else "MEDIUM" if score >= 35 else "LOW"
        rows.append({
            "strike": strike, "option_type": opt_type,
            "bid": bid, "ask": ask,
            "spread_pct": round(spread_pct, 4) if spread_pct < 999 else None,
            "volume": volume, "oi": oi,
            "liquidity_score": score, "liquidity_tier": tier,
            "distance_pct": round(abs(strike - spot) / max(spot, 1), 4) if spot > 0 else None,
        })
    rows.sort(key=lambda r: (r["distance_pct"] if r["distance_pct"] is not None else 999))
    return {"spot": round(spot, 2), "strikes": rows}
