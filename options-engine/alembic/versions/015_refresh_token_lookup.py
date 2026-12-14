"""Add SHA-256 lookup column to refresh_tokens for O(1) validation

Revision ID: 015
Revises: 014
Create Date: 2026-07-01
"""

from alembic import op

revision = "015"
down_revision = "014"


def upgrade():
    op.execute(
        "ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS token_lookup VARCHAR(64)"
    )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_refresh_token_lookup "
        "ON refresh_tokens(token_lookup) WHERE token_lookup IS NOT NULL"
    )


def downgrade():
    op.execute("DROP INDEX IF EXISTS idx_refresh_token_lookup")
    op.execute("ALTER TABLE refresh_tokens DROP COLUMN IF EXISTS token_lookup")
