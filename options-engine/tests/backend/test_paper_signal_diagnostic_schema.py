"""Regression tests for the live 500 on GET /api/paper/signal-diagnostic.

The endpoint selected `revenge_cooldown_until` from `paper_trading_accounts`, but
that column lives on `paper_auto_config` (migration 009). Postgres raised
UndefinedColumn, the route's catch-all turned it into a bare 500, and the panel
was built to fail silently — so the whole Signal Diagnostics feature was dead on
the live site with no visible symptom (found 2026-10-30 by auditing the deployed
build, not the code).

These are source-level guards: the route is a single Flask view with inline SQL,
and the failure mode is a schema/name mismatch that only a real database would
reproduce. Asserting on the query text catches exactly that class of mistake
without standing up Postgres.
"""
import io
import pathlib

ROUTES = pathlib.Path(__file__).resolve().parents[2] / "scripts" / "server" / "routes_paper_trading.py"


def _source() -> str:
    return io.open(ROUTES, encoding="utf-8").read()


def test_accounts_select_does_not_ask_for_a_config_column():
    src = _source()
    assert "revenge_cooldown_until FROM paper_trading_accounts" not in src, (
        "revenge_cooldown_until is a paper_auto_config column (migration 009); "
        "selecting it from paper_trading_accounts raises UndefinedColumn and the "
        "endpoint returns 500"
    )


def test_accounts_select_asks_only_for_account_columns():
    src = _source()
    assert "SELECT virtual_balance, peak_balance FROM paper_trading_accounts" in src


def test_revenge_cooldown_is_read_from_config():
    src = _source()
    assert 'revenge_until_raw = cfg.get("revenge_cooldown_until")' in src


def test_nonexistent_migration_column_is_not_referenced_against_accounts():
    """Guards the general shape: any column added to paper_auto_config must not be
    read from paper_trading_accounts by this route."""
    src = _source()
    offenders = [
        "revenge_cooldown_hours FROM paper_trading_accounts",
        "max_signal_score FROM paper_trading_accounts",
        "auto_execute_enabled FROM paper_trading_accounts",
    ]
    for col in offenders:
        assert col not in src


def test_error_payload_is_self_describing():
    """A bare {"error": ...} is what hid this bug for weeks. The handler must say
    what actually failed so a curl is enough to diagnose it."""
    src = _source()
    assert '"detail": f"{type(' in src
    assert "Failed to fetch signal diagnostic" in src
