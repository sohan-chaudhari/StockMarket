import sys
from pathlib import Path
from unittest.mock import MagicMock

import pandas as pd

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from src.strategies.analyzers.mtf_aligner import calculate_mtf_alignment


def _mock_detector(regime_15m="BULLISH", regime_1h="BULLISH"):
    d = MagicMock()
    def detect_regime(df, timeframe_label="5m"):
        if timeframe_label == "15m":
            return {"regime": regime_15m}
        elif timeframe_label == "1h":
            return {"regime": regime_1h}
        return {"regime": "UNKNOWN"}
    d.detect_regime = detect_regime
    return d


def test_all_bullish_15pts():
    det = _mock_detector("BULLISH", "BULLISH")
    df = pd.DataFrame({"close": [1, 2, 3]})
    adj, pros, cons = calculate_mtf_alignment("BULLISH", df, df, det)
    assert adj == 15
    assert "MTF: 5/15/1H all BULL" in pros


def test_all_bearish_15pts():
    det = _mock_detector("BEARISH", "BEARISH")
    df = pd.DataFrame({"close": [1, 2, 3]})
    adj, pros, cons = calculate_mtf_alignment("BEARISH", df, df, det)
    assert adj == 15
    assert "MTF: 5/15/1H all BEAR" in pros


def test_5m_15m_only_bullish_10pts():
    det = _mock_detector("BULLISH", "UNKNOWN")
    df = pd.DataFrame({"close": [1, 2, 3]})
    adj, pros, cons = calculate_mtf_alignment("BULLISH", df, df, det)
    assert adj == 10
    assert "MTF: 5/15 BULL" in pros


def test_bullish_divergence_1h_bearish_minus5():
    det = _mock_detector("UNKNOWN", "BEARISH")
    df = pd.DataFrame({"close": [1, 2, 3]})
    adj, pros, cons = calculate_mtf_alignment("BULLISH", df, df, det)
    assert adj == -5
    assert "Multi-TF Divergence" in cons[0]


def test_bearish_divergence_1h_bullish_minus5():
    det = _mock_detector("UNKNOWN", "BULLISH")
    df = pd.DataFrame({"close": [1, 2, 3]})
    adj, pros, cons = calculate_mtf_alignment("BEARISH", df, df, det)
    assert adj == -5
    assert "Multi-TF Divergence" in cons[0]


def test_15m_none_baseline_boost_5():
    adj, pros, cons = calculate_mtf_alignment("BULLISH", None, pd.DataFrame({"close": [1, 2, 3]}), None)
    assert adj == 5
    assert any("baseline boost" in p for p in pros)


def test_1h_none_boost_10():
    adj, pros, cons = calculate_mtf_alignment("BULLISH", pd.DataFrame({"close": [1, 2, 3]}), None, None)
    assert adj == 10
    assert any("1H unavailable" in p for p in pros)


def test_df_15m_empty_baseline():
    adj, pros, cons = calculate_mtf_alignment("BULLISH", pd.DataFrame(), pd.DataFrame({"close": [1]}), None)
    assert adj == 5
