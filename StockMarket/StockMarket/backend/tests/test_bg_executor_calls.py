"""`_bg_executor` is a FUNCTION (it returns the shared provider-work pool, main.py ~L11019).

An earlier module-level `_bg_executor = ThreadPoolExecutor(...)` (~L2563) is shadowed by that function, so
`loop.run_in_executor(_bg_executor, ...)` (passing the function itself) raises
"'function' object has no attribute 'submit'". That silently broke the 18:30 daily sync, the 19:00 daily
pre-fill and the watched-ticker 5m pre-warm from 2026-11-04 on. Every call must be `_bg_executor()`.
"""
import os
import re
import unittest

MAIN = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "main.py")


class BgExecutorCalls(unittest.TestCase):
    def test_no_call_passes_the_function_as_an_executor(self):
        src = open(MAIN, encoding="utf-8").read()
        bad = [m.start() for m in re.finditer(r"run_in_executor\(\s*_bg_executor\s*,", src)]
        lines = [src.count("\n", 0, i) + 1 for i in bad]
        self.assertEqual(lines, [], f"run_in_executor(_bg_executor, ...) passes the function, call _bg_executor(): lines {lines}")

    def test_bg_executor_is_the_function(self):
        src = open(MAIN, encoding="utf-8").read()
        self.assertIn("def _bg_executor():", src)


if __name__ == "__main__":
    unittest.main()
