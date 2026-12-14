"""
Entry Optimizer - Combines Expected Move + Volatility Bands + Weighted PCR.

Purpose: Generate optimal entry recommendations by analyzing:
1. Expected Move (directional target + probability)
2. Volatility Bands (intraday price range + zones)
3. Weighted PCR (institutional sentiment)

Output: Entry signal with timing, stop-loss, target, and R/R ratio.
"""

import logging

logger = logging.getLogger(__name__)


class EntryOptimizer:
    """
    Combines multiple entry signals into a unified recommendation.
    """

    def __init__(self):
        """Initialize entry optimizer."""
        self.min_reward_risk_ratio = 1.2  # Minimum 1.2:1 R/R required
        self.oversold_threshold = 0.25  # Lower 25% of bands = oversold
        self.overbought_threshold = 0.75  # Upper 75% of bands = overbought
        self.pcr_bullish_threshold = 0.6  # PCR < 0.6 = bullish bias
        self.pcr_bearish_threshold = 1.4  # PCR > 1.4 = bearish bias

    def generate_entry_recommendation(
        self,
        expected_move: dict,
        volatility_bands: dict,
        weighted_pcr: dict | None = None,
        signal_type: str = "BUY_CE",
    ) -> dict:
        """
        Generate optimal entry recommendation.

        Args:
            expected_move: {
                'nifty_entry': float,
                'nifty_target': float,
                'premium_entry': float,
                'premium_target': float,
                'probability_pct': int,
                'expected_gain_pct': float
            }
            volatility_bands: {
                'upper': float,
                'lower': float,
                'current': float,
                'vwap': float,
                'squeeze_detected': bool
            }
            weighted_pcr: {
                'weighted_pcr': float,
                'raw_pcr': float,
                'skew_direction': str,
                'pcr_interpretation': str
            }
            signal_type: 'BUY_CE', 'BUY_PE', 'THETA_CE', 'THETA_PE'

        Returns:
            {
                'entry_recommendation': 'ENTER_NOW' | 'WAIT_FOR_PULLBACK' | 'WAIT_FOR_BOUNCE' | 'SKIP',
                'optimal_entry': float,              # Suggested entry price
                'stop_loss': float,                  # Calculated SL
                'target': float,                     # Expected target
                'risk_reward_ratio': float,          # R/R
                'confidence_score': float,           # 0-100
                'reasoning': [str],                  # List of reasons
                'band_position': str,                # 'LOWER' | 'MIDDLE' | 'UPPER'
                'pcr_alignment': str,                # 'STRONG' | 'NEUTRAL' | 'WEAK'
                'volatility_state': str,             # 'SQUEEZE' | 'EXPANDING'
            }
        """

        recommendation = {
            "entry_recommendation": "WAIT_FOR_PULLBACK",
            "optimal_entry": expected_move.get("nifty_entry", 0),
            "stop_loss": 0,
            "target": expected_move.get("nifty_target", 0),
            "risk_reward_ratio": 0,
            "confidence_score": 0,
            "reasoning": [],
            "band_position": "UNKNOWN",
            "pcr_alignment": "NEUTRAL",
            "volatility_state": "NORMAL",
        }

        try:
            # Step 1: Determine band position
            band_position = self._calculate_band_position(volatility_bands)
            recommendation["band_position"] = band_position

            # Step 2: Calculate stop loss based on bands
            stop_loss = expected_move.get("premium_sl", 0) or self._calculate_stop_loss(signal_type, volatility_bands, expected_move)
            recommendation["stop_loss"] = stop_loss

            # Step 3: Calculate R/R ratio
            target = expected_move.get("nifty_target", 0)
            entry = recommendation["optimal_entry"]
            risk = abs(entry - stop_loss)
            reward = abs(target - entry)

            if risk > 0:
                r_r_ratio = reward / risk
                recommendation["risk_reward_ratio"] = r_r_ratio
            else:
                recommendation["reasoning"].append("Risk calculation failed")
                return recommendation

            # Step 4: Evaluate PCR alignment
            pcr_alignment, pcr_confidence = self._evaluate_pcr_alignment(weighted_pcr, signal_type)
            recommendation["pcr_alignment"] = pcr_alignment

            # Step 5: Check volatility state
            volatility_state = (
                "SQUEEZE" if volatility_bands.get("squeeze_detected", False) else "EXPANDING"
            )
            recommendation["volatility_state"] = volatility_state

            # Step 6: Generate entry recommendation
            entry_rec, confidence, reasons = self._generate_entry_decision(
                signal_type,
                band_position,
                r_r_ratio,
                expected_move,
                volatility_bands,
                pcr_alignment,
                volatility_state,
            )

            recommendation["entry_recommendation"] = entry_rec
            recommendation["confidence_score"] = confidence
            recommendation["reasoning"] = reasons

            logger.debug(f"Entry recommendation: {entry_rec} (confidence: {confidence}%)")

        except Exception as e:
            logger.error(f"Error generating entry recommendation: {e}")
            recommendation["reasoning"].append(f"Error: {str(e)}")

        return recommendation

    def _calculate_band_position(self, volatility_bands: dict) -> str:
        """
        Determine where price is relative to bands.

        Returns: 'LOWER' (0-33%), 'MIDDLE' (33-67%), 'UPPER' (67-100%)
        """
        upper = volatility_bands.get("upper", 0)
        lower = volatility_bands.get("lower", 0)
        current = volatility_bands.get("current", 0)

        if upper == lower:
            return "UNKNOWN"

        band_width = upper - lower
        position_in_band = (current - lower) / band_width

        if position_in_band < 0.33:
            return "LOWER"
        elif position_in_band > 0.67:
            return "UPPER"
        else:
            return "MIDDLE"

    def _calculate_stop_loss(
        self, signal_type: str, volatility_bands: dict, expected_move: dict
    ) -> float:
        """
        Calculate stop loss using volatility bands.

        BUY signals: SL at lower band (mean reversion bounce)
        SELL signals: SL at upper band (mean reversion pullback)
        """
        lower = volatility_bands.get("lower", 0)
        upper = volatility_bands.get("upper", 0)
        current = volatility_bands.get("current", 0)

        if signal_type in ["BUY_CE", "BUY_PE"]:
            # BUY: Stop loss below current price, ideally at lower band
            sl = lower * 0.98  # Slightly below lower band for safety
            return max(sl, current * 0.95)  # But never more than 5% below entry

        elif signal_type in ["THETA_CE", "THETA_PE"]:
            # SELL: Stop loss above current price, ideally at upper band
            sl = upper * 1.02  # Slightly above upper band for safety
            return min(sl, current * 1.05)  # But never more than 5% above entry

        return current * 0.97  # Default: 3% below entry

    def _evaluate_pcr_alignment(
        self, weighted_pcr: dict | None, signal_type: str
    ) -> tuple[str, float]:
        """
        Evaluate if PCR aligns with signal direction.

        Returns: (alignment_string, confidence_adjustment)
        """
        if not weighted_pcr:
            return "NEUTRAL", 0.0

        pcr_value = weighted_pcr.get("weighted_pcr", 1.0)
        skew = weighted_pcr.get("skew_direction", "NEUTRAL")

        # BUY signals expect LOW PCR (bullish)
        if signal_type in ["BUY_CE", "BUY_PE"]:
            if pcr_value < self.pcr_bullish_threshold and skew == "BULLISH":
                return "STRONG", 15.0  # +15% confidence
            elif pcr_value < self.pcr_bullish_threshold:
                return "NEUTRAL", 5.0  # +5% confidence
            elif pcr_value > self.pcr_bearish_threshold:
                return "WEAK", -15.0  # -15% confidence (fading)
            else:
                return "NEUTRAL", 0.0

        # SELL signals expect HIGH PCR (bearish)
        elif signal_type in ["THETA_CE", "THETA_PE"]:
            if pcr_value > self.pcr_bearish_threshold and skew == "BEARISH":
                return "STRONG", 15.0
            elif pcr_value > self.pcr_bearish_threshold:
                return "NEUTRAL", 5.0
            elif pcr_value < self.pcr_bullish_threshold:
                return "WEAK", -15.0
            else:
                return "NEUTRAL", 0.0

        return "NEUTRAL", 0.0

    def _generate_entry_decision(
        self,
        signal_type: str,
        band_position: str,
        r_r_ratio: float,
        expected_move: dict,
        volatility_bands: dict,
        pcr_alignment: str,
        volatility_state: str,
    ) -> tuple[str, float, list]:
        """
        Generate entry decision with reasoning.

        Returns: (recommendation, confidence_score, reasoning_list)
        """
        reasons = []
        confidence = 50.0  # Base confidence

        # R/R filter: Must be > 1.2:1
        if r_r_ratio < self.min_reward_risk_ratio:
            return (
                "SKIP",
                confidence,
                [
                    f"Risk/Reward insufficient: {r_r_ratio:.2f}:1 (need >{self.min_reward_risk_ratio}:1)"
                ],
            )
        else:
            confidence += 10.0
            reasons.append(f"Good R/R: {r_r_ratio:.2f}:1")

        # Probability filter
        probability = expected_move.get("probability_pct", 50)
        if probability < 55:
            confidence -= 10.0
            reasons.append(f"Low probability: {probability}%")
        else:
            confidence += 5.0
            reasons.append(f"Decent probability: {probability}%")

        # Band position logic
        if signal_type in ["BUY_CE", "BUY_PE"]:
            if band_position == "LOWER":
                return (
                    "ENTER_NOW",
                    confidence + 15.0,
                    [
                        "Price at lower band (oversold)",
                        "Optimal mean reversion entry",
                        f"R/R: {r_r_ratio:.2f}:1",
                    ],
                )
            elif band_position == "MIDDLE":
                return (
                    "ENTER_NOW",
                    confidence + 5.0,
                    ["Price in middle zone", f"Momentum entry, R/R: {r_r_ratio:.2f}:1"],
                )
            else:  # UPPER
                return (
                    "WAIT_FOR_PULLBACK",
                    confidence - 15.0,
                    [
                        "Price at upper band (overbought)",
                        "Wait for pullback to middle zone",
                        f"Target R/R: {r_r_ratio:.2f}:1",
                    ],
                )

        elif signal_type in ["THETA_CE", "THETA_PE"]:
            if band_position == "UPPER":
                return (
                    "ENTER_NOW",
                    confidence + 15.0,
                    [
                        "Price at upper band (overbought)",
                        "Optimal mean reversion SHORT entry",
                        f"R/R: {r_r_ratio:.2f}:1",
                    ],
                )
            elif band_position == "MIDDLE":
                return (
                    "ENTER_NOW",
                    confidence + 5.0,
                    ["Price in middle zone", f"Momentum SHORT, R/R: {r_r_ratio:.2f}:1"],
                )
            else:  # LOWER
                return (
                    "WAIT_FOR_BOUNCE",
                    confidence - 15.0,
                    [
                        "Price at lower band (oversold)",
                        "Wait for bounce to middle zone",
                        f"Target R/R: {r_r_ratio:.2f}:1",
                    ],
                )

        return "HOLD", confidence, ["Signal type not recognized"]
