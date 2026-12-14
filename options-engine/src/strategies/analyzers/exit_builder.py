from src.strategies.analyzers.trade_orchestrator import _min_distance_floor

_ZONE_MAP = {
    "BUY_CE": {
        "tgt_side": "above",
        "tgt_zone": "FVG",
        "tgt_dir": "BEARISH",
        "sl_side": "below",
        "sl_dir": "BULLISH",
    },
    "BUY_PE": {
        "tgt_side": "below",
        "tgt_zone": "OB",
        "tgt_dir": "BULLISH",
        "sl_side": "above",
        "sl_dir": "BEARISH",
    },
    "THETA_CE": {
        "tgt_side": "below",
        "tgt_zone": "OB",
        "tgt_dir": "BULLISH",
        "sl_side": "above",
        "sl_dir": "BEARISH",
    },
    "THETA_PE": {
        "tgt_side": "above",
        "tgt_zone": "FVG",
        "tgt_dir": "BEARISH",
        "sl_side": "below",
        "sl_dir": "BULLISH",
    },
}


def compute_premium_invalidity(
    signal_type: str, entry_price: float, entry_delta: float,
    entry_spot: float, smc_data: dict, oi_data: dict,
    entry_atr: float,
) -> dict:
    """Compute premium-based invalidity (SL) using SMC zone → opposite OI wall → ATR fallback.

    Priority:
      1. Nearest SMC zone on the SL side (converted via delta)
         — capped by ATR fallback (zone SL can't exceed ATR fallback)
      2. Opposite OI wall (converted via delta, quality >= 40)
         — capped by ATR fallback
      3. ATR × 0.75 × |delta| (always available, market-adaptive)

    Returns:
      {invalidity_level, invalidity_index_level, invalidity_source, valid}
    """
    if not (signal_type.startswith("BUY_") or signal_type.startswith("THETA_")):
        return {
            "invalidity_level": 0,
            "invalidity_index_level": 0,
            "invalidity_source": "NONE",
            "valid": False,
        }

    abs_delta = abs(entry_delta)
    is_buy = signal_type.startswith("BUY_")

    # ATR fallback — always computed, used as cap
    atr_move = entry_atr * 0.75 * abs_delta
    if is_buy:
        atr_fallback_sl = entry_price - atr_move
    else:
        atr_fallback_sl = entry_price + atr_move

    # Step 1: SMC zone (nearest on SL side)
    zm = _ZONE_MAP.get(signal_type, {})
    nearest = (smc_data or {}).get("nearest_zones", {})
    sl_zones = nearest.get(zm.get("sl_side", ""), [])
    sl_dir = zm.get("sl_dir", "")
    candidate_index_level = 0.0
    candidate_source = ""

    for z in sl_zones:
        if sl_dir and sl_dir in z.get("type", ""):
            candidate_index_level = z["bottom"] if sl_dir == "BULLISH" else z["top"]
            candidate_source = "SMC"
            break

    # Step 2: OI wall on the invalidity side (if SMC zone not found)
    if candidate_index_level == 0:
        is_ce = "CE" in signal_type
        # Thesis NIFTY direction: BUY_CE/THETA_PE = up, BUY_PE/THETA_CE = down
        # Invalidity is the opposite: need floor below if thesis is up, ceiling above if thesis is down
        thesis_nifty_up = (is_buy and is_ce) or (not is_buy and not is_ce)
        oi_key = "put_wall" if thesis_nifty_up else "call_wall"
        wall_strike = oi_data.get(oi_key, 0)
        wall_quality = oi_data.get("walls_quality", 0)
        # 2026-07-10: threshold was 40, never reachable in practice — see the
        # calibration note on trade_orchestrator.py's _OI_WALL_MIN_QUALITY
        # (same walls_quality field, live-measured ~7-9.6 this session).
        if wall_strike > 0 and wall_quality >= 12:
            # Wall must be on the invalidity side of spot
            if (thesis_nifty_up and wall_strike < entry_spot) or (not thesis_nifty_up and wall_strike > entry_spot):
                candidate_index_level = float(wall_strike)
                candidate_source = "OPPOSITE_OI"

    # Convert index level to premium (with ATR cap)
    if candidate_index_level > 0:
        index_distance = abs(candidate_index_level - entry_spot)
        premium_move = index_distance * abs_delta
        if is_buy:
            premium_sl = entry_price - premium_move
        else:
            premium_sl = entry_price + premium_move
        # ATR cap: zone SL can't be worse (further from entry) than ATR fallback
        if is_buy:
            premium_sl = max(premium_sl, atr_fallback_sl)
        else:
            premium_sl = min(premium_sl, atr_fallback_sl)
    else:
        premium_sl = atr_fallback_sl
        candidate_source = "ATR"

    # Minimum floor: invalidity can't be too close to entry. 2026-07-14: was
    # ATR*0.5*delta only, no flat/pct backstop -- the same hybrid floor used
    # by trade_orchestrator.py's own candidate selection (flat 10pt /
    # 12%-of-premium / ATR-scaled, whichever is widest), since this function
    # is a separate, previously-unprotected SL re-anchoring path (fires when
    # a live position's LTP has dropped to/through its current invalidity
    # level) that had no flat/pct component. Caught live 2026-07-14: a real
    # order (id 589) got a 7.40pt SL through this exact path when entry_atr
    # was low, under both the flat 10pt and 12% floor components.
    min_sl_move = _min_distance_floor(entry_price, entry_atr, abs_delta)
    if is_buy:
        premium_sl = min(premium_sl, entry_price - min_sl_move)
    else:
        premium_sl = max(premium_sl, entry_price + min_sl_move)

    return {
        "invalidity_level": round(max(premium_sl, 0), 2),
        "invalidity_index_level": round(candidate_index_level, 2) if candidate_index_level > 0 else 0,
        "invalidity_source": candidate_source or "ATR",
        "valid": premium_sl > 0,
    }



