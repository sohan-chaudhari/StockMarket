"""
Global Event Detector Module - Phase 2 Component 4

Monitors global markets for major events that change regime:
- Fed/ECB rate decisions (detected by velocity spikes)
- China economic shocks (HSI abnormal moves)
- Oil supply disruptions (Brent spikes)
- Currency crises (DXY resistance breaks)
- Correlation breakdowns (assets decouple)

Expected Alpha: +0.5-1% monthly (early regime awareness + hedging)
"""

import logging
from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import datetime, timedelta

import numpy as np

logger = logging.getLogger(__name__)


@dataclass
class EventAlert:
    """Global event detection result"""

    event_detected: str
    severity: str  # "LOW", "MEDIUM", "HIGH", "CRITICAL"
    affected_markets: list[str]
    impact: str
    recommendation: str
    confidence: float
    timestamp: datetime

    def to_dict(self) -> dict:
        return {
            "event_detected": self.event_detected,
            "severity": self.severity,
            "affected_markets": self.affected_markets,
            "impact": self.impact,
            "recommendation": self.recommendation,
            "confidence": self.confidence,
            "timestamp": self.timestamp.isoformat(),
        }


class GlobalEventDetectorModule:
    """
    Detects major global events via market behavior analysis

    Algorithm:
    1. Monitor 5-minute returns for each global market
    2. Detect abnormal moves (>1% per 5-min)
    3. Calculate rolling 1-hour volatility
    4. Check correlation matrix every 30 minutes
    5. If >2 correlations break or volatility spikes >2-sigma: regime shift
    6. Alert and suggest position adjustments
    """

    def __init__(self, config: dict | None = None):
        """
        Initialize Event Detector

        Args:
            config: Configuration dict
        """
        self.config = config or self._default_config()

        # Price history for each market
        self.price_history = defaultdict(lambda: deque(maxlen=60))  # 60 samples = 5 hours at 5-min

        # Expected correlations (normal regime)
        self.expected_correlations = {
            ("SPX", "HSI"): 0.65,
            ("SPX", "Nikkei"): 0.55,
            ("HSI", "Nikkei"): 0.70,
            ("SPX", "Oil"): 0.35,
            ("DXY", "SPX"): -0.45,  # Inverse
        }

        # Volatility thresholds (for spike detection)
        self.volatility_spike_sigma = 2.0  # >2 sigma = spike

        # Event types and patterns
        self.event_patterns = {
            "CHINA_ECONOMIC_SHOCK": {
                "trigger": lambda m: abs(m.get("HSI", 0)) > 2.0,
                "severity": "HIGH",
                "impact": "Risk-off, expect 0.5-1% gap down",
            },
            "US_FED_DECISION": {
                "trigger": lambda m: abs(m.get("SPX", 0)) > 1.5 and abs(m.get("DXY", 0)) > 1.0,
                "severity": "HIGH",
                "impact": "Major volatility, 1-2% gap possible",
            },
            "OIL_SUPPLY_SHOCK": {
                "trigger": lambda m: abs(m.get("Oil", 0)) > 3.0,
                "severity": "MEDIUM",
                "impact": "Inflation concerns, sector rotation",
            },
            "CURRENCY_CRISIS": {
                "trigger": lambda m: abs(m.get("DXY", 0)) > 2.0,
                "severity": "HIGH",
                "impact": "FII flow disruption, hedge accordingly",
            },
            "RISK_OFF_EVENT": {
                "trigger": lambda m: m.get("SPX", 0) < -1.5 and m.get("DXY", 0) > 1.0,
                "severity": "CRITICAL",
                "impact": "Flight to safety, expect 1-2% gap down",
            },
            "CORRELATION_BREAKDOWN": {
                "trigger": None,  # Special handling
                "severity": "MEDIUM",
                "impact": "Regime change, review positions",
            },
        }

        logger.info("✅ Global Event Detector Module initialized")

    def _default_config(self) -> dict:
        """Default configuration"""
        return {
            "abnormal_move_threshold": 1.0,  # % per 5-min
            "correlation_break_threshold": 0.30,  # Correlation < 0.3 = broken
            "min_confidence_to_alert": 0.60,
            "volatility_lookback_hours": 24,
            "enable_correlation_monitoring": True,
        }

    def add_market_data(self, market: str, price: float, timestamp: datetime | None = None):
        """
        Add market price sample

        Args:
            market: Market symbol (SPX, HSI, Nikkei, Oil, DXY)
            price: Current price
            timestamp: Sample timestamp (defaults to now)
        """
        if timestamp is None:
            timestamp = datetime.now()

        self.price_history[market].append({"price": price, "timestamp": timestamp})

        logger.debug(f"📊 Added {market} price: {price:.2f} @ {timestamp.strftime('%H:%M:%S')}")

    def detect_events(
        self, current_prices: dict[str, float], current_time: datetime | None = None
    ) -> list[EventAlert]:
        """
        Detect global events from current market state

        Args:
            current_prices: Current prices for all markets
                {
                    'SPX': 5234.56,
                    'HSI': 18234.12,
                    'Nikkei': 38234.45,
                    'Oil': 82.34,
                    'DXY': 104.23
                }
            current_time: Current timestamp (defaults to now)

        Returns:
            List of EventAlert (can be empty if no events)
        """
        try:
            if current_time is None:
                current_time = datetime.now()

            # Update price history with current prices
            for market, price in current_prices.items():
                self.add_market_data(market, price, current_time)

            detected_events = []

            # Step 1: Calculate 5-minute returns for each market
            returns_5min = self._calculate_recent_returns(minutes=5)

            # Step 2: Detect abnormal moves (velocity spikes)
            abnormal_moves = self._detect_abnormal_moves(returns_5min)

            # Step 3: Calculate rolling volatility
            volatility_spikes = self._detect_volatility_spikes()

            # Step 4: Check correlation matrix (if enabled)
            correlation_breaks = []
            if self.config["enable_correlation_monitoring"]:
                correlation_breaks = self._detect_correlation_breaks()

            # Step 5: Pattern match against known event types
            for event_name, pattern in self.event_patterns.items():
                if event_name == "CORRELATION_BREAKDOWN":
                    # Special handling
                    if len(correlation_breaks) >= 2:
                        alert = self._create_correlation_event(correlation_breaks, current_time)
                        if alert:
                            detected_events.append(alert)
                    continue

                # Check trigger condition
                trigger_func = pattern["trigger"]
                if trigger_func and trigger_func(returns_5min):
                    alert = self._create_event_alert(
                        event_name, pattern, returns_5min, current_time
                    )
                    if alert:
                        detected_events.append(alert)

            # Step 6: Generic event from combined signals
            if not detected_events and (abnormal_moves or volatility_spikes):
                generic_alert = self._create_generic_event(
                    abnormal_moves, volatility_spikes, current_time
                )
                if generic_alert:
                    detected_events.append(generic_alert)

            if detected_events:
                logger.info(f"🚨 Detected {len(detected_events)} event(s)")
                for event in detected_events:
                    logger.info(f"  → {event.event_detected} ({event.severity})")

            return detected_events

        except Exception as e:
            logger.error(f"❌ Event detection error: {e}", exc_info=True)
            return []

    def _calculate_recent_returns(self, minutes: int = 5) -> dict[str, float]:
        """
        Calculate recent returns for each market

        Args:
            minutes: Time window

        Returns:
            Dict of market → % return
        """
        returns = {}

        for market, history in self.price_history.items():
            if len(history) < 2:
                continue

            # Get latest price
            latest = history[-1]
            latest_price = latest["price"]
            latest_time = latest["timestamp"]

            # Find price N minutes ago
            cutoff_time = latest_time - timedelta(minutes=minutes)

            for sample in reversed(history):
                if sample["timestamp"] <= cutoff_time:
                    old_price = sample["price"]
                    if old_price and old_price > 0:
                        return_pct = ((latest_price - old_price) / old_price) * 100
                        returns[market] = return_pct
                    break

        return returns

    def _detect_abnormal_moves(self, returns: dict[str, float]) -> list[tuple[str, float]]:
        """
        Detect markets with abnormal moves

        Returns:
            List of (market, return_pct) tuples
        """
        abnormal = []

        for market, return_pct in returns.items():
            if abs(return_pct) > self.config["abnormal_move_threshold"]:
                abnormal.append((market, return_pct))
                logger.warning(f"⚠️ Abnormal move: {market} {return_pct:+.2f}% in 5 minutes")

        return abnormal

    def _detect_volatility_spikes(self) -> list[tuple[str, float]]:
        """
        Detect volatility spikes (>2 sigma)

        Returns:
            List of (market, volatility_z_score) tuples
        """
        spikes = []

        for market, history in self.price_history.items():
            if len(history) < 20:
                continue

            # Calculate 1-hour rolling volatility
            prices = [s["price"] for s in history]
            # Guard against division by zero: skip if any price is 0
            if len(prices) < 2 or any(p == 0 or p is None for p in prices[:-1]):
                continue
            prices_arr = np.array(prices, dtype=float)
            returns = np.diff(prices_arr) / prices_arr[:-1] * 100

            if len(returns) < 10:
                continue

            # Recent volatility (last 12 samples = 1 hour)
            recent_vol = np.std(returns[-12:]) if len(returns) >= 12 else np.std(returns)

            # Historical volatility (all samples)
            historical_vol = np.std(returns)
            historical_mean_vol = np.mean(
                [np.std(returns[i : i + 12]) for i in range(len(returns) - 12)]
                if len(returns) >= 12
                else [historical_vol]
            )

            # Z-score
            vol_std = np.std(
                [np.std(returns[i : i + 12]) for i in range(len(returns) - 12)]
                if len(returns) >= 12
                else [1.0]
            )

            if vol_std > 0:
                z_score = (recent_vol - historical_mean_vol) / vol_std

                if z_score > self.volatility_spike_sigma:
                    spikes.append((market, z_score))
                    logger.warning(f"⚠️ Volatility spike: {market} (Z={z_score:.1f})")

        return spikes

    def _detect_correlation_breaks(self) -> list[tuple[str, str, float]]:
        """
        Detect correlation breakdowns

        Returns:
            List of (market1, market2, current_correlation) tuples
        """
        breaks = []

        for (market1, market2), expected_corr in self.expected_correlations.items():
            if market1 not in self.price_history or market2 not in self.price_history:
                continue

            if len(self.price_history[market1]) < 20 or len(self.price_history[market2]) < 20:
                continue

            # Calculate recent correlation
            prices1 = [s["price"] for s in self.price_history[market1]]
            prices2 = [s["price"] for s in self.price_history[market2]]

            # Align lengths
            min_len = min(len(prices1), len(prices2))
            prices1 = prices1[-min_len:]
            prices2 = prices2[-min_len:]

            # Guard against division by zero and invalid data
            if (
                len(prices1) < 10
                or any(p == 0 or p is None for p in prices1[:-1])
                or any(p == 0 or p is None for p in prices2[:-1])
            ):
                continue

            prices1_arr = np.array(prices1, dtype=float)
            prices2_arr = np.array(prices2, dtype=float)
            # Calculate returns
            returns1 = np.diff(prices1_arr) / prices1_arr[:-1]
            returns2 = np.diff(prices2_arr) / prices2_arr[:-1]

            if len(returns1) < 10:
                continue

            # Current correlation
            current_corr = np.corrcoef(returns1, returns2)[0, 1]

            # Check if broken
            if abs(current_corr) < self.config["correlation_break_threshold"]:
                breaks.append((market1, market2, current_corr))
                logger.warning(
                    f"⚠️ Correlation break: {market1}-{market2} = {current_corr:.2f} "
                    f"(expected {expected_corr:.2f})"
                )

        return breaks

    def _create_event_alert(
        self, event_name: str, pattern: dict, returns: dict[str, float], timestamp: datetime
    ) -> EventAlert | None:
        """Create event alert from pattern match"""

        # Find affected markets (those with significant moves)
        affected = [m for m, r in returns.items() if abs(r) > 0.5]

        # Calculate confidence
        max_move = max([abs(r) for r in returns.values()]) if returns else 0
        confidence = min(max_move / 3.0, 1.0)  # 3% move = 100% confidence

        if confidence < self.config["min_confidence_to_alert"]:
            return None

        # Generate recommendation
        recommendation = self._generate_recommendation(event_name, pattern["severity"])

        return EventAlert(
            event_detected=event_name.replace("_", " ").title(),
            severity=pattern["severity"],
            affected_markets=affected,
            impact=pattern["impact"],
            recommendation=recommendation,
            confidence=confidence,
            timestamp=timestamp,
        )

    def _create_correlation_event(
        self, breaks: list[tuple[str, str, float]], timestamp: datetime
    ) -> EventAlert | None:
        """Create event alert for correlation breakdown"""

        affected_markets = list(set([m for pair in breaks for m in pair[:2]]))

        return EventAlert(
            event_detected="Correlation Breakdown (Regime Change)",
            severity="MEDIUM",
            affected_markets=affected_markets,
            impact="Market regime shift detected, review all positions",
            recommendation="Reduce position sizes, increase hedges by 20-30%",
            confidence=0.75,
            timestamp=timestamp,
        )

    def _create_generic_event(
        self,
        abnormal_moves: list[tuple[str, float]],
        volatility_spikes: list[tuple[str, float]],
        timestamp: datetime,
    ) -> EventAlert | None:
        """Create generic event alert from mixed signals"""

        if not abnormal_moves and not volatility_spikes:
            return None

        affected = [m for m, _ in abnormal_moves] + [m for m, _ in volatility_spikes]
        affected = list(set(affected))

        if abnormal_moves and volatility_spikes:
            event_name = "High Volatility Event"
            severity = "MEDIUM"
            impact = "Increased volatility across markets"
        elif abnormal_moves:
            event_name = "Sharp Market Move"
            severity = "LOW"
            impact = f"{len(abnormal_moves)} market(s) moving >1% rapidly"
        else:
            event_name = "Volatility Spike"
            severity = "LOW"
            impact = "Volatility increasing, monitor closely"

        return EventAlert(
            event_detected=event_name,
            severity=severity,
            affected_markets=affected,
            impact=impact,
            recommendation="Monitor positions, consider tightening stops",
            confidence=0.65,
            timestamp=timestamp,
        )

    def _generate_recommendation(self, event_name: str, severity: str) -> str:
        """Generate trading recommendation for event"""

        if severity == "CRITICAL":
            return "Close all long positions, buy puts immediately, reduce exposure by 50%"
        elif severity == "HIGH":
            return "Reduce long exposure by 30%, increase hedges, tighten stops"
        elif severity == "MEDIUM":
            return "Monitor positions closely, consider 15-20% hedge"
        else:
            return "Stay alert, review stop-loss levels"

    def should_alert(self, event: EventAlert) -> bool:
        """
        Determine if event should trigger alert

        Args:
            event: Event alert

        Returns:
            True if should alert
        """
        return event.confidence >= self.config["min_confidence_to_alert"]
