"""
Regression tests for the 2026-07-15 expiry sort bug fix in routes_analytics.py.

available_expiries was `sorted(multi_expiry.keys())` -- a plain lexicographic
string sort on AngelOne's 'DDMMMYYYY' expiry format (e.g. '06AUG2026'). That
puts a nearer '14JUL2026' AFTER a later '06AUG2026' because string comparison
looks at the day digit first ('0' < '1'), never considering the month at all.
_sort_expiries_chronologically fixes this by parsing each string as a real
date before sorting.
"""

import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from scripts.server.routes_analytics import _sort_expiries_chronologically


class TestSortExpiriesChronologically:
    def test_july_before_august_despite_lexicographic_order(self):
        # The exact real-world case: '06AUG2026' sorts before '14JUL2026'
        # lexicographically, but July is chronologically first.
        result = _sort_expiries_chronologically(["06AUG2026", "14JUL2026"])
        assert result == ["14JUL2026", "06AUG2026"]

    def test_same_month_different_days_sorts_correctly(self):
        result = _sort_expiries_chronologically(["21JUL2026", "07JUL2026", "14JUL2026"])
        assert result == ["07JUL2026", "14JUL2026", "21JUL2026"]

    def test_crosses_year_boundary_correctly(self):
        result = _sort_expiries_chronologically(["07JAN2027", "31DEC2026"])
        assert result == ["31DEC2026", "07JAN2027"]

    def test_empty_list_returns_empty(self):
        assert _sort_expiries_chronologically([]) == []

    def test_single_expiry_returns_unchanged(self):
        assert _sort_expiries_chronologically(["14JUL2026"]) == ["14JUL2026"]

    def test_unparseable_entry_sorts_last_instead_of_raising(self):
        result = _sort_expiries_chronologically(["14JUL2026", "not-a-date", "07JUL2026"])
        assert result == ["07JUL2026", "14JUL2026", "not-a-date"]

    def test_accepts_dict_keys_view(self):
        # Real call site passes multi_expiry.keys() (a dict_keys view), not a list.
        d = {"06AUG2026": [], "14JUL2026": []}
        assert _sort_expiries_chronologically(d.keys()) == ["14JUL2026", "06AUG2026"]
