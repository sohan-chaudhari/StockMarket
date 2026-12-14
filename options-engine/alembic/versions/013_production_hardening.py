"""Production hardening: duplicate-position constraint + trailing SL persistence

Revision ID: 013
Revises: 012
Create Date: 2026-06-29
"""

from alembic import op

revision = "013"
down_revision = "012"


def upgrade():
    # Partial unique index: only one ALGO position per user+symbol+strike+optiontype
    # at status 'open' or 'open pending'. Partial indexes support WHERE in Postgres 9.3+.
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_paper_orders_algo_open_position
        ON paper_orders (user_id, symbol, strikeprice, optiontype)
        WHERE status IN ('open', 'open pending') AND order_source = 'ALGO'
        """
    )


def downgrade():
    op.execute("DROP INDEX IF EXISTS uq_paper_orders_algo_open_position")
