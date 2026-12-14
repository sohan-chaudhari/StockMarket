"""
Black-Scholes Option Pricing Model with Full Greeks Suite.
==========================================================
Supports European Call/Put pricing, implied volatility solving,
and second-order Greeks (charm, vanna, vomma).

Key Design Decisions:
  - Uses FUTURES price (not spot) for S — avoids carry-cost error
  - Calendar time (365 days) not trading days for T
  - Newton-Raphson IV solver with clamping (1%-500%)
"""

from datetime import datetime
from typing import Literal

import numpy as np
import pytz
from scipy.stats import norm


class BlackScholesCalculator:
    """
    Enhanced Black-Scholes calculator with full Greeks suite.

    Usage:
        bs = BlackScholesCalculator()
        result = bs.calculate_option_price(S=23295, K=23300, T=1/365,
                                            r=0.065, sigma=0.22, option_type='PE')
        print(result['price'], result['delta'], result['theta'])
    """

    # ─────────────────────────────────────────────────────────────
    # Public API
    # ─────────────────────────────────────────────────────────────

    def calculate_option_price(
        self, S: float, K: float, T: float, r: float, sigma: float, option_type: Literal["CE", "PE"]
    ) -> dict[str, float]:
        """
        Calculate Black-Scholes theoretical price and all Greeks.

        Args:
            S:           Futures price (NOT spot — critical for derivatives)
            K:           Strike price
            T:           Time to expiry in years (days / 365)
            r:           Risk-free rate, e.g. 0.065 for 6.5%
            sigma:       Implied volatility as decimal, e.g. 0.22 for 22%
            option_type: 'CE' (call) or 'PE' (put)

        Returns dict with: price, delta, gamma, theta (per day),
                            vega (per 1% IV), rho, charm, vanna, vomma
        """
        if T <= 0:
            intrinsic = max(0.0, K - S) if option_type == "PE" else max(0.0, S - K)
            return self._expired_result(intrinsic)

        if sigma <= 0:
            raise ValueError(f"sigma must be positive, got {sigma}")
        if S <= 0 or K <= 0:
            raise ValueError(f"Prices must be positive: S={S}, K={K}")

        # ── d1, d2 ──────────────────────────────────────────────
        sqrt_T = np.sqrt(T)
        d1 = (np.log(S / K) + (r + 0.5 * sigma**2) * T) / (sigma * sqrt_T)
        d2 = d1 - sigma * sqrt_T

        # ── Price ────────────────────────────────────────────────
        if option_type == "CE":
            price = S * norm.cdf(d1) - K * np.exp(-r * T) * norm.cdf(d2)
        else:
            price = K * np.exp(-r * T) * norm.cdf(-d2) - S * norm.cdf(-d1)

        # ── Greeks ───────────────────────────────────────────────
        nd1 = norm.pdf(d1)

        delta = norm.cdf(d1) if option_type == "CE" else norm.cdf(d1) - 1
        gamma = nd1 / (S * sigma * sqrt_T)

        if option_type == "CE":
            theta = (
                -(S * nd1 * sigma) / (2 * sqrt_T) - r * K * np.exp(-r * T) * norm.cdf(d2)
            ) / 365
        else:
            theta = (
                -(S * nd1 * sigma) / (2 * sqrt_T) + r * K * np.exp(-r * T) * norm.cdf(-d2)
            ) / 365

        vega = S * sqrt_T * nd1 / 100  # per 1% IV change

        if option_type == "CE":
            rho = K * T * np.exp(-r * T) * norm.cdf(d2) / 100
        else:
            rho = -K * T * np.exp(-r * T) * norm.cdf(-d2) / 100

        # ── 2nd-order ────────────────────────────────────────────
        charm_common = -nd1 * (2 * r * T - d2 * sigma * sqrt_T) / (2 * T * sigma * sqrt_T)
        charm = charm_common / 365

        vanna = -nd1 * d2 / sigma / 100
        vomma = vega * d1 * d2 / sigma

        return {
            "price": round(price, 2),
            "delta": round(delta, 4),
            "gamma": round(gamma, 6),
            "theta": round(theta, 2),
            "vega": round(vega, 2),
            "rho": round(rho, 2),
            "charm": round(charm, 6),
            "vanna": round(vanna, 6),
            "vomma": round(vomma, 4),
        }

    def calculate_implied_volatility(
        self,
        market_price: float,
        S: float,
        K: float,
        T: float,
        r: float,
        option_type: Literal["CE", "PE"],
        initial_guess: float = 0.25,
        tolerance: float = 0.0001,
        max_iterations: int = 100,
    ) -> float:
        """
        Newton-Raphson implied volatility solver.

        Returns IV as a decimal (0.22 for 22%).
        Falls back to best approximation if not converged.
        """
        sigma = initial_guess

        for _ in range(max_iterations):
            result = self.calculate_option_price(S, K, T, r, sigma, option_type)
            diff = result["price"] - market_price
            vega = result["vega"]

            if abs(diff) < tolerance:
                return sigma

            if vega == 0:
                break

            sigma = sigma - (diff / (vega * 100))
            sigma = max(0.01, min(sigma, 5.0))  # clamp 1%–500%

        return sigma

    # ─────────────────────────────────────────────────────────────
    # Helpers
    # ─────────────────────────────────────────────────────────────

    @staticmethod
    def _expired_result(intrinsic: float) -> dict[str, float]:
        """Return Greeks for an expired/near-expired option."""
        return {
            "price": intrinsic,
            "delta": 1.0 if intrinsic > 0 else 0.0,
            "gamma": 0.0,
            "theta": 0.0,
            "vega": 0.0,
            "rho": 0.0,
            "charm": 0.0,
            "vanna": 0.0,
            "vomma": 0.0,
        }


# ─────────────────────────────────────────────────────────────────
# Module-level helpers
# ─────────────────────────────────────────────────────────────────


def calculate_time_to_expiry(expiry_datetime: datetime) -> float:
    """
    Convert expiry datetime to fractional years (calendar time).

    Uses 365 days/year (correct for derivatives, not 252 trading days).
    Returns 0.0 if already expired.

    CRITICAL FIX: Handles both naive and timezone-aware datetimes.
    Always compares in IST (Asia/Kolkata) timezone to match Indian market.
    """
    ist = pytz.timezone("Asia/Kolkata")

    # Get current time in IST
    if expiry_datetime.tzinfo is not None:
        # expiry_datetime is timezone-aware, convert to IST
        now = datetime.now(ist)
        exp_ist = (
            expiry_datetime.astimezone(ist)
            if expiry_datetime.tzinfo
            else ist.localize(expiry_datetime)
        )
    else:
        # expiry_datetime is naive, assume it's already in IST
        now = datetime.now(ist)
        exp_ist = ist.localize(expiry_datetime)

    if exp_ist <= now:
        return 0.0

    diff = exp_ist - now
    return diff.total_seconds() / (365 * 24 * 3600)


def get_futures_price_from_spot(
    spot: float, T: float, r: float, dividend_yield: float = 0.0
) -> float:
    """
    Theoretical futures price: F = S × e^((r - q)T).
    q = dividend yield (0 for indices).
    """
    return spot * np.exp((r - dividend_yield) * T)
