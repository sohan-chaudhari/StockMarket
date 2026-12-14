import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))


def _import_migration(rev: str):
    """Import a migration module by revision prefix."""
    import importlib
    import importlib.util
    versions_dir = Path(__file__).parent.parent / "alembic" / "versions"
    for f in versions_dir.iterdir():
        if f.suffix == ".py" and f.stem.startswith(rev) and f.stem != "__init__":
            spec = importlib.util.spec_from_file_location(f.stem, f)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod
    raise ImportError(f"Migration matching '{rev}' not found in {versions_dir}")


class TestMigrationFiles:
    """Verify migration modules are structurally valid."""

    def test_baseline_migration_imports(self):
        from alembic.operations import Operations
        from alembic.runtime.migration import MigrationContext
        assert Operations
        assert MigrationContext

    def test_baseline_revision_identifiers(self):
        mod = _import_migration("001_")
        assert mod.revision == "001"
        assert mod.down_revision is None
        assert callable(mod.upgrade)
        assert callable(mod.downgrade)

    def test_missing_indexes_revision_identifiers(self):
        mod = _import_migration("002_")
        assert mod.revision == "002"
        assert mod.down_revision == "001"
        assert callable(mod.upgrade)
        assert callable(mod.downgrade)

    def test_revision_chain_is_linear(self):
        mod1 = _import_migration("001_")
        mod2 = _import_migration("002_")
        assert mod1.down_revision is None
        assert mod2.down_revision == "001"

    def test_baseline_only_active_tables(self):
        """Baseline creates 6 active + 2 legacy (audit) tables == 8 total."""
        mod = _import_migration("001_")
        upgrade_code = mod.upgrade.__code__.co_consts
        tables = set()
        for const in upgrade_code:
            if isinstance(const, str) and "CREATE TABLE IF NOT EXISTS" in const:
                import re
                match = re.search(r"CREATE TABLE IF NOT EXISTS (\w+)", const)
                if match:
                    tables.add(match.group(1))
        # 6 active tables + 2 legacy audit tables (dropped at runtime)
        expected = {
            "intraday_candles_5m", "signal_archive", "global_smc_cache",
            "smc_zones",
            "user_manual_positions", "hedge_executions",
            "audit_signals", "audit_decisions",
        }
        dead = tables - expected
        assert not dead, f"Dead tables found in baseline: {dead}"
        missing = expected - tables
        assert not missing, f"Missing tables in baseline: {missing}"
        assert tables == expected, f"Table mismatch: {tables} != {expected}"

    def test_baseline_downgrade_drops_all_tables(self):
        """Downgrade should DROP all 8 tables in reverse FK order."""
        mod = _import_migration("001_")
        # The downgrade builds DROP TABLE via a formatted string, so
        # check the table list constant directly
        downgrade_code = mod.downgrade.__code__.co_consts
        tables_found = False
        for const in downgrade_code:
            if isinstance(const, (list, tuple)) and "hedge_executions" in const:
                assert "user_manual_positions" in const
                assert "signal_archive" in const
                tables_found = True
                break
        assert tables_found, "Table list not found in downgrade"


class TestMigrationRunner:
    """Test the migration runner script."""

    def test_runner_imports(self):
        from scripts.db_migrate import run_check, run_downgrade, run_sql, run_upgrade, show_history
        assert callable(run_upgrade)
        assert callable(run_downgrade)
        assert callable(run_check)
        assert callable(run_sql)
        assert callable(show_history)


