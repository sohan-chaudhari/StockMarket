"""
Institutional Options Analytics endpoints — GEX/DEX/VEX/Charm, Flow (PCR/IV
skew/OI walls), and Dealer Positioning (EIFE composite institutional signal).

All data is computed on a 180s cycle in scripts/engine/data_worker.py
(_compute_eife) and cached in-memory on the symbol cache object; DB history
endpoints read the persistence tables added in Phase 1 for charting.

Endpoints:
  GET /api/analytics/gex/<symbol>                 — live GEX snapshot
  GET /api/analytics/gex/<symbol>/history          — GEX history for charts
  GET /api/analytics/dex/<symbol>                  — live DEX snapshot
  GET /api/analytics/vex/<symbol>                  — live VEX (vanna) snapshot
  GET /api/analytics/charm/<symbol>                — live Charm snapshot
  GET /api/analytics/theta-vega/<symbol>           — live net theta/vega dollar exposure
  GET /api/analytics/vex-dex/<symbol>/history      — combined DEX/VEX/Charm history
  GET /api/analytics/flow/<symbol>                 — live PCR/IV-skew/walls/HHI snapshot
  GET /api/analytics/flow/<symbol>/history         — flow history for charts
  GET /api/analytics/dealer-positioning/<symbol>   — EIFE composite signal (IFS, confidence, pillar votes)
  GET /api/analytics/expected-move/<symbol>        — live 1SD/2SD/3SD move from ATM straddle
  GET /api/analytics/liquidity/<symbol>            — live per-strike liquidity heatmap
  GET /api/analytics/iv-rank/<symbol>              — IV rank/percentile from iv_history
  GET /api/analytics/fii-dii                       — daily FII/DII history
  GET /api/analytics/vol-surface/<symbol>          — strike x expiry IV surface + term structure
  GET /api/analytics/strategy-templates            — 20 prebuilt strategy templates
  POST /api/analytics/strategy-builder/preview     — analyze legs or a template without saving
  GET /api/analytics/strategy-wizard/<symbol>      — market-view-driven ranked strategy recommendations
  POST /api/analytics/strategies                   — save a strategy for the current user
  GET /api/analytics/strategies                    — list current user's saved strategies
  DELETE /api/analytics/strategies/<id>             — delete a saved strategy
  GET /api/analytics/oi-heatmap/<symbol>           — live per-strike call/put OI grid + buildup classification
  GET /api/analytics/chain-analytics/<symbol>      — per-strike PCR, ITM/OTM, intrinsic/time value split
  GET /api/analytics/screener/<symbol>             — filter/rank strikes by IV, OI change, buildup, moneyness
  GET /api/analytics/multi-strike-oi/<symbol>      — historical OI for up to 6 selected strikes
  GET /api/analytics/expiry-calendar                — upcoming weekly expiries (NIFTY/BANKNIFTY/FINNIFTY) + NSE holiday list
  GET /api/analytics/multi-straddle/<symbol>       — combined CE+PE premium history for up to 6 straddle/strangle combos
  GET /api/analytics/futures-oi/<symbol>           — NIFTY/BANKNIFTY futures OI series + buildup pattern + shift detection
  GET /api/analytics/technical-signals/<symbol>    — candlestick patterns + MA crossovers on index OHLC (NIFTY/BANKNIFTY only)
  GET /api/analytics/watchlists                     — current user's watchlists with live-enriched items
  POST /api/analytics/watchlists                    — create a watchlist
  DELETE /api/analytics/watchlists/<id>              — delete a watchlist
  POST /api/analytics/watchlists/<id>/items          — add an item to a watchlist
  DELETE /api/analytics/watchlist-items/<id>         — remove a watchlist item
  GET /api/analytics/portfolio-greeks               — aggregate Greeks across the user's open paper positions
  POST /api/analytics/drafts/import-positions/<symbol> — import open paper positions as a saved-strategy draft
"""

import json
import logging
from datetime import datetime, timedelta, timezone

from flask import Blueprint, jsonify, request

from scripts.server import auth, engine_state

logger = logging.getLogger(__name__)

analytics_bp = Blueprint("analytics", __name__, url_prefix="/api/analytics")


# ─────────────────────────────────────────────────────────────────────────────
# Response provenance (TB-05 / IS-04)
# ─────────────────────────────────────────────────────────────────────────────
# Until now an analytics response was either data or an error string, so the UI
# could not answer the two questions a trader always asks of a panel: *when was
# this computed?* and *why is it empty?* Those two facts are things only the
# server knows — the client cannot invent an age or a reason — and they were the
# last two roadmap items blocked on the backend.
#
# This hook attaches them **additively, after** the route has produced its
# payload. It never edits an existing key, never changes a status code, never
# queries anything, and swallows its own errors so a provenance bug can never
# break an endpoint.
#
# Contract — one object, same shape on every analytics response:
#   provenance: {
#     served_at:      ISO-8601 UTC of this response
#     source:         'engine_cache' | 'no_engine'
#     live:           true when served from the in-memory engine cache
#     as_of:          ISO-8601 UTC of the underlying chain data, or null
#     age_secs:       age of as_of, or null
#     stale:          true when age_secs exceeds one 180s refresh cycle
#     missing_reason: null | 'cold_cache' | 'no_data' | 'upstream_unavailable'
#   }
_EMPTY_KEYS = (
    "rows", "results", "strikes", "profile", "items", "expiries",
    "watchlists", "trades", "events", "series", "data",
)


def _missing_reason(payload, cache_present):
    if not isinstance(payload, dict):
        return None
    if payload.get("error"):
        return "upstream_unavailable"
    if not cache_present:
        return "cold_cache"
    for key in _EMPTY_KEYS:
        value = payload.get(key)
        if isinstance(value, (list, tuple, dict)) and len(value) == 0:
            return "no_data"
    return None


# Backwards-compatible helpers. They used to assume a naive value was IST,
# which produced a +5:30 error on the UTC production host; they now delegate to
# the single clock (naive = host local, never a guessed exchange timezone).
def _to_utc(dt):
    from src.utils import clock

    return clock.to_utc(dt)


def _iso_utc(dt):
    from src.utils import clock

    return clock.iso_utc(dt)


