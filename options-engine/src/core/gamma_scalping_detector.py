"""
Gamma Scalping Detection Engine.

Detects when price is in a "gamma pin" zone:
- Near max OI strike (within ±100 points)
- Near expiry (<3 days to expiration)
- Market makers delta-hedging creates price magnetism to the pin strike

In these zones, price oscillates around the max OI strike.
Market makers continuously rehedge their gamma, pulling price back.
Creates perfect opportunity for scalping (buy dips, sell rips ±50-100 pts).

Expected: 4-8 scalp opportunities per day in gamma pin zone.
Profit per scalp: ₹200-1000 depending on volatility and strike distance.
"""


class GammaScalpingDetector:
    """
    Detect gamma pin zones for intraday scalping opportunities.

    Gamma PIN mechanics:
    1. Market makers sell calls at support, buy puts at resistance
    2. As price moves, MMs delta-hedge by buying/selling spot
    3. Price gets pulled back toward strike (magnetism effect)
    4. Results in oscillation ±50-100 pts around max OI strike

    Strategy: Buy at lower band, sell at upper band. Repeat 4-8x.
    Risk: Small (stays within band), Reward: 200-1000 per scalp.
    """

    def __init__(self):
        self.pin_zone_threshold = 100  # How close spot must be to max OI strike
        self.expiry_threshold_days = 3  # Must be this close to expiry

    def detect_gamma_zone(
        self, current_spot: float, option_chain: dict, days_to_expiry: float
    ) -> dict | None:
        """
        Detect if current price is in a gamma pin zone.

        Args:
            current_spot: Current spot price
            option_chain: Full option chain data
            days_to_expiry: Days until expiration (float)

        Returns:
            If gamma zone detected:
            {
                'gamma_pin_strike': int,          # Strike with max OI
                'current_distance': int,          # Pts from pin strike
                'scalp_range_upper': int,         # Upper edge of scalp band
                'scalp_range_lower': int,         # Lower edge of scalp band
                'scalp_range_pts': int,           # ±X pts from pin
                'max_oi_total': int,              # Total OI at pin strike
                'estimated_scalps': int,          # Expected 4-8 per day
                'reasoning': str,                 # Detailed explanation
                'confidence': str,                # 'HIGH', 'MEDIUM', 'LOW'
                'hours_to_expiry': float,         # Hours (more precise)
            }

            If no gamma zone: None
        """

        # ═══════════════════════════════════════════════════════
        # STEP 1: Check Expiry Threshold
        # ═══════════════════════════════════════════════════════

        if days_to_expiry > self.expiry_threshold_days:
            return None  # Too far from expiry, gamma effect weak

        # ═══════════════════════════════════════════════════════
        # STEP 2: Find Strike with Maximum Total OI
        # ═══════════════════════════════════════════════════════

        max_oi = 0
        max_oi_strike = None

        for strike, strike_data in option_chain.items():
            put_oi = strike_data.get("PE", {}).get("oi", 0)
            call_oi = strike_data.get("CE", {}).get("oi", 0)

            total_oi = put_oi + call_oi

            if total_oi > max_oi:
                max_oi = total_oi
                max_oi_strike = strike

        if not max_oi_strike or max_oi == 0:
            return None

        # ═══════════════════════════════════════════════════════
        # STEP 3: Check if Spot is Within Pin Zone
        # ═══════════════════════════════════════════════════════

        distance_from_pin = abs(current_spot - max_oi_strike)

        if distance_from_pin > self.pin_zone_threshold:
            return None  # Too far from gamma pin strike

        # ═══════════════════════════════════════════════════════
        # STEP 4: Calculate Scalp Range (based on expiry)
        # ═══════════════════════════════════════════════════════

        # Closer to expiry = tighter range (gamma increases)
        # Earlier = wider range (gamma gentler)

        if days_to_expiry < 0.25:  # <6 hours
            scalp_range = 25  # Very tight (gamma extremely strong)
        elif days_to_expiry < 0.5:  # <12 hours
            scalp_range = 35
        elif days_to_expiry < 1:  # <1 day
            scalp_range = 50
        else:  # 1-3 days
            scalp_range = 75

        scalp_range_upper = max_oi_strike + scalp_range
        scalp_range_lower = max_oi_strike - scalp_range

        # ═══════════════════════════════════════════════════════
        # STEP 5: Estimate Number of Scalps Today
        # ═══════════════════════════════════════════════════════

        hours_to_expiry = days_to_expiry * 24

        # Base scalps on how much time remains
        if hours_to_expiry < 2:
            estimated_scalps = 12  # Extremely active final hour
        elif hours_to_expiry < 6:
            estimated_scalps = 8  # Very active last 6 hours
        elif hours_to_expiry < 12:
            estimated_scalps = 6  # Active last 12 hours
        else:
            estimated_scalps = 4  # Normal day (1-3 days to expiry)

        # ═══════════════════════════════════════════════════════
        # STEP 6: Confidence Assessment
        # ═══════════════════════════════════════════════════════

        # Higher OI = stronger pin effect (MMs have more hedges)
        if max_oi > 100000:
            base_confidence = "HIGH"
        elif max_oi > 60000:
            base_confidence = "MEDIUM"
        else:
            base_confidence = "LOW"

        # Adjust for distance from pin
        # Closer to pin = higher confidence
        if distance_from_pin > 50:
            if base_confidence == "HIGH":
                base_confidence = "MEDIUM"
            elif base_confidence == "MEDIUM":
                base_confidence = "LOW"

        confidence = base_confidence

        # ═══════════════════════════════════════════════════════
        # STEP 7: Generate Reasoning
        # ═══════════════════════════════════════════════════════

        reasoning = (
            f"🔫 GAMMA PIN ZONE DETECTED:\n"
            f"├─ Pin Strike: ₹{max_oi_strike} (max OI: {max_oi:,} contracts)\n"
            f"├─ Current Price: ₹{int(current_spot)} ({int(distance_from_pin):+d} pts from pin)\n"
            f"├─ Time to Expiry: {days_to_expiry:.1f} days ({hours_to_expiry:.1f} hours)\n"
            f"├─ Scalp Band: ₹{scalp_range_lower}-{scalp_range_upper} (±{scalp_range} pts)\n"
            f"└─ Est. Scalps Today: {estimated_scalps} opportunities\n"
            f"\n💡 STRATEGY: Buy near ₹{scalp_range_lower}, Sell near ₹{scalp_range_upper}\n"
            f"Repeat {estimated_scalps}x. MMs will pull price back to pin ({confidence} confidence)"
        )

        # ═══════════════════════════════════════════════════════
        # RETURN RESULT
        # ═══════════════════════════════════════════════════════

        return {
            "gamma_pin_strike": max_oi_strike,
            "current_distance": int(distance_from_pin),
            "scalp_range_upper": scalp_range_upper,
            "scalp_range_lower": scalp_range_lower,
            "scalp_range_pts": scalp_range,
            "max_oi_total": max_oi,
            "estimated_scalps": estimated_scalps,
            "reasoning": reasoning,
            "confidence": confidence,
            "hours_to_expiry": round(hours_to_expiry, 1),
        }
