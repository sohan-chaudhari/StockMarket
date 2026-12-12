"""NFO option-instrument identification for LEVERAGE (Phase 0).

WHAT THIS MODULE IS
-------------------
A read-only, offline index over the *options* rows of the Angel One
instrument master (``instruments_cache.json``), limited to index options on
the underlyings this platform serves. It answers four questions and nothing
else:

    which expiries exist for NIFTY / BANKNIFTY          -> expiries()
    what is the canonical contract for a given strike   -> contract()
    what is the token behind a trading symbol           -> resolve()
    what strikes exist for one expiry                   -> strikes()

WHY IT EXISTS SEPARATELY FROM angelone_service
----------------------------------------------
``angelone_service._build_instrument_index()`` keeps every master row but
only four fields -- ``token / symbol / name / exch_seg``. Expiry, strike,
lot size and instrument type are deliberately dropped there to keep the
~170k-row index small. Equity resolution therefore cannot answer "option
expiry" questions, and must not be changed to: that code path serves every
equity quote and chart in production.

So options get their own index, built from the same master file, filtered to
``exch_seg == "NFO"`` and ``instrumenttype == "OPTIDX"``. Nothing in this
module reads or mutates any state owned by ``angelone_service``; it is inert
until something calls it.

MEMORY / CPU COST (measured on the real 37.7 MB master, 170,483 rows)
---------------------------------------------------------------------
                                        wall clock   peak allocation
  json.load() whole file                   0.33 s        +157 MB
  this loader (chunked, filtered)          0.44 s          +8 MB
  retained index (2,870 NIFTY/BNK rows)       --         ~1.5 MB

0.11 s of extra CPU buys a 149 MB smaller peak. That is the right trade on
a box with ~143 MB free and swap already in use, where this index may first
be built mid-session.

A "jump straight to each \"OPTIDX\" marker" variant was written and measured
at 0.25 s, then removed: it has to cut the read buffer between objects, and
the chunk-size test caught it silently dropping 5 of 19 contracts at
chunk_size=511. Silent data loss in the one layer that must be trustworthy
is not worth 0.2 s. The build is lazy (first use) and belongs in a worker
thread; see the Phase 1 note in the audit for warming it at startup.

IDENTITY RULES
--------------
* The canonical identifier of an option contract is the **NFO trading
  symbol** (e.g. ``NIFTY29DEC2630000PE``). It embeds underlying, expiry,
  strike and CE/PE, so two contracts can never collide.
* The master stores ``strike`` as *paise-scale* (``3000000`` for 30000).
  Symbols encode the strike in rupees. Both were verified to agree on
  100% of the 5,664 OPTIDX rows in the shipped master, so the symbol wins
  and the master value is only used as a cross-check. This is what makes
  the "x100" conversion verified rather than assumed.
* Expiry always comes from the master. No calendar, no hardcoded dates.

BEHAVIOUR CONTRACT (added by the Phase 0 review corrections)
-----------------------------------------------------------
* **Date inputs (F1).** Every public argument that takes a date --
  ``contract``, ``expiries``, ``next_expiry``, ``strikes``, ``is_expired``,
  ``days_to_expiry``, ``parse_master_expiry`` -- accepts a ``date``, a
  ``datetime`` (truncated to its date) or a ``DDMMMYY``/``DDMMMYYYY``/ISO
  string. Anything else raises ``OptionInstrumentError``. It must NOT return
  ``None``/``[]``, because "not found" and "you passed a datetime" are
  different answers and the first implementation made them look identical.
* **Locale (F2).** Month names come from an explicit JAN-DEC map, never
  ``strptime("%b")``, so a non-English LC_TIME cannot break parsing.
* **Year range (F6).** A 7-character ``DDMMMYY`` token is read as
  ``2000 + YY``, i.e. the supported range is 2000-01-01 .. 2099-12-31. The
  former ``%y`` mapping would have turned 69-99 into 1969-1999.
* **Freshness (F3).** ``stats()`` reports ``master_mtime``/``age_hours``/
  ``is_stale``; ``master_freshness()`` is a one-``os.stat`` probe;
  ``get_master(require_fresh=True)`` raises ``OptionMasterStale``. The default
  serves a stale master *with its age attached* rather than taking the options
  tab down, and never invents an expiry to fill a gap.
* **Per-call thresholds (D1).** A freshness threshold is NEVER stored on the
  shared singleton. ``get_master(max_age_hours=...)``, ``is_stale(...)`` and
  ``stats(...)`` apply the value to that call only, so one caller's strict
  check cannot re-classify the master for everybody else. The cached index is
  always built with ``DEFAULT_MAX_MASTER_AGE_HOURS``. Callers that genuinely
  want an index with a different default should build their own with
  ``from_cache_file(..., max_age_hours=...)``.
* **Content freshness (D2).** ``evaluate_content_freshness()`` /
  ``master.content_freshness()`` judge the master by its own expiry ladder: if
  the nearest live expiry is further away than an underlying-specific maximum
  (NIFTY 10 d weekly, BANKNIFTY 40 d monthly, configurable), the CONTENT is
  stale even when the file was written a minute ago. ``freshness_report()``
  combines both signals and says which fired
  (``stale_reason = None | "file_age" | "content" | "file_age+content"``) --
  this is the single document Phase 1 should expose from the options API and
  health. The check only READS expiries; it never derives or substitutes one.
* **Verified-age sidecar (D2).** ``<master>.master_fetched_at`` holds one
  ISO-8601 timestamp recording when the master was VERIFIED current. When
  present it is preferred over the file mtime for age (``age_source`` says
  which was used), because a copy or a ``git checkout`` resets mtime and
  therefore proves nothing about the data. See
  ``docs/OPTION_CHAIN_INSTRUMENT_MASTER_REFRESH.md``.
* **Errors (F5).** Missing file, a directory, permission denied, and a file
  that disappears mid-read all raise ``OptionMasterUnavailable``.
* **Logging (F7).** Warnings go through ``logging`` and are throttled at
  module level (one per key per interval), not ``print`` once per index.

OFFLINE BY CONSTRUCTION
-----------------------
The module's entire import set is stdlib (json, logging, os, stat, threading,
time, dataclasses, datetime, typing). No broker client, no HTTP, no
credentials -- so it cannot authenticate, subscribe or fetch even by accident.
A test asserts the import set, by AST, so adding a network dependency to this
file fails CI.
"""

from __future__ import annotations

import json
import json
import logging
import os
import stat as stat_module
import threading
import time
from dataclasses import dataclass
from datetime import date, datetime
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

logger = logging.getLogger(__name__)

# --------------------------------------------------------------------------
# Logging (F7)
# --------------------------------------------------------------------------

_LOG_THROTTLE_LOCK = threading.Lock()
_LOG_THROTTLE: Dict[str, float] = {}
_LOG_THROTTLE_INTERVAL_SEC = 300.0


