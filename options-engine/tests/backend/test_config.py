"""Tests for src.utils.config — env var substitution in config loading."""

import os
from unittest.mock import patch


def test_load_config_defaults_to_config_yaml():
    """load_config() reads config/config.yaml by default."""
    from src.utils.config import load_config

    cfg = load_config()
    assert "database" in cfg
    assert "angelone" in cfg
    assert "trading" in cfg
    assert cfg["database"]["host"] == "localhost"


def test_load_config_env_substitution(tmp_path):
    """${VAR} placeholders in YAML are replaced by environment variables."""
    from src.utils.config import load_config

    yaml_content = """
database:
  password: '${TEST_DB_PASS}'
angelone:
  api_key: '${TEST_API_KEY}'
"""
    cfg_path = tmp_path / "test_config.yaml"
    cfg_path.write_text(yaml_content, encoding="utf-8")

    with patch.dict(os.environ, {"TEST_DB_PASS": "secret123", "TEST_API_KEY": "key_abc"}):
        cfg = load_config(config_path=str(cfg_path), reload=True)

    assert cfg["database"]["password"] == "secret123"
    assert cfg["angelone"]["api_key"] == "key_abc"


def test_load_config_missing_env_var_warns_and_substitutes_empty(tmp_path, caplog):
    """If env var is not set, load_config warns and substitutes an empty
    string rather than raising — a deliberate v1-deployment change (commit
    ea0d8da, 2026-06-15) softened a hard `raise ValueError` into a warning so
    optional env vars (e.g. TELEGRAM_BOT_TOKEN, SMTP_SERVER) don't block app
    startup. That commit never added the `logger` import it needed though,
    so this path actually crashed with NameError instead of warning — fixed
    alongside this test update (2026-07-10)."""
    from src.utils.config import load_config

    yaml_content = """
key: '${MISSING_VAR}'
"""
    cfg_path = tmp_path / "missing_env.yaml"
    cfg_path.write_text(yaml_content, encoding="utf-8")

    with caplog.at_level("WARNING"):
        cfg = load_config(config_path=str(cfg_path), reload=True)

    assert cfg["key"] == ""
    assert "MISSING_VAR" in caplog.text


def test_load_config_no_dotenv_still_works(tmp_path):
    """load_config works even when .env file does not exist (uses hardcoded values)."""
    from src.utils.config import load_config

    yaml_content = """
value: 42
"""
    cfg_path = tmp_path / "simple.yaml"
    cfg_path.write_text(yaml_content, encoding="utf-8")

    cfg = load_config(config_path=str(cfg_path), reload=True)
    assert cfg["value"] == 42


def test_load_config_cache_works():
    """Repeated calls return cached dict for performance."""
    from src.utils.config import load_config

    a = load_config()
    b = load_config()
    assert a is b  # same object (identity, not just equality)


def test_load_config_reload_bypasses_cache(tmp_path):
    """reload=True forces a fresh read from disk."""
    from src.utils.config import load_config

    # First load
    yaml_content = """val: 1\n"""
    cfg_path = tmp_path / "reload.yaml"
    cfg_path.write_text(yaml_content, encoding="utf-8")
    c1 = load_config(config_path=str(cfg_path), reload=True)

    # Change file on disk
    cfg_path.write_text("""val: 2\n""", encoding="utf-8")
    c2 = load_config(config_path=str(cfg_path), reload=True)

    assert c1["val"] == 1
    assert c2["val"] == 2


class TestIsPaperTradingEnabled:
    """
    2026-07-14: master kill-switch for paper trading. Deliberately reads
    fresh from disk every call (not load_config()'s process-wide cache) so
    flipping paper_trading_enabled in config.yaml takes effect within one
    signal cycle, no app restart required -- these tests confirm that
    fresh-read behavior specifically, plus the fail-open default.
    """

    def test_reads_true_from_disk(self, tmp_path):
        from src.utils.config import is_paper_trading_enabled

        cfg_path = tmp_path / "config.yaml"
        cfg_path.write_text("paper_trading_enabled: true\n", encoding="utf-8")
        assert is_paper_trading_enabled(config_path=str(cfg_path)) is True

    def test_reads_false_from_disk(self, tmp_path):
        from src.utils.config import is_paper_trading_enabled

        cfg_path = tmp_path / "config.yaml"
        cfg_path.write_text("paper_trading_enabled: false\n", encoding="utf-8")
        assert is_paper_trading_enabled(config_path=str(cfg_path)) is False

    def test_defaults_true_when_key_missing(self, tmp_path):
        from src.utils.config import is_paper_trading_enabled

        cfg_path = tmp_path / "config.yaml"
        cfg_path.write_text("some_other_key: 1\n", encoding="utf-8")
        assert is_paper_trading_enabled(config_path=str(cfg_path)) is True

    def test_fails_open_on_missing_file(self, tmp_path, caplog):
        from src.utils.config import is_paper_trading_enabled

        missing_path = tmp_path / "does_not_exist.yaml"
        with caplog.at_level("WARNING"):
            result = is_paper_trading_enabled(config_path=str(missing_path))
        assert result is True
        assert "paper_trading_enabled" in caplog.text

    def test_fails_open_on_malformed_yaml(self, tmp_path):
        from src.utils.config import is_paper_trading_enabled

        cfg_path = tmp_path / "broken.yaml"
        cfg_path.write_text("paper_trading_enabled: [unclosed\n", encoding="utf-8")
        assert is_paper_trading_enabled(config_path=str(cfg_path)) is True

    def test_reflects_a_change_on_disk_without_any_cache(self, tmp_path):
        # The whole point of this function: it must NOT share load_config()'s
        # process-wide cache -- two calls against the same path with
        # different file contents in between must see the new value.
        from src.utils.config import is_paper_trading_enabled

        cfg_path = tmp_path / "config.yaml"
        cfg_path.write_text("paper_trading_enabled: true\n", encoding="utf-8")
        assert is_paper_trading_enabled(config_path=str(cfg_path)) is True

        cfg_path.write_text("paper_trading_enabled: false\n", encoding="utf-8")
        assert is_paper_trading_enabled(config_path=str(cfg_path)) is False

    def test_does_not_match_unrelated_nested_enabled_key(self, tmp_path):
        # scheduler.enabled must never be confused with the top-level
        # paper_trading_enabled key -- this is exactly why the flag is a
        # standalone top-level key rather than nested.
        from src.utils.config import is_paper_trading_enabled

        cfg_path = tmp_path / "config.yaml"
        cfg_path.write_text("scheduler:\n  enabled: false\n", encoding="utf-8")
        assert is_paper_trading_enabled(config_path=str(cfg_path)) is True
