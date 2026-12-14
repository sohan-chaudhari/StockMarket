"""
Regression Test Suite for FIX #12: Global Markets NaN trailing row bug.
Validates that the three protections in global_markets_fetcher.py stay in place:
1. dropna(subset=[close_col]) — drops incomplete current-day rows
2. is_multi branch — handles flat MultiIndex column formats
3. ohlcv["close"] > 0 guard — prevents -100% change on zero close
"""

import unittest


def _read_source(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


FETCHER_PATH = "src/data/global_markets_fetcher.py"


class TestFix12DropNaRows(unittest.TestCase):
    """Fix #12: yfinance NaN trailing row causes -100% change."""

    def test_dropna_subset_present(self):
        source = _read_source(FETCHER_PATH)
        self.assertIn("dropna(subset=", source,
                      "Should drop NaN Close rows before iloc[-1]")

    def test_close_guard_present(self):
        source = _read_source(FETCHER_PATH)
        self.assertIn('ohlcv["close"] > 0', source,
                       "Should guard against close=0 producing -100%")

    def test_multiindex_branch_present(self):
        source = _read_source(FETCHER_PATH)
        self.assertIn("is_multi", source,
                       "Should detect MultiIndex vs flat columns")

    def test_isinstance_tuple_check_present(self):
        source = _read_source(FETCHER_PATH)
        self.assertIn("isinstance(key, tuple)", source,
                       "Should verify tuple length before unpacking")

    def test_no_raw_minus100(self):
        """Ensure no bare -100% computation without guard."""
        source = _read_source(FETCHER_PATH)
        self.assertNotIn("((0 - ", source,
                         "Should not compute ((0 - prev) / prev) * 100")


if __name__ == "__main__":
    unittest.main()