def build_three_tier_targets(
    entry_ltp, entry_delta, entry_atr, entry_spot,
    top_signal, smc_data, oi_data, _fvg_targets, _ob_targets,
):
    abs_delta = abs(entry_delta)
    atr_min_pts = entry_atr * 0.5 * abs_delta
    fvg_best = None
    for ft in _fvg_targets:
        pts = abs(ft['premium_target'] - entry_ltp)
        if pts >= atr_min_pts:
            if fvg_best is None or pts < fvg_best['distance']:
                fvg_best = {'price': ft['premium_target'], 'gain': ft['gain_pct'], 'nifty': (ft['nifty_zone_top']+ft['nifty_zone_bottom'])/2, 'distance': pts}
    ob_best = None
    for ot in _ob_targets:
        pts = abs(ot['premium_target'] - entry_ltp)
        if pts >= atr_min_pts:
            if ob_best is None or pts < ob_best['distance']:
                ob_best = {'price': ot['premium_target'], 'gain': ot['gain_pct'], 'nifty': ot['nifty_level'], 'distance': pts}
    oi_wall = oi_data.get('put_wall' if 'BUY_PE' in top_signal else 'call_wall', 0)
    oi_quality = oi_data.get('walls_quality', 0)
    # 2026-07-10: threshold was 40, never reachable — same recalibration as
    # trade_orchestrator.py's _OI_WALL_MIN_QUALITY (live-measured ~7-9.6).
    if oi_wall > 0 and oi_quality >= 12:
        idx_dist = abs(entry_spot - oi_wall) * (oi_quality / 100)
        final_dist = max(idx_dist, atr_min_pts / max(abs_delta, 0.01))
    else:
        final_dist = entry_atr * 0.5
    oi_atr_p = entry_ltp + abs(entry_delta) * final_dist
    oi_atr_g = abs(oi_atr_p - entry_ltp) / entry_ltp * 100 if entry_ltp > 0 else 0
    oi_atr = {'price': round(oi_atr_p,1), 'gain': round(oi_atr_g,1), 'nifty': round(oi_wall,1) if oi_wall>0 else 0, 'distance': abs(oi_atr_p - entry_ltp)}
    ext_p = entry_ltp + abs(entry_delta) * (entry_atr * 1.8)
    ext_g = abs(ext_p - entry_ltp) / entry_ltp * 100 if entry_ltp > 0 else 0
    ext = {'price': round(ext_p,1), 'gain': round(ext_g,1), 'nifty': 0, 'distance': abs(ext_p - entry_ltp)}
    def mk(lv, lb, src, d):
        return {'level':lv,'label':lb,'source':src,'price':d['price'],'gain_pct':d['gain'],'nifty_level':d['nifty'],'status':'ACTIVE'}
    t = []
    if fvg_best: t.append(mk(1,'T1','FVG',fvg_best))
    elif ob_best: t.append(mk(1,'T1','OB',ob_best))
    else: t.append(mk(1,'T1','OI_ATR',oi_atr))
    used_oi = t[-1]['source']=='OI_ATR'
    if ob_best and t[-1]['source']!='OB': t.append(mk(2,'T2','OB',ob_best))
    elif not used_oi: t.append(mk(2,'T2','OI_ATR',oi_atr))
    else: t.append(mk(2,'T2','ATR_EXT',ext))
    used_oi = any(x['source']=='OI_ATR' for x in t)
    used_ext = any(x['source']=='ATR_EXT' for x in t)
    if not used_oi: t.append(mk(3,'T3','OI_ATR',oi_atr))
    elif not used_ext: t.append(mk(3,'T3','ATR_EXT',ext))
    else:
        e2p = entry_ltp + entry_delta*(entry_atr*2.5)
        e2g = abs(e2p-entry_ltp)/entry_ltp*100 if entry_ltp>0 else 0
        t.append(mk(3,'T3','ATR_EXT',{'price':round(e2p,1),'gain':round(e2g,1),'nifty':0,'distance':abs(e2p-entry_ltp)}))
    i = 1
    while i < len(t):
        if t[i-1]['price']>0 and abs(t[i]['price']-t[i-1]['price'])/t[i-1]['price']<0.005: t.pop(i)
        else: i+=1
    for idx,x in enumerate(t): x['level']=idx+1; x['label']=['T1','T2','T3'][idx]
    return t


