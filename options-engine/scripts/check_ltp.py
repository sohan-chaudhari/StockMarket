"""
Query the AngelOne HTTP API to verify the LTP of NIFTY and BANKNIFTY Spot.
"""

import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from src.api.angelone_client import get_angel_client

def main():
    client = get_angel_client()
    print("Logging in to AngelOne...")
    if not client.login():
        print("❌ Login failed")
        return
        
    print("Login successful! Fetching LTP values...")
    
    nifty_spot = client.get_ltp(exchange="NSE", symbol_token="99926000")
    banknifty_spot = client.get_ltp(exchange="NSE", symbol_token="99926009")
    
    print("-" * 50)
    print(f"NIFTY Spot (99926000) LTP: {nifty_spot}")
    print(f"BANKNIFTY Spot (99926009) LTP: {banknifty_spot}")
    print("-" * 50)

if __name__ == "__main__":
    main()
