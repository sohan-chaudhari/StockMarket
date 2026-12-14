"""
Standalone NIFTY Tick Monitor.
Connects directly to the AngelOne WebSocket V2 and prints every NIFTY spot tick
in real-time to stdout so you can monitor the live feed.

Usage:
    python scripts/monitor_nifty_ticks.py
"""

import sys
import os
import time
import pyotp
import logging
import threading
from datetime import datetime

# Reconfigure stdout/stderr to utf-8 for Windows console emojis
if sys.stdout and hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
if sys.stderr and hasattr(sys.stderr, 'reconfigure'):
    try:
        sys.stderr.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

# Add project root to path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from SmartApi import SmartConnect
from SmartApi.smartWebSocketV2 import SmartWebSocketV2
from src.utils.config import load_config
from src.utils.price_formatter import convert_paise_to_rupees

# Configure logging to only show our clean print statements plus connection updates
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S"
)
# Silence noise from SmartAPI library loggers
logging.getLogger("SmartApi.smartWebSocketV2").setLevel(logging.CRITICAL)
logging.getLogger("urllib3").setLevel(logging.WARNING)

class NiftyMonitor:
    def __init__(self, config_path="config/config.yaml"):
        self.config = load_config(config_path)["angelone"]
        self.smart_api = None
        self.auth_token = None
        self.feed_token = None
        self.ws = None
        self.ws_connected = False
        self._stop_hb = False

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
        try:
            if isinstance(msg, dict):
                token = str(msg.get("token") or msg.get("tk") or msg.get("subscription_token", ""))
                price = msg.get("last_traded_price") or msg.get("ltp") or msg.get("lp")
                
                if not token or price is None:
                    return

                price_rupees = convert_paise_to_rupees(float(price))
                
                if token == "99926000":
                    print(
                        f"🔥 [NIFTY LIVE TICK] Time: {datetime.now().strftime('%H:%M:%S.%f')[:-3]} | "
                        f"Price: {price_rupees:.2f} (Raw: {price})",
                        flush=True
                    )
        except Exception as e:
            print(f"Error parsing tick data: {e}")

    def _on_open(self, wsapp):
        self.ws_connected = True
        print("✅ WebSocket connection established!")
        
        # Subscribe to NIFTY (99926000)
        # Exchange 1 = NSE, Mode 1 = LTP (Last Traded Price mode)
        print("Subscribing to NIFTY spot (99926000)...")
        cid = f"sub_{int(time.time())}"
        token_list = [
            {"exchangeType": 1, "tokens": ["99926000"]}
        ]
        try:
            self.ws.subscribe(cid, 1, token_list)
            print("✅ Subscribed successfully. Monitoring NIFTY ticks now... (Press Ctrl+C to stop)\n")
            print("=" * 80)
        except Exception as e:
            print(f"❌ Subscription failed: {e}")

    def _on_close(self, wsapp, *args):
        self.ws_connected = False
        print(f"⚠️ WebSocket closed (args={args})")

    def _on_error(self, wsapp, error):
        print(f"❌ WebSocket error: {error}")

    def _heartbeat_sender(self):
        while not self._stop_hb:
            time.sleep(25)
            if self.ws_connected and self.ws and hasattr(self.ws, "wsapp") and self.ws.wsapp:
                try:
                    self.ws.wsapp.send("ping")
                except Exception as e:
                    print(f"Heartbeat send failed: {e}")

    def run(self):
        if not self.login():
            return
            
        print("Connecting WebSocket...")
        self.ws = SmartWebSocketV2(
            self.auth_token,
            self.config["api_key"],
            self.config["client_id"],
            self.feed_token,
        )

        self.ws.on_data = self._on_data
        self.ws.on_open = self._on_open
        self.ws.on_error = self._on_error
        self.ws.on_close = self._on_close

        # Start heartbeat
        threading.Thread(target=self._heartbeat_sender, daemon=True).start()

        # Connect (blocks or runs thread; connect is blocking by default, so we run in main thread)
        try:
            self.ws.connect()
        except KeyboardInterrupt:
            print("\nMonitoring stopped by user.")
        finally:
            self._stop_hb = True
            if self.ws:
                try:
                    self.ws.close_connection()
                except Exception:
                    pass

if __name__ == "__main__":
    monitor = NiftyMonitor()
    monitor.run()
