"""Windows-compatible dev server using Waitress (gunicorn doesn't run on Windows).

Usage:
    python serve_windows.py
"""
import sys
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from scripts.server.app_factory import create_app

app, engine, cache, position_manager, run_engine = create_app()

engine_thread = threading.Thread(target=run_engine, daemon=True, name="signal-engine")
engine_thread.start()

from waitress import serve

print("Backend starting on http://127.0.0.1:5001  (Waitress)")
serve(app, host="127.0.0.1", port=5001, threads=16, channel_timeout=120)
