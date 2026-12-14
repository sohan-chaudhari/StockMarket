"""
Tuesday Expiry Theta Decay Projector.
======================================
For NIFTY weekly Tuesday expiry, project each strike's expected
premium at 3:30 PM expiry and rank them by selling attractiveness.

Usage:
    projector = TuesdayDecayProjector()
    projections = projector.project_all_strikes(
        current_datetime=datetime.now(),
        expiry_date="2026-03-25",
        strikes_data=[...],
        current_spot=23280,
        expected_spot_tuesday=23100,
        vix=22.5
    )
    print(projector.generate_ui_display(projections))
"""

import logging
from datetime import datetime, timedelta

import numpy as np
import pytz
from scipy.stats import norm

logger = logging.getLogger(__name__)


class TuesdayDecayProjector:
    """
    Projects option premiums to Tuesday 3:30 PM expiry.

    Combines:
    - BS probability of ITM (using expected spot)
    - Time-value exponential decay
    - Liquidity scoring (OI + Volume)
    - Selling-attractiveness scoring (0-100)
    """

    EXPIRY_TIME = "15:30:00"

    # ─────────────────────────────────────────────────────────────
    # Public API
    # ─────────────────────────────────────────────────────────────

    def project_all_strikes(
        self,
        current_datetime: datetime,
        expiry_date: str,  # "YYYY-MM-DD"
        strikes_data: list[dict],  # see docstring
        current_spot: float,
        expected_spot_tuesday: float,
        vix: float,
        risk_free_rate: float = 0.065,
    ) -> list[dict]:
        """
        Project decay for every strike in strikes_data to Tuesday 3:30 PM.

        Each item in strikes_data must have:
            strike, option_type ('CE'/'PE'), ltp, iv (%), theta, oi, volume

        Returns sorted list (highest decay% first).
        """
        ist = pytz.timezone("Asia/Kolkata")
        expiry_dt = datetime.strptime(f"{expiry_date} {self.EXPIRY_TIME}", "%Y-%m-%d %H:%M:%S")
        # Make expiry_dt timezone-aware if current_datetime is timezone-aware
        if current_datetime.tzinfo is not None:
            expiry_dt = ist.localize(expiry_dt)

        remaining_sec = (expiry_dt - current_datetime).total_seconds()

        if remaining_sec <= 0:
            logger.warning("Expiry already passed — no projections")
            return []

        days_to_expiry = remaining_sec / 86400
        T = days_to_expiry / 365

        logger.info(
            f"Projecting {len(strikes_data)} strikes | "
            f"DTE={days_to_expiry:.2f}d | expectedSpot={expected_spot_tuesday}"
        )

        projections = [
            self._project_one(
                sd, T, days_to_expiry, current_spot, expected_spot_tuesday, vix, risk_free_rate
            )
            for sd in strikes_data
        ]

        projections.sort(key=lambda x: x["decay_pct"], reverse=True)
        if projections:
            logger.info(f"Top decay: {projections[0]['decay_pct']:.1f}%")
        return projections

    def compute_decay_map(
        self,
        spot: float,
        strike: float,
        option_type: str,
        ltp: float,
        bid: float = 0,
        ask: float = 0,
        iv: float = 0,
        expiry=None,
        current_spot: float = None,
        days_to_expiry: float = None,
        option_chain: list = None,
    ) -> dict:
        """
        Single-strike decay projection to Tuesday 3:30 PM expiry.
        Used by enrichment.py during signal generation.
        """
        ist = pytz.timezone("Asia/Kolkata")
        now = datetime.now(ist)
        if expiry is None:
            weekday = now.weekday()
            days_ahead = (7 - weekday) % 7
            if days_ahead == 0:
                days_ahead = 7
            expiry_dt = now.replace(hour=15, minute=30, second=0, microsecond=0) + timedelta(days=days_ahead)
        else:
            expiry_dt = expiry

        if days_to_expiry is None:
            remaining_sec = (expiry_dt - now).total_seconds()
            if remaining_sec <= 0:
                return {"error": "expiry_passed", "decay_pct": 0}
            days_to_expiry = remaining_sec / 86400

        _cs = current_spot if current_spot else spot
        sd = {
            "strike": strike,
            "option_type": option_type,
            "ltp": ltp,
            "iv": iv * 100 if iv < 1 else iv,
            "theta": 0,
            "oi": 0,
            "volume": 0,
        }
        if option_chain:
            for opt in option_chain:
                if float(opt.get("strikePrice", 0)) == strike and opt.get("optionType", "") == option_type:
                    sd["theta"] = float(opt.get("theta", 0))
                    sd["oi"] = int(float(opt.get("oi", opt.get("openInterest", 0))))
                    sd["volume"] = int(float(opt.get("volume", opt.get("vol", 0))))
                    break

        T = days_to_expiry / 365
        proj = self._project_one(sd, T, days_to_expiry, spot, spot, iv, 0.065)

        return {
            "decay_pct": proj["decay_pct"],
            "current_premium": proj["current_premium"],
            "tuesday_premium": proj["tuesday_premium"],
            "selling_score": proj["selling_score"],
            "prob_itm": proj["prob_itm"],
            "recommendation": proj["recommendation"],
            "days_to_expiry": proj["days_to_expiry"],
            "strike": strike,
            "option_type": option_type,
        }

    def get_filtered_opportunities(
        self,
        projections: list[dict],
        itm_threshold: float = 0.20,
        decay_threshold: float = None,
        top_n: int = 5,
    ) -> list[dict]:
        """
        Return top opportunities filtered by ITM prob and decay %, sorted by decay%.

        Args:
            projections: List of projection dicts from project_all_strikes()
            itm_threshold: Max ITM prob (0.20 = 20%, 0.50 = 50%, None = no filter)
            decay_threshold: Min decay % (0.60 = 60%, 0.80 = 80%, None = no minimum)
            top_n: Number of opportunities to return (default 5)

        Returns:
            List of top opportunities sorted by decay_pct (highest first)
        """
        candidates = projections.copy()

        # Filter by ITM probability
        if itm_threshold is not None:
            candidates = [p for p in candidates if p["prob_itm"] <= (itm_threshold * 100)]

        # Filter by decay percentage
        if decay_threshold is not None:
            candidates = [p for p in candidates if p["decay_pct"] >= (decay_threshold * 100)]

        # Sort by decay percentage (highest first)
        candidates.sort(key=lambda x: x["decay_pct"], reverse=True)

        # Return top N
        return candidates[:top_n]

    def generate_filtered_display(
        self,
        projections: list[dict],
        itm_threshold: float = 0.20,
        decay_threshold: float = None,
        top_n: int = 5,
        filter_name: str = "Best Risk/Reward Opportunities",
    ) -> str:
        """Return formatted display of filtered opportunities."""
        filtered = self.get_filtered_opportunities(
            projections, itm_threshold, decay_threshold, top_n
        )

        sep = "─" * 95
        out = [
            f"┌{sep}┐",
            f"│{f'  {filter_name}':^95}│",
        ]

        # Show active filters
        filter_info = []
        if itm_threshold is not None:
            filter_info.append(f"ITM < {itm_threshold * 100:.0f}%")
        if decay_threshold is not None:
            filter_info.append(f"Decay > {decay_threshold * 100:.0f}%")

        if filter_info:
            filter_str = " • ".join(filter_info)
            out.append(f"│{'  Filters: ' + filter_str:^95}│")

        out += [
            f"├{sep}┤",
            f"│ {'Strike':8} {'Current':>8} {'Tuesday':>10} {'Decay%':>8} {'ITM%':>7} {'Score':>6} {'Rating':>15} │",
            f"├{sep}┤",
        ]

        if not filtered:
            out.append(f"│{'  No opportunities match filters — adjust parameters and retry':^95}│")
        else:
            for p in filtered:
                label = f"{p['strike']} {p['option_type']}"
                stars = self._stars(p["selling_score"])
                out.append(
                    f"│ {label:8} "
                    f"₹{p['current_premium']:>6.1f}   "
                    f"₹{p['tuesday_premium']:>8.1f}   "
                    f"{p['decay_pct']:>6.1f}%   "
                    f"{p['prob_itm']:>5.1f}%   "
                    f"{p['selling_score']:>4}   "
                    f"{stars:>15} │"
                )

        out += [
            f"├{sep}┤",
            f"│{'  ✅ ATM strikes (low ITM prob) + high decay = optimal risk/reward':^95}│",
            f"└{sep}┘",
        ]
        return "\n".join(out)

    def generate_ui_display(self, projections: list[dict], top_n: int = 10) -> str:
        """Return a formatted ASCII table of top theta opportunities."""
        sep = "─" * 90
        out = [
            f"┌{sep}┐",
            f"│{'  TUESDAY EXPIRY THETA DECAY — Top Farming Opportunities':^90}│",
            f"├{sep}┤",
            f"│ {'Strike':8} {'Current':>8} {'Tuesday':>10} {'Decay':>8} {'ITM%':>7} {'Score':>6} {'Rating':>12} │",
            f"├{sep}┤",
        ]
        for p in projections[:top_n]:
            label = f"{p['strike']} {p['option_type']}"
            stars = self._stars(p["selling_score"])
            out.append(
                f"│ {label:8} "
                f"₹{p['current_premium']:>6.1f}   "
                f"₹{p['tuesday_premium']:>8.1f}   "
                f"{p['decay_pct']:>5.1f}%   "
                f"{p['prob_itm']:>5.1f}%   "
                f"{p['selling_score']:>4}   "
                f"{stars:>12} │"
            )
        out += [
            f"├{sep}┤",
            f"│{'  Optimal theta decay profile: strikes with 3-star rating (high decay, low ITM risk)':^90}│",
            f"└{sep}┘",
        ]
        return "\n".join(out)

    # ─────────────────────────────────────────────────────────────
    # Per-strike projection
    # ─────────────────────────────────────────────────────────────

    def _project_one(
        self,
        sd: dict,
        T: float,
        days_to_expiry: float,
        current_spot: float,
        expected_spot: float,
        vix: float,
        risk_free_rate: float,
    ) -> dict:
        strike = sd["strike"]
        option_type = sd["option_type"]
        current_prem = float(sd["ltp"])
        iv = float(sd["iv"]) / 100
        theta = float(sd.get("theta", 0))
        oi = int(float(sd.get("oi", 0)))  # FIX: Handle string floats
        volume = int(float(sd.get("volume", 0)))  # FIX: Handle string floats

        # ── Probability ITM using expected spot ──────────────────
        prob_itm = self._prob_itm(expected_spot, strike, T, iv, risk_free_rate, option_type)

        # ── Expected intrinsic at expiry ─────────────────────────
        if option_type == "PE":
            exp_intrinsic = max(0.0, strike - expected_spot)
        else:
            exp_intrinsic = max(0.0, expected_spot - strike)

        # ── Time-value decay ─────────────────────────────────────
        current_intrinsic = (
            max(0.0, strike - current_spot)
            if option_type == "PE"
            else max(0.0, current_spot - strike)
        )
        current_tv = max(0.0, current_prem - current_intrinsic)
        remaining_tv = self._decay_tv(current_tv, days_to_expiry, theta, current_prem)

        tuesday_prem = max(0.5, exp_intrinsic + remaining_tv)

        # ── Metrics ──────────────────────────────────────────────
        decay_amount = current_prem - tuesday_prem
        decay_pct = (decay_amount / current_prem) * 100 if current_prem > 0 else 0

        liq_score = self._liquidity_score(oi, volume)
        sell_score = self._selling_score(decay_pct, prob_itm, liq_score, current_prem)
        rec = self._recommendation(sell_score, prob_itm)

        return {
            "strike": strike,
            "option_type": option_type,
            "current_premium": round(current_prem, 2),
            "tuesday_premium": round(tuesday_prem, 2),
            "decay_amount": round(decay_amount, 2),
            "decay_pct": round(decay_pct, 1),
            "theta_per_day": theta,
            "prob_itm": round(prob_itm, 1),
            "expected_intrinsic": round(exp_intrinsic, 2),
            "time_value_remaining": round(remaining_tv, 2),
            "liquidity_score": liq_score,
            "selling_score": sell_score,
            "recommendation": rec,
            "days_to_expiry": round(days_to_expiry, 2),
            "oi": oi,
            "volume": volume,
        }

    # ─────────────────────────────────────────────────────────────
    # Math helpers
    # ─────────────────────────────────────────────────────────────

    @staticmethod
    def _prob_itm(S: float, K: float, T: float, sigma: float, r: float, option_type: str) -> float:
        """BS-based probability of expiring ITM (%)."""
        if T <= 0 or sigma <= 0:
            return (
                100.0
                if ((option_type == "PE" and S < K) or (option_type == "CE" and S > K))
                else 0.0
            )
        try:
            d1 = (np.log(S / K) + (r + 0.5 * sigma**2) * T) / (sigma * np.sqrt(T))
            d2 = d1 - sigma * np.sqrt(T)
            if option_type == "PE":
                return norm.cdf(-d2) * 100
            else:
                return norm.cdf(d2) * 100
        except Exception:
            return 50.0

    @staticmethod
    def _decay_tv(tv: float, days: float, theta: float, prem: float) -> float:
        """
        Estimate remaining time value at Tuesday 3:30 PM.
        Uses accelerating decay multiplier near expiry.
        """
        if days < 0.25:
            mult = 0.10
        elif days < 0.5:
            mult = 0.20
        elif days < 1.0:
            mult = 0.30
        elif days < 2.0:
            mult = 0.50
        elif days < 3.0:
            mult = 0.70
        else:
            # >3 days: exponential with theta
            try:
                mult = np.exp(theta * days / (prem + 1e-6))
                mult = max(0.0, min(1.0, mult))
            except Exception:
                mult = 0.70
        return max(0.0, tv * mult)

    # ─────────────────────────────────────────────────────────────
    # Scoring
    # ─────────────────────────────────────────────────────────────

    @staticmethod
    def _liquidity_score(oi: int, volume: int) -> int:
        score = 0
        # OI (0-60)
        if oi >= 40000:
            score += 60
        elif oi >= 25000:
            score += 45
        elif oi >= 10000:
            score += 30
        elif oi >= 5000:
            score += 15
        else:
            score += 5
        # Volume (0-40)
        if volume >= 15000:
            score += 40
        elif volume >= 8000:
            score += 30
        elif volume >= 3000:
            score += 20
        elif volume >= 1000:
            score += 10
        else:
            score += 5
        return min(100, score)

    @staticmethod
    def _selling_score(decay_pct: float, prob_itm: float, liq_score: int, prem: float) -> int:
        score = 0
        # Decay component (0-40)
        if decay_pct >= 85:
            score += 40
        elif decay_pct >= 75:
            score += 35
        elif decay_pct >= 65:
            score += 28
        elif decay_pct >= 50:
            score += 20
        else:
            score += 10
        # ITM prob (0-35, lower = better)
        if prob_itm <= 10:
            score += 35
        elif prob_itm <= 20:
            score += 28
        elif prob_itm <= 30:
            score += 20
        elif prob_itm <= 40:
            score += 12
        else:
            score += 5
        # Liquidity (0-15)
        score += int(liq_score * 0.15)
        # Premium adequacy (0-10)
        if prem >= 30:
            score += 10
        elif prem >= 15:
            score += 7
        elif prem >= 8:
            score += 4
        else:
            score += 2
        return min(100, score)

    @staticmethod
    def _recommendation(score: int, prob_itm: float) -> str:
        if score >= 85 and prob_itm <= 15:
            return "EXCELLENT_SELL"
        if score >= 85:
            return "GOOD_SELL"
        if score >= 70:
            return "GOOD_SELL"
        if score >= 55:
            return "MODERATE_SELL"
        if score >= 40:
            return "RISKY"
        return "AVOID"

    @staticmethod
    def _stars(score: int) -> str:
        if score >= 85:
            return "[***] EXCELLENT"
        if score >= 70:
            return "[**]  GOOD"
        if score >= 55:
            return "[*]   MODERATE"
        return "      AVOID"
