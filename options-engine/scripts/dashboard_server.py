"""Development server.

For production, use Gunicorn:
    gunicorn scripts.server.wsgi:app -c gunicorn_config.py

See deploy/ for Nginx, Supervisor, and deployment scripts.
"""

import atexit
import signal
import sys
import threading
import warnings
from pathlib import Path

# Ensure project root is on sys.path
_root = str(Path(__file__).parent.parent)
if _root not in sys.path:
    sys.path.insert(0, _root)

from scripts.server.app_factory import create_app
from scripts.server.providers import get_local_ip
from src.database.db_manager import get_db_manager

warnings.warn(
    "dashboard_server.py is for development only. "
    "Use Gunicorn in production: gunicorn scripts.server.wsgi:app -c gunicorn_config.py",
    DeprecationWarning,
    stacklevel=2,
)

# ── Globals set by create_app() ──
_engine = None


def _cleanup(*_):
    """Close DB connections and scheduler on shutdown."""
    if _engine:
        try:
            _engine.scheduler.shutdown(wait=False)
        except Exception:
            pass
    try:
        get_db_manager().close_all_connections()
    except Exception:
        pass
    if _engine:
        try:
            _engine.api_client.logout()
        except Exception:
            pass


# Register cleanup FIRST so it runs even if create_app() fails partway
atexit.register(_cleanup)
signal.signal(signal.SIGTERM, lambda *_: (_cleanup(), sys.exit(0)))
signal.signal(signal.SIGINT, lambda *_: (_cleanup(), sys.exit(0)))


def main():
    global _engine
    try:
        app, _engine, cache, position_manager, run_engine = create_app()
    except KeyboardInterrupt:
        print("\nStartup cancelled by user.")
        sys.exit(0)
    except Exception as e:
        print(f"\nStartup failed: {e}")
        print("\nTips:")
        print("  1. Make sure PostgreSQL is running:  net start postgresql-x64-18")
        print("  2. If 'too many clients', restart PostgreSQL:  net stop postgresql-x64-18 && net start postgresql-x64-18")
        print("  3. Check C:\\Leverage\\Options\\v1\\config\\config.yaml for DB credentials")
        print("  4. Check AngelOne credentials are valid")
        sys.exit(1)

    engine_thread = threading.Thread(target=run_engine, daemon=True)
    engine_thread.start()

    local_ip = get_local_ip()
    print("\n" + "=" * 70)
    print(" DASHBOARD RUNNING & COLLECTING DATA!")
    print(" PC Access:          http://localhost:5173")
    print(f" Mobile/WiFi Access: http://{local_ip}:5173  (Requires: npm run dev -- --host)")
    print("=" * 70 + "\n")

    app.run(host="0.0.0.0", port=5001, debug=False, threaded=True)


if __name__ == "__main__":
    main()
