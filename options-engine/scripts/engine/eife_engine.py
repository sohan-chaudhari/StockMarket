import json
from datetime import datetime
from typing import Any

import numpy as np
import pytz

MAX_DIRECTIONAL_PILLARS = 3
MAX_EVIDENCE_STRENGTH = 3.0
CONF_RVOL_MAX_PCT = 0.10
CONF_HHI_MAX_PCT = 0.10
CONF_ND_MAX_PCT = 0.10
MAX_PAIN_DTE_CUTOFF = 7
PIN_STRIKE_DTE_CUTOFF = 2
PIN_STRIKE_MAX_STRENGTH = 0.5
ZSCORE_MIN_OBS = 3
ZSCORE_CLAMP = 3.0
PCR_PRIOR_STD = 0.03
HHI_PRIOR_STD = 0.005
OI_PRIOR_STD_PCT = 0.01
ROLLING_HISTORY_MAX = 100

from scripts.engine.gex_engine import compute_all_gex
from scripts.engine.flow_engine import compute_all_flow


class EIFEEngine:
    def __init__(self):
        self.pcr_change_history: list[float] = []
        self.hhi_history: list[float] = []
        self.net_delta_oi_history: list[float] = []
        self.volume_history: list[int] = []
        self.last_chain: list[dict] | None = None
        self.last_spot: float | None = None
        self.db = None
        self.symbol = "NIFTY"

    def _hybrid_zscore(self, value: float, history: list[float],
                       batch_values: list[float] | None = None,
                       prior_std: float | None = None) -> float:
        n = len(history)
        if n == 0:
            if batch_values is not None and len(batch_values) > 1:
                mean_v = float(np.mean(batch_values))
                std_v = float(np.std(batch_values))
                if std_v > 1e-9:
                    return max(-ZSCORE_CLAMP, min(ZSCORE_CLAMP, (value - mean_v) / std_v))
            if prior_std is not None and prior_std > 1e-9:
                return max(-ZSCORE_CLAMP, min(ZSCORE_CLAMP, value / prior_std))
            return 0.0
        mean_h = float(np.mean(history))
        std_h = float(np.std(history))
        temporal_z = (value - mean_h) / max(std_h, 1e-9) if std_h > 1e-9 else 0.0
        if n >= ZSCORE_MIN_OBS:
            return max(-ZSCORE_CLAMP, min(ZSCORE_CLAMP, temporal_z))
        if batch_values is not None and len(batch_values) > 1:
            cross_z = (value - float(np.mean(batch_values))) / max(float(np.std(batch_values)), 1e-9)
        elif prior_std is not None:
            cross_z = value / prior_std
        else:
            cross_z = 0.0
        weight = n / max(ZSCORE_MIN_OBS - 1, 1)
        blended = weight * temporal_z + (1 - weight) * cross_z
        return max(-ZSCORE_CLAMP, min(ZSCORE_CLAMP, blended))

    def _zscore_strength(self, zscore: float) -> float:
        z = abs(zscore)
        if z >= 3.0: return 1.0
        if z >= 2.0: return 0.5 + (z - 2.0) * 0.5
        if z >= 0.5: return (z - 0.5) * 1.0
        return 0.0

    def _detect_regime(self, sc) -> str:
        try:
            regime = sc.latest_signal.get("regime_details", {}).get("regime", "")
            if regime: return regime
        except Exception: pass
        return "UNKNOWN"

    def _vote_price_plus_oi(self, flow_data: dict, max_pain: dict, spot: float, aggression: float, regime: str | None = None) -> dict:
        map_ = {
            "CALL_BUYING": (0.85, "BULLISH", "Call fresh buying"),
            "FRESH_BUY": (0.80, "BULLISH", "Fresh long buildup"),
            "PUT_COVERING": (0.45, "BULLISH", "Put unwinding / covering"),
            "SHORT_COVER": (0.40, "BULLISH", "Short covering"),
            "COVERING": (0.35, "BULLISH", "Short covering"),
            "PUT_BUYING": (0.85, "BEARISH", "Put fresh buying"),
            "FRESH_SELL": (0.80, "BEARISH", "Fresh short buildup"),
            "CALL_SELLING": (0.45, "BEARISH", "Call unwinding / selling"),
            "PROFIT_BOOKING": (0.35, "BEARISH", "Profit booking"),
        }
        buildup = flow_data.get("buildup", "INITIALIZING")
        base_strength, vote, reason = map_.get(buildup, (0.0, "NEUTRAL", "No clear buildup"))
        if base_strength == 0.0:
            return {"vote": vote, "strength": 0.0, "reason": reason, "aggression": aggression, "buildup": buildup}
        scaler = 1.0 + (aggression - 0.5) * 0.5
        adjusted = min(1.0, base_strength * scaler)
        dev = max_pain.get("spot_deviation")
        if dev is not None:
            if vote == "BULLISH" and dev < 0 and not (regime and "TRENDING" in regime.upper()): reason += f" | Spot {abs(dev):.0f} below pain (mean reversion)"
            elif vote == "BULLISH" and dev > 0: reason += f" | Spot {dev:.0f} above pain"
            elif vote == "BEARISH" and dev > 0 and not (regime and "TRENDING" in regime.upper()): reason += f" | Spot {dev:.0f} above pain (overextended)"
            elif vote == "BEARISH" and dev < 0: reason += f" | Spot {abs(dev):.0f} below pain"
        return {"vote": vote, "strength": round(adjusted, 4), "reason": reason, "aggression": round(aggression, 4), "buildup": buildup}

    def _vote_pcr_trend(self, pcr_change: float | None, pcr_zscore: float, regime: str | None = None) -> dict:
        if pcr_change is None:
            return {"vote": "NEUTRAL", "strength": 0.0, "reason": "No PCR change data", "pcr_change": None}
        strength = self._zscore_strength(pcr_zscore)
        if strength == 0.0:
            return {"vote": "NEUTRAL", "strength": 0.0, "reason": f"PCR Δ {pcr_change:+.4f} normal", "pcr_change": pcr_change}
        if regime and "TRENDING_BULLISH" in regime.upper() and pcr_zscore > 0:
            return {"vote": "NEUTRAL", "strength": 0.0, "reason": f"PCR rising in bullish trend — neutralized", "pcr_change": pcr_change}
        if pcr_zscore > 0:
            return {"vote": "BEARISH", "strength": round(strength, 4), "reason": f"PCR rising (z={pcr_zscore:.1f}, Δ={pcr_change:+.4f}) — puts building", "pcr_change": pcr_change}
        if regime and "TRENDING_BEARISH" in regime.upper():
            return {"vote": "NEUTRAL", "strength": 0.0, "reason": f"PCR falling in bearish trend — neutralized", "pcr_change": pcr_change}
        return {"vote": "BULLISH", "strength": round(strength, 4), "reason": f"PCR falling (z={pcr_zscore:.1f}, Δ={pcr_change:+.4f}) — calls building", "pcr_change": pcr_change}

    def _vote_wall_structure(self, walls: dict, spot: float, regime: str | None = None) -> dict:
        if spot <= 0 or not walls:
            return {"vote": "NEUTRAL", "strength": 0.0, "reason": "No wall data"}
        resistance = walls.get("nearest_resistance")
        support = walls.get("nearest_support")
        r_strength = min(1.0, (resistance["influence"] * 10 if resistance and resistance["influence"] > 0 else 0.0))
        s_strength = min(1.0, (support["influence"] * 10 if support and support["influence"] > 0 else 0.0))
        if r_strength > s_strength and r_strength > 0.1:
            if regime and "TRENDING_BULLISH" in regime.upper():
                return {"vote": "NEUTRAL", "strength": 0.0, "reason": f"Resistance {resistance['strike']} in bullish trend", "nearest_resistance": resistance, "nearest_support": support}
            return {"vote": "BEARISH", "strength": round(r_strength, 4), "reason": f"Resistance {resistance['strike']}", "nearest_resistance": resistance, "nearest_support": support}
        elif s_strength > r_strength and s_strength > 0.1:
            if regime and "TRENDING_BEARISH" in regime.upper():
                return {"vote": "NEUTRAL", "strength": 0.0, "reason": f"Support {support['strike']} in bearish trend", "nearest_resistance": resistance, "nearest_support": support}
            return {"vote": "BULLISH", "strength": round(s_strength, 4), "reason": f"Support {support['strike']}", "nearest_resistance": resistance, "nearest_support": support}
        return {"vote": "NEUTRAL", "strength": 0.0, "reason": "No dominant wall near spot", "nearest_resistance": resistance, "nearest_support": support}

    def _modifier_max_pain(self, max_pain: dict, dte: int) -> dict | None:
        if dte > MAX_PAIN_DTE_CUTOFF: return None
        mp = max_pain.get("max_pain_strike")
        dev = max_pain.get("spot_deviation")
        if mp is None or dev is None: return None
        weight = dte / MAX_PAIN_DTE_CUTOFF  # Fixed: more DTE → more time for reversion
        strength = round(weight * min(1.0, abs(dev) / 200), 4)
        if dte <= 1: return None  # Expiry day or day before — no time for mean reversion
        if strength == 0: return None
        if dev > 0:
            return {"vote": "BEARISH", "strength": strength, "reason": f"Spot {dev:.0f} above pain ({mp}), DTE={dte}d", "dte": dte}
        return {"vote": "BULLISH", "strength": strength, "reason": f"Spot {abs(dev):.0f} below pain ({mp}), DTE={dte}d", "dte": dte}

    def _modifier_pin_strike(self, pin_data: dict, spot: float, dte: int) -> dict | None:
        if dte > PIN_STRIKE_DTE_CUTOFF: return None
        ps = pin_data.get("pin_strike"); pst = pin_data.get("pin_strength", 0)
        if ps is None: return None
        strength = min(PIN_STRIKE_MAX_STRENGTH, pst * 0.5)
        if strength == 0: return None
        if spot > ps:
            return {"vote": "BEARISH", "strength": round(strength, 4), "reason": f"Pin {ps} below spot (magnet down), DTE={dte}d", "dte": dte}
        return {"vote": "BULLISH", "strength": round(strength, 4), "reason": f"Pin {ps} above spot (magnet up), DTE={dte}d", "dte": dte}

    def _compute_ifs(self, pillar_votes: list[dict], modifier_votes: list[dict | None]) -> dict:
        net = 0.0
        for p in pillar_votes:
            if p["vote"] == "BULLISH": net += p["strength"]
            elif p["vote"] == "BEARISH": net -= p["strength"]
        for m in modifier_votes:
            if m and m.get("vote") == "BULLISH": net += m["strength"]
            elif m and m.get("vote") == "BEARISH": net -= m["strength"]
        raw = (net / MAX_DIRECTIONAL_PILLARS) * 10
        ifs = max(-10.0, min(10.0, raw))
        if ifs > 2: signal = "BULLISH"
        elif ifs < -2: signal = "BEARISH"
        else: signal = "NEUTRAL"
        active = sum(1 for p in pillar_votes if p["vote"] != "NEUTRAL")
        return {"ifs": round(ifs, 2), "raw_ifs": round(raw, 4), "net_strength": round(net, 4), "active_pillars": active, "signal": signal}

    def _calc_confidence(self, pillar_votes: list[dict], modifier_votes: list[dict | None], rvol: float, hhi_zscore: float | None,
                          net_delta_oi_zscore: float | None = None, net_direction_sign: int = 0) -> dict:
        all_votes = list(pillar_votes)
        for m in modifier_votes:
            if m and m.get("vote") != "NEUTRAL":
                all_votes.append(m)
        total = sum(p["strength"] for p in all_votes)
        if total < 0.01:
            return {"confidence": 0.0, "agreement": 0.0, "evidence": 0.0, "base_confidence": 0.0, "rvol_impact": 0.0, "hhi_impact": 0.0, "net_oi_delta_impact": 0.0}
        bull = sum(p["strength"] for p in all_votes if p["vote"] == "BULLISH")
        bear = sum(p["strength"] for p in all_votes if p["vote"] == "BEARISH")
        agreement = max(bull, bear) / total
        evidence = min(1.0, total / MAX_EVIDENCE_STRENGTH)
        base = agreement * evidence * 100
        rvol_adj = max(-CONF_RVOL_MAX_PCT, min(CONF_RVOL_MAX_PCT, (rvol - 1.0) * CONF_RVOL_MAX_PCT))
        hhi_adj = 0.0
        if hhi_zscore is not None:
            hhi_adj = max(-CONF_HHI_MAX_PCT, min(CONF_HHI_MAX_PCT, hhi_zscore * 0.05))
        # 2026-07-10: net_delta_oi_zscore was computed, persisted, and shown
        # on the dashboard every cycle (styled identically to pcr_zscore,
        # which does drive pillar2) but had zero influence on ifs/confidence
        # — purely decorative. Not added as its own directional pillar: net
        # OI-added alone is ambiguous without price context (fresh buying vs.
        # fresh writing both add OI) and risks double-counting pillar2's PCR
        # trend signal, which measures a closely related ratio-based view of
        # the same underlying OI shift. Instead treated as corroborating
        # evidence for whichever direction the pillars already settled on —
        # confidence rises when net OI flow agrees with that direction, falls
        # when it contradicts, reusing the same _zscore_strength curve
        # already used for pillar2 and the same clamped-adjustment pattern
        # already used for rvol/hhi above.
        nd_adj = 0.0
        if net_delta_oi_zscore is not None and net_direction_sign != 0:
            agree = 1.0 if (net_delta_oi_zscore > 0) == (net_direction_sign > 0) else -1.0
            nd_adj = agree * self._zscore_strength(net_delta_oi_zscore) * CONF_ND_MAX_PCT
        conf = base * (1.0 + rvol_adj + hhi_adj + nd_adj)
        conf = max(0.0, min(100.0, conf))
        return {"confidence": round(conf, 2), "agreement": round(agreement, 4), "evidence": round(evidence, 4), "base_confidence": round(base, 2), "rvol_impact": round(rvol_adj, 4), "hhi_impact": round(hhi_adj, 4), "net_oi_delta_impact": round(nd_adj, 4)}

    def _build_context(self, gex: dict, regime: str, price_direction: dict) -> dict:
        return {"gamma_regime": gex.get("gamma_regime", "NEUTRAL_GAMMA"), "market_regime": regime, "max_pain_strike": gex.get("max_pain", {}).get("max_pain_strike"), "max_pain_deviation": gex.get("max_pain", {}).get("spot_deviation"), "pin_strike": gex.get("pin_strike", {}).get("pin_strike"), "days_to_expiry": gex.get("days_to_expiry", 999), "net_gex": gex.get("aggregate", {}).get("net_gex", 0), "price_direction": price_direction.get("direction", "FLAT"), "price_change_pct": price_direction.get("change_pct", 0)}

    def _build_explainability(self, ifs: dict, confidence: dict, pillar_votes: list[dict], modifier_votes: list[dict | None], context: dict) -> dict:
        ifs_val = ifs["ifs"]; signal = ifs["signal"]
        strongest = max(pillar_votes, key=lambda p: p["strength"])
        active = [p for p in pillar_votes if p["vote"] != "NEUTRAL"]
        if signal == "NEUTRAL":
            summary = f"No dominant institutional signal (IFS {ifs_val:+.1f}). {strongest['reason']}"
        elif signal == "BULLISH":
            others = [p for p in active if p != strongest]
            other_str = f". Also: {', '.join(p['reason'] for p in others)}" if others else ""
            summary = f"Institutional bullish bias (IFS {ifs_val:+.1f}). {strongest['reason']}{other_str}"
        else:
            others = [p for p in active if p != strongest]
            other_str = f". Also: {', '.join(p['reason'] for p in others)}" if others else ""
            summary = f"Institutional bearish bias (IFS {ifs_val:+.1f}). {strongest['reason']}{other_str}"
        mod_strs = [m["reason"] for m in modifier_votes if m]
        if mod_strs: summary += f" | Modifiers: {'; '.join(mod_strs)}"
        if confidence["confidence"] < 25: summary += " | LOW confidence"
        elif confidence["confidence"] < 50: summary += " | MODERATE confidence"
        elif confidence["confidence"] < 75: summary += " | GOOD confidence"
        else: summary += " | HIGH confidence"
        return {"summary": summary, "dominant_pillar": strongest.get("reason", "").split("|")[0].strip()[:50], "dominant_vote": strongest["vote"], "dominant_strength": strongest["strength"], "confidence_breakdown": {"agreement": confidence["agreement"], "evidence": confidence["evidence"], "base_confidence": confidence["base_confidence"], "rvol_impact": confidence["rvol_impact"], "hhi_impact": confidence["hhi_impact"], "net_oi_delta_impact": confidence.get("net_oi_delta_impact", 0.0)}}

    def _update_rolling_stats(self, flow_data: dict, gex_data: dict, chain: list[dict]) -> dict:
        pcr_change = flow_data.get("pcr_change")
        if pcr_change is not None:
            self.pcr_change_history.append(pcr_change)
            if len(self.pcr_change_history) > ROLLING_HISTORY_MAX: self.pcr_change_history = self.pcr_change_history[-ROLLING_HISTORY_MAX:]
        pcr_z = self._hybrid_zscore(pcr_change or 0.0, self.pcr_change_history[:-1] if self.pcr_change_history else [], prior_std=PCR_PRIOR_STD)
        hhi = flow_data.get("hhi", {}).get("hhi", 0)
        self.hhi_history.append(hhi)
        if len(self.hhi_history) > ROLLING_HISTORY_MAX: self.hhi_history = self.hhi_history[-ROLLING_HISTORY_MAX:]
        hhi_z = self._hybrid_zscore(hhi, self.hhi_history[:-1], prior_std=HHI_PRIOR_STD)
        total_oi = sum(int(float(o.get("oi", 0) or 0)) for o in chain)
        co = sum(int(float(o.get("oi_change", 0) or 0)) for o in chain if o.get("optionType") == "CE")
        po = sum(int(float(o.get("oi_change", 0) or 0)) for o in chain if o.get("optionType") == "PE")
        net_d = co - po
        self.net_delta_oi_history.append(net_d)
        if len(self.net_delta_oi_history) > ROLLING_HISTORY_MAX: self.net_delta_oi_history = self.net_delta_oi_history[-ROLLING_HISTORY_MAX:]
        nd_z = self._hybrid_zscore(net_d, self.net_delta_oi_history[:-1], prior_std=max(total_oi * OI_PRIOR_STD_PCT, 100))
        curr_vol = sum(int(float(o.get("volume", 0) or 0)) for o in chain)
        self.volume_history.append(curr_vol)
        if len(self.volume_history) > ROLLING_HISTORY_MAX: self.volume_history = self.volume_history[-ROLLING_HISTORY_MAX:]
        rvol = curr_vol / max(float(np.mean(self.volume_history[:-1]) if len(self.volume_history) >= 2 else curr_vol), 1)
        return {"pcr_zscore": round(pcr_z, 4), "hhi_zscore": round(hhi_z, 4), "net_delta_oi_zscore": round(nd_z, 4), "rvol": round(rvol, 4)}

    def _load_rolling_state(self, state: dict | None):
        if not state: return
        self.pcr_change_history = state.get("pcr_changes", [])
        self.hhi_history = state.get("hhi_values", [])
        self.net_delta_oi_history = state.get("net_delta_ois", [])
        self.volume_history = state.get("volumes", [])

    def _save_rolling_state(self) -> dict:
        return {"pcr_changes": self.pcr_change_history[-ROLLING_HISTORY_MAX:], "hhi_values": self.hhi_history[-ROLLING_HISTORY_MAX:], "net_delta_ois": self.net_delta_oi_history[-ROLLING_HISTORY_MAX:], "volumes": self.volume_history[-ROLLING_HISTORY_MAX:]}

    def compute_all_eife(self, *, symbol: str, chain: list[dict], spot: float, gex_data: dict, flow_data: dict, microstructure: dict, regime: str | None, atr_5m: float = 50.0) -> dict:
        self.symbol = symbol
        zs = self._update_rolling_stats(flow_data, gex_data, chain)
        pillar1 = self._vote_price_plus_oi(flow_data, gex_data.get("max_pain", {}), spot, flow_data.get("aggression", 0.5), regime)
        pillar2 = self._vote_pcr_trend(flow_data.get("pcr_change"), zs["pcr_zscore"], regime)
        pillar3 = self._vote_wall_structure(flow_data.get("walls", {}), spot, regime)
        pillar_votes = [pillar1, pillar2, pillar3]
        dte = gex_data.get("days_to_expiry", 999)
        mod1 = self._modifier_max_pain(gex_data.get("max_pain", {}), dte)
        mod2 = self._modifier_pin_strike(gex_data.get("pin_strike", {}), spot, dte)
        ifs = self._compute_ifs(pillar_votes, [mod1, mod2])
        _net_sign = 1 if ifs["net_strength"] > 0 else (-1 if ifs["net_strength"] < 0 else 0)
        confidence = self._calc_confidence(
            pillar_votes, [mod1, mod2], zs["rvol"], zs.get("hhi_zscore"),
            net_delta_oi_zscore=zs.get("net_delta_oi_zscore"), net_direction_sign=_net_sign,
        )
        context = self._build_context(gex_data, regime or "UNKNOWN", flow_data.get("price_direction", {}))
        exp = self._build_explainability(ifs, confidence, pillar_votes, [mod1, mod2], context)
        result = {"ifs": ifs["ifs"], "raw_ifs": ifs["raw_ifs"], "net_strength": ifs["net_strength"], "active_pillars": ifs["active_pillars"], "signal": ifs["signal"], "confidence": confidence["confidence"], "agreement": confidence["agreement"], "evidence": confidence["evidence"], "pillar_votes": {"price_plus_oi": pillar1, "pcr_trend": pillar2, "wall_structure": pillar3}, "active_modifiers": {"max_pain": mod1, "pin_strike": mod2}, "context": context, "explainability": exp, "gex_profile": gex_data.get("gex_profile", []), "micro_atm": flow_data.get("micro_atm", []), "rolling_stats": {"pcr_zscore": zs["pcr_zscore"], "hhi_zscore": zs["hhi_zscore"], "net_delta_oi_zscore": zs["net_delta_oi_zscore"], "rvol": zs["rvol"]}, "computed_at": datetime.now(pytz.timezone("Asia/Kolkata")).isoformat(), "symbol": symbol}
        if self.db:
            try:
                self.db.save_eife_snapshot(symbol, result)
                self.db.save_eife_rolling_state(symbol, self._save_rolling_state())
            except Exception as e:
                import logging; logging.getLogger("eife").warning(f"DB persist: {e}")
        return result