def _warn_throttled(key: str, msg: str, *args) -> None:
    """Emit at most one WARNING per ``key`` per interval.

    Module-level, not per-index: an index is rebuilt whenever the master file
    changes (daily in production, and once per master in the test suite), so a
    per-instance flag turns one bad row into a log flood.
    """
    now = time.monotonic()
    with _LOG_THROTTLE_LOCK:
        if now - _LOG_THROTTLE.get(key, 0.0) < _LOG_THROTTLE_INTERVAL_SEC:
            return
        _LOG_THROTTLE[key] = now
    logger.warning(msg, *args)


def _reset_log_throttle() -> None:
    """Test helper: forget throttle state."""
    with _LOG_THROTTLE_LOCK:
        _LOG_THROTTLE.clear()


# --------------------------------------------------------------------------
# Constants
# --------------------------------------------------------------------------

#: Only NFO rows represent NSE F&O contracts.
DEFAULT_EXCH_SEG = "NFO"

#: Phase 0 scope: index options. Stock options (OPTSTK) are intentionally not
#: indexed yet -- they multiply the index ~6.5x and are not in the brief.
INDEX_OPTION_INSTRUMENT_TYPES = frozenset({"OPTIDX"})

#: Underlyings this platform exposes. Anything else in the master is skipped.
SUPPORTED_UNDERLYINGS: Tuple[str, ...] = ("NIFTY", "BANKNIFTY")

#: Angel One encodes strikes at 1/100th of a rupee in the master (`strike`
#: column) while the symbol carries whole rupees.
MASTER_STRIKE_SCALE = 100.0

#: Month names used by NSE/Angel One symbols (F2).
#:
#: Parsed with an explicit map instead of ``strptime("%b")``: ``%b`` resolves
#: month names through LC_TIME, so the whole module failed to parse a single
#: contract on a machine whose locale was not English (reproduced under
#: de_DE.UTF-8 during review). A 12-entry dict is cheap and locale-free.
_MONTHS: Dict[str, int] = {
    "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
    "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
}

#: Two-digit expiry years are read as 20YY (F6).
#:
#: Supported range for the 7-character ``DDMMMYY`` form is therefore
#: 2000-01-01 .. 2099-12-31. The former ``%y`` behaviour mapped 69-99 back to
#: 1969-1999, which would have silently mis-dated any 2069+ contract; NSE's
#: furthest listed expiry today is 31DEC2030, but a silent 100-year error in
#: an expiry date is not a risk worth carrying. 9-character and ISO forms
#: carry a full year and are used verbatim.
_YEAR_BASE = 2000

#: How old the master file may be before readers should treat it as stale (F3).
#:
#: The broker republishes daily and the application rewrites the cache at
#: 08:00 IST, but nothing refreshes it across a weekend: Friday 08:00 to
#: Monday 08:00 is already ~72 h. 96 h therefore tolerates a long weekend plus
#: one holiday while still catching a genuinely frozen cache (the copy shipped
#: in git was weeks old). Override with OPTION_MASTER_MAX_AGE_HOURS.
#:
#: NOTE (D1): this is only a DEFAULT. A freshness threshold passed to
#: ``get_master(require_fresh=True, max_age_hours=...)``, ``is_stale()`` or
#: ``stats()`` applies to THAT CALL ONLY and never rewrites shared state.
DEFAULT_MAX_MASTER_AGE_HOURS = float(os.getenv("OPTION_MASTER_MAX_AGE_HOURS", "96"))

#: Expected maximum gap, in days, between today and the nearest LIVE expiry for
#: an underlying (D2 -- content-based staleness).
#:
#: Why this exists: a file timestamp cannot tell you whether the data inside it
#: is current. ``git checkout`` and plain file copies reset mtime, so a
#: three-week-old master can look freshly written (measured: the copy in git
#: reported 0.9 h old while NIFTY's nearest expiry was 58 days out). The expiry
#: ladder itself is the reliable signal -- a weekly-expiry index cannot
#: legitimately have no expiry for two months.
#:
#: These are VALIDATION thresholds, not expiry sources. The module never
#: computes, shifts or substitutes an expiry; it only compares what the master
#: already says against an upper bound and reports the verdict.
#:
#: NIFTY   : weekly expiries  -> the nearest is normally <= 7 days away; 10
#:           allows for a holiday-shifted week.
#: BANKNIFTY: monthly only    -> the nearest is normally <= ~35 days away; 40
#:           allows for a long month / holiday shift.
#: Override with OPTION_MAX_GAP_DAYS_NIFTY / _BANKNIFTY / _UNKNOWN.
DEFAULT_MAX_EXPIRY_GAP_DAYS: Dict[str, int] = {
    "NIFTY": int(os.getenv("OPTION_MAX_GAP_DAYS_NIFTY", "10")),
    "BANKNIFTY": int(os.getenv("OPTION_MAX_GAP_DAYS_BANKNIFTY", "40")),
}

#: Gap limit applied to an underlying with no entry in the table above.
DEFAULT_MAX_EXPIRY_GAP_DAYS_UNKNOWN = int(os.getenv("OPTION_MAX_GAP_DAYS_UNKNOWN", "45"))

#: Sidecar file holding the time the master was VERIFIED (not copied):
#: ``<master>.master_fetched_at`` containing one ISO-8601 timestamp.
#:
#: Deliberately a sidecar rather than the file's own mtime, because mtime is
#: reset by checkout/copy and therefore proves nothing about the data.
_MASTER_FETCHED_AT_SUFFIX = ".master_fetched_at"

#: Clock skew tolerated before a sidecar timestamp is treated as bogus (D2).
#: A future-dated sidecar is a typo or a clock error, not proof of freshness.
_SIDECAR_FUTURE_TOLERANCE_SEC = 300.0

#: Master file location, relative to this backend package.
_MASTER_FILENAME = "instruments_cache.json"

_VALID_OPTION_TYPES = ("CE", "PE")


class OptionInstrumentError(Exception):
    """Base error for option-instrument problems."""


class OptionMasterUnavailable(OptionInstrumentError):
    """The instrument master file is missing, unreadable or not a regular file."""


class OptionMasterStale(OptionInstrumentError):
    """The instrument master is older than the freshness threshold.

    Raised only when a caller explicitly asks for fresh data
    (``get_master(require_fresh=True)``). The default path serves the stale
    index -- refusing outright would take the whole options tab down -- but
    every index reports its own age, so callers can surface the condition
    instead of guessing.
    """


class OptionSymbolError(OptionInstrumentError):
    """A trading symbol does not follow the NFO option-symbol layout."""


