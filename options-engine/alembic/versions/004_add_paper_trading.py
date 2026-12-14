"""Add paper trading tables (accounts, positions, history)

Revision ID: 004
Revises: 003
Create Date: 2026-06-25
"""

from alembic import op

revision = "004"
down_revision = "003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ---- paper_trading_accounts (one virtual wallet per user) ----
    op.execute("""
        CREATE TABLE IF NOT EXISTS paper_trading_accounts (
            id SERIAL PRIMARY KEY,
            user_id UUID NOT NULL REFERENCES users_auth(user_id) ON DELETE CASCADE,
            virtual_balance DECIMAL(15,2) NOT NULL DEFAULT 1000000.00,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(user_id)
        )
    """)
    op.execute("CREATE INDEX IF NOT EXISTS idx_pt_accounts_user ON paper_trading_accounts(user_id)")

    # ---- paper_positions (open paper trades) ----
    op.execute("""
        CREATE TABLE IF NOT EXISTS paper_positions (
            id SERIAL PRIMARY KEY,
            user_id UUID NOT NULL REFERENCES users_auth(user_id) ON DELETE CASCADE,
            symbol VARCHAR(20) NOT NULL,
            expiry DATE NOT NULL,
            strike INTEGER NOT NULL,
            option_type VARCHAR(2) NOT NULL CHECK (option_type IN ('CE', 'PE')),
            lots INTEGER NOT NULL CHECK (lots > 0),
            lot_size INTEGER NOT NULL,
            entry_price DECIMAL(10,2) NOT NULL,
            entry_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            status VARCHAR(10) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED'))
        )
    """)
    op.execute("CREATE INDEX IF NOT EXISTS idx_pt_positions_user ON paper_positions(user_id)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_pt_positions_status ON paper_positions(status)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_pt_positions_symbol ON paper_positions(symbol)")

    # ---- paper_trade_history (closed trades with realised P&L) ----
    op.execute("""
        CREATE TABLE IF NOT EXISTS paper_trade_history (
            id SERIAL PRIMARY KEY,
            position_id INTEGER NOT NULL REFERENCES paper_positions(id),
            user_id UUID NOT NULL,
            symbol VARCHAR(20) NOT NULL,
            expiry DATE NOT NULL,
            strike INTEGER NOT NULL,
            option_type VARCHAR(2) NOT NULL,
            lots INTEGER NOT NULL,
            lot_size INTEGER NOT NULL,
            entry_price DECIMAL(10,2) NOT NULL,
            exit_price DECIMAL(10,2) NOT NULL,
            entry_at TIMESTAMP NOT NULL,
            exit_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            pnl DECIMAL(12,2) NOT NULL,
            pnl_pct DECIMAL(8,4) NOT NULL
        )
    """)
    op.execute("CREATE INDEX IF NOT EXISTS idx_pt_history_user ON paper_trade_history(user_id)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_pt_history_exit_at ON paper_trade_history(exit_at DESC)")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS paper_trade_history CASCADE")
    op.execute("DROP TABLE IF EXISTS paper_positions CASCADE")
    op.execute("DROP TABLE IF EXISTS paper_trading_accounts CASCADE")
