"""Background candle warmer for option contracts (Phase 2C.5).

WHY
---
Storing contract candles only helps a contract somebody has already opened. The
broker's historical quota is account-wide, the *user* slot is 1-per-20s, and the
shared path queues behind the equity backfill, so a cold contract opened during
market hours can fail with "priority slot busy" -- exactly what a visitor sees as
"No candles shown".

This module fills that gap ahead of time: while a chain is on screen, the handful
of contracts around ATM are fetched in the BACKGROUND, on the shared (non-user)
path, paced, and persisted. When the visitor then clicks one, it is already a
database read.

It is deliberately timid:

* only contracts somebody is actually looking at (the watched chain window),
* only a small band around ATM (the strikes people click),
* only contracts with nothing stored yet,
* one contract per ``_PACE_SEC`` (default 25s) on a single worker thread,
* never the user's priority slot, so a warm-up can never make a *click* fail.
"""

from __future__ import annotations

import logging
import queue
import threading
import time
from typing import Iterable, Set

logger = logging.getLogger(__name__)

_PACE_SEC = 45.0
_queue: "queue.Queue[str]" = queue.Queue(maxsize=256)
_queued: Set[str] = set()
_lock = threading.Lock()
_worker: threading.Thread = None
_stats = {"warmed": 0, "failed": 0, "skipped": 0}


def _already_stored(symbol: str) -> bool:
    try:
        import option_candles as oc
        contract = oc.resolve_contract(symbol)
        import option_candle_store as store
        return store.newest(contract.token, "5m") is not None
    except Exception:
        return False


def _run() -> None:
    while True:
        symbol = _queue.get()
        try:
            with _lock:
                _queued.discard(symbol)
            # If the account-wide cooldown is hot, do NOT add pressure -- the
            # warmer exists to help real clicks, not to compete with them.
            import historical_service as _hist
            if _hist.rate_limit_backoff_remaining() > 0:
                _stats["skipped"] += 1
                continue
            if _already_stored(symbol):
                _stats["skipped"] += 1
                continue
            import option_candles as oc
            import option_candle_store as store
            contract = oc.resolve_contract(symbol)
            rows = oc._fetch_for_warmup(contract, "5m", 5, priority=False)
            if rows:
                store.write(contract, "5m", rows)
                _stats["warmed"] += 1
                logger.info("[OptionWarm] %s stored %d bars", symbol, len(rows))
            else:
                _stats["failed"] += 1
        except Exception as exc:
            _stats["failed"] += 1
            logger.info("[OptionWarm] %s skipped: %s", symbol, exc)
        finally:
            _queue.task_done()
            time.sleep(_PACE_SEC)


def _ensure_worker() -> None:
    global _worker
    with _lock:
        if _worker is None or not _worker.is_alive():
            _worker = threading.Thread(target=_run, daemon=True, name="option-warm")
            _worker.start()


def enqueue(symbols: Iterable[str]) -> int:
    """Add contracts to warm. Duplicates and stored ones are cheap to re-add."""
    _ensure_worker()
    added = 0
    for symbol in symbols or []:
        symbol = str(symbol or "").strip().upper()
        if not symbol:
            continue
        with _lock:
            if symbol in _queued:
                continue
            _queued.add(symbol)
        try:
            _queue.put_nowait(symbol)
            added += 1
        except queue.Full:
            with _lock:
                _queued.discard(symbol)
            break
    return added


def stats() -> dict:
    with _lock:
        return {"queued": _queue.qsize(), "warm_thread": bool(_worker and _worker.is_alive()),
                **_stats}


__all__ = ["enqueue", "stats"]
