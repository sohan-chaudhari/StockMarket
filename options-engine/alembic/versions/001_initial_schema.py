"""Initial schema: active tables only

Creates only the 8 tables currently used by the application.
All dead/unused tables have been removed.

Revision ID: 001
Revises:
Create Date: 2026-05-28

"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "001"
down_revision = None
branch_labels = None
depends_on = None


def _create_if_not_exists(sql: str):
    op.execute(sql)


def upgrade() -> None:
    # ---- intraday_candles_5m (optimized candles) ----
    _create_if_not_exists("""
        CREATE TABLE IF NOT EXISTS intraday_candles_5m (
            time TIMESTAMPTZ NOT NULL,
            ticker_id INT NOT NULL,
            open DECIMAL(10,2),
            high DECIMAL(10,2),
            low DECIMAL(10,2),
            close DECIMAL(10,2),
            volume BIGINT,
            PRIMARY KEY (ticker_id, time)
        )
    """)

    # ---- Signal Archive ----
    _create_if_not_exists("""
        CREATE TABLE IF NOT EXISTS signal_archive (
            id SERIAL PRIMARY KEY,
            timestamp TIMESTAMPTZ NOT NULL,
            regime VARCHAR(50),
            target_strike VARCHAR(100),
            signal_direction VARCHAR(50),
            premium_price DECIMAL(10,2),
            total_score DECIMAL(5,2),
            adx_value DECIMAL(8,4),
            pcr_value DECIMAL(8,4),
            reasoning TEXT,
            logical_tp DECIMAL(10,2) DEFAULT 0,
            logical_sl DECIMAL(10,2) DEFAULT 0,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
    """)
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_signal_archive_ts "
        "ON signal_archive(timestamp DESC)"
    )

    # ---- Global SMC Cache ----
    _create_if_not_exists("""
        CREATE TABLE IF NOT EXISTS global_smc_cache (
            ticker_id INT NOT NULL,
            timeframe VARCHAR(10) NOT NULL,
            last_candle_time TIMESTAMP NOT NULL,
            smc_data JSONB NOT NULL,
            PRIMARY KEY (ticker_id, timeframe)
        )
    """)

    # ---- SMC Zones ----
    _create_if_not_exists("""
        CREATE TABLE IF NOT EXISTS smc_zones (
            zone_hash VARCHAR(32) NOT NULL,
            ticker_id SMALLINT NOT NULL,
            zone_type VARCHAR(20) NOT NULL,
            direction VARCHAR(10) NOT NULL,
            top REAL NOT NULL,
            bottom REAL NOT NULL,
            strength REAL DEFAULT 1.0,
            timeframe VARCHAR(5) DEFAULT '5m',
            first_detected TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            mitigated BOOLEAN DEFAULT FALSE,
            mitigated_at TIMESTAMPTZ,
            PRIMARY KEY (ticker_id, zone_hash)
        )
    """)

    # ---- Audit / Transparency Tables ----
    _create_if_not_exists("""
        CREATE TABLE IF NOT EXISTS audit_signals (
            signal_id VARCHAR PRIMARY KEY,
            timestamp TIMESTAMP,
            tier VARCHAR,
            direction VARCHAR,
            strike INT,
            confidence_score DECIMAL,
            structure_quality DECIMAL,
            reasoning TEXT,
            status VARCHAR,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    _create_if_not_exists("""
        CREATE TABLE IF NOT EXISTS audit_decisions (
            log_id SERIAL PRIMARY KEY,
            timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            market_conditions JSON,
            base_score DECIMAL,
            structure_score DECIMAL,
            theta_score DECIMAL,
            iv_adjustment INT,
            final_score DECIMAL,
            threshold INT,
            decision VARCHAR,
            reasoning TEXT,
            tier_assigned VARCHAR
        )
    """)

    # ---- User Manual Positions ----
    _create_if_not_exists("""
        CREATE TABLE IF NOT EXISTS user_manual_positions (
            position_id VARCHAR(50) PRIMARY KEY,
            user_id VARCHAR(100) NOT NULL,
            index_name VARCHAR(50) NOT NULL,
            strike NUMERIC(10, 2) NOT NULL,
            option_type VARCHAR(10) NOT NULL,
            lots INTEGER NOT NULL,
            entry_price NUMERIC(12, 4) NOT NULL,
            current_price NUMERIC(12, 4),
            pnl NUMERIC(15, 4),
            pnl_pct NUMERIC(10, 4),
            stop_loss NUMERIC(12, 4),
            target NUMERIC(12, 4),
            hedge_suggested BOOLEAN DEFAULT FALSE,
            hedge_executed BOOLEAN DEFAULT FALSE,
            is_spread BOOLEAN DEFAULT FALSE,
            hedge_suggested_at TIMESTAMP,
            hedge_strike NUMERIC(10, 2),
            hedge_price NUMERIC(12, 4),
            locked_profit NUMERIC(15, 4),
            max_additional_gain NUMERIC(15, 4),
            spread_breakeven NUMERIC(12, 4),
            status VARCHAR(20) DEFAULT 'ACTIVE',
            hedged_at TIMESTAMP,
            hedge_position_id VARCHAR(50),
            added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            last_updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            hedge_reasoning TEXT,
            symbol VARCHAR(100),
            actual_protection_pct NUMERIC(5,2) DEFAULT 0.0,
            hedge_quantity NUMERIC(10,2) DEFAULT 0.0
        )
    """)
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_user_manual_positions_user "
        "ON user_manual_positions(user_id)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_user_manual_positions_status "
        "ON user_manual_positions(status)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_user_manual_positions_user_status "
        "ON user_manual_positions(user_id, status)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_user_manual_positions_symbol "
        "ON user_manual_positions(symbol)"
    )

    # ---- Hedge Executions ----
    _create_if_not_exists("""
        CREATE TABLE IF NOT EXISTS hedge_executions (
            execution_id VARCHAR(50) PRIMARY KEY,
            position_id VARCHAR(50) NOT NULL REFERENCES user_manual_positions(position_id),
            user_id VARCHAR(100) NOT NULL,
            hedge_strike NUMERIC(10, 2),
            hedge_type VARCHAR(20),
            hedge_cost NUMERIC(12, 4),
            locked_profit NUMERIC(15, 4),
            execution_status VARCHAR(20),
            executed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_hedge_executions_position_id "
        "ON hedge_executions(position_id)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_hedge_executions_user_id "
        "ON hedge_executions(user_id)"
    )


def downgrade() -> None:
    """Remove all tables (reverse order to respect FK dependencies)."""
    tables = [
        "hedge_executions",
        "user_manual_positions",
        "audit_decisions",
        "audit_signals",
        "smc_zones",
        "global_smc_cache",
        "signal_archive",
        "intraday_candles_5m",
    ]
    for table in tables:
        op.execute(f"DROP TABLE IF EXISTS {table} CASCADE")
