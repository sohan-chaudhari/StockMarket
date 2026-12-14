"""Start-of-day OI baseline: first OI of the day is the base, nothing crosses days."""
from datetime import date, datetime

import option_oi_baseline as b


def _rows(ce_oi, pe_oi):
    return [{"strike": 25900.0, "ce": {"oi": ce_oi}, "pe": {"oi": pe_oi}}]


def test_first_fetch_is_baseline_then_change(tmp_path, monkeypatch):
    monkeypatch.setattr(b, "_DIR", str(tmp_path))
    monkeypatch.setattr(b, "_mem", {})
    d, exp = date(2026, 12, 15), date(2026, 12, 15)
    r1 = _rows(1000, 500)
    at = b.apply("NIFTY", exp, d, r1, now=datetime(2026, 12, 15, 9, 16))
    assert at == "09:16" and r1[0]["ce"]["oi_day_change"] == 0
    r2 = _rows(1300, 450)
    b.apply("NIFTY", exp, d, r2, now=datetime(2026, 12, 15, 10, 0))
    assert r2[0]["ce"]["oi_day_change"] == 300 and r2[0]["pe"]["oi_day_change"] == -50


def test_baseline_survives_restart(tmp_path, monkeypatch):
    monkeypatch.setattr(b, "_DIR", str(tmp_path))
    monkeypatch.setattr(b, "_mem", {})
    d = date(2026, 12, 15)
    b.apply("NIFTY", d, d, _rows(1000, 500), now=datetime(2026, 12, 15, 9, 20))
    monkeypatch.setattr(b, "_mem", {})                    # "restart"
    r = _rows(1100, 500)
    b.apply("NIFTY", d, d, r, now=datetime(2026, 12, 15, 16, 0))   # after close: existing base still used
    assert r[0]["ce"]["oi_day_change"] == 100


def test_new_day_starts_fresh_and_missing_oi_is_none(tmp_path, monkeypatch):
    monkeypatch.setattr(b, "_DIR", str(tmp_path))
    monkeypatch.setattr(b, "_mem", {})
    exp = date(2026, 12, 22)
    b.apply("NIFTY", exp, date(2026, 12, 15), _rows(1000, 500), now=datetime(2026, 12, 15, 9, 20))
    r = [{"strike": 25900.0, "ce": {"oi": 4000}, "pe": {"oi": None}}]
    b.apply("NIFTY", exp, date(2026, 12, 16), r, now=datetime(2026, 12, 16, 9, 20))
    assert r[0]["ce"]["oi_day_change"] == 0 and r[0]["pe"]["oi_day_change"] is None


def test_no_new_baseline_after_close_or_at_weekend(tmp_path, monkeypatch):
    monkeypatch.setattr(b, "_DIR", str(tmp_path))
    monkeypatch.setattr(b, "_mem", {})
    d = date(2026, 12, 14)                                  # Monday
    r = _rows(1000, 500)
    assert b.apply("NIFTY", d, d, r, now=datetime(2026, 12, 14, 18, 5)) is None
    assert r[0]["ce"]["oi_day_change"] is None
    sat = date(2026, 12, 12)
    assert b.apply("NIFTY", d, sat, _rows(1, 1), now=datetime(2026, 12, 12, 9, 30)) is None
