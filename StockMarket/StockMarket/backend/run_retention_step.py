"""Run ONE retention rule through the real production code path.

run_cycle() executes every rule in the policy at once. This runs a single
source->target step so each tier can be verified before the next is touched.

Usage:
    python run_retention_step.py --from 5m --to 15m
    python run_retention_step.py --from 5m --to 15m --dry-run
"""

import argparse
import sys

from config import load_retention_policy
from aggregator import ist_now_naive
from resampler import CandleResampler
from retention_service import RetentionService, RetentionRule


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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--from", dest="src", required=True)
    ap.add_argument("--to", dest="tgt", required=True)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    from database import SessionLocal

    load_holidays_like_the_server()
    now = ist_now_naive()
    svc = RetentionService(db_session_factory=SessionLocal, resample_svc=CandleResampler)

    rules = load_rules()
    match = [r for r in rules if r.source_tf == args.src and r.target_tf == args.tgt]
    if not match:
        print(f"ERROR: no policy rule {args.src} -> {args.tgt}")
        return 2
    rule = match[0]

    cutoff = svc._compute_cutoff(rule, now)
    print(f"[RunRetention] {rule.source_tf} -> {rule.target_tf}")
    print(f"[RunRetention] now={now:%Y-%m-%d %H:%M} IST  cutoff={cutoff:%Y-%m-%d %H:%M}")
    print(f"[RunRetention] batch_size={rule.batch_size}")

    if args.dry_run:
        print("[RunRetention] dry-run requested - nothing executed")
        return 0

    rows = svc._downgrade(rule, cutoff)
    print(f"[RunRetention] DONE - {rows} source rows converted/deleted")
    return 0


if __name__ == "__main__":
    sys.exit(main())
