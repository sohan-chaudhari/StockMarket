"""Paper-trading reconciliation / audit harness (P0, 2026-11-04).

Answers, per trade: was the fill priced inside the market that minute, was the
exit inside the market, are SL/TP sane, was the P&L arithmetic right, and did
the exit reason match the price?

Usage (on the server, inside the venv):

    python scripts/audit/paper_reconcile.py --days 7
    python scripts/audit/paper_reconcile.py --days 30 --symbol NIFTY --csv /tmp/orders.csv

Exit code is 0 even when issues are found — this is a report, not a gate.
"""
from __future__ import annotations

import argparse
import csv
import os
import sys
from datetime import datetime, timedelta

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from src.utils import clock  # noqa: E402

TOLERANCE_PCT = 0.75      # a fill up to 0.75% outside its bar is tolerated (tick vs bar boundaries)
SHORT_HOLD_SECS = 60      # a trade closed this fast is suspicious
PNL_TOLERANCE_PCT = 1.0   # stored vs recomputed P&L


def _bar_for(bars: list[dict], when):
    """The 5-minute bar containing *when* (both naive IST), or None."""
    if when is None:
        return None
    for bar in bars:
        start = bar["time"]
        if start <= when < start + timedelta(minutes=5):
            return bar
    return None


def price_ref(snapshots: list[tuple], when, window_secs: int = 240):
    """Observed option-price range around *when*.

    2026-11-04: the first version of this harness compared option premiums
    against the INDEX 5m candles, which flagged every fill as "outside the bar".
    Option prices are only persisted in `strike_oi_history` (~3 min cadence), so
    that is the honest reference: the min/max LTP of the snapshots within
    `window_secs` of the event. Returns None when we have no snapshot nearby
    (the check is then skipped rather than guessed).
    """
    if when is None or not snapshots:
        return None
    near = [ltp for ts, ltp in snapshots
            if abs((ts - when).total_seconds()) <= window_secs and ltp and ltp > 0]
    if not near:
        return None
    return {"low": min(near), "high": max(near)}


