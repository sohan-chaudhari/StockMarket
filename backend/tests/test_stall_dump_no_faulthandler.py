"""The event-loop stall diagnostic must never use faulthandler's watchdog dump.

faulthandler.dump_traceback_later() reads every thread's frames from a C watchdog thread without the GIL while
those threads keep running. On Windows that crashed the whole backend (exit 0xC0000005, output cut off mid-dump)
whenever opening a page stalled the event loop for 2 s. The replacement, _dump_thread_stacks, holds the GIL.
"""
import contextlib
import io
import os
import re
import threading
import unittest

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class StallDumpSafetyTests(unittest.TestCase):
    def test_no_faulthandler_calls_in_running_code(self):
        offenders = []
        for root, dirs, files in os.walk(BACKEND):
            dirs[:] = [d for d in dirs if d not in ("tests", "venv", ".venv", "__pycache__", "alembic")]
            for f in files:
                if f.endswith(".py"):
                    src = open(os.path.join(root, f), encoding="utf-8", errors="replace").read()
                    if re.search(r"faulthandler\.(dump_traceback_later|dump_traceback|enable)\s*\(", src):
                        offenders.append(f)
        self.assertEqual(offenders, [], f"faulthandler dumps crash the process on Windows: {offenders}")

    def test_safe_dump_prints_every_thread(self):
        import main
        stop = threading.Event()
        t = threading.Thread(target=stop.wait, name="stall-dump-probe", daemon=True)
        t.start()
        try:
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                main._dump_thread_stacks()
            out = buf.getvalue()
        finally:
            stop.set()
        self.assertIn("[Monitor] Thread stacks", out)
        self.assertIn("stall-dump-probe", out)
        self.assertIn("MainThread", out)


if __name__ == "__main__":
    unittest.main()
