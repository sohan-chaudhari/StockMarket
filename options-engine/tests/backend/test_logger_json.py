import json
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from src.utils.logger import JsonFormatter, setup_logger


def test_json_formatter_basic():
    formatter = JsonFormatter(datefmt="%Y-%m-%d %H:%M:%S")
    record = logging.LogRecord(
        name="test_logger",
        level=logging.INFO,
        pathname=__file__,
        lineno=10,
        msg="hello world",
        args=(),
        exc_info=None,
    )
    output = formatter.format(record)
    parsed = json.loads(output)
    assert parsed["level"] == "INFO"
    assert parsed["name"] == "test_logger"
    assert parsed["message"] == "hello world"
    assert "timestamp" in parsed


def test_json_formatter_exception():
    formatter = JsonFormatter(datefmt="%Y-%m-%d %H:%M:%S")
    try:
        raise ValueError("test error")
    except ValueError:
        record = logging.LogRecord(
            name="test_logger",
            level=logging.ERROR,
            pathname=__file__,
            lineno=25,
            msg="error occurred",
            args=(),
            exc_info=sys.exc_info(),
        )
    output = formatter.format(record)
    parsed = json.loads(output)
    assert parsed["level"] == "ERROR"
    assert "exception" in parsed
    assert "ValueError" in parsed["exception"]


def test_setup_logger_json(tmp_path):
    log_file = str(tmp_path / "test.json")
    logger = setup_logger("test_json_logger", log_file=log_file, level="DEBUG", json=True)
    logger.info("structured log message")
    logger.handlers.clear()
    with open(log_file) as f:
        line = f.readline().strip()
    parsed = json.loads(line)
    assert parsed["level"] == "INFO"
    assert parsed["message"] == "structured log message"