def _build_provenance(payload, sc, cache_present, now=None):
    """Build the provenance object for one analytics response.

    Pure and importable so it can be unit tested without a Flask request.
    Age is computed with `src.utils.clock`, which never guesses a timezone:
    the production host is UTC, so treating naive values as IST (the previous
    behaviour) reported every panel as ~330 minutes stale.
    """
    from scripts.engine import chain_state
    from src.utils import clock

    now_utc = now or clock.now_utc()
    as_of_src = None
    state = None
    expiry = None
    tradable = None
    if sc is not None:
        as_of_src = getattr(sc, "chain_fetched_at", None) or (
            getattr(sc, "last_fetch_time", {}) or {}
        ).get("greeks")
        state = getattr(sc, "chain_state", None)
        try:
            snap = chain_state.snapshot(sc)
            expiry = snap.get("expiry")
            tradable = snap.get("tradable")
            if as_of_src is None:
                as_of_src = snap.get("fetched_at")
        except Exception:
            pass

    age = clock.age_secs(as_of_src, now_utc)
    return {
        "served_at": clock.iso_utc(now_utc),
        "source": "engine_cache" if cache_present else "no_engine",
        "live": cache_present,
        "state": state,
        "as_of": clock.iso_utc(as_of_src),
        "age_secs": None if age is None else int(age),
        # One REST chain cycle is ~180 s; older means the panel is showing a
        # previous cycle and the UI must say so.
        "stale": bool(age is not None and age > 180),
        "missing_reason": _missing_reason(payload, cache_present),
        "expiry": expiry,
        "tradable": tradable,
    }


@analytics_bp.after_request
def _attach_provenance(response):
    try:
        if request.method != "GET" or not response.is_json:
            return response
        payload = response.get_json(silent=True)
        if not isinstance(payload, dict) or "provenance" in payload:
            return response

        cache = getattr(engine_state, "cache", None)
        cache_present = cache is not None

        sc = None
        symbol = (request.view_args or {}).get("symbol")
        if cache_present and symbol:
            try:
                sc = getattr(cache, "symbols", {}).get(str(symbol).upper())
            except Exception:
                sc = None

        payload["provenance"] = _build_provenance(payload, sc, cache_present)
        response.set_data(json.dumps(payload))
        response.headers["Content-Length"] = str(len(response.get_data()))
        if payload["provenance"]["as_of"]:
            response.headers["X-Data-As-Of"] = payload["provenance"]["as_of"]
    except Exception as exc:  # never let provenance break an endpoint
        logger.debug("provenance stamp failed: %s", exc)
    return response


SUPPORTED_SYMBOLS = {"NIFTY", "BANKNIFTY", "FINNIFTY"}


def _validate_symbol(symbol: str):
    symbol = symbol.upper()
    if symbol not in SUPPORTED_SYMBOLS:
        return None, (jsonify({"error": f"symbol must be one of {sorted(SUPPORTED_SYMBOLS)}"}), 400)
    return symbol, None


def _get_sc(symbol: str):
    cache = engine_state.cache
    if not cache:
        return None, None, (jsonify({"error": "Engine cache not available"}), 503)
    sc = cache.symbols.get(symbol)
    if not sc:
        return None, None, (jsonify({"error": f"No data for {symbol}"}), 503)
    return cache, sc, None


def _limit_param(default=50, max_limit=500):
    try:
        limit = int(request.args.get("limit", default))
    except (TypeError, ValueError):
        limit = default
    return max(1, min(limit, max_limit))


def _sort_expiries_chronologically(expiry_strs):
    """AngelOne expiry keys are 'DDMMMYYYY' (e.g. '06AUG2026'). A plain
    string sort puts '06AUG2026' before '14JUL2026' because it compares the
    day digit first ('0' < '1'), ignoring the month entirely -- so a nearer
    July expiry can appear to come after a later August one. Parse each as a
    real date to sort chronologically instead (same fix scrip_master.py's
    own get_active_expiries already applies for the same reason). Unparseable
    entries sort last rather than raising, so one bad key can't 500 the
    endpoint."""
    def _key(exp):
        try:
            return datetime.strptime(exp, "%d%b%Y")
        except (ValueError, TypeError):
            return datetime.max
    return sorted(expiry_strs, key=_key)


@analytics_bp.route("/gex/<symbol>", methods=["GET"])
@auth.require_auth
def get_gex(symbol):
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        data = getattr(sc, "_last_gex", None)
    if data:
        return jsonify({"symbol": symbol, "live": True, **data})
    rows = engine_state.engine.db.load_gex_history(symbol, limit=1)
    if not rows:
        return jsonify({"error": "GEX not yet computed for this symbol"}), 503
    return jsonify({"symbol": symbol, "live": False, **rows[0]})


@analytics_bp.route("/gex/<symbol>/history", methods=["GET"])
@auth.require_auth
def get_gex_history(symbol):
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    rows = engine_state.engine.db.load_gex_history(symbol, limit=_limit_param())
    return jsonify({"symbol": symbol, "count": len(rows), "history": rows})


@analytics_bp.route("/dex/<symbol>", methods=["GET"])
@auth.require_auth
def get_dex(symbol):
    """2026-07-15: falls back to the last persisted vex_dex_history row on a
    cold cache, matching get_gex/get_flow/get_dealer_positioning's existing
    fallback pattern -- previously this hard-503'd instead, so a cold cache
    left the page on a loading skeleton indefinitely rather than showing
    stale-but-real data."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        data = getattr(sc, "_last_vex_dex", None)
    if data:
        from scripts.engine.gex_engine import strike_band as _strike_band

        body = data["dex"]
        _spot = float(getattr(sc, "spot_ltp", 0) or 0)
        return jsonify({"symbol": symbol, "live": True, "days_to_expiry": data.get("days_to_expiry"),
                        "spot": round(_spot, 2) if _spot else None,
                        "band": _strike_band(body.get("profile") or [], _spot), **body})
    rows = engine_state.engine.db.load_vex_dex_history(symbol, limit=1)
    if not rows:
        return jsonify({"error": "DEX not yet computed for this symbol"}), 503
    row = rows[0]
    return jsonify({
        "symbol": symbol, "live": False, "days_to_expiry": None,
        "net_dex": float(row.get("net_dex") or 0), "call_dex": float(row.get("call_dex") or 0),
        "put_dex": float(row.get("put_dex") or 0), "profile": row.get("dex_profile") or [],
    })


@analytics_bp.route("/vex/<symbol>", methods=["GET"])
@auth.require_auth
def get_vex(symbol):
    """See get_dex's docstring -- same cold-cache DB fallback added 2026-07-15."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        data = getattr(sc, "_last_vex_dex", None)
    if data:
        from scripts.engine.gex_engine import strike_band as _strike_band

        body = data["vex"]
        _spot = float(getattr(sc, "spot_ltp", 0) or 0)
        return jsonify({"symbol": symbol, "live": True, "days_to_expiry": data.get("days_to_expiry"),
                        "spot": round(_spot, 2) if _spot else None,
                        "band": _strike_band(body.get("profile") or [], _spot), **body})
    rows = engine_state.engine.db.load_vex_dex_history(symbol, limit=1)
    if not rows:
        return jsonify({"error": "VEX not yet computed for this symbol"}), 503
    row = rows[0]
    return jsonify({
        "symbol": symbol, "live": False, "days_to_expiry": None,
        "net_vex": float(row.get("net_vex") or 0), "call_vex": float(row.get("call_vex") or 0),
        "put_vex": float(row.get("put_vex") or 0), "profile": row.get("vex_profile") or [],
    })


