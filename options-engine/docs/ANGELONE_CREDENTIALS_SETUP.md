# AngelOne SmartAPI - Credentials Setup Guide

## IMPORTANT: Development Only (No Order Execution)

This setup is for **algorithm development and backtesting ONLY**.
- ✅ We fetch market data (OI, Greeks, prices)
- ✅ We fetch historical data for backtesting
- ❌ We do NOT execute any orders

## Required API Access

When creating your SmartAPI app, you need:

| API Type | Required? | What For |
|----------|-----------|----------|
| **Market Data Feeds** | ✅ **YES** | Quote, Greeks, OI, LTP, WebSocket |
| **Historical Data** | ✅ **YES** | OHLC candles for backtesting |
| Trading APIs | ❌ **NO** | Order execution (not needed) |
| Publisher APIs | ❌ **NO** | Third-party publishing |

---

## Step 1: Register for SmartAPI

1. **Visit**: https://smartapi.angelbroking.com/
2. **Click**: "Register" or "Create Account"
3. **Requirements**:
   - You need an **active Angel One trading + demat account**
   - If you don't have one, open account at: https://www.angelone.in/

## Step 2: Create API Application

After logging in to SmartAPI portal:

1. **Dashboard** → Click "Create App"
2. **Fill Details**:
   - App Name: `Options Algorithm Development`
   - App Type: Select **"Personal"**
   - **API Access**: Select:
     - ✅ Market Data Feeds
     - ✅ Historical Data
     - ❌ Trading (uncheck this - not needed)
   - Redirect URL: `http://localhost` (not used)
   
3. **Submit** and wait for approval (usually instant)

## Step 3: Get Your Credentials

Once approved, you'll receive:

### 1. API Key
- Found in: SmartAPI Dashboard → Your App → API Key
- Format: `xxxxxxxx` (alphanumeric string)
- **Copy this** - you'll need it in `config.yaml`

### 2. Client ID
- This is your **Angel One Trading Client ID**
- Same as your login ID for Angel One trading account
- Format: Usually starts with `A` or `S` followed by numbers (e.g., `A12345678`)

### 3. Password
- Your **Angel One trading account password**
- Same password you use to login to Angel One app/website

### 4. TOTP Secret (2FA)
- **Important**: You need to enable TOTP for API access
- Steps:
  1. Login to Angel One mobile app
  2. Profile → Settings → Security
  3. Enable **"API Access"** or **"2FA for API"**
  4. You'll get a **TOTP Secret Key** (long alphanumeric string)
  5. **Save this secret** - it's shown only once!

## Step 4: Update config.yaml

Edit `C:\Leverage\Options\v1\config\config.yaml`:

```yaml
angelone:
  api_key: "your_api_key_here"              # From SmartAPI dashboard
  client_id: "A12345678"                    # Your Angel One client ID
  password: "your_trading_password"         # Your Angel One password
  totp_secret: "ABCD1234EFGH5678"          # TOTP secret from Angel One app
```

## Step 5: Install Required Package

```bash
pip install pyotp
```

This is needed for TOTP (2FA) generation.

## Security Notes

⚠️ **NEVER commit config.yaml to Git**
- Add `config/config.yaml` to `.gitignore`
- Keep credentials secure

⚠️ **TOTP Secret is critical**
- If you lose it, you'll need to regenerate from Angel One app
- Store it in a password manager

## Verification

After adding credentials, run:

```bash
python scripts/verify_angelone_api.py
```

This will test:
1. Authentication
2. Greeks API (Delta, Gamma, Theta, Vega, IV)
3. Quote API (OI, OI Change, Market Depth)
4. Historical data
5. All data requirements for the strategy

## Troubleshooting

### "Invalid TOTP" Error
- TOTP secret is wrong or missing
- Regenerate from Angel One app

### "Invalid Credentials" Error
- Check API Key, Client ID, Password
- Ensure Angel One account is active

### "API Access Disabled" Error
- Enable API access in Angel One mobile app
- Profile → Security → Enable API Access

## Rate Limits

AngelOne SmartAPI has rate limits:
- **Quote API**: ~50 requests/second
- **Greeks API**: Be conservative, ~10 requests/minute
- **WebSocket**: No rate limit (recommended for real-time data)

For 3-minute snapshots, we're well within limits!

## Next Steps

Once credentials are set up:
1. Run verification script
2. Test option chain fetching
3. Verify OI data is available
4. Test WebSocket for real-time updates
