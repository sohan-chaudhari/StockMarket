from ...utils.logger import setup_logger

logger = setup_logger("signal_generator", level="DEBUG")


def calculate_hysteresis_status(adx_15m: float, is_confirmed: bool, trend_switch_count: int = 0) -> dict:
    try:
        boundaries = [
            {"threshold": 45, "name": "VERY_SHARP"},
            {"threshold": 30, "name": "SHARP"},
            {"threshold": 22, "name": "MODERATE"},
            {"threshold": 18, "name": "WEAK"},
        ]

        min_distance = float("inf")
        current_zone = "SAFE"
        closest_boundary = None

        for bound in boundaries:
            threshold = bound["threshold"]
            distance = abs(adx_15m - threshold)

            if distance < min_distance:
                min_distance = distance
                closest_boundary = bound

                if distance <= 2:
                    current_zone = "DANGER"

        return {
            "is_stable": current_zone == "SAFE",
            "current_zone": current_zone,
            "distance_to_boundary": round(min_distance, 1),
            "closest_threshold": closest_boundary["threshold"] if closest_boundary else 0,
            "zone_name": closest_boundary["name"] if closest_boundary else "RANGING",
            "switch_count": trend_switch_count,
            "risk_of_flip": "HIGH"
            if current_zone == "DANGER"
            else "LOW"
            if min_distance > 5
            else "MEDIUM",
            "required_adx_drop": round(adx_15m - closest_boundary["threshold"] + 2, 1)
            if closest_boundary and adx_15m > closest_boundary["threshold"]
            else 0,
            "last_flip": "3 candles ago",
        }
    except Exception as e:
        logger.error(f"Error calculating hysteresis: {e}")
        return {
            "is_stable": True,
            "current_zone": "SAFE",
            "distance_to_boundary": 0,
            "zone_name": "UNKNOWN",
            "risk_of_flip": "LOW",
        }


def calculate_risk_reward(
    entry_price: float, target: float, stop_loss: float, trend_strength: str
) -> dict:
    try:
        if entry_price == 0:
            return {
                "ratio_str": "N/A",
                "ratio_num": 0,
                "expected_value": 0,
                "win_prob": 0.5,
                "reasoning": ["Invalid entry price (zero)"],
            }

        risk_amount = abs(entry_price - stop_loss)
        reward_amount = abs(target - entry_price)

        if risk_amount == 0:
            ratio_str = "∞:1"
            ratio_num = 999
        else:
            ratio_num = reward_amount / risk_amount
            ratio_str = f"1:{ratio_num:.1f}"

        win_prob_map = {
            "VERY_SHARP": 0.65,
            "SHARP": 0.60,
            "MODERATE": 0.55,
            "WEAK": 0.50,
            "NONE": 0.45,
        }
        win_probability = win_prob_map.get(trend_strength, 0.50)

        expected_value = (win_probability * reward_amount) - (
            (1 - win_probability) * risk_amount
        )

        return {
            "entry_price": round(entry_price, 2),
            "target": round(target, 2),
            "stop_loss": round(stop_loss, 2),
            "risk_amount": round(risk_amount, 2),
            "reward_amount": round(reward_amount, 2),
            "ratio": ratio_str,
            "ratio_number": round(ratio_num, 2),
            "win_probability": round(win_probability, 2),
            "expected_value": round(expected_value, 2),
            "decision": "GO"
            if expected_value > 0
            else "CAUTION"
            if expected_value > -10
            else "AVOID",
        }
    except Exception as e:
        logger.error(f"Error calculating risk-reward: {e}")
        return {
            "entry_price": entry_price,
            "target": target,
            "stop_loss": stop_loss,
            "risk_amount": 0,
            "reward_amount": 0,
            "ratio": "ERROR",
            "win_probability": 0.5,
            "expected_value": 0,
            "decision": "HOLD",
        }


def calculate_exhaustion(adx_15m: float, regime_direction: str = "RANGING") -> dict:
    exhaustion_threshold = 45

    if adx_15m > 45:
        status = "EXHAUSTION"
        risk = f"Trend exhaustion risk — ADX {adx_15m:.1f}"
    elif adx_15m > 25:
        status = "TRENDING"
        risk = f"Trend continuation — ADX {adx_15m:.1f}, direction: {regime_direction}"
    elif adx_15m <= 22:
        status = "RANGING"
        risk = "Market ranging — no strong directional conviction"
    else:
        status = "TRANSITION"
        risk = f"ADX {adx_15m:.1f} — trend borderline, watching for confirmation"

    return {
        "status": status,
        "adx_level": round(adx_15m, 1),
        "exhaustion_threshold": exhaustion_threshold,
        "distance_to_exhaustion": max(round(exhaustion_threshold - adx_15m, 1), 0),
        "risk_description": risk,
    }


