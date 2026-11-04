"""Repair 5-minute candles missing at (or around) 10:00 IST.

WHY THIS EXISTS
---------------
`intraday_prefill.cleanup_phantom_slot_candles()` was supposed to delete bars at
15:30 IST, but it added `INTERVAL '5 hours 30 minutes'` to a column that already
stores IST-naive timestamps. The net effect was that it deleted **10:00 IST** --
a legitimate bar -- for every ticker, on every service start. Measured on
production 2026-11-04:

    bars at 09:55 / 10:00 / 10:05 per day
      2026-11-04   409 /   5 /  403
      2026-11-03   738 /   0 /  743
      2026-11-02  1042 /   0 / 1031
      2026-10-30  1111 /   0 / 1126

The deletion itself is fixed, but the bars already destroyed have to be fetched
again. A missing 5m bar is not cosmetic: 15m/30m/1h are resampled from 5m, so the
hole corrupts the bucket that spans 10:00-10:15 (its Open/High/Low all shift).

WHAT IT DOES
------------
1. Finds (ticker, date) pairs in the last N trading days where the 09:55 and
   10:05 bars exist but the 10:00 bar does not -- i.e. a hole, not an illiquid
   day.
2. Downloads 5m once per ticker from Yahoo (batched per ticker, so ~2,500
   tickers rather than ~14,000 requests) and avoids the AngelOne historical
   quota entirely -- that quota is shared with the live backfill queue and is
   already saturated.
3. Inserts ONLY bars that are genuinely absent, with
   `ON CONFLICT ON CONSTRAINT uix_candle_key DO NOTHING`, so no existing candle
   (live-tick or otherwise) is ever overwritten.
4. Rejects a bar whose price level disagrees with our own neighbouring bars, so
   a mis-mapped Yahoo symbol cannot stamp another instrument's prices into the
   table (the failure mode that produced MIDCAP's 24 % candles).

Safety: read-mostly, idempotent, resumable (re-running skips what is now
present), and it never updates or deletes anything.

USAGE
-----
    python repair_missing_1000_bars.py --dry-run --limit 20
    python repair_missing_1000_bars.py --days 10 --workers 4
"""
from __future__ import annotations

import argparse
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
from typing import Dict, List, Optional, Set, Tuple

from sqlalchemy import text

import database
from aggregator import snap_to_nse_session

# data_source is varchar(10) -- keep this <= 10 chars.
DATA_SOURCE = "YF_REPAIR"
TIMEFRAME = "5m"
TARGET_SLOT = (10, 0)          # the slot that was deleted
NEIGHBOURS = ((9, 55), (10, 5))
MAX_LEVEL_DEVIATION = 0.10     # reject a bar >10 % away from our own neighbour

# Index symbols need Yahoo's caret codes; anything not listed is treated as an
# ordinary NSE equity (`<ticker>.NS`). Indices only matter here because they also
# carried the 10:00 hole.
INDEX_SYMBOLS = {
    "NIFTY": "^NSEI",
    "NIFTY50": "^NSEI",
    "BANKNIFTY": "^NSEBANK",
    "FINNIFTY": "^CNXFIN",
    "MIDCAP": "^NSEMDCP50",
    "SMALLCAP": "^CNXSC",
    "SENSEX": "^BSESN",
}

_print_lock = threading.Lock()


def _log(msg: str) -> None:
    with _print_lock:
        print(msg, flush=True)


def _yf_symbol(ticker: str) -> str:
    t = (ticker or "").strip().upper()
    if t in INDEX_SYMBOLS:
        return INDEX_SYMBOLS[t]
    if t.startswith("^"):
        return t
    return f"{t}.NS"


def find_holes(days: int) -> Dict[str, Set[str]]:
    """{(ticker): {YYYY-MM-DD, ...}} where 09:55 and 10:05 exist but 10:00 does not."""
    cutoff = (datetime.now() - timedelta(days=days + 6)).date()
    sql = text(
        """
        SELECT c.ticker, c.timestamp::date AS d
          FROM candles c
         WHERE c.timeframe = :tf
           AND c.timestamp >= :cutoff
           AND c.timestamp::time IN ('09:55:00', '10:05:00')
         GROUP BY 1, 2
        HAVING COUNT(*) = 2
        """
    )
    holes: Dict[str, Set[str]] = {}
    with database.SessionLocal() as db:
        rows = db.execute(sql, {"tf": TIMEFRAME, "cutoff": cutoff}).fetchall()
        if not rows:
            return holes
        # Drop the pairs that DO have the 10:00 bar (one indexed probe each).
        check = text(
            "SELECT 1 FROM candles WHERE ticker = :t AND timeframe = :tf "
            "  AND timestamp = :ts LIMIT 1"
        )
        for ticker, day in rows:
            slot = datetime(day.year, day.month, day.day, *TARGET_SLOT)
            if db.execute(check, {"t": ticker, "tf": TIMEFRAME, "ts": slot}).fetchone():
                continue
            holes.setdefault(ticker, set()).add(day.isoformat())
    return holes


