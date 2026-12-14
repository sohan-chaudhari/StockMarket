"""Add performance indexes to paper_orders and paper_auto_config

Revision ID: 010
Revises: 009
Create Date: 2026-06-27

Indexes added:
  paper_orders(status)                                  — monitoring_tick open-order scan
  paper_orders(user_id, status)                         — per-user open/complete queries
  paper_orders(user_id, symbol, strikeprice, optiontype)— duplicate-strike Gate 3 lookup
  paper_orders(user_id, status, closed_at DESC)         — daily P&L / history queries
  paper_orders(symbol, status)                          — signal-flip close by symbol
  paper_auto_config(auto_execute_enabled) WHERE TRUE    — partial index, dispatch fan-out
"""

from alembic import op

revision      = "010"
down_revision = "009"
branch_labels = None
depends_on    = None


def upgrade():
    op.execute("CREATE INDEX IF NOT EXISTS ix_paper_orders_status ON paper_orders (status)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_paper_orders_user_status ON paper_orders (user_id, status)")
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_paper_orders_user_symbol_strike_opt "
        "ON paper_orders (user_id, symbol, strikeprice, optiontype)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_paper_orders_user_status_closed "
        "ON paper_orders (user_id, status, closed_at DESC)"
    )
    op.execute("CREATE INDEX IF NOT EXISTS ix_paper_orders_symbol_status ON paper_orders (symbol, status)")
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_paper_auto_config_enabled "
        "ON paper_auto_config (auto_execute_enabled) WHERE auto_execute_enabled = TRUE"
    )


def downgrade():
    op.execute("DROP INDEX IF EXISTS ix_paper_orders_status")
    op.execute("DROP INDEX IF EXISTS ix_paper_orders_user_status")
    op.execute("DROP INDEX IF EXISTS ix_paper_orders_user_symbol_strike_opt")
    op.execute("DROP INDEX IF EXISTS ix_paper_orders_user_status_closed")
    op.execute("DROP INDEX IF EXISTS ix_paper_orders_symbol_status")
    op.execute("DROP INDEX IF EXISTS ix_paper_auto_config_enabled")
