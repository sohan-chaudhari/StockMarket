"""Shared token-bucket limiter for AngelOne REST calls.

Phase 5 (2026-11-03). Every REST endpoint used to pace itself with ad-hoc
`sleep()` calls (0.5 s between market-data batches, 2 s between greeks/vol
surface requests, 1.5 s between candle calls). Those sleeps are per-call-site,
so two jobs running at the same time could still burst above the broker's
~3 requests/second allowance, and a single-batch call still paid the sleep.

One process-wide bucket replaces them: callers `acquire()` before a request and
the bucket paces *all* REST traffic together, never sleeping more than it needs
to. WebSocket subscriptions are not REST and do not go through this.
"""

from __future__ import annotations

import threading
import time


class RateLimiter:
    def __init__(self, rate_per_sec: float = 3.0, burst: float | None = None):
        self.rate = max(0.1, float(rate_per_sec))
        self.capacity = float(burst if burst is not None else max(1.0, self.rate))
        self._tokens = self.capacity
        self._last = time.monotonic()
        self._lock = threading.Lock()
        self.waits = 0

    def _refill(self) -> None:
        now = time.monotonic()
        elapsed = now - self._last
        if elapsed > 0:
            self._tokens = min(self.capacity, self._tokens + elapsed * self.rate)
            self._last = now

    def acquire(self, tokens: float = 1.0, timeout: float = 15.0) -> bool:
        """Block until `tokens` are available. Returns False on timeout."""
        deadline = time.monotonic() + timeout
        while True:
            with self._lock:
                self._refill()
                if self._tokens >= tokens:
                    self._tokens -= tokens
                    return True
                wait = (tokens - self._tokens) / self.rate
                self.waits += 1
            if time.monotonic() + wait > deadline:
                return False
            time.sleep(min(max(wait, 0.005), 0.25))


# Broker-side allowance used throughout this codebase (~3 requests/second).
angelone_limiter = RateLimiter(rate_per_sec=3.0, burst=3.0)
