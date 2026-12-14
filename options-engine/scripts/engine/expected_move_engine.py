"""
Expected Move — ATM straddle-derived 1SD/2SD/3SD price range.

Standard practitioner formula: Expected Move = ATM Straddle Price * 0.85.
The 0.85 factor accounts for the straddle overpricing pure statistical
expected move (extrinsic value bleed / skew). 2SD/3SD scale by sqrt(N).
"""

import math


def find_atm_straddle(chain: list[dict], spot: float) -> dict:
    if spot <= 0 or not chain:
        return {"atm_strike": None, "call_price": 0.0, "put_price": 0.0, "straddle_price": 0.0}
    strikes = sorted({int(float(o.get("strikePrice", 0))) for o in chain if float(o.get("strikePrice", 0)) > 0})
    if not strikes:
        return {"atm_strike": None, "call_price": 0.0, "put_price": 0.0, "straddle_price": 0.0}
    atm_strike = min(strikes, key=lambda s: abs(s - spot))
    call_price = 0.0
    put_price = 0.0
    for opt in chain:
        if int(float(opt.get("strikePrice", 0))) != atm_strike:
            continue
        ltp = float(opt.get("ltp", 0) or 0)
        if opt.get("optionType") == "CE":
            call_price = ltp
        elif opt.get("optionType") == "PE":
            put_price = ltp
    return {"atm_strike": atm_strike, "call_price": call_price, "put_price": put_price, "straddle_price": round(call_price + put_price, 2)}


def compute_expected_move(chain: list[dict], spot: float, expiry_date: str, straddle_factor: float = 0.85) -> dict:
    atm = find_atm_straddle(chain, spot)
    move_1sd = round(atm["straddle_price"] * straddle_factor, 2)
    move_2sd = round(move_1sd * math.sqrt(2), 2)
    move_3sd = round(move_1sd * math.sqrt(3), 2)
    return {
        "expiry_date": expiry_date,
        "spot": round(spot, 2),
        "atm_strike": atm["atm_strike"],
        "atm_straddle_price": atm["straddle_price"],
        "move_1sd": move_1sd, "move_2sd": move_2sd, "move_3sd": move_3sd,
        "upper_1sd": round(spot + move_1sd, 2), "lower_1sd": round(spot - move_1sd, 2),
        "upper_2sd": round(spot + move_2sd, 2), "lower_2sd": round(spot - move_2sd, 2),
        "upper_3sd": round(spot + move_3sd, 2), "lower_3sd": round(spot - move_3sd, 2),
    }
