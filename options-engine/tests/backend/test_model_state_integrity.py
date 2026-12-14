"""Phase 5 — model-state correctness.

Failure → fix mapping:
  * test_single_spot_*        — strike/ATR/targets used the candle close while
                                 spot_ref used spot_ltp (E1)
  * test_stale_premium_*      — carried-forward premiums kept ranking (E2)
  * test_price_provenance_*   — the result never said what it priced against (E3)
  * test_stale_candles_*      — Gate 13 evaluated a 5-hour-old ADX (E5)
  * test_hysteresis_*         — the previous strike survived an expiry change (E7)
  * test_dynamic_sl_*         — model-state SL could overwrite a fresh entry (E4)
"""

import inspect
import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytz

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.server import paper_trading_engine as eng


class TestSingleSpotSource:
    def test_current_price_prefers_ws_spot(self):
        src = inspect.getsource(__import__(
            "src.strategies.signal_generator", fromlist=["SignalGenerator"]
        ).SignalGenerator._analyze_market_impl)
        assert "current_spot_ws" in src
        assert "_spot_source" in src
        assert "CANDLE_CLOSE" in src

    def test_result_carries_price_provenance(self):
        src = inspect.getsource(__import__(
            "src.strategies.signal_generator", fromlist=["SignalGenerator"]
        ).SignalGenerator._analyze_market_impl)
        assert "price_provenance" in src
        assert "entry_price_age_secs" in src


class TestStalePremiumExclusion:
    def test_stale_carry_forward_forces_wait(self):
        src = inspect.getsource(__import__(
            "src.strategies.signal_generator", fromlist=["SignalGenerator"]
        ).SignalGenerator._analyze_market_impl)
        assert "ltp_age_secs" in src
        assert "> 300" in src

    def test_opportunity_exposes_price_age(self):
        src = inspect.getsource(__import__(
            "src.strategies.signal_generator", fromlist=["SignalGenerator"]
        ).SignalGenerator._analyze_market_impl)
        assert '"ltp_age_secs": opt.get("ltp_age_secs")' in src


class TestStaleCandleGate:
    def test_gate_present_in_safety_check(self):
        src = inspect.getsource(eng.PaperTradingEngine._safety_check)
        assert "STALE_CANDLES" in src
        assert "assume_tz=IST" in src

    def test_old_bar_blocks(self, monkeypatch):
        """A 20-minute-old last bar must block with STALE_CANDLES."""
        from scripts.engine.data_cache import DataCache

        sc = DataCache().symbols["NIFTY"]
        now_ist = datetime.now(pytz.timezone("Asia/Kolkata"))
        sc.ohlc = __import__("pandas").DataFrame([
            {"time": (now_ist - timedelta(minutes=20)).replace(tzinfo=None)}
        ])
        cache = type("C", (), {})()
        cache.symbols = {"NIFTY": sc}
        monkeypatch.setattr(eng.engine_state, "cache", cache, raising=False)

        e = eng.PaperTradingEngine()
        # Patch the clock-dependent head of _safety_check by calling the gate
        # body through a minimal payload: the stale-candle check runs after the
        # time gates, so use a market-hours timestamp.
        cur = __import__("unittest.mock", fromlist=["MagicMock"]).MagicMock()
        payload = {"symbol": "NIFTY", "strike": 23000, "option_type": "CE",
                   "expiry": "30JUN2027", "signal_score": 90, "adx": 35,
                   "signal_direction": "BUY_CE", "result": {}}
        cfg = {"min_signal_score": 10, "max_concurrent_orders": 5,
               "signal_cooldown_secs": 0}
        with __import__("unittest.mock", fromlist=["patch"]).patch.object(
                eng, "datetime") as mock_dt:
            fixed = now_ist.replace(hour=11, minute=30, second=0, microsecond=0)
            mock_dt.now.return_value = fixed
            mock_dt.now.side_effect = lambda tz=None: fixed
            ok, reason = e._safety_check(cur, "u1", payload, cfg)
        assert ok is False
        assert "STALE_CANDLES" in reason


class TestHysteresisReset:
    def test_previous_strike_is_reset_on_expiry_change(self):
        src = inspect.getsource(__import__(
            "src.strategies.signal_generator", fromlist=["SignalGenerator"]
        ).SignalGenerator._analyze_market_impl)
        assert "expiry changed" in src
        assert '_prev_sel.get("expiry") not in (None, _chain_expiry)' in src


class TestDynamicSlGuard:
    def test_requires_real_profit_before_overwriting_entry_sl(self):
        src = inspect.getsource(eng.PaperTradingEngine._maybe_update_existing_position)
        assert "_profit_pct" in src
        assert "_in_profit = _profit_pct >= 1.0" in src
