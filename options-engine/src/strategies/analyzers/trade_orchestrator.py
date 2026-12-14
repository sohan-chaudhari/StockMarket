"""
Trade Structure Orchestrator
Merges SMC levels, OI walls, gamma flips, daily range, and prev close into a
single confluence-scored SL/TP recommendation.

Read-only consumer: does NOT modify any existing data pipeline.

2026-07-10: removed the swing-point (SMC_SWING) and max-pain (MAX_PAIN)
sources — both were user-decided-against: swing points were judged low
value relative to the other SMC sources (now that the nearest_zones-based
SMC_OB/SMC_FVG sources actually fire — see the get_nearest_zones() wiring
fix in signal_generator.py), and max-pain was already removed from Gate 11
for the same underlying reason (unreliable outside expiry day). See
CLAUDE.md "Redesign SL/TP source list" for the full reasoning.
"""

from dataclasses import dataclass, field
from typing import Optional

from src.utils.logger import setup_logger

# 2026-07-14: was bare logging.getLogger(__name__) + explicit setLevel(DEBUG),
# relying on root's handlers via propagation ("root is INFO" comment below,
# now stale). Confirmed empirically this same session that this pattern is
# unreliable in the real running app (see paper_trading_engine.py's identical
# fix, same date) — a bare logger's own setLevel doesn't help if root ends up
# with no effective handler due to an app-startup import-order race. This
# module's own [TP-GATHER]/[SL-GATHER] diagnostics (added 2026-07-10,
# specifically to explain why TP/SL fall back to ATR_EXT/WEAK_CONFLUENCE)
# were silently producing zero output in production as a result — discovered
# while investigating exactly that question live. setup_logger() attaches
# its own handler directly, bypassing root entirely.
logger = setup_logger(__name__, level="DEBUG")

# ── Confluence Weights (module-level constants for easy tuning) ──────────
_CONFLUENCE_BONUS       = 15   # +15 per additional source within 0.15%
_SMC_OB_5M_WEIGHT       = 5
_SMC_OB_GLOBAL_WEIGHT   = 10
_SMC_FVG_WEIGHT         = 10   # raised 5→10: FVGs are price-imbalance magnets, equal to global OB
_OI_WALL_BASE_WEIGHT    = 8
_GAMMA_FLIP_WEIGHT      = 12   # raised 8→12: dealer gamma boundaries are the hardest intraday barriers
_DAILY_RANGE_WEIGHT     = 2    # lowered 5→2: structural filler, dominated by OI/Gamma/FVG
_PREV_CLOSE_WEIGHT      = 4

# ── New scoring modifiers (added 2026-07-10) — all capped conservatively
# below _GAMMA_FLIP_WEIGHT=12, the current strongest signal, since none of
# these have been validated in this system yet. Raise later if live results
# justify it, matching how the existing weights above were already tuned.
_MTF_ALIGNMENT_WEIGHT_MAX = 8   # halved+capped from mtf_aligner's raw ±15 swing
_DISCOUNT_ZONE_WEIGHT     = 5   # buying in discount / selling in premium
_RSI_CONFIRM_WEIGHT       = 5   # room-to-run bonus / overbought-oversold penalty
_DAILY_RSI_WEIGHT         = 3   # same idea, one timeframe up — slower signal, lighter weight
_ADX_MOMENTUM_MIN_BONUS   = 5   # regime-boost floor (replaces the old flat +10)
_ADX_MOMENTUM_MAX_BONUS   = 15  # regime-boost ceiling
_LIQUIDITY_SWEEP_WEIGHT   = 8   # a confirmed stop-hunt-and-reverse level, moderate confidence

# ── Noise Floor & Minimum Separation ──
_ATR_NOISE_FLOOR_MULT   = 0.5    # SL must be beyond ATR×0.5×delta
_ATR_TOO_FAR_MULT       = 3.0    # Beyond ATR×3 → score halved
_TARGET_MIN_SEP_MULT    = 0.3    # Tiers must be ATR×0.3×delta apart (premium)

# ── OI Wall Stability ──
# 2026-07-10 recalibration: was 50, but oi_scanner.py's walls_quality formula
# (min(call_concentration, put_concentration), each = top-strike-OI / total-OI
# for that side, across the ~80-strike single-expiry chain actually fetched —
# confirmed single-expiry via greeks_cache, not diluted across multiple
# expiries) never produces anything close to 50 in practice: live-measured
# over ~298 samples/50min this session, NIFTY ranged 7.0-7.8, BANKNIFTY
# 9.3-9.6. A threshold of 50 made this source permanently dead for both
# symbols — every live TP/SL fell through to ATR_EXT instead. New value is
# set meaningfully above the observed ambient band (~9.6 max) so it still
# requires genuinely elevated concentration, not just routine dispersion,
# while actually being reachable. Single-session evidence only — revisit if
# a wider multi-day sample ever becomes available (walls_quality isn't
# currently persisted to any history table).
_OI_WALL_MIN_QUALITY    = 12

