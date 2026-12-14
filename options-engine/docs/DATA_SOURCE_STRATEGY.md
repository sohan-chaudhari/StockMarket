# Data Source Strategy - CORRECTED

## ✅ PRIMARY SOURCE: AngelOne SmartAPI (Everything Except FII/DII)

AngelOne provides **complete option chain data** via multiple endpoints:

### 1. Option Greeks API
**Endpoint**: `POST /rest/secure/angelbroking/marketData/v1/optionGreek`

**Provides**:
- Delta, Gamma, Theta, Vega
- Implied Volatility
- Trade Volume
- Strike, Expiry, Option Type

### 2. Quote API (THE KEY - HAS OPEN INTEREST!)
**Endpoint**: Market Data → Quote API

**Provides**:
- ✅ **Open Interest (OI)**
- ✅ **Change in OI**
- LTP, Open, High, Low, Close
- Volume, Traded Quantity
- **Market Depth** (Top 5 bid/ask with price, quantity, orders)
- Best bid/ask prices
- Net change, % change
- Circuit limits (upper/lower)
- 52-week high/low

### 3. WebSocket v2 (Real-time Updates)
**Modes**:
- `LTP_MODE`: Just price
- `QUOTE`: Basic quote data
- `SNAP_QUOTE`: **Full depth + OI** (use this for option chain)

**Provides**:
- Real-time LTP, OI, Volume
- Live OI changes (for OI Reversal Exit detection!)
- Market depth updates

### 4. Historical Candle Data
**Provides**:
- OHLC historical data
- Volume history
- For backtesting and IV Rank calculation

---

## ❗ ONLY NSE Source: FII/DII Institutional Data

**The ONLY thing AngelOne doesn't provide**:
- FII/DII participant-wise positioning
- Published daily at 3:30 PM by NSE
- Framework A's institutional intelligence edge

---

## Updated Implementation Pattern

```python
from src.api.angelone_client import get_angel_client
from src.data.nse_fetcher import get_nse_fetcher

angel = get_angel_client()
nse = get_nse_fetcher()

# PRIMARY: AngelOne Quote API for EVERYTHING
# Fetch full option chain with OI, Greeks, Depth
option_chain = []

for strike in strikes:
    # Get Quote (has OI!)
    quote = angel.get_quote("NFO", strike_token)
    
    # Get Greeks
    greeks = angel.get_option_greeks("NIFTY", "28FEB2024")
    
    # Merge into single record
    option_chain.append({
        'strike': strike,
        'ltp': quote['ltp'],
        'oi': quote['oi'],  # ← FROM ANGELONE QUOTE API!
        'oi_change': quote['oi_change'],  # ← THIS TOO!
        'volume': quote['volume'],
        'bid': quote['best_bid'],
        'ask': quote['best_ask'],
        'delta': greeks['delta'],
        'gamma': greeks['gamma'],
        'theta': greeks['theta'],
        'vega': greeks['vega'],
        'iv': greeks['iv']
    })

# SECONDARY: NSE for FII/DII ONLY (daily at 3:30 PM)
fii_dii = nse.fetch_fii_dii_data()
db.insert_fii_dii_data(fii_dii['date'], fii_dii)
```

---

## WebSocket for Real-Time OI Reversal Detection

```python
# Subscribe to option strikes in SNAP_QUOTE mode
angel.subscribe_websocket(tokens, mode="SNAP_QUOTE")

# Callback receives real-time OI updates
def on_tick(tick_data):
    current_oi = tick_data['oi']
    oi_3min_ago = get_oi_from_db(3_minutes_ago)
    
    # OI Reversal Exit Logic
    if (oi_3min_ago - current_oi) / oi_3min_ago > 0.15:
        logger.warning("🚨 OI REVERSAL: Wall OI dropped >15%")
        exit_position(reason="OI_REVERSAL")
```

---

## What We DON'T Need NSE For

~~Open Interest~~ → AngelOne Quote API ✅  
~~OI Change~~ → AngelOne Quote API ✅  
~~Market Depth~~ → AngelOne Quote API ✅  
~~Greeks~~ → AngelOne Greeks API ✅  
~~IV~~ → AngelOne Greeks API ✅  
~~Volume~~ → AngelOne Quote API ✅  
~~52w High/Low~~ → AngelOne Quote API ✅

**NSE needed ONLY for**: FII/DII institutional positioning

---

## Data Refresh Strategy

| Data | Source | API/Mode | Frequency |
|------|--------|----------|-----------|
| OI, Volume, Depth | AngelOne | Quote API | Every 3 min |
| Greeks, IV | AngelOne | Greeks API | Every 3 min |
| Real-time OI | AngelOne | WebSocket SNAP_QUOTE | Live stream |
| FII/DII | NSE | Web scraping | Daily 3:30 PM |
| India VIX | AngelOne | Market Data API | Every 3 min |

---

## Error Handling

**AngelOne fails** → HALT trading (primary source down)  
**NSE FII/DII fails** → Use yesterday's data (acceptable 18+ hour lag)

---

## Summary: NSE Scraping is 95% Unnecessary

**Before correction**: Thought we needed NSE for OI  
**After correction**: AngelOne Quote API has everything except FII/DII

**Benefits**:
1. ✅ No scraping anti-bot issues (except daily FII/DII)
2. ✅ Reliable authenticated API
3. ✅ Real-time WebSocket for OI Reversal detection
4. ✅ Market depth for bid/ask analysis

**This is WAY better!** 🎉
