import math
from typing import Any

WALL_PROXIMITY_BAND = 0.03
WALL_NEAREST_POINTS = 500
GLOBAL_WALL_TOP_N = 3
MICRO_ATM_BAND = 0.02
MICRO_ATM_COUNT = 5

def _opt_iv(opt: dict) -> float:
    # AngelOne's optionGreek response uses "impliedVolatility"; "iv" is not
    # a key it actually returns (see src/strategies/utils/option_lookup.py
    # for the same fallback convention used elsewhere in this codebase).
    return float(opt.get("impliedVolatility", opt.get("iv", 0)) or 0)

def calc_pcr(chain: list[dict]) -> dict:
    call_oi = sum(int(float(o.get("oi", 0) or 0)) for o in chain if o.get("optionType") == "CE")
    put_oi = sum(int(float(o.get("oi", 0) or 0)) for o in chain if o.get("optionType") == "PE")
    call_vol = sum(int(float(o.get("volume", 0) or 0)) for o in chain if o.get("optionType") == "CE")
    put_vol = sum(int(float(o.get("volume", 0) or 0)) for o in chain if o.get("optionType") == "PE")
    return {"pcr": round(put_oi / max(call_oi, 1), 4), "call_oi": call_oi, "put_oi": put_oi, "call_volume": call_vol, "put_volume": put_vol}

def calc_pcr_change(curr_pcr: float, prev_pcr: float | None) -> float | None:
    if prev_pcr is None or prev_pcr <= 0: return None
    return round(curr_pcr - prev_pcr, 4)

def calc_hhi_raw(chain: list[dict]) -> dict:
    strikes_oi = []
    total_oi = 0
    for opt in chain:
        oi = int(float(opt.get("oi", 0) or 0))
        if oi > 0: strikes_oi.append((int(float(opt.get("strikePrice", 0))), oi)); total_oi += oi
    if total_oi == 0: return {"hhi": 0.0, "top_strikes": [], "top_concentration": 0.0}
    hhi = sum((oi / total_oi) ** 2 for _, oi in strikes_oi)
    top5 = sorted(strikes_oi, key=lambda x: -x[1])[:5]
    top_conc = sum(oi for _, oi in top5) / total_oi
    return {"hhi": round(hhi, 6), "top_strikes": [s for s, _ in top5], "top_concentration": round(top_conc, 4)}

def calc_iv_skew(chain: list[dict], spot: float) -> dict:
    if spot <= 0 or not chain: return {"atm_iv": 0, "otm_put_iv": 0, "otm_call_iv": 0, "skew_pct": 0, "skew_type": "FLAT"}
    calls = [o for o in chain if o.get("optionType") == "CE"]
    puts = [o for o in chain if o.get("optionType") == "PE"]
    if not calls or not puts: return {"atm_iv": 0, "otm_put_iv": 0, "otm_call_iv": 0, "skew_pct": 0, "skew_type": "FLAT"}
    atm_c = min(calls, key=lambda o: abs(float(o.get("strikePrice", 0)) - spot))
    atm_p = min(puts, key=lambda o: abs(float(o.get("strikePrice", 0)) - spot))
    atm_iv = (_opt_iv(atm_c) + _opt_iv(atm_p)) / 2
    otm_ps = sorted([o for o in puts if float(o.get("strikePrice", 0)) < spot], key=lambda o: -float(o.get("strikePrice", 0)))
    otm_p_iv = _opt_iv(otm_ps[0]) if otm_ps else atm_iv
    otm_cs = sorted([o for o in calls if float(o.get("strikePrice", 0)) > spot], key=lambda o: float(o.get("strikePrice", 0)))
    otm_c_iv = _opt_iv(otm_cs[0]) if otm_cs else atm_iv
    skew_pct = round((otm_p_iv - atm_iv) / max(atm_iv, 0.01) * 100, 2) if atm_iv > 0.01 else 0
    skew_type = "STEEP" if skew_pct > 5 else "INVERTED" if skew_pct < -3 else "FLAT"
    # _opt_iv() already returns AngelOne's impliedVolatility as a percentage
    # (8.88 means 8.88%), not a 0-1 fraction — no further *100 scaling needed.
    return {"atm_iv": round(atm_iv, 2), "otm_put_iv": round(otm_p_iv, 2), "otm_call_iv": round(otm_c_iv, 2), "skew_pct": skew_pct, "skew_type": skew_type}

