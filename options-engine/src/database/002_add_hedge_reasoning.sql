-- Migration 002: Add hedge_reasoning column for storing hedge explanations
-- This enables the system to store and display user-friendly hedge recommendations

-- Add hedge_reasoning column to user_manual_positions
ALTER TABLE user_manual_positions
  ADD COLUMN IF NOT EXISTS hedge_reasoning TEXT NULL;

-- Add index for performance (optional but recommended)
CREATE INDEX IF NOT EXISTS idx_hedge_reasoning ON user_manual_positions(hedge_reasoning) WHERE hedge_reasoning IS NOT NULL;

-- Add comment to document the column purpose
COMMENT ON COLUMN user_manual_positions.hedge_reasoning IS 
  'User-friendly explanation of why hedge is recommended, includes strike rationale, protection level, risk/reward analysis, and recommendation';

-- Verify the column was added
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 
        FROM information_schema.columns 
        WHERE table_name = 'user_manual_positions' 
        AND column_name = 'hedge_reasoning'
    ) THEN
        RAISE NOTICE '✅ Migration 002 complete: hedge_reasoning column added successfully';
    ELSE
        RAISE EXCEPTION '❌ Migration 002 failed: hedge_reasoning column not found';
    END IF;
END $$;
