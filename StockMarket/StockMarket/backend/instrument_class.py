"""Authoritative equity-vs-derivative classification (Phase 2B tick isolation).

WHY THIS EXISTS
---------------
LEVERAGE's equity pipeline is driven by one shared tick cache,
``angelone_service.latest_ticks``. Phase 2A showed that **four independent
consumers** treat every entry in that cache as an equity instrument:

    C1  ``candle_aggregator.process_tick``  -- two call sites in main.py
    C2  ``_get_all_market_prices`` / ``fetch_batch_live_data``
    C3  ``_reconcile_daily_from_quote`` / ``_reconcile_daily_from_5m``
    C4  ``retention_service`` cycles / ``backfill_jobs._is_dead_symbol``

So a subscribed NFO option contract would silently become equity candles,
appear in equity market movers, appear in ``/api/live-prices``, and be
compressed or deleted by the *equity* retention schedule. This module is the
single classifier those boundaries consult.

AUTHORITY: THE INSTRUMENT MASTER
--------------------------------
Classification is decided by real exchange data, not by how a ticker is spelt.
``angelone_service._build_instrument_index`` keys every master row by
``(SYMBOL, exch_seg)``, so "is this an NFO/BFO contract?" is an **O(1) dict
lookup** against an index the app has already loaded -- no extra memory, no
extra file, no extra I/O.

A symbol present in the NFO or BFO segment is a derivative (index/stock option
or future). Everything else keeps exactly the treatment it had before this
module existed, which is what keeps equity behaviour unchanged.

FALLBACK, AND WHY IT IS DELIBERATELY WEAKER
-------------------------------------------
If the master has not loaded yet (first seconds of startup, or a failed
download) the authoritative lookup cannot answer. Rather than let an option
tick into the equity pipeline, the classifier then falls back to the exchange's
symbol shape (``<NAME><DDMMMYY><STRIKE><CE|PE>`` or ``<NAME><DDMMMYY>FUT``).
The fallback is only consulted while the master is unavailable and only ever
used to classify something **as** a derivative -- i.e. it can only be more
permissive about excluding data, never more permissive about admitting it.

INDICES COUNT AS EQUITY HERE
----------------------------
NIFTY / SENSEX / BANKNIFTY / FINNIFTY / MIDCAP / SMALLCAP live in the NSE/BSE
index namespace (tokens 9992xxxx / 99919000), not in NFO, so they classify as
equity and continue through the existing pipelines untouched. That is required:
index candles, movers and the dashboard minichart all depend on it.

CACHING
-------
Verdicts are memoised because C1 runs per tick (~2,000 tickers/second). The
cache is invalidated automatically when the master index is rebuilt: the service
bumps a monotonic generation counter (``_sym_idx_generation``) and this module
drops every verdict when it changes. The counter replaced an earlier ``id()``
check, which keyed on a memory ADDRESS that CPython may reuse for the rebuilt
dict. The cache is also hard-capped so a pathological symbol stream cannot grow
it without bound.
"""

from __future__ import annotations

import logging
import re
import threading
from typing import Dict, Optional

logger = logging.getLogger(__name__)

#: Exchange segments that hold derivatives (options + futures).
DERIVATIVE_SEGMENTS = ("NFO", "BFO")

_MONTHS = "JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC"

#: ``<NAME><DDMMMYY><STRIKE?><CE|PE>`` or ``<NAME><DDMMMYY>FUT``.
#: Used ONLY when the instrument master cannot answer (see module docstring).
_DERIVATIVE_SHAPE = re.compile(
    r"^[A-Z0-9&\-]{1,25}\d{2}(?:" + _MONTHS + r")\d{2}\d*(?:CE|PE|FUT)$"
)

CACHE_MAX_ENTRIES = 20000

_LOCK = threading.Lock()
_CACHE: Dict[str, bool] = {}
_CACHE_SOURCE: Optional[int] = None