def find_walls_hybrid(chain: list[dict], spot: float, existing_walls: dict | None = None) -> dict:
    if spot <= 0 or not chain: return {"call_walls": [], "put_walls": [], "nearest_resistance": None, "nearest_support": None}
    sd = {}
    for opt in chain:
        s = int(float(opt.get("strikePrice", 0)))
        if s <= 0: continue
        if s not in sd: sd[s] = {"call_oi": 0, "put_oi": 0}
        oi = int(float(opt.get("oi", 0) or 0))
        if opt.get("optionType") == "CE": sd[s]["call_oi"] += oi
        else: sd[s]["put_oi"] += oi
    all_by_oi = sorted(sd.items(), key=lambda x: -(x[1]["call_oi"] + x[1]["put_oi"]))
    global_top = set(s for s, _ in all_by_oi[:GLOBAL_WALL_TOP_N])
    near_strikes = [s for s in sd if abs(s - spot) / max(spot, 1) <= WALL_PROXIMITY_BAND or abs(s - spot) <= WALL_NEAREST_POINTS]
    cw = []; pw = []
    for s in global_top | set(near_strikes):
        d = sd[s]; dist = abs(s - spot) / max(spot, 1); penalty = 1.0 - min(1.0, dist / WALL_PROXIMITY_BAND)
        total_call_oi = sum(v["call_oi"] for v in sd.values())
        total_put_oi = sum(v["put_oi"] for v in sd.values())
        if d["call_oi"] > 0:
            inf = (d["call_oi"] / max(total_call_oi, 1)) * penalty
            cw.append({"strike": s, "oi": d["call_oi"], "distance": round(dist, 4), "influence": round(inf, 6)})
        if d["put_oi"] > 0:
            inf = (d["put_oi"] / max(total_put_oi, 1)) * penalty
            pw.append({"strike": s, "oi": d["put_oi"], "distance": round(dist, 4), "influence": round(inf, 6)})
    above = sorted([w for w in cw if w["strike"] > spot], key=lambda w: w["strike"])
    below = sorted([w for w in pw if w["strike"] < spot], key=lambda w: -w["strike"])
    return {"call_walls": sorted(cw, key=lambda w: -w["oi"])[:5], "put_walls": sorted(pw, key=lambda w: -w["oi"])[:5], "nearest_resistance": above[0] if above else None, "nearest_support": below[0] if below else None}

def filter_micro_atm(chain: list[dict], spot: float) -> list[dict]:
    if spot <= 0 or not chain: return []
    eligible = []
    for opt in chain:
        s = float(opt.get("strikePrice", 0))
        if s <= 0: continue
        if abs(s - spot) / max(spot, 1) > MICRO_ATM_BAND: continue
        bid = float(opt.get("bid", 0) or 0); ask = float(opt.get("ask", 0) or 0)
        spread = (ask - bid) / max((ask + bid) / 2, 1) if (ask + bid) > 0 else 999
        vol = int(float(opt.get("volume", 0) or 0)); oi = int(float(opt.get("oi", 0) or 0))
        liq = "HIGH" if spread < 0.02 and vol > 100 else "MEDIUM" if spread < 0.05 and vol > 10 else "LOW"
        eligible.append({"strike": int(s), "type": opt.get("optionType", ""), "bid": bid, "ask": ask, "spread": round(spread, 4), "volume": vol, "oi": oi, "liquidity": liq, "distance": round(abs(s - spot) / max(spot, 1), 4)})
    eligible.sort(key=lambda x: x["distance"])
    return eligible[:MICRO_ATM_COUNT * 2]

def calc_price_direction(prev_spot: float | None, curr_spot: float) -> dict:
    if prev_spot is None or prev_spot <= 0 or curr_spot <= 0:
        return {"direction": "FLAT", "change": 0.0, "change_pct": 0.0, "velocity": 0.0}
    change = curr_spot - prev_spot
    cpct = round(change / max(prev_spot, 1) * 100, 4)
    if abs(cpct) < 0.05: return {"direction": "FLAT", "change": round(change, 2), "change_pct": cpct, "velocity": 0.0}
    return {"direction": "UP" if change > 0 else "DOWN", "change": round(change, 2), "change_pct": cpct, "velocity": round(change / 180, 2)}

def _buildup_direction(buildup: str) -> int:
    if buildup in ("CALL_BUYING", "PUT_COVERING", "FRESH_BUY", "SHORT_COVER", "COVERING"): return 1
    if buildup in ("PUT_BUYING", "CALL_SELLING", "FRESH_SELL", "PROFIT_BOOKING"): return -1
    return 0

def calc_aggression(spot: float, prev_spot: float | None, atr_5m: float, buildup_interpretation: str) -> float:
    if prev_spot is None or prev_spot <= 0 or spot == prev_spot: return 0.5
    raw = min(1.0, abs(spot - prev_spot) / max(atr_5m * 0.5, 1.0))
    if _buildup_direction(buildup_interpretation) * (1 if spot > prev_spot else -1) < 0: raw *= 0.5
    return round(raw, 4)

def compute_all_flow(chain: list[dict], prev_chain: list[dict] | None, spot: float, prev_spot: float | None, existing_microstructure: dict | None = None, atr_5m: float = 50.0) -> dict:
    pcr = calc_pcr(chain)
    prev_pcr = calc_pcr(prev_chain)["pcr"] if prev_chain else None
    pcr_change = calc_pcr_change(pcr["pcr"], prev_pcr)
    hhi = calc_hhi_raw(chain)
    iv_skew = calc_iv_skew(chain, spot)
    walls = find_walls_hybrid(chain, spot)
    micro_atm = filter_micro_atm(chain, spot)
    price_dir = calc_price_direction(prev_spot, spot)
    buildup = (existing_microstructure or {}).get("buildup_interpretation", "INITIALIZING")
    aggression = calc_aggression(spot, prev_spot, atr_5m, buildup)
    return {"pcr": pcr, "pcr_change": pcr_change, "hhi": hhi, "iv_skew": iv_skew, "walls": walls, "micro_atm": micro_atm, "price_direction": price_dir, "buildup": buildup, "aggression": aggression}