# --------------------------------------------------------------------------
# Contract value object
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class OptionContract:
    """One resolved option contract.

    ``strike`` is in RUPEES (already normalised); ``expiry`` is a plain
    ``date`` in IST terms (NSE expiry dates carry no time component).
    """

    symbol: str
    token: str
    underlying: str
    expiry: date
    strike: float
    option_type: str          # "CE" | "PE"
    exch_seg: str             # "NFO"
    instrument_type: str      # "OPTIDX"
    lot_size: Optional[int] = None

    # -- convenience -------------------------------------------------------
    def is_expired(self, as_of=None) -> bool:
        """True when the contract's expiry is strictly before ``as_of``.

        ``as_of`` accepts a ``date``, a ``datetime`` or a DDMMMYY / ISO string
        (F1); ``None`` means today. On the expiry day itself the contract still
        trades, so the comparison is ``<``, not ``<=``.
        """
        return self.expiry < _date_or_today(as_of, name="as_of")

    def days_to_expiry(self, as_of=None) -> int:
        """Signed days from ``as_of`` to expiry (negative once expired)."""
        return (self.expiry - _date_or_today(as_of, name="as_of")).days

    def to_dict(self) -> Dict[str, object]:
        return {
            "symbol": self.symbol,
            "token": self.token,
            "underlying": self.underlying,
            "expiry": self.expiry.isoformat(),
            "strike": self.strike,
            "option_type": self.option_type,
            "exch_seg": self.exch_seg,
            "instrument_type": self.instrument_type,
            "lot_size": self.lot_size,
        }


# --------------------------------------------------------------------------
# Symbol parsing
# --------------------------------------------------------------------------


def parse_option_symbol(symbol: str, underlying: str) -> Tuple[date, float, str]:
    """Split an NFO option trading symbol into (expiry, strike, CE/PE).

    Layout:  ``<UNDERLYING><DDMMMYY><STRIKE><CE|PE>``
    Example: ``NIFTY29DEC2630000PE`` -> (2026-12-29, 30000.0, "PE")

    ``underlying`` must be the exact underlying name from the master (NOT a
    guessed prefix). Using the master's own ``name`` field is what keeps
    ``NIFTYNXT50`` from being misread as ``NIFTY`` + garbage -- its symbol
    starts with the literal text "NIFTY".

    Raises OptionSymbolError on anything that does not fit exactly.
    """
    if not symbol or not underlying:
        raise OptionSymbolError("empty symbol or underlying")
    sym = symbol.strip().upper()
    und = underlying.strip().upper()

    if not sym.startswith(und):
        raise OptionSymbolError(
            "symbol %r does not start with underlying %r" % (symbol, underlying)
        )

    body = sym[len(und):]
    if len(body) <= 9:                      # 7 expiry + >=1 strike + 2 type
        raise OptionSymbolError("symbol %r is too short for an option contract" % symbol)

    option_type = body[-2:]
    if option_type not in _VALID_OPTION_TYPES:
        raise OptionSymbolError(
            "symbol %r does not end with CE/PE (found %r)" % (symbol, option_type)
        )

    core = body[:-2]                        # e.g. "29DEC2630000"
    expiry_part, strike_part = core[:7], core[7:]

    if not strike_part.isdigit():
        raise OptionSymbolError(
            "strike segment %r of symbol %r is not numeric" % (strike_part, symbol)
        )

    expiry = _parse_expiry_token(expiry_part, symbol)
    strike = float(int(strike_part))
    if strike <= 0:
        raise OptionSymbolError("strike of symbol %r is not positive" % symbol)

    return expiry, strike, option_type


def _parse_date_token(text, *, what: str = "date") -> date:
    """Parse an NSE date token without consulting the locale (F2, F6).

    Accepted shapes:
        ``DDMMMYY``    29DEC26   -> 2026-12-29   (year = 2000 + YY)
        ``DDMMMYYYY``  29DEC2026 -> 2026-12-29
        ``YYYY-MM-DD`` 2026-12-29

    Month names come from ``_MONTHS``, not ``strptime`` with a month-name
    directive, so a non-English LC_TIME cannot break parsing. The two-digit
    year is always 20YY.

    NOTE: a *contract symbol* always carries the 7-character ``DDMMMYY`` form
    (verified across all 43,325 NFO rows). ``parse_option_symbol`` therefore
    splits a fixed 7 characters and never guesses between the 7- and 9-character
    readings, which would be ambiguous: ``29DEC202624000CE`` could be
    expiry 29DEC2020 + strike 2624000 or expiry 29DEC2026 + strike 24000. The
    9-character and ISO forms apply to the master's ``expiry`` column and to
    caller-supplied dates, not to symbols.
    """
    txt = str(text or "").strip().upper()
    if not txt:
        raise OptionSymbolError("empty %s" % what)

    if len(txt) == 10 and txt[4:5] == "-" and txt[7:8] == "-":
        try:
            return date(int(txt[0:4]), int(txt[5:7]), int(txt[8:10]))
        except ValueError as exc:
            raise OptionSymbolError("%s %r is not a valid date (%s)" % (what, text, exc))

    if len(txt) in (7, 9):
        day_txt, mon_txt, year_txt = txt[0:2], txt[2:5], txt[5:]
        month = _MONTHS.get(mon_txt)
        if month is None:
            raise OptionSymbolError(
                "%s %r has an unknown month %r" % (what, text, mon_txt)
            )
        if not day_txt.isdigit() or not year_txt.isdigit():
            raise OptionSymbolError("%s %r is not numeric where a date needs it" % (what, text))
        day = int(day_txt)
        if len(year_txt) == 2:                      # F6: 69 -> 2069, never 1969
            year = _YEAR_BASE + int(year_txt)
        else:
            year = int(year_txt)
        try:
            return date(year, month, day)
        except ValueError as exc:
            raise OptionSymbolError("%s %r is not a valid date (%s)" % (what, text, exc))

    raise OptionSymbolError(
        "%s %r has an unsupported format (expected DDMMMYY, DDMMMYYYY or YYYY-MM-DD)"
        % (what, text)
    )


def _parse_expiry_token(token: str, symbol: str) -> date:
    """Parse the 7-char expiry segment embedded in a contract symbol."""
    try:
        return _parse_date_token(token, what="expiry segment")
    except OptionSymbolError as exc:
        raise OptionSymbolError("%s (symbol %r)" % (exc, symbol))


def parse_master_expiry(value) -> date:
    """Normalise the master's ``expiry`` column, or any date-like value (F1).

    Accepts ``date``, ``datetime`` (truncated to its date) and the string forms
    accepted by ``_parse_date_token``.
    """
    if isinstance(value, datetime):                 # isinstance(datetime, date) is True
        return value.date()
    if isinstance(value, date):
        return value
    return _parse_date_token(value, what="master expiry")


def _as_date(value, *, name: str = "date") -> date:
    """Normalise a date-like argument to a plain ``date`` (F1).

    Accepts ``date``, ``datetime`` (truncated) and string forms. Anything else
    raises: the first implementation returned ``None``/``[]`` for a
    ``datetime``, which made an existing contract look absent -- a silent
    wrong answer in the one place a wrong answer is least visible.
    """
    if value is None:
        raise OptionInstrumentError(
            "%s must be a date, datetime or string, got None" % name
        )
    if isinstance(value, datetime):                 # must be checked first
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        return _parse_date_token(value, what=name)
    raise OptionInstrumentError(
        "%s must be a date, datetime or string, got %s" % (name, type(value).__name__)
    )


