"""Add missing performance indexes identified by query pattern audit

Missing indexes for frequently-queried tables:
- intraday_candles_5m:  WHERE ticker_id + time range (most frequent query)
- smc_zones:            WHERE ticker_id + timeframe + mitigated ORDER BY strength
- audit_signals:        WHERE status
- audit_decisions:      ORDER BY timestamp DESC (audit history)
- user_manual_positions: WHERE hedge_reasoning IS NOT NULL (partial index)

Revision ID: 002
Revises: 001
Create Date: 2026-05-28

"""

from alembic import op

revision = "002"
down_revision = "001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # intraday_candles_5m: primary query is WHERE ticker_id + time range
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_candles_ticker_time "
        "ON intraday_candles_5m(ticker_id, time)"
    )

    # smc_zones: active zone query on ticker_id + timeframe + mitigated
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_smc_zones_lookup "
        "ON smc_zones(ticker_id, timeframe, mitigated)"
    )

    # audit_signals: status-based lookups
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_audit_signals_status "
        "ON audit_signals(status)"
    )

    # audit_decisions: ORDER BY timestamp DESC (history queries)
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_audit_decisions_timestamp "
        "ON audit_decisions(timestamp DESC)"
    )

    # user_manual_positions: partial index for non-null hedge_reasoning lookups
    # (originally created by src/database/002_add_hedge_reasoning.sql)
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_hedge_reasoning "
        "ON user_manual_positions(hedge_reasoning) "
        "WHERE hedge_reasoning IS NOT NULL"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_candles_ticker_time")
    op.execute("DROP INDEX IF EXISTS idx_smc_zones_lookup")
    op.execute("DROP INDEX IF EXISTS idx_audit_signals_status")
    op.execute("DROP INDEX IF EXISTS idx_audit_decisions_timestamp")
    op.execute("DROP INDEX IF EXISTS idx_hedge_reasoning")
