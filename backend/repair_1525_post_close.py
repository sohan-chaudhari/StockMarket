"""Repair 15:25 5m bars widened by a post-close quote (official closing value).

Before the aggregator fix of 2026-12-14, a tick stamped after 15:30 (the
official close, not a trade) was folded into the 15:25 bar, and the candle
upsert keeps the GREATER high / LESSER low, so no backfill could undo it.
Example 2026-12-14: NIFTY 15:25 high 25,931.50 vs AngelOne's real 25,887.70.

For each ticker this fetches AngelOne's own 5m bar for 15:25 and, only where
the stored high is ABOVE the real high (or the stored low BELOW the real low),
sets high/low to the real values. Open/close/volume are never touched.

    python repair_1525_post_close.py 2026-12-14 NIFTY BANKNIFTY          # dry run
    python repair_1525_post_close.py 2026-12-14 NIFTY BANKNIFTY --apply  # write

--apply writes the old values to repair_1525_backup_<date>.json first and
updates inside one transaction, guarded on the exact old values.
"""
from __future__ import annotations

import json
import sys
from datetime import datetime

from dotenv import load_dotenv

load_dotenv(".env")


def main(argv: list[str]) -> int:
    apply = "--apply" in argv
    args = [a for a in argv if a != "--apply"]
    if len(args) < 2:
        print(__doc__)
        return 2
    day = datetime.strptime(args[0], "%Y-%m-%d")
    tickers = [t.upper() for t in args[1:]]

    from sqlalchemy import text
    import database
    from historical_service import historical_service as hs

    if not hs.login():
        print("AngelOne login failed; nothing changed.")
        return 1
    bar_ts = day.replace(hour=15, minute=25)
    plan = []
    with database.engine.connect() as conn:
        for t in tickers:
            real = [r for r in hs.get_historical_candles(
                        t, "FIVE_MINUTE", day.replace(hour=15, minute=20), day.replace(hour=15, minute=30)) or []
                    if r["timestamp"].replace(tzinfo=None) == bar_ts]
            row = conn.execute(text(
                "SELECT id, high, low FROM candles WHERE ticker=:t AND timeframe='5m' AND timestamp=:ts"),
                {"t": t, "ts": bar_ts}).fetchone()
            if not real or row is None:
                print(f"{t}: no {'AngelOne' if not real else 'stored'} 15:25 bar - skipped")
                continue
            r = real[0]
            # Only a real widening counts; float noise (64183.699 vs 64183.7) is not one.
            new_high = float(r["high"]) if float(row.high) > float(r["high"]) + 0.01 else float(row.high)
            new_low = float(r["low"]) if float(row.low) < float(r["low"]) - 0.01 else float(row.low)
            if new_high == float(row.high) and new_low == float(row.low):
                print(f"{t}: stored high/low already within the real bar - nothing to do")
                continue
            print(f"{t}: high {row.high} -> {new_high}   low {row.low} -> {new_low}   (AngelOne {r['high']}/{r['low']})")
            plan.append({"ticker": t, "id": row.id, "old_high": float(row.high), "old_low": float(row.low),
                         "new_high": new_high, "new_low": new_low})

    if not plan:
        print("Nothing to repair.")
        return 0
    if not apply:
        print(f"\nDRY RUN: {len(plan)} row(s) would change. Re-run with --apply to write.")
        return 0

    backup = f"repair_1525_backup_{args[0]}.json"
    with open(backup, "w") as fh:
        json.dump(plan, fh, indent=2)
    with database.engine.begin() as conn:      # one transaction: all rows or none
        for p in plan:
            n = conn.execute(text(
                "UPDATE candles SET high=:nh, low=:nl WHERE id=:id AND high=:oh AND low=:ol"),
                {"nh": p["new_high"], "nl": p["new_low"], "id": p["id"],
                 "oh": p["old_high"], "ol": p["old_low"]}).rowcount
            if n != 1:
                raise RuntimeError(f"{p['ticker']}: row changed meanwhile ({n} rows matched) - rolled back")
    print(f"APPLIED: {len(plan)} row(s). Old values saved in {backup}.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
