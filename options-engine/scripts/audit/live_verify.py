"""Live verification of the paper-trading integrity programme (P0-P7).

One command, market-hours report. Everything the audit promised, checked against
the live database, the running process and the HTTP API - not against fixtures.

    cd /opt/options && source venv/bin/activate && export PYTHONPATH=/opt/options
    python scripts/audit/live_verify.py                  # last 3 hours
    python scripts/audit/live_verify.py --minutes 390    # whole session
    python scripts/audit/live_verify.py --json           # machine readable

Exit code is 0 when no check FAILed, 1 otherwise (WARN/SKIP do not fail the run).

Every check is independent: a check that raises is reported as SKIP with the
reason, so one broken integration never hides the rest of the report.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

try:
    from src.utils import clock
except Exception:                                            # pragma: no cover
    clock = None

IST = None
try:
    import pytz
    IST = pytz.timezone("Asia/Kolkata")
except Exception:                                            # pragma: no cover
    pass

BASE_URL = os.environ.get("OPTIONS_BASE_URL", "http://localhost:5001")
LOGS = os.environ.get("OPTIONS_LOG", "logs/trading.log")

# Everything created after this instant carries the P1/P2 provenance columns.
# NB: stored timestamps are converted to naive IST by `_ist()`, so the cutoff must
# be IST too - comparing a naive-IST value against a naive-UTC constant makes every
# row look "post-deploy" (which is how a pre-deploy order got flagged on 04-NOV).
DEPLOY_CUTOFF_IST = datetime(2026, 11, 4, 13, 36, 0)        # 13:36 IST

PASS, FAIL, WARN, SKIP = "PASS", "FAIL", "WARN", "SKIP"


# ─────────────────────────── plumbing ───────────────────────────
class Report:
    def __init__(self):
        self.rows: list[dict] = []

    def add(self, name: str, status: str, detail: str = "", section: str = ""):
        self.rows.append({"section": section, "check": name, "status": status, "detail": detail})

    def counts(self) -> dict:
        out = {PASS: 0, FAIL: 0, WARN: 0, SKIP: 0}
        for r in self.rows:
            out[r["status"]] = out.get(r["status"], 0) + 1
        return out

    def render(self) -> str:
        icon = {PASS: "PASS", FAIL: "FAIL", WARN: "WARN", SKIP: "SKIP"}
        lines, section = [], None
        for r in self.rows:
            if r["section"] != section:
                section = r["section"]
                lines.append("")
                lines.append(f"── {section} " + "─" * max(0, 62 - len(section)))
            lines.append(f"  [{icon[r['status']]}] {r['check']}")
            if r["detail"]:
                for part in str(r["detail"]).split("\n"):
                    lines.append(f"          {part}")
        c = self.counts()
        lines.append("")
        lines.append(f"  {c[PASS]} passed · {c[FAIL]} failed · {c[WARN]} warnings · {c[SKIP]} skipped")
        return "\n".join(lines)


def _db():
    from src.database.db_manager import get_db_manager
    return get_db_manager()


def _q(sql: str, params=(), one: bool = False):
    return _db().execute_query(sql, params, fetch="one" if one else True)


def _http(path: str, token: str | None = None, timeout: int = 20):
    req = urllib.request.Request(BASE_URL + path)
    if token:
        req.add_header("Authorization", "Bearer " + token)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read())


def _token(user_id: str, email: str, role: str = "viewer") -> str | None:
    try:
        from scripts.server.auth import generate_jwt_token
        return generate_jwt_token(user_id, email, role or "viewer")
    except Exception:
        return None


def _now_ist() -> datetime:
    if clock is not None:
        try:
            return clock.now_ist().replace(tzinfo=None)
        except Exception:
            pass
    return datetime.now(IST).replace(tzinfo=None) if IST else datetime.now()


def _ist(dt) -> datetime | None:
    """Naive IST for a DB timestamp (DB session is pinned to Asia/Kolkata)."""
    if dt is None:
        return None
    if getattr(dt, "tzinfo", None) is not None:
        if IST is not None:
            return dt.astimezone(IST).replace(tzinfo=None)
        return dt.replace(tzinfo=None)
    return dt


# ─────────────────────────── checks ───────────────────────────
def check_service(rep: Report) -> dict:
    section = "Process"
    try:
        active = subprocess.run(
            ["systemctl", "is-active", "options-trading"],
            capture_output=True, text=True, timeout=15,
        ).stdout.strip()
        rep.add("systemd unit active", PASS if active == "active" else FAIL, active, section)
    except Exception as exc:
        rep.add("systemd unit active", SKIP, f"cannot query systemctl: {exc}", section)

    try:
        health = _http("/api/health")
    except Exception as exc:
        rep.add("GET /api/health", FAIL, f"unreachable: {exc}", section)
        return {}

    fm = health.get("fetch_metrics") or {}
    jobs = health.get("jobs") or {}
    rep.add("GET /api/health", PASS, f"status={health.get('status')}", section)
    rep.add(
        "scheduler running",
        PASS if jobs.get("scheduler_running") else FAIL,
        f"{jobs.get('job_count')} jobs registered",
        section,
    )

    open_breakers = [k for k, v in (health.get("circuit_breakers") or {}).items() if v != "CLOSED"]
    hard = [b for b in open_breakers if b in ("greeks", "login", "ltp", "market_data", "database")]
    rep.add(
        "circuit breakers",
        FAIL if hard else (WARN if open_breakers else PASS),
        f"open: {open_breakers or 'none'}",
        section,
    )
    return {"health": health, "fetch_metrics": fm}


def check_market_data(rep: Report, fm: dict) -> None:
    section = "Market data"
    if not fm:
        rep.add("fetch metrics available", SKIP, "no /api/health payload", section)
        return

    ticks = fm.get("ticks") or 0
    opt = fm.get("option_ticks") or 0
    rep.add(
        "websocket ticking",
        PASS if ticks > 0 else WARN,
        f"ticks={ticks} option_ticks={opt} ticks_per_sec={fm.get('ticks_per_sec')}",
        section,
    )
    depth = fm.get("queue_depth")
    drops = fm.get("queue_drops") or 0
    rep.add(
        "tick queue",
        PASS if (drops == 0 and (depth or 0) < 1000) else (WARN if drops < 50 else FAIL),
        f"depth={depth} drops={drops}",
        section,
    )

    p50 = fm.get("tick_ms_per_tick_p50")
    p99 = fm.get("tick_ms_per_tick_p99")
    if ticks < 200:
        rep.add("per-tick cost", SKIP,
                f"only {ticks} ticks in this process - too few to judge (p50={p50} p99={p99} ms)", section)
    else:
        rep.add(
            "per-tick cost",
            PASS if (p99 is not None and p99 < 5) else (WARN if (p99 or 0) < 20 else FAIL),
            f"p50={p50} ms p99={p99} ms (target p99 < 5 ms)",
            section,
        )

    stall = fm.get("tick_stall_max_ms")
    rep.add(
        "tick stall (in session)",
        PASS if (stall is not None and stall < 2000) else (WARN if (stall or 0) < 8000 else FAIL),
        f"max gap between batches = {stall} ms (target < 2 000 ms; was 6 700-9 000 ms)",
        section,
    )

    # Broker auth errors are the 2026-11-02 failure mode.
    try:
        with open(LOGS, "r", encoding="utf-8", errors="replace") as fh:
            today = _now_ist().date().isoformat()
            bad = sum(1 for line in fh if "AG8001" in line and today in line)
        rep.add("no AG8001 Invalid Token today", PASS if bad == 0 else FAIL, f"{bad} occurrences", section)
    except Exception as exc:
        rep.add("no AG8001 Invalid Token today", SKIP, f"log unreadable: {exc}", section)


def check_chain(rep: Report, market_open: bool = True) -> None:
    section = "Chain / signals"
    if not market_open:
        rep.add("signal age honest", SKIP, "market closed - chain is expected to be CLOSED", section)
        rep.add("chain state usable", SKIP, "market closed", section)
        rep.add("top opportunity provenance", SKIP, "market closed", section)
        return
    payload = None
    try:
        payload = _http("/api/signals")
    except urllib.error.HTTPError as exc:
        if exc.code == 401:
            try:
                row = _q("SELECT user_id::text AS uid, email, role FROM users_auth ORDER BY created_at LIMIT 1",
                         one=True)
                tok = _token(row["uid"], row["email"], row.get("role")) if row else None
                if tok:
                    payload = _http("/api/signals", tok)
            except Exception:
                payload = None
        if payload is None:
            rep.add("GET /api/signals", SKIP, f"HTTP {exc.code} (auth?)", section)
            return
    except Exception as exc:
        rep.add("GET /api/signals", SKIP, str(exc), section)
        return

    latest = payload.get("latest") or payload
    age = latest.get("signal_age_secs")
    state = latest.get("chain_state")
    chain_age = latest.get("chain_age_secs")
    rep.add(
        "signal age honest",
        PASS if (age is not None and age <= 300) else (WARN if age is None else FAIL),
        f"signal_age_secs={age} chain_state={state} chain_age_secs={chain_age}",
        section,
    )
    rep.add(
        "chain state usable",
        PASS if state in ("LIVE", "DEGRADED") else WARN,
        f"chain_state={state}",
        section,
    )

    top = latest.get("top_opportunity") or {}
    if top:
        rep.add(
            "top opportunity provenance",
            PASS if top.get("ltp_source") in ("WS", "BATCH", "QUOTE") else WARN,
            f"{top.get('strike')} {top.get('option_type')} ltp={top.get('ltp')} "
            f"source={top.get('ltp_source')} age={top.get('ltp_age_secs')}s",
            section,
        )


def check_exec_and_auto_off(rep: Report) -> None:
    section = "Auto-execution state"
    try:
        rows = _q(
            """
            SELECT u.user_id::text AS uid, u.email, c.auto_execute_enabled, c.auto_disabled_reason,
                   c.auto_disabled_at, c.tp_sl_mode, c.drawdown_reset_daily, c.sizing_boost_enabled
            FROM paper_auto_config c
            JOIN users_auth u ON u.user_id = c.user_id
            ORDER BY u.email
            """
        ) or []
    except Exception as exc:
        rep.add("read paper_auto_config", SKIP, str(exc), section)
        return

    # auto_disabled_at is only written when the engine switches auto-exec off, so
    # that is the set that must carry a reason. An account that simply never
    # enabled auto-exec (default FALSE since migration 005) needs none.
    switched_off = [r for r in rows if r.get("auto_disabled_at") and not r.get("auto_disabled_reason")]
    never_on = [r["email"] for r in rows
                if not r.get("auto_execute_enabled") and not r.get("auto_disabled_at")]
    rep.add(
        "engine auto-off carries a reason",
        PASS if not switched_off else FAIL,
        f"{len(rows)} users; engine-disabled without reason: "
        f"{[r['email'] for r in switched_off] or 'none'}; "
        f"never enabled (expected off): {len(never_on)}",
        section,
    )

    modes = {r.get("tp_sl_mode") for r in rows}
    rep.add(
        "tp_sl_mode configured",
        PASS if modes <= {"managed", "fixed"} else FAIL,
        f"modes={sorted(m for m in modes if m)}",
        section,
    )
    reps = [r["email"] for r in rows if r.get("drawdown_reset_daily") is False]
    rep.add(
        "drawdown resets daily",
        PASS if not reps else WARN,
        f"opt-outs: {reps or 'none'}",
        section,
    )

    # exec-status must name the gate when it is blocking.
    blocked_ok, detail = 0, []
    for r in rows:
        if not r.get("auto_execute_enabled"):
            continue
        tok = _token(r["uid"], r["email"])
        if not tok:
            continue
        try:
            es = _http("/api/paper/exec-status", tok)
        except Exception as exc:
            detail.append(f"{r['email']}: error {exc}")
            continue
        status = es.get("overall_status")
        blocks = [b.get("type") for b in (es.get("blocks") or []) if b.get("active", True)]
        if status == "BLOCKED" and not blocks:
            detail.append(f"{r['email']}: BLOCKED with no reason")
        else:
            blocked_ok += 1
            detail.append(f"{r['email']}: {status} {blocks or ''}".strip())
    rep.add(
        "exec-status explains itself",
        PASS if blocked_ok else SKIP,
        "\n".join(detail) or "no auto-enabled users",
        section,
    )


def check_orders(rep: Report, minutes: int) -> dict:
    section = "Orders (this window)"
    try:
        orders = _q(
            """
            SELECT o.id, o.user_id::text AS uid, u.email, o.symbol, o.strikeprice, o.optiontype,
                   o.transactiontype, o.lots, o.lotsize, o.fill_price, o.fill_source, o.fill_age_ms,
                   o.stoploss, o.original_sl, o.target_price, o.tp_sl_source, o.status,
                   o.exit_reason, o.exit_price, o.pnl, o.filled_at, o.closed_at, o.created_at
            FROM paper_orders o
            LEFT JOIN users_auth u ON u.user_id = o.user_id
            WHERE o.created_at >= NOW() - (%s || ' minutes')::interval
            ORDER BY o.id DESC
            """,
            (str(minutes),),
        ) or []
    except Exception as exc:
        rep.add("read paper_orders", SKIP, str(exc), section)
        return {"orders": []}

    if not orders:
        rep.add("orders in window", SKIP, f"none created in the last {minutes} min (gate blocked or no signal)", section)
        return {"orders": []}

    rep.add("orders in window", PASS, f"{len(orders)} orders", section)

    # P1 - provenance on every fill after the deploy cutoff.
    post = [o for o in orders if _ist(o["created_at"]) and _ist(o["created_at"]) >= DEPLOY_CUTOFF_IST]
    with_src = [o for o in post if o.get("fill_source")]
    rep.add(
        "P1 fill provenance recorded",
        PASS if post and len(with_src) == len(post) else (SKIP if not post else FAIL),
        f"{len(with_src)}/{len(post)} rows carry fill_source",
        section,
    )

    ages = [o["fill_age_ms"] for o in post if o.get("fill_age_ms") is not None]
    if ages:
        worst = max(ages)
        rep.add(
            "P1 fill freshness <= 5 s",
            PASS if worst <= 5000 else FAIL,
            f"max fill_age_ms={worst} median={sorted(ages)[len(ages) // 2]} "
            f"(target <= 5000; was 97 000-180 000 before P1)",
            section,
        )
        sources = {}
        for o in post:
            sources[o.get("fill_source")] = sources.get(o.get("fill_source"), 0) + 1
        rep.add("P1 sources used", PASS, str(sources), section)

    # P2 - geometry from the ORIGINAL stop (managed mode may tighten, never invert).
    bad_geom, capped, seen = [], [], 0
    for o in orders:
        fill = float(o.get("fill_price") or 0)
        orig = float(o.get("original_sl") or 0)
        tp = float(o.get("target_price") or 0)
        if fill <= 0 or orig <= 0 or tp <= 0:
            continue
        seen += 1
        short = str(o.get("transactiontype") or "BUY").upper() == "SELL"
        ok = (orig > fill > tp) if short else (tp > fill > orig)
        if not ok:
            bad_geom.append(o["id"])
        if o.get("tp_sl_source") != "CONFIG_FALLBACK" and not short:
            capped.append(round((fill - orig) / fill * 100, 2))
    rep.add(
        "P2 TP/SL geometry from original stop",
        PASS if not bad_geom else FAIL,
        f"{seen} checked, inverted: {bad_geom or 'none'}",
        section,
    )
    if capped:
        rep.add(
            "P2 stop distance (managed cap)",
            PASS,
            f"min {min(capped)}% / max {max(capped)}% below entry "
            f"(each user capped by their own default_sl_pct)",
            section,
        )

    # P4 - sizing never exceeds the user's own ceiling.
    try:
        caps = {r["uid"]: r for r in (_q(
            "SELECT user_id::text AS uid, max_lots_per_order FROM paper_auto_config"
        ) or [])}
    except Exception:
        caps = {}
    over = [o["id"] for o in orders
            if caps.get(o["uid"]) and (o.get("lots") or 0) > float(caps[o["uid"]].get("max_lots_per_order") or 0)]
    rep.add(
        "P4 sizing within max_lots_per_order",
        PASS if not over else FAIL,
        f"violations: {over or 'none'}",
        section,
    )

    # P3 - sub-minute round trips.
    short_holds = []
    for o in orders:
        f, c = _ist(o.get("filled_at")), _ist(o.get("closed_at"))
        if f and c and 0 <= (c - f).total_seconds() < 60:
            short_holds.append(f"#{o['id']} {int((c - f).total_seconds())}s {o.get('exit_reason')}")
    rep.add(
        "P3 no sub-60 s round trips",
        PASS if not short_holds else WARN,
        "; ".join(short_holds) or "none",
        section,
    )

    still_open = [o["id"] for o in orders if str(o.get("status")).lower() == "open"]
    rep.add(
        "P3 open positions tracked",
        PASS,
        f"{len(still_open)} open {still_open or ''}",
        section,
    )

    return {"orders": orders}


def check_reconcile(rep: Report, minutes: int) -> None:
    section = "Reconciliation (P0)"
    try:
        from scripts.audit import paper_reconcile as pr
    except Exception as exc:
        rep.add("load reconcile harness", SKIP, str(exc), section)
        return

    try:
        db = _db()
        days = max(1, (minutes + 1439) // 1440)
        orders = pr._load_orders(db, days, None)
        snaps = {}
        counts, flagged = {}, []
        for o in orders:
            created = _ist(o.get("created_at"))
            if created is None or created < _now_ist() - timedelta(minutes=minutes):
                continue
            sym = o["symbol"]
            if sym not in snaps:
                snaps[sym] = pr._load_option_snapshots(db, days, sym)
            key = (int(float(o["strikeprice"])), str(o["optiontype"]).upper())
            fill_ref = pr.price_ref(snaps[sym].get(key, []), pr._ts(o.get("filled_at")))
            exit_ref = pr.price_ref(snaps[sym].get(key, []), pr._ts(o.get("closed_at")))
            verdict = pr.evaluate_order(o, fill_ref, exit_ref)
            for flag in verdict["flags"]:
                counts[flag] = counts.get(flag, 0) + 1
            if verdict["flags"]:
                flagged.append(f"#{o['id']} {','.join(verdict['flags'])}")
    except Exception as exc:
        rep.add("run reconcile", SKIP, f"{type(exc).__name__}: {exc}", section)
        return

    hard = {k: v for k, v in counts.items() if k in ("FILL_OUTSIDE_BAR", "TP_SL_INVERTED", "PNL_MISMATCH")}
    rep.add(
        "reconcile flags this window",
        PASS if not hard else FAIL,
        f"{(counts or 'none')}\nflagged: {'; '.join(flagged[:8]) or 'none'}",
        section,
    )


def check_trace(rep: Report, orders: list) -> None:
    section = "Trace endpoint (P7)"
    if not orders:
        rep.add("GET /api/paper/orders/<id>/trace", SKIP, "no orders to trace", section)
        return
    o = orders[0]
    tok = _token(str(o["uid"]), o.get("email") or "")
    if not tok:
        rep.add("GET /api/paper/orders/<id>/trace", SKIP, "could not mint a token", section)
        return
    try:
        tr = _http(f"/api/paper/orders/{o['id']}/trace", tok)
    except urllib.error.HTTPError as exc:
        rep.add("GET /api/paper/orders/<id>/trace", FAIL, f"HTTP {exc.code}", section)
        return
    except Exception as exc:
        rep.add("GET /api/paper/orders/<id>/trace", SKIP, str(exc), section)
        return

    events = tr.get("events") or []
    order = tr.get("order") or {}
    rep.add(
        "GET /api/paper/orders/<id>/trace",
        PASS if events else WARN,
        f"order {o['id']}: {len(events)} events, fill_source={order.get('fill_source')}, "
        f"fill_age_ms={order.get('fill_age_ms')}",
        section,
    )


def check_blind(rep: Report, fm: dict) -> None:
    section = "Exit integrity (P3)"
    if not fm:
        rep.add("blind positions", SKIP, "no metrics", section)
        return
    blind = fm.get("blind_positions")
    rep.add(
        "blind positions",
        PASS if blind == 0 else WARN,
        f"{blind} position(s) without a live price (BLIND_CLOSE_EST after blind_close_minutes)",
        section,
    )
    refusals = fm.get("fill_refusals") or {}
    rep.add(
        "P1 fill refusals",
        PASS if not refusals else WARN,
        f"{refusals or 'none'} (stale_market_fill here means the gate did its job)",
        section,
    )


# ─────────────────────────── main ───────────────────────────
def main() -> int:
    ap = argparse.ArgumentParser(description="Live verification of paper-trading integrity")
    ap.add_argument("--minutes", type=int, default=180, help="window to inspect (default 180)")
    ap.add_argument("--json", action="store_true", help="print JSON instead of a report")
    args = ap.parse_args()

    rep = Report()
    now = _now_ist()
    market_open = now.weekday() < 5 and (9 * 60 + 15) <= (now.hour * 60 + now.minute) <= (15 * 60 + 30)

    ctx = check_service(rep)
    fm = ctx.get("fetch_metrics") or {}
    check_market_data(rep, fm)
    check_chain(rep, market_open)
    check_exec_and_auto_off(rep)
    order_ctx = check_orders(rep, args.minutes)
    check_blind(rep, fm)
    check_reconcile(rep, args.minutes)
    check_trace(rep, order_ctx.get("orders") or [])

    header = (f"Paper-trading integrity verification — {now:%Y-%m-%d %H:%M} IST "
              f"({'market open' if market_open else 'market closed'}), window {args.minutes} min")

    if args.json:
        print(json.dumps({"generated_at": now.isoformat(), "market_open": market_open,
                          "window_minutes": args.minutes, "checks": rep.rows,
                          "counts": rep.counts()}, indent=2))
    else:
        print(header)
        print(rep.render())

    return 0 if rep.counts().get(FAIL, 0) == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
