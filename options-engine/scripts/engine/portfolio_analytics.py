"""
Portfolio-level analytics over a user's open paper-trading positions
(Sensibull feature-parity Section 8 "Portfolio-level Greeks", Section 9
"Import Order Book into Draft").

This paper trading system only ever opens LONG positions (buy CE/PE — see
routes_paper_trading.py's _row_to_position, there is no SELL/short order
path), so every position contributes its raw per-unit Greeks scaled by
lot_value with a positive sign; there is no short-side sign flip to handle.

Pure functions only — no I/O. Callers fetch positions (from paper_orders)
and the live chain (from cache) and pass them in.
"""

GREEK_FIELDS = ("delta", "gamma", "theta", "vega")


def _find_option(chain: list[dict], strike: int, option_type: str) -> dict | None:
    for opt in chain:
        try:
            opt_strike = int(float(opt.get("strikePrice", 0)))
        except (TypeError, ValueError):
            continue
        if opt_strike == strike and opt.get("optionType") == option_type:
            return opt
    return None


def compute_portfolio_greeks(positions: list[dict], chains_by_symbol: dict[str, list[dict]]) -> dict:
    """positions: list of {"symbol", "strike", "option_type", "lots", "lot_size", "id"?}
    (as read from open paper_orders — always LONG, so no side field needed).
    chains_by_symbol: {"NIFTY": greeks_chain, ...} — live chain per symbol
    referenced by at least one position; symbols not present are skipped
    (position just doesn't contribute, rather than raising).

    Returns:
        {
            "aggregate": {"delta": float, "gamma": float, "theta": float, "vega": float},
            "positions": [ {..original fields, "delta":, "gamma":, "theta":, "vega":, "found": bool}, ... ],
        }
    """
    aggregate = {g: 0.0 for g in GREEK_FIELDS}
    enriched_positions = []

    for pos in positions:
        symbol = pos.get("symbol")
        chain = chains_by_symbol.get(symbol) or []
        try:
            strike = int(float(pos.get("strike", 0)))
        except (TypeError, ValueError):
            strike = 0
        option_type = pos.get("option_type")
        lot_value = float(pos.get("lots", 0) or 0) * float(pos.get("lot_size", 0) or 0)

        opt = _find_option(chain, strike, option_type) if chain else None
        out = dict(pos)
        if opt is None:
            out["found"] = False
            for g in GREEK_FIELDS:
                out[g] = None
            enriched_positions.append(out)
            continue

        out["found"] = True
        for g in GREEK_FIELDS:
            per_unit = float(opt.get(g, 0) or 0)
            contribution = per_unit * lot_value
            out[g] = round(contribution, 4)
            aggregate[g] += contribution

        enriched_positions.append(out)

    return {
        "aggregate": {g: round(v, 4) for g, v in aggregate.items()},
        "positions": enriched_positions,
    }


def positions_to_strategy_legs(positions: list[dict]) -> list[dict]:
    """Convert open paper_orders rows (already read via _row_to_position, or
    the raw DB rows — both carry strike/option_type/lots/fill_price) into
    strategy_engine-shaped legs: {"side": "BUY", "option_type", "strike",
    "quantity", "premium"}. All paper positions are LONG, so side is always
    "BUY" — the entry fill_price becomes the leg's premium (its cost basis),
    used as-is by analyze_strategy for payoff/greeks/margin recomputation."""
    legs = []
    for pos in positions:
        try:
            strike = int(float(pos.get("strike", pos.get("strikeprice", 0))))
        except (TypeError, ValueError):
            continue
        option_type = pos.get("option_type", pos.get("optiontype"))
        if option_type not in ("CE", "PE") or strike <= 0:
            continue
        premium = float(pos.get("premium", pos.get("fill_price", pos.get("averageprice", 0))) or 0)
        quantity = int(pos.get("quantity", pos.get("lots", 1)) or 1)
        legs.append({"side": "BUY", "option_type": option_type, "strike": strike, "quantity": quantity, "premium": premium})
    return legs
