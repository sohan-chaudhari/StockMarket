"""
Spread Selector Module
Handles strike selection for Credit Spreads (Bull Put / Bear Call) and Strangles.
"""

import logging

logger = logging.getLogger(__name__)


class SpreadSelector:
    def __init__(self):
        self.min_credit_ratio = 0.3  # Min credit as % of strike gap
        self.default_gap = 100  # Nifty strike gap

    def select_credit_spread(
        self, option_chain: list[dict], spread_type: str, oi_wall: float, atr: float = 0
    ) -> dict | None:
        """
        Selects a Sell Leg and a Buy Leg for a Credit Spread.
        spread_type: 'BULL_PUT' or 'BEAR_CALL'
        """
        try:
            if not option_chain:
                return None

            # Ensure oi_wall is a float [Fix Phase 9.7]
            oi_wall = float(oi_wall) if oi_wall is not None else 0.0

            option_type = "PE" if spread_type == "BULL_PUT" else "CE"

            # Filter by option type
            chain = [s for s in option_chain if s["optionType"] == option_type]
            if not chain:
                return None

            # 1. Select the SELL Leg
            # For Bull Put, we want to sell BELOW the Put Wall
            # For Bear Call, we want to sell ABOVE the Call Wall
            sell_leg = None
            if spread_type == "BULL_PUT":
                # Sell leg should be OTM (Strike < Wall)
                # Ensure strikePrice is also float [Fix Phase 9.7]
                sell_candidates = [s for s in chain if float(s["strikePrice"]) <= oi_wall]
                if sell_candidates:
                    # Pick strike closest to wall but underneath it
                    sell_leg = sorted(
                        sell_candidates, key=lambda x: float(x["strikePrice"]), reverse=True
                    )[0]
            else:
                # Bear Call: Sell leg should be OTM (Strike > Wall)
                sell_candidates = [s for s in chain if float(s["strikePrice"]) >= oi_wall]
                if sell_candidates:
                    sell_leg = sorted(sell_candidates, key=lambda x: float(x["strikePrice"]))[0]

            if not sell_leg:
                return None

            # 2. Select the BUY Leg (Hedge)
            # Dynamic Gap: 1.5x ATR or default 100
            dynamic_gap = (
                max(self.default_gap, round(atr * 1.5 / 50) * 50) if atr > 0 else self.default_gap
            )

            buy_leg = None
            target_buy_strike = 0
            if spread_type == "BULL_PUT":
                target_buy_strike = float(sell_leg["strikePrice"]) - dynamic_gap
                buy_candidates = [s for s in chain if float(s["strikePrice"]) <= target_buy_strike]
                if buy_candidates:
                    buy_leg = sorted(
                        buy_candidates, key=lambda x: float(x["strikePrice"]), reverse=True
                    )[0]
            else:
                target_buy_strike = float(sell_leg["strikePrice"]) + dynamic_gap
                buy_candidates = [s for s in chain if float(s["strikePrice"]) >= target_buy_strike]
                if buy_candidates:
                    buy_leg = sorted(buy_candidates, key=lambda x: float(x["strikePrice"]))[0]

            if not buy_leg:
                return None

            return {
                "type": spread_type,
                "sell_leg": sell_leg,
                "buy_leg": buy_leg,
                "strike_gap": abs(float(sell_leg["strikePrice"]) - float(buy_leg["strikePrice"])),
                "net_credit": max(
                    0, float(sell_leg.get("ltp", 0) or 0) - float(buy_leg.get("ltp", 0) or 0)
                ),
            }

        except Exception as e:
            logger.error(f"Error selecting spread: {e}")
            return None

    def select_strangle(
        self, option_chain: list[dict], call_wall: float, put_wall: float, atr: float = 0
    ) -> dict | None:
        """
        Selects a Call and a Put strike for a Short Strangle.
        """
        try:
            if not option_chain:
                return None
            ce_chain = [s for s in option_chain if s.get("optionType") == "CE"]
            pe_chain = [s for s in option_chain if s.get("optionType") == "PE"]
            if not ce_chain or not pe_chain:
                return None

            # Fallback: If walls are missing or too close to spot, use a conservative offset from ATM
            # Dynamic Offset: 2x ATR or default 200
            dynamic_offset = max(200, round(atr * 2.0 / 50) * 50) if atr > 0 else 200
            safety_buffer = max(100, round(atr * 1.0 / 50) * 50) if atr > 0 else 100

            spot = float(option_chain[0].get("spot_price", 0))
            if call_wall < spot:
                call_wall = spot + dynamic_offset
            if put_wall > spot or put_wall == 0:
                put_wall = spot - dynamic_offset

            # Select Call (At least safety_buffer pts above wall/spot)
            ce_candidates = [
                s for s in ce_chain if float(s["strikePrice"]) >= call_wall + safety_buffer
            ]
            sell_ce = (
                sorted(ce_candidates, key=lambda x: float(x["strikePrice"]))[0]
                if ce_candidates
                else None
            )
            if not sell_ce:
                # Fallback: pick ATM-1 strike instead of extreme OTM with no premium
                spot = float(option_chain[0].get("spot_price", 0))
                near_ce = [
                    s for s in ce_chain if abs(float(s["strikePrice"]) - spot) <= dynamic_offset * 2
                ]
                sell_ce = (
                    sorted(near_ce, key=lambda x: abs(float(x["strikePrice"]) - spot))[0]
                    if near_ce
                    else sorted(ce_chain, key=lambda x: float(x["strikePrice"]))[-1]
                )

            # Select Put (At least safety_buffer pts below wall/spot)
            pe_candidates = [
                s for s in pe_chain if float(s["strikePrice"]) <= put_wall - safety_buffer
            ]
            sell_pe = (
                sorted(pe_candidates, key=lambda x: float(x["strikePrice"]), reverse=True)[0]
                if pe_candidates
                else None
            )
            if not sell_pe:
                # Fallback: pick ATM-1 strike instead of extreme OTM with no premium
                spot = float(option_chain[0].get("spot_price", 0))
                near_pe = [
                    s for s in pe_chain if abs(float(s["strikePrice"]) - spot) <= dynamic_offset * 2
                ]
                sell_pe = (
                    sorted(near_pe, key=lambda x: abs(float(x["strikePrice"]) - spot))[0]
                    if near_pe
                    else sorted(pe_chain, key=lambda x: float(x["strikePrice"]))[0]
                )

            if not sell_ce or not sell_pe:
                return None

            return {
                "type": "SHORT_STRANGLE",
                "call_leg": sell_ce,
                "put_leg": sell_pe,
                "total_credit": sell_ce.get("ltp", 0) + sell_pe.get("ltp", 0),
            }
        except Exception as e:
            logger.error(f"Error selecting strangle: {e}")
            return None
