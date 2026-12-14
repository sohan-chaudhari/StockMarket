"""
Watchlist engine — validation + live enrichment for user-defined watchlists
(Sensibull feature-parity Section 15).

A watchlist item is either:
  - an index-level entry (symbol only, e.g. "NIFTY"), or
  - a specific option contract (symbol + strike + option_type [+ expiry_date])

Explicitly out of scope: real-time TradingView chart embeds (third-party paid
widget) and one-click trade execution from a watchlist item (execution is a
separate concern). This module only validates items and enriches them with
live LTP/OI/change data already sitting in the option chain cache — no I/O,
no broker calls, no persistence (that's db_manager.py's job).
"""

SUPPORTED_SYMBOLS = {"NIFTY", "BANKNIFTY", "FINNIFTY"}

STRIKE_STEP = {"NIFTY": 50, "BANKNIFTY": 100, "FINNIFTY": 50}

VALID_OPTION_TYPES = {"CE", "PE"}


def validate_watchlist_item(symbol: str, strike: int | None, option_type: str | None, expiry_date) -> tuple[bool, str]:
    """Validate a watchlist item before it's persisted.

    Two valid shapes:
      1. Index-level: symbol in SUPPORTED_SYMBOLS, strike/option_type both None.
      2. Option contract: symbol in SUPPORTED_SYMBOLS, strike a positive
         multiple of the symbol's standard strike step, option_type is
         "CE" or "PE". strike and option_type must both be present or
         both be absent.

    Returns (True, "") if valid, (False, "<reason>") otherwise.
    """
    if not symbol or not isinstance(symbol, str):
        return False, "symbol is required"

    symbol = symbol.upper()
    if symbol not in SUPPORTED_SYMBOLS:
        return False, f"symbol must be one of {sorted(SUPPORTED_SYMBOLS)}"

    has_strike = strike is not None
    has_option_type = option_type is not None and option_type != ""

    if has_strike != has_option_type:
        return False, "strike and option_type must both be provided or both be omitted"

    if not has_strike:
        # Index-level item — nothing further to validate.
        return True, ""

    # Option contract path.
    try:
        strike_val = int(strike)
    except (TypeError, ValueError):
        return False, "strike must be an integer"

    if strike_val <= 0:
        return False, "strike must be a positive number"

    step = STRIKE_STEP[symbol]
    if strike_val % step != 0:
        return False, f"strike must be a multiple of {step} for {symbol}"

    if option_type not in VALID_OPTION_TYPES:
        return False, "option_type must be 'CE' or 'PE'"

    return True, ""


def _matches(opt: dict, strike: int, option_type: str) -> bool:
    try:
        opt_strike = int(float(opt.get("strikePrice", 0)))
    except (TypeError, ValueError):
        return False
    return opt_strike == strike and opt.get("optionType") == option_type


def enrich_watchlist_items(items: list[dict], greeks_chain: list[dict], spot: float) -> list[dict]:
    """Attach live LTP/OI/change data to a list of watchlist items.

    Pure function — no I/O. `items` are dicts as returned by
    db_manager.list_watchlists()'s "items" array (id, symbol, strike,
    option_type, expiry_date, label, added_at). `greeks_chain` is the
    live per-symbol option chain (list of dicts with strikePrice,
    optionType, ltp, oi, oi_change, impliedVolatility). `spot` is the
    live index spot price for the symbol these items belong to.

    Index-level items (no strike) get {"ltp": spot, "kind": "INDEX"}.
    Option items get a match lookup against greeks_chain by
    (strikePrice, optionType); on no match, {"kind": "OPTION",
    "found": False} is attached instead of raising.
    """
    enriched = []
    greeks_chain = greeks_chain or []

    for item in items:
        out = dict(item)
        strike = item.get("strike")
        option_type = item.get("option_type")

        if strike is None:
            out["ltp"] = spot
            out["kind"] = "INDEX"
            enriched.append(out)
            continue

        try:
            strike_val = int(float(strike))
        except (TypeError, ValueError):
            out["kind"] = "OPTION"
            out["found"] = False
            enriched.append(out)
            continue

        match = None
        for opt in greeks_chain:
            if _matches(opt, strike_val, option_type):
                match = opt
                break

        if match is None:
            out["kind"] = "OPTION"
            out["found"] = False
        else:
            out["kind"] = "OPTION"
            out["found"] = True
            out["ltp"] = match.get("ltp")
            out["oi"] = match.get("oi")
            out["oi_change"] = match.get("oi_change")
            out["iv"] = match.get("impliedVolatility")

        enriched.append(out)

    return enriched
