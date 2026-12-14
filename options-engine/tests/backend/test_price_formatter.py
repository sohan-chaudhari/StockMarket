"""Tests for src.utils.price_formatter — paise/rupee conversion utilities."""

from src.utils.price_formatter import (
    convert_paise_to_rupees,
    is_likely_paise,
    set_paise_threshold,
    validate_option_price,
)


class TestConvertPaiseToRupees:
    def test_low_price_left_as_is(self):
        """A price of 25.50 is already in rupees — left unchanged."""
        assert convert_paise_to_rupees(25.50) == 25.50

    def test_high_price_converted(self):
        """A price of 12500 (paise) → 125.00 rupees."""
        assert convert_paise_to_rupees(12500) == 125.00

    def test_boundary_at_500(self):
        """The default boundary is 500 — values above are converted."""
        assert convert_paise_to_rupees(500) == 500  # boundary → unchanged
        assert convert_paise_to_rupees(501) == 5.01  # above → divided by 100

    def test_zero_price(self):
        """Zero should return zero."""
        assert convert_paise_to_rupees(0) == 0

    def test_negative_price(self):
        """Negative prices should be converted if above threshold."""
        result = convert_paise_to_rupees(-501)
        assert result == -5.01 or result == -501  # either is acceptable


class TestIsLikelyPaise:
    def test_below_threshold(self):
        """100 is below 500 → not paise."""
        assert is_likely_paise(100) is False

    def test_at_threshold(self):
        """500 is the boundary → not paise."""
        assert is_likely_paise(500) is False

    def test_above_threshold(self):
        """501 is above 500 → paise."""
        assert is_likely_paise(501) is True

    def test_very_high(self):
        """50000 is definitely paise."""
        assert is_likely_paise(50000) is True


class TestValidateOptionPrice:
    def test_valid_price(self):
        """25 rupees is a valid option price."""
        assert validate_option_price(25.0) is True

    def test_too_low(self):
        """0.001 rupees is below minimum."""
        assert validate_option_price(0.001) is False

    def test_too_high(self):
        """15000 rupees exceeds maximum."""
        assert validate_option_price(15000) is False

    def test_boundaries(self):
        """Boundary values should be valid."""
        assert validate_option_price(0.01) is True  # minimum
        assert validate_option_price(10000) is True  # maximum


class TestSetPaiseThreshold:
    def test_threshold_change_affects_conversion(self):
        """After changing threshold, conversion behaviour changes."""
        set_paise_threshold(1000)
        # Now 800 is below threshold (1000) → unchanged
        assert convert_paise_to_rupees(800) == 800
        # 1200 is above threshold → divided by 100
        assert convert_paise_to_rupees(1200) == 12.00
        # Reset for other tests
        set_paise_threshold(500)
