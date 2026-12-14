# AngelOne SmartAPI - Complete Option Chain Guide

## Summary: AngelOne Provides Everything Except FII/DII

AngelOne SmartAPI provides **complete option chain data** including:
- ✅ Option Greeks (Delta, Gamma, Theta, Vega)
- ✅ Implied Volatility
- ✅ **Open Interest (OI) and OI Change** ← Critical for our strategy!
- ✅ LTP, OHLC, Volume
- ✅ Market Depth (Top 5 bid/ask)
- ✅ Real-time WebSocket updates

**The ONLY missing piece**: FII/DII institutional positioning (get from NSE)

---

## API Endpoints Breakdown

### 1. Option Greeks API
**Endpoint**: `POST /rest/secure/angelbroking/marketData/v1/optionGreek`

**Request**:
```json
{
    "name": "NIFTY",
    "expirydate": "28FEB2024"
}
```

**Response** (per strike):
```json
{
    "name": "NIFTY",
    "expiry": "28FEB2024",
    "strikePrice": "21500.000000",
    "optionType": "CE",
    "delta": "0.492400",
    "gamma": "0.002800",
    "theta": "-4.091800",
    "vega": "2.296700",
    "impliedVolatility": "16.330000",
    "tradeVolume": "24048.00"
}
```

**Use For**:
- Delta, Gamma, Theta, Vega calculations
- Implied Volatility
- Strike-by-strike analysis

---

### 2. Quote API (THE KEY - HAS OPEN INTEREST!)
**Method**: `smart_api.getMarketData()`

**Request**:
```python
params = {
    "mode": "FULL",
    "exchangeTokens": {
        "NFO": ["12345"]  # Option contract token
    }
}
```

**Response**:
```json
{
    "ltp": 125.50,
    "open": 120.00,
    "high": 130.00,
    "low": 118.00,
    "close": 122.00,
    "oi": 1250000,              ← OPEN INTEREST
    "oichange": 50000,          ← OI CHANGE
    "volume": 245000,
    "bidprice": 125.00,
    "askprice": 126.00,
    "bidqty": 5000,
    "askqty": 4500,
    "netchange": 3.50,
    "percentchange": 2.87,
    "uppercircuit": 150.00,
    "lowercircuit": 100.00,
    "52weekhigh": 200.00,
    "52weeklow": 80.00,
    "depth": {
        "buy": [...],  // Top 5 bids
        "sell": [...]  // Top 5 asks
    }
}
```

**Use For**:
- **OI Velocity & Acceleration** (our edge!)
- **OI Reversal Exit** (wall OI drops >15%)
- PCR calculation
- Market depth analysis
- Bid/ask spread filtering

---

### 3. WebSocket v2 (Real-Time Updates)

**Modes**:
1. `LTP_MODE`: Just price updates
2. `QUOTE`: Basic quote data
3. `SNAP_QUOTE`: **Full depth + OI** ← Use this for option chain

**Subscribe**:
```python
from SmartApi.smartWebSocketV2 import SmartWebSocketV2

ws = SmartWebSocketV2(auth_token, api_key, client_id, feed_token)

# Subscribe to option strikes
correlation_id = "oi_monitor"
mode = 3  # SNAP_QUOTE mode
tokens = [
    {"exchangeType": 2, "tokens": ["12345", "12346"]}  # NFO tokens
]

ws.subscribe(correlation_id, mode, tokens)
```

**Callback Data**:
```python
def on_data(tick):
    print(f"Strike: {tick['token']}")
    print(f"LTP: {tick['ltp']}")
    print(f"OI: {tick['oi']}")           ← Real-time OI
    print(f"OI Change: {tick['oi_chg']}")  ← Real-time OI change
    print(f"Volume: {tick['volume']}")
    print(f"Best Bid: {tick['best_bid']}")
    print(f"Best Ask: {tick['best_ask']}")
```

**Use For**:
- **Real-time OI Reversal detection** (3-min window)
- Live option chain dashboard
- Immediate exit signals

---

### 4. Historical Candle Data
**Method**: `smart_api.getCandleData()`

**Parameters**:
```python
params = {
    "exchange": "NFO",
    "symboltoken": "12345",
    "interval": "THREE_MINUTE",
    "fromdate": "2024-02-01 09:15",
    "todate": "2024-02-01 15:30"
}
```

**Use For**:
- IV Rank (252-day IV history)
- Backtesting
- OI trend analysis
- Historical volatility

---

## Complete Option Chain Construction

