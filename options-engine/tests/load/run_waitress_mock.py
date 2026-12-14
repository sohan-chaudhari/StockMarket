"""Standalone script to run mock server with waitress + background ticker."""
import os
import random
import sys
import threading
import time

sys.path.insert(0, os.getcwd())

import scripts.server.engine_state as es
from tests.load.mock_server import create_mock_app

app = create_mock_app(disable_rate_limiting=True)

def _ticker():
    while True:
        es.cache.nifty_spot_ltp = 23500.0 + random.uniform(-50, 50)
        es.cache._sse_event.set()
        time.sleep(0.2)

t = threading.Thread(target=_ticker, daemon=True)
t.start()

from waitress import serve

serve(app, host="127.0.0.1", port=5002, threads=200)