# ── Minimum SL/TP Distance Floor ──
# 2026-07-14: the noise-floor check in _score_candidate (ATR_NOISE_FLOOR_MULT
# above) was only ever a soft penalty (score *= max(0.5, pts/noise_floor) for
# SL, and a complete no-op for TP — "close targets are valid"). A strong-source
# candidate (GAMMA_FLIP weight=12, SMC_FVG weight=10) sitting well inside that
# floor could still win _select_best_sl's sort-by-score, since losing at most
# 50% of score usually wasn't enough to lose to a genuinely-distant weaker
# candidate. Live-data audit (2026-07-14, ~103 real ALGO trades) confirmed
# this: median original SL was 8.37pts/10.08% of premium, but 18% of trades
# had SL < 5pts and 9% had SL < 5% — and the trades that got SL_HIT had a
# *better* theoretical R:R (1.98) than the trades that actually hit target
# (0.43), meaning the tightest-SL setups were getting shaken out before a
# genuinely favorable structure could play out. This is a hard floor instead,
# enforced at selection time (_select_best_sl / _select_targets), not a soft
# scoring nudge — combines a flat point floor, a %-of-premium floor (so cheap
# and expensive premiums both get sensible protection), and the existing
# ATR-scaled distance, taking whichever is widest.
_MIN_DISTANCE_FLOOR_PTS = 10.0    # flat minimum, premium points
_MIN_DISTANCE_FLOOR_PCT = 0.12    # 12% of entry premium

# ── RR Tiebreaker ──
_MAX_CONFLUENCE_SACRIFICE = 5    # Never sacrifice >5 pts for RR

# ── Maximum intraday TP gain cap (premium % above entry) ──
# Prevents today_low / swing_low from becoming T1 when they are
# unreachably far — e.g. BANKNIFTY 1400 pts below producing TP ≈ +80%.
_MAX_TP_PREMIUM_GAIN = 0.40      # 40% max premium gain for any TP candidate

# ── Chop Penalty ──
_CHOP_PENALTY           = -20
_CHOP_MIN_FLIPS         = 3

# ── Credit Strategy ──
_CREDIT_SL_MULTIPLIER   = 2.0

# ── Confluence proximity threshold (0.15% of index price) ──
_CONFLUENCE_PCT         = 0.0015


@dataclass
class LevelCandidate:
    source: str          # "SMC_OB" | "SMC_FVG" | "OI_WALL" | "GAMMA_FLIP" | "LIQUIDITY_SWEEP" | "DAILY_RANGE" | "WEAK_CONFLUENCE"
    level: float         # NIFTY index price
    premium_level: float = 0.0
    score: float = 50.0
    source_subtype: str = ""
    distance_pts: float = 0.0


# ── Public Entry Point ──────────────────────────────────────────────────────

