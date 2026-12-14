-- Migration: Add actual_protection_pct column to user_manual_positions
-- This tracks the actual protection percentage achieved (locked_profit / current_pnl)
-- versus the requested protection_level (user input)

ALTER TABLE user_manual_positions 
ADD COLUMN IF NOT EXISTS actual_protection_pct NUMERIC(5,2) DEFAULT 0.0;

COMMENT ON COLUMN user_manual_positions.actual_protection_pct IS 
'Actual protection % achieved based on locked_profit vs current_pnl. May differ from protection_level due to market prices.';

-- Also ensure hedge_quantity column exists (should already exist from previous migrations)
ALTER TABLE user_manual_positions 
ADD COLUMN IF NOT EXISTS hedge_quantity NUMERIC(10,2) DEFAULT 0.0;

COMMENT ON COLUMN user_manual_positions.hedge_quantity IS 
'Number of lots hedged. Always equals total lots (no partial hedging in current implementation).';
