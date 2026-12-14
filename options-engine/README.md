# Options Trading Algorithm - Phase 1 Data Infrastructure

> **⚠️ DEVELOPMENT ONLY - NO ORDER EXECUTION**  
> This is for algorithm development and backtesting. No trades are executed.  
> Required API Access: Market Data Feeds + Historical Data (NOT Trading APIs)

## Project Structure

```
C:\Leverage\Options\v1\
├── config/
│   └── config.yaml          # Configuration (DB, API keys, trading params)
├── database/
│   └── schema.sql           # PostgreSQL schema (7 tables)
├── src/
│   ├── api/
│   │   └── angelone_client.py   # AngelOne SmartAPI client
│   ├── data/
│   │   └── nse_fetcher.py       # NSE data fetcher (option chain, FII/DII, VIX)
│   ├── database/
│   │   └── db_manager.py        # PostgreSQL connection manager
│   └── utils/
│       └── logger.py            # Logging utilities
├── scripts/
│   ├── setup_database.py    # Database setup script
│   └── test_phase1.py       # Test suite
├── logs/                    # Auto-created
├── requirements.txt         # Python dependencies
└── README.md               # This file
```

## Setup Instructions

### 1. Install PostgreSQL

Download and install PostgreSQL 15+ from: https://www.postgresql.org/download/

Create a database user and set password:
```sql
CREATE USER postgres WITH PASSWORD 'your_password';
ALTER USER postgres WITH SUPERUSER;
```

### 2. Install Python Dependencies

```bash
cd C:\Leverage\Options\v1
pip install -r requirements.txt
```

**Note**: TA-Lib requires manual installation:
- Download TA-Lib from: https://www.lfd.uci.edu/~gohlke/pythonlibs/#ta-lib
- Install: `pip install TA_Lib‑0.4.28‑cp311‑cp311‑win_amd64.whl`

### 3. Configure Settings

Edit `config/config.yaml`:
- Update PostgreSQL password
- Add AngelOne API credentials
- Adjust trading parameters

### 4. Setup Database

```bash
cd C:\Leverage\Options\v1
python scripts\setup_database.py
```

This will:
- Create `options_trading_live` database
- Initialize 7 tables with indexes
- Verify setup

### 5. Run Tests

```bash
python scripts\test_phase1.py
```

This tests:
- Database connection
- VIX data insertion
- NSE option chain fetch
- India VIX fetch
- FII/DII data fetch
- Option chain database insertion

## Database Schema

### Tables Created:
1. **market_data** - Underlying OHLCV (NIFTY, BANKNIFTY, FINNIFTY)
2. **option_chain** - Real-time option snapshots (OI, IV, Greeks)
3. **fii_dii_data** - Daily FII/DII institutional positioning
4. **india_vix** - India VIX history
5. **calculated_metrics** - Regime scores, PCR, GEX, etc.
6. **trades** - Trade log with P&L tracking
7. **signals** - Signal history for validation

## Configuration Options

### Trading Parameters
- **symbols**: NIFTY, BANKNIFTY, FINNIFTY
- **capital**: Total trading capital
- **risk_per_trade**: 2% (default)
- **daily_loss_limit**: 2% kill-switch

### Data Fetching
- **snapshot_interval**: 180 seconds (3 minutes)
- **historical_days**: 252 (for IV Rank)
- **fii_dii_fetch_time**: "15:30" daily

## Next Steps (Phase 2 & 3)

After Phase 1 verification:
1. Implement IV Rank reliability check
2. Add exit priority ordering
3. Build core trading modules:
   - Market Regime Detector
   - IV Engine
   - OI Scanner
   - Entry Signal Generator
   - Exit Manager

## Troubleshooting

### PostgreSQL Connection Error
- Verify PostgreSQL service is running
- Check `config.yaml` credentials
- Ensure database exists: `SELECT datname FROM pg_database;`

### NSE Data Fetch Fails
- NSE has anti-scraping measures
- Session initialization may need retry
- Market hours: 9:15 AM - 3:30 PM IST

### Import Errors
- Ensure all `__init__.py` files exist
- Run from project root: `C:\Leverage\Options\v1`
- Add to PYTHONPATH if needed

## API Credentials

### AngelOne SmartAPI
Register at: https://smartapi.angelbroking.com/

Required:
- API Key
- Client ID
- Password
- TOTP Secret (for 2FA)

## License
Proprietary - Internal Use Only
