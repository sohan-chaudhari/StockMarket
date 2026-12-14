"""Remove NIFTY/BANKNIFTY 5m bars in the options DB that the workspace DB already has.

With INDEX_CANDLES_SOURCE=workspace the engine reads every index bar from the
oldest bar `workspace.candles` holds onwards from workspace
(DatabaseManager.get_optimized_ohlc), so the same bars in
`intraday_candles_5m` (ticker_id 1 = NIFTY, 2 = BANKNIFTY) are never read.
Bars OLDER than workspace's first bar are kept: Global SMC's 5-year look-back
needs them. A bar is deleted only if workspace has a bar at the same IST time
(bars workspace lacks are kept).

    python scripts/dedupe_index_candles.py            # dry run: counts only
    python scripts/dedupe_index_candles.py --apply    # backup CSV, then delete

--apply first writes every row it will delete to
db_backups/options_intraday_candles_5m_dedupe_<date>.csv, then deletes them in
one transaction (all or nothing).

Connections: options DB through the engine's own pool (its .env), workspace
read-only through PgBouncer with ~/.pgpass (user options_reader).
"""
from __future__ import annotations

import csv
import os
import subprocess
import sys
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv  # noqa: E402

load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"))

NAMES = {1: "NIFTY", 2: "BANKNIFTY"}
PSQL = "/usr/lib/postgresql/18/bin/psql"
WORKSPACE = "host=db-laptop port=5432 dbname=workspace user=options_reader connect_timeout=8"
BACKUP_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "db_backups")


def workspace_bars() -> dict:
    """{ticker: set of 'YYYY-MM-DD HH:MI'} of workspace 5m bars, and the first bar per ticker."""
    q = ("SET default_transaction_read_only=on; SELECT ticker, to_char(timestamp,'YYYY-MM-DD HH24:MI') "
         "FROM candles WHERE ticker IN ('NIFTY','BANKNIFTY') AND timeframe='5m'")
    out = subprocess.run([PSQL, WORKSPACE, "-X", "-A", "-t", "-F", "|", "-c", q],
                         capture_output=True, text=True, check=True).stdout
    bars: dict = {"NIFTY": set(), "BANKNIFTY": set()}
    for line in out.splitlines():
        p = line.split("|")
        if len(p) == 2 and p[0] in bars:
            bars[p[0]].add(p[1])
    return bars


def main(argv) -> int:
    apply = "--apply" in argv
    from src.database.db_manager import get_db_manager

    ws = workspace_bars()
    first = {t: min(v) for t, v in ws.items() if v}
    if len(first) != 2:
        print("workspace has no bars for one of the indices; nothing deleted.")
        return 1
    with get_db_manager().get_connection() as conn:
        cur = conn.cursor()
        doomed = []
        kept_missing = 0
        for tid, name in NAMES.items():
            cur.execute(
                "SELECT time, to_char(time AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD HH24:MI'), open, high, low, close, volume "
                "FROM intraday_candles_5m WHERE ticker_id=%s AND time >= (%s::timestamp AT TIME ZONE 'Asia/Kolkata') ORDER BY time",
                (tid, first[name]))
            for t, ist, o, h, l, c, v in cur.fetchall():
                if ist in ws[name]:
                    doomed.append((tid, t, o, h, l, c, v))
                else:
                    kept_missing += 1
            print(f"{name}: workspace starts {first[name]}; duplicates to remove so far: "
                  f"{sum(1 for d in doomed if d[0] == tid)}")
        print(f"Bars kept because workspace lacks them: {kept_missing}")
        print(f"Total to remove: {len(doomed)} (older history before workspace's first bar is kept)")
        if not apply:
            conn.rollback()
            print("DRY RUN: nothing changed. Re-run with --apply to back up and delete.")
            return 0
        os.makedirs(BACKUP_DIR, exist_ok=True)
        path = os.path.join(BACKUP_DIR, f"options_intraday_candles_5m_dedupe_{date.today().isoformat()}.csv")
        with open(path, "w", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(["ticker_id", "time", "open", "high", "low", "close", "volume"])
            for row in doomed:
                w.writerow([row[0], row[1].isoformat(), *row[2:]])
        print(f"Backup written: {path} ({len(doomed)} rows)")
        n = 0
        for tid, t, *_ in doomed:
            cur.execute("DELETE FROM intraday_candles_5m WHERE ticker_id=%s AND time=%s", (tid, t))
            n += cur.rowcount
        if n != len(doomed):
            conn.rollback()
            print(f"Expected {len(doomed)} deletions, got {n}: rolled back, nothing changed.")
            return 1
        conn.commit()
        print(f"APPLIED: deleted {n} duplicate bars.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
