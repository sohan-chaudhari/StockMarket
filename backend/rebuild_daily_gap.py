"""
Rebuild missing 1D (daily) candles for a date window.

Two passes, in this order:

  Pass 1  (local)     aggregate our own 5m bars into 1D candles.
                      No provider calls, so it always works and closes the hole
                      immediately even if the network is unavailable.

  Pass 2  (yfinance)  overlay the official daily OHLC where yfinance has it.
                      This is the authority for the daily bar: the real close is
                      the 15:30 call auction, which a 5m aggregate cannot see
                      (our last 5m bar is 15:25), and the official high/low can
                      include prints that fall between 5m samples.

Safety rules
  * Weekends and dates in the `holidays` table are NEVER written -> no phantom
    candles on non-trading days.
  * Today is never written here; the running server reconciles today from live
    ticks and 5m (it runs every 2 minutes during the session).
  * A row that came from the broker (data_source = 'ANGELONE') is never
    downgraded by this script.
  * OHLC is validated (positive, high >= max(open, close), low <= min(open,
    close)); an impossible row is skipped, never stored.
  * 5m bars that are isolated price spikes (>8% from BOTH neighbours) are
    dropped before aggregating, which removes a foreign-instrument bar without
    eating a genuine trend (a real move changes a few percent per 5m step).
  * Idempotent: safe to re-run for any window.

Usage:
    python rebuild_daily_gap.py                                  # 2026-09-30 .. yesterday
    python rebuild_daily_gap.py --start 2026-09-30 --end 2026-12-03
    python rebuild_daily_gap.py --pass1-only                     # local 5m aggregate only
    python rebuild_daily_gap.py --pass2-only                     # yfinance overlay only
    python rebuild_daily_gap.py --dry-run                        # report, write nothing
"""

import argparse
import math
import os
import sys
import time
from datetime import date, datetime, timedelta, timezone

_here = os.path.dirname(os.path.abspath(__file__))
if _here not in sys.path:
    sys.path.insert(0, _here)

from sqlalchemy import text as sa_text

from database import SessionLocal

IST = timezone(timedelta(hours=5, minutes=30))

# 5m bars required before a day is considered captured for that ticker.
# A full NSE session is 75 bars; 5 bars = 25 minutes of real trading.
DEFAULT_MIN_BARS = 5

# A 5m bar further than this from both neighbours is treated as foreign.
SPIKE_PCT = 0.08

YF_BATCH = 200
YF_SUBBATCH = 50

INDEX_MAP = {
    "NIFTY": "^NSEI",
    "NIFTY50": "^NSEI",
    "SENSEX": "^BSESN",
    "BANKNIFTY": "^NSEBANK",
    "FINNIFTY": "^NIFTY_FIN_SERVICE.NS",
    "MIDCAP": "^NSEMDCP50",
    "MIDCPNIFTY": "^NSEMDCP50",
    "SMALLCAP": "^CNXSC",
}


# --------------------------------------------------------------------------- #
# helpers
# --------------------------------------------------------------------------- #

def _log(msg):
    print(msg, flush=True)


def _load_calendar(db):
    """Trading dates (Mon-Fri, not a holiday) for a generous span."""
    rows = db.execute(sa_text(
        "SELECT date::text FROM holidays"
    )).fetchall()
    return {r[0] for r in rows}


def _trading_days(start, end, holidays):
    out = []
    d = start
    while d <= end:
        if d.weekday() < 5 and d.isoformat() not in holidays:
            out.append(d)
        d += timedelta(days=1)
    return out


_YF_ALIASES = {"BAJAJ_AUTO": "BAJAJ-AUTO", "HCL_INSYS": "HCL-INSYS", "NAM_INDIA": "NAM-INDIA",
               "MCCHRLS_B": "MCCHRLS-B", "BOSCH_HCIL": "BOSCH-HCIL"}      # our underscore spelling -> Yahoo's hyphen


def _yticker(t):
    return INDEX_MAP.get(t, f"{_YF_ALIASES.get(t, t)}.NS")


