"""Regression test for the deep-ITM LTP paise/rupee bug (2026-07-17).

get_batch_market_data's convert_paise_to_rupees heuristic (threshold=500)
is calibrated for feeds that genuinely mix paise/rupees, but AngelOne's
option LTP is already in plain rupees -- confirmed live by a real cache
audit: every deep-ITM strike's LTP was landing at ~1% of its true
intrinsic value (an exact division-by-100 signature), since real premiums
routinely exceed the 500 threshold. Both option-chain LTP injection call
sites in data_worker.py must pass apply_paise_conversion=False, mirroring
the same fix already applied to the futures-OI fetch for an analogous
reason (see get_batch_market_data's own docstring).
"""
import sys
from pathlib import Path
from unittest.mock import MagicMock

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.data_cache import DataCache
from scripts.engine.data_worker import DataWorker


def _make_worker():
    cache = DataCache()
    engine = MagicMock()
    api_client = MagicMock()
    api_client.get_token_for_option.return_value = "12345"
    api_client.get_batch_market_data.return_value = {}
    engine.api_client = api_client
    return DataWorker(engine, cache), api_client


def test_inject_market_data_disables_paise_conversion():
    worker, api_client = _make_worker()
    chain = [{"strikePrice": "24700.000000", "optionType": "PE", "expiry": "21JUL2026"}]

    worker._inject_market_data("NIFTY", chain)

    assert api_client.get_batch_market_data.called
    _, kwargs = api_client.get_batch_market_data.call_args
    assert kwargs.get("apply_paise_conversion") is False


def test_fetch_greeks_near_month_injection_disables_paise_conversion():
    """_fetch_greeks's near-month LTP injection is embedded deep inside a
    larger method that isn't practically isolatable for a unit test (it
    does live broker calls, DB writes, and cache locking inline) -- assert
    directly on the source line instead, matching the standard this
    codebase already uses elsewhere for similar hard-to-isolate call
    sites. This will fail loudly if the flag is ever dropped."""
    import inspect
    src = inspect.getsource(DataWorker._fetch_greeks)
    assert 'get_batch_market_data("NFO", tokens, apply_paise_conversion=False)' in src
