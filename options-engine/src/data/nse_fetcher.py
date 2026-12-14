"""
NSE Data Fetcher - ONLY FOR FII/DII INSTITUTIONAL DATA

CRITICAL UPDATE: AngelOne Quote API provides Open Interest!
Use NSE ONLY for FII/DII participant-wise positioning (published daily 3:30 PM).

NSE is NO LONGER needed for:
- Open Interest → Use AngelOne Quote API
- OI Change → Use AngelOne Quote API
- Market Depth → Use AngelOne Quote API
- Greeks, IV → Use AngelOne Greeks API

USE NSE ONLY FOR:
- FII/DII institutional positioning (the ONLY thing AngelOne doesn't provide)
"""

import logging
import time
from datetime import date, datetime

import requests

from .stockedge_fetcher import StockEdgeFetcher

logger = logging.getLogger(__name__)


class NSEDataFetcher:
    """
    Fetches FII/DII institutional positioning data from NSE India website

    UPDATED ROLE: NSE scraping is now 95% unnecessary!

    USE CASE:
    - ✅ FII/DII Positioning: ONLY available from NSE (daily 3:30 PM)
    - ❌ Open Interest: Use AngelOne Quote API instead
    - ❌ Greeks/IV: Use AngelOne Greeks API instead
    - ❌ Market Depth: Use AngelOne Quote API instead
    """

    def __init__(self):
        """Initialize NSE data fetcher with browser-realistic session."""
        self.base_url = "https://www.nseindia.com"
        self.session = requests.Session()
        self._session_ready = False
        self._last_session_init = None
        self._build_session_headers()
        self._init_session()

    def _build_session_headers(self):
        """Set full browser-realistic headers on the session."""
        self.session.headers.update(
            {
                "User-Agent": (
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                    "AppleWebKit/537.36 (KHTML, like Gecko) "
                    "Chrome/122.0.0.0 Safari/537.36"
                ),
                "Accept": "application/json, text/plain, */*",
                "Accept-Language": "en-US,en;q=0.9",
                "Accept-Encoding": "gzip, deflate, br",
                "Connection": "keep-alive",
                "Cache-Control": "no-cache",
                "Pragma": "no-cache",
                "Sec-Fetch-Dest": "empty",
                "Sec-Fetch-Mode": "cors",
                "Sec-Fetch-Site": "same-origin",
                "X-Requested-With": "XMLHttpRequest",
            }
        )

    def _init_session(self):
        """
        3-step NSE session warm-up.
        NSE blocks API calls that arrive without a valid nsit/nseappid cookie.
        The cookies are set by the browser when loading the home page and then
        a section page. Without these, the API returns an empty body (not 401),
        which causes json.JSONDecodeError 'Expecting value at line 1 col 1'.

        Warm-up sequence mirrors what Chrome does:
          1. GET / (sets nsit cookie)
          2. GET /market-data/live-equity-market (sets additional cookies)
          3. GET /get-quotes/derivatives?symbol=NIFTY (solidifies Referer)
        """
        try:
            logger.debug("NSE session warm-up starting…")

            # Step 1: Homepage — sets nsit + nseappid cookies
            self.session.get(self.base_url, timeout=12)
            time.sleep(1.0)

            # Step 2: Market data page — reinforces session
            self.session.get(
                f"{self.base_url}/market-data/live-equity-market?symbol=NIFTY",
                headers={"Referer": self.base_url},
                timeout=10,
            )
            time.sleep(0.8)

            # Step 3: Derivatives page — sets Referer so API accepts us
            self.session.get(
                f"{self.base_url}/get-quotes/derivatives?symbol=NIFTY",
                headers={"Referer": f"{self.base_url}/market-data/live-equity-market"},
                timeout=10,
            )

            cookies = {c.name: c.value for c in self.session.cookies}
            if "nsit" in cookies or "nseappid" in cookies:
                logger.info(f"✅ NSE session ready (cookies: {list(cookies.keys())})")
                self._session_ready = True
            else:
                logger.warning(f"NSE session warm-up partial — cookies: {list(cookies.keys())}")
                self._session_ready = True  # May still work

            self._last_session_init = datetime.now()

        except Exception as e:
            logger.warning(f"NSE session init error (will retry on first fetch): {e}")
            self._session_ready = False

    def _get_nse(self, url: str, referer: str = None, max_retries: int = 2) -> dict | None:
        """
        GET a NSE API endpoint and return parsed JSON.
        Auto-refreshes session if response is empty (WinError pattern) and retries once.

        Returns:
            Parsed dict / list, or None on failure.
        """
        if referer is None:
            referer = f"{self.base_url}/get-quotes/derivatives?symbol=NIFTY"

        api_headers = {"Referer": referer}

        for attempt in range(1, max_retries + 1):
            try:
                # Re-init session if stale (>30 min) or never succeeded
                if not self._session_ready or (
                    self._last_session_init
                    and (datetime.now() - self._last_session_init).total_seconds() > 1800
                ):
                    self._init_session()

                resp = self.session.get(url, headers=api_headers, timeout=15)

                # NSE returns 200 with EMPTY body when session cookie is invalid
                if resp.status_code == 200 and resp.text.strip():
                    return resp.json()

                if resp.status_code == 200 and not resp.text.strip():
                    logger.debug(
                        f"NSE returned empty body for {url} (attempt {attempt}) — refreshing session"
                    )
                    self._session_ready = False
                    self._init_session()
                    time.sleep(1.5)
                    continue

                logger.warning(f"NSE {url} returned HTTP {resp.status_code} (attempt {attempt})")
                self._session_ready = False
                self._init_session()
                time.sleep(2)

            except Exception as e:
                logger.debug(f"NSE fetch error (attempt {attempt}): {e}")
                time.sleep(2)

        return None

    def fetch_option_chain(self, symbol: str = "NIFTY") -> dict | None:
        """
        Fetch option chain from NSE

        Args:
            symbol: NIFTY, BANKNIFTY, FINNIFTY

        Returns:
            Option chain data dict
        """
        try:
            url = f"{self.base_url}/api/option-chain-indices?symbol={symbol}"

            response = self.session.get(url, timeout=15)

            if response.status_code == 200:
                data = response.json()

                if "records" in data and "data" in data["records"]:
                    logger.info(
                        f"✅ Fetched {symbol} option chain: {len(data['records']['data'])} strikes"
                    )
                    return data
                else:
                    logger.warning(
                        f"NSE Option Chain: Unexpected JSON structure. Status: {response.status_code}"
                    )
                    # logger.debug(f"Response: {response.text[:500]}")
                    return None
            else:
                logger.error(f"Option chain fetch failed: HTTP {response.status_code}")
                # Reinitialize session and retry once
                time.sleep(2)
                self._init_session()
                return None

        except Exception as e:
            logger.error(f"Error fetching option chain: {e}")
            return None

    def fetch_fii_cash_history(self, date_str: str) -> dict | None:
        """
        Fallback for FII/DII cash flow using historical endpoint if primary is empty.
        URL format: /api/historicalOR/fiidii?from=19-03-2026&to=19-03-2026
        """
        try:
            from datetime import datetime

            dt = datetime.strptime(date_str, "%d-%b-%Y")
            hist_date = dt.strftime("%d-%m-%Y")

            url = f"{self.base_url}/api/historicalOR/fiidii?from={hist_date}&to={hist_date}"
            data = self._get_nse(url, referer=f"{self.base_url}/all-reports")

            if not isinstance(data, list) or len(data) == 0:
                # Sometimes it's wrapped in a 'data' dict
                if isinstance(data, dict) and "data" in data:
                    data = data["data"]
                    if not isinstance(data, list) or len(data) == 0:
                        return None
                else:
                    return None

            return self._parse_fii_dii(data)
        except Exception as e:
            logger.debug(f"Historical FII cash fallback failed: {e}")
            return None

    def fetch_fii_dii_data(self) -> dict | None:
        """
        Fetch FII/DII institutional data exclusively from StockEdge.
        StockEdge is the sole source: cash flows + participant OI + futures OI.
        NSE APIs are no longer used for institutional data.
        """
        try:
            se = StockEdgeFetcher()
            snapshot = se.build_institutional_snapshot()

            if snapshot:
                fii_net = snapshot.get("cash", {}).get("fii_net", 0)
                dii_net = snapshot.get("cash", {}).get("dii_net", 0)
                logger.info(
                    f"Institutional Data (StockEdge) | "
                    f"FII Cash: Rs{fii_net:.0f}cr | DII Cash: Rs{dii_net:.0f}cr | "
                    f"FII Idx Fut: Rs{snapshot.get('fii_index_futures_cr', 0):.0f}cr"
                )
                return snapshot

            logger.warning("StockEdge snapshot returned None — using empty fallback")
            return None

        except Exception as e:
            logger.error(f"Error fetching institutional data from StockEdge: {e}")
            return None

    def fetch_fii_derivatives(self) -> dict | None:
        """Fetch FII index futures + options positioning from NSE fiiDerivStat."""
        try:
            data = self._get_nse(
                f"{self.base_url}/api/fiiDerivStat",
                referer=f"{self.base_url}/get-quotes/derivatives?symbol=NIFTY",
            )
            if data is None:
                return None

            records = data.get("data", data) if isinstance(data, dict) else data
            if not isinstance(records, list):
                return None

            fii_row = next(
                (
                    r
                    for r in records
                    if "FII" in str(r.get("category", r.get("clientType", ""))).upper()
                ),
                None,
            )
            if not fii_row:
                return None

            def _n(k):
                return float(str(fii_row.get(k, 0)).replace(",", "") or 0)

            fut_long = _n("futIndexLong") or _n("future_index_long")
            fut_short = _n("futIndexShort") or _n("future_index_short")
            return {
                "index_futures": {
                    "fii_long": fut_long,
                    "fii_short": fut_short,
                    "total_oi": max(1.0, fut_long + fut_short),
                },
                "index_options": {
                    "fii_call_long": _n("optIndexCallLong") or _n("option_index_call_long"),
                    "fii_put_long": _n("optIndexPutLong") or _n("option_index_put_long"),
                },
            }
        except Exception as e:
            logger.debug(f"FII derivatives fetch failed (non-critical): {e}")
            return None

    def fetch_participant_oi_csv(self, date_str: str) -> dict | None:
        """
        Fallback: Fetch participant OI from the official NSE F&O daily CSV file.
        The URL format: https://nsearchives.nseindia.com/content/nsccl/fao_participant_vol_<DDMMYYYY>.csv
        If that fails, tries the older .zip format.
        """
        try:
            import csv
            import io
            import zipfile
            from datetime import datetime

            dt = datetime.strptime(date_str, "%d-%b-%Y")
            csv_date = dt.strftime("%d%m%Y")  # e.g. 19032026
            zip_date = dt.strftime("%d%m%Y")

            # 1. Try raw CSV first
            url_csv = (
                f"https://nsearchives.nseindia.com/content/nsccl/fao_participant_vol_{csv_date}.csv"
            )
            resp = self.session.get(url_csv, headers={"Referer": self.base_url}, timeout=10)

            # 2. If 404, try ZIP format
            if resp.status_code != 200:
                url_zip = f"https://nsearchives.nseindia.com/content/nsccl/fao_participant_vol_{zip_date}.csv"
                resp = self.session.get(url_zip, headers={"Referer": self.base_url}, timeout=10)
                if resp.status_code != 200:
                    return None

            text_data = resp.text
            if text_data.startswith("PK"):  # It's a zip file
                with zipfile.ZipFile(io.BytesIO(resp.content)) as z:
                    first_file = z.namelist()[0]
                    text_data = z.read(first_file).decode("utf-8")

            # Parse CSV
            reader = csv.reader(text_data.splitlines())
            rows = list(reader)

            if len(rows) < 2:
                return None

            # Find the actual header row (it's often row 1, not row 0)
            header_idx = -1
            for i, row in enumerate(rows[:5]):
                if any("client type" in str(c).lower() for c in row):
                    header_idx = i
                    break

            if header_idx == -1:
                return None

            headers = [str(h).strip().lower() for h in rows[header_idx]]

            # We need: 'Client Type', 'Option Index Call Long', 'Option Index Call Short', 'Option Index Put Long', 'Option Index Put Short'
            def get_idx(name):
                return next((i for i, h in enumerate(headers) if name in h), -1)

            c_type = get_idx("client type")
            c_long = get_idx("option index call long")
            c_short = get_idx("option index call short")
            p_long = get_idx("option index put long")
            p_short = get_idx("option index put short")
            f_long = get_idx("future index long")
            f_short = get_idx("future index short")

            if c_type == -1 or c_long == -1 or f_long == -1:
                return None

            result = {}
            for row in rows[header_idx + 1 :]:
                # Check for minimum row length based on max index we need
                if len(row) <= max(c_type, c_long, c_short, p_long, p_short, f_long, f_short):
                    continue
                cat = str(row[c_type]).lower().strip()
                if not cat:
                    continue

                key = (
                    "client"
                    if "client" in cat or "retail" in cat
                    else "pro"
                    if "pro" in cat
                    else "fii"
                    if "fii" in cat or "fpi" in cat
                    else "dii"
                    if "dii" in cat
                    else None
                )

                if not key:
                    continue

                def _v(idx):
                    try:
                        return float(str(row[idx]).replace(",", "").strip())
                    except Exception:
                        return 0.0

                result[key] = {
                    "call_buy": _v(c_long),
                    "call_sell": _v(c_short),
                    "put_buy": _v(p_long),
                    "put_sell": _v(p_short),
                    "fut_long": _v(f_long),
                    "fut_short": _v(f_short),
                }

            if result:
                logger.debug("Participant OI + Futures loaded from CSV")
            return result or None

        except Exception as e:
            logger.debug(f"CSV fallback fetch failed: {e}")
            return None

    def fetch_participant_oi(self) -> dict | None:
        """Fetch Pro vs Client (Retail) vs FII vs DII OI from NSE."""
        try:
            data = self._get_nse(
                f"{self.base_url}/api/fno-participant-wise-trading-data",
                referer=f"{self.base_url}/get-quotes/derivatives?symbol=NIFTY",
            )
            if data is None:
                return None

            rows = data.get("data", data) if isinstance(data, dict) else data
            if not isinstance(rows, list):
                return None

            result = {}
            for row in rows:
                cat = str(row.get("clientType", row.get("category", ""))).lower().strip()
                if "client" in cat or "retail" in cat:
                    key = "client"
                elif "prop" in cat or "pro" in cat:
                    key = "pro"
                elif "fii" in cat or "fpi" in cat:
                    key = "fii"
                elif "dii" in cat:
                    key = "dii"
                else:
                    continue

                def _v(k, r=row):
                    return float(str(r.get(k, 0)).replace(",", "") or 0)

                result[key] = {
                    "call_buy": _v("optionIndexCallLong"),
                    "call_sell": _v("optionIndexCallShort"),
                    "put_buy": _v("optionIndexPutLong"),
                    "put_sell": _v("optionIndexPutShort"),
                }

            if result:
                logger.info(f"Participant OI loaded: {list(result.keys())}")
            return result or None

        except Exception as e:
            logger.debug(f"Participant OI fetch failed (non-critical): {e}")
            return None

    def get_data_date(self) -> str:
        """
        Returns the target date string for FII/DII data in '%d-%b-%Y' format.
        Logic: FII data publishes ~3:30 PM IST. If before that, get previous day.
        Skips weekends.
        """
        from datetime import datetime, timedelta

        import pytz

        # FIX #18: Use pytz for proper timezone handling instead of naive arithmetic
        ist = pytz.timezone("Asia/Kolkata")
        now_ist = datetime.now(ist)
        target = now_ist.date()

        # If before 3:30 PM IST, we want the previous trading day
        if now_ist.hour < 15 or (now_ist.hour == 15 and now_ist.minute < 30):
            target -= timedelta(days=1)

        # Roll back past weekends
        while target.weekday() >= 5:  # 5=Sat, 6=Sun
            target -= timedelta(days=1)

        return target.strftime("%d-%b-%Y")

    def _parse_fii_dii(self, raw_data: list[dict]) -> dict:
        """
        Parse raw fiidiiTradeReact JSON into structured FII/DII dict.
        NSE returns a list ordered: [FII/FPI row, DII row] with keys:
          category, date, buyValue, sellValue, netValue
        """
        try:
            fii_row = next(
                (
                    r
                    for r in raw_data
                    if str(r.get("category", "")).upper() in ("FII", "FPI", "FII/FPI")
                ),
                None,
            )
            dii_row = next(
                (r for r in raw_data if str(r.get("category", "")).upper() == "DII"), None
            )

            def _cr(val):
                """Parse a value that may be string with commas/₹ into float crores."""
                try:
                    s = str(val).replace(",", "").replace("₹", "").replace("Rs", "").strip()
                    return float(s)
                except Exception:
                    return 0.0

            # The keys from NSE are 'buyValue' and 'sellValue'
            fii_buy = _cr(fii_row.get("buyValue", fii_row.get("buyVal", 0))) if fii_row else 0.0
            fii_sell = _cr(fii_row.get("sellValue", fii_row.get("sellVal", 0))) if fii_row else 0.0
            dii_buy = _cr(dii_row.get("buyValue", dii_row.get("buyVal", 0))) if dii_row else 0.0
            dii_sell = _cr(dii_row.get("sellValue", dii_row.get("sellVal", 0))) if dii_row else 0.0

            # Build structured dict used by InstitutionalFlowScorer
            parsed = {
                "date": (fii_row or dii_row or {}).get("date", ""),
                "cash": {
                    "fii_buy": fii_buy,
                    "fii_sell": fii_sell,
                    "fii_net": fii_buy - fii_sell,
                    "dii_buy": dii_buy,
                    "dii_sell": dii_sell,
                    "dii_net": dii_buy - dii_sell,
                },
                # Futures/options fields populated separately by fetch_fii_derivatives()
                "index_futures": {
                    "fii_long": 0,
                    "fii_short": 0,
                    "total_oi": 1,
                },
                "index_options": {
                    "fii_call_long": 0,
                    "fii_put_long": 0,
                },
                "participant": {},  # Populated separately by fetch_participant_oi()
                "intraday": {},  # Not used yet
            }

            return parsed

        except Exception as e:
            logger.error(f"Error parsing FII/DII data: {e}")
            return None

    def fetch_india_vix(self) -> dict | None:
        """
        Fetch India VIX data

        Returns:
            VIX OHLC dict
        """
        try:
            url = f"{self.base_url}/api/allIndices"

            response = self.session.get(url, timeout=15)

            if response.status_code == 200:
                data = response.json()

                # Find India VIX in the indices list
                if "data" in data:
                    for index in data["data"]:
                        if index.get("index") == "INDIA VIX":
                            vix_data = {
                                "date": datetime.now().strftime("%Y-%m-%d"),
                                "open": float(index.get("open", 0)),
                                "high": float(index.get("high", 0)),
                                "low": float(index.get("low", 0)),
                                "close": float(index.get("last", 0)),  # Current value
                            }

                            logger.info(f"✅ Fetched India VIX: {vix_data['close']:.2f}")
                            return vix_data

                logger.warning("India VIX not found in indices data")
                return None
            else:
                logger.error(f"India VIX fetch failed: HTTP {response.status_code}")
                return None

        except Exception as e:
            logger.error(f"Error fetching India VIX: {e}")
            return None

    def parse_option_chain_to_db_format(self, raw_data: dict, symbol: str) -> list[dict]:
        """
        Parse NSE option chain to database format

        Args:
            raw_data: Raw NSE option chain data
            symbol: NIFTY, BANKNIFTY, FINNIFTY

        Returns:
            List of option data dicts ready for database insertion
        """
        try:
            records = raw_data.get("records", {})
            option_data = records.get("data", [])

            timestamp = datetime.now()
            spot_price = records.get("underlyingValue", 0)

            db_records = []

            for strike_data in option_data:
                strike = strike_data.get("strikePrice")
                expiry = strike_data.get("expiryDate")

                # Parse Call option
                if "CE" in strike_data:
                    ce_data = strike_data["CE"]
                    db_records.append(
                        {
                            "symbol": symbol,
                            "expiry_date": self._parse_expiry_date(expiry),
                            "strike": strike,
                            "option_type": "CE",
                            "timestamp": timestamp,
                            "spot_price": spot_price,
                            "ltp": ce_data.get("lastPrice", 0),
                            "oi": ce_data.get("openInterest", 0),
                            "oi_change": ce_data.get("changeinOpenInterest", 0),
                            "volume": ce_data.get("totalTradedVolume", 0),
                            "iv": ce_data.get("impliedVolatility", 0) / 100,  # Convert to decimal
                            "delta": ce_data.get("delta", 0),
                            "gamma": ce_data.get("gamma", 0),
                            "theta": ce_data.get("theta", 0),
                            "vega": ce_data.get("vega", 0),
                            "bid": ce_data.get("bidprice", 0),
                            "ask": ce_data.get("askPrice", 0),
                            "bid_qty": ce_data.get("bidQty", 0),
                            "ask_qty": ce_data.get("askQty", 0),
                        }
                    )

                # Parse Put option
                if "PE" in strike_data:
                    pe_data = strike_data["PE"]
                    db_records.append(
                        {
                            "symbol": symbol,
                            "expiry_date": self._parse_expiry_date(expiry),
                            "strike": strike,
                            "option_type": "PE",
                            "timestamp": timestamp,
                            "spot_price": spot_price,
                            "ltp": pe_data.get("lastPrice", 0),
                            "oi": pe_data.get("openInterest", 0),
                            "oi_change": pe_data.get("changeinOpenInterest", 0),
                            "volume": pe_data.get("totalTradedVolume", 0),
                            "iv": pe_data.get("impliedVolatility", 0) / 100,
                            "delta": pe_data.get("delta", 0),
                            "gamma": pe_data.get("gamma", 0),
                            "theta": pe_data.get("theta", 0),
                            "vega": pe_data.get("vega", 0),
                            "bid": pe_data.get("bidprice", 0),
                            "ask": pe_data.get("askPrice", 0),
                            "bid_qty": pe_data.get("bidQty", 0),
                            "ask_qty": pe_data.get("askQty", 0),
                        }
                    )

            logger.info(f"Parsed {len(db_records)} option records for database")
            return db_records

        except Exception as e:
            logger.error(f"Error parsing option chain: {e}")
            return []

    def _parse_expiry_date(self, expiry_str: str) -> date:
        """Parse expiry date string to date object"""
        try:
            # NSE format: "28-Dec-2023" or "DD-MMM-YYYY"
            return datetime.strptime(expiry_str, "%d-%b-%Y").date()
        except Exception:
            # Fallback
            return datetime.now().date()


# Singleton instance
_nse_fetcher = None


def get_nse_fetcher() -> NSEDataFetcher:
    """Get singleton NSE fetcher instance"""
    global _nse_fetcher
    if _nse_fetcher is None:
        _nse_fetcher = NSEDataFetcher()
    return _nse_fetcher