# --------------------------------------------------------------------------- #
# pass 1 - local 5m aggregate
# --------------------------------------------------------------------------- #

PASS1_BASE = """
WITH bars AS (
    SELECT ticker,
           "timestamp",
           open,
           high,
           low,
           close,
           COALESCE(volume, 0) AS volume,
           LAG(close)  OVER w AS prev_close,
           LEAD(close) OVER w AS next_close
    FROM candles
    WHERE timeframe = '5m'
      AND "timestamp" >= :d0
      AND "timestamp" <  :d1
    WINDOW w AS (PARTITION BY ticker ORDER BY "timestamp")
),
clean AS (
    SELECT *
    FROM bars
    WHERE prev_close IS NULL
       OR next_close IS NULL
       OR NOT (ABS(close - prev_close) > :spike * prev_close
           AND ABS(close - next_close) > :spike * next_close)
),
agg AS (
    SELECT ticker,
           (ARRAY_AGG(open  ORDER BY "timestamp" ASC ))[1] AS open,
           MAX(high)                                        AS high,
           MIN(low)                                         AS low,
           (ARRAY_AGG(close ORDER BY "timestamp" DESC))[1] AS close,
           SUM(volume)                                      AS volume,
           COUNT(*)                                         AS n
    FROM clean
    GROUP BY ticker
)
INSERT INTO candles (ticker, timeframe, "timestamp", open, high, low, close,
                     volume, is_completed, data_source, is_backfilled, created_at)
SELECT ticker, '1D', :day, open, high, low, close,
       volume, TRUE, '5M_AGG', TRUE, NOW()
FROM agg
WHERE n >= :min_bars
  AND open > 0 AND high > 0 AND low > 0 AND close > 0
  AND high >= GREATEST(open, close)
  AND low  <= LEAST(open, close)
ON CONFLICT (ticker, timeframe, "timestamp") DO {conflict}
"""

# Overwrite mode: refresh the day, but never downgrade a broker row.
PASS1_SQL = sa_text(PASS1_BASE.format(conflict="""UPDATE SET
    open          = EXCLUDED.open,
    high          = EXCLUDED.high,
    low           = EXCLUDED.low,
    close         = EXCLUDED.close,
    volume        = EXCLUDED.volume,
    is_completed  = TRUE,
    data_source   = EXCLUDED.data_source,
    is_backfilled = TRUE
WHERE candles.data_source IS DISTINCT FROM 'ANGELONE'"""))

# Hole-fill mode: only insert where NO daily row exists, so an already-good
# (e.g. exchange/official) row is never replaced.
PASS1_HOLES_SQL = sa_text(PASS1_BASE.format(conflict="NOTHING"))


def pass1(days, min_bars, dry_run, holes_only=False):
    _log("")
    mode = "fill missing only (never replaces an existing daily)" if holes_only else "overwrite"
    _log(f"=== PASS 1: aggregate our own 5m into 1D (local, no provider calls) [{mode}] ===")

    sql = PASS1_HOLES_SQL if holes_only else PASS1_SQL

    db = SessionLocal()
    wrote_total = 0
    try:
        for d in days:
            d0 = datetime.combine(d, datetime.min.time())
            d1 = d0 + timedelta(days=1)
            if dry_run:
                r = db.execute(sa_text(
                    'SELECT COUNT(DISTINCT ticker) FROM candles '
                    'WHERE timeframe = \'5m\' AND "timestamp" >= :a AND "timestamp" < :b'
                ), {"a": d0, "b": d1}).scalar()
                _log(f"  {d}  (dry-run) 5m tickers available: {r}")
                continue

            t0 = time.time()
            res = db.execute(sql, {
                "d0": d0, "d1": d1, "day": d0,
                "min_bars": min_bars, "spike": SPIKE_PCT,
            })
            db.commit()
            wrote_total += max(res.rowcount, 0)
            _log(f"  {d}  rows={res.rowcount:<6} {time.time() - t0:.1f}s")
    finally:
        db.close()

    _log(f"  pass 1 total rows written: {wrote_total}")