@analytics_bp.route("/charm/<symbol>", methods=["GET"])
@auth.require_auth
def get_charm(symbol):
    """See get_dex's docstring -- same cold-cache DB fallback added 2026-07-15."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        data = getattr(sc, "_last_vex_dex", None)
    if data:
        from scripts.engine.gex_engine import strike_band as _strike_band

        body = data["charm"]
        _spot = float(getattr(sc, "spot_ltp", 0) or 0)
        return jsonify({"symbol": symbol, "live": True, "days_to_expiry": data.get("days_to_expiry"),
                        "spot": round(_spot, 2) if _spot else None,
                        "band": _strike_band(body.get("profile") or [], _spot), **body})
    rows = engine_state.engine.db.load_vex_dex_history(symbol, limit=1)
    if not rows:
        return jsonify({"error": "Charm not yet computed for this symbol"}), 503
    row = rows[0]
    return jsonify({
        "symbol": symbol, "live": False, "days_to_expiry": None,
        "net_charm": float(row.get("net_charm") or 0), "call_charm": float(row.get("call_charm") or 0),
        "put_charm": float(row.get("put_charm") or 0), "profile": row.get("charm_profile") or [],
    })


@analytics_bp.route("/theta-vega/<symbol>", methods=["GET"])
@auth.require_auth
def get_theta_vega(symbol):
    """Net theta/vega dollar exposure -- same cache/shape pattern as
    get_dex/get_vex/get_charm above (all four ride on the same
    sc._last_vex_dex, populated by compute_all_vex_dex in one data_worker
    cycle). Added 2026-07-15 for the Dealer Positioning Greeks summary."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        data = getattr(sc, "_last_vex_dex", None)
    if not data or "theta_vega" not in data:
        return jsonify({"error": "Theta/Vega not yet computed for this symbol"}), 503
    return jsonify({"symbol": symbol, "days_to_expiry": data.get("days_to_expiry"), **data["theta_vega"]})


@analytics_bp.route("/vex-dex/<symbol>/history", methods=["GET"])
@auth.require_auth
def get_vex_dex_history(symbol):
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    rows = engine_state.engine.db.load_vex_dex_history(symbol, limit=_limit_param())
    return jsonify({"symbol": symbol, "count": len(rows), "history": rows})


@analytics_bp.route("/flow/<symbol>", methods=["GET"])
@auth.require_auth
def get_flow(symbol):
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        data = getattr(sc, "_last_flow", None)
    if data:
        return jsonify({"symbol": symbol, "live": True, **data})
    rows = engine_state.engine.db.load_flow_history(symbol, limit=1)
    if not rows:
        return jsonify({"error": "Flow not yet computed for this symbol"}), 503
    return jsonify({"symbol": symbol, "live": False, **rows[0]})


@analytics_bp.route("/flow/<symbol>/history", methods=["GET"])
@auth.require_auth
def get_flow_history(symbol):
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    rows = engine_state.engine.db.load_flow_history(symbol, limit=_limit_param())
    return jsonify({"symbol": symbol, "count": len(rows), "history": rows})


@analytics_bp.route("/dealer-positioning/<symbol>", methods=["GET"])
@auth.require_auth
def get_dealer_positioning(symbol):
    """EIFE composite institutional-flow signal — already the dealer-positioning
    engine in this codebase (pillar votes -> IFS score, confidence, signal)."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        data = getattr(sc, "eife_data", None)
    if data:
        return jsonify({"symbol": symbol, "live": True, **data})
    rows = engine_state.engine.db.load_eife_history(symbol, limit=1)
    if not rows:
        return jsonify({"error": "Dealer positioning not yet computed for this symbol"}), 503
    return jsonify({"symbol": symbol, "live": False, **rows[0]})


@analytics_bp.route("/expected-move/<symbol>", methods=["GET"])
@auth.require_auth
def get_expected_move(symbol):
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        data = getattr(sc, "_last_expected_move", None)
    if data:
        return jsonify({"symbol": symbol, "live": True, **data})
    row = engine_state.engine.db.load_expected_move_latest(symbol)
    if not row:
        return jsonify({"error": "Expected move not yet computed for this symbol"}), 503
    return jsonify({"symbol": symbol, "live": False, **row})


@analytics_bp.route("/liquidity/<symbol>", methods=["GET"])
@auth.require_auth
def get_liquidity(symbol):
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        data = getattr(sc, "_last_liquidity", None)
    if data:
        return jsonify({"symbol": symbol, "live": True, **data})
    row = engine_state.engine.db.load_liquidity_latest(symbol)
    if not row:
        return jsonify({"error": "Liquidity heatmap not yet computed for this symbol"}), 503
    return jsonify({"symbol": symbol, "live": False, **row})


@analytics_bp.route("/iv-rank/<symbol>", methods=["GET"])
@auth.require_auth
def get_iv_rank(symbol):
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    from src.strategies.iv_rank import IVRankService

    cache, sc, err = _get_sc(symbol)
    current_iv = None
    if not err:
        with cache.lock:
            flow = getattr(sc, "_last_flow", None)
        if flow:
            current_iv = (flow.get("iv_skew") or {}).get("atm_iv")

    from src.strategies.iv_clean import clean_iv_rows
    history_rows = engine_state.engine.db.load_iv_history(symbol, days=_limit_param(default=365, max_limit=730))
    # Broken daily readings (e.g. 0.94%) are dropped first: they set the range floor.
    historical_series = [float(r["atm_iv"]) for r in reversed(clean_iv_rows(history_rows))]

    if current_iv is None:
        if not historical_series:
            return jsonify({"error": "No IV data available for this symbol"}), 503
        current_iv = historical_series[0]

    rank = IVRankService().calculate_rank(current_iv, historical_series)

    from scripts.engine.iv_regime import detect_iv_regime
    intraday_rows = engine_state.engine.db.load_flow_history(symbol, limit=30)
    regime = detect_iv_regime(intraday_rows)

    return jsonify({"symbol": symbol, "history_days": len(historical_series), "iv_regime": regime, **rank})


@analytics_bp.route("/iv-history/<symbol>", methods=["GET"])
@auth.require_auth
def get_iv_history(symbol):
    """Daily ATM IV (and VIX) per session, oldest first, broken readings removed."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    from src.strategies.iv_clean import clean_iv_rows
    raw = engine_state.engine.db.load_iv_history(symbol, days=_limit_param(default=365, max_limit=730)) or []
    rows = clean_iv_rows(raw)
    return jsonify({
        "symbol": symbol,
        "dropped": len(raw) - len(rows),
        "rows": [{"date": str(r["trade_date"])[:10], "atm_iv": float(r["atm_iv"]),
                  "vix": float(r["vix"]) if r.get("vix") is not None else None} for r in rows],
    })


