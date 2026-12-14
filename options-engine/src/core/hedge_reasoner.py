"""
Hedge Reasoner - Generates user-friendly explanations for hedge recommendations.

This module creates human-readable explanations that help users understand:
- WHY a specific hedge strike was chosen
- WHAT the protection level means in ₹ terms
- RISK/REWARD scenarios with concrete numbers
- RECOMMENDATION with confidence level

Used by position_manager to generate hedge reasoning text stored in database
and displayed on UI.
"""

import logging

logger = logging.getLogger(__name__)


class HedgeReasoner:
    """Generates explanations for hedge recommendations."""

    def generate_reasoning(
        self,
        current_price: float,
        entry_price: float,
        strike: int,
        hedge_strike: int,
        hedge_price: float,
        option_type: str,
        locked_profit: float,
        max_additional: float,
        spread_breakeven: int,
        protection_level: float = 100,
    ) -> str:
        """
        Generate structured reasoning explanation for hedge.

        Args:
            current_price: Current option price
            entry_price: Original entry price
            strike: Original strike price
            hedge_strike: Recommended hedge strike
            hedge_price: Price of hedge option
            option_type: 'PE' or 'CE'
            locked_profit: Profit that will be locked in ₹
            max_additional: Maximum additional gain possible ₹
            spread_breakeven: Index level where spread stops losing
            protection_level: Percentage of profit being protected (0-100)

        Returns:
            Formatted explanation string with reasoning
        """

        # Calculate metrics
        current_pnl = current_price - entry_price
        strike_diff = abs(strike - hedge_strike)
        cost_of_hedge = current_price - hedge_price

        # Build explanation sections
        sections = []

        # 1. Current Position Status
        pnl_description = (
            f"+₹{current_pnl:.1f} per lot"
            if current_pnl > 0
            else f"-₹{abs(current_pnl):.1f} per lot"
        )
        profit_pct = ((current_price - entry_price) / entry_price * 100) if entry_price > 0 else 0
        sections.append(
            f"📊 Current Position: Your {strike} {option_type} is trading at ₹{current_price:.1f} "
            f"(entry: ₹{entry_price:.1f}). Unrealized P&L: {pnl_description} ({profit_pct:+.1f}%)"
        )

        # 2. Strike Selection Rationale
        direction = "lower" if option_type == "PE" else "higher"
        sections.append(
            f"🎯 Hedge Strike Selection: Selling {hedge_strike} {option_type} "
            f"({strike_diff} points {direction}) creates a protective spread. "
            f"This strike is selected to balance protection cost vs locked profit."
        )

        # 3. What Happens When You Hedge
        sections.append(
            f"🛡️ Protection Mechanism: You will SELL {hedge_strike} {option_type} @ ₹{hedge_price:.1f}. "
            f"This converts your single long position into a vertical spread, "
            f"capping both your risk and reward."
        )

        # 4. Locked Profit Explanation
        protection_pct_desc = f"{protection_level:.0f}%" if protection_level < 100 else "100%"
        sections.append(
            f"💰 Locked Profit: ₹{int(locked_profit)} is guaranteed ({protection_pct_desc} of current gains). "
            f"Even if index reverses completely, you keep this profit because the spread "
            f"limits maximum loss to the width minus net credit."
        )

        # 5. Risk Boundary
        if option_type == "PE":
            risk_explanation = (
                f"🔒 Risk Boundary: If NIFTY falls below {spread_breakeven}, your spread stops widening. "
                f"Maximum loss is capped at this level (₹{int(locked_profit)} profit is protected)."
            )
        else:
            risk_explanation = (
                f"🔒 Risk Boundary: If NIFTY rises above {spread_breakeven}, your spread stops widening. "
                f"Maximum loss is capped at this level (₹{int(locked_profit)} profit is protected)."
            )
        sections.append(risk_explanation)

        # 6. Additional Profit Potential
        if max_additional > 0:
            sections.append(
                f"📈 Upside Remaining: You can still gain up to ₹{int(max_additional)} more "
                f"if index moves favorably (spread can still widen by {strike_diff} points max)."
            )
        else:
            sections.append(
                f"⚠️ Limited Upside: Maximum additional gain is ₹{int(max_additional)} "
                f"(hedge cost exceeds remaining spread potential)."
            )

        # 7. Cost-Benefit Analysis
        if cost_of_hedge > 0:
            roi = locked_profit / cost_of_hedge if cost_of_hedge > 0 else 0
            sections.append(
                f"💵 Cost-Benefit: Net credit received = ₹{cost_of_hedge:.1f}/contract. "
                f"You're paying ₹{cost_of_hedge:.1f} to protect ₹{int(locked_profit)} profit "
                f"(Protection ROI: {roi:.1f}x if market reverses)."
            )
        else:
            sections.append(
                f"💵 Cost-Benefit: Net credit = ₹{abs(cost_of_hedge):.1f}/contract. "
                f"You receive money for taking on capped risk (hedge pays for itself)."
            )

        # 8. Recommendation with Confidence
        recommendation = self._generate_recommendation(
            locked_profit=locked_profit,
            max_additional=max_additional,
            cost_of_hedge=cost_of_hedge,
            profit_pct=profit_pct,
        )
        sections.append(recommendation)

        # Join all sections
        return "\n\n".join(sections)

    def _generate_recommendation(
        self, locked_profit: float, max_additional: float, cost_of_hedge: float, profit_pct: float
    ) -> str:
        """
        Generate actionable recommendation based on hedge metrics.

        Returns:
            Recommendation string with emoji indicator
        """

        # Decision logic
        if locked_profit > 3000 and max_additional > locked_profit * 0.3:
            # Strong case: significant profit to lock + good upside remaining
            return (
                f"✅ STRONG RECOMMENDATION: Execute this hedge. "
                f"You have substantial profit (₹{int(locked_profit)}) to protect, "
                f"and still retain meaningful upside potential (₹{int(max_additional)}). "
                f"This is an ideal risk/reward scenario for capital preservation."
            )

        elif locked_profit > 1500 and max_additional > 0:
            # Moderate case: decent profit with some upside
            return (
                f"👍 RECOMMENDED: Consider executing this hedge. "
                f"You have meaningful profit (₹{int(locked_profit)}) at risk, "
                f"and the hedge allows continued participation (₹{int(max_additional)} upside). "
                f"Suitable if you prefer protecting gains over maximizing returns."
            )

        elif locked_profit > 0 and max_additional <= 0:
            # Weak case: locks profit but kills upside
            return (
                f"⚠️ CONDITIONAL: This hedge locks ₹{int(locked_profit)} but eliminates upside. "
                f"Only execute if capital preservation is your priority and you expect reversal. "
                f"If you're bullish, consider waiting for better hedge opportunity."
            )

        elif locked_profit < 1000:
            # Poor case: not enough profit to justify hedge
            return (
                f"❌ NOT RECOMMENDED: Current profit (₹{int(locked_profit)}) may not justify hedge cost. "
                f"Consider letting position run further before hedging, or use stop-loss instead. "
                f"Hedge is more efficient when you have larger unrealized gains."
            )

        else:
            # Default case
            return (
                f"ℹ️ REVIEW CAREFULLY: Locked profit is ₹{int(locked_profit)}, "
                f"remaining upside is ₹{int(max_additional)}. "
                f"Evaluate based on your risk tolerance and market outlook."
            )

    def generate_short_summary(
        self, locked_profit: float, max_additional: float, spread_breakeven: int, option_type: str
    ) -> str:
        """
        Generate concise 1-line summary for UI badge/notification.

        Args:
            locked_profit: Guaranteed profit in ₹
            max_additional: Maximum additional gain in ₹
            spread_breakeven: Index level for risk boundary
            option_type: 'PE' or 'CE'

        Returns:
            Short summary string
        """
        direction = "below" if option_type == "PE" else "above"
        return (
            f"Lock ₹{int(locked_profit)} profit | "
            f"₹{int(max_additional)} upside | "
            f"Risk capped {direction} {spread_breakeven}"
        )

    def generate_execution_steps(
        self, strike: int, hedge_strike: int, hedge_price: float, option_type: str
    ) -> dict[str, list]:
        """
        Generate step-by-step execution instructions for user.

        Returns:
            Dict with 'steps', 'warnings', 'benefits' lists
        """

        return {
            "steps": [
                "Step 1: Review the hedge recommendation and reasoning above",
                f"Step 2: Confirm you want to SELL {hedge_strike} {option_type} @ ₹{hedge_price:.2f}",
                "Step 3: Click 'Execute Hedge' button below to confirm",
                f"Step 4: Your position converts to {strike}-{hedge_strike} {option_type} spread automatically",
                "Step 5: Monitor the spread - profit is now locked regardless of market direction",
            ],
            "warnings": [
                "⚠️ Once executed, this hedge cannot be reversed (you've sold the hedge leg)",
                "⚠️ Your maximum profit is now capped at the spread width",
                "⚠️ Execute only if you're confident about protecting current gains",
            ],
            "benefits": [
                "✅ Protects against sudden market reversals (profit locked)",
                "✅ Reduces position risk dramatically (defined max loss)",
                "✅ Allows you to sleep peacefully (no anxiety about losing gains)",
                "✅ Professional risk management (institutional-grade protection)",
            ],
        }


# Singleton instance for reuse
_reasoner_instance = None


def get_hedge_reasoner() -> HedgeReasoner:
    """Get singleton instance of HedgeReasoner."""
    global _reasoner_instance
    if _reasoner_instance is None:
        _reasoner_instance = HedgeReasoner()
    return _reasoner_instance
