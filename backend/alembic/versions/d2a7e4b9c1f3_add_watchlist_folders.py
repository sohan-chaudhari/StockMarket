"""add watchlist folders

Revision ID: d2a7e4b9c1f3
Revises: c9f1a2b3d4e5
Create Date: 2026-12-11

Adds two small tables for user-made watchlist folders:

  watchlist_folders       (id, user_id -> users ON DELETE CASCADE, name, position, created_at)
                          UNIQUE(user_id, name)
  watchlist_folder_items  (id, folder_id -> watchlist_folders ON DELETE CASCADE, ticker, added_at)
                          UNIQUE(folder_id, ticker)

`user_watchlist` (the flat starred list, i.e. the "All" list) is NOT touched, and neither is any candle table.
Existing rows, endpoints and star buttons are unaffected; a user with no folders behaves exactly as before.

Idempotent (existence-checked), like c9f1a2b3d4e5: it is a no-op against a database that already built these tables
from models.py (migrate.py runs Base.metadata.create_all() on every boot).
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'd2a7e4b9c1f3'
down_revision: Union[str, Sequence[str], None] = 'c9f1a2b3d4e5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _table_exists(conn, name):
    return sa.inspect(conn).has_table(name)


def upgrade() -> None:
    conn = op.get_bind()
    if not _table_exists(conn, 'watchlist_folders'):
        op.create_table(
            'watchlist_folders',
            sa.Column('id', sa.Integer(), primary_key=True),
            sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.user_id', ondelete='CASCADE'), nullable=False),
            sa.Column('name', sa.String(30), nullable=False),
            sa.Column('position', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('created_at', sa.DateTime(), nullable=True),
            sa.UniqueConstraint('user_id', 'name', name='uix_watchlist_folder_name'),
        )
        op.create_index('ix_watchlist_folders_id', 'watchlist_folders', ['id'])
        op.create_index('ix_watchlist_folders_user_id', 'watchlist_folders', ['user_id'])
    if not _table_exists(conn, 'watchlist_folder_items'):
        op.create_table(
            'watchlist_folder_items',
            sa.Column('id', sa.Integer(), primary_key=True),
            sa.Column('folder_id', sa.Integer(), sa.ForeignKey('watchlist_folders.id', ondelete='CASCADE'), nullable=False),
            sa.Column('ticker', sa.String(50), nullable=False),
            sa.Column('added_at', sa.DateTime(), nullable=True),
            sa.UniqueConstraint('folder_id', 'ticker', name='uix_watchlist_folder_item'),
        )
        op.create_index('ix_watchlist_folder_items_id', 'watchlist_folder_items', ['id'])
        op.create_index('ix_watchlist_folder_items_folder_id', 'watchlist_folder_items', ['folder_id'])


def downgrade() -> None:
    conn = op.get_bind()
    if _table_exists(conn, 'watchlist_folder_items'):
        op.drop_table('watchlist_folder_items')
    if _table_exists(conn, 'watchlist_folders'):
        op.drop_table('watchlist_folders')
