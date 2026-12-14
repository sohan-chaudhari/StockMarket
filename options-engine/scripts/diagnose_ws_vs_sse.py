"""
SSE vs Server Cache Side-by-Side Diagnostic.
Subscribes to the SSE endpoint AND polls /api/status to read the server's
cached spot_ltp. This reveals if the SSE generator is reading stale/different
data from the cache vs what the REST API returns.

Usage:
    python scripts/diagnose_ws_vs_sse.py

Requires: dashboard server running on http://localhost:5001
"""

import sys
import json
import time
import requests
from datetime import datetime

if sys.stdout and hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

SSE_URL = "http://localhost:5001/api/price_stream?symbol=NIFTY"
STATUS_URL = "http://localhost:5001/api/status"

def get_auth_token():
    try:
        resp = requests.post("http://localhost:5001/api/auth/login",
                             json={"email": "e2e-trace-test@example.com", "password": "E2eTestPass123!"},
                             timeout=5)
        if resp.status_code == 200:
            return resp.json().get("access_token")
    except Exception:
        pass
    return None

def get_cache_price(headers):
    """Fetch the server's cached spot_ltp from the API."""
    try:
        resp = requests.get(STATUS_URL, headers=headers, timeout=3)
        if resp.status_code == 200:
            data = resp.json()
            return data.get("nifty", 0), data.get("exchange_status", "?")
    except Exception as e:
        return None, str(e)

def main():
    token = get_auth_token()
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"

    sse_headers = {"Accept": "text/event-stream"}
    if token:
        sse_headers["Authorization"] = f"Bearer {token}"

    # Warm up: get baseline cache price
    cache_price, status = get_cache_price(headers)
    print(f"Server cache spot_ltp: {cache_price}  (status: {status})\n")

    print("Connecting to SSE endpoint...")
    try:
        response = requests.get(SSE_URL, headers=sse_headers, stream=True, timeout=60)
        if response.status_code != 200:
            print(f"SSE: FAIL HTTP {response.status_code}")
            return

        header = f"{'TIME':<10} {'SSE_PRICE':<12} {'CACHE_LTP':<12} {'DELTA':<10} {'WS_HEALTH':<12} {'SSE_CANDLE_CLOSE':<16}"
        print("=" * len(header))
        print(header)
        print("=" * len(header))

        for line in response.iter_lines():
            if not line:
                continue
            line_str = line.decode("utf-8").strip()
            if not line_str.startswith("data:"):
                continue
            try:
                payload = json.loads(line_str[5:].strip())
            except json.JSONDecodeError:
                continue

            sse_price = payload.get("price", 0)
            sse_candle = payload.get("candle", {})
            sse_close = sse_candle.get("close", 0) if sse_candle else 0

            # Immediately query the server cache for current spot_ltp
            cache_price, _ = get_cache_price(headers)

            delta = sse_price - (cache_price or 0)
            _now = datetime.now().strftime("%H:%M:%S")

            marker = "  <-- MISMATCH" if cache_price and abs(delta) > 0.01 else ""
            ws_ok = "WS_OK" if cache_price and cache_price > 0 else "NO_WS"

            print(f"{_now:<10} {sse_price:<12.2f} {str(cache_price or 'N/A'):<12} {delta:<+10.2f} {ws_ok:<12} {sse_close:<16.2f}{marker}")

    except requests.exceptions.ConnectionError:
        print("\nConnection error. Is dashboard running on :5001?")
    except KeyboardInterrupt:
        print("\nStopped.")

if __name__ == "__main__":
    main()