def _master_version() -> Optional[int]:
    """Generation of the instrument index currently loaded, or ``None``.

    PHASE 2B.1 (m5): this used to return ``id(_sym_idx)``. ``id()`` is an
    ADDRESS, and because only the integer was retained the previous dict stayed
    collectable -- CPython can hand the same address to the rebuilt index, in
    which case the memoised verdicts survived a master reload. The service now
    publishes a monotonic counter, so every rebuild is always visible here.
    An older service object without the counter falls back to ``id()``.
    """
    try:
        import angelone_service as _as_mod
        svc = getattr(_as_mod, "angelone_service", None)
        if svc is None or not getattr(svc, "_instruments_loaded", False):
            return None
        generation = getattr(svc, "_sym_idx_generation", None)
        if isinstance(generation, int):
            return generation
        return id(getattr(svc, "_sym_idx", None))
    except Exception:
        return None


def _master_verdict(symbol: str) -> Optional[bool]:
    """``True``/``False`` from the instrument master, or ``None`` if unavailable."""
    try:
        import angelone_service as _as_mod
        svc = getattr(_as_mod, "angelone_service", None)
        if svc is None or not getattr(svc, "_instruments_loaded", False):
            return None
        index = getattr(svc, "_sym_idx", None)
        if not index:
            return None
        for segment in DERIVATIVE_SEGMENTS:
            if index.get((symbol, segment)):
                return True
        return False
    except Exception:
        return None


def _normalise(ticker: str) -> str:
    return (
        ticker.strip().upper().replace(".NS", "").replace(".BO", "")
    )


def is_derivative(ticker: str) -> bool:
    """True when ``ticker`` is an NFO/BFO option or future contract.

    Unknown/blank input returns ``False`` (treated as equity) so the existing
    equity pipeline keeps its current behaviour for anything it already handles.
    """
    if not ticker or not isinstance(ticker, str):
        return False
    symbol = _normalise(ticker)
    if not symbol:
        return False

    global _CACHE_SOURCE

    with _LOCK:
        version = _master_version()
        if version != _CACHE_SOURCE:
            # The instrument index was rebuilt (or first loaded): old verdicts
            # may be wrong for newly listed contracts.
            _CACHE.clear()
            _CACHE_SOURCE = version
        cached = _CACHE.get(symbol)
        if cached is not None:
            return cached

    verdict = _master_verdict(symbol)
    if verdict is None:
        # Master unavailable -> shape is the only evidence we have.
        verdict = bool(_DERIVATIVE_SHAPE.match(symbol))
        logger.debug(
            "instrument_class: master unavailable, shape fallback says %s for %s",
            verdict, symbol,
        )
    elif verdict is False and _DERIVATIVE_SHAPE.match(symbol):
        # FAIL SAFE. The master does not contain this symbol, but it is shaped
        # exactly like an NFO/BFO contract. That combination means a stale or
        # partial master (measured on the shipped cache: real contracts such as
        # NIFTY24NOV2624000CE, BANKNIFTY26NOV2654000PE and NIFTY30NOV26FUT are
        # absent because the file predates them), not an equity that happens to
        # look like an option. Admitting it as equity would let option ticks
        # into equity candles -- the exact contamination this module prevents.
        verdict = True
        logger.debug(
            "instrument_class: %s is absent from the master but derivative-shaped "
            "-- classifying as derivative (stale master?)", symbol,
        )

    with _LOCK:
        if len(_CACHE) >= CACHE_MAX_ENTRIES:
            _CACHE.clear()
        _CACHE[symbol] = verdict
    return verdict


def classify(ticker: str) -> str:
    """``"derivative"`` or ``"equity"`` -- convenience for logs/tests."""
    return "derivative" if is_derivative(ticker) else "equity"


def is_equity(ticker: str) -> bool:
    """Inverse of :func:`is_derivative`, for readable guard conditions."""
    return not is_derivative(ticker)


def reset_cache() -> None:
    """Drop memoised verdicts (tests, and after an explicit instrument reload)."""
    global _CACHE_SOURCE
    with _LOCK:
        _CACHE.clear()
        _CACHE_SOURCE = None


def cache_info() -> Dict[str, object]:
    """Diagnostics: size, cap and which source answered."""
    with _LOCK:
        return {
            "entries": len(_CACHE),
            "max_entries": CACHE_MAX_ENTRIES,
            "master_loaded": _CACHE_SOURCE is not None,
        }


__all__ = [
    "DERIVATIVE_SEGMENTS",
    "is_derivative",
    "is_equity",
    "classify",
    "reset_cache",
    "cache_info",
]