@analytics_bp.route("/fii-dii", methods=["GET"])
@auth.require_auth
def get_fii_dii():
    rows = engine_state.engine.db.load_fii_dii_history(days=_limit_param(default=90, max_limit=730))
    return jsonify({"count": len(rows), "history": rows})


@analytics_bp.route("/vol-surface/<symbol>", methods=["GET"])
@auth.require_auth
def get_vol_surface(symbol):
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        data = getattr(sc, "_last_vol_surface", None)
        fetched_at = getattr(sc, "_multi_expiry_fetched_at", None)
    if data:
        return jsonify({"symbol": symbol, "live": True, "fetched_at": fetched_at, **data})
    row = engine_state.engine.db.load_vol_surface_latest(symbol)
    if not row:
        return jsonify({"error": "Vol surface not yet computed for this symbol — runs every 30 min during market hours"}), 503
    computed_at = row.get("computed_at")
    return jsonify({
        "symbol": symbol, "live": False,
        "fetched_at": computed_at.isoformat() if hasattr(computed_at, "isoformat") else computed_at,
        "surface": row.get("surface_data"), "term_structure": row.get("term_structure"),
    })


def _resolve_strategy_inputs(symbol: str, body: dict):
    """Shared by preview/save: turns a request body into (legs, spot, dte, avg_iv, error).
    Body is either {"legs": [...]} (custom) or {"template_name": "..."} (prebuilt)."""
    cache, sc, err = _get_sc(symbol)
    if err:
        return None, None, None, None, err

    with cache.lock:
        chain = list(sc.greeks_chain) if sc.greeks_chain else []
        spot = float(getattr(sc, "spot_ltp", 0) or 0)
        gex = getattr(sc, "_last_gex", None)
        flow = getattr(sc, "_last_flow", None)

    if spot <= 0:
        return None, None, None, None, (jsonify({"error": "No live spot price available for this symbol"}), 503)

    dte = (gex or {}).get("days_to_expiry", 7)
    avg_iv = (flow or {}).get("iv_skew", {}).get("atm_iv") or 15.0

    template_name = body.get("template_name")
    if template_name:
        from scripts.engine.strategy_templates_seed import STRATEGY_TEMPLATES
        template = next((t for t in STRATEGY_TEMPLATES if t["name"] == template_name), None)
        if not template:
            return None, None, None, None, (jsonify({"error": f"Unknown template: {template_name}"}), 400)
        if not chain:
            return None, None, None, None, (jsonify({"error": "Option chain not available to materialize template"}), 503)
        from scripts.engine.strategy_engine import materialize_template
        legs = materialize_template(template["legs"], chain, spot)
        if not legs:
            return None, None, None, None, (jsonify({"error": "Could not materialize template against current chain"}), 503)
        return legs, spot, dte, avg_iv, None

    legs = body.get("legs")
    if not legs or not isinstance(legs, list):
        return None, None, None, None, (jsonify({"error": "Provide either 'legs' (custom) or 'template_name' (prebuilt)"}), 400)
    if len(legs) > 12:
        return None, None, None, None, (jsonify({"error": "Too many legs (max 12)"}), 400)
    for leg in legs:
        if leg.get("side") not in ("BUY", "SELL") or leg.get("option_type") not in ("CE", "PE"):
            return None, None, None, None, (jsonify({"error": "Each leg needs side in (BUY, SELL) and option_type in (CE, PE)"}), 400)
        try:
            strike = float(leg["strike"])
            premium = float(leg["premium"])
            quantity = int(leg.get("quantity", 1))
        except (KeyError, TypeError, ValueError):
            return None, None, None, None, (jsonify({"error": "Each leg needs numeric 'strike', 'premium', and 'quantity'"}), 400)
        if strike <= 0 or premium < 0 or quantity < 1:
            return None, None, None, None, (jsonify({"error": "strike must be > 0, premium must be >= 0, quantity must be >= 1"}), 400)
    return legs, spot, dte, avg_iv, None


@analytics_bp.route("/strategy-templates", methods=["GET"])
@auth.require_auth
def get_strategy_templates():
    templates = engine_state.engine.db.get_strategy_templates()
    return jsonify({"count": len(templates), "templates": templates})


@analytics_bp.route("/strategy-builder/preview", methods=["POST"])
@auth.require_auth
def preview_strategy():
    """Optional what-if params (Sensibull's "NIFTY Target slider" / "Date to
    Expiry slider" / "IV offset"): if target_dte and/or iv_shock_pct are
    present in the body, the response also includes a
    "theoretical_payoff_curve" — a target-date payoff curve computed via
    Black-Scholes repricing (compute_theoretical_price_curve), distinct
    from the always-present at-expiry "payoff_curve". target_dte defaults
    to the strategy's own days_to_expiry (i.e. "no time has passed yet")
    when iv_shock_pct is given without an explicit target_dte."""
    body = request.get_json(silent=True) or {}
    symbol, err = _validate_symbol(body.get("symbol", "NIFTY"))
    if err:
        return err
    legs, spot, dte, avg_iv, err = _resolve_strategy_inputs(symbol, body)
    if err:
        return err
    from scripts.engine.strategy_engine import analyze_strategy
    result = analyze_strategy(legs, spot, dte, symbol=symbol, avg_iv=avg_iv)

    target_dte = body.get("target_dte")
    iv_shock_pct = body.get("iv_shock_pct")
    if target_dte is not None or iv_shock_pct is not None:
        try:
            target_dte = float(target_dte) if target_dte is not None else float(dte)
            iv_shock_pct = float(iv_shock_pct) if iv_shock_pct is not None else 0.0
        except (TypeError, ValueError):
            return jsonify({"error": "target_dte and iv_shock_pct must be numeric"}), 400
        from scripts.engine.strategy_engine import compute_theoretical_price_curve, LOT_SIZE_MAP
        lot_size = LOT_SIZE_MAP.get(symbol, 75)
        result["theoretical_payoff_curve"] = compute_theoretical_price_curve(
            result["legs"], spot, lot_size, dte_remaining=target_dte,
            iv_shock_pct=iv_shock_pct, default_iv=avg_iv,
        )
        result["theoretical_params"] = {"target_dte": target_dte, "iv_shock_pct": iv_shock_pct}

    return jsonify(result)


