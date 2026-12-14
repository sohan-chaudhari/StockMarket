"""Add beta_access_codes and user_beta_access tables for exclusive paper trading access.

Revision ID: 019
Revises: 018
Create Date: 2026-07-21

Implements a developer-issued redeem-code gate for paper trading / auto-execution.
Only users who have redeemed a valid code (in user_beta_access) can access the
paper trading panel and auto-execution dispatch. The global paper_trading_enabled
kill-switch (config.yaml) still applies on top of this — both gates must pass.
"""

from alembic import op

revision = "019"
down_revision = "018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE IF NOT EXISTS beta_access_codes (
            code        VARCHAR(32)  PRIMARY KEY,
            max_uses    INTEGER      NOT NULL DEFAULT 1,
            uses_so_far INTEGER      NOT NULL DEFAULT 0,
            is_active   BOOLEAN      NOT NULL DEFAULT TRUE,
            note        TEXT,
            created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
        )
    """)
    op.execute("""
        CREATE TABLE IF NOT EXISTS user_beta_access (
            user_id     UUID         NOT NULL REFERENCES users_auth(user_id) ON DELETE CASCADE,
            code_used   VARCHAR(32)  NOT NULL REFERENCES beta_access_codes(code),
            redeemed_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
            is_active   BOOLEAN      NOT NULL DEFAULT TRUE,
            PRIMARY KEY (user_id)
        )
    """)


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS user_beta_access")
    op.execute("DROP TABLE IF EXISTS beta_access_codes")
