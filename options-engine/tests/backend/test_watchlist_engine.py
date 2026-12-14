import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.watchlist_engine import (
    validate_watchlist_item, enrich_watchlist_items,
    SUPPORTED_SYMBOLS, STRIKE_STEP,
)


# ---------------------------------------------------------------------------
# validate_watchlist_item
# ---------------------------------------------------------------------------

def test_valid_index_item_nifty():
    ok, reason = validate_watchlist_item("NIFTY", None, None, None)
    assert ok is True
    assert reason == ""


def test_valid_index_item_banknifty():
    ok, reason = validate_watchlist_item("BANKNIFTY", None, None, None)
    assert ok is True


def test_valid_index_item_finnifty():
    ok, reason = validate_watchlist_item("FINNIFTY", None, None, None)
    assert ok is True


def test_valid_option_item_nifty_ce():
    ok, reason = validate_watchlist_item("NIFTY", 24000, "CE", "2026-07-10")
    assert ok is True
    assert reason == ""


def test_valid_option_item_banknifty_pe():
    ok, reason = validate_watchlist_item("BANKNIFTY", 51000, "PE", "2026-07-10")
    assert ok is True


def test_valid_option_item_finnifty_ce():
    ok, reason = validate_watchlist_item("FINNIFTY", 23050, "CE", None)
    assert ok is True


def test_valid_option_item_expiry_optional():
    ok, reason = validate_watchlist_item("NIFTY", 24000, "CE", None)
    assert ok is True


def test_invalid_strike_step_nifty():
    ok, reason = validate_watchlist_item("NIFTY", 24025, "CE", None)
    assert ok is False
    assert "multiple of 50" in reason


def test_invalid_strike_step_banknifty():
    ok, reason = validate_watchlist_item("BANKNIFTY", 51050, "PE", None)
    assert ok is False
    assert "multiple of 100" in reason


def test_invalid_negative_strike():
    ok, reason = validate_watchlist_item("NIFTY", -50, "CE", None)
    assert ok is False


def test_invalid_zero_strike():
    ok, reason = validate_watchlist_item("NIFTY", 0, "CE", None)
    assert ok is False


def test_invalid_option_type():
    ok, reason = validate_watchlist_item("NIFTY", 24000, "XX", None)
    assert ok is False
    assert "option_type" in reason


def test_strike_present_option_type_missing():
    ok, reason = validate_watchlist_item("NIFTY", 24000, None, None)
    assert ok is False
    assert "both" in reason


def test_option_type_present_strike_missing():
    ok, reason = validate_watchlist_item("NIFTY", None, "CE", None)
    assert ok is False
    assert "both" in reason


def test_invalid_symbol():
    ok, reason = validate_watchlist_item("RELIANCE", None, None, None)
    assert ok is False
    assert "symbol" in reason


def test_invalid_symbol_option_item():
    ok, reason = validate_watchlist_item("SENSEX", 80000, "CE", None)
    assert ok is False


def test_empty_symbol():
    ok, reason = validate_watchlist_item("", None, None, None)
    assert ok is False


def test_none_symbol():
    ok, reason = validate_watchlist_item(None, None, None, None)
    assert ok is False


def test_lowercase_symbol_normalized():
    ok, reason = validate_watchlist_item("nifty", None, None, None)
    assert ok is True


def test_lowercase_option_type_rejected():
    # option_type is expected uppercase — "ce" should not silently pass.
    ok, reason = validate_watchlist_item("NIFTY", 24000, "ce", None)
    assert ok is False


def test_strike_step_constants():
    assert STRIKE_STEP == {"NIFTY": 50, "BANKNIFTY": 100, "FINNIFTY": 50}
    assert SUPPORTED_SYMBOLS == {"NIFTY", "BANKNIFTY", "FINNIFTY"}


def test_non_integer_strike_string_valid_multiple():
    ok, reason = validate_watchlist_item("NIFTY", "24000", "CE", None)
    assert ok is True


def test_non_integer_strike_string_invalid():
    ok, reason = validate_watchlist_item("NIFTY", "abc", "CE", None)
    assert ok is False
    assert "integer" in reason


# ---------------------------------------------------------------------------
# enrich_watchlist_items
# ---------------------------------------------------------------------------

def _greeks_chain():
    return [
        {"strikePrice": 24000, "optionType": "CE", "ltp": 120.5, "oi": 100000, "oi_change": 5000, "impliedVolatility": 14.2},
        {"strikePrice": 24000, "optionType": "PE", "ltp": 95.0, "oi": 80000, "oi_change": -2000, "impliedVolatility": 15.1},
        {"strikePrice": "24100", "optionType": "CE", "ltp": 80.25, "oi": 50000, "oi_change": 1000, "impliedVolatility": 13.8},
    ]