def _date_or_today(value, *, name: str = "as_of") -> date:
    """``date.today()`` when ``value`` is None, else ``_as_date(value)``.

    NOTE: ``date.today()`` follows the host timezone. Callers that need a
    deterministic "today" (the IST trading date) should pass it explicitly,
    e.g. ``database.get_ist_now().date()``.
    """
    if value is None:
        return date.today()
    return _as_date(value, name=name)


def normalise_strike(raw_value) -> Optional[float]:
    """Convert the master's x100 strike to rupees.

    Returns ``None`` when the value is absent or not numeric, so the caller
    can fall back to the symbol-derived strike instead of inventing a zero.
    """
    if raw_value is None or raw_value == "":
        return None
    try:
        value = float(str(raw_value))
    except (TypeError, ValueError):
        return None
    if value <= 0:
        return None
    return value / MASTER_STRIKE_SCALE


# --------------------------------------------------------------------------
# Master loading (chunked, memory-bounded)
# --------------------------------------------------------------------------


def _stat_master(path: str):
    """``os.stat`` the master, mapping every OS failure to one documented error (F5).

    Callers are promised ``OptionMasterUnavailable`` for "missing or
    unreadable"; before this, a directory path raised bare ``PermissionError``
    and a file deleted between ``exists()`` and ``stat()`` raised
    ``FileNotFoundError`` -- neither of which a caller could reasonably catch.
    """
    if not path:
        raise OptionMasterUnavailable("no instrument-master path supplied")
    try:
        info = os.stat(path)
    except FileNotFoundError:
        raise OptionMasterUnavailable("instrument master not found: %s" % path)
    except NotADirectoryError:
        raise OptionMasterUnavailable(
            "instrument master path traverses a non-directory: %s" % path
        )
    except PermissionError:
        raise OptionMasterUnavailable(
            "instrument master not readable (permission denied): %s" % path
        )
    except OSError as exc:
        raise OptionMasterUnavailable(
            "instrument master not readable (%s): %s" % (exc, path)
        )
    if not stat_module.S_ISREG(info.st_mode):
        raise OptionMasterUnavailable(
            "instrument master is not a regular file: %s" % path
        )
    return info


def _decode_objects(path: str, chunk_size: int = 1 << 20):
    """Yield every object of the master's JSON array, in file order.

    Chunked so peak memory stays bounded (measured +12 MB versus +157 MB for
    ``json.load`` on the same 37.7 MB file). The buffer is only ever trimmed
    at ``pos``, which always sits immediately after a fully decoded object,
    so an object can never be split or skipped -- the failure mode that made
    a marker-jumping variant unsafe.
    """
    decoder = json.JSONDecoder()
    buf = ""
    pos = 0
    eof = False

    with open(path, "r", encoding="utf-8") as fh:
        while True:
            if not eof:
                data = fh.read(chunk_size)
                if len(data) < chunk_size:
                    eof = True
                buf = buf[pos:] + data
                pos = 0

            while True:
                start = buf.find("{", pos)
                if start < 0:
                    pos = len(buf)
                    break
                try:
                    obj, end = decoder.raw_decode(buf, start)
                except ValueError:
                    pos = start
                    break
                pos = end
                if isinstance(obj, dict):
                    yield obj

            if eof:
                return


def load_option_rows(
    path: Optional[str] = None,
    *,
    instrument_types: Sequence[str] = tuple(INDEX_OPTION_INSTRUMENT_TYPES),
    exch_seg: str = DEFAULT_EXCH_SEG,
    underlyings: Optional[Sequence[str]] = None,
    chunk_size: int = 1 << 20,
) -> List[Dict[str, object]]:
    """Return the option rows of the master as plain dicts.

    No index is built here; ``OptionInstrumentMaster.from_rows`` does that.
    Kept separate so tests can exercise the loader on its own.

    Raises ``OptionMasterUnavailable`` for every unreadable-file condition:
    missing, a directory, permission denied, or the file disappearing while it
    is being read (F5).
    """
    master_path = path or default_master_path()
    _stat_master(master_path)

    wanted_types = {str(t).upper() for t in instrument_types}
    allowed_underlyings = None
    if underlyings is not None:
        allowed_underlyings = {str(u).upper() for u in underlyings}
    want_exch = str(exch_seg).upper()

    def keep(row: Dict[str, object]) -> bool:
        if str(row.get("exch_seg", "")).strip().upper() != want_exch:
            return False
        if str(row.get("instrumenttype", "")).strip().upper() not in wanted_types:
            return False
        if allowed_underlyings is not None:
            if str(row.get("name", "")).strip().upper() not in allowed_underlyings:
                return False
        return True

    rows: List[Dict[str, object]] = []
    try:
        for obj in _decode_objects(master_path, chunk_size):
            if keep(obj):
                rows.append(obj)
    except OSError as exc:
        # e.g. the file was replaced/removed by the 08:00 refresh mid-read
        raise OptionMasterUnavailable(
            "instrument master became unreadable while loading (%s): %s"
            % (exc, master_path)
        )
    return rows


def default_master_path() -> str:
    """``<backend>/instruments_cache.json`` -- the file startup already uses."""
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), _MASTER_FILENAME)


# --------------------------------------------------------------------------
# Index
# --------------------------------------------------------------------------


