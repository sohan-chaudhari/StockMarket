"""
Technical Signals engine — candlestick pattern detection and moving-average
crossovers computed purely from OHLC candle data (no DB, no network, no
Flask). Matches Sensibull's "Technical Signals" feature: per-symbol
bullish/bearish classification from classic candlestick patterns (Doji,
Hammer, Shooting Star, Engulfing, Morning/Evening Star) plus 20/50 and
50/200 DMA golden-cross / death-cross detection.

Callers (a Flask route) are expected to fetch real OHLC candles (e.g. via
db.get_optimized_ohlc) and pass them into compute_signal_summary as a list
of dicts sorted ascending by time: {"time": ..., "open": float,
"high": float, "low": float, "close": float, "volume": float (optional)}.

All functions are pure and defensive: they never raise on empty, short, or
degenerate (high == low) input — they simply return empty/None results.
"""

from collections import defaultdict
from datetime import datetime

# Above this many input candles, compute_signal_summary assumes the caller
# handed us raw minute-level ticks (e.g. 180 days of 1-min bars can be
# ~15000 rows) and resamples to 15-minute bars before pattern/MA detection,
# since candlestick patterns and DMA crossovers are conventionally read on
# coarser bars, not on raw intraday noise.
_RESAMPLE_THRESHOLD = 2000
_RESAMPLE_INTERVAL_MINUTES = 15

_BULLISH_PATTERNS = {"HAMMER", "BULLISH_ENGULFING", "MORNING_STAR"}
_BEARISH_PATTERNS = {"SHOOTING_STAR", "BEARISH_ENGULFING", "EVENING_STAR"}


def _to_datetime(value):
    """Best-effort conversion of a candle's 'time' field to a datetime for
    bucketing. Accepts datetime objects, epoch seconds/millis, or ISO-ish
    strings. Falls back to returning the raw value unchanged if unparsable
    (still usable as a dict key, just not bucketable by minute math)."""
    if isinstance(value, datetime):
        return value
    if isinstance(value, (int, float)):
        # Heuristic: treat > 10^12 as milliseconds since epoch.
        ts = value / 1000.0 if value > 1e12 else value
        try:
            return datetime.fromtimestamp(ts)
        except (ValueError, OSError, OverflowError):
            return value
    if isinstance(value, str):
        for fmt in (None, "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d"):
            try:
                if fmt is None:
                    return datetime.fromisoformat(value.replace("Z", "+00:00"))
                return datetime.strptime(value, fmt)
            except ValueError:
                continue
    return value


