"""Drop legacy paper_positions and paper_trade_history tables (orphaned by migration 005)

Revision ID: 011
Revises: 010
Create Date: 2026-06-27

Migration 004 created paper_positions and paper_trade_history.
Migration 005 replaced both with paper_orders as the single source of truth.
These tables have been unused since 005 — this migration removes them.
"""

from alembic import op

revision      = "011"
down_revision = "010"
branch_labels = None
depends_on    = None


def upgrade():
    op.execute("DROP TABLE IF EXISTS paper_trade_history CASCADE")
    op.execute("DROP TABLE IF EXISTS paper_positions CASCADE")


def downgrade():
    # Recreating the original minimal schemas for rollback safety
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS paper_positions (
            id         SERIAL PRIMARY KEY,
            user_id    UUID NOT NULL,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS paper_trade_history (
            id         SERIAL PRIMARY KEY,
            user_id    UUID NOT NULL,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
        """
    )
