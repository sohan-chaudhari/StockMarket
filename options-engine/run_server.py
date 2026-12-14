"""Development server runner (Windows — waitress instead of gunicorn)."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))

from scripts.server.wsgi import app
from waitress import serve

if __name__ == "__main__":
    serve(app, host="127.0.0.1", port=5001, threads=4)
