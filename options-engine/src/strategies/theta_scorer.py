"""
Theta Scorer Module
Evaluates market conditions for option selling (Theta harvesting) opportunities.
"""

import logging

logger = logging.getLogger(__name__)


class ThetaScorer:
    def __init__(self):
        # Thresholds for selling
        self.min_iv_rank = 50  # Need high premium to sell
        self.max_adx_strangle = 25  # Need ranging market for strangles
        self.min_vix = 14  # Avoid selling in extremely low volatility (compressed)

    def calculate_theta_opportunity_score(
        self, vix: float, adx: float, iv_rank: float, oi_walls_quality: float
    ) -> dict:
        """
        Calculate theta harvesting opportunity (0-50 points).

        DESIGN INTENT: Theta harvesting is INTENTIONALLY disabled in trending markets.
        This is a safety feature to prevent selling premium in strong directional moves
        which could result in catastrophic losses if the trend accelerates.

        Activation Conditions:
        - Market must be RANGING (ADX < 18) not TRENDING (ADX >= 28)
        - Volatility must be adequate (VIX >= 11, ideally >= 14)
        - IV Rank must be sufficient (>= 50, indicating elevated premium)

        (An OI-wall-concentration gate used to sit here too, requiring
        walls_quality >= 12 — removed 2026-07-15, see note below the IV
        Rank block: two separate live-calibration attempts on that
        threshold both confirmed it can never clear under real NIFTY
        conditions, permanently zeroing this score regardless of how
        favorable VIX/ADX/IV were.)

        Key Change: VIX 11-14 now scores 8 points (not 0).
        Regime Modifier: Recommended=None for trending markets (ADX > 28)
        """
        theta_score = 0
        reasoning_parts = []
        recommended = None

        # 1. VIX Level (0-25 pts)
        vix_points = 0
        if vix >= 18:
            vix_points = 25
            reasoning_parts.append(f"VIX {vix:.1f} (high) = rich premium")
            recommended = "STRANGLE" if adx < 20 else "CREDIT_SPREAD"
        elif vix >= 14:
            vix_points = 15
            reasoning_parts.append(f"VIX {vix:.1f} (medium) = normal premium")
            recommended = "STRANGLE" if adx < 20 else "CREDIT_SPREAD"
        elif vix >= 11:
            vix_points = 8
            reasoning_parts.append(f"VIX {vix:.1f} (low) = light selling")
            recommended = "WIDE_STRANGLE"
        else:
            vix_points = 0
            reasoning_parts.append(f"VIX {vix:.1f} (v.low) = skip selling")

        theta_score += vix_points

        # 2. Market Regime (0-15 pts)
        regime_points = 0
        if adx < 18:
            regime_points = 15
            reasoning_parts.append(f"ADX {adx:.1f} (ranging)")
        elif adx < 22:
            regime_points = 10
            reasoning_parts.append(f"ADX {adx:.1f} (weak trend)")
        elif adx < 28:
            regime_points = 5
            reasoning_parts.append(f"ADX {adx:.1f} (trending)")
            if recommended == "STRANGLE":
                recommended = "CREDIT_SPREAD"
        else:
            regime_points = 0
            reasoning_parts.append(f"ADX {adx:.1f} (strong trend)")
            recommended = None

        theta_score += regime_points

        # 3. IV Rank (0-10 pts)
        iv_points = 0
        if iv_rank < 30:
            iv_points = 0
            theta_score = 0  # Safety override for extreme low IV
            reasoning_parts.append(f"IV Rank {iv_rank:.1f} (v.low) = insufficient")
            recommended = None
        elif iv_rank < 50:
            iv_points = max(0, (iv_rank - 30) * 0.25)  # 0 at iv_rank=30, 5 at iv_rank=50
            theta_score = max(0, theta_score * 0.50)  # 50% penalty instead of zero
            reasoning_parts.append(f"IV Rank {iv_rank:.1f} (low) = 50% penalty")
        elif iv_rank >= 70:
            iv_points = 10
            reasoning_parts.append(f"IV Rank {iv_rank:.1f} (high)")
        else:
            iv_points = 5
            reasoning_parts.append(f"IV Rank {iv_rank:.1f} (medium)")

        theta_score += iv_points

        # 4. OI Wall Check — removed 2026-07-15.
        # The 2026-07-10 recalibration raised this gate from 50 to 12,
        # reasoning "just above the observed ambient ceiling (~9.6)" — but
        # that's backwards for a qualifying threshold: setting it just above
        # the entire observed range means real conditions can still never
        # clear it. Confirmed live 2026-07-15: theta_score was 0.0 on every
        # single cycle (both symbols) despite favorable VIX/ADX/IV, and the
        # real live NIFTY walls_quality computed against the actual cached
        # chain was 8.6 — below the gate, same as every prior sample. Two
        # separate calibration attempts (50, then 12) both failed to ever
        # pass under real NIFTY OI-concentration conditions, which strongly
        # suggests walls_quality just isn't a meaningful gate for this
        # specific score (NIFTY's chain is too strike-distributed for any
        # single wall to hold >=12% of one side's OI in practice) — dropped
        # entirely rather than attempting a third guess at the number.
        # oi_walls_quality is kept as a parameter (unused) so callers don't
        # need to change; not removed to keep this a smaller, auditable diff.
        _ = oi_walls_quality

        return {
            "theta_score": round(theta_score, 1),
            "recommendation": recommended,
            "reasoning": " | ".join(reasoning_parts),
            "details": {
                "vix_points": vix_points,
                "regime_points": regime_points,
                "iv_points": iv_points,
            },
        }