def compute_trade_structure(
    signal_type: str,
    entry_spot: float,
    entry_price: float,
    entry_delta: float,
    smc_data: dict = None,
    global_smc: dict = None,
    oi_data: dict = None,
    microstructure: dict = None,
    gex_data: dict = None,
    regime_data: dict = None,
    eife_data: dict = None,
    iv_context: str = "NORMAL",
    vix: float = None,
    today_open: float = None,
    today_high: float = None,
    today_low: float = None,
    prev_close: float = None,
    lot_size: int = 75,
    # ── New modifiers, added 2026-07-10 (all optional, default to "no effect"
    # so existing callers that don't pass them see unchanged behavior) ──
    mtf_alignment: float = 0.0,       # raw ±15-ish score from mtf_aligner.calculate_mtf_alignment
    discount_zone: float = None,      # 0.0-1.0 from analyzers.range_position.calculate_discount_zone
    rsi: float = None,                # intraday RSI, from analyzers.rsi_from_history.compute_intraday_rsi
    daily_rsi: float = None,          # daily RSI, from analyzers.rsi_from_history.compute_daily_rsi
) -> dict:
    """Main entry point. Returns {stop_loss, targets[], risk_reward, market_context}."""

    # Safely default all inputs
    smc_data = smc_data or {}
    global_smc = global_smc or {}
    oi_data = oi_data or {}
    microstructure = microstructure or {}
    gex_data = gex_data or {}
    regime_data = regime_data or {}
    eife_data = eife_data or {}

    atr_value          = float(regime_data.get("atr_value", 50) or 50)
    regime             = regime_data.get("regime", "UNKNOWN")
    chop_count         = int(regime_data.get("chop_count", 0) or 0)
    adx_15m            = regime_data.get("adx_15m")
    gamma_regime       = eife_data.get("context", {}).get("gamma_regime", "NEUTRAL_GAMMA")
    abs_delta          = abs(entry_delta)
    strategy_type      = "DEBIT" if signal_type.startswith("BUY_") else "CREDIT"
    is_ce              = "CE" in signal_type
    # True when this trade profits from price RISING (BUY_CE or a PE credit
    # sell), False when it profits from price FALLING — same boolean logic
    # already used above for sl_side/tp_side, reused here for the RSI/
    # discount-zone modifiers so "bullish bias" means the same thing everywhere.
    is_bullish_bias    = (is_ce == (strategy_type == "DEBIT"))

    # Phase 1: Gather all candidate levels
    sl_candidates = _gather_sl_candidates(
        signal_type, entry_spot, entry_price, abs_delta,
        smc_data, oi_data, microstructure, gex_data, eife_data,
        regime_data, today_low, today_high, prev_close, is_ce, strategy_type,
    )
    tp_candidates = _gather_tp_candidates(
        signal_type, entry_spot, entry_price, abs_delta,
        smc_data, oi_data, microstructure, gex_data, eife_data,
        regime_data, today_low, today_high, prev_close, is_ce, strategy_type,
    )

    # Phase 2: Score all candidates
    _modifier_kwargs = dict(
        is_bullish_bias=is_bullish_bias, mtf_alignment=mtf_alignment,
        discount_zone=discount_zone, rsi=rsi, daily_rsi=daily_rsi, adx_15m=adx_15m,
    )
    for c in sl_candidates:
        _score_candidate(c, sl_candidates, entry_spot, atr_value, regime, chop_count, gamma_regime, iv_context, vix, abs_delta, entry_price, **_modifier_kwargs)
    for c in tp_candidates:
        _score_candidate(c, tp_candidates, entry_spot, atr_value, regime, chop_count, gamma_regime, iv_context, vix, abs_delta, entry_price, is_tp=True, **_modifier_kwargs)

    # Phase 3: Select best SL
    best_sl = _select_best_sl(sl_candidates, entry_price, entry_spot, entry_delta, atr_value, strategy_type)

    # Phase 4: Select targets
    target_tiers = _select_targets(tp_candidates, best_sl, entry_price, entry_spot, entry_delta, atr_value, signal_type)

    # Phase 5: Build reasoning
    sl_reasoning = _build_reasoning(best_sl, sl_candidates)
    tp_reasoning_by_idx = [_build_reasoning(t, tp_candidates) for t in target_tiers]

    # Phase 6: Compute RR for each tier
    sl_diff = abs(best_sl.premium_level - entry_price) or 0.01
    target_list = []
    for i, t in enumerate(target_tiers):
        gain_pct = round((t.premium_level - entry_price) / entry_price * 100, 1) if entry_price > 0 else 0
        rr = round(abs(t.premium_level - entry_price) / sl_diff, 2)
        target_list.append({
            "tier": f"T{i+1}",
            "premium_level": round(t.premium_level, 2),
            "price": round(t.premium_level, 2),
            "index_level": round(t.level, 1) if t.level > 0 else None,
            "gain_pct": gain_pct,
            "source": t.source,
            "confluence_score": round(t.score, 0),
            "rr_ratio": rr,
            "reasoning": tp_reasoning_by_idx[i],
        })

    max_loss_pct = round((best_sl.premium_level - entry_price) / entry_price * 100, 1) if entry_price > 0 else 0
    best_rr = max([t["rr_ratio"] for t in target_list], default=0)

    return {
        "entry_price": round(entry_price, 2),
        "target_price": round(target_list[0]["premium_level"], 2) if target_list else 0,
        "target_source": target_list[0]["source"] if target_list else "NONE",
        "stop_loss_price": round(best_sl.premium_level, 2),
        "stop_loss": {
            "premium_level": round(best_sl.premium_level, 2),
            "index_level": round(best_sl.level, 1) if best_sl.level > 0 else None,
            "loss_pct": max_loss_pct,
            "source": best_sl.source,
            "confluence_score": round(best_sl.score, 0),
            "strategy": strategy_type,
            "warning": (
                "Weak confluence — all SL candidates cluster near noise zone. Consider waiting for structure to develop."
                if best_sl.source == "WEAK_CONFLUENCE" else None
            ),
            "reasoning": sl_reasoning,
        },
        "targets": target_list,
        "invalidity_level": round(best_sl.premium_level, 2),
        "invalidity_index_level": round(best_sl.level, 1) if best_sl.level > 0 else None,
        "invalidity_source": best_sl.source,
        "rr_ratio": best_rr,
        "expected_gain_pct": target_list[0]["gain_pct"] if target_list else 0,
        "risk_reward": {
            "best_rr": best_rr,
            "max_loss_pct": max_loss_pct,
            "max_gain_pct_t1": target_list[0]["gain_pct"] if target_list else 0,
            "recommended_tier": "T1",
        },
        "market_context": {
            "regime": regime,
            "adx": round(float(regime_data.get("adx_15m", 0) or 0), 1),
            "atr": round(atr_value, 1),
            "chop_count": chop_count,
            "gamma_regime": gamma_regime,
            "iv_context": iv_context,
            "strategy": strategy_type,
        },
    }


# ── Helper: Candidate Gatherers ─────────────────────────────────────────────