```python
from src.api.angelone_client import get_angel_client
from src.database.db_manager import get_db_manager

angel = get_angel_client()
db = get_db_manager()

# 1. Get instrument master (list of all strikes)
instrument_list = angel.smart_api.searchScrip("NFO", "NIFTY")

# 2. Filter for specific expiry
expiry = "28FEB2024"
strikes = [
    instr for instr in instrument_list 
    if instr['expiry'] == expiry
]

# 3. Fetch data for each strike
option_chain = []

for strike in strikes:
    token = strike['symboltoken']
    
    # Get Quote (has OI!)
    quote = angel.get_quote("NFO", token)
    
    # Get Greeks
    greeks = angel.get_option_greeks("NIFTY", expiry)
    greeks_for_strike = [
        g for g in greeks 
        if g['strikePrice'] == strike['strike']
    ][0]
    
    # Merge into complete record
    option_chain.append({
        'symbol': 'NIFTY',
        'expiry_date': expiry,
        'strike': strike['strike'],
        'option_type': strike['optiontype'],
        'timestamp': datetime.now(),
        
        # From Quote API
        'ltp': quote['ltp'],
        'oi': quote['oi'],                    ← OI from AngelOne!
        'oi_change': quote['oi_change'],      ← OI Change from AngelOne!
        'volume': quote['volume'],
        'bid': quote['best_bid'],
        'ask': quote['best_ask'],
        
        # From Greeks API
        'delta': float(greeks_for_strike['delta']),
        'gamma': float(greeks_for_strike['gamma']),
        'theta': float(greeks_for_strike['theta']),
        'vega': float(greeks_for_strike['vega']),
        'iv': float(greeks_for_strike['impliedVolatility']) / 100
    })

# 4. Insert to database
db.insert_option_chain_snapshot(option_chain)
```

---

## OI Reversal Exit Implementation

```python
# WebSocket callback for real-time OI monitoring
def on_tick(tick_data):
    strike_token = tick_data['token']
    current_oi = tick_data['oi']
    
    # Get OI from 3 minutes ago
    query = """
        SELECT oi FROM option_chain 
        WHERE symboltoken = %s 
        AND timestamp >= NOW() - INTERVAL '3 minutes'
        ORDER BY timestamp ASC LIMIT 1
    """
    result = db.execute_query(query, (strike_token,), fetch=True)
    oi_3min_ago = result[0]['oi'] if result else current_oi
    
    # OI Reversal Detection
    if oi_3min_ago > 0:
        oi_drop_pct = (oi_3min_ago - current_oi) / oi_3min_ago
        
        if oi_drop_pct > 0.15:  # 15% OI drop
            logger.warning(f"🚨 OI REVERSAL: Wall OI dropped {oi_drop_pct*100:.1f}%")
            logger.warning(f"   {oi_3min_ago:,} → {current_oi:,}")
            
            # Exit position immediately
            exit_position(
                strike_token=strike_token,
                reason="OI_REVERSAL",
                priority=4  # High priority (per exit priority system)
            )
```

---

## What We Calculate Ourselves

AngelOne provides raw data. We calculate:

1. **PCR (Put-Call Ratio)**:
   ```python
   call_oi = sum(opt['oi'] for opt in chain if opt['option_type'] == 'CE')
   put_oi = sum(opt['oi'] for opt in chain if opt['option_type'] == 'PE')
   pcr = put_oi / call_oi
   ```

2. **OI Velocity**:
   ```python
   oi_velocity = (current_oi - oi_3min_ago) / (3 * 60)  # OI change per second
   ```

3. **Max Pain**:
   ```python
   # Calculate total loss for MMs at each strike
   max_pain = strike_with_minimum_total_loss
   ```

4. **GEX (Gamma Exposure)**:
   ```python
   gex = sum(opt['gamma'] * opt['oi'] * opt['spot'] * lot_size for opt in chain)
   ```

5. **OI Walls**:
   ```python
   call_wall = max(opt['oi'] for opt in chain if opt['option_type'] == 'CE')
   put_wall = max(opt['oi'] for opt in chain if opt['option_type'] == 'PE')
   ```

---

## Summary: NSE Scraping is 95% Unnecessary

**AngelOne provides**:
- ✅ Open Interest (Quote API)
- ✅ OI Change (Quote API)
- ✅ Greeks (Greeks API)
- ✅ IV (Greeks API)
- ✅ Volume (Quote API)
- ✅ Market Depth (Quote API)
- ✅ Real-time updates (WebSocket)

**NSE needed ONLY for**:
- ❗ FII/DII institutional positioning (daily 3:30 PM)

**This is perfect for our strategy! 🎉**
