"""Add authentication tables (users, verification tokens, login attempts, token blacklist)

Creates 4 tables for JWT-based auth with bcrypt, email verification,
password reset, account lockout, and audit logging.

Revision ID: 003
Revises: 002
Create Date: 2026-05-28
"""

from alembic import op
import sqlalchemy as sa

revision = "003"
down_revision = "002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ---- users_auth (core user accounts) ----
    op.execute("""
        CREATE TABLE IF NOT EXISTS users_auth (
            user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            full_name VARCHAR(255) NOT NULL,
            email VARCHAR(255) UNIQUE NOT NULL,
            password_hash VARCHAR(255) NOT NULL,
            role VARCHAR(50) NOT NULL DEFAULT 'viewer',
            is_verified BOOLEAN DEFAULT FALSE,
            is_active BOOLEAN DEFAULT TRUE,
            failed_login_attempts INTEGER DEFAULT 0,
            locked_until TIMESTAMP NULL,
            last_login TIMESTAMP NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            deleted_at TIMESTAMP NULL
        )
    """)
    op.execute("CREATE INDEX IF NOT EXISTS idx_users_email ON users_auth(email)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_users_verified ON users_auth(is_verified)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_users_role ON users_auth(role)")

    # ---- verification_tokens (email verify + password reset tokens) ----
    op.execute("""
        CREATE TABLE IF NOT EXISTS verification_tokens (
            token_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id UUID NOT NULL REFERENCES users_auth(user_id) ON DELETE CASCADE,
            token_hash VARCHAR(255) NOT NULL,
            otp_code VARCHAR(6) NOT NULL,
            token_type VARCHAR(50) NOT NULL,
            expires_at TIMESTAMP NOT NULL,
            used BOOLEAN DEFAULT FALSE,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    op.execute("CREATE INDEX IF NOT EXISTS idx_tokens_user ON verification_tokens(user_id)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_tokens_hash ON verification_tokens(token_hash)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_tokens_type_expires ON verification_tokens(token_type, expires_at)")

    # ---- login_attempts (audit trail) ----
    op.execute("""
        CREATE TABLE IF NOT EXISTS login_attempts (
            attempt_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            email VARCHAR(255) NOT NULL,
            ip_address VARCHAR(50) NOT NULL,
            user_agent TEXT,
            success BOOLEAN NOT NULL,
            failure_reason VARCHAR(255),
            attempted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    op.execute("CREATE INDEX IF NOT EXISTS idx_login_email ON login_attempts(email)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_login_ip ON login_attempts(ip_address)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_login_attempted_at ON login_attempts(attempted_at DESC)")

    # ---- token_blacklist (JWT revocation) ----
    op.execute("""
        CREATE TABLE IF NOT EXISTS token_blacklist (
            token_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            token_jti VARCHAR(255) UNIQUE NOT NULL,
            blacklisted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    op.execute("CREATE INDEX IF NOT EXISTS idx_blacklist_jti ON token_blacklist(token_jti)")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS token_blacklist CASCADE")
    op.execute("DROP TABLE IF EXISTS login_attempts CASCADE")
    op.execute("DROP TABLE IF EXISTS verification_tokens CASCADE")
    op.execute("DROP TABLE IF EXISTS users_auth CASCADE")
