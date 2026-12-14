"""
Next Day Market Bias Predictor
================================
Generates a probabilistic forecast for the following trading session using
institutional positioning data from StockEdge.

Factors (max 100% probability):
  1. FII Futures ₹cr CHANGE (35 pts) — primary signal, fresh positions = intent
  2. VIX Direction (20 pts)          — fear trajectory
  3. OI Wall Migration (15 pts)      — support/resistance shifting
  4. FII Cash 3-Day Momentum (15 pts)— sustained buying/selling streak
  5. Retail Crowding / Fade (10 pts) — contrarian edge when retail is extreme
  6. FII Stock Futures (5 pts)       — broad market health check

Score adjustment in signal generator:
  Prediction CONFIRMS signal direction → +5 pts
  Prediction CONFLICTS signal direction → -5 pts
  Prediction NEUTRAL                    → 0 pts (raise bar to score >75)
"""

from datetime import datetime

try:
    from ..utils.logger import setup_logger
except ImportError:
    import logging

    def setup_logger(name):
        return logging.getLogger(name)


logger = setup_logger("next_day_predictor")

# ── Thresholds (calibrated on NIFTY historical data) ──────────────────────────
FII_FUT_STRONG_CR = 500  # ₹cr fresh position = strong signal
FII_FUT_MODERATE_CR = 200  # ₹cr fresh position = moderate signal
FII_CASH_TREND_CR = 300  # ₹cr per day threshold for "meaningful" selling
RETAIL_CROWDING_M = 2.0  # Million net contracts = overcrowded
VIX_SURGE_PCT = 0.08  # 8% VIX move = significant fear change
WALL_SHIFT_PTS = 100  # Nifty points OI wall movement = significant


