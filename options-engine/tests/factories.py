"""Factories for creating test data structures used across tests."""


def make_signal(overrides=None):
    """Create a standard signal dict with sensible defaults."""
    signal = {
        "direction": "BULLISH",
        "strike": 23100,
        "option_type": "CE",
        "entry_premium": 150.0,
        "delta": 0.45,
        "gamma": 0.005,
        "theta": -0.3,
        "vega": 0.02,
        "tier": "SNIPER",
        "confidence": 85,
        "position_id": None,
    }
    if overrides:
        signal.update(overrides)
    return signal


def make_market_data(overrides=None):
    """Create standard market data dict."""
    data = {
        "entry_spot": 23100,
        "current_spot": 23150,
        "atr_14": 150,
        "current_iv": 18.5,
        "iv_fair": 19.0,
    }
    if overrides:
        data.update(overrides)
    return data


def make_oi_data(overrides=None):
    """Create standard OI microstructure data dict."""
    data = {
        "call_wall": 23200,
        "put_wall": 23000,
        "pcr": 1.2,
    }
    if overrides:
        data.update(overrides)
    return data


def make_option_chain(overrides=None):
    """Create a minimal option chain list."""
    chain = [
        {"strikePrice": 23000, "optionType": "PE", "delta": -0.3, "openInterest": 50000},
        {"strikePrice": 23100, "optionType": "PE", "delta": -0.45, "openInterest": 75000},
        {"strikePrice": 23100, "optionType": "CE", "delta": 0.45, "openInterest": 70000},
        {"strikePrice": 23200, "optionType": "CE", "delta": 0.3, "openInterest": 60000},
    ]
    if overrides:
        chain = overrides
    return chain


def make_smc_data(overrides=None):
    """Create SMC data dict with order blocks, FVGs, sweeps, and structure."""
    data = {
        "market_structure": "BULLISH",
        "recent_bos_bullish": True,
        "recent_bos_bearish": False,
        "recent_mss_bullish": True,
        "recent_mss_bearish": False,
        "order_blocks": [
            {"type": "BULLISH", "top": 23150.0, "bottom": 23050.0, "mitigated": False},
            {"type": "BEARISH", "top": 23250.0, "bottom": 23180.0, "mitigated": False},
        ],
        "fvgs": [
            {"type": "BULLISH", "top": 23120.0, "bottom": 23100.0, "mitigated": False},
            {"type": "BEARISH", "top": 23200.0, "bottom": 23180.0, "mitigated": False},
        ],
        "liquidity_sweeps": [
            {"type": "BULLISH", "level": 23050.0},
            {"type": "BEARISH", "level": 23250.0},
        ],
        "logical_sl": 23000.0,
        "logical_tp": 23300.0,
        "last_swing_high": 23200.0,
        "last_swing_low": 23000.0,
        "nearest_zones": {
            "above": [
                {"zone_type": "FVG", "type": "BEARISH", "top": 23250.0, "bottom": 23200.0},
            ],
            "below": [
                {"zone_type": "OB", "type": "BULLISH", "top": 23150.0, "bottom": 23050.0},
            ],
        },
    }
    if overrides:
        data.update(overrides)
    return data


def make_trend_momentum(overrides=None):
    """Create trend momentum data dict."""
    data = {
        "direction": "STABLE",
        "strength": 0.5,
        "acceleration": 0.0,
    }
    if overrides:
        data.update(overrides)
    return data


def make_vix_history(overrides=None):
    """Create VIX history as a list of close values."""
    data = [14.0, 14.5, 15.0, 14.8, 15.2, 15.5, 15.3, 15.0, 14.7, 14.5]
    if overrides:
        data = overrides
    return data


def make_global_smc(overrides=None):
    """Create global SMC data with major order blocks."""
    data = {
        "major_obs": [
            {"type": "BULLISH", "top": 23100.0, "bottom": 23000.0},
        ],
    }
    if overrides:
        data.update(overrides)
    return data
