import logging

import pybreaker

from scripts.server.metrics import circuit_breaker_open

logger = logging.getLogger(__name__)

FAIL_MAX = 3
RESET_TIMEOUT = 120
HALF_OPEN_MAX = 1


class _LoggingListener(pybreaker.CircuitBreakerListener):
    def state_change(self, cb, old_state, new_state):
        is_open = 1.0 if isinstance(new_state, pybreaker.CircuitOpenState) else 0.0
        circuit_breaker_open.labels(breaker=cb.name).set(is_open)
        logger.warning(
            "Circuit breaker '%s' state change: %s -> %s",
            cb.name,
            old_state.__class__.__name__,
            new_state.__class__.__name__,
        )


_listener = _LoggingListener()

login_cb = pybreaker.CircuitBreaker(
    fail_max=FAIL_MAX, reset_timeout=RESET_TIMEOUT,
    success_threshold=HALF_OPEN_MAX, name="login",
    listeners=[_listener],
)
market_data_cb = pybreaker.CircuitBreaker(
    fail_max=FAIL_MAX, reset_timeout=RESET_TIMEOUT,
    success_threshold=HALF_OPEN_MAX, name="market_data",
    listeners=[_listener],
)
historical_data_cb = pybreaker.CircuitBreaker(
    fail_max=FAIL_MAX, reset_timeout=RESET_TIMEOUT,
    success_threshold=HALF_OPEN_MAX, name="historical_data",
    listeners=[_listener],
)

# 2026-11-03: `index_historical_data` was defined twice — once here with the
# standard 120 s reset and again at the bottom with reset_timeout=15. The second
# definition won, so every 15 s the breaker half-opened, hit AngelOne's
# "exceeding access rate" again, and re-opened. That tight loop is why the 5m
# candle pipeline never recovered during the 2026-11-03 session (today's bars
# stopped at 09:30 and the chart lost its candles). One definition, 120 s reset:
# long enough for the broker's rate-limit window to clear.
index_historical_data_cb = pybreaker.CircuitBreaker(
    fail_max=FAIL_MAX, reset_timeout=RESET_TIMEOUT,
    success_threshold=HALF_OPEN_MAX, name="index_historical_data",
    listeners=[_listener],
)
greeks_cb = pybreaker.CircuitBreaker(
    fail_max=FAIL_MAX, reset_timeout=RESET_TIMEOUT,
    success_threshold=HALF_OPEN_MAX, name="greeks",
    listeners=[_listener],
)
ltp_cb = pybreaker.CircuitBreaker(
    fail_max=FAIL_MAX, reset_timeout=RESET_TIMEOUT,
    success_threshold=HALF_OPEN_MAX, name="ltp",
    listeners=[_listener],
)

ALL_BREAKERS = {
    "login": login_cb,
    "market_data": market_data_cb,
    "historical_data": historical_data_cb,
    "index_historical_data": index_historical_data_cb,
    "greeks": greeks_cb,
    "ltp": ltp_cb,
}


def _state_name(state_obj):
    if isinstance(state_obj, pybreaker.CircuitOpenState):
        return "OPEN"
    if isinstance(state_obj, pybreaker.CircuitHalfOpenState):
        return "HALF_OPEN"
    return "CLOSED"


def get_breaker_states():
    return {
        name: cb.state.__class__.__name__.replace("Circuit", "").replace("State", "").upper()
        for name, cb in ALL_BREAKERS.items()
    }
