"""One-shot off-peak prefill of OPTION contract candles.

WHY
---
Every option chart a visitor opens should be a database read. Today only the
contracts somebody happened to open (plus the ATM +-2 the warmer touches) are
stored, so tomorrow morning the first click on a fresh strike still spends a
provider call from the account-wide historical quota -- which during market
hours is already saturated by the equity backfill.

This script fills the near-the-money bands of the front expiries for both
underlyings, so the strikes people actually click are already in
``option_candles`` before the session starts.

DESIGN
------
* Uses ``option_candles._fetch_for_warmup`` -> the SHARED provider path
  (priority=False), so it never consumes the 1-per-20s "user repair" slot that a
  real chart click needs.
* Stores 5m (the series everything else is derived from) and 1D (the "ALL"
  range) per contract.
* Paced and resumable: it skips anything already covered, so running it twice
  costs almost nothing.
* Prints a line per contract so progress is visible in a log.

USAGE (on the server, market closed)
    cd /opt/leverage/backend
    sudo -u ubuntu /opt/leverage/venv/bin/python prefill_option_candles.py --strikes 10
"""

from __future__ import annotations

import argparse
import sys
import time
from datetime import timedelta

import database as db
import option_candle_store as store
import option_candles as oc
import option_chain_service as svc
import option_live_service as live_svc


def contracts_for(underlying: str, band: int):
    """The ATM +- band of the nearest expiry, both option types."""
    master = svc._master(require_fresh=False)
    today = svc.now_ist_date()
    expiries = master.expiries(underlying, as_of=today, include_expired=False)
    if not expiries:
        return None, []
    expiry = expiries[0]
    ladder = master.strikes(underlying, expiry)
    if not ladder:
        return expiry, []
    window = max(1, min(int(band), 50))
    rows = live_svc._contract_map(master, underlying, expiry, ladder, window)
    return expiry, list(rows.values())


def already_has(contract, interval: str, have_5m: bool, have_1d: bool) -> bool:
    if interval == "5m":
        return have_5m
    return have_1d


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--strikes", type=int, default=10,
                        help="strikes either side of ATM (default 10 -> 42 contracts)")
    parser.add_argument("--underlyings", default="NIFTY,BANKNIFTY")
    parser.add_argument("--pause", type=float, default=3.0,
                        help="seconds between provider calls (default 3)")
    args = parser.parse_args()

    if not store.ensure_table():
        print("option_candles table unavailable -- aborting", file=sys.stderr)
        return 2

    pause = max(0.5, float(args.pause))
    total_calls = 0
    stored = 0
    skipped = 0
    failed = 0

    started = time.time()
    for underlying in [u.strip().upper() for u in args.underlyings.split(",") if u.strip()]:
        try:
            expiry, contracts = contracts_for(underlying, args.strikes)
        except Exception as exc:
            print(f"[Prefill] {underlying}: cannot resolve chain ({exc})")
            continue
        if not contracts:
            print(f"[Prefill] {underlying}: no contracts")
            continue

        print(f"[Prefill] {underlying} {expiry}: {len(contracts)} contracts "
              f"(ATM +-{args.strikes})", flush=True)

        for contract in contracts:
            have_5m = store.newest(contract.token, "5m") is not None
            have_1d = store.newest(contract.token, "1D") is not None

            for interval, days, have in (("5m", 5, have_5m), ("1D", 365, have_1d)):
                if have:
                    skipped += 1
                    continue
                try:
                    bars = oc._fetch_for_warmup(contract, interval, days, priority=False)
                    total_calls += 1
                    if bars:
                        written = store.write(contract, interval, bars)
                        stored += 1
                        print(f"  {contract.symbol:28s} {interval:3s} {written:4d} bars", flush=True)
                    else:
                        failed += 1
                        print(f"  {contract.symbol:28s} {interval:3s} empty", flush=True)
                except Exception as exc:
                    failed += 1
                    print(f"  {contract.symbol:28s} {interval:3s} FAILED {str(exc)[:70]}", flush=True)
                time.sleep(pause)

    elapsed = time.time() - started
    print(f"[Prefill] done in {elapsed:.0f}s: {stored} stored, {skipped} already present, "
          f"{failed} failed, {total_calls} provider calls", flush=True)
    print(f"[Prefill] option_candles now: "
          f"{db.engine.dialect.name}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