@analytics_bp.route("/strategy-wizard/<symbol>", methods=["GET"])
@auth.require_auth
def get_strategy_wizard(symbol):
    """Market-view-driven strategy recommendations, ranked by real POP
    against the live chain — reuses materialize_template/analyze_strategy,
    no separate payoff math (see strategy_wizard.py)."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err

    with cache.lock:
        chain = list(sc.greeks_chain) if sc.greeks_chain else []
        spot = float(getattr(sc, "spot_ltp", 0) or 0)
        gex = getattr(sc, "_last_gex", None)
        flow = getattr(sc, "_last_flow", None)

    if not chain:
        return jsonify({"error": "Option chain not available to materialize templates"}), 503
    if spot <= 0:
        return jsonify({"error": "No live spot price available for this symbol"}), 503

    dte = (gex or {}).get("days_to_expiry", 7)
    avg_iv = (flow or {}).get("iv_skew", {}).get("atm_iv") or 15.0
    market_view = (request.args.get("market_view") or "NEUTRAL").upper()

    from src.strategies.iv_rank import IVRankService
    history_rows = engine_state.engine.db.load_iv_history(symbol, days=365)
    historical_series = [float(r["atm_iv"]) for r in history_rows if r.get("atm_iv") is not None]
    iv_rank = IVRankService().calculate_rank(avg_iv, historical_series).get("iv_rank") if historical_series else None

    from scripts.engine.strategy_wizard import recommend_strategies
    templates = engine_state.engine.db.get_strategy_templates()
    recommendations = recommend_strategies(market_view, templates, chain, spot, dte, symbol, avg_iv, iv_rank=iv_rank)
    return jsonify({"symbol": symbol, "market_view": market_view, "count": len(recommendations), "recommendations": recommendations})


@analytics_bp.route("/strategies", methods=["POST"])
@auth.require_auth
def save_strategy():
    body = request.get_json(silent=True) or {}
    symbol, err = _validate_symbol(body.get("symbol", "NIFTY"))
    if err:
        return err
    legs, spot, dte, avg_iv, err = _resolve_strategy_inputs(symbol, body)
    if err:
        return err
    from scripts.engine.strategy_engine import analyze_strategy
    result = analyze_strategy(legs, spot, dte, symbol=symbol, avg_iv=avg_iv)
    user_id = request.current_user["user_id"]
    name = body.get("name") or body.get("template_name") or f"{symbol} Custom Strategy"
    strategy_id = engine_state.engine.db.save_user_strategy(
        user_id, symbol, body.get("expiry_date"), name, result["legs"],
        result["max_profit"], result["max_loss"], result["breakevens"], result["margin_required_estimate"],
    )
    return jsonify({"id": strategy_id, **result}), 201


@analytics_bp.route("/strategies", methods=["GET"])
@auth.require_auth
def list_strategies():
    user_id = request.current_user["user_id"]
    symbol = request.args.get("symbol")
    if symbol:
        symbol, err = _validate_symbol(symbol)
        if err:
            return err
    rows = engine_state.engine.db.get_user_strategies(user_id, symbol=symbol)
    return jsonify({"count": len(rows), "strategies": rows})


@analytics_bp.route("/strategies/<int:strategy_id>", methods=["DELETE"])
@auth.require_auth
def delete_strategy(strategy_id):
    user_id = request.current_user["user_id"]
    engine_state.engine.db.delete_user_strategy(user_id, strategy_id)
    return jsonify({"success": True})


@analytics_bp.route("/oi-heatmap/<symbol>", methods=["GET"])
@auth.require_auth
def get_oi_heatmap(symbol):
    """Live per-strike call/put OI grid, straight from the cached chain —
    no separate compute/persistence needed, it's the same data already
    powering Flow's OI walls, just at full-chain grain instead of top-5."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        chain = list(sc.greeks_chain) if sc.greeks_chain else []
        spot = float(getattr(sc, "spot_ltp", 0) or 0)
    if not chain:
        return jsonify({"error": "Option chain not available"}), 503

    by_strike: dict[int, dict] = {}
    for opt in chain:
        strike = int(float(opt.get("strikePrice", 0)))
        if strike <= 0:
            continue
        row = by_strike.setdefault(strike, {
            "strike": strike, "call_oi": 0, "put_oi": 0,
            "call_oi_change": 0, "put_oi_change": 0,
            "call_buildup": "NEUTRAL", "put_buildup": "NEUTRAL",
        })
        oi = int(float(opt.get("oi", 0) or 0))
        oi_change = int(float(opt.get("oi_change", 0) or 0))
        buildup = opt.get("oi_buildup", "NEUTRAL")
        if opt.get("optionType") == "CE":
            row["call_oi"] += oi
            row["call_oi_change"] += oi_change
            row["call_buildup"] = buildup
        elif opt.get("optionType") == "PE":
            row["put_oi"] += oi
            row["put_oi_change"] += oi_change
            row["put_buildup"] = buildup

    rows = sorted(by_strike.values(), key=lambda r: r["strike"])
    max_oi = max((max(r["call_oi"], r["put_oi"]) for r in rows), default=1) or 1
    for r in rows:
        r["call_intensity"] = round(r["call_oi"] / max_oi, 4)
        r["put_intensity"] = round(r["put_oi"] / max_oi, 4)

    # Display band anchored on the current spot (2026-11-02) so the grid
    # follows NIFTY instead of showing a fixed strike range.
    from scripts.engine.gex_engine import strike_band as _strike_band

    return jsonify({
        "symbol": symbol, "spot": round(spot, 2),
        "band": _strike_band(rows, spot),
        "state": getattr(sc, "chain_state", None),
        "strikes": rows,
    })


