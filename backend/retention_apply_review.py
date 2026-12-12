"""Resolve the 5m -> 15m buckets the retention step left "for manual review" (existing 15m candle outside the 2% tolerance).

Each leftover bucket is rebuilt from its remaining 5m rows and compared with the existing 15m candle, then sorted:

  A  fewer than 3 five-minute bars in the bucket          -> KEEP the existing 15m, delete the bucket's 5m rows
  B  opening 09:15 bucket, existing volume HIGHER          -> KEEP existing (pre-open auction is in the broker candle)
  C  closing 15:15 bucket, existing volume HIGHER          -> KEEP existing (closing auction)
  D  any other bucket, existing volume HIGHER              -> KEEP existing (it holds more trades)
  E  existing volume LOWER than the 5m sum
       written by an earlier retention run (RETENTION)     -> REBUILD the 15m from the 5m rows (a partial candle our own job wrote)
       broker / backfill sourced (ANGELONE, BACKFILL)      -> LEAVE ALONE (5m rows stay; needs a decision)

Only rows OLDER than the 60-session cutoff are ever touched (same holiday-aware cutoff as the server). Dry-run by default.

    python retention_apply_review.py            # report only
    python retention_apply_review.py --apply    # rebuild / delete, one ticker per transaction
"""
import argparse
import collections
import datetime as dt

from sqlalchemy import text

from aggregator import ist_now_naive
from database import SessionLocal
from exchange_calendar import nse_calendar
from resampler import CandleResampler
from retention_service import RetentionService

TF_MIN = 15


def bucket_of(ts):
    m = ts.hour * 60 + ts.minute - 555
    return ts.replace(hour=9, minute=15, second=0, microsecond=0) + dt.timedelta(minutes=(m // TF_MIN) * TF_MIN)


def classify(n5, bucket_ts, existing_vol, expected_vol, existing_src):
    higher = (expected_vol == 0 and existing_vol > 0) or (expected_vol > 0 and existing_vol > expected_vol)
    if n5 < 3:
        return "A", "keep"
    if higher:
        slot = bucket_ts.strftime("%H:%M")
        return ("B" if slot == "09:15" else "C" if slot == "15:15" else "D"), "keep"
    if existing_src == "RETENTION":
        return "E-retention", "rebuild"
    return "E-" + (existing_src or "other").lower(), "leave"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()

    with SessionLocal() as db:
        nse_calendar.load_holidays({r[0] for r in db.execute(text("SELECT date FROM holidays")).fetchall()})
    cutoff = RetentionService._session_cutoff(60, ist_now_naive())
    print(f"cutoff (60 real sessions) = {cutoff:%Y-%m-%d}   mode = {'APPLY' if args.apply else 'dry-run'}")

    totals = collections.Counter()
    rows_deleted = 0
    with SessionLocal() as db:
        tickers = [r[0] for r in db.execute(text(
            "SELECT DISTINCT ticker FROM candles WHERE timeframe='5m' AND timestamp < :c AND is_completed ORDER BY ticker"),
            {"c": cutoff}).fetchall()]
        print(f"{len(tickers)} ticker(s) with 5m rows older than the cutoff")
        for tk in tickers:
            src = db.execute(text(
                "SELECT id, timestamp, open, high, low, close, volume FROM candles "
                "WHERE ticker=:t AND timeframe='5m' AND timestamp < :c AND is_completed ORDER BY timestamp"),
                {"t": tk, "c": cutoff}).fetchall()
            buckets = collections.OrderedDict()
            for r in src:
                buckets.setdefault(bucket_of(r[1]), []).append(r)
            actions = []   # (bucket, rows, action, newcandle)
            for b, rows in buckets.items():
                ex = db.execute(text(
                    "SELECT volume, data_source FROM candles WHERE ticker=:t AND timeframe='15m' AND timestamp=:b"),
                    {"t": tk, "b": b}).fetchone()
                if ex is None:
                    totals["no-existing-target (skipped, engine handles)"] += 1
                    continue
                dicts = [{"timestamp": r[1], "open": r[2], "high": r[3], "low": r[4], "close": r[5], "volume": r[6]} for r in rows]
                built = CandleResampler.resample_5m_to(dicts, "15m")
                if len(built) != 1:
                    totals["unexpected-resample (skipped)"] += 1
                    continue
                nb = built[0]
                cls, act = classify(len(rows), b, int(ex[0] or 0), int(nb["volume"]), ex[1])
                totals[cls + " -> " + act] += 1
                actions.append((b, rows, act, nb, cls))
            if not args.apply:
                continue
            try:
                for b, rows, act, nb, cls in actions:
                    if act == "leave":
                        continue
                    if act == "rebuild":
                        db.execute(text(
                            "UPDATE candles SET open=:o, high=:h, low=:l, close=:c, volume=:v, is_completed=TRUE, data_source='RETENTION' "
                            "WHERE ticker=:t AND timeframe='15m' AND timestamp=:b"),
                            {"o": nb["open"], "h": nb["high"], "l": nb["low"], "c": nb["close"], "v": int(nb["volume"]), "t": tk, "b": b})
                    ids = [r[0] for r in rows]
                    db.execute(text("DELETE FROM candles WHERE id = ANY(:ids) AND timeframe='5m' AND timestamp < :c"), {"ids": ids, "c": cutoff})
                    rows_deleted += len(ids)
                db.commit()
            except Exception as e:
                db.rollback()
                print(f"  {tk}: FAILED, rolled back ({e})")
                totals["ticker rolled back"] += 1

    print("\nbuckets by class -> action:")
    for k in sorted(totals):
        print(f"  {k:<48} {totals[k]:>6}")
    if args.apply:
        print(f"\n5m rows deleted: {rows_deleted}")
    else:
        print("\ndry-run: nothing written")


if __name__ == "__main__":
    main()