def _gather_sl_candidates(signal_type, entry_spot, entry_price, abs_delta,
                           smc_data, oi_data, microstructure, gex_data, eife_data,
                           regime_data, today_low, today_high, prev_close, is_ce, strategy_type):
    atr_value = float(regime_data.get("atr_value", 50) or 50)
    cands = []
    sl_side = "below" if is_ce == (strategy_type == "DEBIT") else "above"

    # Source 1: nearest_zones (SMC order blocks on sl_side)
    nearest = smc_data.get("nearest_zones", {})
    zones = nearest.get(sl_side, [])
    sl_dir = "BULLISH" if is_ce else "BEARISH"
    for z in zones:
        if sl_dir in z.get("type", ""):
            level = z["bottom"] if sl_dir == "BULLISH" else z["top"]
            if _in_sl_range(level, entry_spot, atr_value):
                cands.append(LevelCandidate(source="SMC_OB", level=level,
                    source_subtype=z.get("src", "5m"), distance_pts=abs(level - entry_spot)))
            break

    # Source 2: raw order_blocks from smc_data
    obs = smc_data.get("order_blocks", [])
    matching = [ob for ob in obs if ob.get("type") == sl_dir and not ob.get("mitigated", False)]
    if matching:
        if is_ce:
            sorted_obs = sorted(matching, key=lambda x: x.get("bottom", 0))
            level = sorted_obs[0].get("bottom", 0)
        else:
            sorted_obs = sorted(matching, key=lambda x: x.get("top", 0), reverse=True)
            level = sorted_obs[0].get("top", 0)
        if level > 0:
            _ob_quality = sorted_obs[0].get("quality")
            _subtype = f"raw:{_ob_quality}" if _ob_quality is not None else "raw"
            cands.append(LevelCandidate(source="SMC_OB", level=level,
                source_subtype=_subtype, distance_pts=abs(level - entry_spot)))

    # Source 3: OI wall (with quality gate)
    wall_key = "put_wall" if is_ce else "call_wall"
    wall = oi_data.get(wall_key, 0)
    quality = oi_data.get("walls_quality", 0)
    if wall > 0 and quality >= _OI_WALL_MIN_QUALITY:
        on_side = (wall < entry_spot) if is_ce else (wall > entry_spot)
        if on_side and _in_sl_range(wall, entry_spot, atr_value):
            cands.append(LevelCandidate(source="OI_WALL", level=float(wall),
                source_subtype=str(quality), distance_pts=abs(wall - entry_spot)))

    # Source 4: microstructure walls
    micro_key = "put_walls" if is_ce else "call_walls"
    for w in microstructure.get(micro_key, []):
        sk = w.get("strike", 0)
        if sk == 0: continue
        on_side = (sk < entry_spot) if is_ce else (sk > entry_spot)
        if on_side:
            cands.append(LevelCandidate(source="OI_WALL", level=float(sk),
                source_subtype="micro", distance_pts=abs(sk - entry_spot)))
            break

    # Source 5: Gamma flip on sl_side
    flips = gex_data.get("gamma_flip", {})
    flip_key = "nearest_flip_below" if is_ce else "nearest_flip_above"
    flip = flips.get(flip_key)
    if flip and _in_sl_range(float(flip), entry_spot, atr_value):
        cands.append(LevelCandidate(source="GAMMA_FLIP", level=float(flip),
            source_subtype="", distance_pts=abs(flip - entry_spot)))

    # Source 6 (new 2026-07-10): Liquidity sweep. A level price recently broke
    # through and then closed back on the other side of (a stop-hunt that
    # reversed) is a natural invalidation point — if that reversal was
    # genuine, price shouldn't need to revisit it. smc_extractor.py's
    # detect_sweeps() already computes this every cycle; it was never
    # consumed anywhere before this. BULLISH sweep = swept a swing low and
    # recovered (bullish reversal) -> valid SL for a CE. BEARISH sweep =
    # swept a swing high and recovered -> valid SL for a PE.
    sweep_dir = "BULLISH" if is_ce else "BEARISH"
    for sweep in smc_data.get("liquidity_sweeps", []):
        if sweep.get("type") != sweep_dir:
            continue
        sweep_level = sweep.get("level", 0)
        if not sweep_level:
            continue
        on_side = (sweep_level < entry_spot) if is_ce else (sweep_level > entry_spot)
        if on_side and _in_sl_range(sweep_level, entry_spot, atr_value):
            cands.append(LevelCandidate(source="LIQUIDITY_SWEEP", level=float(sweep_level),
                source_subtype="", distance_pts=abs(sweep_level - entry_spot)))
        break  # nearest/most-recent sweep only, same convention as other single-pick sources

    # Source 7: Daily range (today_low for CE, today_high for PE)
    range_val = today_low if is_ce else today_high
    if range_val and range_val > 0:
        on_side = (range_val < entry_spot) if is_ce else (range_val > entry_spot)
        if on_side and _in_sl_range(range_val, entry_spot, atr_value):
            cands.append(LevelCandidate(source="DAILY_RANGE", level=range_val,
                source_subtype="range", distance_pts=abs(range_val - entry_spot)))

    # Source 8: Prev close
    if prev_close and prev_close > 0:
        on_side = (prev_close < entry_spot) if is_ce else (prev_close > entry_spot)
        if on_side and _in_sl_range(prev_close, entry_spot, atr_value):
            cands.append(LevelCandidate(source="DAILY_RANGE", level=prev_close,
                source_subtype="prev_close", distance_pts=abs(prev_close - entry_spot)))

    return cands


