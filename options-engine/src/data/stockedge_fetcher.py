"""
StockEdge Institutional Data Fetcher
=====================================
Sole source for all FII/DII institutional data.
Replaces the unreliable NSE API endpoints.

Data Sources:
  1. Daywise Summary     — Cash + Index/Stock Futures/Options ₹cr
  2. CM Provisional      — Intraday FII/DII cash (3x per day)
  3. Options Gross OI    — Client / DII / FII / Pro Call & Put Long/Short
  4. Futures Gross OI    — Client / DII / FII / Pro Long/Short contracts
  5. Multi-day History   — Last N days for trend/momentum analysis
"""

import logging
from datetime import datetime

import requests

logger = logging.getLogger("stockedge_fetcher")

BASE_URL = "https://api.stockedge.com/Api"
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/122.0.0.0 Safari/537.36"
    ),
    "Referer": "https://web.stockedge.com/",
    "Accept": "application/json, text/plain, */*",
    "Origin": "https://web.stockedge.com",
}

# Participant type → normalised key
_PARTICIPANT_MAP = {
    "client": "client",
    "retail": "client",
    "dii": "dii",
    "fii": "fii",
    "fpi": "fii",
    "pro": "pro",
    "proprietary": "pro",
}


def _safe_get(url: str, timeout: int = 10) -> list | None:
    """GET a StockEdge JSON endpoint; returns None on any failure."""
    try:
        resp = requests.get(url, headers=HEADERS, timeout=timeout)
        if resp.status_code == 200 and resp.text.strip():
            return resp.json()
        logger.warning(f"StockEdge [{resp.status_code}] {url}")
        return None
    except Exception as e:
        logger.error(f"StockEdge request error: {e}")
        return None