def evaluate_order(order: dict, fill_bar: dict | None, exit_bar: dict | None) -> dict:
    """Pure evaluation of one order. Returns {flags: [...], metrics: {...}}."""
    flags: list[str] = []
    fill = float(order.get("fill_price") or 0)
    exit_price = order.get("exit_price")
    exit_price = float(exit_price) if exit_price not in (None, "") else None
    sl = float(order.get("stoploss") or 0)
    tp = float(order.get("target_price") or 0)
    lots = int(order.get("lots") or 0)
    lot_size = int(order.get("lotsize") or 0)
    qty = lots * lot_size
    is_short = str(order.get("transactiontype") or "BUY").upper() == "SELL"
    status = str(order.get("status") or "")

    metrics = {
        "fill": fill, "exit": exit_price, "sl": sl, "tp": tp,
        "qty": qty, "is_short": is_short,
        "hold_secs": None, "fill_outside_pct": None, "exit_outside_pct": None,
        "pnl_recomputed": None, "pnl_stored": float(order.get("pnl") or 0),
        "pnl_delta": None,
    }

    # ── fill inside its bar ────────────────────────────────────────────────
    if fill > 0 and fill_bar is not None:
        lo, hi = float(fill_bar["low"]), float(fill_bar["high"])
        if lo > 0 and hi > 0 and not (lo <= fill <= hi):
            outside = (fill - hi) / hi * 100 if fill > hi else (lo - fill) / lo * 100
            metrics["fill_outside_pct"] = round(outside, 3)
            if outside > TOLERANCE_PCT:
                flags.append("FILL_OUTSIDE_BAR")

    # ── exit inside its bar ────────────────────────────────────────────────
    # An exit at exactly the stated stop/target is a limit fill: the price is the
    # level we asked for, and a ~3-minute snapshot series can easily miss the tick
    # that produced it. Only market-style exits are checked against the observed
    # range, otherwise every stop fill is reported as an anomaly.
    _at_stated_level = bool(
        (sl > 0 and abs(exit_price - sl) <= sl * 0.005)
        or (tp > 0 and abs(exit_price - tp) <= tp * 0.005)
    ) if exit_price else False
    if exit_price and exit_price > 0 and exit_bar is not None and not _at_stated_level:
        lo, hi = float(exit_bar["low"]), float(exit_bar["high"])
        if lo > 0 and hi > 0 and not (lo <= exit_price <= hi):
            outside = (exit_price - hi) / hi * 100 if exit_price > hi else (lo - exit_price) / lo * 100
            metrics["exit_outside_pct"] = round(outside, 3)
            if outside > TOLERANCE_PCT:
                flags.append("EXIT_OUTSIDE_BAR")

    # ── SL / TP geometry ───────────────────────────────────────────────────
    # Use the ORIGINAL stop: after breakeven/trailing the live stop legitimately
    # sits above the entry on a long (locked profit) - that is not "inverted".
    _orig_sl = float(order.get("original_sl") or 0) or sl
    if fill > 0 and _orig_sl > 0 and tp > 0:
        ok = (_orig_sl > fill > tp) if is_short else (tp > fill > _orig_sl)
        if not ok:
            flags.append("TP_SL_INVERTED")
    # A stop move is only a defect when it WIDENS risk (away from the entry):
    # long sl < original, short sl > original. Trailing/breakeven move the stop
    # toward profit, which is the feature working, so those never flag.
    _orig = float(order.get("original_sl") or 0)
    if _orig > 0 and sl > 0:
        _widened = (sl < _orig * 0.75) if not is_short else (sl > _orig * 1.25)
        if _widened:
            flags.append("SL_WIDENED_GT_25PCT")

    # ── hold time ──────────────────────────────────────────────────────────
    if order.get("filled_at") and order.get("closed_at"):
        hold = (order["closed_at"] - order["filled_at"]).total_seconds()
        metrics["hold_secs"] = round(hold, 1)
        if 0 <= hold < SHORT_HOLD_SECS:
            flags.append("HOLD_LT_60S")
        if hold < 0:
            flags.append("NEGATIVE_HOLD")

    # ── P&L arithmetic ─────────────────────────────────────────────────────
    if exit_price is not None and fill > 0 and qty > 0:
        pnl = (fill - exit_price) * qty if is_short else (exit_price - fill) * qty
        metrics["pnl_recomputed"] = round(pnl, 2)
        stored = float(order.get("pnl") or 0)
        base = max(abs(fill * qty), 1.0)
        delta_pct = abs(pnl - stored) / base * 100
        metrics["pnl_delta"] = round(pnl - stored, 2)
        if delta_pct > PNL_TOLERANCE_PCT:
            flags.append("PNL_MISMATCH")

    # ── exit reason vs price ───────────────────────────────────────────────
    reason = str(order.get("exit_reason") or "")
    if exit_price is not None and reason in ("TARGET_HIT", "NEAR_TP_CAPTURE") and tp > 0:
        if not is_short and exit_price < tp * 0.97:
            flags.append("TP_EXIT_BELOW_TARGET")
        if is_short and exit_price > tp * 1.03:
            flags.append("TP_EXIT_ABOVE_TARGET")
    if exit_price is not None and reason in ("SL_HIT", "BREAKEVEN_HIT", "TRAILING_SL_HIT") and sl > 0:
        if not is_short and exit_price < sl * 0.97:
            flags.append("SL_EXIT_BELOW_STOP")
        if is_short and exit_price > sl * 1.03:
            flags.append("SL_EXIT_ABOVE_STOP")

    # ── fill provenance (migration 020) ────────────────────────────────────
    age_ms = order.get("fill_age_ms")
    if age_ms is not None and int(age_ms) > 5000:
        flags.append("FILL_STALE_SOURCE")

    if status == "open":
        flags.append("STILL_OPEN")

    return {"flags": flags, "metrics": metrics}


def _load_orders(db, days: int, symbol: str | None):
    where = ["created_at >= NOW() - (%s || ' days')::interval"]
    params: list = [str(days)]
    if symbol:
        where.append("symbol = %s")
        params.append(symbol)
    return db.execute_query(
        f"""
        SELECT id, user_id, symbol, strikeprice, optiontype, expirydate,
               transactiontype, lots, lotsize, fill_price, fill_source, fill_age_ms,
               stoploss, original_sl, target_price, tp_sl_source, rr_at_entry,
               status, exit_reason, exit_price, pnl, pnl_pct,
               filled_at, closed_at, created_at, order_source
        FROM paper_orders
        WHERE {' AND '.join(where)}
        ORDER BY id ASC
        """,
        tuple(params),
        fetch=True,
    ) or []


def _load_bars(db, days: int, symbol: str):
    ticker = {"NIFTY": 1, "BANKNIFTY": 2}.get(symbol, 1)
    return db.execute_query(
        """
        SELECT time, open, high, low, close
        FROM intraday_candles_5m
        WHERE ticker_id = %s AND time >= NOW() - (%s || ' days')::interval
        ORDER BY time ASC
        """,
        (ticker, str(days)),
        fetch=True,
    ) or []


