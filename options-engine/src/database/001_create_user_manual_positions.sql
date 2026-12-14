-- Create user_manual_positions table for position tracking and auto-hedging
-- PostgreSQL migration script
-- Database: options_trading_live

CREATE TABLE IF NOT EXISTS user_manual_positions (
    position_id VARCHAR(50) PRIMARY KEY,
    user_id VARCHAR(100) NOT NULL,
    index_name VARCHAR(50) NOT NULL,
    strike NUMERIC(10, 2) NOT NULL,
    option_type VARCHAR(10) NOT NULL,
    entry_price NUMERIC(12, 4) NOT NULL,
    lots INTEGER NOT NULL,
    current_price NUMERIC(12, 4),
    pnl NUMERIC(15, 4),
    pnl_pct NUMERIC(10, 4),
    stop_loss NUMERIC(12, 4),
    target NUMERIC(12, 4),
    status VARCHAR(20) DEFAULT 'ACTIVE',
    added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    last_updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    hedged_at TIMESTAMP,
    hedge_position_id VARCHAR(50),
    -- Hedge tracking fields
    hedge_suggested BOOLEAN DEFAULT FALSE,
    hedge_suggested_at TIMESTAMP,
    hedge_strike NUMERIC(10, 2),
    -- User-configurable hedge settings
    hedge_trigger_pct NUMERIC(5, 2) DEFAULT 30,
    protection_level NUMERIC(5, 2) DEFAULT 100,
    hedge_cost_limit NUMERIC(10, 2),
    hedge_strike_preference VARCHAR(20) DEFAULT 'dynamic',
    -- Hedge execution tracking (CRITICAL - was missing)
    hedge_price NUMERIC(12, 4),
    hedge_executed BOOLEAN DEFAULT FALSE,
    hedge_executed_at TIMESTAMP,
    is_spread BOOLEAN DEFAULT FALSE,
    locked_profit NUMERIC(15, 4),
    max_additional_gain NUMERIC(15, 4),
    spread_breakeven NUMERIC(10, 2)
);

-- Create indices for faster queries
CREATE INDEX IF NOT EXISTS idx_user_manual_positions_user_id ON user_manual_positions(user_id);
CREATE INDEX IF NOT EXISTS idx_user_manual_positions_status ON user_manual_positions(status);
CREATE INDEX IF NOT EXISTS idx_user_manual_positions_user_status ON user_manual_positions(user_id, status);

-- Create hedge_executions log table
CREATE TABLE IF NOT EXISTS hedge_executions (
    execution_id VARCHAR(50) PRIMARY KEY,
    position_id VARCHAR(50) NOT NULL REFERENCES user_manual_positions(position_id),
    user_id VARCHAR(100) NOT NULL,
    hedge_strike NUMERIC(10, 2),
    hedge_type VARCHAR(20),
    hedge_cost NUMERIC(12, 4),
    locked_profit NUMERIC(15, 4),
    execution_status VARCHAR(20),
    executed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Create index for hedge executions
CREATE INDEX IF NOT EXISTS idx_hedge_executions_position_id ON hedge_executions(position_id);
CREATE INDEX IF NOT EXISTS idx_hedge_executions_user_id ON hedge_executions(user_id);

-- Add comments for documentation
COMMENT ON TABLE user_manual_positions IS 'Stores user manually entered positions for tracking and auto-hedging';
COMMENT ON TABLE hedge_executions IS 'Logs all hedge execution attempts and results';
