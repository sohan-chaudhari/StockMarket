"""Add peak_balance to paper_trading_accounts for max-drawdown gate

Revision ID: 008
Revises: 007
Create Date: 2026-06-26

New paper_trading_accounts column:
  - peak_balance  highest virtual_balance ever reached (default 1,000,000)
                  updated in _close_order whenever balance rises after a profitable trade;
                  used by Gate 4B: block new entries when drawdown from peak
                  exceeds user's max_drawdown_pct setting
"""

from alembic import op

revision    = "008"
down_revision = "007"
branch_labels = None
depends_on  = None


def upgrade():
    op.execute("""
        ALTER TABLE paper_trading_accounts
          ADD COLUMN IF NOT EXISTS peak_balance DECIMAL(15,2) NOT NULL DEFAULT 1000000.00
    """)
    # Initialise peak_balance = MAX(virtual_balance, 1000000) for existing rows
    op.execute("""
        UPDATE paper_trading_accounts
        SET peak_balance = GREATEST(virtual_balance, 1000000.00)
    """)


def downgrade():
    op.execute("ALTER TABLE paper_trading_accounts DROP COLUMN IF EXISTS peak_balance")
