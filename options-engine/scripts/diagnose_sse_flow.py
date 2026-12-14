"""
End-to-End WebSocket to SSE Pipeline Diagnostic.
This script replicates the exact data pipeline of the signal engine:
1. Loads historical NIFTY Spot candles from the Database to prime the cache.
2. Connects to the live WebSocket feed.
3. Processes ticks through:
   a. convert_paise_to_rupees (Price Formatter)
   b. update_live_candle (DataCache)
   c. Serializing the SSE payload (providers.py price_stream)
4. Prints the output at every stage in real-time.

Usage:
    python scripts/diagnose_sse_flow.py
"""

import sys
import os
import time
import pyotp
import logging
import threading
from datetime import datetime, timedelta
import pandas as pd
import pytz
import json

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
from src.database.db_manager import get_db_manager
from scripts.engine.data_cache import DataCache

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S"
)
logging.getLogger("SmartApi.smartWebSocketV2").setLevel(logging.CRITICAL)
logging.getLogger("urllib3").setLevel(logging.WARNING)

class PipelineDiagnostic:
    def __init__(self, config_path="config/config.yaml"):
        self.config = load_config(config_path)["angelone"]
        self.smart_api = None
        self.auth_token = None
        self.feed_token = None
        self.ws = None
        self.ws_connected = False
        self.cache = DataCache()
        self.db = get_db_manager()
        self._stop_hb = False

    def load_history(self) -> bool:
        print("Loading NIFTY Spot history from DB...")
        try:
            # 1 = NIFTY Spot ticker ID in database
            db_candles = self.db.get_optimized_ohlc(
                ticker_id=1,
                start_time=datetime.now() - timedelta(days=5),
                end_time=datetime.now(),
                limit=1000
            )
            
            if db_candles.empty:
                print("❌ No historical candles found in DB. Cache cannot be primed.")
                return False
                
            if "timestamp" in db_candles.columns:
                db_candles = db_candles.rename(columns={"timestamp": "time"})
            db_candles["time"] = pd.to_datetime(db_candles["time"])
            if db_candles["time"].dt.tz is not None:
                db_candles["time"] = db_candles["time"].dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)
                
            sc = self.cache.symbols.get("NIFTY")
            sc.ohlc = db_candles
            print(f"✅ Loaded {len(db_candles)} candles. Cache is primed! Last row time: {sc.ohlc['time'].iloc[-1]}")
            return True
        except Exception as e:
            print(f"❌ Failed to load history from DB: {e}")
            return False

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
                
                if token == "99926000" and price is not None:
                    # 1. Convert Price
                    price_rupees = convert_paise_to_rupees(float(price))
                    print(f"\n[{datetime.now().strftime('%H:%M:%S.%f')[:-3]}] 🔵 STEP 1: RAW TICK RECV")
                    print(f"  Token: {token} | Raw Price: {price} | Rupees: {price_rupees:.2f}")

                    sc = self.cache.symbols.get("NIFTY")
                    
                    # 2. Update live candle in Cache (mimics DataWorker & DataCache logic)
                    with self.cache.lock:
                        sc.spot_ltp = price_rupees
                        
                        last_row_before = sc.ohlc.iloc[-1].to_dict() if not sc.ohlc.empty else {}
                        print(f"🔵 STEP 2: CACHE STATE BEFORE UPDATE")
                        print(f"  Last Row: time={last_row_before.get('time')} | O={last_row_before.get('open')} | H={last_row_before.get('high')} | L={last_row_before.get('low')} | C={last_row_before.get('close')} | V={last_row_before.get('volume')}")
                        
                        updated = self.cache.update_live_candle(
                            token, price_rupees, volume=0, is_index=True, symbol="NIFTY"
                        )
                        
                        last_row_after = sc.ohlc.iloc[-1].to_dict() if not sc.ohlc.empty else {}
                        print(f"🔵 STEP 3: CACHE STATE AFTER UPDATE (Returned updated={updated})")
                        print(f"  Last Row: time={last_row_after.get('time')} | O={last_row_after.get('open')} | H={last_row_after.get('high')} | L={last_row_after.get('low')} | C={last_row_after.get('close')} | V={last_row_after.get('volume')}")

                    # 3. Simulate SSE payload generation (mimics providers.py price_stream logic)
                    with self.cache.lock:
                        spot_ltp = sc.spot_ltp
                        _last = sc.ohlc.iloc[-1]
                        _ts = _last.get("time")
                        if _ts is not None:
                            _ts_parsed = pd.to_datetime(_ts)
                            if _ts_parsed.tzinfo is None:
                                _ts_parsed = _ts_parsed.tz_localize("Asia/Kolkata")
                            _time_str = _ts_parsed.isoformat()
                        else:
                            _time_str = None
                        
                        _ohlc_close = float(_last.get("close", 0))
                        _live_close = spot_ltp if spot_ltp > 0 else _ohlc_close
                        _live_high  = max(float(_last.get("high", _live_close)), _live_close)
                        _live_low   = min(float(_last.get("low", _live_close)), _live_close)
                        _candle_ohlc = {
                            "time":   _time_str,
                            "open":   float(_last.get("open", _live_close)),
                            "high":   _live_high,
                            "low":    _live_low,
                            "close":  _live_close,
                            "volume": int(_last.get("volume", 0)),
                        }
                    
                    payload = {
                        "price": spot_ltp,
                        "symbol": "NIFTY",
                        "candle": _candle_ohlc,
                        "trace_id": f"diag_tr_{int(time.time() * 1000) % 100000}"
                    }
                    
                    print(f"🟢 STEP 4: SERIALIZED SSE PAYLOAD (This goes to Frontend)")
                    print(json.dumps(payload, indent=4))
                    print("=" * 80)
        except Exception as e:
            print(f"❌ Error in processing pipeline: {e}")
            import traceback
            traceback.print_exc()

    def _on_open(self, wsapp):
        self.ws_connected = True
        print("✅ WebSocket connection established!")
        print("Subscribing to NIFTY spot (99926000)...")
        cid = f"sub_{int(time.time())}"
        token_list = [{"exchangeType": 1, "tokens": ["99926000"]}]
        try:
            self.ws.subscribe(cid, 1, token_list)
            print("✅ Subscribed successfully. Monitoring tick-to-SSE pipeline... (Press Ctrl+C to stop)\n")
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
        if not self.load_history():
            return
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

        try:
            self.ws.connect()
        except KeyboardInterrupt:
            print("\nPipeline diagnosis stopped by user.")
        finally:
            self._stop_hb = True
            if self.ws:
                try:
                    self.ws.close_connection()
                except Exception:
                    pass

if __name__ == "__main__":
    diag = PipelineDiagnostic()
    diag.run()