def _gather_tp_candidates(signal_type, entry_spot, entry_price, abs_delta,
                           smc_data, oi_data, microstructure, gex_data, eife_data,
                           regime_data, today_low, today_high, prev_close, is_ce, strategy_type):
    cands = []
    tp_side = "above" if is_ce == (strategy_type == "DEBIT") else "below"
    tgt_dir = "BEARISH" if is_ce else "BULLISH"
    atr_value = float(regime_data.get("atr_value", 50) or 50)
    # TP candidates may not exceed ATR × 4 from entry_spot — prevents absurd far-OI-wall TPs
    _tp_max_dist = atr_value * 4.0

    # Source 1: nearest_zones FVGs on tp_side
    nearest = smc_data.get("nearest_zones", {})
    zones = nearest.get(tp_side, [])
    for z in zones:
        if z.get("zone_type") == "FVG" and tgt_dir in z.get("type", ""):
            level = z["top"] if tp_side == "above" else z["bottom"]
            cands.append(LevelCandidate(source="SMC_FVG", level=level,
                source_subtype=z.get("src", "5m"), distance_pts=abs(level - entry_spot)))
            break

    # Source 2: nearest_zones OBs on tp_side
    for z in zones:
        if z.get("zone_type") == "OB" and tgt_dir in z.get("type", ""):
            level = z["bottom"] if tp_side == "above" else z["top"]
            cands.append(LevelCandidate(source="SMC_OB", level=level,
                source_subtype=z.get("src", "5m"), distance_pts=abs(level - entry_spot)))
            break

    # Source 3: OI wall on tp_side (resistance)
    wall_key = "call_wall" if is_ce else "put_wall"
    wall = oi_data.get(wall_key, 0)
    quality = oi_data.get("walls_quality", 0)
    if wall > 0 and quality >= _OI_WALL_MIN_QUALITY:
        on_side = (wall > entry_spot) if is_ce else (wall < entry_spot)
        if on_side and abs(wall - entry_spot) <= _tp_max_dist:
            cands.append(LevelCandidate(source="OI_WALL", level=float(wall),
                source_subtype=str(quality), distance_pts=abs(wall - entry_spot)))

    # Source 4: microstructure walls on tp_side — ALL walls within ATR×4, scored by relative OI.
    # Previously only added the nearest wall (break after first hit), discarding T2/T3 candidates.
    # Now all on-side walls enter the candidate pool; confluence + proximity scoring selects tiers.
    micro_key = "call_walls" if is_ce else "put_walls"
    _micro_walls = microstructure.get(micro_key, [])
    if _micro_walls:
        _max_micro_oi = max((w.get("oi", 0) for w in _micro_walls), default=1) or 1
        for w in _micro_walls:
            sk = w.get("strike", 0)
            if sk == 0:
                continue
            on_side = (sk > entry_spot) if is_ce else (sk < entry_spot)
            if on_side and abs(sk - entry_spot) <= _tp_max_dist:
                _oi_q = int(100 * w.get("oi", 0) / _max_micro_oi)
                cands.append(LevelCandidate(source="OI_WALL", level=float(sk),
                    source_subtype=str(_oi_q), distance_pts=abs(sk - entry_spot)))

    # Source 5: Gamma flip on tp_side
    flips = gex_data.get("gamma_flip", {})
    flip_key = "nearest_flip_above" if is_ce else "nearest_flip_below"
    flip = flips.get(flip_key)
    if flip and _in_sl_range(float(flip), entry_spot, atr_value):
        cands.append(LevelCandidate(source="GAMMA_FLIP", level=float(flip),
            source_subtype="", distance_pts=abs(flip - entry_spot)))

    # Source 6: Daily range on tp_side — capped at ATR×4 same as OI_WALL.
    # today_low (for PE) and today_high (for CE) can be 1000+ pts away intraday;
    # without this cap they win T1 whenever nearby OI walls are thin.
    range_val = today_high if is_ce else today_low
    if range_val and range_val > 0:
        on_side = (range_val > entry_spot) if is_ce else (range_val < entry_spot)
        if on_side and abs(range_val - entry_spot) <= _tp_max_dist:
            cands.append(LevelCandidate(source="DAILY_RANGE", level=range_val,
                source_subtype="range", distance_pts=abs(range_val - entry_spot)))

    # 2026-07-10 diagnostic: TP candidates were showing up ATR_EXT-only for
    # every tier on live trades — this traces exactly which of the 6 sources
    # above did/didn't contribute a candidate and why, since none of that is
    # otherwise visible once _select_targets falls back to pure ATR extension.
    logger.debug(
        "[TP-GATHER] side=%s entry_spot=%.1f atr=%.1f max_dist=%.1f | "
        "nearest_zones=%d(FVG/OB found=%s) oi_wall=%.1f(q=%s,min=%s) "
        "micro_walls=%d gamma_flip=%s(in_range=%s) daily_range=%s | "
        "final_candidates=%s",
        tp_side, entry_spot, atr_value, _tp_max_dist,
        len(zones), any(c.source in ("SMC_FVG", "SMC_OB") for c in cands),
        wall, quality, _OI_WALL_MIN_QUALITY,
        len(_micro_walls), flip,
        (_in_sl_range(float(flip), entry_spot, atr_value) if flip else None),
        range_val,
        [(c.source, round(c.level, 1)) for c in cands],
    )

    return cands


# ── Confluence Scoring ───────────────────────────────────────────────────────

