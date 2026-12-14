"""Add advanced auto-execution config + order metadata columns

Revision ID: 006
Revises: 005
Create Date: 2026-06-26

Adds to paper_auto_config:
  - trailing_sl_enabled / trigger_pct / distance_pct
  - min_rr_ratio
  - post_sl_cooldown_secs / post_sl_score_threshold
  - use_analytics_tp_sl

Adds to paper_orders:
  - original_sl  (SL at entry; never mutated so trailing is auditable)
  - rr_at_entry  (R:R ratio when the trade was opened)
  - tp_sl_source ('ANALYTICS' | 'CONFIG')
  - trailing_active (flag set true once trailing SL kicks in)
"""

from alembic import op

revision = "006"
down_revision = "005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ── paper_auto_config: new risk management columns ─────────────────────────
    op.execute("""
        ALTER TABLE paper_auto_config
          ADD COLUMN IF NOT EXISTS trailing_sl_enabled       BOOLEAN     NOT NULL DEFAULT TRUE,
          ADD COLUMN IF NOT EXISTS trailing_sl_trigger_pct   DECIMAL(6,2) NOT NULL DEFAULT 20.00,
          ADD COLUMN IF NOT EXISTS trailing_sl_distance_pct  DECIMAL(6,2) NOT NULL DEFAULT 30.00,
          ADD COLUMN IF NOT EXISTS min_rr_ratio              DECIMAL(6,2) NOT NULL DEFAULT 1.00,
          ADD COLUMN IF NOT EXISTS post_sl_cooldown_secs     INTEGER      NOT NULL DEFAULT 600,
          ADD COLUMN IF NOT EXISTS post_sl_score_threshold   DECIMAL(6,2) NOT NULL DEFAULT 95.00,
          ADD COLUMN IF NOT EXISTS use_analytics_tp_sl       BOOLEAN      NOT NULL DEFAULT TRUE
    """)

    # ── paper_orders: audit / trailing metadata ────────────────────────────────
    op.execute("""
        ALTER TABLE paper_orders
          ADD COLUMN IF NOT EXISTS original_sl    DECIMAL(10,2) NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS rr_at_entry    DECIMAL(8,4)  NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS tp_sl_source   VARCHAR(20)   NOT NULL DEFAULT 'CONFIG',
          ADD COLUMN IF NOT EXISTS trailing_active BOOLEAN      NOT NULL DEFAULT FALSE
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE paper_auto_config
          DROP COLUMN IF EXISTS trailing_sl_enabled,
          DROP COLUMN IF EXISTS trailing_sl_trigger_pct,
          DROP COLUMN IF EXISTS trailing_sl_distance_pct,
          DROP COLUMN IF EXISTS min_rr_ratio,
          DROP COLUMN IF EXISTS post_sl_cooldown_secs,
          DROP COLUMN IF EXISTS post_sl_score_threshold,
          DROP COLUMN IF EXISTS use_analytics_tp_sl
    """)
    op.execute("""
        ALTER TABLE paper_orders
          DROP COLUMN IF EXISTS original_sl,
          DROP COLUMN IF EXISTS rr_at_entry,
          DROP COLUMN IF EXISTS tp_sl_source,
          DROP COLUMN IF EXISTS trailing_active
    """)
