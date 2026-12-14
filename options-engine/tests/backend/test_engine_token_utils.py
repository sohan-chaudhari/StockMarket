import sys
from pathlib import Path
from unittest.mock import MagicMock, PropertyMock

import pandas as pd

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.token_utils import resolve_gift_nifty_token


def _mock_scrip_master():
    df = pd.DataFrame({
        "name": ["NIFTY", "NIFTY", "BANKNIFTY", "NIFTY"],
        "instrumenttype": ["FUTIDX", "FUTIDX", "FUTIDX", "OPTIDX"],
        "token": ["12345", "67890", "11111", "99999"],
        "symbol": ["NIFTY28APR2026", "NIFTY28MAY2026", "BANKNIFTY28APR2026", "NIFTY29APR2026CE"],
        "expiry": ["28APR2026", "28MAY2026", "28APR2026", "29APR2026"],
        "lotsize": [50, 50, 25, 50],
    })
    mock = MagicMock()
    mock.df = df
    return mock


def test_resolves_nearest_month_futures_token():
    api_client = MagicMock()
    api_client.scrip_master = _mock_scrip_master()
    token = resolve_gift_nifty_token(api_client)
    assert token == "12345"


def test_returns_cached_token_when_called_again():
    api_client = MagicMock()
    api_client.scrip_master = _mock_scrip_master()
    token1 = resolve_gift_nifty_token(api_client)
    token2 = resolve_gift_nifty_token(api_client)
    assert token1 == token2 == "12345"


def test_returns_none_if_scrip_master_not_loaded():
    api_client = MagicMock()
    api_client.scrip_master.df = None
    assert resolve_gift_nifty_token(api_client) is None


def test_returns_none_if_scrip_master_empty():
    api_client = MagicMock()
    api_client.scrip_master.df = pd.DataFrame()
    assert resolve_gift_nifty_token(api_client) is None


def test_returns_none_if_no_nifty_futidx():
    api_client = MagicMock()
    df = pd.DataFrame({
        "name": ["BANKNIFTY"],
        "instrumenttype": ["FUTIDX"],
        "token": ["11111"],
        "symbol": ["BANKNIFTY28APR2026"],
        "expiry": ["28APR2026"],
        "lotsize": [25],
    })
    api_client.scrip_master.df = df
    assert resolve_gift_nifty_token(api_client) is None


def test_returns_none_for_invalid_expiry_dates():
    api_client = MagicMock()
    df = pd.DataFrame({
        "name": ["NIFTY"],
        "instrumenttype": ["FUTIDX"],
        "token": ["12345"],
        "symbol": ["NIFTYINVALID"],
        "expiry": ["NOTADATE"],
        "lotsize": [50],
    })
    api_client.scrip_master.df = df
    assert resolve_gift_nifty_token(api_client) is None


def test_handles_exception_gracefully():
    api_client = MagicMock()
    type(api_client).scrip_master = PropertyMock(side_effect=RuntimeError("test"))
    result = resolve_gift_nifty_token(api_client)
    assert result is None