class NextDayPredictor:
    """
    Generates a next-day directional forecast and key level prediction.

    Call predict() after end-of-day data (StockEdge updates ~4:30 PM).
    Store the result in cache; reuse until next EOD refresh.
    """

    def predict(
        self,
        snapshot: dict,
        oi_data: dict,
        vix_today: float,
        vix_yesterday: float = 0.0,
        prev_snapshot: dict | None = None,  # Yesterday's snapshot for delta calc
    ) -> dict:
        """
        Produce a next-day prediction dictionary.

        Returns:
            {
              direction, probability, confidence,
              support, resistance, expected_range,
              reasoning, trade_implications,
              prediction_for, computed_at
            }
        """
        probability = 0
        bearish_pts = 0
        bullish_pts = 0
        reasoning = []
        alerts = []

        # ── Factor 1: FII Futures ₹cr CHANGE (35 pts) ─────────────────────────
        fut_cr_today = float((snapshot or {}).get("fii_index_futures_cr", 0))
        fut_cr_yest = float((prev_snapshot or {}).get("fii_index_futures_cr", 0))
        fut_change = fut_cr_today - fut_cr_yest

        if fut_change < -FII_FUT_STRONG_CR:
            bearish_pts += 35
            reasoning.append(
                f"FII added Rs{abs(fut_change):.0f}cr fresh shorts today (STRONG bearish)"
            )
        elif fut_change < -FII_FUT_MODERATE_CR:
            bearish_pts += 20
            reasoning.append(f"FII added Rs{abs(fut_change):.0f}cr moderate new shorts")
        elif fut_change > FII_FUT_STRONG_CR:
            bullish_pts += 35
            reasoning.append(f"FII added Rs{fut_change:.0f}cr fresh longs today (STRONG bullish)")
        elif fut_change > FII_FUT_MODERATE_CR:
            bullish_pts += 20
            reasoning.append(f"FII added Rs{fut_change:.0f}cr moderate new longs")
        else:
            # Use absolute position when no prev data
            if fut_cr_today < -FII_FUT_STRONG_CR:
                bearish_pts += 20
                reasoning.append(f"FII net short Rs{abs(fut_cr_today):.0f}cr (no prior day delta)")
            elif fut_cr_today > FII_FUT_STRONG_CR:
                bullish_pts += 20
                reasoning.append(f"FII net long Rs{fut_cr_today:.0f}cr (no prior day delta)")

        # ── Factor 2: VIX Direction (20 pts) ──────────────────────────────────
        if vix_yesterday > 0:
            vix_change_pct = (vix_today - vix_yesterday) / vix_yesterday
        else:
            vix_change_pct = 0.0

        if vix_change_pct >= VIX_SURGE_PCT:
            bearish_pts += 20
            reasoning.append(f"VIX up {vix_change_pct * 100:.1f}% — fear rising, bearish")
        elif vix_change_pct >= 0.04:
            bearish_pts += 10
            reasoning.append(f"VIX up {vix_change_pct * 100:.1f}% — mild fear increase")
        elif vix_change_pct <= -VIX_SURGE_PCT:
            bullish_pts += 20
            reasoning.append(f"VIX down {abs(vix_change_pct) * 100:.1f}% — fear easing, bullish")
        elif vix_change_pct <= -0.04:
            bullish_pts += 10
            reasoning.append(f"VIX down {abs(vix_change_pct) * 100:.1f}% — mild fear ease")

        # ── Factor 3: OI Wall Migration (15 pts) ──────────────────────────────
        put_wall = oi_data.get("put_wall", 0)
        call_wall = oi_data.get("call_wall", 0)

        if put_wall > 0 and call_wall > 0:
            if put_wall > call_wall * 0.98:  # Put wall close to call wall = congested = bearish
                bearish_pts += 8
                reasoning.append(
                    f"OI walls compressed (Put: {put_wall} / Call: {call_wall}) — volatility / breakout risk"
                )
            elif call_wall - put_wall > 200:
                bullish_pts += 8
                reasoning.append(
                    f"OI range {put_wall}-{call_wall} — supports bullish drift toward {call_wall}"
                )

        # ── Factor 4: FII Cash 3-Day Momentum (15 pts) ────────────────────────
        history = (snapshot or {}).get("cash_history", [])
        if len(history) >= 3:
            last3_fii = [float(h.get("fii_net", 0)) for h in history[:3]]
            all_selling = all(x < -FII_CASH_TREND_CR for x in last3_fii)
            all_buying = all(x > FII_CASH_TREND_CR for x in last3_fii)
            total_3d = sum(last3_fii)

            if all_selling:
                bearish_pts += 15
                reasoning.append(
                    f"3-day FII selling streak: Rs{total_3d:.0f}cr total — persistent outflow"
                )
            elif all_buying:
                bullish_pts += 15
                reasoning.append(
                    f"3-day FII buying streak: Rs{total_3d:.0f}cr total — sustained inflow"
                )
            elif total_3d < -2000:
                bearish_pts += 8
                reasoning.append(f"FII net sold Rs{abs(total_3d):.0f}cr over 3 days (trending)")
            elif total_3d > 2000:
                bullish_pts += 8
                reasoning.append(f"FII net bought Rs{total_3d:.0f}cr over 3 days (trending)")

        # ── Factor 5: Retail Crowding (10 pts contrarian) ─────────────────────
        client_oi = (snapshot or {}).get("options_oi", {}).get("client", {})
        cl_call_net = float(client_oi.get("call_long", 0)) - float(client_oi.get("call_short", 0))
        cl_put_net = float(client_oi.get("put_long", 0)) - float(client_oi.get("put_short", 0))

        if cl_call_net > RETAIL_CROWDING_M * 1e6:
            bearish_pts += 10
            reasoning.append(
                f"Retail massively long calls ({cl_call_net / 1e6:.1f}M) — CONTRARIAN BEARISH signal"
            )
            alerts.append("Retail overcrowded on calls — classic top warning")
        elif cl_put_net > RETAIL_CROWDING_M * 1e6:
            bullish_pts += 10
            reasoning.append(
                f"Retail massively long puts ({cl_put_net / 1e6:.1f}M) — CONTRARIAN BULLISH signal"
            )
            alerts.append("Retail overcrowded on puts — classic bottom warning")

        # ── Factor 6: FII Stock Futures (5 pts) ───────────────────────────────
        stock_fut_cr = float((snapshot or {}).get("fii_stock_futures_cr", 0))
        if stock_fut_cr < -500:
            bearish_pts += 5
            reasoning.append(
                f"FII net short stock futures Rs{abs(stock_fut_cr):.0f}cr — broad market weakness"
            )
        elif stock_fut_cr > 500:
            bullish_pts += 5
            reasoning.append(
                f"FII net long stock futures Rs{stock_fut_cr:.0f}cr — broad market strength"
            )

        # ── Final Classification ───────────────────────────────────────────────
        total_neutral_threshold = 25  # Score below this on both sides = neutral
        if bearish_pts > bullish_pts + total_neutral_threshold:
            direction = "BEARISH"
            probability = min(95, bearish_pts)
        elif bullish_pts > bearish_pts + total_neutral_threshold:
            direction = "BULLISH"
            probability = min(95, bullish_pts)
        else:
            direction = "NEUTRAL"
            probability = min(50, max(bearish_pts, bullish_pts))

        if probability >= 70:
            confidence = "HIGH"
        elif probability >= 50:
            confidence = "MODERATE"
        else:
            confidence = "LOW"
            direction = "NEUTRAL"

        # ── Key Levels & Expected Move ────────────────────────────────────────
        vix_range = vix_today * 50  # Daily expected move in Nifty points
        nifty_ref = float((snapshot or {}).get("nifty_close", 23000))
        support = put_wall if put_wall > 0 else round(nifty_ref - vix_range)
        resistance = call_wall if call_wall > 0 else round(nifty_ref + vix_range)

        # Expected close (gravity towards nearest wall depending on trend)
        if direction == "BEARISH" and support > 0:
            expected_close = f"~{support + 50} (based on Put Wall gravity)"
        elif direction == "BULLISH" and resistance > 0:
            expected_close = f"~{resistance - 50} (based on Call Wall gravity)"
        else:
            expected_close = f"~{round(nifty_ref)}"

        # ── Trade Implications & Strike Recs ──────────────────────────────────
        trade_impl = []
        strike_recs = []

        if direction == "BEARISH" and probability >= 60:
            trade_impl = [
                "Structural validity window: First half (9:30-12:00)",
                "Favour BUY_PE signals tomorrow",
                "Boost bearish setups +5 score pts",
                "Avoid BUY_CE unless score >85",
            ]
            strike_recs = [
                f"If BUY_PE: Target {support + 100} PE",
                f"Farm/Defense: Sell {resistance} CE",
            ]
        elif direction == "BULLISH" and probability >= 60:
            trade_impl = [
                "Structural validity window: First half (9:30-12:00)",
                "Favour BUY_CE signals tomorrow",
                "Boost bullish setups +5 score pts",
                "Avoid BUY_PE unless score >85",
            ]
            strike_recs = [
                f"If BUY_CE: Target {resistance - 100} CE",
                f"Farm/Defense: Sell {support} PE",
            ]
        else:
            trade_impl = [
                "Structural validity window: First half (9:30-12:00)",
                "Market direction uncertain — raise structural coherence threshold to >80",
                "Prefer theta farming over directional",
                "Avoid marginal setups",
            ]
            strike_recs = [f"Optimal theta decay profile: {support} PE / {resistance} CE strangle"]

        import datetime as dt

        tomorrow = (dt.datetime.now() + dt.timedelta(days=1)).strftime("%Y-%m-%d")

        result = {
            "direction": direction,
            "probability": probability,
            "confidence": confidence,
            "support": support,
            "resistance": resistance,
            "expected_range": round(vix_range),
            "expected_close": expected_close,
            "reasoning": reasoning,
            "alerts": alerts,
            "trade_implications": trade_impl,
            "strike_recommendations": strike_recs,
            "prediction_for": tomorrow,
            "computed_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
            # Raw scores for transparency
            "_bearish_pts": bearish_pts,
            "_bullish_pts": bullish_pts,
        }

        logger.info(
            f"Next-Day Prediction: {direction} ({probability}% {confidence}) | "
            f"Bull: {bullish_pts} / Bear: {bearish_pts} | "
            f"Levels: {support} - {resistance}"
        )
        return result

    def get_score_adjustment(self, prediction: dict, signal_direction: str) -> int:
        """
        Returns a score adjustment (+5 or -5) for the live signal generator.

        Args:
            prediction: Result from predict()
            signal_direction: 'BUY_CE' or 'BUY_PE'
        Returns:
            int: +5 (confirms), -5 (conflicts), 0 (neutral/no data)
        """
        if not prediction:
            return 0
        pred_dir = prediction.get("direction", "NEUTRAL")
        prob = prediction.get("probability", 0)
        conf = prediction.get("confidence", "LOW")

        if conf == "LOW" or pred_dir == "NEUTRAL":
            return 0

        bullish_sig = signal_direction in ("BUY_CE", "BULLISH")
        bearish_sig = signal_direction in ("BUY_PE", "BEARISH")

        if (pred_dir == "BULLISH" and bullish_sig) or (pred_dir == "BEARISH" and bearish_sig):
            return min(5, int(prob / 15))  # Up to +5 pts proportional to confidence
        elif (pred_dir == "BULLISH" and bearish_sig) or (pred_dir == "BEARISH" and bullish_sig):
            return -5  # Hard penalty for conflict
        return 0