def _load_option_snapshots(db, days: int, symbol: str):
    """(strike, option_type) -> [(naive IST time, ltp)] from strike_oi_history."""
    rows = db.execute_query(
        """
        SELECT strike, option_type, computed_at, ltp
        FROM strike_oi_history
        WHERE symbol = %s AND computed_at >= NOW() - (%s || ' days')::interval
        ORDER BY computed_at ASC
        """,
        (symbol, str(days)),
        fetch=True,
    ) or []
    out: dict[tuple, list] = {}
    for row in rows:
        ts = _ts(row["computed_at"])
        ltp = float(row["ltp"] or 0)
        if ts is None or ltp <= 0:
            continue
        out.setdefault((int(row["strike"]), str(row["option_type"]).upper()), []).append((ts, ltp))
    return out


def _ts(value):
    """Normalise DB timestamps to naive IST for bar matching."""
    if value is None:
        return None
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    if getattr(value, "tzinfo", None) is not None:
        try:
            import pytz
            value = value.astimezone(pytz.timezone("Asia/Kolkata")).replace(tzinfo=None)
        except Exception:
            value = value.replace(tzinfo=None)
    return value


def run(days: int = 7, symbol: str | None = None, csv_path: str | None = None):
    from src.database.db_manager import get_db_manager

    db = get_db_manager()
    orders = _load_orders(db, days, symbol)
    summaries = {}
    rows = []
    counters: dict[str, int] = {}

    for order in orders:
        sym = order["symbol"]
        if sym not in summaries:
            summaries[sym] = _load_option_snapshots(db, days, sym)
        snaps = summaries[sym]
        key = (int(float(order["strikeprice"])), str(order["optiontype"]).upper())
        fill_ref = price_ref(snaps.get(key, []), _ts(order.get("filled_at")))
        exit_ref = price_ref(snaps.get(key, []), _ts(order.get("closed_at")))
        verdict = evaluate_order(order, fill_ref, exit_ref)
        for flag in verdict["flags"]:
            counters[flag] = counters.get(flag, 0) + 1
        if verdict["flags"]:
            rows.append({
                "id": order["id"], "symbol": sym, "strike": int(float(order["strikeprice"])),
                "type": order["optiontype"], "status": order["status"],
                "exit_reason": order.get("exit_reason"),
                "fill": verdict["metrics"]["fill"], "exit": verdict["metrics"]["exit"],
                "sl": verdict["metrics"]["sl"], "tp": verdict["metrics"]["tp"],
                "hold_secs": verdict["metrics"]["hold_secs"],
                "pnl_stored": verdict["metrics"]["pnl_stored"],
                "pnl_recomputed": verdict["metrics"]["pnl_recomputed"],
                "flags": ",".join(verdict["flags"]),
            })

    out_dir = os.path.join("reports")
    os.makedirs(out_dir, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    md_path = os.path.join(out_dir, f"paper_reconcile_{stamp}.md")
    with open(md_path, "w", encoding="utf-8") as fh:
        fh.write(f"# Paper reconciliation — last {days} days\n\n")
        fh.write(f"Generated {clock.now_ist().isoformat(timespec='seconds')} "
                 f"({len(orders)} orders)\n\n## Flags\n\n")
        if counters:
            for flag, n in sorted(counters.items(), key=lambda kv: -kv[1]):
                fh.write(f"- **{flag}**: {n}\n")
        else:
            fh.write("- none\n")
        fh.write("\n## Flagged orders\n\n")
        if rows:
            fh.write("| id | sym | strike | type | status | exit | fill | exit px | sl | tp | hold s | pnl stored | pnl calc | flags |\n")
            fh.write("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n")
            for r in rows[:200]:
                fh.write("| {id} | {symbol} | {strike} | {type} | {status} | {exit_reason} | "
                         "{fill} | {exit} | {sl} | {tp} | {hold_secs} | {pnl_stored} | "
                         "{pnl_recomputed} | {flags} |\n".format(**r))
        else:
            fh.write("No flagged orders.\n")

    if csv_path:
        with open(csv_path, "w", newline="", encoding="utf-8") as fh:
            if rows:
                writer = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
                writer.writeheader()
                writer.writerows(rows)

    print(f"orders={len(orders)} flagged={len(rows)} report={md_path}")
    for flag, n in sorted(counters.items(), key=lambda kv: -kv[1]):
        print(f"  {flag}: {n}")
    return {"orders": len(orders), "flagged": len(rows), "counters": counters, "report": md_path}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--days", type=int, default=7)
    parser.add_argument("--symbol", default=None)
    parser.add_argument("--csv", default=None)
    args = parser.parse_args()
    run(days=args.days, symbol=args.symbol, csv_path=args.csv)


if __name__ == "__main__":
    main()
