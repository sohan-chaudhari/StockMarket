"""Universal invariant checkers for soak tests.

Each function accepts (cache, ctx) and returns list[str] of violations.
The ctx dict tracks cross-cycle state (previous values, counters).
"""

from __future__ import annotations

import math

FVG_VALID = {
    "ACTIVE": {"ACTIVE", "PROBED", "MITIGATED"},
    "PROBED": {"PROBED", "MITIGATED", "ACTIVE"},
    "MITIGATED": {"MITIGATED"},
}


def check_daily_range(cache, ctx):
    """Invariant 1: daily_high >= daily_low."""
    if cache.nifty_daily_high < cache.nifty_daily_low:
        return [f"daily_high ({cache.nifty_daily_high}) < daily_low ({cache.nifty_daily_low})"]
    return []


def check_range_monotonic(cache, ctx):
    """Invariant 2: daily_high non-decreasing, daily_low non-increasing."""
    prev = ctx.get("_range")
    if prev and prev.get("date") == cache.nifty_daily_date:
        errs = []
        if cache.nifty_daily_high < prev["high"]:
            errs.append(f"daily_high decreased: {prev['high']} -> {cache.nifty_daily_high}")
        if cache.nifty_daily_low > prev.get("low", float("inf")):
            errs.append(f"daily_low increased: {prev['low']} -> {cache.nifty_daily_low}")
        if errs:
            return errs
    ctx["_range"] = {"date": cache.nifty_daily_date,
                     "high": cache.nifty_daily_high,
                     "low": cache.nifty_daily_low}
    return []


def check_fvg_status(cache, ctx):
    """Invariant 3: FVG live_status transitions are valid (ACTIVE->PROBED->MITIGATED)."""
    errs = []
    for fvg in (cache.latest_smc or {}).get("fvgs", []):
        key = (fvg.get("top"), fvg.get("bottom"), fvg.get("type"))
        new = fvg.get("live_status", "ACTIVE")
        old = ctx.setdefault("_fvg", {}).get(key)
        if old and new != old and new not in FVG_VALID.get(old, set()):
            errs.append(f"FVG {key}: {old} -> {new} (invalid)")
        ctx["_fvg"][key] = new
    return errs


def check_tier_oscillation(cache, ctx):
    """Invariant 4: Tier flips <= 3 in last 20 cycles."""
    logs = cache.decision_logs or []
    if len(logs) < 3:
        return []
    recent = [row.get("tier_assigned", "NO_TRADE") for row in logs[:20]]
    flips = sum(1 for i in range(1, len(recent)) if recent[i] != recent[i-1])
    if flips > 3:
        return [f"Tier flipped {flips}x in {len(recent)} cycles (max 3)"]
    return []


def check_no_nan(cache, ctx):
    """Invariant 5: All decision_log scores are finite, no NaN/Inf."""
    errs = []
    for i, log in enumerate(cache.decision_logs or []):
        for key in ("score", "theta_score"):
            v = log.get(key, 0)
            if not isinstance(v, (int, float)) or math.isnan(v) or math.isinf(v):
                errs.append(f"decision_log[{i}].{key} = {v}")
                break
    return errs


def check_ltp_positive(cache, ctx):
    """Invariant 6: Greeks chain items with websocket_ts have LTP > 0."""
    errs = []
    for item in cache.greeks_chain or []:
        if "websocket_ts" in item:
            ltp = item.get("ltp", 0)
            if ltp <= 0:
                errs.append(f"WS token {item.get('strikePrice')} {item.get('optionType')} ltp={ltp}")
                break
    return errs


def check_timestamps_forward(cache, ctx):
    """Invariant 7: OHLC timestamps strictly increasing."""
    df = cache.nifty_ohlc
    if df.empty or "time" not in df.columns:
        return []
    ts = df["time"]
    errs = []
    if not ts.is_monotonic_increasing:
        errs.append("nifty_ohlc timestamps not increasing")
    if ts.duplicated().any():
        errs.append("nifty_ohlc duplicate timestamps")
    return errs


def check_exhaustion_boundary(cache, ctx):
    """Invariant 8: Exhaustion status consistent with ADX."""
    sig = cache.latest_signal or {}
    bd = sig.get("breakdown", {})
    status = bd.get("exhaustion_status", "")
    adx = bd.get("adx", 0)
    if not status or adx <= 0:
        return []
    if status == "RANGING" and adx > 25:
        return [f"RANGING but ADX={adx:.1f}"]
    if status == "TRENDING" and adx < 22:
        return [f"TRENDING but ADX={adx:.1f}"]
    if status == "EXHAUSTION" and adx < 42:
        return [f"EXHAUSTION but ADX={adx:.1f}"]
    return []