def resample_candles(candles: list, interval_minutes: int) -> list:
    """Resample raw OHLC candles into larger bars by grouping timestamps
    into `interval_minutes`-wide buckets. open=first, high=max, low=min,
    close=last, volume=sum (if present). Assumes `candles` is sorted
    ascending by time; if it isn't, sort order within a bucket is not
    guaranteed and open/close may be wrong — callers should pre-sort.

    Returns a list of resampled bars, ascending by bucket start time, using
    the bucket's start timestamp as "time" (or the original time value for
    unparsable/non-numeric timestamps, in which case grouping degrades to
    "no grouping" — each candle becomes its own bucket).
    """
    if not candles or interval_minutes is None or interval_minutes <= 0:
        return list(candles) if candles else []

    buckets: dict = {}
    order: list = []

    for c in candles:
        raw_time = c.get("time")
        dt = _to_datetime(raw_time)

        if isinstance(dt, datetime):
            epoch_minutes = dt.timestamp() / 60.0
            bucket_index = int(epoch_minutes // interval_minutes)
            bucket_start = datetime.fromtimestamp(bucket_index * interval_minutes * 60.0)
            bucket_key = bucket_start
        else:
            # Unparsable timestamp — fall back to treating each raw value as
            # its own bucket key so we don't silently merge unrelated rows.
            bucket_key = raw_time
            bucket_start = raw_time

        if bucket_key not in buckets:
            buckets[bucket_key] = {
                "time": bucket_start,
                "open": c.get("open"),
                "high": c.get("high"),
                "low": c.get("low"),
                "close": c.get("close"),
                "volume": c.get("volume", 0) or 0,
            }
            order.append(bucket_key)
        else:
            b = buckets[bucket_key]
            high = c.get("high")
            low = c.get("low")
            if high is not None and (b["high"] is None or high > b["high"]):
                b["high"] = high
            if low is not None and (b["low"] is None or low < b["low"]):
                b["low"] = low
            b["close"] = c.get("close")
            if "volume" in c and c.get("volume") is not None:
                b["volume"] = (b.get("volume") or 0) + c.get("volume")

    return [buckets[k] for k in order]


def _safe_range(candle: dict):
    """Return (body, rng, upper_wick, lower_wick) for a candle, guarding
    against high == low (zero range) and missing values. Returns None if
    the candle is missing required OHLC fields."""
    o, h, l, c = candle.get("open"), candle.get("high"), candle.get("low"), candle.get("close")
    if o is None or h is None or l is None or c is None:
        return None
    rng = h - l
    body = abs(c - o)
    upper_wick = h - max(o, c)
    lower_wick = min(o, c) - l
    return body, rng, upper_wick, lower_wick


def _is_doji(candle: dict) -> bool:
    parts = _safe_range(candle)
    if parts is None:
        return False
    body, rng, _, _ = parts
    if rng <= 0:
        return False
    return body <= 0.1 * rng


def _is_hammer(candle: dict) -> bool:
    parts = _safe_range(candle)
    if parts is None:
        return False
    body, rng, upper_wick, lower_wick = parts
    if rng <= 0:
        return False
    if body <= 0:
        # Treat a zero-body bar as not a hammer (it's a doji, handled
        # separately) to avoid divide-by-zero on the wick ratio checks.
        return False
    return lower_wick >= 2 * body and upper_wick <= 0.3 * body


def _is_shooting_star(candle: dict) -> bool:
    parts = _safe_range(candle)
    if parts is None:
        return False
    body, rng, upper_wick, lower_wick = parts
    if rng <= 0:
        return False
    if body <= 0:
        return False
    return upper_wick >= 2 * body and lower_wick <= 0.3 * body


def _is_downtrend(candles: list, index: int, lookback: int = 3) -> bool:
    """True if the `lookback` closes ending at (but not including) `index`
    are strictly decreasing. Requires at least `lookback` prior candles."""
    if index < lookback:
        return False
    closes = [candles[i].get("close") for i in range(index - lookback, index)]
    if any(v is None for v in closes):
        return False
    return all(closes[i] > closes[i + 1] for i in range(len(closes) - 1))


def _is_uptrend(candles: list, index: int, lookback: int = 3) -> bool:
    if index < lookback:
        return False
    closes = [candles[i].get("close") for i in range(index - lookback, index)]
    if any(v is None for v in closes):
        return False
    return all(closes[i] < closes[i + 1] for i in range(len(closes) - 1))


def _is_bullish(candle: dict) -> bool:
    o, c = candle.get("open"), candle.get("close")
    return o is not None and c is not None and c > o


def _is_bearish(candle: dict) -> bool:
    o, c = candle.get("open"), candle.get("close")
    return o is not None and c is not None and c < o


def _is_bullish_engulfing(prev: dict, cur: dict) -> bool:
    if not _is_bearish(prev) or not _is_bullish(cur):
        return False
    return cur.get("open") <= prev.get("close") and cur.get("close") >= prev.get("open")


def _is_bearish_engulfing(prev: dict, cur: dict) -> bool:
    if not _is_bullish(prev) or not _is_bearish(cur):
        return False
    return cur.get("open") >= prev.get("close") and cur.get("close") <= prev.get("open")


def _is_morning_star(c1: dict, c2: dict, c3: dict) -> bool:
    """c1 bearish, c2 small-body gapping down from c1, c3 bullish closing
    above the midpoint of c1's body."""
    if not _is_bearish(c1) or not _is_bullish(c3):
        return False
    parts2 = _safe_range(c2)
    parts1 = _safe_range(c1)
    if parts2 is None or parts1 is None:
        return False
    body2, rng2, _, _ = parts2
    if rng2 <= 0 and c1.get("high") == c1.get("low"):
        # Degenerate all-flat data; nothing meaningful to detect.
        pass
    # Small body on candle 2 (indecision), relative to candle 1's range.
    body1, rng1, _, _ = parts1
    if rng1 <= 0:
        return False
    if body2 > 0.3 * rng1:
        return False
    # Gap down: candle 2's body is below candle 1's body.
    c1_body_low = min(c1.get("open"), c1.get("close"))
    c2_body_high = max(c2.get("open"), c2.get("close"))
    if c2_body_high >= c1_body_low:
        return False
    c1_midpoint = (c1.get("open") + c1.get("close")) / 2.0
    return c3.get("close") > c1_midpoint


def _is_evening_star(c1: dict, c2: dict, c3: dict) -> bool:
    if not _is_bullish(c1) or not _is_bearish(c3):
        return False
    parts2 = _safe_range(c2)
    parts1 = _safe_range(c1)
    if parts2 is None or parts1 is None:
        return False
    body2, _, _, _ = parts2
    body1, rng1, _, _ = parts1
    if rng1 <= 0:
        return False
    if body2 > 0.3 * rng1:
        return False
    c1_body_high = max(c1.get("open"), c1.get("close"))
    c2_body_low = min(c2.get("open"), c2.get("close"))
    if c2_body_low <= c1_body_high:
        return False
    c1_midpoint = (c1.get("open") + c1.get("close")) / 2.0
    return c3.get("close") < c1_midpoint


def detect_candlestick_patterns(candles: list) -> list:
    """Scan an ascending-time-ordered list of OHLC bars for classic
    candlestick patterns. Returns a list of events (in the same order the
    patterns were found, i.e. ascending by index):
    {"time", "pattern", "bias", "strength", "index"}.

    Multi-candle patterns (engulfing = 2 bars, star patterns = 3 bars) are
    reported at the index of the LAST candle in the pattern, matching how a
    trader would read "today's candle confirms an engulfing/star pattern".
    """
    if not candles:
        return []

    events = []
    n = len(candles)

    for i, candle in enumerate(candles):
        parts = _safe_range(candle)
        if parts is None:
            continue
        body, rng, upper_wick, lower_wick = parts

        # --- Single-candle patterns ---
        # Hammer/shooting-star are checked before doji: both are, by
        # definition, small-body candles too, but they carry a directional
        # wick signature (and require a preceding trend) that makes them
        # more specific/informative than a plain doji, so they take
        # precedence when a candle happens to satisfy both shapes.
        if _is_hammer(candle) and _is_downtrend(candles, i):
            ratio = lower_wick / body if body > 0 else 0
            strength = max(0.3, min(1.0, ratio / 5.0))
            events.append({
                "time": candle.get("time"), "pattern": "HAMMER", "bias": "BULLISH",
                "strength": round(strength, 2), "index": i,
            })
        elif _is_shooting_star(candle) and _is_uptrend(candles, i):
            ratio = upper_wick / body if body > 0 else 0
            strength = max(0.3, min(1.0, ratio / 5.0))
            events.append({
                "time": candle.get("time"), "pattern": "SHOOTING_STAR", "bias": "BEARISH",
                "strength": round(strength, 2), "index": i,
            })
        elif _is_doji(candle):
            strength = 1.0 if rng <= 0 else max(0.0, min(1.0, 1.0 - (body / (0.1 * rng)))) if body <= 0.1 * rng else 0.0
            events.append({
                "time": candle.get("time"), "pattern": "DOJI", "bias": "NEUTRAL",
                "strength": round(max(0.3, min(1.0, strength if rng > 0 else 1.0)), 2),
                "index": i,
            })

        # --- Two-candle patterns ---
        if i >= 1:
            prev = candles[i - 1]
            if _is_bullish_engulfing(prev, candle):
                prev_parts = _safe_range(prev)
                cur_parts = _safe_range(candle)
                if prev_parts and cur_parts and prev_parts[0] > 0:
                    strength = max(0.3, min(1.0, cur_parts[0] / prev_parts[0] / 2.0))
                else:
                    strength = 0.5
                events.append({
                    "time": candle.get("time"), "pattern": "BULLISH_ENGULFING", "bias": "BULLISH",
                    "strength": round(strength, 2), "index": i,
                })
            elif _is_bearish_engulfing(prev, candle):
                prev_parts = _safe_range(prev)
                cur_parts = _safe_range(candle)
                if prev_parts and cur_parts and prev_parts[0] > 0:
                    strength = max(0.3, min(1.0, cur_parts[0] / prev_parts[0] / 2.0))
                else:
                    strength = 0.5
                events.append({
                    "time": candle.get("time"), "pattern": "BEARISH_ENGULFING", "bias": "BEARISH",
                    "strength": round(strength, 2), "index": i,
                })

        # --- Three-candle patterns ---
        if i >= 2:
            c1, c2, c3 = candles[i - 2], candles[i - 1], candle
            if _is_morning_star(c1, c2, c3):
                events.append({
                    "time": candle.get("time"), "pattern": "MORNING_STAR", "bias": "BULLISH",
                    "strength": 0.8, "index": i,
                })
            elif _is_evening_star(c1, c2, c3):
                events.append({
                    "time": candle.get("time"), "pattern": "EVENING_STAR", "bias": "BEARISH",
                    "strength": 0.8, "index": i,
                })

    return events


def _sma_series(closes: list, window: int) -> list:
    """Return a list the same length as `closes`, where index i holds the
    simple moving average of closes[i-window+1 : i+1], or None where there
    aren't yet `window` prior values."""
    n = len(closes)
    result = [None] * n
    if window <= 0 or n < window:
        return result
    running_sum = sum(closes[:window])
    result[window - 1] = running_sum / window
    for i in range(window, n):
        running_sum += closes[i] - closes[i - window]
        result[i] = running_sum / window
    return result


def detect_ma_crossovers(candles: list, short_window: int = 20, long_window: int = 50) -> list:
    """Compute SMAs of `close` over short_window/long_window bars and emit
    an event only on the bar where short_ma crosses long_ma (sign change of
    short_ma - long_ma between consecutive bars). Returns [] if there is
    insufficient data (fewer bars than long_window, or fewer than 2 bars
    with both MAs defined)."""
    if not candles or short_window <= 0 or long_window <= 0:
        return []
    if len(candles) < long_window:
        return []

    closes = [c.get("close") for c in candles]
    if any(v is None for v in closes):
        # Missing close values make MA math unreliable; bail out cleanly.
        return []

    short_ma = _sma_series(closes, short_window)
    long_ma = _sma_series(closes, long_window)

    events = []
    prev_diff = None
    for i in range(len(candles)):
        if short_ma[i] is None or long_ma[i] is None:
            continue
        diff = short_ma[i] - long_ma[i]
        if prev_diff is not None:
            if prev_diff <= 0 and diff > 0:
                events.append({
                    "time": candles[i].get("time"), "type": "GOLDEN_CROSS",
                    "short_ma": round(short_ma[i], 4), "long_ma": round(long_ma[i], 4),
                })
            elif prev_diff >= 0 and diff < 0:
                events.append({
                    "time": candles[i].get("time"), "type": "DEATH_CROSS",
                    "short_ma": round(short_ma[i], 4), "long_ma": round(long_ma[i], 4),
                })
        prev_diff = diff

    return events


def _empty_summary() -> dict:
    return {
        "latest_patterns": [],
        "latest_crossovers": [],
        "overall_bias": "NEUTRAL",
        "ma_20": None,
        "ma_50": None,
        "ma_200": None,
        "candle_count": 0,
        "last_close": None,
        "timeframe": None,
    }


def compute_signal_summary(candles: list) -> dict:
    """Top-level aggregator: resamples raw minute-tick input to 15-minute
    bars if it looks like a large intraday pull (> _RESAMPLE_THRESHOLD
    candles — patterns/MAs are conventionally read on coarser bars, not
    raw ticks), then runs pattern + crossover detection and returns a
    single summary dict. Never raises — degrades to an empty/None-filled
    summary on bad input.
    """
    if not candles:
        return _empty_summary()

    try:
        working = list(candles)
        was_resampled = len(working) > _RESAMPLE_THRESHOLD
        if was_resampled:
            working = resample_candles(working, _RESAMPLE_INTERVAL_MINUTES)
        timeframe = f"{_RESAMPLE_INTERVAL_MINUTES}m" if was_resampled else "5m"

        if not working:
            return _empty_summary()

        patterns = detect_candlestick_patterns(working)
        crossovers_20_50 = detect_ma_crossovers(working, 20, 50)
        crossovers_50_200 = detect_ma_crossovers(working, 50, 200)

        all_crossovers = sorted(
            crossovers_20_50 + crossovers_50_200,
            key=lambda e: e.get("index", 0) if "index" in e else 0,
        )
        # detect_ma_crossovers doesn't carry an index, so instead rely on
        # original list order per window-pair merged by time; both lists
        # are already ascending, so a stable merge on time keeps ordering
        # correct as long as "time" is orderable. Fall back to concatenation
        # order if times aren't comparable.
        try:
            all_crossovers = sorted(crossovers_20_50 + crossovers_50_200, key=lambda e: e["time"])
        except TypeError:
            all_crossovers = crossovers_20_50 + crossovers_50_200

        latest_patterns = list(reversed(patterns[-5:]))
        latest_crossovers = list(reversed(all_crossovers[-3:]))

        closes = [c.get("close") for c in working if c.get("close") is not None]
        ma_20 = ma_50 = ma_200 = None
        if len(closes) >= 20:
            ma_20 = round(sum(closes[-20:]) / 20, 4)
        if len(closes) >= 50:
            ma_50 = round(sum(closes[-50:]) / 50, 4)
        if len(closes) >= 200:
            ma_200 = round(sum(closes[-200:]) / 200, 4)

        # Majority vote: biases of the 3 most recent patterns + the
        # direction of the most recent crossover (GOLDEN_CROSS=BULLISH,
        # DEATH_CROSS=BEARISH).
        votes = [p["bias"] for p in latest_patterns[:3]]
        if latest_crossovers:
            votes.append("BULLISH" if latest_crossovers[0]["type"] == "GOLDEN_CROSS" else "BEARISH")

        bullish_votes = votes.count("BULLISH")
        bearish_votes = votes.count("BEARISH")
        if bullish_votes > bearish_votes:
            overall_bias = "BULLISH"
        elif bearish_votes > bullish_votes:
            overall_bias = "BEARISH"
        else:
            overall_bias = "NEUTRAL"

        return {
            "latest_patterns": latest_patterns,
            "latest_crossovers": latest_crossovers,
            "overall_bias": overall_bias,
            "ma_20": ma_20,
            "ma_50": ma_50,
            "ma_200": ma_200,
            "candle_count": len(working),
            "last_close": closes[-1] if closes else None,
            "timeframe": timeframe,
        }
    except Exception:
        # Defensive top-level guard: this function must never raise,
        # regardless of how malformed the input candles are.
        return _empty_summary()