@analytics_bp.route("/spot/<symbol>", methods=["GET"])
@auth.require_auth
def get_spot(symbol):
    """Tiny spot + freshness payload.

    Phase 6 (2026-11-03): the shared spot poller used to fetch the entire OI
    heatmap every 5 s on up to six analytics pages. This returns one number.
    """
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err

    from scripts.engine import chain_state as _chain_state
    from src.utils import clock

    spot = float(getattr(sc, "spot_ltp", 0) or 0)
    snap = _chain_state.snapshot(sc)
    return jsonify({
        "symbol": symbol,
        "spot": round(spot, 2) if spot > 0 else None,
        "state": snap.get("state"),
        "tradable": snap.get("tradable"),
        "age_secs": snap.get("age_secs"),
        "as_of": clock.iso_utc(snap.get("fetched_at")),
    })


@analytics_bp.route("/chain-analytics/<symbol>", methods=["GET"])
@auth.require_auth
def get_chain_analytics(symbol):
    """Full per-strike option chain enrichment: strike-level PCR,
    ITM/OTM/ATM classification, intrinsic/time value split.

    ?expiry=<expiry_str> switches from the live near-month chain (refreshed
    every 180s) to one of the other upcoming expiries cached from the 30-min
    vol-surface fetch (see DataWorker._compute_vol_surface) — up to ~30 min
    stale, which the response's "chain_freshness"/"chain_fetched_at" fields
    disclose honestly rather than implying live-tick freshness. Pass
    ?expiry=list to get just the set of expiries available to switch to,
    without materializing chain analytics for any of them."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err

    with cache.lock:
        near_month_chain = list(sc.greeks_chain) if sc.greeks_chain else []
        spot = float(getattr(sc, "spot_ltp", 0) or 0)
        multi_expiry = dict(getattr(sc, "_multi_expiry_chains", None) or {})
        multi_expiry_fetched_at = getattr(sc, "_multi_expiry_fetched_at", None)

    available_expiries = _sort_expiries_chronologically(multi_expiry.keys())
    requested_expiry = request.args.get("expiry")

    if requested_expiry == "list":
        return jsonify({"symbol": symbol, "available_expiries": available_expiries})

    if requested_expiry:
        chain = multi_expiry.get(requested_expiry)
        if chain is None:
            return jsonify({
                "error": f"Expiry '{requested_expiry}' not available. "
                         f"Available: {available_expiries or '[](vol-surface fetch has not run yet this session)'}",
            }), 400
        freshness = "cached_30min"
        fetched_at = multi_expiry_fetched_at
    else:
        chain = near_month_chain
        requested_expiry = None
        # 2026-11-02: this used to be the hardcoded string "live", which meant
        # the endpoint labelled a frozen/expired chain as live (exactly what
        # happened 2026-08-05..10). Report the real state machine value and
        # always include the fetch time.
        from scripts.engine import chain_state as _chain_state

        freshness = getattr(sc, "chain_state", "UNKNOWN") or "UNKNOWN"
        fetched_at = _chain_state.snapshot(sc).get("fetched_at")

    if not chain:
        return jsonify({"error": "Option chain not available"}), 503
    if spot <= 0:
        return jsonify({"error": "No live spot price available for this symbol"}), 503

    from scripts.engine.chain_analytics import compute_chain_analytics
    result = compute_chain_analytics(chain, spot)
    return jsonify({
        "symbol": symbol, **result,
        "expiry": requested_expiry, "chain_freshness": freshness, "chain_fetched_at": fetched_at,
        "available_expiries": available_expiries,
    })


@analytics_bp.route("/screener/<symbol>", methods=["GET"])
@auth.require_auth
def get_screener(symbol):
    """Filter/rank strikes in the current chain by IV, OI change, PCR-side
    buildup — the strike-level screener (no individual-stock F&O chain to
    scan across symbols in this codebase, see chain_analytics.screen_chain)."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        chain = list(sc.greeks_chain) if sc.greeks_chain else []
        spot = float(getattr(sc, "spot_ltp", 0) or 0)
    if not chain:
        return jsonify({"error": "Option chain not available"}), 503
    if spot <= 0:
        return jsonify({"error": "No live spot price available for this symbol"}), 503

    option_type = request.args.get("option_type")
    if option_type not in ("CE", "PE"):
        option_type = None
    buildup = request.args.get("buildup") or None
    moneyness = request.args.get("moneyness") or None
    sort_by = request.args.get("sort_by", "oi_change")
    descending = request.args.get("order", "desc") != "asc"

    def _float_arg(name):
        val = request.args.get(name)
        try:
            return float(val) if val is not None else None
        except ValueError:
            return None

    # max_pain_strike defaults to the live GEX snapshot's max pain (already
    # computed every EIFE cycle) so callers don't need to know it in advance;
    # ?max_pain_strike= still overrides for an explicit what-if value.
    max_pain_strike = _float_arg("max_pain_strike")
    if max_pain_strike is None:
        gex = getattr(sc, "_last_gex", None) or {}
        max_pain_strike = (gex.get("max_pain") or {}).get("max_pain_strike")

    from scripts.engine.chain_analytics import screen_chain
    results = screen_chain(
        chain, spot,
        option_type=option_type, buildup=buildup, moneyness=moneyness,
        min_iv=_float_arg("min_iv"), max_iv=_float_arg("max_iv"),
        min_oi_change=_float_arg("min_oi_change"),
        min_iv_percentile=_float_arg("min_iv_percentile"),
        max_pain_strike=max_pain_strike, max_pain_deviation_pct=_float_arg("max_pain_deviation_pct"),
        min_volume_ratio=_float_arg("min_volume_ratio"),
        sort_by=sort_by, descending=descending, limit=_limit_param(default=25, max_limit=100),
    )
    return jsonify({"symbol": symbol, "spot": round(spot, 2), "count": len(results), "results": results})


