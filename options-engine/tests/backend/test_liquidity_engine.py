"""Tests for scripts.engine.liquidity_engine — no test coverage existed
before this session. Focus: the decimal-string OI/volume regression found
2026-07-10 (same bug class as the 2026-06-29 strikeprice/camelCase fix and
the 2026-07-07 chain_analytics.py fix)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.liquidity_engine import compute_liquidity_heatmap


def test_compute_liquidity_heatmap_basic():
    chain = [{"strikePrice": 24000, "optionType": "CE", "bid": 100.0, "ask": 101.0, "volume": 500, "oi": 20000}]
    result = compute_liquidity_heatmap(chain, spot=24000)
    assert len(result["strikes"]) == 1
    assert result["strikes"][0]["liquidity_tier"] in ("HIGH", "MEDIUM", "LOW")


def test_compute_liquidity_heatmap_decimal_string_oi_volume_does_not_crash():
    chain = [{"strikePrice": "24000.00", "optionType": "CE", "bid": "100.0", "ask": "101.0", "volume": "500.00", "oi": "20000.00"}]
    result = compute_liquidity_heatmap(chain, spot=24000)
    assert result["strikes"][0]["volume"] == 500
    assert result["strikes"][0]["oi"] == 20000
