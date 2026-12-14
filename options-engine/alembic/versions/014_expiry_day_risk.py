"""Expiry-day safety: lot reduction + elevated signal score threshold

Revision ID: 014
Revises: 013
Create Date: 2026-06-30
"""

from alembic import op

revision = "014"
down_revision = "013"


def upgrade():
    op.execute(
        """
        ALTER TABLE paper_auto_config
          ADD COLUMN IF NOT EXISTS expiry_day_lot_reduction_pct DECIMAL(5,2) DEFAULT 50.00,
          ADD COLUMN IF NOT EXISTS expiry_day_min_score         DECIMAL(5,2) DEFAULT 0.00
        """
    )


def downgrade():
    op.execute(
        """
        ALTER TABLE paper_auto_config
          DROP COLUMN IF EXISTS expiry_day_lot_reduction_pct,
          DROP COLUMN IF EXISTS expiry_day_min_score
        """
    )
