"""Fill the 09:15 5m bar's volume when it was stored as 0.

Why
---
Two writers leave the session's opening 5m bar with volume 0:
  * Yahoo (bulk_intraday_fill.py) reports the 09:15 bar of most NSE stocks with
    volume 0 -- 91% of yfinance-filled ticker-days, 1-10 Dec 2026;
  * the live aggregator, before its opening-bucket fix, discarded the first
    tick's cumulative day volume (99% of live-built ticker-days).
In both cases the day's 5m bars then add up to ~6-7% less than the exchange's
daily volume, and the missing part is exactly the opening bar.

Rule
----
For one session date and one ticker, the 09:15 bar's volume is set to
    trusted daily volume - sum(volume of the day's other 5m bars)
only when ALL of these hold:
  * the 09:15 bar exists and its volume is 0 (never overwrites a real value);
  * the daily (1D) row for that date comes from the exchange: NSE_BHAV or
    ANGELONE (never 5M_AGG / BACKFILL / YFINANCE, which are derived);
  * the day has at least MIN_BARS of the 75 session bars (a missing bar is
    normally a 5-minute window with no trade; with fewer bars the 5m series
    disagrees with the exchange too often to trust the difference);
  * the difference is > 0 and at most MAX_OPEN_SHARE of the day's volume.
The exchange's daily volume also counts the 15:40-16:00 closing session, so the
filled value is a close estimate, not the exact opening-bar volume.

Idempotent: a filled bar is no longer 0, so a second run changes nothing.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Dict, Iterable, Optional

from sqlalchemy import text

TRUSTED_DAILY_SOURCES = ("NSE_BHAV", "ANGELONE")
MIN_BARS = 60
MAX_OPEN_SHARE = 0.5
_LOG = "[OpeningVolume]"

_SQL = text("""
WITH day AS (
    SELECT c.ticker,
           count(*) AS bars,
           sum(COALESCE(c.volume, 0)) FILTER (WHERE c.timestamp::time > '09:15') AS rest_vol,
           max(c.id) FILTER (WHERE c.timestamp::time = '09:15' AND COALESCE(c.volume, 0) = 0) AS open_id
    FROM candles c
    WHERE c.timeframe = '5m'
      AND c.timestamp >= :d AND c.timestamp < :d_next
      AND c.timestamp::time BETWEEN '09:15' AND '15:25'
    GROUP BY c.ticker
),
cand AS (
    SELECT day.ticker, day.open_id, (d.volume - day.rest_vol) AS fill
    FROM day
    JOIN candles d ON d.ticker = day.ticker AND d.timeframe = '1D' AND d.timestamp = :d
    WHERE day.open_id IS NOT NULL
      AND day.bars >= :min_bars
      AND d.data_source = ANY(:trusted)
      AND d.volume > 0
      AND d.volume - day.rest_vol > 0
      AND d.volume - day.rest_vol <= :max_share * d.volume
)
UPDATE candles c
SET volume = cand.fill
FROM cand
WHERE c.id = cand.open_id AND COALESCE(c.volume, 0) = 0
RETURNING c.ticker, cand.fill
""")


def repair_dates(session_dates: Iterable[date], session_factory=None, dry_run: bool = False,
                 verbose: bool = False) -> Dict[str, object]:
    """Repair the 09:15 bars of the given session dates in ONE transaction.

    dry_run=True does the same work and rolls back. Returns per-date counts.
    Never raises into a scheduler caller: errors are reported in the result.
    """
    if session_factory is None:
        from database import SessionLocal as session_factory
    per_date: Dict[str, int] = {}
    filled_volume = 0
    db = session_factory()
    try:
        for d in sorted(set(session_dates)):
            rows = db.execute(_SQL, {
                "d": d, "d_next": d + timedelta(days=1), "min_bars": MIN_BARS,
                "trusted": list(TRUSTED_DAILY_SOURCES), "max_share": MAX_OPEN_SHARE,
            }).fetchall()
            per_date[d.isoformat()] = len(rows)
            filled_volume += sum(int(r[1]) for r in rows)
            if verbose:
                print(f"{_LOG} {d}: {len(rows)} opening bar(s) filled")
        if dry_run:
            db.rollback()
        else:
            db.commit()
        return {"ok": True, "dry_run": dry_run, "bars": sum(per_date.values()),
                "volume": filled_volume, "per_date": per_date}
    except Exception as exc:
        db.rollback()
        return {"ok": False, "error": str(exc), "per_date": per_date}
    finally:
        db.close()


def recent_session_dates(today: date, include_today: bool, days_back: int = 7) -> list:
    """Calendar dates to scan (weekends are harmless no-ops: no bars, no daily row)."""
    end = today if include_today else today - timedelta(days=1)
    return [end - timedelta(days=i) for i in range(days_back)]
