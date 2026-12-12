"""Boundary sanitiser for the vendored option analytics (Phase 2B).

WHY
---
The vendored modules call ``float()`` directly on chain fields, e.g.
``flow_engine.calc_pcr`` does ``int(float(o.get("oi", 0) or 0))``. A provider can
legitimately hand us ``None``, ``""`` or ``"n/a"`` for an unavailable field, and
``float("n/a")`` raises ``ValueError`` -- which would turn "we do not know this
value" into a 500.

Rather than edit the vendored code (it must stay verbatim so it can be diffed
against the source project), this module normalises at the boundary.

SEMANTICS
---------
* Missing/invalid numbers become the aggregation identity (0) **for the maths
  only**. The original rows are never mutated and the API layer still shows
  ``null`` -- a real zero stays distinguishable from "unknown" wherever it is
  displayed.
* Rows without a usable strike or option type are dropped: they cannot be placed
  in a ladder.
"""

from __future__ import annotations

from typing import Dict, Iterable, List, Optional

_VALID_TYPES = ("CE", "PE")


def _num(value) -> Optional[float]:
    """``float(value)`` or ``None`` -- never raises (bools are not numbers here)."""
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number:          # NaN
        return None
    return number


def normalise_row(row: Dict[str, object]) -> Optional[Dict[str, object]]:
    """Return a computation-safe copy of one chain row, or ``None`` to drop it."""
    if not isinstance(row, dict):
        return None
    strike = _num(row.get("strikePrice"))
    option_type = str(row.get("optionType") or "").strip().upper()
    if strike is None or strike <= 0 or option_type not in _VALID_TYPES:
        return None

    safe = dict(row)
    safe["strikePrice"] = strike
    safe["optionType"] = option_type
    for field in ("oi", "volume"):
        value = _num(row.get(field))
        safe[field] = int(value) if value is not None else 0
    for field in ("ltp", "impliedVolatility", "delta", "gamma", "theta", "vega"):
        value = _num(row.get(field))
        safe[field] = float(value) if value is not None else 0.0
    return safe


def normalise_chain(rows: Iterable[Dict[str, object]]) -> List[Dict[str, object]]:
    """Filter + coerce a whole chain so the vendored analytics cannot raise."""
    clean: List[Dict[str, object]] = []
    for row in rows or []:
        normalised = normalise_row(row)
        if normalised is not None:
            clean.append(normalised)
    return clean


__all__ = ["normalise_row", "normalise_chain"]
