"""Add DB CHECK constraint enforcing non-negative virtual_balance

Revision ID: 017
Revises: 016
Create Date: 2026-07-09

Balance non-negativity was previously enforced only at the application level
(the SELECT ... FOR UPDATE + available-balance check in
paper_trading_engine.py before placing an order). A DB CHECK constraint adds
a second, defense-in-depth guarantee that no code path — a future bug, a
manual UPDATE, a race — can ever leave a balance negative.
"""

from alembic import op

revision = "017"
down_revision = "016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE paper_trading_accounts
        ADD CONSTRAINT chk_virtual_balance_nonneg CHECK (virtual_balance >= 0)
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE paper_trading_accounts
        DROP CONSTRAINT IF EXISTS chk_virtual_balance_nonneg
    """)
