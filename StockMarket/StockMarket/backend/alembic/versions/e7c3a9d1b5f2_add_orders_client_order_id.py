"""add client_order_id idempotency key to orders (limit orders)

Revision ID: e7c3a9d1b5f2
Revises: d2a7e4b9c1f3
Create Date: 2026-12-11

Adds a nullable `orders.client_order_id` plus UNIQUE(user_id, client_order_id)
for LIMIT_ENTRY orders.

Why: a market order opens a position at once, so a replayed submission
(double-click / browser or network retry) is collapsed by
positions.client_order_id (c9f1a2b3d4e5). A limit order that has to wait for
its price has NO position yet, so the same protection needs a key on the order
row itself. Only a database UNIQUE constraint can arbitrate two concurrent
identical requests across threads/processes and survive a restart.

Safety / footprint:
  * `client_order_id` is NULLABLE. Postgres treats NULLs as distinct in a UNIQUE
    index, so every existing row (all TP/SL, all NULL) and every request from a
    client that sends no key stays valid -- no backfill, no NOT NULL.
  * `orders` is a small table (pending TP/SL rows + a few queued limit orders);
    ADD COLUMN + CREATE UNIQUE INDEX are effectively instant. The large
    `candles` table is not touched.

DEPLOY ORDER: the column is declared on the Table but deliberately NOT mapped on
the ORM `Order` class (see models.py), so code that runs before this migration
keeps TP/SL execution, market orders and positions working; only limit orders are
off (the two limit routes answer 503, the Limit button stays hidden) and they
switch on by themselves within ~15 s of `alembic upgrade head`, no restart.
Still apply it as part of the release: `Base.metadata.create_all()` (migrate.py)
never adds a column to an existing table.

Written to be idempotent (existence-checked), like c9f1a2b3d4e5: a no-op against
a database that already built `orders` from models.py (a fresh dev/CI database).
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'e7c3a9d1b5f2'
down_revision: Union[str, Sequence[str], None] = 'd2a7e4b9c1f3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _column_exists(conn, table, column):
    return conn.execute(sa.text("""
        SELECT 1 FROM information_schema.columns
        WHERE table_name = :table AND column_name = :column
    """), {"table": table, "column": column}).scalar() is not None


def _constraint_exists(conn, table, name):
    return conn.execute(sa.text("""
        SELECT 1 FROM information_schema.table_constraints
        WHERE table_name = :table AND constraint_name = :name
    """), {"table": table, "name": name}).scalar() is not None


def upgrade() -> None:
    """Upgrade schema."""
    conn = op.get_bind()
    if not _column_exists(conn, "orders", "client_order_id"):
        op.add_column(
            "orders",
            sa.Column("client_order_id", sa.String(length=64), nullable=True),
        )
    if not _constraint_exists(conn, "orders", "uix_orders_user_client_order"):
        op.create_unique_constraint(
            "uix_orders_user_client_order",
            "orders",
            ["user_id", "client_order_id"],
        )


def downgrade() -> None:
    """Downgrade schema.

    Only ever run against a disposable test database. Dropping the key removes
    the idempotency guarantee for queued limit orders (a replayed request could
    again queue a second one) -- exactly the pre-migration state. Any queued
    LIMIT_ENTRY rows are left in place with their reserved funds; cancel or let
    them expire first.
    """
    op.drop_constraint("uix_orders_user_client_order", "orders", type_="unique")
    op.drop_column("orders", "client_order_id")
