import sys
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).parent.parent))



def test_config_production_yaml_exists():
    path = Path(__file__).parent.parent / "config" / "production.yaml"
    assert path.exists()


def test_config_development_yaml_exists():
    path = Path(__file__).parent.parent / "config" / "development.yaml"
    assert path.exists()


def test_production_yaml_valid_yaml():
    path = Path(__file__).parent.parent / "config" / "production.yaml"
    with open(path) as f:
        cfg = yaml.safe_load(f)
    assert "database" in cfg
    assert "angelone" in cfg
    assert "trading" in cfg
    assert "logging" in cfg
    assert "risk" in cfg


def test_development_yaml_valid_yaml():
    path = Path(__file__).parent.parent / "config" / "development.yaml"
    with open(path) as f:
        cfg = yaml.safe_load(f)
    assert "database" in cfg
    assert "angelone" in cfg
    assert "trading" in cfg
    assert "logging" in cfg
    assert "risk" in cfg


def test_production_uses_stronger_log_level():
    path = Path(__file__).parent.parent / "config" / "production.yaml"
    with open(path) as f:
        cfg = yaml.safe_load(f)
    assert cfg["logging"]["level"] == "WARNING"


def test_development_uses_debug_log_level():
    path = Path(__file__).parent.parent / "config" / "development.yaml"
    with open(path) as f:
        cfg = yaml.safe_load(f)
    assert cfg["logging"]["level"] == "DEBUG"
