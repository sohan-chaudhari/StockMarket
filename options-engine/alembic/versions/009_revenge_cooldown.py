"""Add revenge-trading cooldown timer columns to paper_auto_config

Revision ID: 009
Revises: 008
Create Date: 2026-06-26

New paper_auto_config columns:
  - revenge_cooldown_hours  how long to block auto-exec after hitting max_consecutive_losses
                            (default 2 hours — user-configurable in settings)
  - revenge_cooldown_until  nullable timestamp (IST) set when Gate 9 trips;
                            cleared automatically when cooldown expires
"""

from alembic import op

revision      = "009"
down_revision = "008"
branch_labels = None
depends_on    = None


def upgrade():
    op.execute("""
        ALTER TABLE paper_auto_config
          ADD COLUMN IF NOT EXISTS revenge_cooldown_hours DECIMAL(4,1) NOT NULL DEFAULT 2.0,
          ADD COLUMN IF NOT EXISTS revenge_cooldown_until TIMESTAMPTZ
    """)


def downgrade():
    op.execute("""
        ALTER TABLE paper_auto_config
          DROP COLUMN IF EXISTS revenge_cooldown_hours,
          DROP COLUMN IF EXISTS revenge_cooldown_until
    """)
