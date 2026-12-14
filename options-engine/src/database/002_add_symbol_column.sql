-- Migration 002: Add symbol column to user_manual_positions
-- This column is critical for matching WebSocket price ticks to positions

-- Add symbol column (trading symbol like 'NIFTY30MAR2623000PE')
ALTER TABLE user_manual_positions 
ADD COLUMN IF NOT EXISTS symbol VARCHAR(100);

-- Create index for fast WebSocket lookups
CREATE INDEX IF NOT EXISTS idx_user_manual_positions_symbol ON user_manual_positions(symbol);

-- Add comment
COMMENT ON COLUMN user_manual_positions.symbol IS 'Trading symbol for matching WebSocket price ticks (e.g., NIFTY30MAR2623000PE)';
