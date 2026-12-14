"""Standalone E2E test server with fully mocked engine_state.

Usage:
    python scripts/server/run_e2e_server.py [--port PORT]

This server mocks ALL external dependencies so Playwright E2E tests
can run without any real API keys, database, or network access.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

# Ensure project root is on sys.path
_root = str(Path(__file__).parent.parent.parent)
if _root not in sys.path:
    sys.path.insert(0, _root)

# ── Mock engine_state AND AngelOne client BEFORE any app imports ──
from unittest.mock import MagicMock

import scripts.server.engine_state as es

es.engine = MagicMock()
es.cache = MagicMock()

# Mock the AngelOne client so SignalEngine doesn't try to login
import src.api.angelone_client as angelone

angelone.get_angel_client = MagicMock(return_value=MagicMock())

# Mock the database to avoid connection errors
import src.database.db_manager as dbm

dbm.get_session = MagicMock(return_value=MagicMock())
dbm.get_engine = MagicMock(return_value=MagicMock())

# ── Now create the Flask app ──────────────────────────────────────
from scripts.server.app_factory import create_app

app, engine, *_ = create_app()

# ── Seed the REAL cache with mock data (es.cache was replaced by create_app) ──
import random as _random
import threading
import time
from datetime import datetime
from datetime import timedelta as _td

import numpy as np
import pandas as pd
import pytz as _pytz

es.cache.nifty_spot_ltp = 23500.0
es.cache.nifty_daily_high = 23600.0
es.cache.nifty_daily_low = 23400.0
es.cache.vix_ohlc = pd.DataFrame({
    "time": pd.date_range("2024-01-01", periods=10, freq="D"),
    "close": np.random.uniform(13, 15, 10),
})
es.cache.nifty_ohlc = pd.DataFrame({
    "time": pd.date_range("2024-01-01", periods=250, freq="h"),
    "close": np.random.uniform(23000, 24000, 250),
})
es.cache.live_prices = {}
es.cache.fii_data = {
    "fii_dii_total": 0,
    "index_futures": 0,
    "index_options": 0,
    "stock_futures": 0,
    "fii_total": 0,
    "dii_total": 0,
    "nifty_close": 23500.0,
    "total_long_short": 0,
}

# ── Configure the real engine's mocked API client ─────────────────
engine.current_regime = "BULLISH"


_now_kolkata = datetime.now(_pytz.timezone("Asia/Kolkata"))
_expiry_str = _now_kolkata.strftime("%d%b%Y").upper()
_next_expiry = (_now_kolkata + _td(days=7)).strftime("%d%b%Y").upper()
engine.api_client.get_active_expiries = MagicMock(return_value=[_expiry_str, _next_expiry])
engine.api_client.get_historical_data = MagicMock(return_value=None)

# ── Background ticker to update prices and trigger SSE events ────
def _ticker():
    while True:
        es.cache.nifty_spot_ltp = 23500.0 + _random.uniform(-50, 50)
        es.cache._sse_event.set()
        time.sleep(0.5)

_t = threading.Thread(target=_ticker, daemon=True)
_t.start()

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=5001)
    args = parser.parse_args()
    print(f"E2E test server running on http://localhost:{args.port}")
    app.run(port=args.port, debug=False)
