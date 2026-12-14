"""Persist HOLD-start timestamps per symbol (Gate: HOLD_EXIT timing survives restart)

Revision ID: 016
Revises: 015
Create Date: 2026-07-09

Before this, hold_start was purely in-memory (paper_trading_engine.py's
self._hold_start dict) and was approximated from the oldest open order's
filled_at on restart — which conflates "position opened" with "HOLD signal
started" and can be hours off. HOLD state is a symbol-level signal-engine
concept (not per-order, not per-user), so it gets its own tiny table rather
than a column on paper_orders.
"""

from alembic import op

revision = "016"
down_revision = "015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE IF NOT EXISTS paper_hold_state (
            symbol        VARCHAR(20) PRIMARY KEY,
            hold_start_ts TIMESTAMPTZ NOT NULL,
            updated_at    TIMESTAMPTZ DEFAULT NOW()
        )
    """)


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS paper_hold_state CASCADE")
