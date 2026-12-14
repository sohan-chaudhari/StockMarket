"""
Query the database to check the latest NIFTY Spot candles.
"""

import sys
import os
from datetime import datetime, timedelta
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from src.database.db_manager import get_db_manager

def main():
    db = get_db_manager()
    print("Fetching the latest NIFTY spot candles from database...")
    
    # Query latest candles (time DESC)
    query = """
        SELECT time, open, high, low, close, volume
        FROM intraday_candles_5m
        WHERE ticker_id = 1
        ORDER BY time DESC
        LIMIT 20
    """
    
    rows = db.execute_query(query, fetch=True)
    if not rows:
        print("No candles found in the database.")
        return
        
    df = pd.DataFrame(rows)
    df = df.sort_values("time")
    
    print(f"Loaded {len(df)} candles.")
    print(df.tail(15).to_string(index=False))

if __name__ == "__main__":
    main()
