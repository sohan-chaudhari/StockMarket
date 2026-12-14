from datetime import datetime

from src.utils.logger import setup_logger

logger = setup_logger("phase2_analytics", level="DEBUG")


def run_phase2_analytics(cache, reversal_detector, event_detector, current_vix):
    reversal_signal = None
    event_alerts = []

    try:
        if reversal_detector:
            try:
                us_market_data = None
                if cache.global_markets and "sp500" in cache.global_markets:
                    us_market_data = {
                        "SPX": {
                            "change_pct": cache.global_markets["sp500"].get(
                                "change_pct", 0
                            ),
                            "close_18_30": cache.global_markets["sp500"].get(
                                "close_18_30", 0
                            ),
                            "close_06_00": cache.global_markets["sp500"].get("price", 0),
                        }
                    }

                asia_market_data = None
                if cache.global_markets:
                    asia_market_data = {}
                    if "hang_seng" in cache.global_markets:
                        asia_market_data["HSI"] = {
                            "change_pct": cache.global_markets["hang_seng"].get(
                                "change_pct", 0
                            )
                        }
                    if "nikkei" in cache.global_markets:
                        asia_market_data["Nikkei"] = {
                            "change_pct": cache.global_markets["nikkei"].get(
                                "change_pct", 0
                            )
                        }
                    if not asia_market_data:
                        asia_market_data = None

                premium_data = {}
                if cache.gift_nifty_snapshots and isinstance(
                    cache.gift_nifty_snapshots, dict
                ):
                    snap_1830 = cache.gift_nifty_snapshots.get("18:30")
                    snap_0600 = cache.gift_nifty_snapshots.get("06:00")
                    premium_data["premium_18_30"] = (
                        snap_1830.get("premium", 0)
                        if snap_1830 and isinstance(snap_1830, dict)
                        else 0
                    )
                    premium_data["premium_06_00"] = (
                        snap_0600.get("premium", 0)
                        if snap_0600 and isinstance(snap_0600, dict)
                        else 0
                    )
                else:
                    premium_data["premium_18_30"] = 0
                    premium_data["premium_06_00"] = 0

                _p18 = premium_data.get("premium_18_30", 0)
                _p06 = premium_data.get("premium_06_00", 0)
                if _p18 != 0 and _p06 != 0:
                    premium_data["premium_change"] = _p06 - _p18
                else:
                    _live_prem = (
                        cache.gift_nifty_premium
                        if hasattr(cache, "gift_nifty_premium")
                        else 0
                    )
                    premium_data["premium_change"] = _live_prem - _p18 if _p18 != 0 else 0

                reversal_signal = reversal_detector.detect_reversal(
                    us_market_data=us_market_data,
                    asia_market_data=asia_market_data,
                    premium_data=premium_data,
                    iv_rank=current_vix if current_vix else None,
                )
                if reversal_signal:
                    logger.info(
                        f"⚠️ Reversal Detected: {reversal_signal.setup_type} "
                        f"(Probability: {reversal_signal.reversal_probability:.1%})"
                    )
            except Exception as rev_err:
                logger.debug(f"Reversal detector error: {rev_err}")

        if event_detector:
            try:
                current_prices = {}
                if cache.global_markets:
                    current_prices = {
                        "SPX": cache.global_markets.get("sp500", {}).get("price", 0),
                        "HSI": cache.global_markets.get("hang_seng", {}).get("price", 0),
                        "Nikkei": cache.global_markets.get("nikkei", {}).get("price", 0),
                        "Oil": cache.global_markets.get("brent", {}).get("price", 0),
                        "DXY": cache.global_markets.get("dxy", {}).get("price", 0),
                    }

                event_alerts = event_detector.detect_events(
                    current_prices=current_prices, current_time=datetime.now()
                )
                if event_alerts:
                    for event in event_alerts:
                        logger.warning(
                            f"🚨 Event Alert: {event.event_detected} ({event.severity})"
                        )
            except Exception as evt_err:
                logger.debug(f"Event detector error: {evt_err}")

    except Exception as e:
        logger.error(f"⚠️ Phase 2 Analytics Error: {e}")

    return reversal_signal, event_alerts
