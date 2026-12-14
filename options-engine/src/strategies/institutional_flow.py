"""
Institutional Flow Scorer V2 — 6th Scoring Pillar
====================================================
Evaluates FII/DII institutional positioning using StockEdge data.

Score Components (Max 30 pts):
  1. FII Index Futures Net (₹cr)     — 10 pts  (PRIMARY directional bias)
  2. FII Options Position (contracts) —  5 pts  (confirms/conflicts futures)
  3. Client (Retail) Fade Logic       —  5 pts  (inverse retail = edge)
  4. Pro Options Alignment            —  3 pts  (follow prop desks)
  5. FII/DII Cash Divergence (₹cr)    —  4 pts  (support/resistance signal)
  6. Intraday Provisional             —  3 pts  (live adjustment, if <2h old)

Usage:
    scorer = InstitutionalFlowScorer()
    result = scorer.score(snapshot, direction="BUY_PE")
"""

from datetime import datetime

from ..utils.logger import setup_logger

logger = setup_logger("institutional_flow")


class InstitutionalFlowScorer:
    """Scores institutional flow alignment for a given trade direction."""

    BULLISH_DIRECTIONS = {"BUY_CE", "BULLISH", "BULL_PUT"}
    BEARISH_DIRECTIONS = {"BUY_PE", "BEARISH", "BEAR_CALL"}

    _BUILDUP_PTS = {
        "LONG_BUILDUP": 8, "SHORT_BUILDUP": 8,
        "SHORT_COVERING": 3, "LONG_UNWINDING": 3,
        "NEUTRAL": 0,
    }

    def score(
        self,
        fii_data: dict,
        direction: str = "NEUTRAL",
        futures_oi_pattern: dict | None = None,
        symbol: str = "NIFTY",
    ) -> dict:
        """
        Compute institutional flow score (0–30) for a given trade direction.

        Args:
            fii_data: Snapshot from StockEdgeFetcher.build_institutional_snapshot()
            direction: One of BUY_CE, BUY_PE, FARM/NEUTRAL

        Returns:
            dict with score (0-30), reasoning list, alerts list, and raw metrics
        """
        if not fii_data:
            return self._empty_result("No institutional data available")

        score = 0
        reasoning = []
        alerts = []
        is_bullish = direction in self.BULLISH_DIRECTIONS
        is_bearish = direction in self.BEARISH_DIRECTIONS

        # ── Component 1: FII Index Futures ₹cr Net (10 pts) ──────────────────
        c1, r1, alerts1, fii_fut_net = self._score_fii_futures_cr(fii_data, is_bullish, is_bearish)
        score += c1
        reasoning.extend(r1)
        alerts.extend(alerts1)

        # ── Component 2: FII Options Bias (5 pts) ────────────────────────────
        c2, r2, alerts2, fii_opt_bias = self._score_fii_options(fii_data, is_bullish, is_bearish)
        score += c2
        reasoning.extend(r2)
        alerts.extend(alerts2)

        # ── Component 3: Retail Fade Logic (5 pts) ───────────────────────────
        c3, r3, alerts3, client_sentiment = self._score_retail_fade(
            fii_data, is_bullish, is_bearish
        )
        score += c3
        reasoning.extend(r3)
        alerts.extend(alerts3)

        # ── Component 4: Pro Alignment (3 pts) ───────────────────────────────
        c4, r4 = self._score_pro_alignment(fii_data, is_bullish, is_bearish)
        score += c4
        reasoning.extend(r4)

        # ── Component 5: FII/DII Cash Divergence (4 pts) ─────────────────────
        c5, r5, alerts5, fii_cash_net, dii_cash_net = self._score_cash_divergence(
            fii_data, is_bullish, is_bearish
        )
        score += c5
        reasoning.extend(r5)
        alerts.extend(alerts5)

        # ── Component 6: Intraday Provisional (3 pts) ────────────────────────
        c6, r6 = self._score_intraday(fii_data, is_bullish, is_bearish)
        score += c6
        reasoning.extend(r6)

        # ── Component 7: Futures OI Buildup Pattern (±8 pts) ─────────────────
        c7, r7, fut_oi_pts, fut_oi_pattern_label = self._score_futures_oi(
            symbol, futures_oi_pattern or {}, is_bullish
        )
        score += c7
        reasoning.extend(r7)

        score = max(0, min(38, score))

        alignment = (
            "STRONG"
            if score >= 28
            else "ALIGNED"
            if score >= 19
            else "NEUTRAL"
            if score >= 10
            else "CONFLICT"
        )

        logger.debug(f"Institutional Flow V2: {score}/38 | {direction} | {alignment}")

        return {
            "score": score,
            "max": 38,
            "reasoning": reasoning,
            "alerts": alerts,
            "flow_alignment": alignment,
            "fii_futures_net_cr": round(fii_fut_net, 2),
            "fii_options_bias": round(fii_opt_bias, 0),
            "fii_net_cash_cr": round(fii_cash_net, 0),
            "dii_net_cash_cr": round(dii_cash_net, 0),
            "client_sentiment": client_sentiment,
            "pro_retail_alignment": alignment,  # Legacy key for UI compat
            "futures_oi_pts": fut_oi_pts,
            "futures_oi_pattern": fut_oi_pattern_label,
        }

    # ─────────────────────────────────────────────────────────────────────
    # Component Scorers
    # ─────────────────────────────────────────────────────────────────────

    def _score_fii_futures_cr(self, d: dict, bullish: bool, bearish: bool):
        """FII Index Futures Net in ₹cr — 10 pts."""
        # V2: uses the ₹cr value directly (more intuitive than % bias)
        fut_cr = float(d.get("fii_index_futures_cr", 0))

        # Fallback to legacy contract-based bias (V1 compatibility)
        if fut_cr == 0:
            ix = d.get("index_futures", {})
            fl, fs = float(ix.get("fii_long", 0)), float(ix.get("fii_short", 0))
            total = max(1.0, fl + fs)
            bias_pct = ((fl - fs) / total) * 100
            # Approximate to ₹cr equivalent (1% bias ~ 300cr heuristic)
            fut_cr = bias_pct * 30

        score = 0
        reasoning = []
        alerts = []

        if bullish:
            if fut_cr > 600:
                score = 10
                reasoning.append(
                    f"FII Futures: Net LONG Rs{fut_cr:.0f}cr — strong institutional bullish"
                )
            elif fut_cr > 300:
                score = 7
                reasoning.append(f"FII Futures: Net LONG Rs{fut_cr:.0f}cr — moderate bullish")
            elif fut_cr > 100:
                score = 4
                reasoning.append(f"FII Futures: Slight LONG Rs{fut_cr:.0f}cr")
            elif fut_cr < 0:
                score = 0
                alerts.append(
                    f"FII Futures SHORT Rs{abs(fut_cr):.0f}cr — conflicts upside convexity structure"
                )

        elif bearish:
            if fut_cr < -600:
                score = 10
                reasoning.append(
                    f"FII Futures: Net SHORT Rs{abs(fut_cr):.0f}cr — strong institutional bearish"
                )
            elif fut_cr < -300:
                score = 7
                reasoning.append(f"FII Futures: Net SHORT Rs{abs(fut_cr):.0f}cr — moderate bearish")
            elif fut_cr < -100:
                score = 4
                reasoning.append(f"FII Futures: Slight SHORT Rs{abs(fut_cr):.0f}cr")
            elif fut_cr > 0:
                score = 0
                alerts.append(
                    f"FII Futures LONG Rs{fut_cr:.0f}cr — conflicts downside convexity structure"
                )

        else:  # FARM/NEUTRAL
            abs_cr = abs(fut_cr)
            score = min(5, int(abs_cr / 200))
            label = "LONG" if fut_cr > 0 else "SHORT"
            reasoning.append(f"FII Futures: {label} Rs{abs_cr:.0f}cr (neutral/farm mode)")

        return score, reasoning, alerts, fut_cr

    def _score_fii_options(self, d: dict, bullish: bool, bearish: bool):
        """FII Options Directional Bias — 5 pts (gross contracts)."""
        oo = d.get("options_oi", {}).get("fii") or d.get("index_options", {})

        # Handle both V2 (options_oi.fii) and V1 (index_options) structures
        if "call_long" in oo:
            call_long = float(oo.get("call_long", 0))
            put_long = float(oo.get("put_long", 0))
        else:
            call_long = float(oo.get("fii_call_long", 0))
            put_long = float(oo.get("fii_put_long", 0))

        bias = call_long - put_long  # positive = call heavy, negative = put heavy
        call_long + put_long or 1
        score = 0
        reasoning = []
        alerts = []

        if bullish:
            if bias > 1_000_000:
                score = 5
                reasoning.append("FII Options: Heavily long CALLS (>1M net) — bullish conviction")
            elif bias > 500_000:
                score = 3
                reasoning.append("FII Options: Moderately long calls")
            elif bias < -1_000_000:
                score = 0
                alerts.append("FII Options: Long PUTS >1M — conflicts with upside convexity")
        elif bearish:
            if bias < -1_000_000:
                score = 5
                reasoning.append("FII Options: Heavily long PUTS (>1M net) — bearish conviction")
            elif bias < -500_000:
                score = 3
                reasoning.append("FII Options: Moderately long puts")
            elif bias > 1_000_000:
                score = 0
                alerts.append("FII Options: Long CALLS >1M — conflicts with downside convexity")
        else:
            score = 1
            reasoning.append(f"FII Options bias {bias:+,.0f} (farm mode neutral)")

        return score, reasoning, alerts, bias

    def _score_retail_fade(self, d: dict, bullish: bool, bearish: bool):
        """Client (Retail) Reverse Logic — 5 pts. Fade retail, gain edge."""
        p = d.get("options_oi", {}).get("client") or d.get("participant", {}).get("client", {})

        client_call_net = float(p.get("call_long", 0)) - float(p.get("call_short", 0))
        client_put_net = float(p.get("put_long", 0)) - float(p.get("put_short", 0))

        score = 0
        reasoning = []
        alerts = []
        sentiment = "NEUTRAL"

        if bullish:
            if client_call_net < 0 and client_put_net > 0:
                score = 5
                sentiment = "BEARISH_RETAIL"
                reasoning.append(
                    "Retail selling calls + buying puts — fade upside convexity crowding"
                )
            elif client_call_net < -500_000:
                score = 3
                sentiment = "BEARISH_RETAIL"
                reasoning.append("Retail net selling calls — fade edge for bulls")
            elif client_call_net > 2_000_000:
                score = 0
                sentiment = "BULLISH_RETAIL"
                alerts.append(
                    f"Retail crowded LONG calls ({client_call_net / 1e6:.1f}M) — crowded trade!"
                )
            else:
                score = 1
                sentiment = "NEUTRAL"
        elif bearish:
            if client_put_net < 0 and client_call_net > 0:
                score = 5
                sentiment = "BULLISH_RETAIL"
                reasoning.append(
                    "Retail selling puts + buying calls — fade downside convexity crowding"
                )
            elif client_put_net < -500_000:
                score = 3
                sentiment = "BULLISH_RETAIL"
                reasoning.append("Retail net selling puts — fade edge for bears")
            elif client_put_net > 2_000_000:
                score = 0
                sentiment = "BEARISH_RETAIL"
                alerts.append(
                    f"Retail crowded LONG puts ({client_put_net / 1e6:.1f}M) — crowded trade!"
                )
            else:
                score = 1
                sentiment = "NEUTRAL"
        else:  # FARM
            pro_p = d.get("options_oi", {}).get("pro") or d.get("participant", {}).get("pro", {})
            pro_net_sell = (
                float(pro_p.get("call_short", 0))
                + float(pro_p.get("put_short", 0))
                - float(pro_p.get("call_long", 0))
                - float(pro_p.get("put_long", 0))
            )
            if pro_net_sell > 0:
                score = 5
                sentiment = "THETA_ALIGNED"
                reasoning.append("Pro net option SELLER — strong FARM/theta alignment")
            else:
                score = 2
                sentiment = "NEUTRAL"
                reasoning.append("Pro not heavily selling options — weak theta confirmation")

        return score, reasoning, alerts, sentiment

    def _score_pro_alignment(self, d: dict, bullish: bool, bearish: bool):
        """Pro Desk Alignment — 3 pts."""
        pro = d.get("options_oi", {}).get("pro") or d.get("participant", {}).get("pro", {})

        pro_call_net = float(pro.get("call_long", 0)) - float(pro.get("call_short", 0))
        pro_put_net = float(pro.get("put_long", 0)) - float(pro.get("put_short", 0))

        score = 0
        reasoning = []

        if bullish and pro_call_net > 0:
            score = 3
            reasoning.append("Pro net long calls — smart money aligned with upside convexity")
        elif bearish and pro_put_net > 0:
            score = 3
            reasoning.append("Pro net long puts — smart money aligned with downside convexity")
        elif (bullish and pro_put_net > 500_000) or (bearish and pro_call_net > 500_000):
            reasoning.append("Pro on opposite side — mild conflict")

        return score, reasoning

    def _score_cash_divergence(self, d: dict, bullish: bool, bearish: bool):
        """FII/DII Cash Flow Divergence — 4 pts."""
        cash = d.get("cash", {})
        # Support both V2 (fii_net/dii_net) and V1 (fii_buy/fii_sell) keys
        fii_net = float(
            cash.get(
                "fii_net",
                cash.get(
                    "fii_net_cr", float(cash.get("fii_buy", 0)) - float(cash.get("fii_sell", 0))
                ),
            )
        )
        dii_net = float(
            cash.get(
                "dii_net",
                cash.get(
                    "dii_net_cr", float(cash.get("dii_buy", 0)) - float(cash.get("dii_sell", 0))
                ),
            )
        )

        score = 0
        reasoning = []
        alerts = []

        fii_selling = fii_net < -500
        fii_buying = fii_net > 500
        dii_buying = dii_net > 500
        dii_selling = dii_net < -500

        if bullish:
            if fii_selling and dii_buying:
                score = 4
                reasoning.append(
                    f"DII buying Rs{dii_net:.0f}cr creates support vs FII selling — classic bounce zone"
                )
            elif fii_buying:
                score = 4
                reasoning.append(f"FII buying Rs{fii_net:.0f}cr — bullish momentum")
            elif fii_selling and dii_selling:
                score = 0
                alerts.append("Both FII and DII selling — broad outflow, avoid upside convexity")
            else:
                score = 1
                reasoning.append(f"FII/DII cash neutral (FII Rs{fii_net:.0f}cr)")
        elif bearish:
            if fii_selling and not dii_buying:
                score = 4
                reasoning.append(
                    f"FII selling Rs{abs(fii_net):.0f}cr, DII not defending — bearish confirmed"
                )
            elif fii_selling and dii_buying:
                score = 1
                alerts.append(
                    f"DII providing Rs{dii_net:.0f}cr support — limits downside (downside convexity caution)"
                )
            elif fii_buying:
                score = 0
                alerts.append(f"FII buying Rs{fii_net:.0f}cr — conflicts with downside convexity")
            else:
                score = 2
                reasoning.append(f"FII/DII mild flow (FII Rs{fii_net:.0f}cr)")
        else:  # FARM
            if abs(fii_net) > 300 or abs(dii_net) > 300:
                score = 3
                reasoning.append(
                    f"Institutional flow detects structural level (FII Rs{fii_net:.0f}cr | DII Rs{dii_net:.0f}cr)"
                )
            else:
                score = 1
                reasoning.append("Weak FII/DII flows — soft score for FARM mode")

        return score, reasoning, alerts, fii_net, dii_net

    def _score_intraday(self, d: dict, bullish: bool, bearish: bool):
        """Intraday CM Provisional — 3 pts (only if data <2h old)."""
        prov = d.get("cm_provisional", {})
        if not prov:
            return 0, []

        intraday_fii = float(prov.get("fii_net", 0))
        ts = prov.get("timestamp")
        if ts and isinstance(ts, datetime):
            age_hrs = (datetime.now() - ts).total_seconds() / 3600
        else:
            age_hrs = float(prov.get("data_age_hours", 999))

        if age_hrs > 2:
            return 0, []  # Stale data — skip

        score = 0
        reasoning = []
        if (intraday_fii < -1000 and bearish) or (intraday_fii > 1000 and bullish):
            score = 3
            reasoning.append(f"Intraday FII Rs{intraday_fii:+.0f}cr confirms direction")
        elif (intraday_fii < -500 and bearish) or (intraday_fii > 500 and bullish):
            score = 1
            reasoning.append(f"Intraday FII Rs{intraday_fii:+.0f}cr mildly confirms")

        return score, reasoning

    def _score_futures_oi(
        self, symbol: str, pattern_cache: dict, is_bullish: bool
    ) -> tuple[int, list, int, str]:
        """Returns ±8 pts when Futures OI buildup pattern aligns or conflicts with signal direction."""
        key     = "banknifty" if "BANKNIFTY" in symbol.upper() else "nifty"
        pattern = (pattern_cache or {}).get(key, "NEUTRAL").upper()
        pts     = self._BUILDUP_PTS.get(pattern, 0)
        aligned = (
            (is_bullish     and pattern in ("LONG_BUILDUP",  "SHORT_COVERING"))
            or (not is_bullish and pattern in ("SHORT_BUILDUP", "LONG_UNWINDING"))
        )
        score    = pts if aligned else -pts
        label    = pattern.replace("_", " ")
        if pts > 0:
            direction_word = "aligned" if aligned else "conflicts"
            reasoning = [f"Futures OI: {label} — {direction_word} ({score:+d} pts)"]
        else:
            reasoning = []
        return score, reasoning, score, pattern  # score is signed: +N=aligned, -N=conflicts

    def _empty_result(self, reason: str) -> dict:
        return {
            "score": 12,
            "max": 38,
            "reasoning": [reason],
            "alerts": [],
            "flow_alignment": "NEUTRAL",
            "fii_futures_net_cr": 0.0,
            "fii_options_bias": 0.0,
            "fii_net_cash_cr": 0.0,
            "dii_net_cash_cr": 0.0,
            "client_sentiment": "UNKNOWN",
            "pro_retail_alignment": "UNAVAILABLE",
            "futures_oi_pts": 0,
            "futures_oi_pattern": "NEUTRAL",
        }