class OptionInstrumentMaster:
    """In-memory index of option contracts, built from master rows."""

    def __init__(
        self,
        source: str = "<rows>",
        master_mtime: Optional[float] = None,
        max_age_hours: Optional[float] = None,
        master_fetched_at: Optional[datetime] = None,
    ) -> None:
        self.source = source
        #: File mtime of the master this index was built from (0.0 = unknown,
        #: e.g. an index built directly from in-memory rows).
        self.master_mtime = float(master_mtime) if master_mtime else 0.0
        #: When the master was VERIFIED current, from the ``.master_fetched_at``
        #: sidecar (D2). Preferred over mtime for age, because a copy/checkout
        #: resets mtime without the data changing.
        self.master_fetched_at = master_fetched_at
        #: Default freshness threshold for ``is_stale()`` when the caller passes
        #: none. Set per-instance at construction only -- never mutated by a
        #: caller (D1).
        self.max_age_hours = (
            float(max_age_hours)
            if max_age_hours is not None
            else DEFAULT_MAX_MASTER_AGE_HOURS
        )
        self._by_symbol: Dict[str, OptionContract] = {}
        self._by_key: Dict[Tuple[str, date, float, str], OptionContract] = {}
        self._expiries: Dict[str, set] = {}
        self._strikes: Dict[Tuple[str, date], set] = {}
        self._skipped = {
            "wrong_exchange": 0,
            "wrong_instrument_type": 0,
            "unsupported_underlying": 0,
            "missing_token": 0,
            "missing_symbol": 0,
            "bad_symbol": 0,
            "duplicate": 0,
            "strike_mismatch": 0,
            "expiry_mismatch": 0,
            "bad_master_expiry": 0,
        }
        self._loaded_rows = 0

    # -- construction ------------------------------------------------------
    @classmethod
    def from_rows(
        cls,
        rows: Iterable[Dict[str, object]],
        *,
        source: str = "<rows>",
        instrument_types: Sequence[str] = tuple(INDEX_OPTION_INSTRUMENT_TYPES),
        exch_seg: str = DEFAULT_EXCH_SEG,
        underlyings: Optional[Sequence[str]] = SUPPORTED_UNDERLYINGS,
        master_mtime: Optional[float] = None,
        max_age_hours: Optional[float] = None,
        master_fetched_at: Optional[datetime] = None,
    ) -> "OptionInstrumentMaster":
        """Build the index from raw master rows.

        Rows that are not exactly an NFO index-option contract are counted
        and skipped -- never silently mixed in, never fatal.
        """
        master = cls(
            source=source,
            master_mtime=master_mtime,
            max_age_hours=max_age_hours,
            master_fetched_at=master_fetched_at,
        )
        wanted_types = {str(t).upper() for t in instrument_types}
        want_exch = str(exch_seg).upper()
        allowed = None if underlyings is None else {str(u).upper() for u in underlyings}

        for row in rows:
            master._loaded_rows += 1
            contract = master._contract_from_row(row, want_exch, wanted_types, allowed)
            if contract is not None:
                master._insert(contract)

        return master

    @classmethod
    def from_cache_file(
        cls, path: Optional[str] = None, *, max_age_hours: Optional[float] = None, **kwargs
    ) -> "OptionInstrumentMaster":
        master_path = path or default_master_path()
        info = _stat_master(master_path)          # F5
        fetched_at, _sidecar_error = _read_master_fetched_at(master_path)   # D2
        rows = load_option_rows(master_path, **kwargs)
        return cls.from_rows(
            rows,
            source=master_path,
            master_mtime=info.st_mtime,
            max_age_hours=max_age_hours,
            master_fetched_at=fetched_at,
        )

    def _contract_from_row(self, row, want_exch, wanted_types, allowed):
        exch = str(row.get("exch_seg", "")).strip().upper()
        if exch != want_exch:
            self._skipped["wrong_exchange"] += 1
            return None

        itype = str(row.get("instrumenttype", "")).strip().upper()
        if itype not in wanted_types:
            self._skipped["wrong_instrument_type"] += 1
            return None

        underlying = str(row.get("name", "")).strip().upper()
        if allowed is not None and underlying not in allowed:
            self._skipped["unsupported_underlying"] += 1
            return None

        symbol = str(row.get("symbol", "")).strip().upper()
        if not symbol:
            self._skipped["missing_symbol"] += 1
            return None

        token = str(row.get("token", "")).strip()
        if not token:
            self._skipped["missing_token"] += 1
            return None

        try:
            sym_expiry, sym_strike, option_type = parse_option_symbol(symbol, underlying)
        except OptionSymbolError:
            self._skipped["bad_symbol"] += 1
            return None

        # STRIKE SCALING. The symbol carries rupees ("30000"); the master's
        # `strike` column carries 1/100th of a rupee ("3000000.000000").
        # Both agreed on 100% of the 5,664 OPTIDX rows shipped in the master,
        # so the symbol is authoritative and the master value is treated as a
        # cross-check -- which is what makes the x100 conversion verified
        # rather than assumed.
        master_strike = normalise_strike(row.get("strike"))
        if master_strike is not None and abs(master_strike - sym_strike) > 0.005:
            self._skipped["strike_mismatch"] += 1
            _warn_throttled(
                "strike_mismatch",
                "strike cross-check failed for %s: symbol=%s master=%s -- using the symbol",
                symbol, sym_strike, master_strike,
            )
        strike = sym_strike

        # EXPIRY (F4). Same policy as the strike, and for the same reason: the
        # symbol is the identifier the exchange, the WebSocket and any order
        # actually use. Verified on the shipped master -- symbol expiry equals
        # master expiry on all 5,664 OPTIDX rows -- so this changes no current
        # contract. A disagreement is COUNTED and logged rather than silently
        # resolved: previously the master column won with no diagnostic at all.
        expiry = sym_expiry
        if row.get("expiry"):
            try:
                master_expiry = _parse_date_token(
                    row.get("expiry"), what="master expiry"
                )
            except OptionSymbolError:
                self._skipped["bad_master_expiry"] += 1
                _warn_throttled(
                    "bad_master_expiry",
                    "master expiry %r for %s is unparseable -- using the symbol expiry %s",
                    row.get("expiry"), symbol, sym_expiry,
                )
            else:
                if master_expiry != sym_expiry:
                    self._skipped["expiry_mismatch"] += 1
                    _warn_throttled(
                        "expiry_mismatch",
                        "expiry cross-check failed for %s: symbol=%s master=%s "
                        "-- using the symbol",
                        symbol, sym_expiry, master_expiry,
                    )

        lot_size = None
        try:
            raw_lot = row.get("lotsize")
            lot_size = int(float(str(raw_lot))) if raw_lot not in (None, "") else None
        except (TypeError, ValueError):
            lot_size = None

        return OptionContract(
            symbol=symbol,
            token=token,
            underlying=underlying,
            expiry=expiry,
            strike=strike,
            option_type=option_type,
            exch_seg=exch,
            instrument_type=itype,
            lot_size=lot_size,
        )

    def _insert(self, contract: OptionContract) -> None:
        if contract.symbol in self._by_symbol:
            # Duplicate master entries are common (the vendor ships repeats).
            # First one wins so resolution is deterministic across reloads.
            existing = self._by_symbol[contract.symbol]
            if existing.token != contract.token:
                self._skipped["duplicate"] += 1
            return
        self._by_symbol[contract.symbol] = contract

        key = (contract.underlying, contract.expiry,
               round(contract.strike, 2), contract.option_type)
        self._by_key.setdefault(key, contract)
        self._expiries.setdefault(contract.underlying, set()).add(contract.expiry)
        self._strikes.setdefault((contract.underlying, contract.expiry), set()).add(
            round(contract.strike, 2)
        )

    # -- queries -----------------------------------------------------------
    def resolve(self, symbol: str) -> Optional[OptionContract]:
        """Symbol -> contract (token, expiry, strike, CE/PE). None if unknown."""
        if not symbol:
            return None
        return self._by_symbol.get(str(symbol).strip().upper())

    def has_symbol(self, symbol: str) -> bool:
        return self.resolve(symbol) is not None

    def contract(
        self,
        underlying: str,
        expiry,
        strike: float,
        option_type: str,
    ) -> Optional[OptionContract]:
        """Look up a contract by its four discriminators.

        ``expiry`` accepts ``date``, ``datetime`` or a DDMMMYY/ISO string (F1).
        An unparseable value raises ``OptionInstrumentError`` rather than
        returning ``None``: "not found" and "you passed nonsense" are different
        answers and must not look identical. A valid-but-unknown combination
        still returns ``None``.
        """
        und = str(underlying).strip().upper()
        otype = str(option_type).strip().upper()
        if otype not in _VALID_OPTION_TYPES:
            return None
        exp = _as_date(expiry, name="expiry")
        try:
            stk = round(float(strike), 2)
        except (TypeError, ValueError):
            return None
        return self._by_key.get((und, exp, stk, otype))

    def expiries(
        self,
        underlying: str,
        as_of=None,
        include_expired: bool = False,
    ) -> List[date]:
        """Expiry dates for an underlying, ascending.

        ``as_of`` accepts ``date``, ``datetime`` or a string (F1); ``None``
        means today. ``include_expired`` keeps past expiries (needed to chart
        an expired contract); the default hides them so the UI never offers one.
        """
        und = str(underlying).strip().upper()
        found = sorted(self._expiries.get(und, ()))
        if include_expired:
            return found
        today = _date_or_today(as_of, name="as_of")
        return [d for d in found if d >= today]

    def next_expiry(self, underlying: str, as_of=None) -> Optional[date]:
        live = self.expiries(underlying, as_of=as_of)
        return live[0] if live else None

    def strikes(self, underlying: str, expiry) -> List[float]:
        """Strike ladder for one (underlying, expiry), ascending.

        ``expiry`` accepts ``date``, ``datetime`` or a string (F1); an
        unparseable value raises rather than silently returning an empty
        ladder.
        """
        und = str(underlying).strip().upper()
        exp = _as_date(expiry, name="expiry")
        return sorted(self._strikes.get((und, exp), ()))

    def underlying(self, underlying: str) -> str:
        return str(underlying).strip().upper()

    def supported_underlyings(self) -> List[str]:
        return sorted(self._expiries.keys())

    # -- freshness (F3) ----------------------------------------------------
    def age_hours(self, now: Optional[float] = None) -> Optional[float]:
        """Age of this index's source data in hours, or ``None`` when unknown.

        Uses the ``.master_fetched_at`` sidecar when present (D2) and the file
        mtime otherwise -- ``age_source()`` says which. ``None`` means the index
        was built from in-memory rows (tests, or a future feed), not that the
        data is brand new.
        """
        ref = time.time() if now is None else float(now)
        if self.master_fetched_at is not None:
            return round((ref - self.master_fetched_at.timestamp()) / 3600.0, 3)
        if not self.master_mtime:
            return None
        return round((ref - self.master_mtime) / 3600.0, 3)

    def age_source(self) -> Optional[str]:
        """``"sidecar"``, ``"mtime"`` or ``None`` -- where ``age_hours()`` came from."""
        if self.master_fetched_at is not None:
            return "sidecar"
        if self.master_mtime:
            return "mtime"
        return None

    def is_stale(self, max_age_hours: Optional[float] = None, now: Optional[float] = None) -> bool:
        """True when the source data is older than the freshness threshold.

        ``max_age_hours`` applies to THIS CALL ONLY; it never changes the
        instance (D1), so two callers with different thresholds cannot affect
        each other.

        Unknown age is reported as NOT stale: an index with no file behind it
        cannot be aged. Callers that require a real file should call
        ``master_freshness()`` or ``get_master(require_fresh=True)``, which
        raise instead of guessing.
        """
        age = self.age_hours(now=now)
        if age is None:
            return False
        limit = self.max_age_hours if max_age_hours is None else float(max_age_hours)
        return age > limit

    def content_freshness(
        self,
        as_of=None,
        max_gap_days: Optional[Dict[str, int]] = None,
        required_underlyings: Optional[Sequence[str]] = None,
    ) -> Dict[str, object]:
        """Content-based staleness for this index (D2).

        See :func:`evaluate_content_freshness`. Never fabricates an expiry; it
        only compares the master's own nearest expiry against an upper bound.
        """
        return evaluate_content_freshness(
            self,
            as_of=as_of,
            max_gap_days=max_gap_days,
            required_underlyings=required_underlyings,
        )

    def stats(self, max_age_hours: Optional[float] = None) -> Dict[str, object]:
        """Diagnostics for one index.

        ``max_age_hours`` applies to THIS CALL ONLY (D1). Passing it reports a
        different verdict without altering the instance or any other caller's
        view.
        """
        limit = self.max_age_hours if max_age_hours is None else float(max_age_hours)
        age = self.age_hours()
        return {
            "source": self.source,
            "rows_seen": self._loaded_rows,
            "contracts": len(self._by_symbol),
            "underlyings": self.supported_underlyings(),
            "expiries": {u: len(v) for u, v in self._expiries.items()},
            "skipped": dict(self._skipped),
            # freshness (F3/D2) -- surfaced so a caller can warn the user instead
            # of presenting expiries from a frozen master as if they were current
            "master_mtime": self.master_mtime or None,
            "master_fetched_at": (
                self.master_fetched_at.isoformat() if self.master_fetched_at else None
            ),
            "age_source": self.age_source(),
            "age_hours": age,
            "max_age_hours": limit,
            "is_stale": (age is not None and age > limit),
        }

    def __len__(self) -> int:
        return len(self._by_symbol)

    def __contains__(self, symbol: str) -> bool:
        return self.has_symbol(symbol)


