"""Add paper trading auto-execution engine tables

Revision ID: 005
Revises: 004
Create Date: 2026-06-25
"""

from alembic import op

revision = "005"
down_revision = "004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ── paper_auto_config: per-user auto-execution settings ───────────────────
    op.execute("""
        CREATE TABLE IF NOT EXISTS paper_auto_config (
            id                    SERIAL PRIMARY KEY,
            user_id               UUID NOT NULL UNIQUE
                                      REFERENCES users_auth(user_id) ON DELETE CASCADE,
            auto_execute_enabled  BOOLEAN NOT NULL DEFAULT FALSE,

            -- Safety gates (engine will NOT place orders if any breach)
            max_daily_loss_pct    DECIMAL(5,2) NOT NULL DEFAULT 5.00,
            max_drawdown_pct      DECIMAL(5,2) NOT NULL DEFAULT 15.00,
            max_concurrent_orders INTEGER      NOT NULL DEFAULT 3,
            capital_per_signal_pct DECIMAL(5,2) NOT NULL DEFAULT 5.00,
            max_lots_per_order    INTEGER      NOT NULL DEFAULT 5,
            min_signal_score      DECIMAL(5,2) NOT NULL DEFAULT 70.00,

            -- TP / SL as % of option premium
            default_tp_pct        DECIMAL(5,2) NOT NULL DEFAULT 80.00,
            default_sl_pct        DECIMAL(5,2) NOT NULL DEFAULT 30.00,

            -- Cooldown between signals for same symbol+direction (seconds)
            signal_cooldown_secs  INTEGER      NOT NULL DEFAULT 300,

            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    op.execute("CREATE INDEX IF NOT EXISTS idx_pac_user ON paper_auto_config(user_id)")

    # ── paper_orders: full-lifecycle orders with AngelOne WebSocket parity ────
    #
    # Field names match the AngelOne Smart Order Update WebSocket response
    # exactly (see smartapi.angelbroking.com/docs/WebSocket2) so that when
    # we later connect to the real broker the field mapping is 1:1.
    op.execute("""
        CREATE TABLE IF NOT EXISTS paper_orders (
            id               SERIAL PRIMARY KEY,
            user_id          UUID NOT NULL
                                 REFERENCES users_auth(user_id) ON DELETE CASCADE,

            -- ── AngelOne WebSocket response fields (exact naming) ─────────────
            variety          VARCHAR(20)  NOT NULL DEFAULT 'NORMAL',
            ordertype        VARCHAR(20)  NOT NULL DEFAULT 'MARKET',
            ordertag         VARCHAR(50)  NOT NULL DEFAULT '',
            producttype      VARCHAR(20)  NOT NULL DEFAULT 'INTRADAY',
            price            DECIMAL(10,2) NOT NULL DEFAULT 0,
            triggerprice     DECIMAL(10,2) NOT NULL DEFAULT 0,
            quantity         INTEGER      NOT NULL,
            disclosedquantity INTEGER     NOT NULL DEFAULT 0,
            duration         VARCHAR(10)  NOT NULL DEFAULT 'DAY',
            squareoff        DECIMAL(10,2) NOT NULL DEFAULT 0,
            stoploss         DECIMAL(10,2) NOT NULL DEFAULT 0,
            trailingstoploss DECIMAL(10,2) NOT NULL DEFAULT 0,
            tradingsymbol    VARCHAR(50)  NOT NULL,
            transactiontype  VARCHAR(4)   NOT NULL DEFAULT 'BUY',
            exchange         VARCHAR(10)  NOT NULL DEFAULT 'NFO',
            symboltoken      VARCHAR(20)  NOT NULL DEFAULT '',
            instrumenttype   VARCHAR(20)  NOT NULL DEFAULT 'OPTIDX',
            strikeprice      DECIMAL(10,2) NOT NULL,
            optiontype       VARCHAR(2)   NOT NULL CHECK (optiontype IN ('CE','PE')),
            expirydate       VARCHAR(20)  NOT NULL,
            lotsize          INTEGER      NOT NULL,
            cancelsize       INTEGER      NOT NULL DEFAULT 0,
            averageprice     DECIMAL(10,2) NOT NULL DEFAULT 0,
            filledshares     INTEGER      NOT NULL DEFAULT 0,
            unfilledshares   INTEGER      NOT NULL,
            orderid          VARCHAR(60)  NOT NULL UNIQUE,
            text             VARCHAR(200) NOT NULL DEFAULT '',
            status           VARCHAR(20)  NOT NULL DEFAULT 'open pending',
            orderstatus      VARCHAR(20)  NOT NULL DEFAULT 'open pending',
            updatetime       VARCHAR(30)  NOT NULL DEFAULT '',
            exchtime         VARCHAR(30)  NOT NULL DEFAULT '',
            exchorderupdatetime VARCHAR(30) NOT NULL DEFAULT '',
            fillid           VARCHAR(50)  NOT NULL DEFAULT '',
            filltime         VARCHAR(30)  NOT NULL DEFAULT '',
            parentorderid    VARCHAR(50)  NOT NULL DEFAULT '',

            -- ── Paper-trading specific (not in Angel schema) ──────────────────
            symbol           VARCHAR(20)  NOT NULL,          -- NIFTY / BANKNIFTY / FINNIFTY
            lots             INTEGER      NOT NULL,
            target_price     DECIMAL(10,2) NOT NULL DEFAULT 0,  -- TP on option premium
            order_source     VARCHAR(10)  NOT NULL DEFAULT 'MANUAL'
                                 CHECK (order_source IN ('ALGO','MANUAL')),

            -- Signal metadata (populated for ALGO orders)
            signal_id        VARCHAR(200),
            signal_score     DECIMAL(5,2) NOT NULL DEFAULT 0,
            signal_direction VARCHAR(50)  NOT NULL DEFAULT '',
            adx_at_signal    DECIMAL(5,2) NOT NULL DEFAULT 0,

            -- Fill & exit tracking
            fill_price       DECIMAL(10,2),
            filled_at        TIMESTAMP,
            exit_price       DECIMAL(10,2),
            exit_reason      VARCHAR(50)  NOT NULL DEFAULT '',
            closed_at        TIMESTAMP,
            pnl              DECIMAL(12,2),
            pnl_pct          DECIMAL(8,4),

            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    op.execute("CREATE INDEX IF NOT EXISTS idx_po_user        ON paper_orders(user_id)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_po_status      ON paper_orders(status)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_po_sym_status  ON paper_orders(symbol, status)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_po_created     ON paper_orders(created_at DESC)")

    # ── paper_order_events: full audit trail ──────────────────────────────────
    op.execute("""
        CREATE TABLE IF NOT EXISTS paper_order_events (
            id         SERIAL PRIMARY KEY,
            order_id   INTEGER NOT NULL REFERENCES paper_orders(id) ON DELETE CASCADE,
            user_id    UUID    NOT NULL,
            event_type VARCHAR(50)  NOT NULL,
            event_data JSONB   NOT NULL DEFAULT '{}',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    op.execute("CREATE INDEX IF NOT EXISTS idx_poe_order   ON paper_order_events(order_id)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_poe_user_ts ON paper_order_events(user_id, created_at DESC)")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS paper_order_events CASCADE")
    op.execute("DROP TABLE IF EXISTS paper_orders CASCADE")
    op.execute("DROP TABLE IF EXISTS paper_auto_config CASCADE")
