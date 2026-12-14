"""
Weighted Put-Call Ratio Calculator.

Weights strikes by distance from ATM to produce more accurate sentiment:
- Closer strikes to ATM get higher weight (more likely to affect price)
- Far OTM strikes get lower weight (less relevant for immediate direction)

Formula: Weighted PCR = Σ(Put OI × Weight) / Σ(Call OI × Weight)
Where Weight = 1 / (1 + Distance from ATM / 100)

Traditional PCR treats all strikes equally.
Weighted PCR gives more importance to strikes that actually matter (near-ATM).
"""

from src.utils.logger import setup_logger

logger = setup_logger(__name__)


class WeightedPCRCalculator:
    """
    Calculate weighted PCR for more accurate market sentiment.

    Traditional metrics:
    - Raw PCR: Simple OI ratio (all strikes equal weight)
    - Problem: Far OTM puts (max pain protection) vs near-ATM puts (real hedging)

    Weighted PCR solution:
    - ATM strike: weight = 1.0 (maximum importance)
    - 100 pts away: weight = 0.5
    - 200 pts away: weight = 0.33
    - 500+ pts away: weight ≈ 0.2 or less

    Interpretation:
    - PCR > 1.2: Bearish (puts dominating near ATM)
    - PCR 0.8-1.2: Neutral
    - PCR < 0.8: Bullish (calls dominating near ATM)
    """

    def __init__(self):
        self.min_weight = 0.1  # Don't completely ignore far OTM

    def calculate_weighted_pcr(self, option_chain: dict, atm_strike: int) -> dict:
        """
        Calculate weighted PCR.

        Args:
            option_chain: Full option chain data
                {
                    23000: {'PE': {'oi': 48000, ...}, 'CE': {'oi': 25000, ...}},
                    23050: {'PE': {...}, 'CE': {...}},
                    ...
                }
            atm_strike: Current ATM strike (center of weight calculation)

        Returns:
            {
                'weighted_pcr': float,       # Main metric (2 decimals)
                'raw_pcr': float,            # Traditional PCR (for comparison)
                'interpretation': str,       # Human-readable explanation
                'put_weighted_oi': int,      # Weighted sum of put OI
                'call_weighted_oi': int,     # Weighted sum of call OI
                'skew_direction': str,       # 'BEARISH', 'BULLISH', or 'NEUTRAL'
                'pcr_difference': float,     # (weighted_pcr - raw_pcr)
                'atm_put_oi': int,           # Put OI at ATM (most relevant)
                'atm_call_oi': int,          # Call OI at ATM (most relevant)
            }
        """

        # ═══════════════════════════════════════════════════════
        # STEP 1a: Find Closest Strike to ATM Reference
        # ═══════════════════════════════════════════════════════

        # atm_strike might be a float (22713.1), but actual strikes are integers (23000, 22950, etc)
        # Find the strike closest to our ATM reference
        closest_atm_strike = None
        closest_distance = float("inf")

        for strike in option_chain.keys():
            distance = abs(strike - atm_strike)
            if distance < closest_distance:
                closest_distance = distance
                closest_atm_strike = strike

        # DEBUG: Check if OI data exists
        if option_chain:
            sample_strike_data = list(option_chain.values())[0]
            sample_pe_oi = sample_strike_data.get("PE", {}).get("oi")
            sample_ce_oi = sample_strike_data.get("CE", {}).get("oi")
            logger.info(
                f"🔗 PCR Calculator: Chain={len(option_chain)} strikes, closest={closest_atm_strike}, "
                f"PE_OI={sample_pe_oi}, CE_OI={sample_ce_oi}"
            )

        # ═══════════════════════════════════════════════════════
        # STEP 1b: Calculate Weight for Each Strike
        # ═══════════════════════════════════════════════════════

        put_weighted_oi = 0.0
        call_weighted_oi = 0.0

        total_put_oi = 0
        total_call_oi = 0

        atm_put_oi = 0
        atm_call_oi = 0

        for strike, strike_data in option_chain.items():
            # Distance from ATM
            distance = abs(strike - atm_strike)

            # Weight formula: Inverse distance weighting
            # Higher weight for closer strikes
            # Weight = 1 / (1 + distance/100)
            weight = 1.0 / (1.0 + (distance / 100.0))

            # Ensure minimum weight
            weight = max(weight, self.min_weight)

            # Get OI values
            put_oi = strike_data.get("PE", {}).get("oi", 0)
            call_oi = strike_data.get("CE", {}).get("oi", 0)

            # Apply weight to OI
            put_weighted_oi += put_oi * weight
            call_weighted_oi += call_oi * weight

            # Track raw totals (for raw PCR)
            total_put_oi += put_oi
            total_call_oi += call_oi

            # Track ATM - use closest strike we found in Step 1a
            # FIX: Use close() comparison for float equality instead of ==
            if (
                closest_atm_strike is not None
                and abs(float(strike) - float(closest_atm_strike)) < 0.01
            ):
                atm_put_oi = put_oi
                atm_call_oi = call_oi
                logger.debug(f"✅ ATM Strike Matched: {strike} | PE_OI={put_oi}, CE_OI={call_oi}")

        # ═══════════════════════════════════════════════════════
        # STEP 2: Calculate PCRs
        # ═══════════════════════════════════════════════════════

        # Weighted PCR
        if call_weighted_oi > 0:
            weighted_pcr = put_weighted_oi / call_weighted_oi
        else:
            weighted_pcr = 0.0

        # Raw PCR (for comparison and context)
        if total_call_oi > 0:
            raw_pcr = total_put_oi / total_call_oi
        else:
            raw_pcr = 0.0

        # ═══════════════════════════════════════════════════════
        # STEP 3: Determine Skew Direction
        # Uses option-writer perspective:
        #   PCR > 1.2 = more puts = put sellers dominate = Bullish for underlying
        #   PCR < 0.8 = more calls = call sellers dominate = Bearish for underlying
        # ═══════════════════════════════════════════════════════

        if weighted_pcr > 1.2:
            skew_direction = "BULLISH"
        elif weighted_pcr < 0.8:
            skew_direction = "BEARISH"
        else:
            skew_direction = "NEUTRAL"

        # ═══════════════════════════════════════════════════════
        # STEP 4: Generate Interpretation
        # ═══════════════════════════════════════════════════════

        interpretation = f"Weighted PCR: {weighted_pcr:.2f} (vs Raw: {raw_pcr:.2f})"

        if skew_direction == "BULLISH":
            interpretation += " → PCR > 1.2: BULLISH (put sellers dominating)"
        elif skew_direction == "BEARISH":
            interpretation += " → PCR < 0.8: BEARISH (call sellers dominating)"
        else:
            interpretation += " → NEUTRAL SENTIMENT"

        # Compare difference between weighted and raw
        pcr_diff = weighted_pcr - raw_pcr

        if abs(pcr_diff) > 0.15:
            if pcr_diff > 0:
                interpretation += f" | Puts CONCENTRATED near ATM (diff: +{pcr_diff:.2f})"
            else:
                interpretation += f" | Calls CONCENTRATED near ATM (diff: {pcr_diff:.2f})"

        # ATM-specific insights
        if atm_put_oi > 0:
            atm_pcr = atm_call_oi / atm_put_oi if atm_put_oi > 0 else 999
            interpretation += (
                f" | ATM Put/Call: {atm_put_oi:,}/{atm_call_oi:,} (ratio: {atm_pcr:.2f})"
            )

        # ═══════════════════════════════════════════════════════
        # RETURN RESULT
        # ═══════════════════════════════════════════════════════

        return {
            "weighted_pcr": round(weighted_pcr, 2),
            "raw_pcr": round(raw_pcr, 2),
            "interpretation": interpretation,
            "put_weighted_oi": int(round(put_weighted_oi, 0)),
            "call_weighted_oi": int(round(call_weighted_oi, 0)),
            "skew_direction": skew_direction,
            "pcr_difference": round(pcr_diff, 2),
            "atm_put_oi": atm_put_oi,
            "atm_call_oi": atm_call_oi,
        }
