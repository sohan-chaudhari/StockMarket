"""Bulk 5-minute fill for the whole NSE universe, from Yahoo (not the broker).

WHY THIS EXISTS
---------------
AngelOne's historical API is throttled to **one call per 15 s** account-wide
(historical_service._HISTORICAL_MIN_INTERVAL_SEC, deliberately widened from 5 s
after 5 s produced 13 "exceeding access rate" rejections and 6 x 90 s pauses in
12 minutes with ZERO successful repairs). That is 240 calls/hour, so a nightly
pass over ~3,500 tickers cannot finish -- measured coverage: 5 Nov 1,400 tickers,
4 Nov 1,011, 3 Nov 1,191, and 55 bars per ticker instead of 75.

yfinance goes to Yahoo, batches many symbols per request and does not consume
the broker quota at all (it filled 856 daily series in 4 batched calls in an
earlier run). This script therefore does the bulk work; the broker path stays
for the on-open priority repair.

SAFETY
------
* ON CONFLICT (ticker, timeframe, timestamp) DO NOTHING -- an existing candle,
  live-tick or otherwise, is NEVER overwritten.
* OHLC validated (high >= max(o,c), low <= min(o,c), all > 0) before insert.
* Only bars inside the NSE session are kept; the still-forming bar is skipped.
* data_source='YFINANCE' so these rows are auditable and separable.
* --dry-run reports without writing.

USAGE
-----
    python bulk_intraday_fill.py --limit 50 --dry-run
    python bulk_intraday_fill.py --limit 50
    python bulk_intraday_fill.py                 # whole universe
"""
from __future__ import annotations

import argparse
import datetime as dt
import sys
import time
from typing import Dict, List, Tuple

from sqlalchemy import text

import database

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
SESSION_START = dt.time(9, 15)
SESSION_END = dt.time(15, 30)
DATA_SOURCE = "YFINANCE"

# Yahoo caret codes for the local index tickers this app stores under its own
# names; everything else is an ordinary NSE equity.
INDEX_SYMBOLS = {
    "NIFTY": "^NSEI", "NIFTY50": "^NSEI", "BANKNIFTY": "^NSEBANK",
    "FINNIFTY": "^CNXFIN", "MIDCAP": "NIFTY_MID_SELECT.NS",   # Nifty Midcap Select (Angel token 99926074) - NOT Midcap 50 (^NSEMDCP50) "SMALLCAP": "^CNXSC",
    "SENSEX": "^BSESN",
}


def yf_symbol(ticker: str) -> str:
    t = (ticker or "").strip().upper()
    if t in INDEX_SYMBOLS:
        return INDEX_SYMBOLS[t]
    return t if t.startswith("^") else f"{t}.NS"


def targets(db, limit: int) -> List[str]:
    """Active NSE equities that do not yet have a bar for the latest session."""
    sql = text("""
        SELECT m.ticker
          FROM stock_metadata m
         WHERE m.is_active
           AND m.exchange = 'NSE'
           AND m.ticker NOT LIKE '%-%'
           AND NOT EXISTS (
                 SELECT 1 FROM candles c
                  WHERE c.ticker = m.ticker
                    AND c.timeframe = '5m'
                    AND c.timestamp >= :day_start)
         ORDER BY m.ticker
         LIMIT :lim
    """)
    day = dt.datetime.combine(dt.datetime.now(IST).date(), dt.time(0, 0))
    rows = db.execute(sql, {"day_start": day, "lim": limit}).fetchall()
    return [r[0] for r in rows]


def targets_missing(db, since: dt.date, min_days: int, limit: int) -> List[str]:
    """Active NSE equities with too few 5m sessions since `since`.

    This is the complement of `targets()`.  `targets()` asks "has no bar TODAY",
    which silently EXCLUDES every liquid ticker: on the day the bulk fill ran,
    the most-traded names were streaming live ticks, so they already had a bar
    for that day, were not selected, and therefore never received their history.
    Measured result: RELIANCE / TCS / SBIN / HDFCBANK / ITC / LT / MARUTI ... had
    a ~9 week hole (2 Oct -> 3 Dec) while obscure SME names were filled.

    This selector instead looks for an actual DEFICIT of sessions, so those
    tickers are the ones it repairs.
    """
    sql = text("""
        WITH have AS (
            SELECT ticker, COUNT(DISTINCT c."timestamp"::date) AS days
              FROM candles c
             WHERE c.timeframe = '5m'
               AND c."timestamp" >= :since
             GROUP BY ticker
        )
        SELECT m.ticker
          FROM stock_metadata m
          LEFT JOIN have h ON h.ticker = m.ticker
         WHERE m.is_active
           AND m.exchange = 'NSE'
           AND m.ticker NOT LIKE '%-%'
           AND COALESCE(h.days, 0) < :min_days
         ORDER BY COALESCE(h.days, 0), m.ticker
         LIMIT :lim
    """)
    rows = db.execute(sql, {
        "since": dt.datetime.combine(since, dt.time(0, 0)),
        "min_days": min_days,
        "lim": limit,
    }).fetchall()
    return [r[0] for r in rows]


