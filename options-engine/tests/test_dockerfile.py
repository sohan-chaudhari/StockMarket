"""Tests for Dockerfile hardening."""
from pathlib import Path

DOCKERFILE = Path(__file__).parent.parent / "Dockerfile"


def test_dockerfile_has_user_directive():
    content = DOCKERFILE.read_text()
    assert "USER appuser" in content


def test_dockerfile_user_after_install():
    content = DOCKERFILE.read_text()
    lines = content.splitlines()
    user_idx = next(i for i, line in enumerate(lines) if line.strip().startswith("USER "))
    install_idx = next(i for i, line in enumerate(lines) if "pip install" in line)
    assert user_idx > install_idx, "USER must come after pip install"


def test_dockerfile_has_appuser_group_and_user():
    content = DOCKERFILE.read_text()
    assert "groupadd -r appuser" in content
    assert "useradd -r -g appuser" in content


def test_dockerfile_chowns_app():
    content = DOCKERFILE.read_text()
    assert "chown -R appuser:appuser /app" in content
