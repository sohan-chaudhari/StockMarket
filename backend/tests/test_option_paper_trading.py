"""Option contracts in our paper portfolio: order rules, server-side pricing, expiry."""
from datetime import date, datetime
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import main
import option_pricing
import price_provider as pp

C = SimpleNamespace(symbol="NIFTY15DEC2625900CE", underlying="NIFTY", expiry=date(2026, 12, 15),
                    strike=25900.0, option_type="CE", lot_size=65)


def _order(ticker="NIFTY15DEC2625900CE", qty=65):
    return SimpleNamespace(ticker=ticker, quantity=qty)


@pytest.fixture
def opt(monkeypatch):
    monkeypatch.setattr(option_pricing, "contract", lambda t: C if t == C.symbol else None)
    monkeypatch.setattr(main.database, "get_ist_now", lambda: datetime(2026, 12, 15, 11, 0))
    import exchange_calendar
    monkeypatch.setattr(exchange_calendar.nse_calendar, "is_market_open", lambda now: True)
    import instrument_class
    import re
    monkeypatch.setattr(instrument_class, "is_derivative", lambda t: bool(re.search(r"\d(CE|PE)$", t)))
    return monkeypatch


def test_stock_order_is_not_touched(opt):
    assert main._validate_option_order(_order("RELIANCE", 3)) is None


def test_valid_option_order_gets_display_name(opt):
    assert main._validate_option_order(_order()) == "NIFTY 15 Dec 25900 CE"


def test_option_quantity_must_be_whole_lots(opt):
    with pytest.raises(HTTPException) as e:
        main._validate_option_order(_order(qty=50))
    assert e.value.status_code == 400 and "lots of 65" in e.value.detail


def test_unknown_derivative_refused(opt):
    with pytest.raises(HTTPException):
        main._validate_option_order(_order("NIFTY15DEC2625975CE"))


def test_option_refused_when_market_closed_or_expired(opt):
    import exchange_calendar
    opt.setattr(exchange_calendar.nse_calendar, "is_market_open", lambda now: False)
    with pytest.raises(HTTPException) as e:
        main._validate_option_order(_order())
    assert "market is open" in e.value.detail
    opt.setattr(main.database, "get_ist_now", lambda: datetime(2026, 12, 16, 11, 0))
    with pytest.raises(HTTPException) as e:
        main._validate_option_order(_order())
    assert "expired" in e.value.detail


def test_price_provider_prices_options_and_never_routes_them_to_equity(opt):
    opt.setattr(option_pricing, "price", lambda t: (118.5, datetime(2026, 12, 15, 11, 0)) if t == C.symbol else None)
    prov = pp.PriceProvider(angelone_service=None, candle_aggregator=None, session_factory=lambda: None)
    seen = []
    opt.setattr(prov, "_resolve_tier_live", lambda r, p: (seen.extend(p), p)[1])
    opt.setattr(prov, "_resolve_tier_forming", lambda r, p: p)
    opt.setattr(prov, "_resolve_tier_completed", lambda r, p: p)
    opt.setattr(prov, "_is_market_open", lambda: True)
    out = prov.get_prices([C.symbol, "NIFTY15DEC2626000PE", "RELIANCE"])
    assert out[C.symbol].price == 118.5
    assert "NIFTY15DEC2626000PE" not in out                     # no price -> missing, not an equity lookup
    assert seen == ["RELIANCE"]


def test_describe_and_expiry_helpers(opt):
    assert option_pricing.expiry_of(C.symbol) == date(2026, 12, 15)
    assert option_pricing.expiry_of("RELIANCE") is None
