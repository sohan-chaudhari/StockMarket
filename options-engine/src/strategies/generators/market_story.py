from ...utils.logger import setup_logger
from ..utils.option_lookup import safe_oi_wall

logger = setup_logger("signal_generator", level="DEBUG")


def create_market_story(
    regime: str,
    trend_strength: str,
    adx_15m: float,
    trend_momentum: dict,
    trade_type: str,
    current_price: float = 0,
    today_open: float = 0,
    today_high: float = 0,
    today_low: float = 0,
    session_context: str = "",
) -> dict:
    try:
        if adx_15m < 18:
            phase = "RANGING"
            phase_desc = "No clear direction — wait for breakout"
        elif adx_15m < 25:
            phase = "EARLY"
            phase_desc = "Trend forming, waiting for confirmation"
        elif adx_15m < 35:
            phase = "MIDDLE"
            phase_desc = "Trend building, conviction increasing"
        elif adx_15m < 45:
            phase = "STRONG"
            phase_desc = "Strong directional move"
        else:
            phase = "CLIMAX"
            phase_desc = "Extreme move, reversal risk high"

        mom_direction = trend_momentum.get("direction", "STABLE")
        if mom_direction == "ACCELERATING":
            conviction = "BUILDING"
            conviction_desc = "ADX rising, strength increasing"
        elif mom_direction == "DECELERATING":
            conviction = "FADING"
            conviction_desc = "ADX falling, strength decreasing"
        elif mom_direction == "BUILDING":
            conviction = "FORMING"
            conviction_desc = "Trend establishing, early momentum detected"
        else:
            conviction = "STABLE"
            conviction_desc = "ADX steady, trend holding"

        pct_change = 0
        if today_open > 0 and current_price > 0:
            pct_change = ((current_price - today_open) / today_open) * 100

        range_pct = 50
        if today_high > today_low and current_price > 0:
            range_pct = ((current_price - today_low) / (today_high - today_low)) * 100

        price_context = ""
        if pct_change > 0.5:
            price_context = f"up {pct_change:.1f}%"
        elif pct_change < -0.5:
            price_context = f"down {abs(pct_change):.1f}%"
        else:
            price_context = "flat"

        range_context = ""
        if range_pct > 80:
            range_context = "near session highs"
        elif range_pct < 20:
            range_context = "near session lows"
        else:
            range_context = "mid-range"

        today_line = f" — {price_context}, {range_context}"
        if "BULLISH" in regime:
            if conviction == "BUILDING":
                headline = f"\U0001f7e2 Buyers taking control{today_line}"
            elif conviction == "FADING":
                headline = f"\U0001f7e1 Bullish momentum fading{today_line}"
            elif conviction == "FORMING":
                headline = f"\U0001f7e2 Early bullish flow{today_line}"
            else:
                headline = f"\u2197\ufe0f Bullish holding{today_line}"
        elif "BEARISH" in regime:
            if conviction == "BUILDING":
                headline = f"\U0001f534 Sellers in command{today_line}"
            elif conviction == "FADING":
                headline = f"\U0001f7e1 Bearish pressure easing{today_line}"
            elif conviction == "FORMING":
                headline = f"\U0001f534 Early selling pressure{today_line}"
            else:
                headline = f"\u2198\ufe0f Bearish maintaining{today_line}"
        else:
            headline = f"\u2194\ufe0f Market in balance{today_line}"

        if adx_15m < 30:
            next_milestone = f"ADX at {adx_15m:.1f} — needs to clear 25+ for confirmation. {'Breakout above ' + str(int(current_price * 1.005)) if today_high > 0 else ''}{' or breakdown below ' + str(int(current_price * 0.995)) if today_low > 0 else ''}"
        else:
            next_milestone = f"Regime persistence confirmed (ADX {adx_15m:.1f}). Monitor momentum exhaustion above 45. Today's range: {int(today_low)}–{int(today_high)}"

        if trade_type == "DIRECTIONAL":
            recommendation = "\u2705 Directional structure alignment confirmed. Maintain disciplined invalidity thresholds."
        elif trade_type == "THETA":
            recommendation = "\U0001f4b0 Theta decay regime active. Monitor volatility compression."
        else:
            recommendation = "\u23f8\ufe0f Neutral. Awaiting regime alignment confirmation."

        return {
            "headline": headline,
            "phase": phase,
            "phase_description": phase_desc,
            "buyer_conviction": conviction,
            "conviction_description": conviction_desc,
            "direction": "BULLISH"
            if "BULLISH" in regime
            else "BEARISH"
            if "BEARISH" in regime
            else "RANGING",
            "session_context": session_context,
            "price_change_pct": round(pct_change, 2),
            "intraday_position_pct": round(range_pct, 0),
            "today_low": today_low,
            "today_high": today_high,
            "current_price": current_price,
            "today_open": today_open,
            "next_milestone": next_milestone,
            "recommendation": recommendation,
        }

    except Exception as e:
        logger.error(f"Error creating market story: {e}")
        return {
            "headline": "Market analysis unavailable",
            "phase": "UNKNOWN",
            "recommendation": "Unable to generate narrative",
        }