def check_oi_thresholds(cache, ctx):
    """Invariant 9: OI wall thresholds use 8x multiplier."""
    errs = []
    oi = cache.oi_microstructure or {}
    for wt in ("call_walls", "put_walls"):
        for wall in oi.get(wt, []):
            pct = wall.get("threshold_pct", 0)
            if pct > 0 and pct < 7:
                errs.append(f"OI wall threshold {pct}% < 8x expected")
                break
    return errs


def check_sse_event(cache, ctx):
    """Invariant 10: SSE event was set after WS tick."""
    if ctx.get("_tick_this_cycle") and not ctx.get("_sse_was_set", False):
        return ["SSE event was NOT set after WS tick"]
    return []


def check_memory_bounds(cache, ctx):
    """Invariant 11: Collections stay within bounded size."""
    limits = [
        ("token_map", len(cache.token_map), 200),
        ("live_prices", len(cache.live_prices), 300),
        ("options_ohlc", len(cache.options_ohlc), 300),
        ("options_smc", len(cache.options_smc), 300),
        ("decision_logs", len(cache.decision_logs), 52),
    ]
    errs = [f"{n}={v} > {limit}" for n, v, limit in limits if v > limit]
    return errs


def check_lock_health(cache, ctx):
    """Invariant 12: cache.lock never blocks > 100ms."""
    lock = cache.lock
    if not lock.acquire(timeout=0.1):
        return ["cache.lock held > 100ms"]
    lock.release()
    return []


def check_no_exceptions(cache, ctx):
    """Invariant 13: No logger.error with traceback logged this cycle."""
    errs = ctx.get("_logged_errors", [])
    if errs:
        return [f"{len(errs)} errors: {errs[-1][:100]}"]
    return []


def check_dedup(cache, ctx):
    """Invariant 14: DB dedup keys called at most once per cycle."""
    counts = ctx.get("_db_calls", {})
    errs = []
    for method in ("insert_signal_archive",):
        keys = counts.get(method, [])
        seen = set()
        for k in keys:
            if k in seen:
                errs.append(f"DB {method} duplicate key: {k}")
                break
            seen.add(k)
    return errs


def check_ws_ltp_preserved(cache, ctx):
    """Invariant 15: WS-updated LTPs survive _fetch_greeks merge."""
    ws_map = ctx.get("_ws_ltp", {})
    if not ws_map:
        return []
    for item in cache.greeks_chain or []:
        key = (item.get("strikePrice"), item.get("optionType"))
        if key in ws_map:
            expected = ws_map[key]
            actual = item.get("ltp", 0)
            if abs(actual - expected) > 0.5:
                return [f"WS LTP lost for {key}: expected {expected}, got {actual}"]
    return []


def check_regime_override(cache, ctx):
    """Invariant 16: No THETA_CE theta when BULLISH + ADX > 25."""
    sig = cache.latest_signal or {}
    bd = sig.get("breakdown", {})
    rname = (bd.get("regime_name") or "").upper()
    adx = bd.get("adx", 0)
    tier = sig.get("tier", "")
    sdir = sig.get("signal", "")
    if "BULLISH" in rname and adx > 25 and sdir == "THETA_CE" and "THETA" in tier:
        return [f"THETA_CE theta during BULLISH+ADX={adx:.1f}: {sdir}"]
    return []


def check_cooldowns_advance(cache, ctx):
    """Invariant 17: Cooldown timestamps monotonically increase."""
    prev = ctx.get("_cooldowns", {})
    errs = []
    for key, cur in cache.cooldowns.items():
        if key in prev and prev[key] is not None and cur is not None and cur < prev[key]:
            errs.append(f"cooldown '{key}' went backward: {prev[key]} -> {cur}")
    ctx["_cooldowns"] = dict(cache.cooldowns)
    return errs


# Registry — ordered by dependency (no inter-check dependencies)
ALL_INVARIANTS = [
    check_daily_range,
    check_range_monotonic,
    check_fvg_status,
    check_tier_oscillation,
    check_no_nan,
    check_ltp_positive,
    check_timestamps_forward,
    check_exhaustion_boundary,
    check_oi_thresholds,
    check_sse_event,
    check_memory_bounds,
    check_lock_health,
    check_no_exceptions,
    check_dedup,
    check_ws_ltp_preserved,
    check_regime_override,
    check_cooldowns_advance,
]


def check_all(cache, ctx) -> list[tuple[str, list[str]]]:
    """Run all invariants. Returns [(name, [violations]), ...] for failures."""
    return [(fn.__name__, fn(cache, ctx)) for fn in ALL_INVARIANTS]
