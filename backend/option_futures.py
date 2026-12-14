"""Near-month index futures quote (NIFTY / BANKNIFTY) from our AngelOne session.

The Options page and the options engine (feed mode) need futures open
interest: price and OI together give long/short build-up. The option instrument
master keeps OPTIDX rows only, so the contract comes from AngelOne's full
instrument list (angelone_service), e.g. symbol "NIFTY29DEC26FUT", exch NFO.

One paced FULL quote per underlying, cached FUTURES_TTL seconds, so any number
of pages or engine cycles cost at most one provider call per window.
"""
from __future__ import annotations

import re
import threading
import time
from datetime import date, datetime
from typing import Optional

FUTURES_UNDERLYINGS = ("NIFTY", "BANKNIFTY")
FUTURES_TTL = 20.0

_SYM = re.compile(r"^(?P<und>[A-Z]+)(?P<exp>\d{2}[A-Z]{3}\d{2})FUT$")
_lock = threading.Lock()
_cache: dict = {}          # und -> (fetched_monotonic, payload)
_contract_cache: dict = {}  # (und, day) -> contract dict


def _expiry(text: str) -> Optional[date]:
    try:
        return datetime.strptime(text, "%d%b%y").date()
    except ValueError:
        return None


def near_month_contract(und: str, rows, today: date) -> Optional[dict]:
    """The nearest unexpired futures contract of `und` among instrument rows."""
    best = None
    for r in rows or []:
        if r.get("exch_seg") != "NFO":
            continue
        m = _SYM.match(str(r.get("symbol", "")).upper())
        if not m or m.group("und") != und:
            continue
        exp = _expiry(m.group("exp"))
        if exp is None or exp < today:
            continue
        if best is None or exp < best["expiry"]:
            best = {"symbol": r["symbol"], "token": str(r["token"]), "expiry": exp}
    return best


def _contract(und: str, today: date) -> Optional[dict]:
    key = (und, today)
    if key in _contract_cache:
        return _contract_cache[key]
    from angelone_service import angelone_service
    if not getattr(angelone_service, "_instruments_loaded", False):
        angelone_service.load_instruments()
    c = near_month_contract(und, getattr(angelone_service, "_instruments_rows", []), today)
    if c:
        _contract_cache.clear()
        _contract_cache[key] = c
    return c


def futures_quote(underlying: str) -> dict:
    """{underlying, symbol, token, expiry, ltp, oi, volume, prev_close, fetched_at}."""
    import database
    import option_live_service as live
    import option_provider as prov

    und = str(underlying or "").strip().upper()
    if und not in FUTURES_UNDERLYINGS:
        raise ValueError("futures are tracked for %s only" % ", ".join(FUTURES_UNDERLYINGS))
    with _lock:
        hit = _cache.get(und)
        if hit and time.monotonic() - hit[0] < FUTURES_TTL:
            return dict(hit[1])
    now = database.get_ist_now()
    c = _contract(und, now.date())
    if c is None:
        raise LookupError("no unexpired %s futures contract in the instrument list" % und)
    sess = live.session_from_service()
    live._pace_quote_call()   # provider: 1 request/second, shared with the chain
    rows = prov.fetch_quote_full(sess, [c["token"]], prov.EXCH_SEG)
    row = rows[0] if rows else {}
    payload = {
        "underlying": und,
        "symbol": c["symbol"],
        "token": c["token"],
        "expiry": c["expiry"].isoformat(),
        "ltp": row.get("ltp"),
        "oi": row.get("oi"),
        "volume": row.get("volume"),
        "prev_close": row.get("close"),
        "fetched_at": now.isoformat(timespec="seconds"),
    }
    with _lock:
        _cache[und] = (time.monotonic(), payload)
    return dict(payload)
