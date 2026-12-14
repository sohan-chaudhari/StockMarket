from enum import Enum

from ...utils.logger import setup_logger

logger = setup_logger("signal_generator", level="DEBUG")


class SignalTier(Enum):
    SNIPER = "TIER_1_SNIPER"
    STANDARD = "TIER_2_STANDARD"
    THETA = "TIER_3_THETA"
    NO_TRADE = "NO_TRADE"


def select_trade_type(
    regime_direction: str, adx_strength: str, snipe_score: float
) -> dict[str, str]:
    trade_type = "HOLD"
    strike_distance = "1SD"
    reasoning = ""

    if adx_strength == "VERY_SHARP":
        if snipe_score >= 65:
            trade_type = "DIRECTIONAL"
            strike_distance = "ATM_1SD"
            reasoning = (
                f"VERY_SHARP trend ({adx_strength}) + HIGH confidence ({snipe_score:.0f})"
            )
        else:
            trade_type = "HOLD"
            reasoning = f"VERY_SHARP trend but insufficient confidence ({snipe_score:.0f} < 65)"

    elif adx_strength == "SHARP":
        if snipe_score >= 65:
            trade_type = "DIRECTIONAL"
            strike_distance = "ATM_1SD"
            reasoning = f"SHARP trend + HIGH confidence ({snipe_score:.0f})"
        elif snipe_score >= 55:
            trade_type = "THETA"
            strike_distance = "2-3SD"
            reasoning = (
                f"SHARP trend + Medium confidence ({snipe_score:.0f}), flexible theta capture"
            )
        else:
            trade_type = "HOLD"
            reasoning = f"SHARP trend but low confidence ({snipe_score:.0f})"

    elif adx_strength == "MODERATE":
        if snipe_score >= 65:
            trade_type = "DIRECTIONAL"
            strike_distance = "1SD_2SD"
            reasoning = (
                f"MODERATE trend + HIGH confidence ({snipe_score:.0f}), directional bonus"
            )
        elif snipe_score >= 50:
            trade_type = "THETA"
            strike_distance = "2-3SD"
            reasoning = (
                f"MODERATE trend + Medium confidence ({snipe_score:.0f}), optimal theta strike"
            )
        else:
            trade_type = "HOLD"
            reasoning = f"MODERATE trend but insufficient confidence ({snipe_score:.0f} < 50)"

    elif adx_strength == "WEAK":
        if snipe_score >= 45:
            trade_type = "THETA"
            strike_distance = "2-3SD"
            reasoning = f"WEAK trend + Confidence ({snipe_score:.0f}), pure theta collection"
        else:
            trade_type = "HOLD"
            reasoning = f"WEAK trend + Low confidence ({snipe_score:.0f})"

    else:
        trade_type = "HOLD"
        reasoning = f"No real trend detected ({adx_strength})"

    return {
        "trade_type": trade_type,
        "strike_distance": strike_distance,
        "reasoning": reasoning,
    }


def apply_adx_downgrade(trade_type_decision: dict) -> dict:
    """
    2026-07-14: signal_generator.py's E6 ADX gate downgrades a DIRECTIONAL
    decision to THETA when the real continuous adx_15m < 25 (select_trade_type
    above can still label it DIRECTIONAL at ADX 18-24 purely from the coarser
    adx_strength bucket + MTF alignment). Previously that downgrade only
    reassigned a local `_raw_trade_type` variable -- the trade_type_decision
    dict itself (whose "trade_type"/"strike_distance" fields feed
    result["trade_type"]/result["strike_distance"], read by ModelStatePanel.jsx
    for the top-level badge) was never updated, so the frontend showed a stale
    "DIRECTIONAL · 1SD_2SD" badge on a signal that had actually been downgraded
    to THETA everywhere else (the emitted signal, dispatch, and the correct
    "Theta Harvest" convexity label all used the corrected value). Caller is
    expected to call this only when it has already confirmed
    trade_type_decision["trade_type"] == "DIRECTIONAL" and adx_15m < 25.
    """
    return {
        **trade_type_decision,
        "trade_type": "THETA",
        "strike_distance": "2-3SD",
        "reasoning": trade_type_decision["reasoning"] + " -- downgraded to THETA (ADX < 25)",
    }


# OI/Flow pillar maxes and the floor percentage applied to each — module-level
# so both the gate and its tests share one source of truth.
OI_SCORE_MAX = 30.0
FLOW_SCORE_MAX = 38.0
OI_FLOOR_PCT = 0.20
FLOW_FLOOR_PCT = 0.20


