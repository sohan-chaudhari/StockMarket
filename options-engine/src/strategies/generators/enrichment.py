from datetime import datetime, timedelta

import pytz

from ...core.expiry_calendar import ExpiryCalendar
from ...utils.logger import setup_logger
from ..utils.option_lookup import lookup_option_data

logger = setup_logger("signal_generator", level="DEBUG")


def is_expiry_today(angelone_client, index_symbol: str, current_date: datetime) -> bool:
    try:
        if not angelone_client:
            logger.debug("AngelOne client not available, using fallback ExpiryCalendar")
            return (
                ExpiryCalendar.is_expiry_today(index_symbol, current_date)
                if ExpiryCalendar
                else False
            )

        active_expiries = angelone_client.get_active_expiries(index_symbol)
        if not active_expiries:
            logger.debug(f"No active expiries found for {index_symbol}")
            return False

        today_str = current_date.strftime("%d%b%Y").upper()

        is_today_expiry = today_str in active_expiries
        logger.info(
            f"[EXPIRY CHECK] {index_symbol}: today={today_str}, active_expiries={active_expiries}, is_expiry_today={is_today_expiry}"
        )

        return is_today_expiry
    except Exception as e:
        logger.warning(f"Error checking expiry dynamically: {e}. Falling back to calendar.")
        return (
            ExpiryCalendar.is_expiry_today(index_symbol, current_date)
            if ExpiryCalendar
            else False
        )


