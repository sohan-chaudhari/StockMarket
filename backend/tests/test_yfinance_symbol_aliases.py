"""Stocks that stock_metadata spells with an underscore but Yahoo spells with a hyphen (BAJAJ_AUTO -> BAJAJ-AUTO.NS).

Asking Yahoo for `BAJAJ_AUTO.NS` fails, so these stocks never received daily history. The fix changes only the symbol sent
to Yahoo. Source-level check: the alias map and the two helper functions are lifted out of main.py with `ast` and run in a
bare namespace (importing the whole app is far heavier than the logic under test), and every place that builds an equity
symbol for Yahoo is asserted to go through the helper.
"""
import ast
import os
import unittest

MAIN_PY = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "main.py")
SRC = open(MAIN_PY, encoding="utf-8").read()
TREE = ast.parse(SRC)


def _ns():
    wanted = {"_YF_SYMBOL_ALIASES", "_yf_equity_symbol", "_yfinance_ticker", "YFINANCE_INDEX_MAP"}
    body = []
    for n in TREE.body:
        name = (n.name if isinstance(n, (ast.FunctionDef, ast.ClassDef))
                else n.targets[0].id if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name) else None)
        if name in wanted:
            body.append(n)
    ns = {}
    exec(compile(ast.Module(body=body, type_ignores=[]), MAIN_PY, "exec"), ns)
    return ns


class YfSymbolAliasTests(unittest.TestCase):
    def setUp(self):
        self.ns = _ns()

    def test_the_five_underscore_stocks_map_to_their_hyphen_symbol(self):
        f = self.ns["_yfinance_ticker"]
        self.assertEqual(f("BAJAJ_AUTO"), "BAJAJ-AUTO.NS")
        self.assertEqual(f("HCL_INSYS"), "HCL-INSYS.NS")
        self.assertEqual(f("NAM_INDIA"), "NAM-INDIA.NS")
        self.assertEqual(f("MCCHRLS_B"), "MCCHRLS-B.NS")
        self.assertEqual(f("BOSCH_HCIL"), "BOSCH-HCIL.NS")

    def test_exchange_suffix_and_case_are_preserved(self):
        f = self.ns["_yfinance_ticker"]
        self.assertEqual(f("BAJAJ_AUTO", "BSE"), "BAJAJ-AUTO.BO")
        self.assertEqual(self.ns["_yf_equity_symbol"](" bajaj_auto "), "BAJAJ-AUTO")

    def test_other_symbols_and_indices_are_untouched(self):
        f = self.ns["_yfinance_ticker"]
        self.assertEqual(f("RELIANCE"), "RELIANCE.NS")
        self.assertEqual(f("M&M"), "M&M.NS")
        self.assertEqual(f("NIFTY_FIN_SERVICE"), self.ns["YFINANCE_INDEX_MAP"].get("NIFTY_FIN_SERVICE", "NIFTY_FIN_SERVICE.NS"))

    def test_every_equity_symbol_builder_uses_the_helper(self):
        self.assertIn('f"{_yf_equity_symbol(t)}.NS"', SRC)          # live-price fallback list
        self.assertIn('f"{_yf_equity_symbol(raw)}.NS"', SRC)        # live-price fallback lookup key (must match the list)
        self.assertIn('_yf.Ticker(f"{_yf_equity_symbol(ticker)}.NS")', SRC)   # sector / name enrichment

    def test_aliases_point_at_symbols_without_underscores(self):
        for ours, theirs in self.ns["_YF_SYMBOL_ALIASES"].items():
            self.assertIn("_", ours)
            self.assertNotIn("_", theirs)


if __name__ == "__main__":
    unittest.main()
