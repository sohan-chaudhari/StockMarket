"""Lightweight in-process counters for the market-data fetch path.

Added 2026-11-03 (Phase 0 of the fetch-performance work). Nothing here changes
behaviour — it only records what the pipeline is doing so the later phases can
be justified with numbers instead of guesses:

  * tick throughput and queue depth      → is the worker keeping up?
  * per-tick processing time             → where does the time go?
  * REST calls per endpoint              → how close are we to the rate limit?
  * chain fetch duration                 → the 11.6 s observed on 2026-11-02
  * age of the price used for a fill     → how fresh are fills really?
  * fill-gate refusals by reason         → how often does the 2 % gate fire?

Exposed read-only through /api/health ("fetch_metrics"). Counters are
monotonic since process start; the reader derives rates from `uptime_secs`.
"""

from __future__ import annotations

import statistics
import threading
import time
from collections import deque

_REST_KEYS = ("greeks", "batch", "candle", "futures_oi", "vol_surface", "smc", "quote")


class FetchMetrics:
    def __init__(self):
        self._lock = threading.Lock()
        self._reset()

    def _reset(self) -> None:
        self.started_at = time.time()
        self.tick_batches = 0
        self.ticks = 0
        self.index_ticks = 0
        self.option_ticks = 0
        self.other_ticks = 0
        self.queue_depth = 0
        self.queue_max = 0
        self.queue_drops = 0
        self.tick_ms_total = 0.0
        self.tick_ms_max = 0.0
        self.tick_ms_samples = deque(maxlen=500)
        self.rest_calls = {k: 0 for k in _REST_KEYS}
        self.batch_tokens = 0
        self.greeks_fetch_ms = 0.0
        self.greeks_fetch_max_ms = 0.0
        self.fill_refusals: dict[str, int] = {}
        self.rejected_ticks: dict[str, int] = {}
        self.ticking_tokens: dict[str, float] = {}
        # SMC pipeline (P4)
        self.smc_computes = 0
        self.smc_cache_hits = 0
        self.smc_compute_total_ms = 0.0
        self.smc_compute_max_ms = 0.0
        # 2026-11-04 (P6): tick-thread stalls and unmonitored positions. A 9.7 s
        # stall (observed live) delays exits exactly when the market moves.
        self.tick_stall_max_ms = 0.0
        self.tick_gap_last_ms = 0.0
        self._last_batch_mono = None
        self.blind_positions = 0
        self.fill_prices = 0
        self.ltp_age_samples = deque(maxlen=500)

    # ── writers (cheap, called from hot paths) ─────────────────────────
    def observe_tick_batch(self, size: int, elapsed_ms: float,
                           index: int = 0, option: int = 0, other: int = 0,
                           in_session: bool = True) -> None:
        """Record one websocket batch.

        2026-11-04: `tick_stall_max_ms` used to record every inter-batch gap, so
        after the 15:30 close it reported the overnight silence as a "stall"
        (60 s and climbing). The caller now says whether the market is open; the
        stall high-water mark only accumulates in session, while the last gap is
        always exposed as `tick_gap_last_ms`.
        """
        now_mono = time.monotonic()
        with self._lock:
            if self._last_batch_mono is not None:
                gap_ms = (now_mono - self._last_batch_mono) * 1000.0
                self.tick_gap_last_ms = gap_ms
                if in_session and gap_ms > self.tick_stall_max_ms:
                    self.tick_stall_max_ms = gap_ms
            self._last_batch_mono = now_mono
            self.tick_batches += 1
            self.ticks += size
            self.index_ticks += index
            self.option_ticks += option
            self.other_ticks += other
            self.tick_ms_total += elapsed_ms
            if elapsed_ms > self.tick_ms_max:
                self.tick_ms_max = elapsed_ms
            if size > 0:
                self.tick_ms_samples.append(elapsed_ms / size)

    def observe_queue(self, depth: int, dropped: int = 0) -> None:
        with self._lock:
            self.queue_depth = depth
            if depth > self.queue_max:
                self.queue_max = depth
            self.queue_drops += dropped

    def incr_rest(self, name: str, n: int = 1, tokens: int = 0) -> None:
        with self._lock:
            if name in self.rest_calls:
                self.rest_calls[name] += n
            if tokens:
                self.batch_tokens += tokens

    def set_greeks_fetch_ms(self, ms: float) -> None:
        with self._lock:
            self.greeks_fetch_ms = ms
            if ms > self.greeks_fetch_max_ms:
                self.greeks_fetch_max_ms = ms

    def incr_fill_refusal(self, reason: str) -> None:
        with self._lock:
            self.fill_refusals[reason] = self.fill_refusals.get(reason, 0) + 1

    def incr_rejected_tick(self, reason: str) -> None:
        """Count ticks discarded by a sanity guard (e.g. a stale index snapshot)."""
        with self._lock:
            self.rejected_ticks[reason] = self.rejected_ticks.get(reason, 0) + 1

    def note_option_tick(self, token: str, now: float) -> None:
        """Record that *token* ticked (used to measure subscription coverage)."""
        self.ticking_tokens[token] = now

    # ── SMC (2026-11-03, P4) ──────────────────────────────────────────
    def observe_smc_compute(self, ms: float) -> None:
        """One SMCExtractor.extract_all run (the expensive part of the pipeline)."""
        with self._lock:
            self.smc_computes += 1
            self.smc_compute_total_ms += ms
            self.smc_compute_max_ms = max(self.smc_compute_max_ms, ms)

    def set_blind_positions(self, n: int) -> None:
        """How many open positions currently have no usable price (P3)."""
        with self._lock:
            self.blind_positions = int(n)

    def incr_smc_cache_hit(self) -> None:
        """A refresh where the last bar was unchanged, so extraction was skipped."""
        with self._lock:
            self.smc_cache_hits += 1

    def observe_fill(self, ltp_age_secs: float | None) -> None:
        with self._lock:
            self.fill_prices += 1
            if ltp_age_secs is not None:
                self.ltp_age_samples.append(float(ltp_age_secs))

    # ── reader ────────────────────────────────────────────────────────
    def snapshot(self) -> dict:
        with self._lock:
            uptime = max(0.001, time.time() - self.started_at)
            samples = sorted(self.tick_ms_samples)
            ages = sorted(self.ltp_age_samples)

            def _pct(vals, p):
                if not vals:
                    return None
                idx = min(len(vals) - 1, max(0, int(round((p / 100.0) * (len(vals) - 1)))))
                return round(vals[idx], 3)

            _now = time.time()
            _ticking = sum(1 for t in self.ticking_tokens.values() if _now - t <= 60)

            return {
                "uptime_secs": round(uptime, 1),
                "ticks": self.ticks,
                "ticks_per_sec": round(self.ticks / uptime, 2),
                "tick_batches": self.tick_batches,
                "index_ticks": self.index_ticks,
                "option_ticks": self.option_ticks,
                "other_ticks": self.other_ticks,
                "queue_depth": self.queue_depth,
                "queue_max": self.queue_max,
                "queue_drops": self.queue_drops,
                "tick_ms_avg": round(self.tick_ms_total / max(1, self.tick_batches), 3),
                "tick_ms_max": round(self.tick_ms_max, 3),
                "tick_ms_per_tick_p50": _pct(samples, 50),
                "tick_ms_per_tick_p99": _pct(samples, 99),
                "rest_calls": dict(self.rest_calls),
                "rest_calls_per_min": round(sum(self.rest_calls.values()) / uptime * 60, 2),
                "batch_tokens_last": self.batch_tokens,
                "greeks_fetch_ms": round(self.greeks_fetch_ms, 1),
                "greeks_fetch_max_ms": round(self.greeks_fetch_max_ms, 1),
                "fill_prices": self.fill_prices,
                "fill_refusals": dict(self.fill_refusals),
                "rejected_ticks": dict(self.rejected_ticks),
                # Subscription coverage: how many distinct option contracts
                # actually delivered a tick recently (2026-11-03).
                "option_tokens_ticking_60s": _ticking,
                "option_tokens_seen": len(self.ticking_tokens),
                # SMC pipeline: how often the extractor actually runs, how long it
                # takes, and how much of the refresh work a cache hit absorbed.
                "smc_computes": self.smc_computes,
                "smc_cache_hits": self.smc_cache_hits,
                "smc_cache_hit_pct": round(
                    100.0 * self.smc_cache_hits / max(1, self.smc_cache_hits + self.smc_computes), 1
                ),
                "smc_compute_ms_avg": round(
                    self.smc_compute_total_ms / max(1, self.smc_computes), 1
                ),
                "smc_compute_ms_max": round(self.smc_compute_max_ms, 1),
                "tick_stall_max_ms": round(self.tick_stall_max_ms, 1),
                "tick_gap_last_ms": round(self.tick_gap_last_ms, 1),
                "blind_positions": self.blind_positions,
                "fill_ltp_age_p50": _pct(ages, 50),
                "fill_ltp_age_p99": _pct(ages, 99),
                "fill_ltp_age_mean": round(statistics.fmean(ages), 2) if ages else None,
            }


fetch_metrics = FetchMetrics()