# --------------------------------------------------------------------------
# Content-based freshness (D2) and the combined report Phase 1 will expose
# --------------------------------------------------------------------------


def evaluate_content_freshness(
    master,
    *,
    as_of=None,
    max_gap_days: Optional[Dict[str, int]] = None,
    required_underlyings: Optional[Sequence[str]] = None,
) -> Dict[str, object]:
    """Decide whether the master's CONTENT is current, from its expiry ladder (D2).

    A file timestamp cannot answer this question: ``git checkout`` and ordinary
    copies reset mtime, so the tracked master reports ~0.9 h old while NIFTY's
    nearest expiry is 58 days out -- impossible for a weekly-expiry index.

    The check compares, per underlying, the gap between ``as_of`` and the
    master's OWN nearest live expiry against an upper bound::

        gap_days = (nearest_expiry - as_of).days
        suspicious if nearest_expiry is None   (no expiry data at all)
                 or  gap_days > limit

    It only READS expiries. It never derives, shifts, interpolates or
    substitutes one: a stale verdict means "this data looks old", never "here
    is the expiry it should have had".

    ``required_underlyings`` defaults to the underlyings the index actually
    contains, falling back to ``SUPPORTED_UNDERLYINGS`` when the index is empty
    (so an unusable master is still reported as stale rather than as "nothing
    to check").
    """
    today = _date_or_today(as_of, name="as_of") if as_of is not None else date.today()

    thresholds: Dict[str, int] = dict(DEFAULT_MAX_EXPIRY_GAP_DAYS)
    if max_gap_days:
        for key, value in max_gap_days.items():
            thresholds[str(key).strip().upper()] = int(value)

    if required_underlyings is None:
        required = list(master.supported_underlyings()) or list(SUPPORTED_UNDERLYINGS)
    else:
        required = [str(u).strip().upper() for u in required_underlyings]

    per_underlying: Dict[str, Dict[str, object]] = {}
    suspicious: List[str] = []
    missing: List[str] = []

    for underlying in required:
        limit = thresholds.get(underlying, DEFAULT_MAX_EXPIRY_GAP_DAYS_UNKNOWN)
        nearest = master.next_expiry(underlying, as_of=today)
        if nearest is None:
            # No fabrication: report the absence, do not invent a date.
            per_underlying[underlying] = {
                "nearest_expiry": None,
                "gap_days": None,
                "max_gap_days": limit,
                "has_expiries": False,
                "is_suspicious": True,
            }
            missing.append(underlying)
            suspicious.append(underlying)
            continue

        gap_days = (nearest - today).days
        is_bad = gap_days > limit
        per_underlying[underlying] = {
            "nearest_expiry": nearest.isoformat(),
            "gap_days": gap_days,
            "max_gap_days": limit,
            "has_expiries": True,
            "is_suspicious": is_bad,
        }
        if is_bad:
            suspicious.append(underlying)

    if missing:
        reason = "no_expiry_data"
    elif suspicious:
        reason = "nearest_expiry_too_far"
    else:
        reason = None

    return {
        "as_of": today.isoformat(),
        "thresholds": thresholds,
        "underlyings": per_underlying,
        "suspicious": sorted(suspicious),
        "missing_underlyings": sorted(missing),
        "is_content_stale": bool(suspicious),
        "reason": reason,
    }


