import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))


def test_import_token_utils():
    from scripts.engine.token_utils import resolve_gift_nifty_token
    assert callable(resolve_gift_nifty_token)


def test_import_historical_fetcher():
    from scripts.engine.historical_fetcher import fetch_historical_data
    assert callable(fetch_historical_data)


def test_import_greeks_fetcher():
    from scripts.engine.greeks_fetcher import fetch_option_greeks
    assert callable(fetch_option_greeks)


def test_import_volume_proxy():
    from scripts.engine.volume_proxy import merge_bees_volume
    assert callable(merge_bees_volume)


def test_import_backfill_service():
    from scripts.engine.backfill_service import run_eod_backfill
    assert callable(run_eod_backfill)


def test_import_global_smc_service():
    from scripts.engine.global_smc_service import compute_global_smc
    assert callable(compute_global_smc)


def test_import_global_markets_poller():
    from scripts.engine.global_markets_poller import start_global_markets_poller
    assert callable(start_global_markets_poller)


def test_import_phase2_analytics():
    from scripts.engine.phase2_analytics import run_phase2_analytics
    assert callable(run_phase2_analytics)