def extract_key_levels(spot_price: float, smc_data: dict, oi_data: dict) -> dict:
    try:
        levels = []
        insights = []

        obs = smc_data.get("order_blocks", [])
        unmit_obs = [ob for ob in obs if not ob.get("mitigated", False)]
        nearest_ob_bull = None
        nearest_ob_bear = None
        for ob in unmit_obs:
            if ob["type"] == "BULLISH" and (
                nearest_ob_bull is None
                or abs(ob["top"] - spot_price) < abs(nearest_ob_bull["top"] - spot_price)
            ):
                nearest_ob_bull = ob
            if ob["type"] == "BEARISH" and (
                nearest_ob_bear is None
                or abs(ob["top"] - spot_price) < abs(nearest_ob_bear["top"] - spot_price)
            ):
                nearest_ob_bear = ob

        if nearest_ob_bull:
            distance = spot_price - nearest_ob_bull["bottom"]
            levels.append(
                {
                    "type": "ORDER_BLOCK_BULL",
                    "label": "Bullish OB",
                    "zone_top": round(nearest_ob_bull["top"], 1),
                    "zone_bottom": round(nearest_ob_bull["bottom"], 1),
                    "distance_pts": round(distance, 1),
                    "interpretation": f"Major Order Block at {round(nearest_ob_bull['bottom'])}–{round(nearest_ob_bull['top'])}. "
                    f"Price {distance:+.0f} pts above. Bullish demand zone — bounce likely if tested.",
                }
            )
            insights.append(
                f"Bullish OB at {round(nearest_ob_bull['bottom'])}–{round(nearest_ob_bull['top'])} — {distance:+.0f}pts away"
            )

        if nearest_ob_bear:
            distance = spot_price - nearest_ob_bear["bottom"]
            levels.append(
                {
                    "type": "ORDER_BLOCK_BEAR",
                    "label": "Bearish OB",
                    "zone_top": round(nearest_ob_bear["top"], 1),
                    "zone_bottom": round(nearest_ob_bear["bottom"], 1),
                    "distance_pts": round(abs(distance), 1),
                    "interpretation": f"Resistance Order Block at {round(nearest_ob_bear['bottom'])}–{round(nearest_ob_bear['top'])}. "
                    f"Supply zone — rejection likely if tested from below.",
                }
            )
            insights.append(
                f"Bearish OB at {round(nearest_ob_bear['bottom'])}–{round(nearest_ob_bear['top'])} — supply zone above"
            )

        fvgs = smc_data.get("fvgs", [])
        unmit_fvgs = [fvg for fvg in fvgs if not fvg.get("mitigated", False)]
        sorted_fvg_bull = sorted(
            [f for f in unmit_fvgs if f["type"] == "BULLISH"],
            key=lambda x: abs(x["bottom"] - spot_price),
        )[:3]
        sorted_fvg_bear = sorted(
            [f for f in unmit_fvgs if f["type"] == "BEARISH"],
            key=lambda x: abs(x["bottom"] - spot_price),
        )[:3]

        for i, fvg in enumerate(sorted_fvg_bull):
            levels.append(
                {
                    "type": "FVG_BULL",
                    "label": f"Upside FVG {i + 1}",
                    "zone_top": round(fvg["top"], 1),
                    "zone_bottom": round(fvg["bottom"], 1),
                    "gap_size": round(fvg["top"] - fvg["bottom"], 1),
                    "distance_pts": round(abs(fvg["bottom"] - spot_price), 1),
                    "is_primary": i == 0,
                    "interpretation": f"Upside FVG at {round(fvg['bottom'])}–{round(fvg['top'])} "
                    f"(gap: {round(fvg['top'] - fvg['bottom'])}) — unfilled gap acts as support.",
                }
            )
            insights.append(
                f"Upside FVG support #{i + 1} at {round(fvg['bottom'])}–{round(fvg['top'])}"
            )

        for i, fvg in enumerate(sorted_fvg_bear):
            levels.append(
                {
                    "type": "FVG_BEAR",
                    "label": f"Downside FVG {i + 1}",
                    "zone_top": round(fvg["top"], 1),
                    "zone_bottom": round(fvg["bottom"], 1),
                    "gap_size": round(fvg["top"] - fvg["bottom"], 1),
                    "distance_pts": round(abs(fvg["bottom"] - spot_price), 1),
                    "is_primary": i == 0,
                    "interpretation": f"Downside FVG at {round(fvg['bottom'])}–{round(fvg['top'])} "
                    f"(gap: {round(fvg['top'] - fvg['bottom'])}) — unfilled gap acts as resistance.",
                }
            )
            insights.append(
                f"Downside FVG resistance #{i + 1} at {round(fvg['bottom'])}–{round(fvg['top'])}"
            )

        put_wall = float(oi_data.get("put_wall", 0))
        call_wall = float(oi_data.get("call_wall", 0))
        if put_wall > 0:
            dist = spot_price - put_wall
            levels.append(
                {
                    "type": "OI_WALL_SUPPORT",
                    "label": "Put OI Concentration",
                    "zone_top": round(put_wall + 10, 1),
                    "zone_bottom": round(put_wall - 10, 1),
                    "distance_pts": round(dist, 1),
                    "interpretation": f"Put OI Concentration at ~{round(put_wall)} — {dist:+.0f} pts below. "
                    f"Maximum put OI concentration. Strong institutional support zone.",
                }
            )
            insights.append(f"OI Support at {round(put_wall)} ({dist:+.0f}pts)")

        if call_wall > 0:
            dist = call_wall - spot_price
            levels.append(
                {
                    "type": "OI_WALL_RESISTANCE",
                    "label": "Call OI Concentration",
                    "zone_top": round(call_wall + 10, 1),
                    "zone_bottom": round(call_wall - 10, 1),
                    "distance_pts": round(dist, 1),
                    "interpretation": f"Call OI Concentration at ~{round(call_wall)} — {dist:+.0f} pts above. "
                    f"Maximum call OI concentration. Strong institutional resistance zone.",
                }
            )
            insights.append(f"OI Resistance at {round(call_wall)} ({dist:+.0f}pts)")

        sweeps = smc_data.get("liquidity_sweeps", [])
        for sw in sweeps[-3:]:
            dist = abs(sw["level"] - spot_price)
            ltype = sw["type"]
            sweep_label = (
                "Upside Liquidity Sweep" if ltype == "BULLISH" else "Downside Liquidity Sweep"
            )
            levels.append(
                {
                    "type": f"SWEEP_{ltype}",
                    "label": sweep_label,
                    "zone_top": round(sw["level"] + 5, 1),
                    "zone_bottom": round(sw["level"] - 5, 1),
                    "distance_pts": round(dist, 1),
                    "interpretation": f"{sweep_label} at {round(sw['level'])} — "
                    f"liquidity swept {'below, shorts trapped' if ltype == 'BULLISH' else 'above, longs trapped'}. "
                    f"Indicates smart money positioning.",
                }
            )
            sweep_insight = (
                f"Upside liquidity sweep at {round(sw['level'])}"
                if ltype == "BULLISH"
                else f"Downside liquidity sweep at {round(sw['level'])}"
            )
            insights.append(sweep_insight)

        logical_sl = smc_data.get("logical_sl", 0)
        logical_tp = smc_data.get("logical_tp", 0)
        if logical_sl > 0:
            dist = spot_price - logical_sl
            levels.append(
                {
                    "type": "LOGICAL_SL",
                    "label": "Structural Floor",
                    "zone_top": round(logical_sl + 5, 1),
                    "zone_bottom": round(logical_sl - 5, 1),
                    "distance_pts": round(dist, 1),
                    "interpretation": f"Structural SL at {round(logical_sl)} — {dist:+.0f} pts below. "
                    f"Last unmitigated bullish zone. Breach = structure bearish.",
                }
            )
        if logical_tp > 0:
            dist = logical_tp - spot_price
            levels.append(
                {
                    "type": "LOGICAL_TP",
                    "label": "Structural Target",
                    "zone_top": round(logical_tp + 5, 1),
                    "zone_bottom": round(logical_tp - 5, 1),
                    "distance_pts": round(dist, 1),
                    "interpretation": f"Structural TP at {round(logical_tp)} — {dist:+.0f} pts above. "
                    f"First unmitigated bearish zone. Target if structure holds.",
                }
            )

        structure = smc_data.get("market_structure", "RANGING")
        if structure == "BULLISH":
            summary = "Market structure is POSITIVE — higher highs, higher lows. Dip-buying into structural support zones."
        elif structure == "BEARISH":
            summary = "Market structure is NEGATIVE — lower highs, lower lows. Rally-selling into structural resistance zones."
        else:
            summary = (
                "Market is ranging — no clear structural bias. Range-defined market structure."
            )

        _obs = smc_data.get("order_blocks", [])
        _all_fvgs = smc_data.get("fvgs", [])
        _mtfvgs = smc_data.get("fvgs_multi_tf", [])
        _sweeps = smc_data.get("liquidity_sweeps", [])
        _fvg_3min = [
            f for f in _mtfvgs if f.get("timeframe") == "3min" and not f.get("mitigated", False)
        ]
        _fvg_5min = [
            f for f in _mtfvgs if f.get("timeframe") == "5min" and not f.get("mitigated", False)
        ]
        intelligence = {
            "structure": smc_data.get("market_structure", "RANGING"),
            "swing_high": smc_data.get("last_swing_high", 0),
            "swing_low": smc_data.get("last_swing_low", 0),
            "bos_bullish": bool(smc_data.get("recent_bos_bullish")),
            "bos_bearish": bool(smc_data.get("recent_bos_bearish")),
            "mss_bullish": bool(smc_data.get("recent_mss_bullish")),
            "mss_bearish": bool(smc_data.get("recent_mss_bearish")),
            "ob_bull_count": len([ob for ob in _obs if ob.get("type") == "BULLISH"]),
            "ob_bear_count": len([ob for ob in _obs if ob.get("type") == "BEARISH"]),
            "fvg_1min_count": len([f for f in _all_fvgs if not f.get("mitigated", False)]),
            "fvg_3min_count": len(_fvg_3min),
            "fvg_5min_count": len(_fvg_5min),
            "sweep_count": len(_sweeps),
            "last_sweep_level": round(_sweeps[-1]["level"], 1) if _sweeps else 0,
        }
        return {
            "levels": levels,
            "insights": insights,
            "summary": summary,
            "structure": structure,
            "spot_price": round(spot_price, 1),
            "intelligence": intelligence,
        }
    except Exception as e:
        logger.error(f"Error extracting key levels: {e}")
        return {
            "levels": [],
            "insights": [],
            "summary": "Key levels unavailable",
            "structure": "UNKNOWN",
            "spot_price": 0,
            "intelligence": {},
        }


