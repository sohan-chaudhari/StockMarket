"""Add safety-feature config columns + order metadata for v3.0 engine

Revision ID: 007
Revises: 006
Create Date: 2026-06-26

New paper_auto_config columns:
  - max_consecutive_losses    stop auto-exec after N consecutive SL hits
  - max_single_trade_loss_pct skip trade if potential loss > Z% of capital
  - daily_target_pct          auto-disable once daily P&L > target %
  - win_streak_boost_enabled  +10% lots after 3 consecutive wins
  - breakeven_sl_trigger_pct  move SL to entry after +X% in profit
  - hold_exit_profit_pct      exit on HOLD if already ≥40% towards TP
  - hold_exit_minutes         exit ALL on HOLD if it persists > N minutes
  - flip_score_threshold      require this score to open reverse trade after flip

Also raises min_signal_score default from 70 → 95 for all new rows.

New paper_orders columns:
  - tp2_price        second TP tier from analytics targets list
  - tp3_price        third TP tier from analytics targets list
  - fill_latency_ms  simulated AngelOne execution latency
"""

from alembic import op

revision = "007"
down_revision = "006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ── paper_auto_config: safety & automation columns ─────────────────────────
    op.execute("""
        ALTER TABLE paper_auto_config
          ADD COLUMN IF NOT EXISTS max_consecutive_losses    INTEGER      NOT NULL DEFAULT 3,
          ADD COLUMN IF NOT EXISTS max_single_trade_loss_pct DECIMAL(5,2) NOT NULL DEFAULT 2.00,
          ADD COLUMN IF NOT EXISTS daily_target_pct          DECIMAL(5,2) NOT NULL DEFAULT 5.00,
          ADD COLUMN IF NOT EXISTS win_streak_boost_enabled  BOOLEAN      NOT NULL DEFAULT TRUE,
          ADD COLUMN IF NOT EXISTS breakeven_sl_trigger_pct  DECIMAL(5,2) NOT NULL DEFAULT 15.00,
          ADD COLUMN IF NOT EXISTS hold_exit_profit_pct      DECIMAL(5,2) NOT NULL DEFAULT 40.00,
          ADD COLUMN IF NOT EXISTS hold_exit_minutes         INTEGER      NOT NULL DEFAULT 5,
          ADD COLUMN IF NOT EXISTS flip_score_threshold      DECIMAL(5,2) NOT NULL DEFAULT 95.00
    """)

    # Raise min_signal_score default to 95 for all NEW rows (existing rows unchanged)
    op.execute("""
        ALTER TABLE paper_auto_config
          ALTER COLUMN min_signal_score SET DEFAULT 95.00
    """)

    # ── paper_orders: multi-TP tier + latency audit ────────────────────────────
    op.execute("""
        ALTER TABLE paper_orders
          ADD COLUMN IF NOT EXISTS tp2_price       DECIMAL(10,2) NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS tp3_price       DECIMAL(10,2) NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS fill_latency_ms INTEGER       NOT NULL DEFAULT 0
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE paper_auto_config
          DROP COLUMN IF EXISTS max_consecutive_losses,
          DROP COLUMN IF EXISTS max_single_trade_loss_pct,
          DROP COLUMN IF EXISTS daily_target_pct,
          DROP COLUMN IF EXISTS win_streak_boost_enabled,
          DROP COLUMN IF EXISTS breakeven_sl_trigger_pct,
          DROP COLUMN IF EXISTS hold_exit_profit_pct,
          DROP COLUMN IF EXISTS hold_exit_minutes,
          DROP COLUMN IF EXISTS flip_score_threshold
    """)
    op.execute("""
        ALTER TABLE paper_auto_config
          ALTER COLUMN min_signal_score SET DEFAULT 70.00
    """)
    op.execute("""
        ALTER TABLE paper_orders
          DROP COLUMN IF EXISTS tp2_price,
          DROP COLUMN IF EXISTS tp3_price,
          DROP COLUMN IF EXISTS fill_latency_ms
    """)