def to_rows(symbol_ticker: str, frame) -> List[dict]:
    """DataFrame -> validated IST-naive 5m rows inside the session."""
    now_ist = dt.datetime.now(IST).replace(tzinfo=None)
    out: List[dict] = []
    if frame is None or getattr(frame, "empty", True):
        return out
    if getattr(frame.columns, "nlevels", 1) > 1:
        frame.columns = frame.columns.get_level_values(0)
    for idx, row in frame.iterrows():
        try:
            moment = idx if isinstance(idx, dt.datetime) else None
            if moment is None:
                continue
            if moment.tzinfo is not None:
                moment = moment.astimezone(IST).replace(tzinfo=None)
            if moment.time() < SESSION_START or moment.time() >= SESSION_END:
                continue
            if moment > now_ist:                       # forming/next bar
                continue
            o = float(row["Open"]); h = float(row["High"])
            l = float(row["Low"]);  c = float(row["Close"])
            v = row.get("Volume") or 0
        except Exception:
            continue
        if not all(x == x for x in (o, h, l, c)):      # NaN guard
            continue
        if min(o, h, l, c) <= 0 or h < max(o, c) or l > min(o, c):
            continue
        out.append({"ticker": symbol_ticker, "ts": moment,
                    "o": o, "h": h, "l": l, "c": c, "v": int(float(v) or 0)})
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0, help="only the first N tickers")
    ap.add_argument("--batch", type=int, default=50, help="symbols per Yahoo request")
    ap.add_argument("--period", default="5d", help="yfinance period (5d default)")
    ap.add_argument("--missing-since", default=None, metavar="YYYY-MM-DD",
                    help="target tickers with fewer than --min-days 5m sessions "
                         "since this date (repairs history, not just today)")
    ap.add_argument("--min-days", type=int, default=30,
                    help="with --missing-since: minimum distinct sessions expected")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    from yfinance_downloader import yf_downloader

    t0 = time.time()
    with database.SessionLocal() as db:
        if args.missing_since:
            since = dt.date.fromisoformat(args.missing_since)
            tickers = targets_missing(
                db, since, args.min_days, args.limit if args.limit else 100000)
            label = (f"fewer than {args.min_days} 5m session(s) since {since}")
        else:
            tickers = targets(db, args.limit if args.limit else 100000)
            label = "missing today's 5m"
    if not tickers:
        print(f"[BulkFill] nothing missing -- no active ticker has {label}.")
        return 0

    print(f"[BulkFill] {len(tickers)} ticker(s) {label} "
          f"{'(dry-run)' if args.dry_run else ''}")

    inserted = 0
    with_data = 0
    failed: List[str] = []
    for start in range(0, len(tickers), args.batch):
        chunk = tickers[start:start + args.batch]
        symbols = [yf_symbol(t) for t in chunk]
        try:
            results, failures = yf_downloader.download(
                symbols, period=args.period, interval="5m", timeout=25)
        except Exception as exc:
            failed.extend(chunk)
            print(f"  [batch {start // args.batch + 1}] download error: {exc}")
            continue
        by_symbol = {t: yf_symbol(t) for t in chunk}
        rows: List[dict] = []
        for ticker in chunk:
            frame = results.get(by_symbol[ticker])
            if frame is None:
                failed.append(ticker)
                continue
            got = to_rows(ticker, frame)
            if got:
                with_data += 1
                rows.extend(got)

        if rows and not args.dry_run:
            stmt = text("""
                INSERT INTO candles
                    (ticker, timeframe, timestamp, open, high, low, close,
                     volume, is_completed, data_source, is_backfilled)
                VALUES (:ticker, '5m', :ts, :o, :h, :l, :c, :v, true, :src, true)
                ON CONFLICT ON CONSTRAINT uix_candle_key DO NOTHING
            """)
            with database.SessionLocal() as db:
                for r in rows:
                    res = db.execute(stmt, {**r, "src": DATA_SOURCE})
                    inserted += res.rowcount or 0
                db.commit()
        elif rows:
            inserted += len(rows)

        print(f"  [batch {start // args.batch + 1}] "
              f"{len(chunk)} requested, {with_data} with data so far, "
              f"{inserted} row(s) {'would be ' if args.dry_run else ''}inserted")

    print(f"[BulkFill] DONE in {time.time() - t0:.0f}s -- tickers={len(tickers)} "
          f"with_data={with_data} rows={inserted} failed={len(failed)}")
    if failed[:10]:
        print("  first failures:", ", ".join(failed[:10]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
