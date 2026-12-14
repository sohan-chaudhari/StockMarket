"""Single source of truth for F&O lot sizes.

Before 2026-11-02 the same value existed in four places with different
numbers (65 in the paper engine, 75 in the GEX engine / config / UI tooltip,
25 in production.yaml). Position sizing, P&L and every Greek aggregate were
therefore computed on a different notional for the same contract.

NIFTY = 65 is the user-confirmed production value (2026-11-02).
"""

LOT_SIZES = {
    "NIFTY": 65,
    "BANKNIFTY": 30,
    "FINNIFTY": 40,
    "MIDCPNIFTY": 75,
}

# Fallback used when a caller passes an unknown symbol. Kept at the NIFTY value
# so an unknown symbol cannot silently inflate/deflate a position.
DEFAULT_LOT_SIZE = LOT_SIZES["NIFTY"]


def get_lot_size(symbol: str | None, default: int | None = None) -> int:
    """Return the lot size for `symbol`, falling back to the default."""
    if symbol:
        size = LOT_SIZES.get(str(symbol).upper())
        if size:
            return int(size)
    return int(default if default is not None else DEFAULT_LOT_SIZE)