def test_enrich_index_item():
    items = [{"id": 1, "symbol": "NIFTY", "strike": None, "option_type": None, "expiry_date": None, "label": "spot"}]
    result = enrich_watchlist_items(items, _greeks_chain(), spot=24050.5)
    assert result[0]["kind"] == "INDEX"
    assert result[0]["ltp"] == 24050.5
    assert result[0]["symbol"] == "NIFTY"  # original fields preserved


def test_enrich_option_item_matching():
    items = [{"id": 2, "symbol": "NIFTY", "strike": 24000, "option_type": "CE", "expiry_date": "2026-07-10", "label": None}]
    result = enrich_watchlist_items(items, _greeks_chain(), spot=24050.5)
    row = result[0]
    assert row["kind"] == "OPTION"
    assert row["found"] is True
    assert row["ltp"] == 120.5
    assert row["oi"] == 100000
    assert row["oi_change"] == 5000
    assert row["iv"] == 14.2


def test_enrich_option_item_matching_string_strike_in_chain():
    # Chain entry has strikePrice as a string ("24100") — must still match.
    items = [{"id": 3, "symbol": "NIFTY", "strike": 24100, "option_type": "CE", "expiry_date": None, "label": None}]
    result = enrich_watchlist_items(items, _greeks_chain(), spot=24050.5)
    row = result[0]
    assert row["found"] is True
    assert row["ltp"] == 80.25


def test_enrich_option_item_no_match_wrong_strike():
    items = [{"id": 4, "symbol": "NIFTY", "strike": 25000, "option_type": "CE", "expiry_date": None, "label": None}]
    result = enrich_watchlist_items(items, _greeks_chain(), spot=24050.5)
    row = result[0]
    assert row["kind"] == "OPTION"
    assert row["found"] is False
    assert "ltp" not in row


def test_enrich_option_item_no_match_wrong_type():
    items = [{"id": 5, "symbol": "NIFTY", "strike": 24000, "option_type": "PE", "expiry_date": None, "label": None}]
    # PE at 24000 exists but let's test one that truly doesn't: 24100 PE
    items2 = [{"id": 6, "symbol": "NIFTY", "strike": 24100, "option_type": "PE", "expiry_date": None, "label": None}]
    result = enrich_watchlist_items(items2, _greeks_chain(), spot=24050.5)
    assert result[0]["found"] is False


def test_enrich_empty_chain_does_not_crash():
    items = [{"id": 7, "symbol": "NIFTY", "strike": 24000, "option_type": "CE", "expiry_date": None, "label": None}]
    result = enrich_watchlist_items(items, [], spot=24050.5)
    assert result[0]["found"] is False


def test_enrich_empty_items_returns_empty_list():
    result = enrich_watchlist_items([], _greeks_chain(), spot=24050.5)
    assert result == []


def test_enrich_none_chain_does_not_crash():
    items = [{"id": 8, "symbol": "NIFTY", "strike": None, "option_type": None, "expiry_date": None, "label": None}]
    result = enrich_watchlist_items(items, None, spot=24050.5)
    assert result[0]["kind"] == "INDEX"


def test_enrich_mixed_items():
    items = [
        {"id": 1, "symbol": "NIFTY", "strike": None, "option_type": None, "expiry_date": None, "label": "index"},
        {"id": 2, "symbol": "NIFTY", "strike": 24000, "option_type": "CE", "expiry_date": None, "label": "call"},
        {"id": 3, "symbol": "NIFTY", "strike": 99999, "option_type": "PE", "expiry_date": None, "label": "missing"},
    ]
    result = enrich_watchlist_items(items, _greeks_chain(), spot=24050.5)
    assert result[0]["kind"] == "INDEX"
    assert result[1]["found"] is True
    assert result[2]["found"] is False
    assert len(result) == 3


def test_enrich_preserves_original_id_and_label():
    items = [{"id": 42, "symbol": "NIFTY", "strike": 24000, "option_type": "CE", "expiry_date": "2026-07-10", "label": "my call"}]
    result = enrich_watchlist_items(items, _greeks_chain(), spot=24050.5)
    assert result[0]["id"] == 42
    assert result[0]["label"] == "my call"
    assert result[0]["expiry_date"] == "2026-07-10"
