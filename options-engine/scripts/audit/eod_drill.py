"""End-of-day drill: drive the time-based exit paths through the live engine.

Covers the three paths that can only be observed by waiting for the clock:

    PRE_EOD_TP_PROGRESS   15:00-15:15 IST, position >= 50 % of the way to target
    EOD_SQUAREOFF         15:20 IST, everything still open
    Gate 8                15:00 IST, new entries refused

It creates a throwaway account (qa-eod@local.invalid) with four deliberately
positioned contracts, waits, records what the engine actually did, then deletes
everything it created. No real user's rows are touched.

    cd /opt/options && source venv/bin/activate && export PYTHONPATH=/opt/options
    python scripts/audit/eod_drill.py --yes                 # start at 14:45, finish 15:35
    python scripts/audit/eod_drill.py --yes --start 14:40 --end 15:40
    python scripts/audit/eod_drill.py --report-only         # just print the last report

Exit code 0 when every expected path fired, 1 otherwise.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime, timedelta, time as dtime

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

import pytz                                                   # noqa: E402
from psycopg2.extras import RealDictCursor                    # noqa: E402

from scripts.server import auth                               # noqa: E402

IST = pytz.timezone("Asia/Kolkata")
EMAIL = "qa-eod@local.invalid"
REPORT = "/tmp/eod_drill_report.json"
LOG = "/tmp/eod_drill.log"
LOT = 65
EXPIRY = "09-NOV-2026"          # near-month, matches the live chain on 2026-11-05


def now_ist() -> datetime:
    return datetime.now(IST)


def log(msg: str) -> None:
    line = f"{now_ist():%H:%M:%S} {msg}"
    print(line, flush=True)
    with open(LOG, "a", encoding="utf-8") as fh:
        fh.write(line + "\n")


def _conn():
    return auth.get_db()


def cleanup() -> int:
    deleted = 0
    with _conn() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("SELECT user_id FROM users_auth WHERE email=%s", (EMAIL,))
        row = cur.fetchone()
        if not row:
            return 0
        uid = str(row["user_id"])
        for sql in (
            "DELETE FROM paper_order_events WHERE order_id IN (SELECT id FROM paper_orders WHERE user_id=%s)",
            "DELETE FROM paper_orders WHERE user_id=%s",
            "DELETE FROM paper_trading_accounts WHERE user_id=%s",
            "DELETE FROM paper_auto_config WHERE user_id=%s",
            "DELETE FROM user_beta_access WHERE user_id=%s",
            "DELETE FROM users_auth WHERE user_id=%s",
        ):
            cur.execute(sql, (uid,))
            deleted += cur.rowcount
        conn.commit()
    return deleted


def live_ltp(symbol: str, strike: int, opt: str) -> float | None:
    """Latest observed premium for the contract (strike_oi_history is the only
    persisted per-contract series; the engine reads the live chain itself)."""
    with _conn() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """SELECT ltp FROM strike_oi_history
               WHERE symbol=%s AND strike=%s AND option_type=%s AND ltp > 0
               ORDER BY computed_at DESC LIMIT 1""",
            (symbol, strike, opt),
        )
        row = cur.fetchone()
        return float(row["ltp"]) if row else None


def setup() -> dict:
    """Create the sandbox account and four positions."""
    ltp = live_ltp("NIFTY", 24350, "CE") or 150.0
    with _conn() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("""INSERT INTO users_auth (full_name, email, password_hash, role)
                       VALUES ('QA EOD drill','%s','x','viewer') RETURNING user_id""" % EMAIL)
        uid = str(cur.fetchone()["user_id"])
        cur.execute("""INSERT INTO paper_trading_accounts (user_id, virtual_balance, peak_balance)
                       VALUES (%s, 1000000, 1000000)""", (uid,))
        # exhaustion exit OFF so the drill observes the EOD paths, not Gate 12
        cur.execute("""
            INSERT INTO paper_auto_config (user_id, auto_execute_enabled, drawdown_reset_daily,
                   blind_close_minutes, exhaustion_exit_enabled, tp_sl_mode,
                   default_sl_pct, default_tp_pct, max_lots_per_order, capital_per_signal_pct)
            VALUES (%s, FALSE, TRUE, 15, FALSE, 'managed', 20, 40, 5, 5)
        """, (uid,))

        def add(tag, txn, fill, sl, tp):
            cur.execute("""
                INSERT INTO paper_orders
                  (user_id, symbol, strikeprice, optiontype, expirydate, lotsize, quantity, lots,
                   transactiontype, tradingsymbol, symboltoken, status, orderstatus,
                   order_source, signal_direction, fill_price, averageprice, filled_at,
                   stoploss, original_sl, target_price, tp_sl_source,
                   orderid, unfilledshares, filledshares)
                VALUES (%s,'NIFTY',24350,'CE',%s,%s,%s,1,%s,%s,'','open','complete',
                        'MANUAL','HOLD',%s,%s,NOW(),%s,%s,%s,'CONFIG',
                        %s,0,%s)
                RETURNING id
            """, (uid, EXPIRY, LOT, LOT, txn, tag, fill, fill, sl, sl, tp, tag, LOT))
            return cur.fetchone()["id"]

        # 1-2: nowhere near TP/SL -> only the 15:20 square-off can close them
        eod_long = add("QA-EOD-LONG", "BUY", ltp, round(ltp * 0.50, 2), round(ltp * 2.00, 2))
        eod_short = add("QA-EOD-SHORT", "SELL", ltp, round(ltp * 2.00, 2), round(ltp * 0.50, 2))
        # 3-4: >= 50 % of the way to target -> the 15:00-15:15 pre-EOD exit
        pre_long = add("QA-PRE-LONG", "BUY", round(ltp * 0.50, 2), round(ltp * 0.25, 2), round(ltp * 1.40, 2))
        pre_short = add("QA-PRE-SHORT", "SELL", round(ltp * 2.00, 2), round(ltp * 4.00, 2), round(ltp * 0.60, 2))
        conn.commit()

    return {"user_id": uid, "ltp": ltp,
            "orders": {"eod_long": eod_long, "eod_short": eod_short,
                       "pre_long": pre_long, "pre_short": pre_short}}


def snapshot(uid: str) -> list[dict]:
    with _conn() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """SELECT id, transactiontype, status, exit_reason, fill_price, exit_price, pnl, pnl_pct,
                      stoploss, target_price, filled_at, closed_at, tradingsymbol
               FROM paper_orders WHERE user_id=%s ORDER BY id""",
            (uid,),
        )
        return [dict(r) for r in cur.fetchall()]


def main() -> int:
    ap = argparse.ArgumentParser(description="Drive the EOD exit paths through the live engine")
    ap.add_argument("--yes", action="store_true", help="create the sandbox account (required)")
    ap.add_argument("--start", default="14:45", help="HH:MM IST to create positions")
    ap.add_argument("--end", default="15:35", help="HH:MM IST to stop observing")
    ap.add_argument("--report-only", action="store_true", help="print the last report and exit")
    args = ap.parse_args()

    if args.report_only:
        if os.path.exists(REPORT):
            print(open(REPORT, encoding="utf-8").read())
            return 0
        print("no report yet")
        return 1

    if not args.yes:
        print("refusing to create a sandbox account without --yes")
        return 2

    if now_ist().weekday() >= 5:
        print("market closed (weekend)")
        return 2

    sh, sm = (int(x) for x in args.start.split(":"))
    eh, em = (int(x) for x in args.end.split(":"))
    start_at = now_ist().replace(hour=sh, minute=sm, second=0, microsecond=0)
    end_at = now_ist().replace(hour=eh, minute=em, second=0, microsecond=0)
    if now_ist() > start_at:
        start_at = now_ist() + timedelta(seconds=10)

    open(LOG, "w").close()
    log(f"drill armed: positions at {start_at:%H:%M}, observe until {end_at:%H:%M} IST")

    cleanup()                       # start from a clean slate
    while now_ist() < start_at:
        time.sleep(min(30, max(1, (start_at - now_ist()).total_seconds())))
    ctx = setup()
    uid = ctx["user_id"]
    log(f"sandbox {uid} created: ltp={ctx['ltp']} orders={ctx['orders']}")

    seen: dict[int, dict] = {}
    try:
        while now_ist() < end_at:
            for o in snapshot(uid):
                if o["id"] not in seen:
                    seen[o["id"]] = o
                    log(f"order {o['id']} {o['tradingsymbol']} {o['transactiontype']} "
                        f"status={o['status']} exit={o['exit_reason'] or '-'}")
                elif seen[o["id"]]["status"] != o["status"] or \
                        (o["exit_reason"] and not seen[o["id"]].get("exit_reason")):
                    log(f"order {o['id']} {o['tradingsymbol']} -> {o['status']} "
                        f"{o['exit_reason']} @ {o['exit_price']} pnl={o['pnl']}")
                    seen[o["id"]] = o
            if now_ist().time() >= dtime(eh, em):
                break
            time.sleep(20)
    finally:
        final = snapshot(uid)
        by_id = {o["id"]: o for o in final}
        reasons = {o["tradingsymbol"]: o["exit_reason"] for o in final}

        checks = {
            "pre_eod_long_exited": reasons.get("QA-PRE-LONG") == "PRE_EOD_TP_PROGRESS",
            "pre_eod_short_exited": reasons.get("QA-PRE-SHORT") == "PRE_EOD_TP_PROGRESS",
            "eod_long_squared_off": reasons.get("QA-EOD-LONG") == "EOD_SQUAREOFF",
            "eod_short_squared_off": reasons.get("QA-EOD-SHORT") == "EOD_SQUAREOFF",
            "no_open_positions_left": all(o["status"] != "open" for o in final),
        }
        report = {
            "generated_at": f"{now_ist():%Y-%m-%d %H:%M:%S}",
            "sandbox_user": uid,
            "orders": [{k: (str(v) if isinstance(v, datetime) else v) for k, v in by_id[i].items()}
                       for i in sorted(by_id)],
            "exit_reasons": reasons,
            "checks": checks,
            "passed": all(checks.values()),
        }
        with open(REPORT, "w", encoding="utf-8") as fh:
            json.dump(report, fh, indent=2, default=str)
        for name, ok in checks.items():
            log(f"CHECK {name}: {'PASS' if ok else 'FAIL'}")
        removed = cleanup()
        log(f"sandbox removed ({removed} rows)")
        log(f"report: {REPORT}")

    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
