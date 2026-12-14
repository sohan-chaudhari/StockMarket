import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

DEPLOY_DIR = Path(__file__).parent.parent / "deploy"


@pytest.fixture
def gunicorn_cfg():
    cfg = {}
    gcfg = Path(__file__).parent.parent / "gunicorn_config.py"
    source = gcfg.read_text(encoding="utf-8")
    exec(compile(source, gcfg, "exec"), cfg)
    return cfg


class TestGunicornConfig:
    def test_config_is_valid_python(self):
        gcfg = Path(__file__).parent.parent / "gunicorn_config.py"
        compile(gcfg.read_text(encoding="utf-8"), gcfg, "exec")

    def test_bind_host_port(self, gunicorn_cfg):
        bind = gunicorn_cfg.get("bind", "")
        assert "0.0.0.0" in bind
        assert "5001" in bind

    def test_worker_class(self, gunicorn_cfg):
        wc = gunicorn_cfg.get("worker_class", "sync")
        assert wc in ("gevent", "sync"), f"Unexpected worker_class: {wc}"

    def test_workers_positive(self, gunicorn_cfg):
        workers = gunicorn_cfg.get("workers", 1)
        assert isinstance(workers, int) and workers >= 1

    def test_timeout_positive(self, gunicorn_cfg):
        timeout = gunicorn_cfg.get("timeout", 30)
        assert timeout > 0

    def test_graceful_timeout_positive(self, gunicorn_cfg):
        gt = gunicorn_cfg.get("graceful_timeout", 30)
        assert gt > 0

    def test_accesslog_path(self, gunicorn_cfg):
        alog = gunicorn_cfg.get("accesslog", "")
        assert alog
        assert alog.endswith(".log")

    def test_errorlog_path(self, gunicorn_cfg):
        elog = gunicorn_cfg.get("errorlog", "")
        assert elog
        assert elog.endswith(".log")
