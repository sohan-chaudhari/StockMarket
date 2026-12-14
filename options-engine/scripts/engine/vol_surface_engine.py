"""
Vol Surface — strike x expiry x IV grid, plus ATM IV term structure.
"""

from scripts.engine.gex_engine import calc_days_to_expiry


def _opt_iv(opt: dict) -> float:
    # AngelOne's optionGreek response uses "impliedVolatility"; "iv" is not
    # a key it actually returns (see src/strategies/utils/option_lookup.py).
    return float(opt.get("impliedVolatility", opt.get("iv", 0)) or 0)


def compute_vol_surface(chains_by_expiry: dict[str, list[dict]], spot: float) -> dict:
    surface_points = []
    term_structure = []

    for expiry_str, chain in chains_by_expiry.items():
        if not chain:
            continue
        dte = calc_days_to_expiry(expiry_str)["dte"]

        atm_strike = None
        atm_iv = None
        if spot > 0:
            strikes = sorted({int(float(o.get("strikePrice", 0))) for o in chain if float(o.get("strikePrice", 0)) > 0})
            if strikes:
                atm_strike = min(strikes, key=lambda s: abs(s - spot))
                ivs_at_atm = [_opt_iv(o) for o in chain if int(float(o.get("strikePrice", 0))) == atm_strike]
                ivs_at_atm = [iv for iv in ivs_at_atm if iv > 0]
                if ivs_at_atm:
                    atm_iv = round(sum(ivs_at_atm) / len(ivs_at_atm), 2)

        for opt in chain:
            strike = int(float(opt.get("strikePrice", 0)))
            iv = _opt_iv(opt)
            if strike <= 0 or iv <= 0:
                continue
            surface_points.append({
                "expiry": expiry_str, "dte": dte, "strike": strike,
                "option_type": opt.get("optionType", ""), "iv": round(iv, 2),
            })

        if atm_iv is not None:
            term_structure.append({"expiry": expiry_str, "dte": dte, "atm_strike": atm_strike, "atm_iv": atm_iv})

    term_structure.sort(key=lambda t: t["dte"])
    return {"spot": round(spot, 2), "surface": surface_points, "term_structure": term_structure}
