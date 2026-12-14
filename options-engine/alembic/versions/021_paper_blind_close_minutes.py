"""paper_auto_config.blind_close_minutes (audit 2026-11-04, P3).

Revision ID: 021
Revises: 020
Create Date: 2026-11-04

P3 added a watchdog that closes a position the engine can no longer price
(`BLIND_CLOSE_EST`) after `blind_close_minutes`, and exposed the knob in
`GET/PUT /api/paper/config`. The column itself was never created, so:

* the engine always fell back to the hard-coded 15 minutes, and
* saving the form (`PUT /api/paper/config` builds `UPDATE ... blind_close_minutes = %s`
  from `_CONFIG_FIELDS`) failed with `column "blind_close_minutes" does not exist`.

Same additive, idempotent style as 020.
"""

from alembic import op

revision = "021"
down_revision = "020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE paper_auto_config "
        "ADD COLUMN IF NOT EXISTS blind_close_minutes NUMERIC(6, 2) NOT NULL DEFAULT 15"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE paper_auto_config DROP COLUMN IF EXISTS blind_close_minutes")