def calculate_vix_context(
    current_vix: float,
    implied_move: float,
    chosen_strike_distance: str,
    vix_history: list | None = None,
) -> dict:
    try:
        if current_vix < 12:
            vix_level = "LOW"
            vix_interpretation = "Market calm, low volatility"
            trading_guide = "Favorable for SELL THETA (low premium, steady decay)"
        elif current_vix < 18:
            vix_level = "NORMAL"
            vix_interpretation = "Balanced market conditions"
            trading_guide = "Neutral — flexible between directional and theta strategies"
        elif current_vix < 25:
            vix_level = "HIGH"
            vix_interpretation = "Elevated volatility, traders nervous"
            trading_guide = "Caution — favor BUYING premium or hedging. Spreads are wider."
        else:
            vix_level = "ELEVATED"
            vix_interpretation = "High volatility, increased uncertainty"
            trading_guide = "Distressed — wide bid-ask spreads. Skip marginal setups. Hedge existing positions."

        vix_percentile = 50.0
        vix_trend = "STABLE"
        if vix_history and len(vix_history) >= 5:
            recent_vix = [v for v in vix_history if v > 0]
            if len(recent_vix) >= 5:
                vix_min = min(recent_vix)
                vix_max = max(recent_vix)
                if vix_max > vix_min:
                    vix_percentile = ((current_vix - vix_min) / (vix_max - vix_min)) * 100
                recent_slice = recent_vix[-3:]
                if len(recent_slice) >= 3:
                    if recent_slice[-1] > recent_slice[0] * 1.03:
                        vix_trend = "RISING"
                    elif recent_slice[-1] < recent_slice[0] * 0.97:
                        vix_trend = "FALLING"
                    else:
                        vix_trend = "STABLE"

        distance_points = {
            "ATM": 0,
            "1SD": implied_move / 1.0,
            "2SD": implied_move / 0.67,
            "3SD": implied_move / 0.33,
        }

        distance_value = distance_points.get(chosen_strike_distance, 0)

        if distance_value > implied_move * 2:
            alignment = "CONCERNING"
            alignment_explanation = (
                "Strike chosen is far from expected move — low probability of touch"
            )
        elif distance_value < implied_move * 0.5:
            alignment = "GOOD"
            alignment_explanation = (
                "Strike aligned with expected move — efficient use of capital"
            )
        else:
            alignment = "NEUTRAL"
            alignment_explanation = "Strike positioning acceptable for current volatility"

        return {
            "current_vix": round(current_vix, 2),
            "vix_level": vix_level,
            "vix_interpretation": vix_interpretation,
            "vix_trend": vix_trend,
            "vix_percentile": round(vix_percentile, 1),
            "trading_guide": trading_guide,
            "implied_move": round(implied_move, 0),
            "setup_alignment": alignment,
            "alignment_explanation": alignment_explanation,
            "note": f"VIX is {vix_level.lower()} ({vix_trend.lower()}) — {vix_interpretation}",
        }

    except Exception as e:
        logger.error(f"Error calculating VIX context: {e}")
        return {
            "current_vix": current_vix,
            "vix_level": "UNKNOWN",
            "vix_trend": "STABLE",
            "vix_percentile": 50,
            "trading_guide": "Data unavailable",
            "implied_move": 0,
            "setup_alignment": "UNKNOWN",
            "alignment_explanation": "",
            "note": str(e),
        }


def check_iv_with_structure_override(
    iv_rank, structure_quality, signal_strength, adx, vix
):
    if iv_rank > 80:
        is_trending = adx > 25
        is_elite_structure = structure_quality > 85
        is_strong_signal = signal_strength > 70

        if is_elite_structure and is_strong_signal and is_trending:
            return {
                "decision": "SNIPER_MODE",
                "adjustment": 10,
                "reasoning": f"High IV ({iv_rank:.1f}) JUSTIFIED by elite setup",
                "iv_context": "HIGH_IV_OPPORTUNITY",
            }
        elif structure_quality > 70 and is_trending:
            return {
                "decision": "PROCEED_REDUCED",
                "adjustment": -10,
                "reasoning": f"High IV ({iv_rank:.1f}) with decent setup",
                "iv_context": "HIGH_IV_MODERATE",
            }
        else:
            return {
                "decision": "REJECT",
                "adjustment": -30,
                "reasoning": f"High IV ({iv_rank:.1f}) without strong structure",
                "iv_context": "HIGH_IV_DANGEROUS",
            }
    elif iv_rank > 60:
        return {
            "decision": "PROCEED",
            "adjustment": 0,
            "reasoning": f"Medium IV ({iv_rank:.1f})",
            "iv_context": "NORMAL",
        }
    else:
        return {
            "decision": "BUY_FAVORABLE",
            "adjustment": 10,
            "reasoning": f"Low IV ({iv_rank:.1f})",
            "iv_context": "LOW_IV",
        }


def calculate_adaptive_threshold(vix, days_since_last_trade, current_time, base_threshold=60):
    vix_adj = (
        5 if vix > 20 else (-5 if vix < 12 else 0)
    )
    idle_adj = -5 if days_since_last_trade > 7 else (-3 if days_since_last_trade > 5 else 0)

    hour = current_time.hour
    minute = current_time.minute
    time_adj = 0
    if hour == 14 and minute >= 30:
        time_adj = 3
    elif hour == 9 and minute < 45:
        time_adj = 5

    final_threshold = max(50, min(70, base_threshold + vix_adj + idle_adj + time_adj))
    return {
        "threshold": final_threshold,
        "reasoning": f"VIX Adj: {vix_adj}, Idle Adj: {idle_adj}, Time Adj: {time_adj}",
    }


def calculate_smc_quality(smc_data, global_smc=None, current_price=None):
    if not smc_data:
        return 0
    score = 0
    if smc_data.get("recent_bos_bullish") or smc_data.get("recent_bos_bearish"):
        score += 20
    if smc_data.get("recent_mss_bullish") or smc_data.get("recent_mss_bearish"):
        score += 20
    if smc_data.get("order_blocks"):
        score += 20
    if smc_data.get("fvgs"):
        score += 20

    if global_smc and current_price:
        major_obs = global_smc.get("major_obs", [])
        for ob in major_obs:
            dist_pct = abs(current_price - (ob["top"] + ob["bottom"]) / 2) / current_price
            if dist_pct < 0.01:
                score += 20
                break

    return min(100, score)
