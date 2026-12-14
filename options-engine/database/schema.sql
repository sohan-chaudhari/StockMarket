-- PostgreSQL Schema for Options Trading Algorithm
-- Database: options_trading_live
-- Extension: TimescaleDB (optional but recommended)

-- Table 1: Market Data (Underlying instrument OHLCV)
CREATE TABLE IF NOT EXISTS market_data (
    id SERIAL PRIMARY KEY,
    symbol VARCHAR(20) NOT NULL,  -- NIFTY, BANKNIFTY, FINNIFTY
    timestamp TIMESTAMPTZ NOT NULL,
    open DECIMAL(10,2),
    high DECIMAL(10,2),
    low DECIMAL(10,2),
    close DECIMAL(10,2),
    volume BIGINT,
    UNIQUE(symbol, timestamp)
);
CREATE INDEX IF NOT EXISTS idx_market_data_symbol_ts ON market_data(symbol, timestamp DESC);

-- Table 2: Option Chain Snapshots (Real-time OI, IV, Greeks)
CREATE TABLE IF NOT EXISTS option_chain (
    id SERIAL PRIMARY KEY,
    symbol VARCHAR(20) NOT NULL,
    expiry_date DATE NOT NULL,
    strike DECIMAL(10,2) NOT NULL,
    option_type VARCHAR(2) NOT NULL,  -- CE or PE
    timestamp TIMESTAMPTZ NOT NULL,
    spot_price DECIMAL(10,2),
    ltp DECIMAL(10,2),
    oi BIGINT,
    oi_change BIGINT,
    volume BIGINT,
    iv DECIMAL(8,4),  -- IV in decimal (e.g., 0.1845 for 18.45%)
    delta DECIMAL(8,6),
    gamma DECIMAL(8,6),
    theta DECIMAL(8,6),
    vega DECIMAL(8,6),
    bid DECIMAL(10,2),
    ask DECIMAL(10,2),
    bid_qty INT,
    ask_qty INT,
    UNIQUE(symbol, expiry_date, strike, option_type, timestamp)
);
CREATE INDEX IF NOT EXISTS idx_option_chain_lookup ON option_chain(symbol, expiry_date, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_option_chain_strike ON option_chain(strike, timestamp DESC);

-- Table 3: FII/DII Positioning (Daily data from NSE)
CREATE TABLE IF NOT EXISTS fii_dii_data (
    id SERIAL PRIMARY KEY,
    date DATE NOT NULL UNIQUE,
    fii_index_futures_long BIGINT,
    fii_index_futures_short BIGINT,
    fii_index_options_call_long BIGINT,
    fii_index_options_call_short BIGINT,
    fii_index_options_put_long BIGINT,
    fii_index_options_put_short BIGINT,
    dii_index_futures_long BIGINT,
    dii_index_futures_short BIGINT,
    fii_net_position DECIMAL(10,4),  -- Calculated field
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_fii_dii_date ON fii_dii_data(date DESC);

-- Table 4: India VIX History (Daily OHLC)
CREATE TABLE IF NOT EXISTS india_vix (
    id SERIAL PRIMARY KEY,
    date DATE NOT NULL UNIQUE,
    open DECIMAL(8,4),
    high DECIMAL(8,4),
    low DECIMAL(8,4),
    close DECIMAL(8,4),
    timestamp TIMESTAMPTZ DEFAULT NOW()
);

-- Table 5: Calculated Metrics (Regime, IV Environment, OI Signals)
CREATE TABLE IF NOT EXISTS calculated_metrics (
    id SERIAL PRIMARY KEY,
    symbol VARCHAR(20) NOT NULL,
    timestamp TIMESTAMPTZ NOT NULL,
    regime VARCHAR(50),  -- TRENDING_BULL, RANGING, etc.
    regime_score DECIMAL(5,2),
    adx DECIMAL(8,4),
    vwap DECIMAL(10,2),
    ema_20 DECIMAL(10,2),
    iv_rank DECIMAL(5,2),
    iv_percentile DECIMAL(5,2),
    iv_environment VARCHAR(50),  -- BUY_IV, SELL_IV, etc.
    pcr DECIMAL(8,4),
    call_wall DECIMAL(10,2),
    put_wall DECIMAL(10,2),
    net_gex DECIMAL(15,2),
    net_ofi DECIMAL(8,4),
    UNIQUE(symbol, timestamp)
);
CREATE INDEX IF NOT EXISTS idx_calc_metrics_lookup ON calculated_metrics(symbol, timestamp DESC);

-- Table 6: Trade Log (All executed trades)
CREATE TABLE IF NOT EXISTS trades (
    id SERIAL PRIMARY KEY,
    symbol VARCHAR(20) NOT NULL,
    expiry_date DATE NOT NULL,
    strike DECIMAL(10,2) NOT NULL,
    option_type VARCHAR(2) NOT NULL,
    entry_time TIMESTAMPTZ NOT NULL,
    exit_time TIMESTAMPTZ,
    entry_price DECIMAL(10,2),
    exit_price DECIMAL(10,2),
    lots INT,
    lot_size INT,
    entry_score DECIMAL(5,2),
    entry_reason TEXT,
    exit_reason TEXT,
    pnl_gross DECIMAL(12,2),
    pnl_net DECIMAL(12,2),
    total_cost DECIMAL(10,2),
    status VARCHAR(20),  -- OPEN, CLOSED
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_trades_symbol_entry ON trades(symbol, entry_time DESC);
CREATE INDEX IF NOT EXISTS idx_trades_status ON trades(status, entry_time DESC);

-- Table 7: Signal History (For backtesting validation)
CREATE TABLE IF NOT EXISTS signals (
    id SERIAL PRIMARY KEY,
    symbol VARCHAR(20) NOT NULL,
    timestamp TIMESTAMPTZ NOT NULL,
    signal_type VARCHAR(10),  -- BUY, SELL, NO_TRADE
    signal_score DECIMAL(5,2),
    regime_component DECIMAL(5,2),
    iv_component DECIMAL(5,2),
    oi_component DECIMAL(5,2),
    price_component DECIMAL(5,2),
    fii_component DECIMAL(5,2),
    ofi_component DECIMAL(5,2),
    veto_reason TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_signals_lookup ON signals(symbol, timestamp DESC);

-- Optional: TimescaleDB hypertables for time-series optimization
-- Uncomment these lines after installing TimescaleDB extension
-- CREATE EXTENSION IF NOT EXISTS timescaledb;
-- SELECT create_hypertable('market_data', 'timestamp', if_not_exists => TRUE);
-- SELECT create_hypertable('option_chain', 'timestamp', if_not_exists => TRUE);
-- SELECT create_hypertable('calculated_metrics', 'timestamp', if_not_exists => TRUE);

-- Table 8: Permanent Signal Archive (Phase 11.3 Dashboard display)
CREATE TABLE IF NOT EXISTS signal_archive (
    id SERIAL PRIMARY KEY,
    timestamp TIMESTAMPTZ NOT NULL,
    regime VARCHAR(50),
    target_strike VARCHAR(100),
    signal_direction VARCHAR(50),
    premium_price DECIMAL(10,2),
    total_score DECIMAL(5,2),
    adx_value DECIMAL(8,4),
    pcr_value DECIMAL(8,4),
    reasoning TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_signal_archive_ts ON signal_archive(timestamp DESC);

-- Table 9: User Manual Positions (Phase 4: Institutional Features)
CREATE TABLE IF NOT EXISTS user_manual_positions (
    position_id VARCHAR(50) PRIMARY KEY,
    user_id VARCHAR(50) NOT NULL,
    index_name VARCHAR(20) NOT NULL,
    strike INT NOT NULL,
    option_type VARCHAR(2) NOT NULL,
    entry_price DECIMAL(10, 2) NOT NULL,
    lots INT NOT NULL,
    current_price DECIMAL(10, 2),
    pnl DECIMAL(10, 2),
    pnl_pct DECIMAL(6, 2),
    stop_loss DECIMAL(10, 2),
    target DECIMAL(10, 2),
    hedge_suggested BOOLEAN DEFAULT FALSE,
    hedge_strike INT,
    hedge_price DECIMAL(10, 2),
    is_spread BOOLEAN DEFAULT FALSE,
    locked_profit DECIMAL(10, 2),
    max_additional_gain DECIMAL(10, 2),
    added_at TIMESTAMP DEFAULT NOW(),
    last_updated TIMESTAMP DEFAULT NOW(),
    status VARCHAR(20) DEFAULT 'ACTIVE'
);
CREATE INDEX IF NOT EXISTS idx_user_active ON user_manual_positions(user_id, status);

-- Table 10: Hedge Executions (Phase 4: Institutional Features)
CREATE TABLE IF NOT EXISTS hedge_executions (
    execution_id VARCHAR(50) PRIMARY KEY,
    position_id VARCHAR(50) REFERENCES user_manual_positions(position_id),
    user_id VARCHAR(50) NOT NULL,
    original_strike INT NOT NULL,
    hedge_strike INT NOT NULL,
    locked_profit DECIMAL(10, 2),
    max_additional_gain DECIMAL(10, 2),
    executed_at TIMESTAMP DEFAULT NOW(),
    execution_price DECIMAL(10, 2),
    success BOOLEAN DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_execution_user ON hedge_executions(user_id);
