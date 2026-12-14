"""
Database migration runner.

Applies pending Alembic migrations to the target database.
Reads database credentials from config/config.yaml (via .env).

Usage:
    python scripts/db_migrate.py            # upgrade to latest
    python scripts/db_migrate.py --check    # dry-run / check pending
    python scripts/db_migrate.py --downgrade -1  # rollback one revision
    python scripts/db_migrate.py --sql      # generate SQL (offline mode)
"""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))


def _init_alembic_config():
    from alembic.config import Config
    alembic_cfg = Config(str(Path(__file__).parent.parent / "alembic.ini"))
    return alembic_cfg


def run_upgrade():
    """Run all pending migrations."""
    from alembic import command
    alembic_cfg = _init_alembic_config()
    print("Running database migrations...")
    command.upgrade(alembic_cfg, "head")
    print("Migrations complete.")


def run_downgrade(revision: str):
    """Rollback to a specific revision."""
    from alembic import command
    alembic_cfg = _init_alembic_config()
    print(f"Rolling back to {revision}...")
    command.downgrade(alembic_cfg, revision)
    print("Rollback complete.")


def run_check():
    """Show pending migrations without running them."""
    from alembic import command
    alembic_cfg = _init_alembic_config()
    print("Checking for pending migrations...")
    command.check(alembic_cfg)
    print("All migrations applied.")


def run_sql():
    """Generate SQL for all pending migrations (offline mode)."""
    import sys
    from io import StringIO

    from alembic import command
    alembic_cfg = _init_alembic_config()
    output_path = Path(__file__).parent.parent / "alembic" / "migration.sql"

    print(f"Generating migration SQL to {output_path}...")
    old_stdout = sys.stdout
    sys.stdout = StringIO()
    try:
        command.upgrade(alembic_cfg, "head", sql=True)
        sql = sys.stdout.getvalue()
    finally:
        sys.stdout = old_stdout

    with open(output_path, "w", encoding="utf-8") as f:
        f.write(sql)
    print(f"SQL written to {output_path} ({len(sql.splitlines())} lines)")


def show_history():
    """Show migration history."""
    from alembic import command
    alembic_cfg = _init_alembic_config()
    command.history(alembic_cfg)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Database migration runner")
    parser.add_argument("--check", action="store_true", help="Check pending migrations")
    parser.add_argument("--downgrade", type=str, default=None, help="Revision to downgrade to")
    parser.add_argument("--sql", action="store_true", help="Generate SQL (offline mode)")
    parser.add_argument("--history", action="store_true", help="Show migration history")

    args = parser.parse_args()

    try:
        if args.check:
            run_check()
        elif args.downgrade:
            run_downgrade(args.downgrade)
        elif args.sql:
            run_sql()
        elif args.history:
            show_history()
        else:
            run_upgrade()
    except Exception as e:
        print(f"Migration error: {e}", file=sys.stderr)
        sys.exit(1)