def enrich_with_fair_value(
    td_projector,
    angelone_client,
    result: dict,
    top_opp: dict,
    regime_data: dict,
    fii_data: dict,
    current_vix: float,
    option_chain: list,
    active_symbol: str = "NIFTY",
    current_spot: float = None,
    gift_nifty_ltp: float = None,
) -> dict:
    try:
        expiry_dt = None
        strike = float(top_opp.get("strike", 0))
        option_type = top_opp.get("type", "PE")
        ltp = float(top_opp.get("ltp", 0))

        if current_spot and current_spot > 0:
            spot = current_spot
            logger.debug(f"[FV] Using current_spot parameter: {spot:.2f}")
        elif result.get("current_spot"):
            spot = float(result["current_spot"])
            logger.debug(f"[FV] Using result['current_spot']: {spot:.2f}")
        elif top_opp.get("spot") and float(top_opp.get("spot", 0)) > 0:
            spot = float(top_opp.get("spot"))
            logger.debug(f"[FV] Using top_opp['spot'] (may be stale): {spot:.2f}")
        else:
            spot = float(regime_data.get("price", 0))
            if spot > 0:
                logger.debug(f"[FV] Using regime_data price (outdated): {spot:.2f}")
            else:
                logger.warning("[FV] No valid spot price available")

        if spot <= 0:
            logger.error("Invalid spot price for Fair Value calculation")
            return result

        opt_data = lookup_option_data(
            strike, option_type, option_chain, current_vix, spot_price=spot
        )
        if opt_data:
            ltp = opt_data["ltp"]
            bid = opt_data["bid"]
            ask = opt_data["ask"]
            iv_pct = opt_data["iv"]
            strike_oi = opt_data["oi"]
            logger.debug(
                f"[FV] {strike}{option_type} | all inputs from single chain ({opt_data['freshness']}) | "
                f"LTP=₹{ltp:.2f} Bid=₹{bid:.2f} Ask=₹{ask:.2f} IV={iv_pct:.1f}% OI={strike_oi}"
            )
        else:
            ltp = float(top_opp.get("ltp", ltp))
            bid = float(top_opp.get("bidprice", ltp * 0.98))
            ask = float(top_opp.get("askprice", ltp * 1.02))
            iv_pct = float(top_opp.get("iv", current_vix))
            strike_oi = int(float(top_opp.get("oi", 0)))
            logger.debug(
                f"[FV] {strike}{option_type} | chain lookup MISS, using top_opp fallback | "
                f"LTP=₹{ltp:.2f}"
            )

        ist = pytz.timezone("Asia/Kolkata")
        now = datetime.now(ist)

        index_symbol = active_symbol if active_symbol else "NIFTY"
        next_expiry = (
            ExpiryCalendar.get_next_expiry_date(index_symbol, now) if ExpiryCalendar else None
        )

        if next_expiry:
            expiry_dt = next_expiry
            logger.debug(
                f"Expiry Target: {expiry_dt.strftime('%A %B %d, %H:%M %Z')} for {index_symbol}"
            )
        else:
            weekday = now.weekday()
            if weekday == 0:
                is_market_closed = now.hour > 15 or (now.hour == 15 and now.minute >= 30)
                days_ahead = (
                    7 if is_market_closed else 0
                )
            else:
                days_ahead = (7 - weekday) % 7
                if days_ahead == 0:
                    days_ahead = 7

            expiry_dt = now.replace(hour=15, minute=30, second=0, microsecond=0) + timedelta(
                days=days_ahead
            )

        if td_projector:
            logger.debug("[FV-FLOW] TuesdayDecayProjector is AVAILABLE — computing decay map")
            try:
                # expiry_dt may come back naive or aware depending on which branch
                # produced it (ExpiryCalendar returns naive; the manual fallback
                # above returns aware, derived from `now`) — normalize both sides
                # to naive before subtracting so this never raises regardless of
                # tzinfo mismatch.
                _expiry_naive = expiry_dt.replace(tzinfo=None) if expiry_dt.tzinfo else expiry_dt
                _now_naive = now.replace(tzinfo=None) if now.tzinfo else now
                decay_analysis = td_projector.compute_decay_map(
                    spot=spot,
                    strike=strike,
                    option_type=option_type,
                    ltp=ltp,
                    bid=bid,
                    ask=ask,
                    iv=iv_pct,
                    expiry=expiry_dt,
                    current_spot=spot,
                    days_to_expiry=(_expiry_naive - _now_naive).days,
                    option_chain=option_chain,
                )
            except Exception as e:
                logger.error(f"[FV] TuesdayDecayProjector failed: {e}")
                decay_analysis = {}
        else:
            logger.debug("[FV-FLOW] TuesdayDecayProjector is NOT available — skipping decay map")
            decay_analysis = {}

        result["fair_value_analysis"] = {
            "expiry_date": expiry_dt.strftime("%Y-%m-%d %H:%M") if expiry_dt else "UNKNOWN",
            "bs_spot_used": round(spot, 2),
            "strike": strike,
            "option_type": option_type,
            "ltp": round(ltp, 2),
            "bid": round(bid, 2),
            "ask": round(ask, 2),
            "iv": round(iv_pct, 2),
            "market_price_note": (
                "PRE-MARKET / STALE" if ltp == 0 else "LIVE" if opt_data and opt_data.get("freshness") == "WEBSOCKET_LIVE" else "API_BATCH"
            ),
            "strike_oi": strike_oi,
        }

        if decay_analysis:
            result["fair_value_analysis"]["decay"] = decay_analysis

        # Multi-strike projection for expiry day dashboard
        if td_projector and is_expiry_today(angelone_client, active_symbol, now):
            try:
                _strikes_data = []
                for opt in (option_chain or []):
                    _strike = float(opt.get("strikePrice", 0))
                    _type = opt.get("optionType", "")
                    if _strike > 0 and _type in ("CE", "PE"):
                        _iv = float(opt.get("impliedVolatility", opt.get("iv", current_vix)))
                        _ltp = float(opt.get("ltp", opt.get("lastPrice", 0)))
                        _strikes_data.append({
                            "strike": _strike,
                            "option_type": _type,
                            "ltp": _ltp,
                            "iv": _iv * 100 if _iv < 1 else _iv,
                            "theta": float(opt.get("theta", 0)),
                            "oi": int(float(opt.get("oi", opt.get("openInterest", 0)))),
                            "volume": int(float(opt.get("volume", opt.get("tradeVolume", 0)))),
                        })
                if _strikes_data:
                    projections = td_projector.project_all_strikes(
                        current_datetime=now,
                        expiry_date=expiry_dt.strftime("%Y-%m-%d"),
                        strikes_data=_strikes_data,
                        current_spot=spot,
                        expected_spot_tuesday=spot,
                        vix=current_vix,
                    )
                    result["tuesday_decay_projection"] = {
                        "all_projections": projections,
                        "expiry_date": expiry_dt.strftime("%Y-%m-%d"),
                        "total_strikes_analyzed": len(_strikes_data),
                        # 2026-11-03: lets the UI tell "new selection snapshot"
                        # from "same snapshot, newer live prices" — the decay
                        # table re-selects its rows only on a new generation.
                        "generated_at": datetime.now(
                            pytz.timezone("Asia/Kolkata")
                        ).isoformat(timespec="seconds"),
                    }
                    logger.info(
                        f"[DECAY] Multi-strike projection: {len(projections)} strikes "
                        f"on {expiry_dt.strftime('%Y-%m-%d')}"
                    )
            except Exception as e:
                logger.warning(f"[DECAY] Multi-strike projection failed (non-fatal): {e}")

        return result

    except Exception as e:
        logger.error(f"Error in fair value enrichment: {e}")
        import traceback
        logger.error(traceback.format_exc())
        return result
