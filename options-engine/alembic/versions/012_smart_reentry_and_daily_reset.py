"""Smart re-entry gates and daily auto-exec reset

Revision ID: 012
Revises: 011
Create Date: 2026-06-29

New paper_auto_config columns:
  - auto_disabled_by_target_date DATE
        Set to today's IST date whenever the daily-target gate fires.
        A morning-reset job at 9:10 AM IST clears this and re-enables auto-exec
        for every row where the date is from a PREVIOUS day.
        Rows where this is NULL were manually disabled by the user and are left alone.

  - profit_cooldown_secs INT DEFAULT 180
        Gate 3B cooldown (seconds) after a PROFITABLE exit (TARGET_HIT, BREAKEVEN_HIT,
        EOD_EXIT, FLIP_EXIT). Replaces signal_cooldown_secs for profitable closes.

  - loss_cooldown_secs INT DEFAULT 600
        Gate 3B cooldown (seconds) after SL_HIT. Longer than profit cooldown —
        a losing trade signals caution, so the engine waits longer before re-entering.

  - max_daily_algo_trades INT DEFAULT 2
        Gate 3C: max ALGO-sourced entries per strike per calendar day (IST).
        Prevents unlimited same-strike recycling on a strong trending day.
        Set to 0 to disable the gate entirely.
"""

from alembic import op

revision      = "012"
down_revision = "011"
branch_labels = None
depends_on    = None


def upgrade():
    op.execute("""
        ALTER TABLE paper_auto_config
          ADD COLUMN IF NOT EXISTS auto_disabled_by_target_date DATE,
          ADD COLUMN IF NOT EXISTS profit_cooldown_secs          INT NOT NULL DEFAULT 180,
          ADD COLUMN IF NOT EXISTS loss_cooldown_secs            INT NOT NULL DEFAULT 600,
          ADD COLUMN IF NOT EXISTS max_daily_algo_trades         INT NOT NULL DEFAULT 2
    """)


def downgrade():
    op.execute("""
        ALTER TABLE paper_auto_config
          DROP COLUMN IF EXISTS auto_disabled_by_target_date,
          DROP COLUMN IF EXISTS profit_cooldown_secs,
          DROP COLUMN IF EXISTS loss_cooldown_secs,
          DROP COLUMN IF EXISTS max_daily_algo_trades
    """)
