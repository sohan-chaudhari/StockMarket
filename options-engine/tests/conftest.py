import sys
from pathlib import Path

# Ensure project root is on sys.path so src/ imports work
_project_root = str(Path(__file__).parent.parent)
if _project_root not in sys.path:
    sys.path.insert(0, _project_root)

import pytest


# ── Mock config loader ──────────────────────────────────────────────
@pytest.fixture(autouse=True)
def _mock_config(monkeypatch, request):
    """Provide a fake config so tests don't need .env or config/config.yaml.
    Tests in test_config.py are excluded (they test the real load_config)."""
    if "test_config" in request.module.__name__:
        return  # let test_config test the real function

    def fake_load_config(config_path=None):  # noqa: ARG001
        return {
            "database": {
                "host": "localhost",
                "port": 5432,
                "database": "options_trading_test",
                "user": "test_user",
                "password": "test_pass",
                "pool_size": 2,
            },
            "angelone": {
                "api_key": "TEST_API_KEY",
                "client_id": "TEST_CLIENT",
                "password": "test_pass",
                "totp_secret": "TEST_TOTP",
            },
            "trading": {
                "symbols": ["NIFTY"],
                "capital": 100000,
                "risk_per_trade": 0.02,
            },
            "telegram": {
                "bot_token": "TEST:TOKEN",
                "chat_id": "-1",
            },
            "logging": {"level": "DEBUG"},
            "auth": {
                "jwt_secret_key": "test-jwt-secret-for-testing-only",
                "jwt_expiration_hours": 24,
            },
            "email": {
                "smtp_server": "localhost",
                "smtp_port": "1025",
                "sender_email": "test@test.com",
                "sender_password": "test",
            },
        }

    monkeypatch.setattr("src.utils.config.load_config", fake_load_config)


# ── Mock database manager ───────────────────────────────────────────
@pytest.fixture
def mock_db():
    """Return a simple dict-based mock that quacks like DatabaseManager."""
    from unittest.mock import MagicMock

    db = MagicMock()
    db.execute_query.return_value = []
    db.get_connection.return_value.__enter__.return_value = None
    return db


# ── Real database manager for pool tests ───────────────────────────
@pytest.fixture
def pool_db(monkeypatch):
    """Create a DatabaseManager connected to the real options_trading_test database.

    Overrides the autouse _mock_config fixture so the pool uses real credentials.
    The test database must exist (created once during setup).
    """
    from src.database.db_manager import DatabaseManager

    real_config = {
        "database": {
            "host": "localhost",
            "port": 5432,
            "database": "options_trading_test",
            "user": "postgres",
            "password": "22140808",
            "pool_size": 10,
            "max_overflow": 5,
            "pool_recycle": 300,
            "acquire_timeout": 5,
        },
        "angelone": {
            "api_key": "TEST_API_KEY",
            "client_id": "TEST_CLIENT",
            "password": "test_pass",
            "totp_secret": "TEST_TOTP",
        },
        "trading": {
            "symbols": ["NIFTY"],
            "capital": 100000,
            "risk_per_trade": 0.02,
        },
        "telegram": {
            "bot_token": "TEST:TOKEN",
            "chat_id": "-1",
        },
        "logging": {"level": "DEBUG"},
    }
    monkeypatch.setattr("src.utils.config.load_config", lambda path=None: real_config)
    db = DatabaseManager()
    yield db
    db.close_all_connections()
