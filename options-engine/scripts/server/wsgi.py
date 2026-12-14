"""WSGI entry point for Gunicorn.

Usage:
    gunicorn scripts.server.wsgi:app -c gunicorn_config.py

Keeps backward compat with:
    python scripts/dashboard_server.py
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.server.app_factory import create_app

app, engine, cache, position_manager, run_engine = create_app()

import threading

engine_thread = threading.Thread(target=run_engine, daemon=True)
engine_thread.start()