class StockEdgeFetcher:
    """
    Full institutional data from StockEdge JSON APIs.
    Entry point: build_institutional_snapshot()
    """

    # ──────────────────────────────────────────────────────────────
    # 1. Daywise FII/DII Summary (Cash + Index Futures/Options ₹cr)
    # ──────────────────────────────────────────────────────────────
    def fetch_daywise_summary(self) -> dict:
        """
        Returns the latest daywise FII/DII net values in ₹cr.

        {
          date, fii_cash_net, dii_cash_net,
          fii_index_futures_net, fii_index_options_net,
          fii_stock_futures_net, fii_stock_options_net,
          nifty_close, vix_close
        }
        """
        url = f"{BASE_URL}/FIIDashboardApi/GetLatestFIIActivities?lang=en"
        raw = _safe_get(url)

        _empty = {
            "date": None,
            "fii_cash_net": 0.0,
            "dii_cash_net": 0.0,
            "fii_index_futures_net": 0.0,
            "fii_index_options_net": 0.0,
            "fii_stock_futures_net": 0.0,
            "fii_stock_options_net": 0.0,
            "nifty_close": 0.0,
            "vix_close": 0.0,
        }

        # API returns a list of date records — take the latest (index 0)
        if isinstance(raw, list) and raw:
            data = raw[0]
        elif isinstance(raw, dict):
            data = raw
        else:
            logger.warning("Daywise summary returned no data")
            return _empty

        result = dict(_empty)  # start from the empty template
        result["date"] = data.get("Date")

        name_map = {
            "FII Cash Market": "fii_cash_net",
            "DII Cash Market": "dii_cash_net",
            "FII Index Futures": "fii_index_futures_net",
            "FII Index Options": "fii_index_options_net",
            "FII Stock Futures": "fii_stock_futures_net",
            "FII Stock Options": "fii_stock_options_net",
        }

        for item in data.get("FIIDIIData", []):
            for label, key in name_map.items():
                if label in item.get("Name", ""):
                    result[key] = float(item.get("Value", 0))
                    break

        for price in data.get("ClosePrice", []):
            sym = price.get("Symbol", "")
            if "NIFTY" in sym and "VIX" not in sym and "BANK" not in sym:
                result["nifty_close"] = float(price.get("C", 0))
            elif "VIX" in sym:
                result["vix_close"] = float(price.get("C", 0))

        logger.info(
            f"Daywise | FII Cash: Rs{result['fii_cash_net']:.0f}cr "
            f"| DII Cash: Rs{result['dii_cash_net']:.0f}cr "
            f"| FII Idx Fut: Rs{result['fii_index_futures_net']:.0f}cr"
        )
        return result

    # ──────────────────────────────────────────────────────────────
    # 2. CM Provisional (intraday cash, updated ~3x daily)
    # ──────────────────────────────────────────────────────────────
    def fetch_cm_provisional(self) -> dict:
        """
        Returns latest intraday FII/DII provisional cash flows.

        {
          date_text, fii_net, dii_net,
          nifty_close, nifty_chg_pct,
          timestamp (datetime), data_age_hours
        }
        """
        fii_url = (
            f"{BASE_URL}/FIIDashboardApi/GetFIIDIIProvisional?FiiDiiType=fii&TimeSpan=D&lang=en"
        )
        dii_url = (
            f"{BASE_URL}/FIIDashboardApi/GetFIIDIIProvisional?FiiDiiType=dii&TimeSpan=D&lang=en"
        )

        result = {
            "date_text": None,
            "fii_net": 0.0,
            "dii_net": 0.0,
            "nifty_close": 0.0,
            "nifty_chg_pct": 0.0,
            "timestamp": datetime.now(),
            "data_age_hours": 999.0,
        }

        fii_data = _safe_get(fii_url)
        if fii_data and isinstance(fii_data, list) and fii_data:
            row = fii_data[0]
            result["fii_net"] = float(row.get("NetValue", 0))
            result["date_text"] = row.get("DateText")
            result["nifty_close"] = float(row.get("NiftyC", 0))
            result["nifty_chg_pct"] = float(row.get("NiftyCZG", 0))

        dii_data = _safe_get(dii_url)
        if dii_data and isinstance(dii_data, list) and dii_data:
            result["dii_net"] = float(dii_data[0].get("NetValue", 0))

        result["timestamp"] = datetime.now()
        result["data_age_hours"] = 0.0  # Just fetched

        logger.info(
            f"✅ CM Provisional | FII: ₹{result['fii_net']:.0f}cr | DII: ₹{result['dii_net']:.0f}cr"
        )
        return result

    # ──────────────────────────────────────────────────────────────
    # 3. Options Gross OI (Client / DII / FII / Pro breakdown)
    # ──────────────────────────────────────────────────────────────
    def fetch_participant_options_oi(self) -> dict:
        """
        Returns gross Long/Short contracts for each participant for both Calls and Puts.

        {
          client: { call_long, call_short, put_long, put_short },
          dii:    { ... },
          fii:    { ... },
          pro:    { ... },
        }
        """
        participants = {
            "client": {"call_long": 0, "call_short": 0, "put_long": 0, "put_short": 0},
            "dii": {"call_long": 0, "call_short": 0, "put_long": 0, "put_short": 0},
            "fii": {"call_long": 0, "call_short": 0, "put_long": 0, "put_short": 0},
            "pro": {"call_long": 0, "call_short": 0, "put_long": 0, "put_short": 0},
        }

        # foOptionTypeEnum: 1=Call, 2=Put | foParticipantUnderlyingType: 1=Index
        for opt_type, key_prefix in [(1, "call"), (2, "put")]:
            url = (
                f"{BASE_URL}/FoParticipantOpenInterestsDashboardApi/"
                f"GetOptionGrossOIParticipantWise"
                f"?foParticipantUnderlyingType=1&foOptionTypeEnum={opt_type}&lang=en"
            )
            rows = _safe_get(url)
            if not rows:
                continue

            # Latest date = first row's date
            latest_date = rows[0].get("Date") if rows else None
            if latest_date:
                latest_rows = [r for r in rows if r.get("Date") == latest_date]
            else:
                latest_rows = rows[:4]
            if not latest_rows:
                latest_rows = rows[:4]

            for row in latest_rows:
                raw_name = row.get("FoParticipantTypeName", "").lower()
                p_key = None
                for k, v in _PARTICIPANT_MAP.items():
                    if k in raw_name:
                        p_key = v
                        break
                if p_key is None:
                    continue

                participants[p_key][f"{key_prefix}_long"] = float(row.get("Long", 0))
                participants[p_key][f"{key_prefix}_short"] = float(row.get("Short", 0))

        # Log headline
        fii = participants["fii"]
        client = participants["client"]
        logger.info(
            f"✅ Options OI | FII  CE: {fii['call_long']:,.0f}L / {fii['call_short']:,.0f}S  "
            f"PE: {fii['put_long']:,.0f}L / {fii['put_short']:,.0f}S | "
            f"Client CE: {client['call_long']:,.0f}L / {client['call_short']:,.0f}S"
        )
        return participants

    # ──────────────────────────────────────────────────────────────
    # 4. Futures Gross OI (Client / DII / FII / Pro breakdown)
    # ──────────────────────────────────────────────────────────────
    def fetch_participant_futures_oi(self) -> dict:
        """
        Returns gross Long/Short futures contracts for each participant.

        {
          client: { fut_long, fut_short, fut_net },
          dii:    { ... },
          fii:    { ... },
          pro:    { ... },
        }
        """
        participants = {
            "client": {"fut_long": 0, "fut_short": 0, "fut_net": 0},
            "dii": {"fut_long": 0, "fut_short": 0, "fut_net": 0},
            "fii": {"fut_long": 0, "fut_short": 0, "fut_net": 0},
            "pro": {"fut_long": 0, "fut_short": 0, "fut_net": 0},
        }

        # foParticipantUnderlyingType: 1=Index
        url = (
            f"{BASE_URL}/FoParticipantOpenInterestsDashboardApi/"
            f"GetFoParticipantWiseGrossOI?foParticipantUnderlyingType=1&lang=en"
        )
        rows = _safe_get(url)
        if not rows:
            return participants

        latest_date = rows[0].get("Date")
        for row in rows:
            if row.get("Date") != latest_date:
                break
            raw_name = row.get("FoParticipantTypeName", "").lower()
            p_key = None
            for k, v in _PARTICIPANT_MAP.items():
                if k in raw_name:
                    p_key = v
                    break
            if p_key is None:
                continue

            long_v = float(row.get("Long", 0))
            short_v = float(row.get("Short", 0))
            participants[p_key]["fut_long"] = long_v
            participants[p_key]["fut_short"] = short_v
            participants[p_key]["fut_net"] = float(row.get("Net", long_v - short_v))

        fii = participants["fii"]
        logger.info(
            f"✅ Futures OI | FII Long: {fii['fut_long']:,.0f} / Short: {fii['fut_short']:,.0f} "
            f"/ Net: {fii['fut_net']:+,.0f}"
        )
        return participants

    # ──────────────────────────────────────────────────────────────
    # 5. Multi-day Cash History (for 3-day momentum)
    # ──────────────────────────────────────────────────────────────
    def fetch_cash_history(self, days: int = 5) -> list[dict]:
        """
        Returns last `days` rows of FII CM Provisional data — for trend analysis.

        [ { date_text, fii_net, dii_net, nifty_close }, ... ]  (newest first)
        """
        fii_url = (
            f"{BASE_URL}/FIIDashboardApi/GetFIIDIIProvisional?FiiDiiType=fii&TimeSpan=D&lang=en"
        )
        dii_url = (
            f"{BASE_URL}/FIIDashboardApi/GetFIIDIIProvisional?FiiDiiType=dii&TimeSpan=D&lang=en"
        )

        fii_rows = _safe_get(fii_url) or []
        dii_rows = _safe_get(dii_url) or []

        history = []
        for i, row in enumerate(fii_rows[:days]):
            dii_net = float(dii_rows[i].get("NetValue", 0)) if i < len(dii_rows) else 0.0
            history.append(
                {
                    "date_text": row.get("DateText"),
                    "fii_net": float(row.get("NetValue", 0)),
                    "dii_net": dii_net,
                    "nifty_close": float(row.get("NiftyC", 0)),
                }
            )

        logger.info(f"✅ Cash History | {len(history)} days fetched")
        return history

    # ──────────────────────────────────────────────────────────────
    # MASTER METHOD: build_institutional_snapshot()
    # ──────────────────────────────────────────────────────────────
    def build_institutional_snapshot(self) -> dict | None:
        """
        Fetches all institutional data and returns a single unified dict
        expected by InstitutionalFlowScorer and NextDayPredictor.

        Schema:
        {
          date,
          cash: { fii_net, dii_net },
          fii_index_futures_cr,   # ₹cr net (from daywise)
          fii_index_options_cr,   # ₹cr net (from daywise)
          fii_stock_futures_cr,
          fii_stock_options_cr,
          options_oi: {           # from fetch_participant_options_oi()
            client:  { call_long, call_short, put_long, put_short },
            dii:     { ... },
            fii:     { ... },
            pro:     { ... },
          },
          futures_oi: {           # from fetch_participant_futures_oi()
            client:  { fut_long, fut_short, fut_net },
            ...
          },
          cm_provisional: {       # from fetch_cm_provisional()
            fii_net, dii_net, timestamp, data_age_hours
          },
          cash_history: [ ... ],  # list of last 5 days
          # Legacy keys kept for backward-compat with InstitutionalFlowScorer V1
          index_futures: { fii_long, fii_short, total_oi },
          index_options: { fii_call_long, fii_put_long },
          participant:   { client, dii, fii, pro },   # merged options+futures
        }
        """
        try:
            daywise = self.fetch_daywise_summary()
            cm_prov = self.fetch_cm_provisional()
            options_oi = self.fetch_participant_options_oi()
            futures_oi = self.fetch_participant_futures_oi()
            history = self.fetch_cash_history(days=5)

            fii_fut = futures_oi.get("fii", {})

            snapshot = {
                # Meta
                "date": daywise.get("date"),
                "source": "stockedge",
                # Cash flows ₹cr
                "cash": {
                    "fii_net": daywise.get("fii_cash_net", 0.0),
                    "dii_net": daywise.get("dii_cash_net", 0.0),
                    # Legacy keys for V1 scorer compatibility
                    "fii_buy": 0,
                    "fii_sell": 0,
                    "dii_buy": 0,
                    "dii_sell": 0,
                    "fii_net_cr": daywise.get("fii_cash_net", 0.0),
                    "dii_net_cr": daywise.get("dii_cash_net", 0.0),
                },
                # FII derivative ₹cr positions
                "fii_index_futures_cr": daywise.get("fii_index_futures_net", 0.0),
                "fii_index_options_cr": daywise.get("fii_index_options_net", 0.0),
                "fii_stock_futures_cr": daywise.get("fii_stock_futures_net", 0.0),
                "fii_stock_options_cr": daywise.get("fii_stock_options_net", 0.0),
                "nifty_close": daywise.get("nifty_close", 0.0),
                "vix_close": daywise.get("vix_close", 0.0),
                # Detailed OI breakdowns
                "options_oi": options_oi,
                "futures_oi": futures_oi,
                # Intraday provisional
                "cm_provisional": {
                    "fii_net": cm_prov.get("fii_net", 0.0),
                    "dii_net": cm_prov.get("dii_net", 0.0),
                    "timestamp": cm_prov.get("timestamp", datetime.now()),
                    "data_age_hours": cm_prov.get("data_age_hours", 999.0),
                },
                # 5-day cash history
                "cash_history": history,
                # ── Legacy compatibility keys for InstitutionalFlowScorer V1 ──
                "index_futures": {
                    "fii_long": fii_fut.get("fut_long", 0),
                    "fii_short": fii_fut.get("fut_short", 0),
                    "total_oi": max(1.0, fii_fut.get("fut_long", 0) + fii_fut.get("fut_short", 0)),
                },
                "index_options": {
                    "fii_call_long": options_oi.get("fii", {}).get("call_long", 0),
                    "fii_put_long": options_oi.get("fii", {}).get("put_long", 0),
                },
                "participant": {
                    p: {
                        **options_oi.get(p, {}),
                        "fut_long": futures_oi.get(p, {}).get("fut_long", 0),
                        "fut_short": futures_oi.get(p, {}).get("fut_short", 0),
                    }
                    for p in ["client", "dii", "fii", "pro"]
                },
            }

            logger.info(
                f"✅ Snapshot built | "
                f"FII Cash: ₹{snapshot['cash']['fii_net']:.0f}cr | "
                f"DII Cash: ₹{snapshot['cash']['dii_net']:.0f}cr | "
                f"FII Fut(₹cr): {snapshot['fii_index_futures_cr']:.0f} | "
                f"FII OI Contracts: CE={snapshot['options_oi']['fii']['call_long']:,.0f} / "
                f"PE={snapshot['options_oi']['fii']['put_long']:,.0f}"
            )
            return snapshot

        except Exception as e:
            logger.error(f"Error building institutional snapshot: {e}", exc_info=True)
            return None


# Singleton helper used by the engine
_fetcher_instance: StockEdgeFetcher | None = None


def get_stockedge_fetcher() -> StockEdgeFetcher:
    global _fetcher_instance
    if _fetcher_instance is None:
        _fetcher_instance = StockEdgeFetcher()
    return _fetcher_instance