def calculate_entry_prices(
    signal_direction,
    current_ltp,
    bid,
    ask,
    oi_data,
    atr,
    delta,
    trend_momentum,
    spot_price,
):
    try:
        is_bearish = signal_direction in ["BUY_PE", "BEARISH"]
        if is_bearish:
            oi_wall = safe_oi_wall(oi_data, "put_wall", spot_price - atr)
        else:
            oi_wall = safe_oi_wall(oi_data, "call_wall", spot_price + atr)

        oi_wall_distance = abs(spot_price - oi_wall) * delta * 0.5
        oi_wall_distance = min(oi_wall_distance, atr * delta * 0.5)

        bid = float(bid or 0)
        ask = float(ask or 0)
        spread = max(0, ask - bid)
        spread_discount = spread * 0.3

        premium_atr = atr * delta
        atr_discount = premium_atr * 0.3

        max_discount = (
            min(oi_wall_distance, atr_discount)
            if oi_wall_distance > 0 and atr_discount > 0
            else max(oi_wall_distance, atr_discount)
        )
        min_discount = (
            max(spread_discount, 0.01)
            if spread_discount > 0
            else max(oi_wall_distance * 0.1, 0.50)
        )

        if max_discount <= min_discount:
            max_discount = max_discount * 2 if max_discount > 0 else min_discount * 2

        mid_discount = min_discount + (max_discount - min_discount) * 0.5

        mom_direction = (
            trend_momentum.get("direction", "STABLE") if trend_momentum else "STABLE"
        )

        if mom_direction == "ACCELERATING":
            active_entry = "chase"
            reason = f"Momentum accelerating ({mom_direction}) — price moving away, enter closer to market"
        elif mom_direction in ["DECELERATING", "BUILDING"]:
            active_entry = "pullback"
            reason = f"Momentum {'decelerating' if mom_direction == 'DECELERATING' else 'building'} — wait for deeper discount"
        else:
            active_entry = "optimal"
            reason = f"Momentum stable ({mom_direction}) — efficient premium positioning"

        chase_price = round(current_ltp - min_discount * 0.8, 2)
        optimal_price = round(current_ltp - mid_discount, 2)
        pullback_price = round(current_ltp - max_discount, 2)

        min_valid = max(bid * 0.5 if bid > 0 else current_ltp * 0.5, 0.05)
        chase_price = max(chase_price, min_valid)
        optimal_price = max(optimal_price, min_valid)
        pullback_price = max(pullback_price, min_valid)

        chase_fill = 60
        optimal_fill = 75
        pullback_fill = 85

        if spread > current_ltp * 0.1:
            chase_fill = max(45, chase_fill - 15)
            optimal_fill = max(55, optimal_fill - 20)
            pullback_fill = max(65, pullback_fill - 20)

        return {
            "entries": {
                "chase": {
                    "price": chase_price,
                    "discount_pct": round(
                        abs((current_ltp - chase_price) / current_ltp * 100)
                        if current_ltp > 0
                        else 0,
                        1,
                    ),
                    "fill_probability": chase_fill,
                    "is_active": active_entry == "chase",
                },
                "optimal": {
                    "price": optimal_price,
                    "discount_pct": round(
                        abs((current_ltp - optimal_price) / current_ltp * 100)
                        if current_ltp > 0
                        else 0,
                        1,
                    ),
                    "fill_probability": optimal_fill,
                    "is_active": active_entry == "optimal",
                },
                "pullback": {
                    "price": pullback_price,
                    "discount_pct": round(
                        abs((current_ltp - pullback_price) / current_ltp * 100)
                        if current_ltp > 0
                        else 0,
                        1,
                    ),
                    "fill_probability": pullback_fill,
                    "is_active": active_entry == "pullback",
                },
            },
            "active_entry": active_entry,
            "current_ltp": round(current_ltp, 2),
            "reason": reason,
            "momentum_state": mom_direction,
            "breakdown": {
                "oi_wall_distance_rupees": round(oi_wall_distance, 2),
                "bid_ask_spread_used": round(spread, 2),
                "spread_discount": round(spread_discount, 2),
                "atr_premium_range": round(premium_atr, 2),
                "atr_discount": round(atr_discount, 2),
                "max_discount": round(max_discount, 2),
                "min_discount": round(min_discount, 2),
                "oi_wall_strike": int(oi_wall),
            },
        }
    except Exception as e:
        logger.error(f"Error calculating entry prices: {e}")
        return {
            "entries": {
                "chase": {
                    "price": current_ltp,
                    "discount_pct": 0,
                    "fill_probability": 50,
                    "is_active": False,
                },
                "optimal": {
                    "price": current_ltp,
                    "discount_pct": 0,
                    "fill_probability": 50,
                    "is_active": True,
                },
                "pullback": {
                    "price": current_ltp,
                    "discount_pct": 0,
                    "fill_probability": 50,
                    "is_active": False,
                },
            },
            "active_entry": "optimal",
            "current_ltp": round(current_ltp, 2) if current_ltp else 0,
            "reason": "Fallback: error in calculation",
            "momentum_state": "STABLE",
            "breakdown": {},
        }
