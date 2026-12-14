import sys
import io
from pathlib import Path

# ── UTF-8 I/O fix (Windows cp1252 crashes on → ₹ emoji in log strings) ─────
if sys.stdout and hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
if sys.stderr and hasattr(sys.stderr, 'reconfigure'):
    try:
        sys.stderr.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

sys.path.insert(0, str(Path(__file__).parent.parent))

from scripts.engine.signal_engine import SignalEngine

if __name__ == "__main__":
    engine = SignalEngine()
    engine.run()