def _score_candidate(cand, all_cands, entry_spot, atr_value, regime, chop_count,
                     gamma_regime, iv_context, vix, abs_delta, entry_price, is_tp=False,
                     is_bullish_bias=None, mtf_alignment=0.0, discount_zone=None,
                     rsi=None, daily_rsi=None, adx_15m=None):
    score = 50.0

    # Confluence: other sources within 0.15% of this level
    nearby = [c for c in all_cands
              if abs(c.level - cand.level) / max(cand.level, 1) < _CONFLUENCE_PCT
              and c.source != cand.source]
    score += len(nearby) * _CONFLUENCE_BONUS

    # Source strength
    if cand.source == "SMC_OB":
        if cand.source_subtype in ("4H", "1D", "GLOBAL"):
            score += _SMC_OB_GLOBAL_WEIGHT
        elif isinstance(cand.source_subtype, str) and cand.source_subtype.startswith("raw:"):
            # Phase 3 (2026-07-10): raw order blocks now carry a composite quality
            # score (volume ratio + impulse size + FVG overlap) instead of a flat
            # weight — same "q/7 capped" pattern already used for OI_WALL quality.
            try:
                q = float(cand.source_subtype.split(":", 1)[1])
                score += min(14, q / 7)
            except (ValueError, TypeError):
                score += _SMC_OB_5M_WEIGHT
        else:
            score += _SMC_OB_5M_WEIGHT
    elif cand.source == "SMC_FVG":
        score += _SMC_FVG_WEIGHT
    elif cand.source == "OI_WALL":
        try:
            q = float(cand.source_subtype)
            score += min(14, q / 7)  # was min(10, q/10): quality=70→10, quality=98→14
        except (ValueError, TypeError):
            score += _OI_WALL_BASE_WEIGHT
    elif cand.source == "GAMMA_FLIP":
        score += _GAMMA_FLIP_WEIGHT
    elif cand.source == "LIQUIDITY_SWEEP":
        score += _LIQUIDITY_SWEEP_WEIGHT
    elif cand.source == "DAILY_RANGE":
        if cand.source_subtype == "range":
            score += _DAILY_RANGE_WEIGHT
        else:
            score += _PREV_CLOSE_WEIGHT

    # Regime boost / chop penalty. 2026-07-10: the trending-regime boost is now
    # scaled by ADX magnitude instead of a flat +10 — a barely-trending market
    # (ADX just above threshold) shouldn't earn the same confidence as a
    # strongly-trending one. Folds "momentum" into this existing mechanism
    # rather than a parallel calculation, since "consistent directional
    # movement" is what ADX already measures. Falls back to the old flat +10
    # if ADX wasn't supplied (keeps existing callers working unchanged).
    if regime in ("TRENDING_BULLISH", "TRENDING_BEARISH") and cand.source in ("SMC_OB", "SMC_FVG"):
        if adx_15m is not None and adx_15m > 0:
            score += max(_ADX_MOMENTUM_MIN_BONUS, min(_ADX_MOMENTUM_MAX_BONUS, float(adx_15m) / 3))
        else:
            score += 10
    elif regime in ("RANGING",) and chop_count >= _CHOP_MIN_FLIPS:
        score += _CHOP_PENALTY

    # Gamma regime
    if gamma_regime == "LONG_GAMMA" and cand.source == "SMC_OB":
        score += 5

    # IV context
    if iv_context == "HIGH_IV_DANGEROUS":
        score -= 10
    elif iv_context == "LOW_IV":
        score += 5

    # HTF Trend Alignment (2026-07-10) — reuses mtf_aligner.calculate_mtf_alignment's
    # already-computed score rather than reimplementing it. Halved and capped
    # well below _GAMMA_FLIP_WEIGHT=12 since this is a directional-context signal,
    # not a price-level one — applied uniformly to every candidate for this trade,
    # same pattern as the IV-context adjustment above.
    if mtf_alignment:
        score += max(-_MTF_ALIGNMENT_WEIGHT_MAX, min(_MTF_ALIGNMENT_WEIGHT_MAX, mtf_alignment / 2))

    # Discount/Premium Zone (2026-07-10) — classic SMC "buy discount, sell
    # premium": reward this trade's candidates when entering from the cheaper
    # half of the recent range for a bullish-bias trade, or the richer half
    # for a bearish-bias one.
    if discount_zone is not None and is_bullish_bias is not None:
        in_discount = discount_zone < 0.5
        if is_bullish_bias and in_discount:
            score += _DISCOUNT_ZONE_WEIGHT
        elif not is_bullish_bias and not in_discount:
            score += _DISCOUNT_ZONE_WEIGHT

    # RSI Confirmation (2026-07-10) — reuses exit_trigger.py's calculate_rsi via
    # analyzers/rsi_from_history.py. Rewards entries with room to run; penalizes
    # entries that are already stretched against a fresh position in this
    # direction (chasing an overbought long / oversold short).
    if rsi is not None and is_bullish_bias is not None:
        if 40 <= rsi <= 60:
            score += _RSI_CONFIRM_WEIGHT
        elif is_bullish_bias and rsi >= 75:
            score -= _RSI_CONFIRM_WEIGHT
        elif not is_bullish_bias and rsi <= 25:
            score -= _RSI_CONFIRM_WEIGHT

    # Daily RSI Alignment (2026-07-10) — same idea, one timeframe up. Lighter
    # weight since daily momentum is a slower, less immediately-relevant signal
    # for intraday SL/TP placement than the intraday RSI check above.
    if daily_rsi is not None and is_bullish_bias is not None:
        if (is_bullish_bias and daily_rsi > 50) or (not is_bullish_bias and daily_rsi < 50):
            score += _DAILY_RSI_WEIGHT

    # Proximity penalty (noise floor / too far)
    pts = cand.distance_pts
    noise_floor = atr_value * _ATR_NOISE_FLOOR_MULT
    max_dist = atr_value * _ATR_TOO_FAR_MULT
    if pts < noise_floor:
        if is_tp:
            pass  # close targets are valid
        else:
            score *= max(0.5, pts / noise_floor)
    elif pts > max_dist:
        cand.score = -1
        return

    if not is_tp:
        prem_est = _index_to_premium(cand.level, entry_price, entry_spot, abs_delta, atr_value)
        loss_pct = (entry_price - prem_est) / entry_price if entry_price > 0 else 0
        if loss_pct > 0.35:
            score *= 0.5
    cand.score = max(0, min(100, score))