@analytics_bp.route("/multi-strike-oi/<symbol>", methods=["GET"])
@auth.require_auth
def get_multi_strike_oi(symbol):
    """Historical OI for up to 6 user-selected strikes on one timeline —
    compares call/put OI build/unwind across strikes, not just a single
    strike's own history. Only near-ATM strikes are persisted (see
    chain_analytics.near_atm_oi_snapshot_rows), so far-OTM strikes will
    return no data."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err

    raw_strikes = request.args.get("strikes", "")
    try:
        strikes = [int(s) for s in raw_strikes.split(",") if s.strip()][:6]
    except ValueError:
        return jsonify({"error": "strikes must be a comma-separated list of integers"}), 400
    if not strikes:
        return jsonify({"error": "Provide at least one strike via ?strikes=24000,24100"}), 400

    option_type = request.args.get("option_type")
    if option_type not in ("CE", "PE"):
        option_type = None
    try:
        hours = min(max(int(request.args.get("hours", 8)), 1), 720)  # up to 30 days — no pruning job exists on strike_oi_history
    except ValueError:
        hours = 8

    rows = engine_state.engine.db.load_strike_oi_history(symbol, strikes, option_type=option_type, hours=hours)
    series: dict[str, list] = {}
    for r in rows:
        key = f"{r['strike']}{r['option_type']}"
        series.setdefault(key, []).append({
            "time": str(r["computed_at"]), "oi": r["oi"], "oi_change": r["oi_change"], "ltp": r["ltp"],
        })

    return jsonify({"symbol": symbol, "strikes": strikes, "series": series})


@analytics_bp.route("/expiry-calendar", methods=["GET"])
@auth.require_auth
def get_expiry_calendar():
    from scripts.engine.expiry_calendar_analytics import get_upcoming_expiries, get_holiday_calendar
    expiries = get_upcoming_expiries()
    holidays = get_holiday_calendar()
    return jsonify({"expiries": expiries, "holidays": holidays})


@analytics_bp.route("/multi-straddle/<symbol>", methods=["GET"])
@auth.require_auth
def get_multi_straddle(symbol):
    """Combined CE+PE premium history for up to 6 user-selected
    straddle/strangle combos on one timeline. A combo is ce_strike:pe_strike;
    equal values = straddle, different = strangle. Only near-ATM strikes are
    persisted (see chain_analytics.near_atm_oi_snapshot_rows), so far-OTM
    combos will return no data."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err

    from scripts.engine.multi_straddle import parse_combo_string, build_multi_combo_series
    combos = parse_combo_string(request.args.get("combos", ""))
    if not combos:
        return jsonify({"error": "Provide at least one combo via ?combos=24000:24000,24100:23900"}), 400

    try:
        hours = min(max(int(request.args.get("hours", 8)), 1), 720)  # up to 30 days — no pruning job exists on strike_oi_history
    except ValueError:
        hours = 8

    strikes = sorted({s for pair in combos for s in pair})
    rows = engine_state.engine.db.load_strike_oi_history(symbol, strikes, hours=hours)

    rows_by_strike_type: dict = {}
    for r in rows:
        rows_by_strike_type.setdefault((r["strike"], r["option_type"]), []).append(r)

    series = build_multi_combo_series(combos, rows_by_strike_type)
    return jsonify({"symbol": symbol, "combos": [f"{ce}:{pe}" for ce, pe in combos], "series": series})


FUTURES_OI_SYMBOLS = {"NIFTY": "nifty", "BANKNIFTY": "banknifty"}  # no FINNIFTY futures OI fetch exists


@analytics_bp.route("/futures-oi/<symbol>", methods=["GET"])
@auth.require_auth
def get_futures_oi(symbol):
    """Merged in-memory (30min/~120s resolution) + DB-persisted futures OI
    series for NIFTY/BANKNIFTY, plus institutional buildup pattern and a
    sudden-shift detector. FINNIFTY has no futures OI fetch wired up
    upstream (see DataWorker._fetch_futures_oi) — 400 rather than silently
    returning wrong data."""
    symbol = symbol.upper()
    cache_key = FUTURES_OI_SYMBOLS.get(symbol)
    if not cache_key:
        return jsonify({"error": f"Futures OI is only tracked for {sorted(FUTURES_OI_SYMBOLS)}"}), 400

    try:
        hours = min(max(int(request.args.get("hours", 8)), 1), 360)  # the Options page shows up to 10 sessions
    except (TypeError, ValueError):
        hours = 8

    cache = engine_state.cache
    cache_history, cache_pattern = [], "NEUTRAL"
    if cache:
        with cache.lock:
            cache_history = list(cache.futures_oi_history.get(cache_key, []))
            cache_pattern = cache.futures_oi_pattern.get(cache_key, "NEUTRAL")

    db_rows = engine_state.engine.db.load_futures_oi_history(symbol, hours=hours)

    from scripts.engine.futures_oi_analytics import build_futures_oi_snapshot, detect_oi_shift
    snapshot = build_futures_oi_snapshot(symbol, cache_history, cache_pattern, db_rows)
    shift = detect_oi_shift(snapshot["series"])
    return jsonify({**snapshot, "oi_shift": shift})


