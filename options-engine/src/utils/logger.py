"""
Logging Configuration
Sets up colored console and file logging with size-based rotation.
"""

import logging
import sys
from logging.handlers import RotatingFileHandler
from pathlib import Path

import colorlog


class JsonFormatter(logging.Formatter):
    """
    JSON formatter for structured logging.
    Outputs each log record as a JSON line for ingestion by log aggregators.
    """

    def format(self, record: logging.LogRecord) -> str:
        import json

        log_entry = {
            "timestamp": self.formatTime(record, self.datefmt),
            "level": record.levelname,
            "name": record.name,
            "message": record.getMessage(),
        }
        if record.exc_info and record.exc_info[0]:
            log_entry["exception"] = self.formatException(record.exc_info)
        if hasattr(record, "extra"):
            log_entry["extra"] = record.extra
        return json.dumps(log_entry, default=str)


def _load_rotation_config():
    """Read max_bytes and backup_count from config.yaml (if available)."""
    try:
        from src.utils.config import load_config
        cfg = load_config()
        lc = cfg.get("logging", {})
        return {
            "max_bytes": lc.get("max_bytes", 10 * 1024 * 1024),
            "backup_count": lc.get("backup_count", 5),
        }
    except Exception:
        return {"max_bytes": 10 * 1024 * 1024, "backup_count": 5}


# One file handler per absolute log path, attached to the root logger.
# Prevents N handlers all writing to the same file when multiple modules
# call setup_logger(name="foo", log_file="logs/trading.log").
_INSTALLED_FILE_HANDLERS: dict[str, logging.Handler] = {}


def setup_logger(
    name: str = "trading_algo",
    log_file: str = "logs/trading.log",
    level: str = "INFO",
    config: dict | None = None,
    json: bool = True,
):
    """
    Set up logger with console and rotating file handlers.

    Uses size-based rotation (configurable via config.yaml > logging).
    One file handler per unique log-file path is shared across all
    named loggers via the root logger — prevents growth from N handlers
    all writing to the same file.

    Args:
        name: Logger name
        log_file: Log file path
        level: Logging level (DEBUG, INFO, WARNING, ERROR)
        config: Optional config overrides
        json: Use JSON formatter for file output

    Returns:
        Configured logger
    """
    log_path = Path(log_file)
    log_path.parent.mkdir(parents=True, exist_ok=True)

    logger = logging.getLogger(name)
    logger.setLevel(getattr(logging, level.upper()))

    # Guard: don't add duplicate console handler if already configured
    abs_path = str(log_path.resolve())

    # If logger already has handlers, just ensure file handler is attached
    if logger.handlers:
        if abs_path in _INSTALLED_FILE_HANDLERS and not logger.propagate:
            logger.addHandler(_INSTALLED_FILE_HANDLERS[abs_path])
        return logger

    # ── File Handler (shared via root logger, one per path) ───────────────
    if abs_path not in _INSTALLED_FILE_HANDLERS:
        rot_cfg = _load_rotation_config() if config is None else config

        # RotatingFileHandler on Linux; plain FileHandler on Windows
        # (Windows file-locking semantics prevent safe rename during rollover).
        if sys.platform == "win32":
            fh = logging.FileHandler(log_file, encoding="utf-8")
        else:
            fh = RotatingFileHandler(
                log_file,
                maxBytes=rot_cfg.get("max_bytes", 10 * 1024 * 1024),
                backupCount=rot_cfg.get("backup_count", 5),
                encoding="utf-8",
                delay=True,
            )
        fh.setLevel(logging.DEBUG)
        if json:
            fh.setFormatter(JsonFormatter(datefmt="%Y-%m-%d %H:%M:%S"))
        else:
            fh.setFormatter(
                logging.Formatter(
                    "%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
                    datefmt="%Y-%m-%d %H:%M:%S",
                )
            )

        logging.getLogger().addHandler(fh)
        _INSTALLED_FILE_HANDLERS[abs_path] = fh

    # ── Direct-attach file handler (only when this logger does not propagate) ──
    # 2026-11-03: the handler is already on root; attaching it here as well wrote
    # every record twice (once directly, once via propagation), doubling the log
    # volume and halving the retention window. Both were live on the AWS box.
    if not logger.propagate:
        logger.addHandler(_INSTALLED_FILE_HANDLERS[abs_path])

    # ── Console Handler (colored, per-logger) ─────────────────────────────
    console_handler = logging.StreamHandler(sys.stdout)
    console_handler.setLevel(getattr(logging, level.upper()))
    console_handler.setFormatter(
        colorlog.ColoredFormatter(
            "%(log_color)s%(asctime)s | %(levelname)-8s | %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S",
            reset=True,
            log_colors={
                "DEBUG": "cyan",
                "INFO": "green",
                "WARNING": "yellow",
                "ERROR": "red",
                "CRITICAL": "red,bg_white",
            },
        )
    )
    logger.addHandler(console_handler)

    return logger