# --------------------------------------------------------------------------- #
# pass 2 - yfinance official daily overlay
# --------------------------------------------------------------------------- #

UPSERT_SQL = sa_text("""
INSERT INTO candles (ticker, timeframe, "timestamp", open, high, low, close,
                     volume, is_completed, data_source, is_backfilled, created_at)
VALUES (:ticker, '1D', :ts, :open, :high, :low, :close,
        :vol, TRUE, 'YFINANCE', TRUE, NOW())
ON CONFLICT (ticker, timeframe, "timestamp") DO UPDATE SET
    open          = EXCLUDED.open,
    high          = EXCLUDED.high,
    low           = EXCLUDED.low,
    close         = EXCLUDED.close,
    volume        = EXCLUDED.volume,
    is_completed  = TRUE,
    data_source   = EXCLUDED.data_source,
    is_backfilled = TRUE
WHERE candles.data_source IS DISTINCT FROM 'ANGELONE'
""")


def _universe(db):
    """Tickers worth asking yfinance about: everything with a recent daily."""
    rows = db.execute(sa_text("""
        SELECT DISTINCT ticker FROM candles
        WHERE timeframe = '1D' AND "timestamp" >= '2026-09-01'
        UNION
        SELECT ticker FROM stock_metadata
        WHERE is_active AND exchange = 'NSE' AND ticker NOT LIKE '-%'
        ORDER BY 1
    """)).fetchall()
    return [r[0] for r in rows]


def _rows_from_frame(df, ticker, keep_days):
    """Turn one ticker's daily DataFrame into validated rows."""
    out = []
    if df is None or getattr(df, "empty", True):
        return out
    for idx, row in df.iterrows():
        try:
            d = idx.date() if hasattr(idx, "date") else idx
            if isinstance(d, datetime):
                d = d.date()
            if d not in keep_days:
                continue
            o = float(row.get("Open", 0) or 0)
            h = float(row.get("High", 0) or 0)
            l = float(row.get("Low", 0) or 0)
            c = float(row.get("Close", 0) or 0)
            v = int(row.get("Volume", 0) or 0)
            # NOTE: NaN must be rejected explicitly. `NaN <= 0` is False, so a
            # plain range check lets a NaN bar through and writes a candle that
            # cannot be rendered.
            if not all(math.isfinite(x) for x in (o, h, l, c)):
                continue
            if o <= 0 or h <= 0 or l <= 0 or c <= 0:
                continue
            if h < max(o, c) or l > min(o, c):
                continue
            if h / l > 5:            # impossible for a real session
                continue
            out.append({
                "ticker": ticker,
                "ts": datetime.combine(d, datetime.min.time()),
                "open": o, "high": h, "low": l, "close": c, "vol": v,
            })
        except Exception:
            continue
    return out


def _download(symbols, start, end):
    import yfinance as yf
    return yf.download(
        " ".join(symbols),
        start=start.isoformat(),
        end=(end + timedelta(days=1)).isoformat(),
        interval="1d",
        auto_adjust=False,      # RAW prices - must match the exchange
        progress=False,
        group_by="ticker",
        threads=True,
        timeout=30,
    )


def _extract(df, tickers, keep_days):
    """{ticker: rows} from a possibly multi-ticker download frame."""
    import pandas as pd

    result = {}
    if df is None or getattr(df, "empty", True):
        return result

    if isinstance(df.columns, pd.MultiIndex):
        present = set(df.columns.get_level_values(0))
        for t in tickers:
            sym = _yticker(t)
            if sym in present:
                rows = _rows_from_frame(df[sym], t, keep_days)
                if rows:
                    result[t] = rows
    else:
        if len(tickers) == 1:
            rows = _rows_from_frame(df, tickers[0], keep_days)
            if rows:
                result[tickers[0]] = rows
    return result


