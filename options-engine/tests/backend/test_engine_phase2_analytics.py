import sys
from pathlib import Path
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.phase2_analytics import run_phase2_analytics


class _ReversalSignal:
    def __init__(self, setup_type="BULLISH", reversal_probability=0.75):
        self.setup_type = setup_type
        self.reversal_probability = reversal_probability


class _EventAlert:
    def __init__(self, event_detected="volume_spike", severity="high"):
        self.event_detected = event_detected
        self.severity = severity


@pytest.fixture
def mock_cache():
    cache = MagicMock()
    cache.global_markets = {
        "sp500": {"change_pct": 0.5, "close_18_30": 5000, "price": 5010},
        "hang_seng": {"change_pct": -0.3, "price": 25000},
        "nikkei": {"change_pct": 1.2, "price": 38000},
    }
    cache.gift_nifty_snapshots = {}
    cache.gift_nifty_premium = 25.0
    return cache


@pytest.fixture
def mock_reversal_detector():
    det = MagicMock()
    det.detect_reversal.return_value = None
    return det


@pytest.fixture
def mock_event_detector():
    det = MagicMock()
    det.detect_events.return_value = []
    return det


def test_returns_none_when_no_detectors(mock_cache):
    result = run_phase2_analytics(mock_cache, None, None, 15.0)
    assert result == (None, [])


def test_reversal_detected(mock_cache, mock_reversal_detector, mock_event_detector):
    mock_reversal_detector.detect_reversal.return_value = _ReversalSignal()
    signal, alerts = run_phase2_analytics(mock_cache, mock_reversal_detector, mock_event_detector, 15.0)
    assert signal is not None
    assert signal.setup_type == "BULLISH"


def test_event_detected(mock_cache, mock_reversal_detector, mock_event_detector):
    mock_event_detector.detect_events.return_value = [_EventAlert()]
    signal, alerts = run_phase2_analytics(mock_cache, mock_reversal_detector, mock_event_detector, 15.0)
    assert len(alerts) == 1
    assert alerts[0].event_detected == "volume_spike"


def test_handles_event_detector_exception(mock_cache, mock_reversal_detector, mock_event_detector):
    mock_event_detector.detect_events.side_effect = Exception("Detection failed")
    signal, alerts = run_phase2_analytics(mock_cache, mock_reversal_detector, mock_event_detector, 15.0)
    assert alerts == []


def test_handles_reversal_detector_exception(mock_cache, mock_reversal_detector, mock_event_detector):
    mock_reversal_detector.detect_reversal.side_effect = Exception("Reversal failed")
    signal, alerts = run_phase2_analytics(mock_cache, mock_reversal_detector, mock_event_detector, 15.0)
    assert signal is None
    assert alerts == []


def test_both_detectors_run(mock_cache, mock_reversal_detector, mock_event_detector):
    mock_reversal_detector.detect_reversal.return_value = _ReversalSignal("BEARISH", 0.85)
    mock_event_detector.detect_events.return_value = [_EventAlert("gap_up", "critical")]
    signal, alerts = run_phase2_analytics(mock_cache, mock_reversal_detector, mock_event_detector, 22.5)
    assert signal.setup_type == "BEARISH"
    assert signal.reversal_probability == 0.85
    assert len(alerts) == 1
    assert alerts[0].event_detected == "gap_up"