def check_oi_flow_floor(oi_score: float, flow_score: float) -> str | None:
    """
    2026-07-15: hard floor on the OI and Flow pillars specifically, for
    DIRECTIONAL entries only (caller is responsible for that check -- THETA
    legitimately runs with low OI/Flow since dealers are hedged/sold on both
    sides of a premium-selling structure, so this floor doesn't apply there).

    Real live case that motivated this: OI 1/30, Flow 5/38, top-2 score
    concentration only 89.7% -- inside E5's "diversity" penalty's >75%
    trigger, so only a 5% score haircut applied, and the smoothed score
    still cleared the entry threshold despite essentially zero positioning/
    flow confirmation behind the move. E5 measures *concentration* (which
    pillars dominate); it can't tell "Regime+IV dominate because OI/Flow are
    legitimately quiet" apart from "OI/Flow are near-zero and nobody is
    actually positioned this way." This is a separate, absolute floor on
    those two pillars specifically -- not a replacement for E5.

    Returns "LOW OI", "LOW FLOW", "LOW OI & LOW FLOW", or None if both clear
    their floor (20% of max, by user decision).
    """
    low_oi = oi_score < OI_SCORE_MAX * OI_FLOOR_PCT
    low_flow = flow_score < FLOW_SCORE_MAX * FLOW_FLOOR_PCT
    if low_oi and low_flow:
        return "LOW OI & LOW FLOW"
    if low_oi:
        return "LOW OI"
    if low_flow:
        return "LOW FLOW"
    return None


def classify_signal_tier(
    base_score, structure_quality, theta_score, iv_context, adx=0, vix=0, previous_tier=None
):
    if vix > 32 and adx < 20:
        return {
            "tier": SignalTier.NO_TRADE,
            "position_size_multiplier": 0,
            "reasoning": f"VIX Panic Filter: High VIX ({vix:.1f}) and Low ADX ({adx:.1f})",
            "urgency": "NONE",
            "entry_method": "NONE",
        }

    if (
        (base_score > 75 and structure_quality > 85)
        or (base_score > 65 and structure_quality > 90)
        or (base_score > 80 and iv_context == "HIGH_IV_OPPORTUNITY")
    ):
        return {
            "tier": SignalTier.SNIPER,
            "position_size_multiplier": 1.5,
            "reasoning": f"Elite setup: Score={base_score:.1f}, Structure={structure_quality:.1f}",
            "urgency": "IMMEDIATE",
            "entry_method": "3_LAYER_ENTRY",
        }

    # Hysteresis deadband around STANDARD/THETA boundary
    # If previously THETA, require base_score > 60 to exit theta
    # If previously STANDARD, require base_score < 50 to enter theta
    _theta_exit_threshold = 60
    _theta_enter_threshold = 50

    if previous_tier == SignalTier.THETA:
        if base_score >= _theta_exit_threshold:
            return {
                "tier": SignalTier.STANDARD,
                "position_size_multiplier": 1.0,
                "reasoning": f"Standard entry (theta exit): Score={base_score:.1f}",
                "urgency": "NORMAL",
                "entry_method": "2_LAYER_ENTRY",
            }
        elif theta_score >= 40:
            return {
                "tier": SignalTier.THETA,
                "position_size_multiplier": 0.5,
                "reasoning": f"Theta harvest (stabilized): Theta Score={theta_score:.1f}, Base={base_score:.1f}",
                "urgency": "LOW",
                "entry_method": "SINGLE_ENTRY",
            }
    elif previous_tier in (SignalTier.STANDARD, SignalTier.SNIPER):
        if base_score >= 55:
            return {
                "tier": SignalTier.STANDARD,
                "position_size_multiplier": 1.0,
                "reasoning": f"Standard entry (preserved): Score={base_score:.1f}",
                "urgency": "NORMAL",
                "entry_method": "2_LAYER_ENTRY",
            }
        elif theta_score >= 40 and base_score < _theta_enter_threshold:
            return {
                "tier": SignalTier.THETA,
                "position_size_multiplier": 0.5,
                "reasoning": f"Theta harvest: Theta Score={theta_score:.1f}, Base={base_score:.1f}",
                "urgency": "LOW",
                "entry_method": "SINGLE_ENTRY",
            }
        else:
            return {
                "tier": SignalTier.NO_TRADE,
                "position_size_multiplier": 0,
                "reasoning": f"Held STANDARD but signal degraded: Base={base_score:.1f}, Theta={theta_score:.1f}",
                "urgency": "NONE",
                "entry_method": "NONE",
            }
    elif base_score >= 55:
        return {
            "tier": SignalTier.STANDARD,
            "position_size_multiplier": 1.0,
            "reasoning": f"Standard entry: Score={base_score:.1f}",
            "urgency": "NORMAL",
            "entry_method": "2_LAYER_ENTRY",
        }
    elif theta_score >= 40 and base_score < 55:
        return {
            "tier": SignalTier.THETA,
            "position_size_multiplier": 0.5,
            "reasoning": f"Theta harvest: Theta Score={theta_score:.1f}",
            "urgency": "LOW",
            "entry_method": "SINGLE_ENTRY",
        }
    else:
        return {
            "tier": SignalTier.NO_TRADE,
            "position_size_multiplier": 0,
            "reasoning": "Insufficient quality",
            "urgency": "NONE",
            "entry_method": "NONE",
        }