# ── Selection Logic ─────────────────────────────────────────────────────────

def _min_distance_floor(entry_price: float, atr_value: float, abs_delta: float) -> float:
    """Hybrid minimum SL/TP distance from entry premium — the widest of a flat
    point floor, a %-of-premium floor, and the ATR-scaled noise floor
    (translated to premium terms via delta). See the module-level comment
    above _MIN_DISTANCE_FLOOR_PTS for why this exists as a hard floor."""
    atr_floor_prem = (atr_value * _ATR_NOISE_FLOOR_MULT * abs_delta) if atr_value else 0.0
    return max(_MIN_DISTANCE_FLOOR_PTS, entry_price * _MIN_DISTANCE_FLOOR_PCT, atr_floor_prem)


def _select_best_sl(candidates, entry_price, entry_spot, entry_delta, atr_value, strategy_type):
    abs_delta = abs(entry_delta)
    valid = [c for c in candidates if c.score > 0]
    if not valid:
        return _weak_confluence_fallback(entry_price, abs_delta, atr_value, strategy_type)

    # Convert index levels to premium
    for c in valid:
        c.premium_level = _index_to_premium(c.level, entry_price, entry_spot, entry_delta, atr_value)

    # 2026-07-14: hard floor — drop any candidate closer than the minimum
    # honest SL distance. Previously a candidate inside this zone only lost
    # score (see _score_candidate's soft noise-floor penalty), so a
    # strong-source candidate could still win selection despite sitting near
    # entry. Falls back to _weak_confluence_fallback (which respects the same
    # floor) if nothing clears it.
    floor = _min_distance_floor(entry_price, atr_value, abs_delta)
    valid = [c for c in valid if abs(c.premium_level - entry_price) >= floor]
    if not valid:
        return _weak_confluence_fallback(entry_price, abs_delta, atr_value, strategy_type)

    valid.sort(key=lambda x: x.score, reverse=True)
    best = valid[0]

    # Stability tiebreaker: if scores within 5%, prefer smaller loss
    threshold = max(3, best.score * 0.05)
    close = [c for c in valid if c.score >= best.score - threshold]
    if len(close) > 1:
        close.sort(key=lambda c: abs(c.premium_level - entry_price))
        best = close[0]

    # RR tiebreaker with cap
    if len(valid) > 1:
        alt = valid[1]
        if alt.score >= best.score - _MAX_CONFLUENCE_SACRIFICE:
            best_sl_diff = abs(best.premium_level - entry_price) or 0.01
            alt_sl_diff = abs(alt.premium_level - entry_price) or 0.01
            if alt_sl_diff > best_sl_diff * 1.3 and alt.score >= 30:
                best = alt

    return best


def _select_targets(candidates, best_sl, entry_price, entry_spot, entry_delta, atr_value, signal_type):
    abs_delta = abs(entry_delta)
    is_buy = signal_type.startswith("BUY_")
    valid = [c for c in candidates if c.score > 20 and abs(c.level - best_sl.level) > 5
             and ((c.level > entry_spot) if is_buy else (c.level < entry_spot))]
    for c in valid:
        c.premium_level = _index_to_premium(c.level, entry_price, entry_spot, entry_delta, atr_value)

    # Cap candidates at 40% premium gain — prevents uncapped structural levels
    # (swing lows 1000+ pts away) from producing phantom 80%+ TPs.
    # Nearby real targets that produce thin RR are allowed through here; Gate 6
    # in the paper trading engine enforces the execution-level RR floor.
    valid = [c for c in valid
             if abs(c.premium_level - entry_price) / (entry_price or 1) <= _MAX_TP_PREMIUM_GAIN]

    # 2026-07-14: hard floor on the near side too — a target sitting inside
    # the minimum honest distance used to sail through untouched
    # (_score_candidate's "if is_tp: pass"). Excluded here instead, so tier-1
    # can no longer be picked purely for being nearest — this was the other
    # half of the observed R:R inversion (SL_HIT trades averaged real R:R
    # 1.98, TARGET_HIT trades averaged only 0.43).
    floor = _min_distance_floor(entry_price, atr_value, abs_delta)
    _pre_floor = [(c.source, round(c.premium_level, 2)) for c in valid]
    valid = [c for c in valid if abs(c.premium_level - entry_price) >= floor]
    logger.debug(
        "[TP-SELECT] entry=%.2f floor=%.2f pre_floor=%s post_floor=%s",
        entry_price, floor, _pre_floor, [(c.source, round(c.premium_level, 2)) for c in valid],
    )

    valid.sort(key=lambda x: x.distance_pts)
    min_sep = atr_value * _TARGET_MIN_SEP_MULT * abs_delta

    tiers = []
    for c in valid:
        if len(tiers) >= 3:
            break
        if not tiers:
            tiers.append(c)
        else:
            diff = abs(c.premium_level - tiers[-1].premium_level)
            if diff >= min_sep or len(tiers) == 0:
                tiers.append(c)

    # Fallback ATR targets if none qualified
    if not tiers:
        tiers = [_fallback_target(1, entry_price, abs_delta, atr_value, signal_type)]
    if len(tiers) < 2:
        tiers.append(_fallback_target(2, entry_price, abs_delta, atr_value, signal_type, tiers[-1]))
    if len(tiers) < 3:
        tiers.append(_fallback_target(3, entry_price, abs_delta, atr_value, signal_type, tiers[-1]))

    return tiers


