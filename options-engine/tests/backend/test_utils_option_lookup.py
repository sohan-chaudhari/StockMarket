from src.strategies.utils.option_lookup import lookup_option_data, safe_oi_wall


class TestSafeOiWall:
    def test_returns_value_when_key_exists_and_positive(self):
        result = safe_oi_wall({"call_wall": 23200}, "call_wall", 0)
        assert result == 23200

    def test_returns_fallback_when_key_missing(self):
        result = safe_oi_wall({"put_wall": 23000}, "call_wall", 23150)
        assert result == 23150

    def test_returns_fallback_when_value_is_zero(self):
        result = safe_oi_wall({"call_wall": 0}, "call_wall", 23100)
        assert result == 23100

    def test_returns_fallback_when_value_is_negative(self):
        result = safe_oi_wall({"call_wall": -100}, "call_wall", 23100)
        assert result == 23100

    def test_returns_fallback_when_oi_data_is_none(self):
        result = safe_oi_wall(None, "call_wall", 23100)
        assert result == 23100

    def test_float_comparison_works(self):
        result = safe_oi_wall({"call_wall": 23100.5}, "call_wall", 0)
        assert result == 23100.5


class TestLookupOptionData:
    def test_returns_none_for_empty_chain(self):
        result = lookup_option_data(23100, "CE", [])
        assert result is None

    def test_returns_none_for_none_chain(self):
        result = lookup_option_data(23100, "CE", None)
        assert result is None

    def test_returns_none_when_no_match(self):
        chain = [{"strikePrice": 23000, "optionType": "PE"}]
        result = lookup_option_data(23100, "CE", chain)
        assert result is None

    def test_matches_exact_strike_and_type(self):
        chain = [
            {"strikePrice": 23100, "optionType": "CE", "lastPrice": 150},
        ]
        result = lookup_option_data(23100, "CE", chain)
        assert result is not None
        assert result["ltp"] == 150.0

    def test_ignores_wrong_type(self):
        chain = [
            {"strikePrice": 23100, "optionType": "PE", "lastPrice": 120},
        ]
        result = lookup_option_data(23100, "CE", chain)
        assert result is None

    def test_returns_first_match(self):
        chain = [
            {"strikePrice": 23000, "optionType": "CE", "lastPrice": 100},
            {"strikePrice": 23100, "optionType": "CE", "lastPrice": 150},
            {"strikePrice": 23100, "optionType": "CE", "lastPrice": 200},
        ]
        result = lookup_option_data(23100, "CE", chain)
        assert result["ltp"] == 150.0

    def test_field_fallback_lastprice_to_ltp(self):
        chain = [{"strikePrice": 23100, "optionType": "CE", "ltp": 180}]
        result = lookup_option_data(23100, "CE", chain)
        assert result["ltp"] == 180.0

    def test_field_fallback_bid(self):
        chain = [{"strikePrice": 23100, "optionType": "CE", "lastPrice": 150, "bid": 148}]
        result = lookup_option_data(23100, "CE", chain)
        assert result["bid"] == 148.0

    def test_field_fallback_bid_to_ltp_estimate(self):
        chain = [{"strikePrice": 23100, "optionType": "CE", "lastPrice": 150}]
        result = lookup_option_data(23100, "CE", chain)
        assert result["bid"] == 150.0 * 0.98

    def test_field_fallback_ask_to_ltp_estimate(self):
        chain = [{"strikePrice": 23100, "optionType": "CE", "lastPrice": 150}]
        result = lookup_option_data(23100, "CE", chain)
        assert result["ask"] == 150.0 * 1.03

    def test_iv_fallback_to_current_vix(self):
        chain = [{"strikePrice": 23100, "optionType": "CE", "lastPrice": 150}]
        result = lookup_option_data(23100, "CE", chain, current_vix=18.5)
        assert result["iv"] == 18.5

    def test_oi_fallback_chain(self):
        chain = [{"strikePrice": 23100, "optionType": "CE", "lastPrice": 150, "opnInterest": "50000"}]
        result = lookup_option_data(23100, "CE", chain)
        assert result["oi"] == 50000

    def test_oi_fallback_to_zero(self):
        chain = [{"strikePrice": 23100, "optionType": "CE", "lastPrice": 150}]
        result = lookup_option_data(23100, "CE", chain)
        assert result["oi"] == 0

    def test_freshness_websocket_live(self):
        from datetime import datetime
        chain = [{"strikePrice": 23100, "optionType": "CE", "lastPrice": 150, "websocket_ts": datetime.now()}]
        result = lookup_option_data(23100, "CE", chain)
        assert result["freshness"] == "WEBSOCKET_LIVE"

    def test_freshness_batch_api(self):
        chain = [{"strikePrice": 23100, "optionType": "CE", "lastPrice": 150}]
        result = lookup_option_data(23100, "CE", chain)
        assert result["freshness"] == "BATCH_API"

    def test_deep_itm_premium_is_not_rescaled(self):
        """2026-11-02: the old 0.30 × spot guard divided any premium above that
        line by 100, which corrupted legitimately deep-ITM contracts (a NIFTY
        15000 CE at spot 23100 is ₹8,000+). The unit is normalised once at the
        WS boundary now, so the lookup must trust the value it is given."""
        chain = [{"strikePrice": 15000, "optionType": "CE", "ltp": 8000.0}]
        result = lookup_option_data(15000, "CE", chain, spot_price=23100)
        assert result["ltp"] == 8000.0

    def test_normal_price_is_unchanged(self):
        chain = [{"strikePrice": 23100, "optionType": "CE", "ltp": 150}]
        result = lookup_option_data(23100, "CE", chain, spot_price=23100)
        assert result["ltp"] == 150.0

    def test_deep_itm_bid_and_ask_are_not_rescaled(self):
        chain = [{"strikePrice": 15000, "optionType": "CE", "ltp": 8000.0,
                  "bidprice": 7990.0, "askPrice": 8010.0}]
        result = lookup_option_data(15000, "CE", chain, spot_price=23100)
        assert result["bid"] == 7990.0
        assert result["ask"] == 8010.0

    def test_strike_tolerance_within_001(self):
        chain = [{"strikePrice": 23100.005, "optionType": "CE", "lastPrice": 150}]
        result = lookup_option_data(23100.0, "CE", chain)
        assert result is not None

    def test_strike_tolerance_outside_001(self):
        chain = [{"strikePrice": 23100.02, "optionType": "CE", "lastPrice": 150}]
        result = lookup_option_data(23100.0, "CE", chain)
        assert result is None
