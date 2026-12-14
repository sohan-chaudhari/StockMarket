import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.oi_buildup import (
    LONG_BUILDUP, SHORT_BUILDUP, SHORT_COVERING, LONG_UNWINDING, NEUTRAL,
    classify_buildup, annotate_chain_with_buildup,
)


def test_classify_buildup_all_quadrants():
    assert classify_buildup(oi_change=100, ltp_change=1.5) == LONG_BUILDUP
    assert classify_buildup(oi_change=100, ltp_change=-1.5) == SHORT_BUILDUP
    assert classify_buildup(oi_change=-100, ltp_change=1.5) == SHORT_COVERING
    assert classify_buildup(oi_change=-100, ltp_change=-1.5) == LONG_UNWINDING
    assert classify_buildup(oi_change=0, ltp_change=1.5) == NEUTRAL
    assert classify_buildup(oi_change=100, ltp_change=0) == NEUTRAL
    assert classify_buildup(oi_change=0, ltp_change=0) == NEUTRAL


def test_annotate_chain_with_buildup_matches_by_token():
    prev_chain = [
        {"token": "111", "oi": 1000, "ltp": 100.0},
        {"token": "222", "oi": 500, "ltp": 50.0},
    ]
    chain = [
        {"token": "111", "oi": 1200, "ltp": 110.0, "strikePrice": 24000, "optionType": "CE"},
        {"token": "222", "oi": 300, "ltp": 45.0, "strikePrice": 24000, "optionType": "PE"},
    ]
    annotate_chain_with_buildup(chain, prev_chain)

    assert chain[0]["oi_change"] == 200
    assert chain[0]["ltp_change"] == 10.0
    assert chain[0]["oi_buildup"] == LONG_BUILDUP

    assert chain[1]["oi_change"] == -200
    assert chain[1]["ltp_change"] == -5.0
    assert chain[1]["oi_buildup"] == LONG_UNWINDING


def test_annotate_chain_with_buildup_handles_decimal_string_oi():
    """Regression: AngelOne's feed can return oi as a decimal string
    ('91.00') rather than a real int — same bug class as the 2026-06-29
    strikeprice/camelCase fix and the 2026-07-07 chain_analytics.py fix.
    A bare int('91.00') raises ValueError; this function must survive it."""
    prev_chain = [{"token": "111", "oi": "1000.000000", "ltp": 100.0}]
    chain = [{"token": "111", "oi": "1200.000000", "ltp": 110.0, "strikePrice": 24000, "optionType": "CE"}]
    annotate_chain_with_buildup(chain, prev_chain)
    assert chain[0]["oi_change"] == 200
    assert chain[0]["oi_buildup"] == LONG_BUILDUP


def test_annotate_chain_new_contract_not_in_prev_is_neutral():
    prev_chain = [{"token": "111", "oi": 1000, "ltp": 100.0}]
    chain = [{"token": "999", "oi": 50, "ltp": 5.0}]
    annotate_chain_with_buildup(chain, prev_chain)
    # No prior LTP to diff against -> ltp_change defaults to 0.0 -> NEUTRAL,
    # even though oi_change is nonzero (0 - 0 = 0, since prev_oi_map has no
    # entry for this token either).
    assert chain[0]["oi_buildup"] == NEUTRAL
