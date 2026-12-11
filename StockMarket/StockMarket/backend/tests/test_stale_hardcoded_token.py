"""A hardcoded token the broker's instrument master no longer lists must not win over the master.

Measured 2026-12-11: 126 of 2,372 hardcoded NSE tokens were stale. AKI moved EQ -> BE
(AKI-EQ 14890 -> AKI-BE 14895); the stale token fetched another instrument's daily candle
(close 7.15 vs a real 4.91) and the stock got no live ticks.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from angelone_service import AngelOneService  # noqa: E402
import angelone_service as svc_mod  # noqa: E402


class StaleHardcodedTokenTests(unittest.TestCase):
    def setUp(self):
        self.svc = AngelOneService()                       # process-wide singleton: save and restore its index
        self._saved = (self.svc._sym_idx, self.svc._instruments_rows, self.svc._instruments_loaded,
                       self.svc._sym_idx_generation)
        self._saved_hc = dict(svc_mod._HARDCODED_TOKENS)
        svc_mod._HARDCODED_TOKENS.clear()
        svc_mod._HARDCODED_TOKENS.update({
            "AKI": {"token": "14890", "symbol": "AKI-EQ", "name": "AKI", "exchange": "NSE"},           # stale: moved to BE
            "RELIANCE": {"token": "2885", "symbol": "RELIANCE-EQ", "name": "RELIANCE", "exchange": "NSE"},  # still valid
            "GONECO": {"token": "11111", "symbol": "GONECO-EQ", "name": "GONECO", "exchange": "NSE"},   # token reused by another company
        })
        self.master = [
            {"token": "14895", "symbol": "AKI-BE", "name": "AKI", "exch_seg": "NSE"},
            {"token": "2885", "symbol": "RELIANCE-EQ", "name": "RELIANCE", "exch_seg": "NSE"},
            {"token": "11111", "symbol": "OTHERCO-EQ", "name": "OTHERCO", "exch_seg": "NSE"},
        ]

    def tearDown(self):
        (self.svc._sym_idx, self.svc._instruments_rows, self.svc._instruments_loaded,
         self.svc._sym_idx_generation) = self._saved
        svc_mod._HARDCODED_TOKENS.clear()
        svc_mod._HARDCODED_TOKENS.update(self._saved_hc)

    def test_without_master_hardcoded_is_used(self):
        self.svc._sym_idx, self.svc._instruments_rows, self.svc._instruments_loaded = {}, [], False
        self.assertEqual(self.svc.get_token("AKI")["token"], "14890")

    def test_stale_hardcoded_falls_through_to_master_series(self):
        self.svc._build_instrument_index(self.master)
        t = self.svc.get_token("AKI")
        self.assertEqual((t["token"], t["symbol"]), ("14895", "AKI-BE"))

    def test_valid_hardcoded_still_used(self):
        self.svc._build_instrument_index(self.master)
        self.assertEqual(self.svc.get_token("RELIANCE")["token"], "2885")

    def test_reused_token_never_serves_the_other_company(self):
        self.svc._build_instrument_index(self.master)
        self.assertIsNone(self.svc.get_token("GONECO"))


if __name__ == "__main__":
    unittest.main()