@analytics_bp.route("/technical-signals/<symbol>", methods=["GET"])
@auth.require_auth
def get_technical_signals(symbol):
    """Candlestick pattern detection + MA crossovers (20/50, 50/200) on the
    index's own OHLC candle history. FINNIFTY has no distinct ticker_id in
    engine.ticker_map (only NIFTY=1, BANKNIFTY=2 are registered upstream in
    signal_engine.py) — 400 rather than silently serving NIFTY's candles
    mislabeled as FINNIFTY."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    if symbol == "FINNIFTY":
        return jsonify({"error": "Technical signals are not available for FINNIFTY (no OHLC candle history tracked for this symbol)"}), 400

    from datetime import datetime, timedelta
    from src.database.db_manager import get_db_manager
    from scripts.engine.technical_signals_engine import compute_signal_summary

    engine = engine_state.engine
    ticker_id = engine.ticker_map.get(symbol)
    if ticker_id is None:
        return jsonify({"error": f"No OHLC history registered for {symbol}"}), 503

    db = get_db_manager()
    history_df = db.get_optimized_ohlc(ticker_id, datetime.now() - timedelta(days=30), datetime.now(), limit=5000)
    if history_df is None or history_df.empty:
        return jsonify({"symbol": symbol, "error": "No OHLC data available"}), 503

    if "timestamp" in history_df.columns:
        history_df = history_df.rename(columns={"timestamp": "time"})
    candles = history_df.to_dict("records")

    summary = compute_signal_summary(candles)
    return jsonify({"symbol": symbol, **summary})


@analytics_bp.route("/watchlists", methods=["GET"])
@auth.require_auth
def list_watchlists():
    """Current user's watchlists, each with items enriched with live
    LTP/OI/change data where the item's symbol is currently loaded in
    cache (index-level items always enrich to live spot)."""
    user_id = request.current_user["user_id"]
    watchlists = engine_state.engine.db.list_watchlists(user_id)

    from scripts.engine.watchlist_engine import enrich_watchlist_items
    cache = engine_state.cache
    for wl in watchlists:
        items = wl.get("items") or []
        by_symbol: dict = {}
        for i in items:
            by_symbol.setdefault(i["symbol"], []).append(i)

        enriched_all = []
        for sym, sym_items in by_symbol.items():
            sc = cache.symbols.get(sym) if cache else None
            if not cache or not sc:
                enriched_all.extend(sym_items)  # symbol not loaded — leave raw, unenriched
                continue
            with cache.lock:
                chain = list(sc.greeks_chain) if sc.greeks_chain else []
                spot = float(getattr(sc, "spot_ltp", 0) or 0)
            enriched_all.extend(enrich_watchlist_items(sym_items, chain, spot))
        wl["items"] = enriched_all

    return jsonify({"count": len(watchlists), "watchlists": watchlists})


@analytics_bp.route("/watchlists", methods=["POST"])
@auth.require_auth
def create_watchlist():
    user_id = request.current_user["user_id"]
    body = request.get_json(silent=True) or {}
    name = (body.get("name") or "").strip()
    if not name:
        return jsonify({"error": "name is required"}), 400
    watchlist_id = engine_state.engine.db.create_watchlist(user_id, name)
    return jsonify({"id": watchlist_id, "name": name}), 201


@analytics_bp.route("/watchlists/<int:watchlist_id>", methods=["DELETE"])
@auth.require_auth
def delete_watchlist(watchlist_id):
    user_id = request.current_user["user_id"]
    engine_state.engine.db.delete_watchlist(user_id, watchlist_id)
    return jsonify({"success": True})


@analytics_bp.route("/watchlists/<int:watchlist_id>/items", methods=["POST"])
@auth.require_auth
def add_watchlist_item(watchlist_id):
    user_id = request.current_user["user_id"]
    body = request.get_json(silent=True) or {}
    symbol = body.get("symbol", "")
    strike = body.get("strike")
    option_type = body.get("option_type")
    expiry_date = body.get("expiry_date")
    label = body.get("label")

    from scripts.engine.watchlist_engine import validate_watchlist_item
    ok, reason = validate_watchlist_item(symbol, strike, option_type, expiry_date)
    if not ok:
        return jsonify({"error": reason}), 400

    item_id = engine_state.engine.db.add_watchlist_item(
        user_id, watchlist_id, symbol.upper(), strike=strike, option_type=option_type,
        expiry_date=expiry_date, label=label,
    )
    if item_id is None:
        return jsonify({"error": "Watchlist not found"}), 404
    return jsonify({"id": item_id}), 201


@analytics_bp.route("/watchlist-items/<int:item_id>", methods=["DELETE"])
@auth.require_auth
def remove_watchlist_item(item_id):
    user_id = request.current_user["user_id"]
    engine_state.engine.db.remove_watchlist_item(user_id, item_id)
    return jsonify({"success": True})


def _open_paper_positions(user_id, symbol: str | None = None) -> list[dict]:
    """Read the current user's open paper_orders, same table/columns
    routes_paper_trading.py's get_positions() reads, normalized to
    {symbol, strike, option_type, lots, lot_size, fill_price}. Read-only —
    does not touch paper trading's write path or business logic."""
    from psycopg2.extras import RealDictCursor
    query = """SELECT symbol, strikeprice, optiontype, lots, lotsize, fill_price, averageprice
    FROM paper_orders WHERE user_id = %s AND status = 'open'"""
    params: list = [user_id]
    if symbol:
        query += " AND symbol = %s"
        params.append(symbol)
    with auth.get_db() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(query, tuple(params))
        rows = cur.fetchall()
    return [
        {
            "symbol": r["symbol"], "strike": int(float(r["strikeprice"])), "option_type": r["optiontype"],
            "lots": r["lots"], "lot_size": r["lotsize"],
            "fill_price": float(r.get("fill_price") or r.get("averageprice") or 0),
        }
        for r in rows
    ]


@analytics_bp.route("/portfolio-greeks", methods=["GET"])
@auth.require_auth
def get_portfolio_greeks():
    """Aggregate delta/gamma/theta/vega across the current user's open paper
    positions (all symbols), by looking each position up in its symbol's
    live option chain. Read-only over paper_orders — does not affect paper
    trading in any way."""
    user_id = request.current_user["user_id"]
    positions = _open_paper_positions(user_id)
    if not positions:
        return jsonify({"aggregate": {"delta": 0.0, "gamma": 0.0, "theta": 0.0, "vega": 0.0}, "positions": []})

    symbols = {p["symbol"] for p in positions}
    cache = engine_state.cache
    chains_by_symbol: dict = {}
    if cache:
        for sym in symbols:
            sc = cache.symbols.get(sym)
            if not sc:
                continue
            with cache.lock:
                chains_by_symbol[sym] = list(sc.greeks_chain) if sc.greeks_chain else []

    from scripts.engine.portfolio_analytics import compute_portfolio_greeks
    result = compute_portfolio_greeks(positions, chains_by_symbol)
    return jsonify(result)


@analytics_bp.route("/drafts/import-positions/<symbol>", methods=["POST"])
@auth.require_auth
def import_positions_to_draft(symbol):
    """Import the current user's open paper positions for one symbol as a
    new saved strategy ("draft") — the analytics-platform equivalent of
    Sensibull's "Import Order Book into Draft". Read-only over paper_orders;
    writes only to user_strategies (the existing saved-strategies table)."""
    symbol, err = _validate_symbol(symbol)
    if err:
        return err
    user_id = request.current_user["user_id"]
    positions = _open_paper_positions(user_id, symbol=symbol)
    if not positions:
        return jsonify({"error": f"No open paper positions for {symbol}"}), 404

    from scripts.engine.portfolio_analytics import positions_to_strategy_legs
    legs = positions_to_strategy_legs(positions)
    if not legs:
        return jsonify({"error": "No valid legs to import"}), 400

    cache, sc, err = _get_sc(symbol)
    if err:
        return err
    with cache.lock:
        spot = float(getattr(sc, "spot_ltp", 0) or 0)
        gex = getattr(sc, "_last_gex", None)
    if spot <= 0:
        return jsonify({"error": "No live spot price available for this symbol"}), 503
    dte = (gex or {}).get("days_to_expiry", 7)

    from scripts.engine.strategy_engine import analyze_strategy
    result = analyze_strategy(legs, spot, dte, symbol=symbol)
    body = request.get_json(silent=True) or {}
    name = body.get("name") or f"{symbol} Open Positions (imported)"
    strategy_id = engine_state.engine.db.save_user_strategy(
        user_id, symbol, body.get("expiry_date"), name, result["legs"],
        result["max_profit"], result["max_loss"], result["breakevens"], result["margin_required_estimate"],
    )
    return jsonify({"id": strategy_id, **result}), 201
