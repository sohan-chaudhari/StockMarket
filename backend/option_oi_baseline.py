"""Start-of-day OI baseline: OI change "since the day began" for the option chain.

AngelOne's quote has today's OI but not yesterday's, so the change since the
open cannot come from one fetch. The first OI we see for a contract on a trading
day becomes its baseline (OI only moves while trading, so a fetch before or soon
after 09:15 IST is the previous close). Baselines are saved to disk per
underlying/expiry/day, so a backend restart mid-day keeps them.

Honesty rules:
  * a contract first seen later in the day gets its baseline then; the chain
    says when each day's baseline was first captured (`oi_day_baseline_at`) so
    the UI can show "since 09:16" (or "since 11:40" after a late start);
  * nothing is ever differenced across two different days.
"""
from __future__ import annotations

import json
import os
import threading
from datetime import date, datetime
from typing import Dict, Optional, Tuple

_DIR = os.getenv(
    "OPTIONS_OI_BASELINE_DIR",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "runtime", "oi_baseline"),
)
_KEEP_FILES = 40            # a few days x (2 indices x several expiries)
_lock = threading.Lock()
_mem: Dict[Tuple[str, str, str], dict] = {}


def _path(und: str, expiry: str, day: str) -> str:
    safe = "".join(c for c in und if c.isalnum())
    return os.path.join(_DIR, "%s_%s_%s.json" % (safe, expiry, day))


def _load(und: str, expiry: str, day: str) -> dict:
    key = (und, expiry, day)
    if key in _mem:
        return _mem[key]
    data = {"captured_at": None, "oi": {}}
    try:
        with open(_path(und, expiry, day)) as fh:
            loaded = json.load(fh)
        if isinstance(loaded, dict) and isinstance(loaded.get("oi"), dict):
            data = loaded
    except (OSError, ValueError):
        pass
    _mem[key] = data
    for old in list(_mem)[:-_KEEP_FILES]:
        _mem.pop(old, None)
    return data


def _save(und: str, expiry: str, day: str, data: dict) -> None:
    try:
        os.makedirs(_DIR, exist_ok=True)
        tmp = _path(und, expiry, day) + ".tmp"
        with open(tmp, "w") as fh:
            json.dump(data, fh)
        os.replace(tmp, _path(und, expiry, day))
        files = sorted((os.path.join(_DIR, f) for f in os.listdir(_DIR) if f.endswith(".json")),
                       key=os.path.getmtime)
        for f in files[:-_KEEP_FILES]:
            os.remove(f)
    except OSError:
        pass   # the baseline is a convenience; never break the chain over it


def apply(und: str, expiry: date, day: date, rows: list, now: Optional[datetime] = None) -> Optional[str]:
    """Add `oi_day_change` to every side of `rows` (in place).

    Returns the time the day's baseline was first captured ("HH:MM"), or None
    when nothing had an OI.
    """
    exp, d = expiry.isoformat(), day.isoformat()
    now = now or datetime.now()
    stamp = now.strftime("%H:%M")
    # New baselines only on a weekday before the close: after 15:30 (or at the
    # weekend) a "since 18:05" base would describe no trading at all.
    may_start = now.weekday() < 5 and (now.hour, now.minute) < (15, 30)
    with _lock:
        data = _load(und, exp, d)
        base = data["oi"]
        added = False
        for row in rows or []:
            strike = row.get("strike")
            for name, ot in (("ce", "CE"), ("pe", "PE")):
                side = row.get(name)
                if not isinstance(side, dict):
                    continue
                oi = side.get("oi")
                if oi is None or strike is None:
                    side["oi_day_change"] = None
                    continue
                k = "%s|%s" % (float(strike), ot)
                if k not in base:
                    if not may_start:
                        side["oi_day_change"] = None
                        continue
                    base[k] = int(oi)
                    added = True
                side["oi_day_change"] = int(oi) - int(base[k])
        if added:
            if not data.get("captured_at"):
                data["captured_at"] = stamp
            _save(und, exp, d, data)
        return data.get("captured_at") if base else None
