"""
RSI (intraday + daily) computed from the real 5+ year 5-minute candle history
in `intraday_candles_5m` — added 2026-07-10 as part of the SL/TP source-list
redesign (see CLAUDE.md "Redesign SL/TP source list").

Reuses the existing Wilder RSI implementation in exit_trigger.py rather than
reimplementing it. Daily RSI resamples the same table to daily closes —
before this, no daily-timeframe series was available anywhere in the live
pipeline (signal_generator.py only had scalar today-high/today-low), so this
was previously flagged as needing new plumbing; `intraday_candles_5m` already
has the depth needed, no new data collection required.
"""

import logging

import pandas as pd

from src.strategies.exit_trigger import ExitTriggerService

logger = logging.getLogger(__name__)

# Matches intraday_candles_5m.ticker_id — confirmed via direct DB inspection.
TICKER_ID_BY_SYMBOL = {"NIFTY": 1, "BANKNIFTY": 2}

_NEUTRAL_RSI = 50.0


def _fetch_recent_closes(db_manager, symbol: str, limit: int) -> pd.Series:
    ticker_id = TICKER_ID_BY_SYMBOL.get(symbol)
    if ticker_id is None or db_manager is None:
        return pd.Series(dtype=float)
    try:
        # Class-level check: a test double (MagicMock) "has" every attribute.
        if callable(getattr(type(db_manager), "get_recent_index_closes", None)):
            # Honours INDEX_CANDLES_SOURCE (workspace or intraday_candles_5m).
            rows = db_manager.get_recent_index_closes(ticker_id, limit)
        else:
            rows = db_manager.execute_query(
                """
                SELECT time, close FROM intraday_candles_5m
                WHERE ticker_id = %s
                ORDER BY time DESC LIMIT %s
                """,
                (ticker_id, limit),
                fetch="all",
            )
    except Exception as e:
        logger.debug(f"[RSI] intraday_candles_5m fetch failed for {symbol}: {e}")
        return pd.Series(dtype=float)
    if not rows:
        return pd.Series(dtype=float)
    df = pd.DataFrame(rows).iloc[::-1].reset_index(drop=True)  # oldest -> newest
    return df.set_index("time")["close"].astype(float)


def compute_intraday_rsi(db_manager, symbol: str, period: int = 14) -> float:
    """14-period RSI on 5-minute closes."""
    closes = _fetch_recent_closes(db_manager, symbol, limit=period * 6)
    if closes.empty:
        return _NEUTRAL_RSI
    try:
        return float(ExitTriggerService(rsi_period=period).calculate_rsi(closes))
    except Exception as e:
        logger.debug(f"[RSI] intraday RSI calc failed for {symbol}: {e}")
        return _NEUTRAL_RSI


def compute_daily_rsi(db_manager, symbol: str, period: int = 14, lookback_days: int = 90) -> float:
    """14-period RSI on daily closes, resampled from the 5-min candle history."""
    ticker_id = TICKER_ID_BY_SYMBOL.get(symbol)
    if ticker_id is None or db_manager is None:
        return _NEUTRAL_RSI
    # ~78 five-minute bars per NSE trading session (9:15-15:30) — generous
    # margin included since not every day has a full session.
    closes = _fetch_recent_closes(db_manager, symbol, limit=lookback_days * 90)
    if closes.empty:
        return _NEUTRAL_RSI
    try:
        daily_closes = closes.groupby(closes.index.date).last()
        if len(daily_closes) < period + 1:
            return _NEUTRAL_RSI
        return float(ExitTriggerService(rsi_period=period).calculate_rsi(daily_closes))
    except Exception as e:
        logger.debug(f"[RSI] daily RSI calc failed for {symbol}: {e}")
        return _NEUTRAL_RSI
