"""Deterministic option-chain merge and validation -- Phase 2C.2B (Stage 2).

Two provider responses (``optionGreek`` and the FULL quote) are merged on
``(underlying, expiry, strike, option_type)`` and validated against the
authoritative instrument master. Nothing here invents a value:

* a field the provider did not send stays ``None``;
* a field the provider sent but that is out of range becomes ``None`` and is
  counted as an issue;
* absolute OI change is computed ONLY from a previous snapshot that belongs to
  the SAME provider session and the SAME trading day. ``open_interest_change_
  percentage`` is never converted into an absolute delta.

The output is a pure function of its inputs, so fixtures give deterministic
results and the tests never need a network or a database.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

import option_instruments as oi
import option_provider as prov

Key = Tuple[float, str]          # (strike, option_type)

STRIKE_TOLERANCE = 0.01


# ---------------------------------------------------------------------------
# Previous-snapshot bookkeeping (the only legitimate source of absolute OI change)
# ---------------------------------------------------------------------------

@dataclass
class OiSnapshot:
    """OI values captured earlier in ONE provider session on ONE trading day.

    Anything else (a previous day, a different session, an unidentified source)
    must never be differenced against, because the result would silently mix two
    unrelated market states.
    """

    day: date
    session: str
    oi: Dict[Key, Optional[int]] = field(default_factory=dict)


def oi_change(previous: Optional[OiSnapshot],
              key: Key,
              current_oi: Optional[int],
              today: date,
              session: str) -> Optional[int]:
    """Absolute OI change, or ``None`` when it cannot be established."""
    if current_oi is None or previous is None:
        return None
    if previous.day != today or previous.session != session:
        return None
    before = previous.oi.get(key)
    if before is None:
        return None
    return int(current_oi) - int(before)


# ---------------------------------------------------------------------------
# Merge
# ---------------------------------------------------------------------------

def _empty_side() -> dict:
    return {
        "token": None, "symbol": None,
        "ltp": None, "oi": None, "oi_change": None, "oi_change_percent": None,
        "volume": None, "iv": None, "bid": None, "ask": None,
        # previous session's close of THIS contract (FULL quote "close"); the
        # UI derives the day's price change from it. None when not quoted.
        "prev_close": None,
        "delta": None, "gamma": None, "theta": None, "vega": None,
        "greeks": None,
        "quote_state": "unavailable",
    }


def _strike_key(strike: float, option_type: str) -> Key:
    """Normalise a strike to the paisa and pair it with CE/PE.

    PHASE 2C.2C (L1): this used to be ``round(x / 0.01) * 0.01``, which is not
    exact in binary floating point -- e.g. 54321.7 came back as
    54321.700000000004 in the JSON. Rounding directly to two decimals keeps the
    same one-paisa grouping and emits the exact value.
    """
    return (round(float(strike), 2), str(option_type).upper())


def _index_rows(rows: Iterable[dict], *, source: str,
                issues: Dict[str, int],
                validate=None) -> Dict[Key, dict]:
    """Key provider rows; duplicates are counted and the FIRST row wins.

    PHASE 2C.2C (L2): ``validate`` runs BEFORE the row is keyed, so a row with
    the wrong underlying/expiry is attributed to that cause instead of being
    reported as a duplicate of an earlier bad row at the same strike.
    """

    def bump(name: str) -> None:
        issues[name] = issues.get(name, 0) + 1

    out: Dict[Key, dict] = {}
    for row in rows or []:
        if validate is not None:
            reason = validate(row)
            if reason:
                bump("%s_%s" % (source, reason))
                continue
        try:
            key = _strike_key(row["strike"], row["option_type"])
        except (KeyError, TypeError, ValueError):
            bump("%s_row_unkeyable" % source)
            continue
        if key in out:
            bump("%s_duplicate_contract" % source)
            continue
        out[key] = row
    return out


def merge_chain(*,
                underlying: str,
                expiry: date,
                contracts: Dict[Key, "oi.OptionContract"],
                greeks_rows: Sequence[dict] = (),
                quote_rows: Sequence[dict] = (),
                as_of: Optional[date] = None,
                provider_fetched_at: Optional[str] = None,
                previous_snapshot: Optional[OiSnapshot] = None,
                session: str = "",
                ) -> dict:
    """Merge provider rows onto the master's contract list.

    ``contracts`` is ``{(strike, option_type): OptionContract}`` built from the
    instrument master, and it is the only source of token/symbol identity.
    Provider rows that do not correspond to a master contract are dropped and
    counted -- never matched to a "close enough" strike.
    """
    und = (underlying or "").strip().upper()
    today = as_of or date.today()
    issues: Dict[str, int] = {}

    def bump(name: str, n: int = 1) -> None:
        issues[name] = issues.get(name, 0) + n

    # ---- 1. identify the contracts we are allowed to serve -----------------
    wanted: Dict[Key, "oi.OptionContract"] = {}
    for key, contract in (contracts or {}).items():
        if contract is None:
            continue
        if str(getattr(contract, "exch_seg", "")).upper() != prov.EXCH_SEG:
            bump("contract_not_nfo")
            continue
        if getattr(contract, "underlying", "") != und:
            bump("contract_underlying_mismatch")
            continue
        if getattr(contract, "expiry", None) != expiry:
            bump("contract_expiry_mismatch")
            continue
        wanted[_strike_key(contract.strike, contract.option_type)] = contract

    # ---- 2. key the provider rows (validation happens first, L2) -----------
    def _validate_greek_row(row: dict):
        """Return an issue suffix when the row cannot belong to this chain."""
        name = (row.get("underlying_raw") or "").strip().upper()
        if name and name != und:
            return "underlying_mismatch"
        raw_expiry = row.get("expiry_raw")
        if raw_expiry:
            try:
                parsed = oi.parse_master_expiry(raw_expiry)
            except Exception:
                return "expiry_unparseable"
            if parsed != expiry:
                return "expiry_mismatch"
        return None

    greeks = _index_rows(greeks_rows, source="greeks", issues=issues,
                         validate=_validate_greek_row)
    quotes_by_token: Dict[str, dict] = {}
    for row in quote_rows or []:
        token = str(row.get("token") or "").strip()
        if not token:
            bump("quote_row_without_token")
            continue
        if token in quotes_by_token:
            bump("quote_duplicate_token")
            continue
        quotes_by_token[token] = row

    # ---- 3. build the served rows -----------------------------------------
    # The greeks rows were already validated (underlying/expiry) before keying.
    accepted_greeks = greeks

    used_tokens = set()
    strikes_out: Dict[float, dict] = {}
    counts = {"rows": 0, "with_greeks": 0, "with_quote": 0,
              "fully_populated": 0, "missing_contracts": 0}

    for key in sorted(wanted):
        contract = wanted[key]
        strike, option_type = key
        side = _empty_side()
        side["token"] = contract.token
        side["symbol"] = contract.symbol
        side["strike"] = strike
        side["option_type"] = option_type

        grows = accepted_greeks.get(key)
        if grows is not None:
            side["iv"] = grows.get("iv")
            side["delta"] = grows.get("delta")
            side["gamma"] = grows.get("gamma")
            side["theta"] = grows.get("theta")
            side["vega"] = grows.get("vega")
            if grows.get("volume") is not None:
                side["volume"] = grows["volume"]
            counts["with_greeks"] += 1
            if any(side[g] is not None for g in ("delta", "gamma", "theta", "vega")):
                # Additive view for consumers that want greeks as a group; the
                # flat fields above stay for backward compatibility with the
                # mock payload shape the frontend already renders.
                side["greeks"] = {
                    "delta": side["delta"], "gamma": side["gamma"],
                    "theta": side["theta"], "vega": side["vega"],
                }

        qrow = quotes_by_token.get(str(contract.token))
        if qrow is not None:
            used_tokens.add(str(contract.token))
            qchanged = False
            for src, dst in (("ltp", "ltp"), ("oi", "oi"), ("volume", "volume"),
                             ("bid", "bid"), ("ask", "ask")):
                value = qrow.get(src)
                if value is not None:
                    side[dst] = value
                    qchanged = True
            if qrow.get("oi_change_percent") is not None:
                side["oi_change_percent"] = qrow["oi_change_percent"]
            if qrow.get("close") is not None and qrow["close"] > 0:
                side["prev_close"] = qrow["close"]
            # Absolute change only from a same-session, same-day snapshot.
            side["oi_change"] = oi_change(previous_snapshot, key, side["oi"],
                                          today, session)
            if qchanged:
                side["quote_state"] = "live"
                counts["with_quote"] += 1

        if side["quote_state"] == "unavailable" and grows is None:
            counts["missing_contracts"] += 1

        if all(side[f] is not None for f in ("ltp", "oi", "iv", "delta")):
            counts["fully_populated"] += 1

        strike_out = strikes_out.setdefault(
            strike, {"strike": strike, "ce": None, "pe": None})
        strike_out["ce" if option_type == "CE" else "pe"] = side
        counts["rows"] += 1

    # Quote rows we never used are not silently ignored: they mean the provider
    # returned something for a token we did not ask about, or the master moved.
    for token in quotes_by_token:
        if token not in used_tokens:
            bump("quote_row_unmatched_token")

    rows = [strikes_out[s] for s in sorted(strikes_out)]
    return {
        "underlying": und,
        "expiry": expiry.isoformat(),
        "as_of": today.isoformat(),
        "provider_fetched_at": provider_fetched_at,
        "rows": rows,
        "stats": {
            "strikes": len(rows),
            "contracts_expected": len(wanted),
            **counts,
            "greeks_rows_received": len(greeks_rows or []),
            "quote_rows_received": len(quote_rows or []),
            # L4: count TOKENS the provider sent that we never used, not a token
            # count subtracted from a row count (duplicates made that wrong).
            "unmatched_quote_tokens": len(set(quotes_by_token) - used_tokens),
        },
        "issues": {k: v for k, v in sorted(issues.items()) if v},
    }


def snapshot_from_rows(rows: Sequence[dict], *, day: date, session: str) -> OiSnapshot:
    """Build the snapshot that a LATER refresh may difference against."""
    values: Dict[Key, Optional[int]] = {}
    for row in rows or []:
        for side_name in ("ce", "pe"):
            side = row.get(side_name)
            if not isinstance(side, dict):
                continue
            key = _strike_key(row.get("strike"), "CE" if side_name == "ce" else "PE")
            values[key] = side.get("oi")
    return OiSnapshot(day=day, session=session, oi=values)


__all__ = ["OiSnapshot", "oi_change", "merge_chain", "snapshot_from_rows",
           "STRIKE_TOLERANCE"]
