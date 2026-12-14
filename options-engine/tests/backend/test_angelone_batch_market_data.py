"""Tests for AngelOneClient.get_batch_market_data's paise/rupee conversion —
added 2026-07-10 after finding NIFTY/BANKNIFTY futures_oi_history.price stuck
at ~242 all session (confirmed live in the DB) instead of the real ~24,200
index level. Root cause: convert_paise_to_rupees's threshold=500 heuristic is
correct for option/equity premiums but always fires for index futures LTP
(always > 500), incorrectly dividing an already-correct rupee value by 100.
Fixed with an `apply_paise_conversion` opt-out, used by the futures-OI REST
fetch (data_worker.py::_fetch_futures_oi) which only ever handles FUTIDX
tokens. No test coverage existed for angelone_client.py before this session.
"""

import os
import sys
from unittest.mock import MagicMock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from src.api.angelone_client import AngelOneClient


def _make_client(quotes):
    client = object.__new__(AngelOneClient)
    client.smart_api = MagicMock()
    client.smart_api.getMarketData.return_value = {
        "status": True,
        "data": {"fetched": quotes},
    }
    client._ensure_session = MagicMock()
    return client


def test_batch_market_data_converts_paise_option_premium_by_default():
    """Option premiums default to paise-conversion — an ambiguous >500 value
    is treated as paise and divided by 100 (existing, correct behavior)."""
    client = _make_client([{"symbolToken": "111", "ltp": 60000, "opnInterest": 5000}])
    result = client.get_batch_market_data("NFO", ["111"])
    assert result["111"]["ltp"] == 600.0


def test_batch_market_data_leaves_low_premium_unconverted():
    client = _make_client([{"symbolToken": "111", "ltp": 80, "opnInterest": 5000}])
    result = client.get_batch_market_data("NFO", ["111"])
    assert result["111"]["ltp"] == 80.0


def test_batch_market_data_skips_conversion_for_futures_when_disabled():
    """Regression: NIFTY futures LTP (~24,480, already in rupees) must NOT be
    divided by 100 when apply_paise_conversion=False — this is the fix for
    the confirmed-live futures_oi_history.price bug (~242 instead of ~24,480)."""
    client = _make_client([{"symbolToken": "999", "ltp": 24480.0, "opnInterest": 16800000}])
    result = client.get_batch_market_data("NFO", ["999"], apply_paise_conversion=False)
    assert result["999"]["ltp"] == 24480.0


def test_batch_market_data_default_still_converts_when_flag_omitted():
    """Back-compat: existing callers (vol-surface option injection) that
    don't pass the new kwarg keep the original paise-conversion behavior."""
    client = _make_client([{"symbolToken": "111", "ltp": 5000, "opnInterest": 100}])
    result = client.get_batch_market_data("NFO", ["111"])
    assert result["111"]["ltp"] == 50.0
