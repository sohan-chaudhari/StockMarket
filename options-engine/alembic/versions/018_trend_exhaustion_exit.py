"""Add exhaustion_exit_enabled setting for trend-exhaustion exit + entry freeze

Revision ID: 018
Revises: 017
Create Date: 2026-07-13

calculate_exhaustion() (src/strategies/generators/base_scorer.py) already
computes an ADX-based exhaustion status (>45) every cycle, but it was purely
decorative on the exit side — only used to tighten SL on an already-profitable
position, never to force a full exit or block new entries. This column is the
per-user toggle for the new unconditional exit + same-direction re-entry
freeze (see paper_trading_engine.py: _maybe_exit_on_trend_exhaustion, Gate 12).
Defaults TRUE; setting it FALSE reverts to the prior tighten-only behavior.
"""

from alembic import op

revision = "018"
down_revision = "017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE paper_auto_config
        ADD COLUMN IF NOT EXISTS exhaustion_exit_enabled BOOLEAN DEFAULT TRUE
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE paper_auto_config
        DROP COLUMN IF EXISTS exhaustion_exit_enabled
    """)
