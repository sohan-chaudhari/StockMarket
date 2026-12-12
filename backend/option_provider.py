"""Angel One option-data provider adapters -- Phase 2C.2B (Stage 1).

WHY THIS MODULE EXISTS
----------------------
The installed SmartAPI SDK (`smartapi-python 1.3.5`) does not expose
``optionGreek`` or ``getMarketData`` at all -- verified from the SDK's own method
inventory (only ``generateSession``/``ltpData``/``getCandleData``/order routes).
So both live option feeds must be issued as plain HTTPS POSTs.

HARD RULES (Phase 2C.2B section 3)
----------------------------------
* The caller supplies an EXISTING authenticated session. This module NEVER logs
  in, never calls ``generateSession``, never reads credentials from the
  environment and never falls back to a production credential.
* Bounded timeout, no retries, no polling loop.
* Response structure and field types are validated; anything missing or
  invalid becomes ``None`` -- never ``0``.
* Provider entitlement is NOT assumed. A 403 is returned as an AMBIGUOUS access
  denial (it may be entitlement or throttling); the caller decides nothing
  until it has evidence.

All requests are inert until a session is supplied, so importing this module is
free and the test suite never touches the network.
"""

from __future__ import annotations

import json
import os
import logging
from dataclasses import dataclass, field
from datetime import date
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Endpoints (verified from the sibling integration's working code, not official docs)
# ---------------------------------------------------------------------------
BASE_URL = "https://apiconnect.angelone.in"
OPTION_GREEK_PATH = "/rest/secure/angelbroking/marketData/v1/optionGreek"
#: FULL-quote route. Measured 2026-11-03: `marketData/v1/quote` is REJECTED by the
#: provider's WAF ("Request Rejected" HTML), while `optionGreek` on the
#: `marketData` family is accepted. The documented Market Data route lives on the
#: `market` family; `OPTIONS_QUOTE_PATH` allows an operator to override it
#: without a code change if the provider moves it again.
QUOTE_PATH = "/rest/secure/angelbroking/market/v1/quote"
QUOTE_PATH_ENV = "OPTIONS_QUOTE_PATH"


def quote_path() -> str:
    """Effective quote route (env override, else the measured default)."""
    override = (os.getenv(QUOTE_PATH_ENV, "") or "").strip()
    return override or QUOTE_PATH

DEFAULT_TIMEOUT_SEC = 10.0
MAX_TIMEOUT_SEC = 30.0

EXCH_SEG = "NFO"
VALID_OPTION_TYPES = ("CE", "PE")

#: IV is expressed in percent by the provider; anything outside this band is a
#: parse/shape failure rather than a market condition.
IV_MIN, IV_MAX = 0.0, 500.0

_MONTHS = ("JAN", "FEB", "MAR", "APR", "MAY", "JUN",
           "JUL", "AUG", "SEP", "OCT", "NOV", "DEC")


# ---------------------------------------------------------------------------
# Typed provider errors
# ---------------------------------------------------------------------------

class OptionProviderError(Exception):
    """Base class for every provider failure.

    ``code`` is stable and machine-readable; ``retryable`` says whether a later
    attempt could plausibly succeed (the caller still decides -- this module
    never retries by itself).
    """

    code = "provider_error"
    retryable = False

    def __init__(self, message: str, *, status: Optional[int] = None,
                 provider_message: str = "", details: Optional[dict] = None):
        super().__init__(message)
        self.status = status
        self.provider_message = provider_message or ""
        self.details = details or {}

    def as_dict(self) -> dict:
        return {
            "code": self.code,
            "message": str(self),
            "status": self.status,
            "provider_message": self.provider_message,
            "retryable": self.retryable,
            "details": self.details,
        }


class ProviderNotAuthorized(OptionProviderError):
    """No usable session, or the provider rejected it outright (401)."""

    code = "not_authorized"
    retryable = False


class ProviderAccessDenied(OptionProviderError):
    """HTTP 403.

    Deliberately AMBIGUOUS: it may mean the app lacks the endpoint entitlement
    or that the account is being throttled. Phase 2C.1 measured that the sibling
    integration treats 403 as throttling, which would silently mis-file a genuine
    entitlement gap. Nothing here decides; ``ambiguous`` stays True and the
    caller records the reason as UNKNOWN until staging proves otherwise.
    """

    code = "access_denied"
    retryable = False

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.ambiguous = True


class ProviderThrottled(OptionProviderError):
    """HTTP 429 -- an explicit rate limit."""

    code = "throttled"
    retryable = True


class ProviderUnavailable(OptionProviderError):
    """Transport failure, timeout, or a 5xx."""

    code = "provider_unavailable"
    retryable = True


class ProviderMalformed(OptionProviderError):
    """The response arrived but did not have the expected shape."""

    code = "malformed_response"
    retryable = False


class SingleFlightTimeout(OptionProviderError):
    """A concurrent fetch for the same key did not finish inside its budget.

    PHASE 2C.2D: a follower waits for the LEADER's published budget and then
    fails with this error instead of starting a second provider request. A retry
    is meaningful (the leader's own provider call timed out), but it must be a
    deliberate, later attempt -- never an automatic duplicate.
    """

    code = "single_flight_timeout"
    retryable = True


# ---------------------------------------------------------------------------
# Session + request plumbing
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class ProviderSession:
    """An already-authenticated SmartAPI session.

    Supplied by the caller (from ``angelone_service``). This module never
    creates one, so it can never disturb the live production session.
    """

    jwt_token: str
    api_key: str
    user_type: str = "USER"
    source_id: str = "WEB"
    client_local_ip: str = "127.0.0.1"
    client_public_ip: str = "127.0.0.1"
    mac_address: str = "00:00:00:00:00:00"

    def headers(self) -> Dict[str, str]:
        token = self.jwt_token or ""
        auth = token if token.lower().startswith("bearer ") else "Bearer %s" % token
        return {
            "Authorization": auth,
            "Content-Type": "application/json",
            "Accept": "application/json",
            "X-UserType": self.user_type,
            "X-SourceID": self.source_id,
            "X-ClientLocalIP": self.client_local_ip,
            "X-ClientPublicIP": self.client_public_ip,
            "X-MACAddress": self.mac_address,
            "X-PrivateKey": self.api_key,
        }


def _clamp_timeout(timeout: Optional[float]) -> float:
    if timeout is None:
        return DEFAULT_TIMEOUT_SEC
    try:
        value = float(timeout)
    except (TypeError, ValueError):
        return DEFAULT_TIMEOUT_SEC
    if value <= 0:
        return DEFAULT_TIMEOUT_SEC
    return min(value, MAX_TIMEOUT_SEC)


def resolve_timeout(timeout: Optional[float]) -> float:
    """The effective per-request timeout, clamped to the provider bounds.

    Public so the single-flight budget (``option_live_service``) derives the
    leader's maximum duration from the SAME value the requests will actually
    use, instead of guessing.
    """
    return _clamp_timeout(timeout)


def _post_json(path: str, payload: dict, session: ProviderSession,
               timeout: Optional[float], *, http_post=None) -> dict:
    """One POST, one attempt, no retry.

    ``http_post`` exists so tests can inject a fake transport; production calls
    ``requests.post`` lazily so importing this module needs no network library.
    """
    if not isinstance(session, ProviderSession) or not session.jwt_token:
        raise ProviderNotAuthorized("no authenticated session supplied")
    if not session.api_key:
        raise ProviderNotAuthorized("session has no api_key")

    if http_post is None:                                  # pragma: no cover - network
        import requests
        http_post = requests.post

    url = BASE_URL + path
    bounded = _clamp_timeout(timeout)
    try:
        response = http_post(url, json=payload, headers=session.headers(),
                             timeout=bounded)
    except OptionProviderError:
        # Never re-wrap an error that is already typed (a wrapper/throttle layer
        # above the transport may raise ProviderThrottled/NotAuthorized).
        raise
    except Exception as exc:
        # A transport failure must never be mistaken for "no data".
        raise ProviderUnavailable(
            "request to %s failed: %s" % (path, exc),
            details={"endpoint": path, "timeout_sec": bounded},
        ) from exc

    status = getattr(response, "status_code", None)
    body_text = getattr(response, "text", "") or ""

    if status == 401:
        raise ProviderNotAuthorized(
            "provider rejected the session (HTTP 401)",
            status=status, provider_message=body_text[:200],
        )
    if status == 403:
        raise ProviderAccessDenied(
            "HTTP 403 -- entitlement or throttling, reason UNKNOWN",
            status=status, provider_message=body_text[:200],
        )
    if status == 429:
        raise ProviderThrottled(
            "provider rate limit (HTTP 429)",
            status=status, provider_message=body_text[:200],
        )
    if status is None or status >= 500:
        raise ProviderUnavailable(
            "provider unavailable (HTTP %s)" % status,
            status=status, provider_message=body_text[:200],
        )
    if status != 200:
        raise ProviderMalformed(
            "unexpected HTTP %s" % status,
            status=status, provider_message=body_text[:200],
        )

    try:
        data = response.json()
    except (ValueError, json.JSONDecodeError) as exc:
        raise ProviderMalformed(
            "response was not valid JSON", status=status,
            provider_message=body_text[:200],
        ) from exc
    if not isinstance(data, dict):
        raise ProviderMalformed("response root was not an object", status=status)
    return data


# ---------------------------------------------------------------------------
# Small coercion helpers -- unknown is None, never 0
# ---------------------------------------------------------------------------

def _num(value) -> Optional[float]:
    """Decimal-string aware float coercion. Returns ``None`` for anything else."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        f = float(value)
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            f = float(text)
        except ValueError:
            return None
    else:
        return None
    if f != f or f in (float("inf"), float("-inf")):        # NaN / inf
        return None
    return f


def _int_or_none(value) -> Optional[int]:
    f = _num(value)
    return None if f is None else int(f)


def _text_or_none(value) -> Optional[str]:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


#: Message markers that mean the provider is throttling us. Checked FIRST so
#: "Access denied because of exceeding access rate" is never read as auth.
_RATE_MARKERS = ("access rate", "rate limit", "rate-limit", "too many request", "throttl")
#: Message markers that unambiguously mean the session/token is dead.
_AUTH_MARKERS = ("invalid token", "token expired", "session expired", "unauthorized",
                 "not authorized", "authentication", "jwt", "not logged in",
                 "please login", "login failed")


def classify_provider_message(message: Optional[str]) -> Optional[str]:
    """``"rate_limited"`` / ``"auth"`` / ``None`` for a provider message.

    PHASE 2C.2C (L3): Angel One frequently answers HTTP 200 with
    ``status:false`` and an auth message ("Invalid Token") when the REST session
    has expired. Reporting that as ``malformed_response`` told an operator the
    wrong thing. Only an UNAMBIGUOUS marker reclassifies the failure; anything
    else (including a bare "access denied") stays ambiguous and is reported as a
    malformed/refused response rather than being guessed at.
    """
    text = (message or "").strip().lower()
    if not text:
        return None
    if any(marker in text for marker in _RATE_MARKERS):
        return "rate_limited"
    if any(marker in text for marker in _AUTH_MARKERS):
        return "auth"
    return None


def _raise_status_false(message: str):
    """Map a ``status:false`` body onto the correct typed error."""
    kind = classify_provider_message(message)
    if kind == "rate_limited":
        raise ProviderThrottled(
            "provider throttled the request: %s" % (message or "no message"),
            provider_message=message,
        )
    if kind == "auth":
        raise ProviderNotAuthorized(
            "provider rejected the session: %s" % (message or "no message"),
            provider_message=message,
        )
    raise ProviderMalformed(
        "provider returned status=false: %s" % (message or "no message"),
        provider_message=message,
    )


def render_expiry(value: date) -> str:
    """Master-format expiry: ``DDMMMYYYY`` (e.g. ``29DEC2026``).

    The instrument master stores exactly this form (measured: ``07JUL2026``) and
    the sibling passes that literal straight to ``optionGreek``. Whether the
    provider accepts other forms is unverified, so we reproduce the master's own.
    """
    return "%02d%s%04d" % (value.day, _MONTHS[value.month - 1], value.year)


# ---------------------------------------------------------------------------
# optionGreek adapter
# ---------------------------------------------------------------------------

def _normalise_greek_row(raw: dict) -> Tuple[Optional[dict], Optional[str]]:
    """One provider row -> (normalised row, issue-code).

    Returns ``(None, reason)`` when the row cannot even identify a contract.
    Numeric fields that are missing or invalid become ``None`` and raise an
    issue code, so the caller can report "field absent" separately from
    "field out of range".
    """
    if not isinstance(raw, dict):
        return None, "row_not_object"

    strike = _num(raw.get("strikePrice"))
    option_type = _text_or_none(raw.get("optionType"))
    if strike is None or strike <= 0:
        return None, "strike_invalid"
    if option_type is None:
        return None, "option_type_missing"
    option_type = option_type.upper()
    if option_type not in VALID_OPTION_TYPES:
        return None, "option_type_invalid"

    issues: List[str] = []

    iv = _num(raw.get("impliedVolatility"))
    if iv is None:
        issues.append("iv_missing")
    elif not (IV_MIN < iv <= IV_MAX):
        issues.append("iv_out_of_range")
        iv = None

    delta = _num(raw.get("delta"))
    if delta is None:
        issues.append("delta_missing")
    elif not (-1.0 <= delta <= 1.0):
        issues.append("delta_out_of_range")
        delta = None

    gamma = _num(raw.get("gamma"))
    if gamma is None:
        issues.append("gamma_missing")
    elif gamma < 0:
        issues.append("gamma_out_of_range")
        gamma = None

    vega = _num(raw.get("vega"))
    if vega is None:
        issues.append("vega_missing")
    elif vega < 0:
        issues.append("vega_out_of_range")
        vega = None

    theta = _num(raw.get("theta"))
    if theta is None:
        issues.append("theta_missing")
    elif theta > 0:
        # Theta is a decay term; a positive value means the field is not theta.
        issues.append("theta_out_of_range")
        theta = None

    volume = _int_or_none(raw.get("tradeVolume"))
    if volume is not None and volume < 0:
        issues.append("volume_out_of_range")
        volume = None

    row = {
        "strike": round(strike, 4),
        "option_type": option_type,
        "iv": iv,
        "delta": delta,
        "gamma": gamma,
        "theta": theta,
        "vega": vega,
        "volume": volume,
        "expiry_raw": _text_or_none(raw.get("expiry")),
        "underlying_raw": _text_or_none(raw.get("name")),
        # The greeks payload carries no timestamp and no token (Phase 2C.1
        # finding): both stay None rather than being invented.
        "token": None,
        "timestamp": None,
        "source": "optionGreek",
        "issues": issues,
    }
    return row, None


def fetch_option_greek(session: ProviderSession,
                       underlying: str,
                       expiry: date,
                       *,
                       timeout: Optional[float] = None,
                       http_post=None) -> List[dict]:
    """POST ``optionGreek`` for one (underlying, expiry) and normalise the rows.

    Raises a typed ``OptionProviderError`` subclass; it never returns mock data
    and never retries.
    """
    name = (underlying or "").strip().upper()
    if not name:
        raise ProviderMalformed("underlying is required")
    if not isinstance(expiry, date):
        raise ProviderMalformed("expiry must be a date")

    payload = {"name": name, "expirydate": render_expiry(expiry)}
    data = _post_json(OPTION_GREEK_PATH, payload, session, timeout, http_post=http_post)

    if data.get("status") is False:
        message = _text_or_none(data.get("message")) or ""
        # A provider-declared failure is not data. L3: classify it from the
        # message instead of always reporting "malformed".
        _raise_status_false(message)

    rows_raw = data.get("data")
    if rows_raw is None:
        raise ProviderMalformed("response has no 'data' field",
                                provider_message=_text_or_none(data.get("message")) or "")
    if not isinstance(rows_raw, list):
        raise ProviderMalformed("'data' was not a list")

    normalised: List[dict] = []
    rejected: Dict[str, int] = {}
    for raw in rows_raw:
        row, reason = _normalise_greek_row(raw)
        if row is None:
            rejected[reason or "unknown"] = rejected.get(reason or "unknown", 0) + 1
            continue
        normalised.append(row)

    logger.debug("optionGreek %s %s: %d rows accepted, %d rejected",
                 name, render_expiry(expiry), len(normalised), sum(rejected.values()))
    if rejected:
        logger.debug("optionGreek rejected rows by reason: %s", rejected)
    return normalised


# ---------------------------------------------------------------------------
# FULL quote adapter
# ---------------------------------------------------------------------------

def _normalise_quote_row(raw: dict, exchange: str) -> Tuple[Optional[dict], Optional[str]]:
    if not isinstance(raw, dict):
        return None, "row_not_object"

    token = _text_or_none(raw.get("symbolToken")) or _text_or_none(raw.get("token"))
    if token is None:
        return None, "token_missing"

    ltp = _num(raw.get("ltp"))
    if ltp is not None and ltp <= 0:
        ltp = None

    # Measured 2026-11-03: the FULL quote carries OI as "opnInterest" (not "oi").
    oi = _int_or_none(raw.get("oi", raw.get("opnInterest", raw.get("openInterest"))))
    if oi is not None and oi < 0:
        oi = None

    volume = _int_or_none(raw.get("tradeVolume", raw.get("volume")))
    if volume is not None and volume < 0:
        volume = None

    bid = _num(raw.get("bidprice"))
    ask = _num(raw.get("askprice"))
    # A zero/negative bid or ask means "unknown", not "free".
    bid = bid if (bid is not None and bid > 0) else None
    ask = ask if (ask is not None and ask > 0) else None

    depth = raw.get("depth") if isinstance(raw.get("depth"), dict) else {}

    def _best_level(side):
        """Top-of-book from the depth ladder (FULL mode has no bidprice/askprice)."""
        levels = depth.get(side)
        if isinstance(levels, list) and levels and isinstance(levels[0], dict):
            return _num(levels[0].get("price")), _int_or_none(levels[0].get("quantity"))
        return None, None

    if bid is None:
        bid, _bq = _best_level("buy")
        if bid is not None and bid <= 0:
            bid = None
    if ask is None:
        ask, _aq = _best_level("sell")
        if ask is not None and ask <= 0:
            ask = None

    return {
        "token": token,
        "exchange": _text_or_none(raw.get("exchange")) or exchange,
        "ltp": ltp,
        "open": _num(raw.get("open")),
        "high": _num(raw.get("high")),
        "low": _num(raw.get("low")),
        "close": _num(raw.get("close")),
        "oi": oi,
        # The provider's percentage, kept verbatim and clearly named.
        "oi_change_percent": _num(raw.get("oichange", raw.get("oi_change_percent"))),
        # Absolute OI change is NEVER derived here (see option_chain_merge).
        "oi_change": None,
        "volume": volume,
        "bid": bid,
        "ask": ask,
        "bid_qty": _int_or_none(raw.get("bidqty", raw.get("bid_qty"))) or _best_level("buy")[1],
        "ask_qty": _int_or_none(raw.get("askqty", raw.get("ask_qty"))) or _best_level("sell")[1],
        "depth": {
            "buy": depth.get("buy") if isinstance(depth.get("buy"), list) else None,
            "sell": depth.get("sell") if isinstance(depth.get("sell"), list) else None,
        },
        "timestamp": (_text_or_none(raw.get("exchTradeTime"))
                      or _text_or_none(raw.get("exchFeedTime"))
                      or _text_or_none(raw.get("lastTradedTime"))),
        "source": "quote_full",
    }, None


def fetch_quote_full(session: ProviderSession,
                     tokens: Iterable[str],
                     exchange: str = EXCH_SEG,
                     *,
                     timeout: Optional[float] = None,
                     http_post=None,
                     path: Optional[str] = None,
                     capture: Optional[list] = None) -> List[dict]:
    """POST the FULL quote for a batch of contract tokens.

    The provider's batch cap is unverified, so the caller must size the batch
    (LEVERAGE's own REST live-price cap is 50).
    """
    tok_list = [str(t).strip() for t in (tokens or []) if str(t or "").strip()]
    if not tok_list:
        return []
    exch = (exchange or EXCH_SEG).strip().upper()
    payload = {"mode": "FULL", "exchangeTokens": {exch: tok_list}}

    data = _post_json(path or quote_path(), payload, session, timeout, http_post=http_post)

    if data.get("status") is False:
        message = _text_or_none(data.get("message")) or ""
        _raise_status_false(message)

    rows_raw = data.get("data")
    if rows_raw is None:
        raise ProviderMalformed("response has no 'data' field")
    # Some provider builds wrap the rows: {"data": {"fetched": [...]}}.
    if isinstance(rows_raw, dict):
        wrapped = rows_raw.get("fetched")
        rows_raw = wrapped if isinstance(wrapped, list) else []
    if not isinstance(rows_raw, list):
        raise ProviderMalformed("'data' was not a list")

    if capture is not None:
        capture.extend(rows_raw)

    out: List[dict] = []
    for raw in rows_raw:
        row, reason = _normalise_quote_row(raw, exch)
        if row is None:
            logger.debug("quote row rejected: %s", reason)
            continue
        out.append(row)
    return out


# ---------------------------------------------------------------------------
# Batch sizing
# ---------------------------------------------------------------------------

#: Lifted from the existing equity REST cap (main.MAX_BATCH_SIZE = 50) so option
#: requests stay within the same account-level envelope.
MAX_QUOTE_TOKENS_PER_CALL = 50


def chunked(items: Sequence[str], size: int = MAX_QUOTE_TOKENS_PER_CALL) -> List[List[str]]:
    step = max(1, int(size))
    return [list(items[i:i + step]) for i in range(0, len(items), step)]


__all__ = [
    "BASE_URL", "OPTION_GREEK_PATH", "QUOTE_PATH", "MAX_QUOTE_TOKENS_PER_CALL",
    "ProviderSession", "OptionProviderError", "ProviderNotAuthorized",
    "ProviderAccessDenied", "ProviderThrottled", "ProviderUnavailable",
    "ProviderMalformed", "SingleFlightTimeout", "render_expiry",
    "fetch_option_greek", "fetch_quote_full",
    "chunked", "classify_provider_message", "resolve_timeout", "quote_path", "QUOTE_PATH_ENV",
]
