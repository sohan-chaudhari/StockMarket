"""Server-side price of ONE option contract, for paper trading and the portfolio.

Option positions use the contract symbol from the instrument master as their
ticker (e.g. "NIFTY29DEC2626000CE"). Fills, TP/SL checks and portfolio P&L all
go through this module, so the price is always the server's own (AngelOne),
never one sent by a browser.

Order of sources:
  1. the live option-chain cache (option_live_service._LIVE_CACHE): any cached
     chain of that underlying+expiry younger than its TTL (20 s). During market
     hours the options engine keeps the nearest expiry warm every 20 s, so most
     lookups cost nothing;
  2. one paced FULL quote for the contract (option_live_service.contract_quote),
     remembered QUOTE_TTL seconds so the TP/SL loop (every 2 s) cannot flood
     the provider.
Returns None when no price can be established (the caller must refuse).
"""
from __future__ import annotations

import threading
import time
from datetime import date, datetime
from typing import Optional, Tuple

QUOTE_TTL = 5.0
_lock = threading.Lock()
_quotes: dict = {}  # symbol -> (monotonic, price, as_of datetime)


def contract(symbol: str):
    """The master contract for `symbol`, or None (not an option contract we know)."""
    try:
        import option_chain_service as svc
        return svc._master(require_fresh=False).resolve(str(symbol or "").strip().upper())
    except Exception:
        return None


def _from_chain_cache(c) -> Optional[float]:
    import option_live_service as live
    ttl = live.live_cache_ttl()
    if ttl <= 0:
        return None
    prefix = "live:%s:%s:" % (c.underlying, c.expiry.isoformat())
    side = "ce" if c.option_type == "CE" else "pe"
    now = time.time()
    with live._LIVE_LOCK:
        bodies = [b for k, (at, b) in live._LIVE_CACHE.items() if k.startswith(prefix) and now - at <= ttl]
    for body in bodies:
        for row in body.get("strikes") or []:
            try:
                if abs(float(row.get("strike")) - float(c.strike)) > 1e-6:
                    continue
            except (TypeError, ValueError):
                continue
            ltp = (row.get(side) or {}).get("ltp")
            if ltp is not None and float(ltp) > 0:
                return float(ltp)
    return None


def price(symbol: str) -> Optional[Tuple[float, datetime]]:
    """(price, as_of) for an option contract symbol, or None."""
    sym = str(symbol or "").strip().upper()
    c = contract(sym)
    if c is None:
        return None
    import database
    now = database.get_ist_now().replace(tzinfo=None)
    p = _from_chain_cache(c)
    if p is not None:
        return p, now
    with _lock:
        hit = _quotes.get(sym)
        if hit and time.monotonic() - hit[0] < QUOTE_TTL:
            return hit[1], hit[2]
    try:
        import option_live_service as live
        q = live.contract_quote(sym)
        ltp = q.get("ltp")
        if ltp is None or float(ltp) <= 0:
            return None
        val = (float(ltp), now)
    except Exception:
        return None
    with _lock:
        _quotes[sym] = (time.monotonic(), val[0], val[1])
    return val


def is_option(ticker: str) -> bool:
    return contract(ticker) is not None


def expiry_of(ticker: str) -> Optional[date]:
    c = contract(ticker)
    return c.expiry if c is not None else None


def describe(ticker: str) -> Optional[str]:
    """"NIFTY 29 Dec 26000 CE" for display, or None."""
    c = contract(ticker)
    if c is None:
        return None
    strike = int(c.strike) if float(c.strike).is_integer() else c.strike
    return "%s %s %s %s" % (c.underlying, c.expiry.strftime("%d %b"), strike, c.option_type)
