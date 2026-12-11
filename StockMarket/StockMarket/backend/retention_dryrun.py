"""Retention DRY RUN - strictly read-only. Deletes nothing, writes nothing.

Computes exactly what RetentionService would do for each policy rule, so the
consequences can be reviewed before the real engine is allowed to delete.

Mirrors the real engine's decision points:
  * only source rows with is_completed = true are considered
  * target buckets are session-anchored at 09:15 (same as _target_bucket_tail)
  * ON CONFLICT DO NOTHING -> an already-existing target row is compared by
    volume (the B-1 partial-target guard); a mismatch means the engine would
    RAISE for that ticker and preserve its source rows
  * a ticker is "at risk" if ANY of its buckets mismatches

Usage:
    python retention_dryrun.py                # intraday chain only
    python retention_dryrun.py --all          # include 1D->1W / 1W->1M counts
"""

import argparse
from datetime import datetime, timedelta

from sqlalchemy import text

from database import SessionLocal
from config import load_retention_policy
from aggregator import ist_now_naive
from retention_service import RetentionService, RetentionRule

INTRADAY_MIN = {"5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240}


def load_holidays_like_the_server():
    """The running server loads the holidays table into nse_calendar at startup. Without it every weekday counts as a
    session, so '60 sessions' reaches only ~57 real ones and the cutoff lands 5 real sessions too late (deleting
    sessions that must stay). Load the same table so this script computes the SAME cutoff as the server."""
    from sqlalchemy import text as _t
    from exchange_calendar import nse_calendar
    from database import SessionLocal as _S
    with _S() as _db:
        nse_calendar.load_holidays({r[0] for r in _db.execute(_t("SELECT date FROM holidays")).fetchall()})


def load_rules():
    cfg = load_retention_policy()
    return [
        RetentionRule(
            source_tf=e["source_tf"],
            target_tf=e["target_tf"],
            after_days=e.get("after_days", 0),
            after_trading_sessions=e.get("after_trading_sessions"),
            batch_size=e.get("batch_size", 200),
            volume_tolerance=float(e.get("volume_tolerance", 0.0)),
            keep_higher_existing=bool(e.get("keep_higher_existing", False)),
            keep_existing=bool(e.get("keep_existing", False)),
            rebuild_lower_if_complete=bool(e.get("rebuild_lower_if_complete", False)),
        )
        for e in cfg.get("retention_policy", [])
    ]


def bucket_expr(tf_min: int) -> str:
    """Session-anchored bucket start (09:15 base), identical to the engine."""
    return (
        "((\"timestamp\"::date + TIME '09:15') + "
        "(floor(extract(epoch from (\"timestamp\" - (\"timestamp\"::date + TIME '09:15')))"
        f" / 60.0 / {tf_min}) * {tf_min} * INTERVAL '1 minute'))"
    )


def dry_intraday(db, rule, cutoff):
    src, tgt = rule.source_tf, rule.target_tf
    src_min, tgt_min = INTRADAY_MIN[src], INTRADAY_MIN[tgt]
    ratio = max(1, tgt_min // src_min)

    src_rows = db.execute(
        text(
            'SELECT count(*) FROM candles WHERE timeframe=:src '
            'AND "timestamp" < :cutoff AND is_completed'
        ),
        {"src": src, "cutoff": cutoff},
    ).scalar() or 0
    if src_rows == 0:
        return None

    sql = f"""
    WITH src AS (
        SELECT ticker, volume, {bucket_expr(tgt_min)} AS bucket
        FROM candles
        WHERE timeframe = :src AND "timestamp" < :cutoff AND is_completed
    ),
    g AS (
        SELECT ticker, bucket, sum(volume) AS v, count(*) AS n
        FROM src GROUP BY 1, 2
    )
    SELECT
        count(*)                                                        AS buckets,
        count(*) FILTER (WHERE t.id IS NULL)                            AS would_insert,
        count(*) FILTER (WHERE t.id IS NOT NULL AND t.volume =  g.v)    AS ok_skip,
        count(*) FILTER (WHERE t.id IS NOT NULL AND t.volume <> g.v
                          AND abs(t.volume - g.v) <= :tol * greatest(t.volume, g.v)) AS within_tol,
        count(*) FILTER (WHERE t.id IS NOT NULL AND t.volume <> g.v
                          AND abs(t.volume - g.v) >  :tol * greatest(t.volume, g.v)
                          AND NOT (:keephigh AND t.volume > g.v)) AS bad,
        count(DISTINCT g.ticker) FILTER (
            WHERE t.id IS NOT NULL AND t.volume <> g.v
              AND abs(t.volume - g.v) > :tol * greatest(t.volume, g.v)
              AND NOT (:keephigh AND t.volume > g.v))  AS bad_tickers,
        count(*) FILTER (WHERE g.n < {ratio})                           AS short_buckets
    FROM g
    LEFT JOIN candles t
      ON t.ticker = g.ticker AND t.timeframe = :tgt AND t."timestamp" = g.bucket
    """
    tol = float(getattr(rule, "volume_tolerance", 0.0) or 0.0)
    keephigh = bool(getattr(rule, "keep_higher_existing", False))
    r = db.execute(text(sql), {"src": src, "tgt": tgt, "cutoff": cutoff, "tol": tol, "keephigh": keephigh}).one()
    return {
        "src_rows": src_rows,
        "buckets": r[0],
        "would_insert": r[1],
        "ok_skip": r[2],
        "within_tol": r[3],
        "bad": r[4],
        "bad_tickers": r[5],
        "short_buckets": r[6],
        "ratio": ratio,
    }


def dry_calendar(db, rule, cutoff):
    """1D->1W / 1W->1M : count source rows and existing targets in range only."""
    src, tgt = rule.source_tf, rule.target_tf
    src_rows = db.execute(
        text(
            'SELECT count(*) FROM candles WHERE timeframe=:src '
            'AND "timestamp" < :cutoff AND is_completed'
        ),
        {"src": src, "cutoff": cutoff},
    ).scalar() or 0
    return {"src_rows": src_rows} if src_rows else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--all", action="store_true", help="also report calendar rules")
    args = ap.parse_args()

    load_holidays_like_the_server()
    now = ist_now_naive()
    svc = RetentionService(lambda: None, None)
    rules = load_rules()

    print("=" * 78)
    print(f"RETENTION DRY RUN   (read-only)   now = {now:%Y-%m-%d %H:%M} IST")
    print("=" * 78)

    print("\nLoaded policy (this is what the engine will actually use):")
    for r in rules:
        unit = (f"{r.after_trading_sessions} sessions"
                if r.after_trading_sessions else f"{r.after_days} days")
        print(f"  {r.source_tf:>3} -> {r.target_tf:<3}   after {unit}")

    # Same execution order as run_cycle(): top tier first.
    for rule in reversed(rules):
        cutoff = svc._compute_cutoff(rule, now)
        live_start = now.replace(hour=9, minute=15, second=0, microsecond=0)
        label = f"{rule.source_tf} -> {rule.target_tf}"

        print("\n" + "-" * 78)
        print(f"{label}    cutoff = {cutoff:%Y-%m-%d %H:%M}")

        if cutoff >= live_start:
            print("  SKIP: cutoff is inside today's live window")
            continue

        try:
            if rule.source_tf in INTRADAY_MIN and rule.target_tf in INTRADAY_MIN:
                d = dry_intraday(db_session, rule, cutoff)
            else:
                d = dry_calendar(db_session, rule, cutoff)
        except Exception as e:
            # A failed statement poisons the transaction; without this rollback
            # every later rule would die with InFailedSqlTransaction.
            db_session.rollback()
            print(f"  ERROR: {type(e).__name__}: {str(e).splitlines()[0]}")
            continue

        if not d:
            print("  nothing older than the cutoff -> engine reports SKIPPED")
            continue

        if "buckets" in d:
            print(f"  source rows eligible to compress : {d['src_rows']:>12,}")
            print(f"  target buckets                   : {d['buckets']:>12,}")
            print(f"    -> would INSERT (new)          : {d['would_insert']:>12,}")
            print(f"    -> existing, volume OK (skip)  : {d['ok_skip']:>12,}")
            tol = float(getattr(rule, "volume_tolerance", 0.0) or 0.0)
            if tol > 0:
                print(f"    -> existing, within {tol:.0%} (keep)   : {d['within_tol']:>12,}")
                print(f"    -> existing, OUTSIDE {tol:.0%}         : {d['bad']:>12,}"
                      f"   ({d['bad_tickers']} tickers keep those buckets' source rows for manual review; the rest is converted)")
            else:
                print(f"    -> existing, volume MISMATCH   : {d['bad']:>12,}"
                      f"   ({d['bad_tickers']} tickers would FAIL and keep their source)")
            pct = 100.0 * d["short_buckets"] / max(1, d["buckets"])
            print(f"  buckets built from < {d['ratio']} source bars : "
                  f"{d['short_buckets']:>12,}  ({pct:.1f}%)")
            est = (d["would_insert"] + d["ok_skip"])
            print(f"  ESTIMATE if it all succeeds: {d['src_rows']:,} source rows "
                  f"deleted, {est:,} target rows present")
        else:
            print(f"  source rows older than cutoff    : {d['src_rows']:>12,}")

    print("\n" + "=" * 78)
    print("DRY RUN ONLY - nothing was written or deleted.")
    print("=" * 78)


if __name__ == "__main__":
    db_session = SessionLocal()
    try:
        # Read-only analysis over millions of rows; the app's 30 s limit is too
        # tight for a full-tier GROUP BY. Session-local, affects nothing else.
        db_session.execute(text("SET statement_timeout = '1800s'"))
        main()
    finally:
        db_session.close()
