"""
═════════════════════════════════════════════════════════════════════════════
Price Format Utilities — FIX #PF-1: Standardized Paise Conversion
═════════════════════════════════════════════════════════════════════════════

All price conversions MUST use this module to ensure consistency across:
  ✓ WebSocket processing (run_signal_engine.py)
  ✓ Position management (position_manager.py)
  ✓ API client (angelone_client.py)

Single source of truth: pricing.yaml → paise_threshold = 500
"""

import logging

logger = logging.getLogger(__name__)

# Threshold loaded from config
PAISE_THRESHOLD = 500  # All prices > 500 are in paise


def paise_to_rupees(price):
    """Unconditionally convert a WebSocket price from paise to rupees.

    AngelOne's SmartWebSocketV2 delivers `last_traded_price` in paise for every
    instrument class. The old magnitude heuristic could not be used for cheap
    option premiums (a ₹4.50 premium arrives as 450, which is below any
    threshold that still allows an index at 24,000 → 2,400,000), so the WS
    path now converts unconditionally and lets `normalise_ws_tick` reconcile
    it against a known-rupee reference when one is available.
    """
    if price is None:
        return price
    try:
        return float(price) / 100.0
    except (TypeError, ValueError):
        return price


def normalise_ws_tick(raw_price, reference=None):
    """Convert a raw WS tick to rupees, using a known reference when possible.

    `reference` is a price for the *same instrument* that is already known to
    be in rupees (the last batch/chain value). If present, pick whichever
    interpretation is closer to it — that makes the conversion correct even
    for sub-₹5 premiums and defensively survives a feed that switches units.

    Without a reference we fall back to the legacy `> 500 → paise` heuristic,
    which is correct for indices and for premiums ≥ ₹5 (and is the reason the
    below-₹5 case needed the reference path).
    """
    if raw_price is None:
        return raw_price
    try:
        raw = float(raw_price)
    except (TypeError, ValueError):
        return raw_price
    if raw <= 0:
        return raw

    if reference is not None:
        try:
            ref = float(reference)
        except (TypeError, ValueError):
            ref = 0.0
        if ref > 0:
            as_paise = raw / 100.0
            # Choose the interpretation closer to the known-rupee value.
            if abs(as_paise - ref) <= abs(raw - ref):
                return as_paise
            return raw

    return raw / 100.0 if raw > PAISE_THRESHOLD else raw



def convert_paise_to_rupees(price, threshold=None):
    """
    Convert price from paise to rupees if above threshold.

    FIX #PF-1 Standardization:
    - If price > threshold (default 500) → divide by 100
    - Otherwise return as-is
    - Log conversion for debugging

    Args:
        price (float): Raw price from API (may be paise or rupees)
        threshold (int): Paise detection threshold (default 500)

    Returns:
        float: Converted price in rupees
    """
    if threshold is None:
        threshold = PAISE_THRESHOLD

    if price is None or price <= 0:
        return price

    # If price > threshold, assume it's in paise → divide by 100
    if price > threshold:
        converted = price / 100.0
        logger.debug(
            f"[PF-1 CONVERSION] {price:.0f} paise → {converted:.2f} rupees (threshold={threshold})"
        )
        return converted

    # Otherwise, assume it's already in rupees
    logger.debug(f"[PF-1 NO-CONVERSION] {price:.2f} rupees (below threshold={threshold})")
    return price


def is_likely_paise(price, threshold=None):
    """
    Check if price is likely in paise format.

    Args:
        price (float): Raw price to check
        threshold (int): Paise detection threshold (default 500)

    Returns:
        bool: True if price > threshold (likely paise)
    """
    if threshold is None:
        threshold = PAISE_THRESHOLD

    return price > threshold


def validate_option_price(price, min_rupees=0.01, max_rupees=10000):
    """
    Validate that an option price is in reasonable range.

    After conversion, option premiums should be:
      ₹0.01 ≤ premium ≤ ₹10,000

    Args:
        price (float): Option price (should be in rupees after conversion)
        min_rupees (float): Minimum acceptable price
        max_rupees (float): Maximum acceptable price

    Returns:
        bool: True if price is in valid range
    """
    if price is None:
        return False

    if price < min_rupees or price > max_rupees:
        logger.warning(f"[PRICE_VALIDATION] {price:.2f} outside range [{min_rupees}, {max_rupees}]")
        return False

    return True


def set_paise_threshold(threshold):
    """
    Update paise detection threshold globally.

    Call this at app startup if you need a different threshold.

    Args:
        threshold (int): New threshold value
    """
    global PAISE_THRESHOLD
    PAISE_THRESHOLD = threshold
    logger.info(f"[PF-1 CONFIG] Paise threshold updated to {threshold}")
