"""Seeded synthetic market data generators for soak tests."""

from datetime import datetime, timedelta

import numpy as np
import pandas as pd
import pytz

IST = pytz.timezone("Asia/Kolkata")


def gen_candles(n=250, seed=42, spot=23000.0, trend="neutral"):
    """Generate synthetic OHLCV candles with structural validity.

    All candles satisfy: high >= max(open, close) >= min(open, close) >= low.
    """
    rng = np.random.default_rng(seed)
    start = IST.localize(datetime(2026, 1, 1, 9, 15))

    drift = {"bullish": 0.0003, "bearish": -0.0003}.get(trend, 0.0)

    closes = [spot]
    for _ in range(1, n):
        closes.append(closes[-1] * (1 + drift + rng.normal(0, 0.002)))

    times = [start + timedelta(minutes=5 * i) for i in range(n)]
    opens = [closes[i - 1] for i in range(n)]
    opens[0] = closes[0]

    high = []
    low = []
    for i in range(n):
        c, o = closes[i], opens[i]
        hi = max(c, o) + abs(rng.normal(0, 5))
        lo = min(c, o) - abs(rng.normal(0, 5))
        high.append(hi)
        low.append(lo)

    return pd.DataFrame({
        "time": times,
        "open": opens,
        "high": high,
        "low": low,
        "close": closes,
        "volume": rng.integers(10000, 50000, n),
    })


def gen_greeks_chain(n_strikes=20, spot=23000.0, seed=42):
    """Generate synthetic greeks chain list.

    Each contract has strikePrice, optionType, expiry, ltp, delta,
    gamma, theta, vega, openInterest, impliedVolatility.
    """
    rng = np.random.default_rng(seed)
    atm_strike = round(spot / 50) * 50
    chain = []

    for i in range(-n_strikes // 2, n_strikes // 2 + 1):
        strike = atm_strike + i * 50
        is_call = i >= 0
        ot = "CE" if is_call else "PE"

        delta = 0.5 + (spot - strike) / (spot * 0.1)
        if is_call:
            delta = max(0.01, min(0.99, delta))
        else:
            delta = max(-0.99, min(-0.01, -delta))

        chain.append({
            "strikePrice": strike,
            "optionType": ot,
            "expiry": "30JAN2026",
            "ltp": max(0.05, abs(spot - strike) * rng.uniform(0.01, 0.05)),
            "delta": round(delta, 4),
            "gamma": round(rng.uniform(0.001, 0.01), 4),
            "theta": round(-rng.uniform(0.1, 0.5), 4),
            "vega": round(rng.uniform(0.01, 0.05), 4),
            "openInterest": int(rng.integers(10000, 100000)),
            "impliedVolatility": round(rng.uniform(12, 25), 2),
        })

    return chain


def gen_ticks(n=200, spot=23000.0, seed=42):
    """Generate synthetic index WebSocket ticks."""
    rng = np.random.default_rng(seed)
    price = spot
    ticks = []
    for _ in range(n):
        price += rng.normal(0, 2)
        price = max(spot - 200, min(spot + 200, price))
        ticks.append({
            "token": "99926000",
            "ltp": round(price, 2),
            "volume": int(rng.integers(100, 1000)),
        })
    return ticks


def gen_vix(n=50, seed=42):
    """Generate synthetic VIX close series."""
    rng = np.random.default_rng(seed)
    vals = [15.0]
    for _ in range(1, n):
        vals.append(max(8, min(40, vals[-1] + rng.normal(0, 0.3))))
    return pd.DataFrame({"close": vals})


def gen_fii_data(seed=42):
    """Generate synthetic FII/DII institutional flow data."""
    rng = np.random.default_rng(seed)
    return {
        "fii_net": int(rng.integers(-500, 500)),
        "dii_net": int(rng.integers(-500, 500)),
        "total_net": int(rng.integers(-300, 300)),
        "flow_alignment": rng.choice(["BULLISH", "BEARISH", "NEUTRAL"]),
        "score": int(rng.integers(10, 25)),
    }
