"""Drop broken daily ATM-IV readings before ranking or charting them.

`iv_history` keeps the LAST analytics-cycle ATM IV of each day, so one bad
reading near the close becomes that day's value. Measured 2026-12-14: 13 of 76
NIFTY days were below 8% (as low as 0.94%) between neighbours of 12-20%, which
dragged the IV-rank floor to 0.94% and made every normal day look "expensive".

A reading is kept only when it is a weekday session, at least MIN_IV, and
within [LOW, HIGH] x the median of up to 3 sessions on each side of it.
"""
from __future__ import annotations

from datetime import date, datetime
from statistics import median
from typing import Iterable

MIN_IV = 4.0          # % - no NSE index ATM IV has been near this
LOW, HIGH = 0.6, 1.7  # band around the neighbours' median
SPAN = 3              # sessions on each side


def _day(v) -> date | None:
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        return None


def clean_iv_rows(rows: Iterable[dict]) -> list[dict]:
    """Rows with trade_date + atm_iv (any order) -> cleaned rows, oldest first."""
    pts = []
    for r in rows or []:
        d = _day(r.get("trade_date"))
        try:
            iv = float(r.get("atm_iv"))
        except (TypeError, ValueError):
            continue
        if d is None or d.weekday() >= 5 or not iv > 0:
            continue
        pts.append((d, iv, r))
    pts.sort(key=lambda p: p[0])
    out = []
    for i, (d, iv, r) in enumerate(pts):
        if iv < MIN_IV:
            continue
        near = [p[1] for p in pts[max(0, i - SPAN):i] + pts[i + 1:i + 1 + SPAN] if p[1] >= MIN_IV]
        if near:
            m = median(near)
            if not (LOW * m <= iv <= HIGH * m):
                continue
        out.append(r)
    return out