# ── Fallbacks ────────────────────────────────────────────────────────────────

def _in_sl_range(level, entry_spot, atr_value):
    if atr_value <= 0 or level <= 0 or entry_spot <= 0:
        return True
    return abs(level - entry_spot) <= atr_value * 2.5

def _weak_confluence_fallback(entry_price, abs_delta, atr_value, strategy_type):
    # 2026-07-14: now routes through the same hybrid floor used at selection
    # time (flat pts / %-of-premium / ATR-scaled, whichever is widest) instead
    # of a pure ATR-scaled distance, so a low-ATR cycle can't produce a
    # trivially-close fallback SL either.
    noise_floor_pts = _min_distance_floor(entry_price, atr_value, abs_delta)
    if strategy_type == "DEBIT":
        premium_sl = max(0, entry_price - noise_floor_pts)
    else:
        premium_sl = entry_price + noise_floor_pts
    return LevelCandidate(
        source="WEAK_CONFLUENCE", level=0, premium_level=round(premium_sl, 2),
        score=20, distance_pts=noise_floor_pts,
    )


def _fallback_target(tier_num, entry_price, abs_delta, atr_value, signal_type, prev=None):
    is_buy = signal_type.startswith("BUY_")
    multiplier = {1: 0.8, 2: 1.5, 3: 2.5}.get(tier_num, 0.8)
    move_pts = atr_value * multiplier * abs_delta
    # 2026-07-14: tier-1's 0.8x multiplier could undercut the minimum honest
    # TP distance on a low-ATR cycle; floored the same way real candidates are
    # in _select_targets. Tiers 2/3 use bigger multipliers (1.5x/2.5x) and
    # naturally clear tier-1's floor already, so only tier 1 needs this.
    if tier_num == 1:
        move_pts = max(move_pts, _min_distance_floor(entry_price, atr_value, abs_delta))
    if is_buy:
        target_p = entry_price + move_pts
    else:
        target_p = entry_price - move_pts
    return LevelCandidate(
        source="ATR_EXT", level=0, premium_level=round(max(target_p, 0), 2),
        score=30, distance_pts=move_pts,
    )


# ── Utilities ────────────────────────────────────────────────────────────────

def _index_to_premium(index_level, entry_price, entry_spot, raw_delta, atr_value=None):
    if index_level <= 0 or not entry_spot:
        return entry_price
    dist = index_level - entry_spot
    premium = round(max(0.05, entry_price + dist * raw_delta), 2)
    if atr_value and atr_value > 0:
        abs_delta = abs(raw_delta)
        min_premium = max(0.05, entry_price - atr_value * 1.0 * abs_delta)
        premium = max(premium, min_premium)
    return premium

def _build_reasoning(cand, all_candidates):
    """Build human-readable reasoning stack."""
    items = []
    if cand.score <= 0:
        return items
    nearby = [c for c in all_candidates
              if abs(c.level - cand.level) / max(cand.level, 1) < _CONFLUENCE_PCT
              and c.source != cand.source]
    items.append({"source": cand.source, "level": round(cand.level, 1) if cand.level > 0 else None,
                  "score": round(cand.score, 0), "why": _source_why(cand)})
    for n in nearby[:3]:
        items.append({"source": n.source, "level": round(n.level, 1) if n.level > 0 else None,
                      "score": round(n.score, 0), "why": f"Confluence: {_source_why(n)}"})
    return items


def _source_why(cand):
    reasons = {
        "SMC_OB": "Order block support/resistance",
        "SMC_FVG": "Fair value gap target",
        "OI_WALL": "OI wall concentration",
        "GAMMA_FLIP": "Gamma flip level",
        "LIQUIDITY_SWEEP": "Liquidity sweep reversal level",
        "DAILY_RANGE": "Daily range extremum",
        "WEAK_CONFLUENCE": "Fallback — low confluence",
        "ATR_EXT": "ATR-based extension",
    }
    return reasons.get(cand.source, cand.source)