def pass2(tickers, days, dry_run):
    _log("")
    _log("=== PASS 2: yfinance official daily overlay (raw / unadjusted) ===")

    keep_days = set(days)
    start, end = days[0], days[-1]

    got = {}
    missing = []

    try:
        symbols = [_yticker(t) for t in tickers]
        for i in range(0, len(tickers), YF_BATCH):
            batch = tickers[i:i + YF_BATCH]
            syms = symbols[i:i + YF_BATCH]
            t0 = time.time()
            try:
                df = _download(syms, start, end)
                got.update(_extract(df, batch, keep_days))
            except Exception as exc:
                _log(f"  batch {i // YF_BATCH + 1}: ERROR {type(exc).__name__}: {exc}")
            miss = [t for t in batch if t not in got]
            missing.extend(miss)
            _log(f"  batch {i // YF_BATCH + 1}/{(len(tickers) - 1) // YF_BATCH + 1}: "
                 f"ok={len(batch) - len(miss):<3} miss={len(miss):<3} "
                 f"{time.time() - t0:.1f}s")

        if missing:
            _log(f"  retrying {len(missing)} ticker(s) in sub-batches of {YF_SUBBATCH}")
            still = []
            for i in range(0, len(missing), YF_SUBBATCH):
                sub = missing[i:i + YF_SUBBATCH]
                try:
                    df = _download([_yticker(t) for t in sub], start, end)
                    got.update(_extract(df, sub, keep_days))
                except Exception:
                    pass
                still.extend(t for t in sub if t not in got)
            missing = still
    except ImportError:
        _log("  yfinance not installed - skipping pass 2")
        return

    rows = [r for rs in got.values() for r in rs]
    _log(f"  tickers with data: {len(got)} / {len(tickers)}   rows: {len(rows)}"
         f"   no data: {len(missing)}")

    if dry_run:
        _log("  (dry-run) nothing written")
        return

    db = SessionLocal()
    written = 0
    try:
        for i in range(0, len(rows), 2000):
            chunk = rows[i:i + 2000]
            res = db.execute(UPSERT_SQL, chunk)
            db.commit()
            written += max(res.rowcount, 0)
    finally:
        db.close()

    _log(f"  pass 2 rows written: {written}")
    if missing:
        _log(f"  no yfinance daily ({len(missing)}): {', '.join(sorted(missing)[:25])}"
             + (" ..." if len(missing) > 25 else ""))


# --------------------------------------------------------------------------- #

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--start", default="2026-09-30")
    ap.add_argument("--end", default=None,
                    help="inclusive; default = yesterday (today is left to the live server)")
    ap.add_argument("--min-bars", type=int, default=DEFAULT_MIN_BARS)
    ap.add_argument("--pass1-only", action="store_true")
    ap.add_argument("--pass2-only", action="store_true")
    ap.add_argument("--fill-holes", action="store_true",
                    help="pass 1 only inserts where no daily row exists "
                         "(fills holes without replacing good data)")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    start = date.fromisoformat(args.start)
    if args.end:
        end = date.fromisoformat(args.end)
    else:
        end = date.today() - timedelta(days=1)

    db = SessionLocal()
    try:
        holidays = _load_calendar(db)
        days = _trading_days(start, end, holidays)
    finally:
        db.close()

    _log(f"window   : {start} .. {end}  (inclusive)")
    _log(f"trading  : {len(days)} day(s)")
    _log(f"excluded : weekends + {len(holidays)} holiday date(s)")
    _log(f"skipped  : today ({date.today()}) - the live server reconciles it")

    if not days:
        _log("nothing to do")
        return

    if not args.pass2_only:
        pass1(days, args.min_bars, args.dry_run, holes_only=args.fill_holes)

    if not args.pass1_only:
        db = SessionLocal()
        try:
            tickers = _universe(db)
        finally:
            db.close()
        _log(f"universe : {len(tickers)} ticker(s)")
        pass2(tickers, days, args.dry_run)

    _log("")
    _log("DONE")


if __name__ == "__main__":
    main()