class TestOfflineMigration:
    """Verify migrations produce valid SQL in offline mode."""

    def _run_alembic_offline(self, revision: str = "head") -> str:
        import io
        import sys

        from alembic.config import Config

        from alembic import command

        alembic_cfg = Config(str(Path(__file__).parent.parent / "alembic.ini"))
        old = sys.stdout
        sys.stdout = io.StringIO()
        try:
            command.upgrade(alembic_cfg, revision, sql=True)
            return sys.stdout.getvalue()
        finally:
            sys.stdout = old

    def test_baseline_generates_sql(self):
        """Baseline migration should produce valid SQL with CREATE TABLE."""
        sql = self._run_alembic_offline("001")
        assert "CREATE TABLE" in sql.upper()
        assert "signal_archive" in sql
        assert "intraday_candles_5m" in sql

    def test_baseline_creates_only_active_tables(self):
        """SQL should contain only the 8 active tables."""
        import re
        sql = self._run_alembic_offline("001")
        # Extract all CREATE TABLE table names
        created = set(re.findall(r"CREATE TABLE IF NOT EXISTS (\w+)", sql, re.IGNORECASE))
        active = {
            "signal_archive", "global_smc_cache", "smc_zones",
            "intraday_candles_5m", "audit_signals", "audit_decisions",
            "user_manual_positions", "hedge_executions",
        }
        dead = created - active
        assert not dead, f"Dead tables found in migration output: {dead}"
        missing = active - created
        assert not missing, f"Active tables missing from migration: {missing}"

    def test_signal_archive_has_logical_columns(self):
        """Signal archive should have logical_tp and logical_sl columns."""
        sql = self._run_alembic_offline("001")
        assert "logical_tp" in sql
        assert "logical_sl" in sql

    def test_baseline_has_required_indexes(self):
        """Baseline should create indexes on kept tables."""
        sql = self._run_alembic_offline("001")
        required = [
            "idx_signal_archive_ts",
            "idx_user_manual_positions_user",
            "idx_user_manual_positions_status",
            "idx_user_manual_positions_user_status",
            "idx_user_manual_positions_symbol",
            "idx_hedge_executions_position_id",
            "idx_hedge_executions_user_id",
        ]
        for idx in required:
            assert idx in sql, f"Missing required index: {idx}"

    def test_index_migration_has_active_indexes_only(self):
        """Migration 002 should only index active tables."""
        sql = self._run_alembic_offline("002")
        assert "idx_candles_ticker_time" in sql
        assert "idx_smc_zones_lookup" in sql
        assert "idx_audit_signals_status" in sql
        assert "idx_audit_decisions_timestamp" in sql
        assert "idx_hedge_reasoning" in sql
        # Verify dead indexes are NOT present
        assert "idx_india_vix_date" not in sql
        assert "idx_audit_layers_signal_id" not in sql

    def test_full_migration_generates_all_tables(self):
        """Running all migrations should include all 8 active tables."""
        sql = self._run_alembic_offline("head")
        for table in ["signal_archive", "global_smc_cache", "smc_zones",
                       "intraday_candles_5m", "audit_signals", "audit_decisions",
                       "user_manual_positions", "hedge_executions"]:
            assert table in sql, f"Missing table: {table}"

    def test_downgrade_002_drops_indexes(self):
        """Downgrade from 002 to 001 should drop the 5 indexes from 002."""
        import io
        import sys

        from alembic.config import Config

        from alembic import command

        alembic_cfg = Config(str(Path(__file__).parent.parent / "alembic.ini"))
        old = sys.stdout
        sys.stdout = io.StringIO()
        try:
            command.downgrade(alembic_cfg, "002:001", sql=True)
            sql = sys.stdout.getvalue()
        finally:
            sys.stdout = old

        assert "DROP INDEX" in sql.upper()
        assert "idx_candles_ticker_time" in sql
        assert "DROP TABLE" not in sql.upper()

    def test_downgrade_base_drops_all_tables(self):
        """Downgrade from 001 to base should drop all 8 tables."""
        import io
        import sys

        from alembic.config import Config

        from alembic import command

        alembic_cfg = Config(str(Path(__file__).parent.parent / "alembic.ini"))
        old = sys.stdout
        sys.stdout = io.StringIO()
        try:
            command.downgrade(alembic_cfg, "001:base", sql=True)
            sql = sys.stdout.getvalue()
        finally:
            sys.stdout = old

        assert "DROP TABLE" in sql.upper()
        assert "user_manual_positions" in sql


class TestIndexSQL:
    """Direct SQL validation for migration 002 indexes."""

    def test_all_indexes_are_if_not_exists(self):
        """Every CREATE INDEX in migration 002 should use IF NOT EXISTS."""
        mod = _import_migration("002_")
        upgrade_code = mod.upgrade.__code__.co_consts
        for const in upgrade_code:
            if isinstance(const, str) and "CREATE INDEX" in const:
                assert "IF NOT EXISTS" in const, f"Missing IF NOT EXISTS in: {const}"

    def test_downgrade_uses_if_exists(self):
        """Every DROP INDEX in migration 002 should use IF EXISTS."""
        mod = _import_migration("002_")
        downgrade_code = mod.downgrade.__code__.co_consts
        for const in downgrade_code:
            if isinstance(const, str) and "DROP INDEX" in const:
                assert "IF EXISTS" in const, f"Missing IF EXISTS in: {const}"

    def test_hedge_reasoning_index_is_partial(self):
        """idx_hedge_reasoning should be a partial index with WHERE clause."""
        mod = _import_migration("002_")
        upgrade_code = mod.upgrade.__code__.co_consts
        found = False
        for const in upgrade_code:
            if isinstance(const, str) and "idx_hedge_reasoning" in const:
                assert "WHERE hedge_reasoning IS NOT NULL" in const
                found = True
        assert found, "idx_hedge_reasoning not found in migration 002"

    def test_no_duplicate_indexes_between_migrations(self):
        """No index should be created in both baseline and index migration."""
        mod1 = _import_migration("001_")
        mod2 = _import_migration("002_")

        baseline_indexes = set()
        for const in mod1.upgrade.__code__.co_consts:
            if isinstance(const, str) and "CREATE INDEX" in const:
                baseline_indexes.add(const.split("IF NOT EXISTS ")[1].split(" ON")[0].strip())

        new_indexes = set()
        for const in mod2.upgrade.__code__.co_consts:
            if isinstance(const, str) and "CREATE INDEX" in const:
                new_indexes.add(const.split("IF NOT EXISTS ")[1].split(" ON")[0].strip())

        duplicates = baseline_indexes & new_indexes
        assert not duplicates, f"Duplicate indexes: {duplicates}"
