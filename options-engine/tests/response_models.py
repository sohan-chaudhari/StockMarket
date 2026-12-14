"""Pydantic response models for all JSON API endpoints."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, RootModel

# ═══════════════════════════════════════════════════════════════════════
# Health / Ping
# ═══════════════════════════════════════════════════════════════════════

class ComponentStatus(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cache: str
    engine: str
    database: str
    websocket: str
    broker: str
    scheduler: str


class HealthResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str
    basis: str | None = None
    timestamp: str
    uptime_seconds: float
    components: ComponentStatus
    websocket_last_candle: str | None = None
    jobs: dict = Field(default_factory=dict)
    circuit_breakers: dict[str, str] = Field(default_factory=dict)
    fetch_metrics: dict | None = None


class PingResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ok: bool
    t: str


# ═══════════════════════════════════════════════════════════════════════
# Status / Markets
# ═══════════════════════════════════════════════════════════════════════

class StatusResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    nifty: float | int
    vix: float | int
    regime: str
    active_expiry: str
    signal_tier: str
    confidence: float | int
    breakdown: dict


class GlobalMarketsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sp500: float | int
    sp500_change: float | int
    nasdaq: float | int
    nasdaq_change: float | int
    dowjones: float | int
    dowjones_change: float | int
    brent_crude: float | int
    brent_crude_change: float | int


class FiiDataResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    data: dict
    last_fetch: str | None = None


class ErrorFiiDataResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    data: dict
    last_fetch: None = None
    error: str | None = None


# ═══════════════════════════════════════════════════════════════════════
# Signals
# ═══════════════════════════════════════════════════════════════════════

class SignalsResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    latest: dict
    history: list
    options_smc: dict
    greeks_status: str


class AlphaMetricsRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")
    timestamp: str
    regime: str
    strike: str | int
    direction: str
    score: float | int
    adx: float | int


class AlphaMetricsResponse(RootModel):
    root: list[AlphaMetricsRecord]


class SignalArchiveRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str | int
    timestamp: str
    regime: str
    target_strike: str
    signal_direction: str
    premium_price: float | int
    total_score: float | int
    reasoning: str
    adx_value: float | int
    pcr_value: float | int


class SignalArchiveResponse(RootModel):
    root: list[SignalArchiveRecord]


class HistoryResponse(RootModel):
    root: list[Any]


class FullIndexHistoryResponse(RootModel):
    root: list


# ═══════════════════════════════════════════════════════════════════════
# Data / Instruments
# ═══════════════════════════════════════════════════════════════════════

class InstrumentsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    symbol: str
    supported: list[str]
    expiries: list


class PriceConsistencyResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    live_prices_count: int
    greeks_chain_length: int
    websocket_fresh_count: int
    batch_api_stale_count: int
    timestamp: str


class OptionChainResponse(RootModel):
    root: list


# ═══════════════════════════════════════════════════════════════════════
# Control
# ═══════════════════════════════════════════════════════════════════════

class PollingStatusResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    success: bool
    event_loop_running: bool
    active_tasks: list | dict
    task_count: int


class FocusTokenResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str
    token: str


# ═══════════════════════════════════════════════════════════════════════
# Auth
# ═══════════════════════════════════════════════════════════════════════

class AuthMessageResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str


class AuthErrorResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    error: str


class SignupResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str
    user_id: str


class LoginUser(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: str
    full_name: str
    email: str


class LoginResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str
    access_token: str
    user: LoginUser


class MeUser(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: str
    full_name: str
    email: str
    role: str
    is_verified: bool
    created_at: str | None = None
    last_login: str | None = None


class MeResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user: MeUser


# ═══════════════════════════════════════════════════════════════════════
# Error response (fallback for all endpoints)
# ═══════════════════════════════════════════════════════════════════════

class GenericErrorResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    error: str
    code: int | None = None
    detail: Any = None
