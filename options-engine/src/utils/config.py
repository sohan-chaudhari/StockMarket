import os
import re
from pathlib import Path

import yaml
from dotenv import load_dotenv

from .logger import setup_logger

logger = setup_logger("config")

_CONFIG_CACHE = None


def load_config(config_path: str = "config/config.yaml", reload: bool = False) -> dict:
    global _CONFIG_CACHE
    if _CONFIG_CACHE is not None and not reload:
        return _CONFIG_CACHE

    dotenv_path = Path(".env")
    if dotenv_path.exists():
        load_dotenv(dotenv_path)

    raw = Path(config_path).read_text(encoding="utf-8")

    def _substitute(match: re.Match) -> str:
        var_name = match.group(1)
        value = os.environ.get(var_name)
        if value is None:
            logger.warning(
                f"Environment variable '{var_name}' is not set. "
                f"Check your .env file or set '{var_name}' manually."
            )
            return ""
        return value

    substituted = re.sub(r"\$\{(\w+)\}", _substitute, raw)
    config = yaml.safe_load(substituted)

    # Allow DATABASE_URL env var to override database connection settings
    db_url = os.environ.get("DATABASE_URL")
    if db_url and "database" in config:
        import urllib.parse
        parsed = urllib.parse.urlparse(db_url)
        config["database"]["host"] = parsed.hostname or config["database"].get("host", "localhost")
        config["database"]["port"] = parsed.port or config["database"].get("port", 5432)
        config["database"]["user"] = parsed.username or config["database"].get("user", "postgres")
        config["database"]["password"] = parsed.password or config["database"].get("password", "")
        config["database"]["database"] = parsed.path.lstrip("/") if parsed.path else config["database"].get("database", "options_trading_live")

    _CONFIG_CACHE = config
    return config


def is_paper_trading_enabled(config_path: str = "config/config.yaml") -> bool:
    """
    Master kill-switch for paper trading, read fresh from disk on every call --
    deliberately NOT using load_config()'s process-wide cache, so flipping
    paper_trading_enabled in config.yaml takes effect within one signal cycle
    (~10s) without restarting the app. This is the whole point of the flag:
    an operator can SSH in, flip one line, and have it take effect live.

    A standalone top-level key (not nested under a "paper_trading:" section)
    so a simple `sed -i 's/^paper_trading_enabled:.*/paper_trading_enabled: false/'`
    can never accidentally also match an unrelated nested "enabled:" key
    (e.g. scheduler.enabled).

    Fails open (returns True) on any read/parse error -- e.g. a transient
    partial read while an editor is mid-save -- so a momentary disk hiccup
    can't silently freeze all paper trading; logs a warning either way so a
    persistent misconfiguration is still visible.
    """
    try:
        raw = Path(config_path).read_text(encoding="utf-8")
        cfg = yaml.safe_load(raw) or {}
        return bool(cfg.get("paper_trading_enabled", True))
    except Exception as e:
        logger.warning(f"Could not read paper_trading_enabled flag, defaulting to enabled: {e}")
        return True
