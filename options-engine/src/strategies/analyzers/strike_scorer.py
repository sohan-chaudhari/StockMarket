def compute_theta_sell_strikes(theta_score, theta_result, regime, option_chain, oi_data, spread_selector, atr=0):
    """
    Determine which strike/type pairs would be SOLD if a theta spread fires.
    Returns set of (strikePrice_int, optionType) pairs.
    """
    theta_sell_strikes: set = set()

    if theta_score > 30 and theta_result.get("recommendation"):
        _rec = theta_result["recommendation"]
        if "STRANGLE" in _rec or "SPREAD" in _rec:
            _spread = None
            if "STRANGLE" in _rec:
                _spread = (
                    spread_selector.select_strangle(
                        option_chain,
                        oi_data.get("call_wall", 0),
                        oi_data.get("put_wall", 0),
                        atr=atr,
                    )
                    if option_chain
                    else None
                )
            elif "SPREAD" in _rec:
                _tt = "BULL_PUT" if "BULLISH" in regime else "BEAR_CALL"
                _wall = (
                    oi_data.get("put_wall", 0)
                    if _tt == "BULL_PUT"
                    else oi_data.get("call_wall", 0)
                )
                _spread = (
                    spread_selector.select_credit_spread(
                        option_chain, _tt, _wall, atr=atr
                    )
                    if option_chain
                    else None
                )
            if _spread:
                if "call_leg" in _spread:
                    theta_sell_strikes.add(
                        (int(float(_spread["call_leg"]["strikePrice"])), "CE")
                    )
                if "put_leg" in _spread:
                    theta_sell_strikes.add(
                        (int(float(_spread["put_leg"]["strikePrice"])), "PE")
                    )
                if "sell_leg" in _spread:
                    theta_sell_strikes.add(
                        (
                            int(float(_spread["sell_leg"]["strikePrice"])),
                            _spread["sell_leg"].get("optionType", ""),
                        )
                    )

    return theta_sell_strikes
