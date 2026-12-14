import sys
from pathlib import Path
from unittest.mock import MagicMock

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.volume_proxy import merge_bees_volume


def test_returns_rows_unchanged_when_no_proxy_token():
    rows = [("09:15", 1, 100, 101, 99, 100, 5000)]
    result = merge_bees_volume(MagicMock(), {}, "NIFTY", rows, "2026-05-27", "2026-05-28")
    assert result == rows


def test_returns_rows_unchanged_when_rows_empty():
    api_client = MagicMock()
    proxies = {"99926000": "10576"}
    result = merge_bees_volume(api_client, proxies, "99926000", [], "2026-05-27", "2026-05-28")
    assert result == []


def test_merges_volume_when_bees_data_available():
    api_client = MagicMock()
    api_client.get_historical_data.return_value = [
        ("09:15", 500, 501, 499, 500, 10000),
        ("09:20", 501, 502, 500, 501, 12000),
    ]
    proxies = {"99926000": "10576"}
    rows = [
        ("09:15", 1, 20000, 20100, 19900, 20000, 5000),
        ("09:20", 1, 20100, 20200, 20000, 20100, 6000),
    ]
    result = merge_bees_volume(api_client, proxies, "99926000", rows, "2026-05-27", "2026-05-28")

    assert len(result) == 2
    assert result[0][6] == 10000
    assert result[1][6] == 12000


def test_falls_back_to_original_volume_when_bees_timestamp_missing():
    api_client = MagicMock()
    api_client.get_historical_data.return_value = [
        ("09:30", 500, 501, 499, 500, 20000),
    ]
    proxies = {"99926000": "10576"}
    rows = [
        ("09:15", 1, 20000, 20100, 19900, 20000, 5000),
    ]
    result = merge_bees_volume(api_client, proxies, "99926000", rows, "2026-05-27", "2026-05-28")

    assert len(result) == 1
    assert result[0][6] == 5000


def test_handles_bees_fetch_exception():
    api_client = MagicMock()
    api_client.get_historical_data.side_effect = Exception("API error")
    proxies = {"99926000": "10576"}
    rows = [("09:15", 1, 20000, 20100, 19900, 20000, 5000)]
    result = merge_bees_volume(api_client, proxies, "99926000", rows, "2026-05-27", "2026-05-28")

    assert result == rows