def freshness_report(
    path: Optional[str] = None,
    *,
    as_of=None,
    max_age_hours: Optional[float] = None,
    max_gap_days: Optional[Dict[str, int]] = None,
    underlyings: Optional[Sequence[str]] = SUPPORTED_UNDERLYINGS,
    include_content: bool = True,
) -> Dict[str, object]:
    """One document describing whether the instrument master can be trusted.

    This is the single entry point Phase 1 should expose through ``/api/options/*``
    and the health response, so both surfaces can never disagree.

    FILE-AGE and CONTENT staleness are reported separately and then combined,
    because they mean different things:

    * ``file_age`` -- nobody has verified the master for a while
    * ``content``  -- the master is internally implausible (nearest expiry too
      far away), which is what a genuinely stale master actually looks like

    ``stale_reason`` is ``None``, ``"file_age"``, ``"content"`` or
    ``"file_age+content"`` -- deliberately more informative than a single bool.

    ``include_content=False`` performs a single ``os.stat`` and skips building
    the index; use it for a cheap health probe.

    ``usable`` is ALWAYS a bool (N1) so a caller can branch on it without
    tri-state handling:

    * ``include_content=True``  -> ``True`` only when the master loads AND at
      least one required underlying has at least one expiry. A missing,
      unreadable, empty or all-expired master is ``False``.
    * ``include_content=False`` -> ``True`` when the master file exists and is
      readable; content is not assessed in this mode, so ``True`` here means
      "loadable", not "complete".
    """
    master_path = path or default_master_path()

    file_info = None
    file_error = None
    try:
        file_info = master_freshness(master_path, max_age_hours=max_age_hours)
    except OptionInstrumentError as exc:
        file_error = str(exc)

    content = None
    content_error = None
    usable = file_info is not None          # cheap-mode definition
    if include_content:
        usable = False                      # definitive until proven otherwise
        try:
            master = get_master(master_path, underlyings=underlyings)
            content = evaluate_content_freshness(
                master, as_of=as_of, max_gap_days=max_gap_days
            )
            usable = any(
                bool(entry["has_expiries"])
                for entry in content["underlyings"].values()
            )
        except OptionInstrumentError as exc:
            content_error = str(exc)
            usable = False

    is_file_age_stale = bool(file_info["is_stale"]) if file_info else None
    is_content_stale = bool(content["is_content_stale"]) if content else None

    reasons: List[str] = []
    if is_file_age_stale:
        reasons.append("file_age")
    if is_content_stale:
        reasons.append("content")

    return {
        "path": master_path,
        "file": file_info,
        "content": content,
        "file_error": file_error,
        "content_error": content_error,
        "is_file_age_stale": is_file_age_stale,
        "is_content_stale": is_content_stale,
        "is_stale": bool(reasons) if (file_info or content) else None,
        "stale_reason": "+".join(reasons) if reasons else None,
        "usable": usable,
    }


# --------------------------------------------------------------------------
# Process-wide lazy singleton
# --------------------------------------------------------------------------

_MASTER_LOCK = threading.Lock()
_MASTER: Optional[OptionInstrumentMaster] = None
_MASTER_KEY: Optional[Tuple[str, float, int]] = None


def _file_key(path: str) -> Tuple[str, float, int]:
    """Cache key for a master file. Raises OptionMasterUnavailable (F5)."""
    info = _stat_master(path)
    return (os.path.abspath(path), info.st_mtime, info.st_size)


def _read_master_fetched_at(master_path: str):
    """Read the optional ``<master>.master_fetched_at`` sidecar (D2).

    Returns ``(datetime|None, error|None)``. The sidecar records when the
    master was *verified* current, which is the only thing that survives a
    ``git checkout`` or a plain copy -- the file's own mtime does not.

    Absent is normal and returns ``(None, None)``. A present-but-unparseable
    sidecar returns ``(None, reason)`` so the caller can report it and fall
    back to mtime rather than silently trusting either.
    """
    sidecar = master_path + _MASTER_FETCHED_AT_SUFFIX
    try:
        with open(sidecar, "r", encoding="utf-8") as fh:
            raw = fh.read(200).strip()
    except FileNotFoundError:
        return None, None
    except OSError as exc:
        return None, "sidecar unreadable: %s" % exc

    if not raw:
        return None, "sidecar is empty"
    try:
        stamp = datetime.fromisoformat(raw)
    except ValueError:
        return None, "sidecar is not ISO-8601: %r" % raw[:40]

    # A sidecar dated in the future is not evidence of freshness -- it is a
    # clock/typo error, and trusting it would let a negative age masquerade as
    # "brand new". Small skew is tolerated; anything beyond that is rejected so
    # the caller falls back to mtime and reports the problem.
    if stamp.timestamp() > time.time() + _SIDECAR_FUTURE_TOLERANCE_SEC:
        return None, "sidecar timestamp is in the future: %s" % stamp.isoformat()

    return stamp, None


