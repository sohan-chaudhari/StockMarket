"""
Compare WebSocket V2 ticks and HTTP LTP values side-by-side for NIFTY spot (99926000).
This helps determine if the WebSocket feed is delayed or sending the wrong contract price.

Usage:
    python scripts/compare_ws_http.py
"""

import sys
import os
import time
import pyotp
import logging
import threading
from datetime import datetime

# Reconfigure stdout to utf-8 for Windows console
if sys.stdout and hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

# Add project root to path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from SmartApi import SmartConnect
from SmartApi.smartWebSocketV2 import SmartWebSocketV2
from src.utils.config import load_config
from src.utils.price_formatter import convert_paise_to_rupees

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S")
logging.getLogger("SmartApi.smartWebSocketV2").setLevel(logging.CRITICAL)
logging.getLogger("urllib3").setLevel(logging.WARNING)

class CompareFeeds:
    def __init__(self, config_path="config/config.yaml"):
        self.config = load_config(config_path)["angelone"]
        self.smart_api = None
        self.auth_token = None
        self.feed_token = None
        self.ws = None
        self.ws_connected = False
        self.last_ws_price = 0.0
        self.last_ws_time = "N/A"
        self._stop = False

    def login(self) -> bool:
        print("Logging in to AngelOne...")
        try:
            self.smart_api = SmartConnect(api_key=self.config["api_key"])
            totp_secret = self.config["totp_secret"].replace(" ", "").replace("\n", "").strip()
            missing_padding = len(totp_secret) % 8
            if missing_padding:
                totp_secret += "=" * (8 - missing_padding)
            totp = pyotp.TOTP(totp_secret).now()

            data = self.smart_api.generateSession(
                clientCode=self.config["client_id"],
                password=self.config["password"],
                totp=totp,
            )

            if data["status"]:
                self.auth_token = data["data"]["jwtToken"]
                self.feed_token = self.smart_api.getfeedToken()
                print("✅ Login successful!")
                return True
            else:
                print(f"❌ Login failed: {data['message']}")
                return False
        except Exception as e:
            print(f"❌ Login exception: {e}")
            return False

    def _on_data(self, wsapp, msg):
        if isinstance(msg, dict):
            token = str(msg.get("token") or msg.get("tk") or msg.get("subscription_token", ""))
            price = msg.get("last_traded_price") or msg.get("ltp") or msg.get("lp")
            if token == "99926000" and price is not None:
                self.last_ws_price = convert_paise_to_rupees(float(price))
                self.last_ws_time = datetime.now().strftime('%H:%M:%S.%f')[:-3]

    def _on_open(self, wsapp):
        self.ws_connected = True
        print("✅ WebSocket connected! Subscribing to NIFTY (99926000)...")
        cid = f"sub_{int(time.time())}"
        token_list = [{"exchangeType": 1, "tokens": ["99926000"]}]
        self.ws.subscribe(cid, 1, token_list)

    def _http_poller(self):
        print("🚀 HTTP Poller started (polling every 2s)...")
        print("=" * 80)
        print(f"{'Time':^12} | {'WebSocket Price':^20} | {'HTTP LTP Price':^20} | {'Difference':^12}")
        print("=" * 80)
        
        while not self._stop:
            try:
                # Poll HTTP LTP
                # exchange="NSE", symbol_token="99926000"
                data = self.smart_api.ltpData("NSE", "Nifty 50", "99926000")
                http_price = 0.0
                if data and data.get("status") and "data" in data:
                    http_price = float(data["data"]["ltp"])
                
                ws_price = self.last_ws_price
                diff = ws_price - http_price if ws_price > 0 and http_price > 0 else 0.0
                
                curr_time = datetime.now().strftime('%H:%M:%S')
                print(f"{curr_time:<12} | {ws_price:20.2f} | {http_price:20.2f} | {diff:+12.2f}")
            except Exception as e:
                print(f"HTTP Poll error: {e}")
            time.sleep(2)

    def run(self):
        if not self.login():
            return
            
        # Start HTTP poller in background
        threading.Thread(target=self._http_poller, daemon=True).start()

        # Connect WS
        self.ws = SmartWebSocketV2(
            self.auth_token,
            self.config["api_key"],
            self.config["client_id"],
            self.feed_token,
        )
        self.ws.on_data = self._on_data
        self.ws.on_open = self._on_open
        self.ws.on_error = lambda w, e: print(f"WS error: {e}")
        self.ws.on_close = lambda w, *a: print("WS closed")

        try:
            self.ws.connect()
        except KeyboardInterrupt:
            print("\nComparison stopped by user.")
        finally:
            self._stop = True
            if self.ws:
                try:
                    self.ws.close_connection()
                except Exception:
                    pass

if __name__ == "__main__":
    compare = CompareFeeds()
    compare.run()
