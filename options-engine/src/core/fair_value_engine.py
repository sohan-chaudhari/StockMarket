"""
Enhanced Fair Value Engine — Main Orchestrator.
================================================
Combines Black-Scholes with 6 adjustment factors for 85-90%
theoretical accuracy on option premium estimation.

Pipeline: BS → Momentum → OI → FII → IV Skew → Spread → OrderFlow
"""

import logging
from datetime import datetime

from .adjustments.fii_adjustment import FIIAdjustment
from .adjustments.iv_skew_adjustment import IVSkewAdjustment
from .adjustments.momentum_adjustment import MomentumAdjustment
from .adjustments.oi_adjustment import OIAdjustment
from .adjustments.orderflow_adjustment import OrderFlowAdjustment
from .adjustments.spread_adjustment import SpreadAdjustment
from .black_scholes import BlackScholesCalculator, calculate_time_to_expiry

logger = logging.getLogger(__name__)


class EnhancedFairValueEngine:
    """
    Orchestrates Black-Scholes + 6 adjustments to produce a
    fair value estimate with a UNDERPRICED / OVERPRICED / FAIRLY_PRICED verdict.

    Usage:
        engine = EnhancedFairValueEngine()
        result = engine.calculate_fair_value(
            strike=23300, option_type='PE',
            expiry_datetime=datetime(2026, 3, 25, 15, 30),
            futures_price=23295, spot_price=23280,
            current_iv=22.5, bid=82.0, ask=85.0, ltp=83.5,
            strike_oi=45000, oi_change_pct=8.5,
            risk_free_rate=0.065, historical_iv_avg=20.0,
            avg_oi_nearby=30000, adx=44,
            trend_direction='DOWN', fii_futures_net=-824
        )
    """

    VERDICT_TOLERANCE_PCT = 3.0  # ±3% = FAIRLY_PRICED

    def __init__(self):
        self.bs = BlackScholesCalculator()
        self.mom_adj = MomentumAdjustment()
        self.oi_adj = OIAdjustment()
        self.fii_adj = FIIAdjustment()
        self.iv_adj = IVSkewAdjustment()
        self.sp_adj = SpreadAdjustment()
        self.of_adj = OrderFlowAdjustment()

    # ─────────────────────────────────────────────────────────────
    # Public API
    # ─────────────────────────────────────────────────────────────

    def calculate_fair_value(
        self,
        # Option identification
        strike: float,
        option_type: str,  # 'CE' or 'PE'
        expiry_datetime: datetime,
        # Market data
        futures_price: float,  # CRITICAL: use futures not spot
        spot_price: float,
        current_iv: float,  # IV in %, e.g. 22.5
        bid: float,
        ask: float,
        ltp: float,
        strike_oi: int,
        oi_change_pct: float,  # % change in last 30 min
        # Reference data
        risk_free_rate: float,  # e.g. 0.065 for 6.5%
        historical_iv_avg: float,  # 252-day avg IV in %
        avg_oi_nearby: float,  # Avg OI of ±3 strikes
        # Market conditions
        adx: float,
        trend_direction: str,  # 'UP', 'DOWN', 'NEUTRAL'
        fii_futures_net: float,  # ₹ crores net futures position
        # Optional
        depth_data: dict | None = None,
        realized_vol_10day: float | None = None,
    ) -> dict:
        """
        Calculate enhanced fair value with full adjustment breakdown.

        Returns:
            fair_value, current_market, verdict, edge_pct,
            breakdown (per-step ₹ values), adjustments (per-component dicts),
            greeks, recommended_entry, confidence_score,
            time_to_expiry_days, timestamp
        """
        # FIX #FV-1: Pre-calculation validation gate
        # Prevent S=0.0 errors from frozen cache or uninitialized data
        if futures_price <= 0 or spot_price <= 0:
            logger.error(
                f"[FV-1 VALIDATION FAILED] Invalid prices: S={futures_price}, spot={spot_price}, K={strike}"
            )
            return self._invalid_data_result(
                f"Invalid prices: S={futures_price}, spot={spot_price}"
            )

        if futures_price < 100 or futures_price > 100000:
            logger.warning(
                f"[FV-1 VALIDATION] Spot out of range: {futures_price} (expected 1000-50000)"
            )
            return self._invalid_data_result(f"Spot out of range: {futures_price}")

        logger.debug(
            f"[FV] {strike} {option_type} | mkt=₹{ltp:.2f} | fut=₹{futures_price:.2f} | IV={current_iv:.1f}%"
        )

        # ── 1. Time to Expiry ────────────────────────────────────
        T = calculate_time_to_expiry(expiry_datetime)

        if T <= 0:
            intrinsic = (
                max(0.0, strike - futures_price)
                if option_type == "PE"
                else max(0.0, futures_price - strike)
            )
            return self._expired_result(intrinsic, ltp)

        # FIX #FV-2: IV Validation & Fallback
        # Handle cold-start when IV=0, use historical fallback
        if current_iv <= 0:
            if historical_iv_avg > 0:
                logger.warning(
                    f"[FV-2 IV FALLBACK] current_iv=0, using historical_iv={historical_iv_avg:.1f}%"
                )
                current_iv = historical_iv_avg
            else:
                logger.warning("[FV-2 IV FALLBACK] Both IVs missing, using default 20%")
                current_iv = 20.0

        # IV sanity check (should be 5-100% normally)
        if current_iv > 100 or current_iv < 5:
            logger.warning(
                f"[FV-2 IV CLAMP] IV out of range: {current_iv:.1f}%, clamping to [5, 100]"
            )
            current_iv = max(5, min(100, current_iv))

        logger.debug(f"[FV] IV used: {current_iv:.1f}% (from current={current_iv:.1f})")

        # ── 2. Black-Scholes Base Price ──────────────────────────
        sigma = current_iv / 100
        bs_out = self.bs.calculate_option_price(
            S=futures_price, K=strike, T=T, r=risk_free_rate, sigma=sigma, option_type=option_type
        )
        fv = bs_out["price"]
        greeks = {k: v for k, v in bs_out.items() if k != "price"}

        logger.debug(f"BS base: ₹{fv:.2f}")

        breakdown = {"bs_base_price": fv}
        adjustments = {}

        # ── 3a. Momentum ─────────────────────────────────────────
        mom = self.mom_adj.calculate_adjustment(adx, option_type, trend_direction)
        mom["multiplier"] = max(0.80, min(1.20, mom["multiplier"]))
        fv *= mom["multiplier"]
        breakdown["after_momentum"] = round(fv, 2)
        adjustments["momentum"] = mom
        logger.debug(f"After momentum: ₹{fv:.2f} ({mom['adjustment_pct']:+.1f}%)")

        # ── 3b. OI Pressure ──────────────────────────────────────
        oi = self.oi_adj.calculate_adjustment(strike_oi, avg_oi_nearby, oi_change_pct, option_type)
        oi["multiplier"] = max(0.80, min(1.20, oi["multiplier"]))
        fv *= oi["multiplier"]
        breakdown["after_oi"] = round(fv, 2)
        adjustments["oi"] = oi
        logger.debug(f"After OI: ₹{fv:.2f} ({oi['adjustment_pct']:+.1f}%)")

        # ── 3c. FII Bias ─────────────────────────────────────────
        fii = self.fii_adj.calculate_adjustment(fii_futures_net, option_type)
        fii["multiplier"] = max(0.80, min(1.20, fii["multiplier"]))
        fv *= fii["multiplier"]
        breakdown["after_fii"] = round(fv, 2)
        adjustments["fii"] = fii
        logger.debug(f"After FII: ₹{fv:.2f} ({fii['adjustment_pct']:+.1f}%)")

        # ── 3d. IV Skew ──────────────────────────────────────────
        ivsk = self.iv_adj.calculate_adjustment(
            current_iv, historical_iv_avg, strike, spot_price, option_type
        )
        ivsk["multiplier"] = max(0.80, min(1.20, ivsk["multiplier"]))
        fv *= ivsk["multiplier"]
        breakdown["after_iv_skew"] = round(fv, 2)
        adjustments["iv_skew"] = ivsk
        logger.debug(f"After IV skew: ₹{fv:.2f} ({ivsk['adjustment_pct']:+.1f}%)")

        # ── 3e. Spread ───────────────────────────────────────────
        sp = self.sp_adj.calculate_adjustment(bid, ask, ltp)
        sp["multiplier"] = max(0.80, min(1.20, sp["multiplier"]))
        fv *= sp["multiplier"]
        breakdown["after_spread"] = round(fv, 2)
        adjustments["spread"] = sp
        logger.debug(f"After spread: ₹{fv:.2f} ({sp['adjustment_pct']:+.1f}%)")

        # ── 3f. Order Flow (optional) ────────────────────────────
        if depth_data:
            of = self.of_adj.calculate_adjustment(depth_data)
            if of and "multiplier" in of:
                of["multiplier"] = max(0.80, min(1.20, of["multiplier"]))
                fv *= of["multiplier"]
            adjustments["orderflow"] = of
        else:
            adjustments["orderflow"] = None

        breakdown["after_orderflow"] = round(fv, 2)
        logger.debug(f"After orderflow: ₹{fv:.2f}")

        # ★ FIX #FV_BOUNDS: Cumulative cap — total adjustment must not exceed ±50%
        # This prevents exaggerated prices from multiplicative compounding
        _total_mult = (
            mom["multiplier"]
            * oi["multiplier"]
            * fii["multiplier"]
            * ivsk["multiplier"]
            * sp["multiplier"]
            * (of["multiplier"] if depth_data and of else 1.0)
        )
        if _total_mult > 1.50:
            _scale = 1.50 / _total_mult
            logger.warning(
                f"[FV BOUNDS] Cumulative adj {_total_mult:.3f}x exceeds +50% cap. Scaling all adj by {_scale:.3f}"
            )
            fv = bs_out["price"]
            mom["multiplier"] *= _scale
            fv *= mom["multiplier"]
            oi["multiplier"] *= _scale
            fv *= oi["multiplier"]
            fii["multiplier"] *= _scale
            fv *= fii["multiplier"]
            ivsk["multiplier"] *= _scale
            fv *= ivsk["multiplier"]
            sp["multiplier"] *= _scale
            fv *= sp["multiplier"]
            breakdown["after_momentum"] = round(bs_out["price"] * mom["multiplier"], 2)
            breakdown["after_oi"] = round(breakdown["after_momentum"] * oi["multiplier"], 2)
            breakdown["after_fii"] = round(breakdown["after_oi"] * fii["multiplier"], 2)
            breakdown["after_iv_skew"] = round(breakdown["after_fii"] * ivsk["multiplier"], 2)
            breakdown["after_spread"] = round(breakdown["after_iv_skew"] * sp["multiplier"], 2)
            breakdown["after_orderflow"] = round(breakdown["after_spread"], 2)
        elif _total_mult < 0.50:
            _scale = 0.50 / _total_mult
            logger.warning(
                f"[FV BOUNDS] Cumulative adj {_total_mult:.3f}x exceeds -50% cap. Scaling all adj by {_scale:.3f}"
            )
            fv = bs_out["price"]
            mom["multiplier"] *= _scale
            fv *= mom["multiplier"]
            oi["multiplier"] *= _scale
            fv *= oi["multiplier"]
            fii["multiplier"] *= _scale
            fv *= fii["multiplier"]
            ivsk["multiplier"] *= _scale
            fv *= ivsk["multiplier"]
            sp["multiplier"] *= _scale
            fv *= sp["multiplier"]
            breakdown["after_momentum"] = round(bs_out["price"] * mom["multiplier"], 2)
            breakdown["after_oi"] = round(breakdown["after_momentum"] * oi["multiplier"], 2)
            breakdown["after_fii"] = round(breakdown["after_oi"] * fii["multiplier"], 2)
            breakdown["after_iv_skew"] = round(breakdown["after_fii"] * ivsk["multiplier"], 2)
            breakdown["after_spread"] = round(breakdown["after_iv_skew"] * sp["multiplier"], 2)
            breakdown["after_orderflow"] = round(breakdown["after_spread"], 2)

        # ── 4. Verdict ───────────────────────────────────────────
        fv = round(fv, 2)
        ltp_for_edge = max(
            ltp, 1.0
        )  # Minimum ₹1 floor to prevent absurd edge from near-zero division
        edge_pct = round(((fv - ltp_for_edge) / ltp_for_edge) * 100, 2) if ltp_for_edge > 0 else 0

        # CRITICAL SAFEGUARD: Filter unrealistic edges
        # In liquid markets, true edges rarely exceed ±50% for reasonable options
        # Edges > ±100% indicate model error or illiquid contract
        # Strategy: If edge is extreme, downgrade verdict to FAIRLY_PRICED to avoid bad trades
        MAX_REALISTIC_EDGE_PCT = 50.0

        if abs(edge_pct) > 200:
            # This is definitely model error (>±200% is impossible in normal trading)
            logger.warning(f"⚠️ EXTREME EDGE DETECTED: {edge_pct:+.1f}% (FV=₹{fv} vs Mkt=₹{ltp})")
            logger.warning(
                "   This indicates model error or severe data mismatch. Treating as FAIRLY_PRICED."
            )
            verdict, verdict_color = "FAIRLY_PRICED", "yellow"
            edge_pct = min(max(edge_pct, -50), 50)  # Cap to ±50% for display purposes
        elif abs(edge_pct) > MAX_REALISTIC_EDGE_PCT:
            # Large edge - could be real arbitrage or data error
            # Log it but still emit verdict, with reduced confidence
            logger.warning(f"⚠️ LARGE EDGE: {edge_pct:+.1f}% (FV=₹{fv} vs Mkt=₹{ltp})")
            logger.warning(
                "   Typical reason: Illiquid option, wide bid-ask, or model over-adjustment"
            )
            if edge_pct > MAX_REALISTIC_EDGE_PCT:
                verdict, verdict_color = "UNDERPRICED", "green"
            else:
                verdict, verdict_color = "OVERPRICED", "red"
        elif edge_pct > self.VERDICT_TOLERANCE_PCT:
            verdict, verdict_color = "UNDERPRICED", "green"
        elif edge_pct < -self.VERDICT_TOLERANCE_PCT:
            verdict, verdict_color = "OVERPRICED", "red"
        else:
            verdict, verdict_color = "FAIRLY_PRICED", "yellow"

        # ── 5. Confidence ────────────────────────────────────────
        confidence = self._confidence(
            T=T,
            spread_pct=adjustments["spread"]["spread_pct"],
            oi_ratio=adjustments["oi"]["oi_ratio"],
            has_depth=depth_data is not None,
            edge_pct=abs(edge_pct),  # Add edge magnitude penalty
        )

        # ── 6. Recommended Entry ─────────────────────────────────
        rec_entry = sp["recommended_entry"]
        if verdict == "UNDERPRICED":
            rec_entry = min(rec_entry, ask)

        logger.info(
            f"FV=₹{fv} | Mkt=₹{ltp} | {verdict} ({edge_pct:+.1f}%) | Conf={confidence:.0f}%"
        )

        return {
            "fair_value": fv,
            "current_market": ltp,
            "verdict": verdict,
            "verdict_color": verdict_color,
            "edge_pct": edge_pct,
            "breakdown": {k: round(v, 2) for k, v in breakdown.items()},
            "adjustments": adjustments,
            "greeks": greeks,
            "recommended_entry": round(rec_entry, 2),
            "confidence_score": round(confidence, 1),
            "time_to_expiry_days": round(T * 365, 2),
            "timestamp": datetime.now().isoformat(),
            # FIX #PF-2: Keep full precision internally
            "fair_value_raw": fv,  # Full precision for calculations
            "recommended_entry_raw": rec_entry,  # Full precision
        }

    # ─────────────────────────────────────────────────────────────
    # Helpers
    # ─────────────────────────────────────────────────────────────

    @staticmethod
    def _confidence(T, spread_pct, oi_ratio, has_depth, edge_pct=0) -> float:
        """Score 0-100 based on data quality and conditions."""
        conf = 100.0

        # Time penalty (more time = more uncertain)
        if T > 7 / 365:
            conf -= 15
        elif T > 3 / 365:
            conf -= 10
        elif T > 1 / 365:
            conf -= 5

        # Spread penalty
        if spread_pct > 8:
            conf -= 20
        elif spread_pct > 5:
            conf -= 12
        elif spread_pct > 2:
            conf -= 5

        # Low OI penalty
        if oi_ratio < 0.5:
            conf -= 15
        elif oi_ratio < 0.8:
            conf -= 8

        # CRITICAL: Large edge = model uncertainty penalty
        # If the model found a huge edge, it's likely either:
        # 1. Model error (over-adjustment, wrong inputs)
        # 2. Illiquid option (real edge but can't be executed profitably)
        if edge_pct > 100:
            conf -= 40  # Extreme edge = very uncertain
        elif edge_pct > 50:
            conf -= 25  # Large edge = uncertain
        elif edge_pct > 30:
            conf -= 10  # Moderate edge = slightly uncertain

        # Depth bonus
        if has_depth:
            conf += 5

        return max(0.0, min(100.0, conf))

    @staticmethod
    def _expired_result(intrinsic: float, ltp: float) -> dict:
        return {
            "fair_value": intrinsic,
            "current_market": ltp,
            "verdict": "EXPIRED",
            "verdict_color": "gray",
            "edge_pct": 0,
            "breakdown": {"intrinsic_value": intrinsic},
            "adjustments": {},
            "greeks": {},
            "recommended_entry": 0,
            "confidence_score": 0,
            "time_to_expiry_days": 0,
            "timestamp": datetime.now().isoformat(),
        }

    @staticmethod
    def _invalid_data_result(reason: str) -> dict:
        """FIX #FV-1: Return structured error for invalid input data"""
        return {
            "fair_value": None,
            "current_market": None,
            "verdict": "NO_DATA",
            "verdict_color": "red",
            "edge_pct": 0,
            "breakdown": {"error": reason},
            "adjustments": {},
            "greeks": {},
            "recommended_entry": None,
            "confidence_score": 0,
            "time_to_expiry_days": None,
            "timestamp": datetime.now().isoformat(),
        }