def compute_exit_strategy(
    entry_ltp: float,
    entry_delta: float,
    entry_atr: float,
    entry_spot: float,
    top_signal: str,
    smc_data: dict | None,
    oi_data: dict,
    adx_15m: float | str,
    days_to_expiry: float | None,
) -> dict:
    _entry_used = entry_ltp

    _fvg_targets = []
    _ob_targets = []
    _target_source = "OI_WALL"
    _is_sell_signal = top_signal in ("THETA_CE", "THETA_PE")
    _nearest = (smc_data or {}).get("nearest_zones", {})
    _delta = abs(entry_delta)

    if smc_data and top_signal in _ZONE_MAP:
        zm = _ZONE_MAP[top_signal]
        target_list = _nearest.get(zm["tgt_side"], [])
        _fvg_collected = 0
        for z in target_list:
            if z.get("zone_type") == zm["tgt_zone"] and zm["tgt_dir"] in z.get("type", ""):
                if zm["tgt_side"] == "above":
                    _spot_move = z["bottom"] - entry_spot
                else:
                    _spot_move = entry_spot - z["top"]
                if _spot_move > 0:
                    if _is_sell_signal:
                        _prem_target = _entry_used - _delta * _spot_move
                    else:
                        _prem_target = _entry_used + _delta * _spot_move
                    _gain_pct = (
                        round(abs(_prem_target - _entry_used) / _entry_used * 100, 1)
                        if _entry_used > 0
                        else 0
                    )
                    t = {
                        "level": len(_fvg_targets) + 1 if zm["tgt_zone"] == "FVG" else 0,
                        "fvg_type": zm["tgt_dir"],
                        "nifty_zone_top": round(z["top"], 1),
                        "nifty_zone_bottom": round(z["bottom"], 1),
                        "gap_size": round(z["top"] - z["bottom"], 1),
                        "spot_move_pts": round(_spot_move, 0),
                        "premium_target": round(_prem_target, 1),
                        "gain_pct": _gain_pct,
                        "is_primary": len(_fvg_targets) == 0 and len(_ob_targets) == 0,
                        "delta_used": round(_delta, 3),
                    }
                    if zm["tgt_zone"] == "FVG":
                        t["label"] = f"FVG {len(_fvg_targets) + 1}"
                        _fvg_targets.append(t)
                        _fvg_collected += 1
                        if _fvg_collected >= 3:
                            break
                    else:
                        t["label"] = f"OB {len(_ob_targets) + 1}"
                        t["ob_type"] = zm["tgt_dir"]
                        t["nifty_level"] = round(
                            z["top"] if zm["tgt_dir"] == "BULLISH" else z["bottom"], 1
                        )
                        _ob_targets.append(t)

    _targets = build_three_tier_targets(
        entry_ltp=_entry_used, entry_delta=entry_delta,
        entry_atr=entry_atr, entry_spot=entry_spot,
        top_signal=top_signal, smc_data=smc_data,
        oi_data=oi_data, _fvg_targets=_fvg_targets,
        _ob_targets=_ob_targets,
    )
    _premium_target = _targets[0]["price"] if _targets else 0
    _target_source = _targets[0]["source"] if _targets else "NONE"

    # Premium-based invalidity (replaces old index-level SL)
    _invalidity = compute_premium_invalidity(
        signal_type=top_signal, entry_price=_entry_used,
        entry_delta=_delta, entry_spot=entry_spot,
        smc_data=smc_data, oi_data=oi_data,
        entry_atr=entry_atr,
    )
    _stop_loss = _invalidity["invalidity_level"]
    _invalidity_index = _invalidity["invalidity_index_level"]
    _invalidity_source = _invalidity["invalidity_source"]

    _trail_activation = (
        round(_entry_used + abs(_premium_target - _entry_used) * 0.30, 2)
        if _premium_target > _entry_used > 0
        else 0
    )
    _trail_distance = (
        round(abs(_premium_target - _entry_used) * 0.20, 2)
        if _premium_target > _entry_used > 0
        else 0
    )

    _current_pnl_pct = (
        round((entry_ltp - _entry_used) / _entry_used * 100, 1)
        if _entry_used > 0 and entry_ltp > 0
        else 0
    )
    _progress = (
        round(
            min(
                100,
                max(
                    0,
                    (entry_ltp - _entry_used) / (_premium_target - _entry_used) * 100,
                ),
            ),
            1,
        )
        if _premium_target > _entry_used > 0
        else 0
    )

    _adx_for_exit = float(adx_15m)
    _oi_wall_strike = (
        int(oi_data.get("put_wall", 0))
        if "BUY_PE" in top_signal
        else int(oi_data.get("call_wall", 0))
    )

    _fvg_nifty_str = (
        ", ".join(
            f"{t['nifty_zone_bottom']:.0f}\u2013{t['nifty_zone_top']:.0f}"
            for t in _fvg_targets[:3]
        )
        if _fvg_targets
        else "N/A"
    )

    return {
        "entry_price": round(_entry_used, 2),
        "signal_fire_ltp": round(_entry_used, 2),
        "target_price": round(_premium_target, 1),
        "target_source": _target_source,
        "trailing_sl": _trail_activation,
        "trail_distance": _trail_distance,
        "stop_loss": _stop_loss,
        "invalidity_level": _stop_loss,
        "invalidity_index_level": _invalidity_index,
        "invalidity_source": _invalidity_source,
        "expected_gain_pct": round(
            (_premium_target - _entry_used) / _entry_used * 100, 1
        )
        if _entry_used > 0 and _target_source != "NO_PROFIT"
        else 0,
        "probability_pct": min(90, max(30, int(50 + entry_delta * 20)))
        if _target_source != "NO_PROFIT"
        else 0,
        "rr_ratio": min(
            round(
                abs(_premium_target - _entry_used) / max(abs(_stop_loss - _entry_used), 0.01),
                1,
            ),
            8.0,
        )
        if _premium_target > _entry_used > 0
        else 0,
        "current_pnl_pct": _current_pnl_pct,
        "progress_to_target": _progress,
        "fvg_targets": _fvg_targets,
        "fvg_nifty_zone": _fvg_nifty_str,
        "targets": _targets,
        "conditions": [
            {
                "id": "target_hit",
                "label": "TARGET HIT",
                "trigger": f"Price \u2265 \u20b9{_premium_target:.0f} \u2014 FVG zone {_fvg_nifty_str}"
                if _fvg_targets
                else f"Price \u2265 \u20b9{_premium_target:.0f}",
                "action": "Target zone reached",
                "status": "WAITING"
                if entry_ltp < _premium_target * 0.95
                else "ALMOST_THERE"
                if entry_ltp < _premium_target
                else "TARGET_HIT",
                "progress": _progress,
                "live_value": f"Current \u20b9{entry_ltp:.1f} / Target \u20b9{_premium_target:.0f}",
            },
            {
                "id": "fvg_fill",
                "label": "FVG FILL",
                "trigger": f"Price fills target FVG at {_fvg_nifty_str}"
                if _fvg_targets
                else "No FVG target",
                "action": "Monitor FVG mitigation",
                "status": "WAITING" if _fvg_targets else "NONE",
                "live_value": f"FVG zone {_fvg_nifty_str}" if _fvg_targets else "N/A",
            },
            {
                "id": "momentum",
                "label": "MOMENTUM",
                "trigger": "ADX drops below 20",
                "action": "Momentum exhaustion monitoring active",
                "status": "HOLD"
                if _adx_for_exit > 22
                else "CAUTION"
                if _adx_for_exit > 20
                else "ALERT",
                "live_value": f"ADX {_adx_for_exit:.0f} \u2014 {'Strong' if _adx_for_exit > 22 else 'Weakening' if _adx_for_exit > 20 else 'Dying'}",
            },
            {
                "id": "wall_collapse",
                "label": "WALL COLLAPSE",
                "trigger": f"OI at {_oi_wall_strike} drops >15%"
                if _oi_wall_strike
                else "OI wall data",
                "action": "OI structure collapsing",
                "status": "SAFE",
                "live_value": "OI intact",
            },
            {
                "id": "time_decay",
                "label": "TIME DECAY",
                "trigger": "< 2 hours to expiry",
                "action": "Expiry-related premium compression active",
                "status": "SAFE",
                "live_value": f"{days_to_expiry}d to expiry"
                if days_to_expiry is not None
                else "N/A",
            },
            {
                "id": "stop_loss",
                "label": "STOP LOSS",
                "trigger": f"Premium \u2264 \u20b9{_stop_loss:.1f}" + (f" (NIFTY {_invalidity_index:.0f})" if _invalidity_index else ""),
                "action": "Invalidity threshold breached",
                "status": "SAFE" if entry_ltp > _stop_loss else "HIT",
                "live_value": f"Current \u20b9{entry_ltp:.1f} > \u20b9{_stop_loss:.1f}"
                if entry_ltp > _stop_loss
                else "\u26a0 BELOW SL",
            },
        ],
    }