def master_freshness(
    path: Optional[str] = None,
    max_age_hours: Optional[float] = None,
    now: Optional[float] = None,
) -> Dict[str, object]:
    """Report how old the master is, without building the index (F3, D2).

    One ``os.stat`` (plus an optional tiny sidecar read) -- cheap enough for a
    request path or a health check, and it never loads or caches the 37.7 MB
    file. Raises ``OptionMasterUnavailable`` when the file cannot be read.

    Age is taken from ``<master>.master_fetched_at`` when that sidecar exists,
    and from the file mtime otherwise. ``age_source`` says which was used, so a
    consumer can tell "verified 2 h ago" from "this file was copied 2 h ago".
    This is FILE-AGE freshness only; content staleness is reported separately
    by :func:`evaluate_content_freshness`.
    """
    master_path = path or default_master_path()
    info = _stat_master(master_path)
    ref = time.time() if now is None else float(now)
    limit = (
        DEFAULT_MAX_MASTER_AGE_HOURS if max_age_hours is None else float(max_age_hours)
    )

    fetched_at, sidecar_error = _read_master_fetched_at(master_path)
    if fetched_at is not None:
        age_hours = round((ref - fetched_at.timestamp()) / 3600.0, 3)
        age_source = "sidecar"
    else:
        age_hours = round((ref - info.st_mtime) / 3600.0, 3)
        age_source = "mtime"

    return {
        "path": master_path,
        "master_mtime": info.st_mtime,
        "fetched_at": fetched_at.isoformat() if fetched_at is not None else None,
        "age_source": age_source,
        "sidecar_error": sidecar_error,
        "size": info.st_size,
        "age_hours": age_hours,
        "max_age_hours": limit,
        "is_stale": age_hours > limit,
    }


def is_master_stale(
    path: Optional[str] = None, max_age_hours: Optional[float] = None
) -> bool:
    """True when the master file is older than the threshold (F3)."""
    return bool(master_freshness(path=path, max_age_hours=max_age_hours)["is_stale"])


def get_master(
    path: Optional[str] = None,
    *,
    force_reload: bool = False,
    underlyings: Optional[Sequence[str]] = SUPPORTED_UNDERLYINGS,
    require_fresh: bool = False,
    max_age_hours: Optional[float] = None,
) -> OptionInstrumentMaster:
    """Return the cached index, rebuilding when the master file changes.

    The broker republishes the master daily (and the app rewrites the cache
    at 08:00 IST), so a stale in-process index would hide new expiries. The
    ``(mtime, size)`` key makes that automatic without polling.

    Raises ``OptionMasterUnavailable`` when the file is missing or unreadable,
    and ``OptionMasterStale`` when ``require_fresh=True`` and the file is older
    than the threshold (F3). By default a stale master is still served -- the
    index reports its own age via ``stats()``/``is_stale()`` so the caller can
    warn the user, which is better than taking the options tab down. Nothing
    here ever invents an expiry to cover for missing data.
    """
    master_path = path or default_master_path()
    key = _file_key(master_path)                  # F5: uniform error surface
    fetched_at, _sidecar_error = _read_master_fetched_at(master_path)   # D2

    if require_fresh:
        # Threshold applies to THIS CALL ONLY (D1). Age prefers the verified
        # sidecar timestamp over mtime, since mtime is reset by a copy.
        limit = (
            DEFAULT_MAX_MASTER_AGE_HOURS
            if max_age_hours is None
            else float(max_age_hours)
        )
        age_hours = (time.time() - (fetched_at.timestamp() if fetched_at else key[1])) / 3600.0
        if age_hours > limit:
            raise OptionMasterStale(
                "instrument master is %.1f h old (limit %.1f h): %s -- refresh it "
                "rather than serving stale expiries"
                % (age_hours, limit, master_path)
            )

    global _MASTER, _MASTER_KEY
    with _MASTER_LOCK:
        if (
            force_reload
            or _MASTER is None
            or _MASTER_KEY != key
            or _MASTER.source != master_path
        ):
            rows = load_option_rows(master_path, underlyings=underlyings)
            # D1: the shared singleton is ALWAYS built with the module default.
            # A caller's `max_age_hours` is a per-call gate (above) and is
            # deliberately NOT stored here -- storing it is what made one
            # caller's threshold silently become every caller's threshold.
            _MASTER = OptionInstrumentMaster.from_rows(
                rows,
                source=master_path,
                master_mtime=key[1],
                master_fetched_at=fetched_at,
                max_age_hours=None,
                underlyings=underlyings,
            )
            _MASTER_KEY = key
        return _MASTER


def reload_master(
    path: Optional[str] = None,
    *,
    max_age_hours: Optional[float] = None,
    require_fresh: bool = False,
) -> OptionInstrumentMaster:
    """Force a rebuild (used by the daily universe sync, and by tests).

    ``max_age_hours`` is a per-call gate used only when ``require_fresh=True``;
    it is never stored on the rebuilt index (D1).
    """
    return get_master(
        path,
        force_reload=True,
        max_age_hours=max_age_hours,
        require_fresh=require_fresh,
    )


def warm(
    path: Optional[str] = None,
    *,
    max_age_hours: Optional[float] = None,
    max_gap_days: Optional[Dict[str, int]] = None,
) -> Optional[OptionInstrumentMaster]:
    """Best-effort preload for startup. Never raises.

    Logs (rather than prints) when the master is unavailable, when its files are
    older than ``max_age_hours``, and when its CONTENT looks stale (D2) -- the
    case a file timestamp cannot see. It never fabricates an expiry to cover
    either condition.
    """
    try:
        master = get_master(path)
    except OptionInstrumentError as exc:
        logger.warning("instrument master unavailable: %s", exc)
        return None
    except Exception as exc:                      # pragma: no cover - defensive
        logger.warning("instrument master preload failed: %s", exc)
        return None

    limit = master.max_age_hours if max_age_hours is None else float(max_age_hours)
    if master.is_stale(limit):
        logger.warning(
            "instrument master is %.1f h old (limit %.1f h, via %s); expiries may "
            "be missing or wrong: %s",
            master.age_hours(),
            limit,
            master.age_source(),
            master.source,
        )

    try:
        content = master.content_freshness(max_gap_days=max_gap_days)
    except Exception as exc:                      # pragma: no cover - defensive
        logger.warning("instrument-master content check failed: %s", exc)
        return master

    if content["is_content_stale"]:
        logger.warning(
            "instrument master CONTENT looks stale (%s) -- nearest-expiry gap "
            "exceeds the expected maximum; refresh the master instead of showing "
            "these expiries: %s",
            content["reason"],
            {
                underlying: (entry["gap_days"], entry["max_gap_days"])
                for underlying, entry in content["underlyings"].items()
                if entry["is_suspicious"]
            },
        )
    return master


def _reset_cache() -> None:
    """Test helper: drop the process-wide index."""
    global _MASTER, _MASTER_KEY
    with _MASTER_LOCK:
        _MASTER = None
        _MASTER_KEY = None


__all__ = [
    "OptionContract",
    "OptionInstrumentMaster",
    "OptionInstrumentError",
    "OptionMasterUnavailable",
    "OptionMasterStale",
    "OptionSymbolError",
    "SUPPORTED_UNDERLYINGS",
    "INDEX_OPTION_INSTRUMENT_TYPES",
    "DEFAULT_MAX_MASTER_AGE_HOURS",
    "DEFAULT_MAX_EXPIRY_GAP_DAYS",
    "DEFAULT_MAX_EXPIRY_GAP_DAYS_UNKNOWN",
    "parse_option_symbol",
    "parse_master_expiry",
    "normalise_strike",
    "load_option_rows",
    "default_master_path",
    "master_freshness",
    "is_master_stale",
    "evaluate_content_freshness",
    "freshness_report",
    "get_master",
    "reload_master",
    "warm",
]