def _fetch_bars(ticker: str) -> Dict[datetime, dict]:
    """{ist_naive_dt: bar} for one ticker, snapped to NSE session buckets."""
    from yfinance_downloader import yf_downloader

    symbol = _yf_symbol(ticker)
    # 5m history on Yahoo is capped at 60 days; one month is plenty here.
    df, error = yf_downloader.download_single(
        symbol, period="1mo", interval="5m", timeout=20
    )
    if error or df is None or getattr(df, "empty", True):
        if error:
            _log(f"  [skip] {ticker}: {error}")
        return {}
    if getattr(df.columns, "nlevels", 1) > 1:
        # single-symbol download can still come back with a MultiIndex
        df.columns = df.columns.get_level_values(0)

    bars: Dict[datetime, dict] = {}
    for row in df.itertuples():
        try:
            idx = row.Index
            if idx is None:
                continue
            epoch = int(idx.timestamp())
            snapped = snap_to_nse_session(epoch, 5)
            # snapped is an epoch for an IST-naive wall-clock slot
            dt = datetime.utcfromtimestamp(snapped) + timedelta(hours=5, minutes=30)
            o = float(row.Open)
            h = float(row.High)
            l = float(row.Low)
            c = float(row.Close)
        except Exception:
            continue
        if not all(v == v for v in (o, h, l, c)):  # NaN check
            continue
        if min(o, h, l, c) <= 0 or h < max(o, c) or l > min(o, c):
            continue
        vol = getattr(row, "Volume", 0) or 0
        bars[dt] = {"open": o, "high": h, "low": l, "close": c, "volume": int(vol)}
    return bars


def _existing(db, ticker: str, days: List[str]) -> Dict[datetime, float]:
    """{timestamp: close} already stored for this ticker on those dates."""
    if not days:
        return {}
    rows = db.execute(
        text(
            "SELECT timestamp, close FROM candles "
            " WHERE ticker = :t AND timeframe = :tf "
            "   AND timestamp::date = ANY(:days)"
        ),
        {"t": ticker, "tf": TIMEFRAME, "days": [datetime.fromisoformat(d).date() for d in days]},
    ).fetchall()
    return {r[0]: float(r[1]) for r in rows}


def repair_ticker(ticker: str, days: Set[str], dry_run: bool
                  ) -> Tuple[int, int, str]:
    """Returns (inserted, considered, note)."""
    bars = _fetch_bars(ticker)
    if not bars:
        return 0, 0, "no data"

    with database.SessionLocal() as db:
        stored = _existing(db, ticker, sorted(days))
        if not stored:
            return 0, 0, "no stored rows"

        # Level guard: our own neighbouring closes are the reference. A legit
        # 10:00 bar sits within a few percent of the 09:55 close and 10:05 open.
        refs: List[float] = []
        for close_px in stored.values():
            if close_px and close_px > 0:
                refs.append(close_px)
        ref = sorted(refs)[len(refs) // 2] if refs else 0.0

        to_insert = []
        considered = 0
        for day_iso in sorted(days):
            day = datetime.fromisoformat(day_iso).date()
            for dt, bar in bars.items():
                if dt.date() != day:
                    continue
                considered += 1
                if dt in stored:
                    continue  # never overwrite what we already have
                if ref > 0 and not (0.90 <= (bar["close"] / ref) <= 1.10):
                    continue  # wrong instrument / bad print
                to_insert.append((ticker, TIMEFRAME, dt, bar))
                stored[dt] = bar["close"]

    if not to_insert:
        return 0, considered, "nothing missing"
    if dry_run:
        return len(to_insert), considered, "dry-run"

    inserted = 0
    with database.SessionLocal() as db:
        stmt = text(
            """
            INSERT INTO candles
                (ticker, timeframe, timestamp, open, high, low, close,
                 volume, is_completed, data_source, is_backfilled)
            VALUES (:t, :tf, :ts, :o, :h, :l, :c, :v, true, :src, true)
            ON CONFLICT ON CONSTRAINT uix_candle_key DO NOTHING
            """
        )
        for t, tf, ts, bar in to_insert:
            res = db.execute(stmt, {
                "t": t, "tf": tf, "ts": ts,
                "o": bar["open"], "h": bar["high"], "l": bar["low"], "c": bar["close"],
                "v": bar["volume"], "src": DATA_SOURCE,
            })
            inserted += res.rowcount or 0
        db.commit()
    return inserted, considered, "ok"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=10,
                    help="repair holes in the last N days (default 10)")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--limit", type=int, default=0, help="only the first N tickers")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    t0 = time.time()
    _log(f"[Repair10] scanning the last {args.days} days for 10:00 holes ...")
    holes = find_holes(args.days)
    if not holes:
        _log("[Repair10] no holes found -- nothing to do.")
        return 0

    tickers = sorted(holes, key=lambda t: (-len(holes[t]), t))
    if args.limit:
        tickers = tickers[: args.limit]
    total_slots = sum(len(holes[t]) for t in tickers)
    _log(f"[Repair10] {len(tickers)} ticker(s), {total_slots} hole(s)"
         f"{' (dry-run)' if args.dry_run else ''}")

    done = inserted_total = 0
    failures: List[str] = []
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futures = {pool.submit(repair_ticker, t, holes[t], args.dry_run): t for t in tickers}
        for fut in as_completed(futures):
            ticker = futures[fut]
            done += 1
            try:
                inserted, considered, note = fut.result()
            except Exception as exc:  # never let one ticker kill the run
                failures.append(f"{ticker}: {exc}")
                continue
            inserted_total += inserted
            if inserted or note not in ("ok", "dry-run", "nothing missing"):
                _log(f"  [{done}/{len(tickers)}] {ticker}: +{inserted} bar(s) ({note})")
            elif done % 100 == 0:
                _log(f"  [{done}/{len(tickers)}] progress -- {inserted_total} bar(s) inserted")

    _log(f"[Repair10] DONE in {time.time() - t0:.0f}s -- "
         f"{inserted_total} bar(s) inserted, {len(failures)} failure(s)")
    for f in failures[:10]:
        _log(f"  failure: {f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
