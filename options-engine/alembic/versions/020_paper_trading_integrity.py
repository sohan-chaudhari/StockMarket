"""Paper-trading integrity columns (audit 2026-11-04).

Revision ID: 020
Revises: 019
Create Date: 2026-11-04

Adds the storage the auto-execution audit needs:

* paper_orders.fill_source / fill_age_ms  — which price source filled the order
  and how old it was (P1). Without this, a 97 s-old fill is indistinguishable
  from a tick-live fill in the history.
* paper_auto_config.tp_sl_mode            — 'managed' (analytics may refine TP/SL
  but never widen the user's stop) or 'fixed' (engine never touches them) (P2).
* paper_auto_config.sizing_boost_enabled  — score/ADX lot multipliers become
  opt-in instead of silently multiplying the user's capital % (P4).
* paper_auto_config.drawdown_reset_daily  — peak-equity drawdown resets each
  IST day instead of blocking forever (P5).
* paper_auto_config.auto_disabled_reason / auto_disabled_at — why auto-exec is
  off, so the UI can explain it instead of silently showing PAUSED (P5).
"""

from alembic import op

revision = "020"
down_revision = "019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # paper_orders: fill provenance
    op.execute("ALTER TABLE paper_orders ADD COLUMN IF NOT EXISTS fill_source VARCHAR(16)")
    op.execute("ALTER TABLE paper_orders ADD COLUMN IF NOT EXISTS fill_age_ms INTEGER")

    # paper_auto_config: ownership + sizing + drawdown + reason
    op.execute(
        "ALTER TABLE paper_auto_config ADD COLUMN IF NOT EXISTS "
        "tp_sl_mode VARCHAR(16) NOT NULL DEFAULT 'managed'"
    )
    op.execute(
        "ALTER TABLE paper_auto_config ADD COLUMN IF NOT EXISTS "
        "sizing_boost_enabled BOOLEAN NOT NULL DEFAULT FALSE"
    )
    op.execute(
        "ALTER TABLE paper_auto_config ADD COLUMN IF NOT EXISTS "
        "drawdown_reset_daily BOOLEAN NOT NULL DEFAULT TRUE"
    )
    op.execute(
        "ALTER TABLE paper_auto_config ADD COLUMN IF NOT EXISTS auto_disabled_reason TEXT"
    )
    op.execute(
        "ALTER TABLE paper_auto_config ADD COLUMN IF NOT EXISTS "
        "auto_disabled_at TIMESTAMPTZ"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE paper_orders DROP COLUMN IF EXISTS fill_source")
    op.execute("ALTER TABLE paper_orders DROP COLUMN IF EXISTS fill_age_ms")
    op.execute("ALTER TABLE paper_auto_config DROP COLUMN IF EXISTS tp_sl_mode")
    op.execute("ALTER TABLE paper_auto_config DROP COLUMN IF EXISTS sizing_boost_enabled")
    op.execute("ALTER TABLE paper_auto_config DROP COLUMN IF EXISTS drawdown_reset_daily")
    op.execute("ALTER TABLE paper_auto_config DROP COLUMN IF EXISTS auto_disabled_reason")
    op.execute("ALTER TABLE paper_auto_config DROP COLUMN IF EXISTS auto_disabled_at")
