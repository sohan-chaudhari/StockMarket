from ...utils.logger import setup_logger

logger = setup_logger("signal_generator", level="DEBUG")


def safe_oi_wall(oi_data: dict, key: str, fallback: float) -> float:
    if not isinstance(oi_data, dict):
        return fallback
    val = oi_data.get(key, 0)
    return val if val > 0 else fallback


def lookup_option_data(
    strike: float,
    option_type: str,
    option_chain: list,
    current_vix: float = 0,
    spot_price: float = None,
) -> dict:
    for opt in option_chain or []:
        opt_strike = float(opt.get("strikePrice", 0))
        opt_type = opt.get("optionType", "")
        if abs(opt_strike - strike) < 0.01 and opt_type == option_type:
            # 2026-11-02: `ltp` first (the field the WS/REST pipeline writes),
            # and no magnitude heuristic — the unit is normalised once at the
            # WS boundary so a deep-ITM premium is never divided by 100 here.
            ltp = float(opt.get("ltp", opt.get("lastPrice", 0)) or 0)
            bid = float(opt.get("bidprice", opt.get("bid", ltp * 0.98)) or 0)
            ask = float(opt.get("askPrice", opt.get("ask", ltp * 1.03)) or 0)
            iv = float(opt.get("impliedVolatility", opt.get("iv", current_vix)))
            oi = int(float(opt.get("oi", opt.get("opnInterest", opt.get("openInterest", 0)))))
            ws_ts = opt.get("websocket_ts")
            freshness = "WEBSOCKET_LIVE" if ws_ts else "BATCH_API"
            return {
                "ltp": ltp,
                "bid": bid,
                "ask": ask,
                "iv": iv,
                "oi": oi,
                "freshness": freshness,
                "ws_ts": ws_ts,
            }
    return None
