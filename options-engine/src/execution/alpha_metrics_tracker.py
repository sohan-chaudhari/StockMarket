import logging
import os

import pandas as pd

logger = logging.getLogger(__name__)


class AlphaMetricsTracker:
    """Tracks tier-based performance for institutional alpha validation."""

    def __init__(self, log_path: str = "data/alpha_metrics.csv"):
        self.log_path = log_path
        self._ensure_file()

    def _ensure_file(self):
        # Create directory if not exists
        os.makedirs(os.path.dirname(self.log_path), exist_ok=True)

        if not os.path.exists(self.log_path):
            df = pd.DataFrame(
                columns=[
                    "timestamp",
                    "symbol",
                    "tier",
                    "base_score",
                    "structure_quality",
                    "iv_context",
                    "adaptive_threshold",
                    "result",
                    "reasoning",
                ]
            )
            df.to_csv(self.log_path, index=False)

    def log_decision(self, data: dict):
        try:
            df = pd.DataFrame([data])
            df.to_csv(self.log_path, mode="a", header=False, index=False)
        except Exception as e:
            logger.error(f"AlphaMetricsTracker: Error logging decision: {e}")
