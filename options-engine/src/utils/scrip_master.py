import logging
import os
import threading
from datetime import datetime, timedelta

import pandas as pd
import pytz
import requests

logger = logging.getLogger(__name__)


class ScripMaster:
    """
    Manages AngelOne instrument list (instruments.json) for token lookups.
    Downloads and caches the list once per day.
    """

    INSTRUMENTS_URL = (
        "https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json"
    )
    _PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    CACHE_DIR = os.path.join(_PROJECT_ROOT, "cache")
    CACHE_FILE = os.path.join(CACHE_DIR, "instruments.json")

    def __init__(self):
        self.df = None
        self._load_lock = threading.RLock()
        self._last_download_ok = False
        # Phase 1 (2026-11-03): O(1) lookup indexes built once per instrument
        # reload. Token resolution used to do a full-frame pandas filter per
        # contract (~170 scans of a 40k-row frame per chain refresh).
        self._token_index: dict[tuple, str] = {}
        self._expiry_index: dict[str, list[str]] = {}
        self._ensure_cache_dir()
        self.load_instruments(force_download=False)  # Non-blocking: use cache
        self.refresh_instruments_background()  # Async: refresh stale cache in background

    def _ensure_cache_dir(self):
        """Creates cache directory if it doesn't exist."""
        if not os.path.exists(self.CACHE_DIR):
            os.makedirs(self.CACHE_DIR)

    def download_instruments(self):
        """Downloads the latest instrument list from AngelOne and reloads it.

        2026-11-02: the download used to write the file and stop there, so the
        in-memory DataFrame (and therefore `get_active_expiries` / token
        lookups) stayed frozen at whatever was loaded during process start.
        Once that snapshot's last expiry passed, `get_active_expiries()`
        returned [] and the option chain could never refresh again without a
        restart. The file is now re-parsed immediately after a successful
        download.
        """
        try:
            logger.info("Downloading instrument list from AngelOne...")
            response = requests.get(self.INSTRUMENTS_URL, timeout=30)
            if response.status_code == 200:
                with open(self.CACHE_FILE, "w", encoding="utf-8") as f:
                    # The response is a JSON list of instrument dicts
                    f.write(response.text)
                logger.info(f"✅ Instrument list downloaded and saved to {self.CACHE_FILE}")
                self._last_download_ok = True
                self.load_instruments(force_download=False)
                return True
            else:
                logger.error(f"Failed to download instruments: {response.status_code}")
                return False
        except Exception as e:
            logger.error(f"Error downloading instruments: {e}")
            return False

    def refresh(self) -> bool:
        """Force a synchronous download + in-memory reload.

        Used by the data worker's auth/expiry self-heal path.
        """
        return self.download_instruments()

    def refresh_instruments_background(self):
        """Background refresh of stale cache (non-blocking)."""
        if self.is_cache_stale():
            thread = threading.Thread(target=self.download_instruments, daemon=True)
            thread.start()

    def is_cache_stale(self) -> bool:
        """Checks if the cached instrument list is older than 24 hours."""
        if not os.path.exists(self.CACHE_FILE):
            return True

        file_time = datetime.fromtimestamp(os.path.getmtime(self.CACHE_FILE))
        # Refresh if older than 1 day or if file is empty
        if datetime.now() - file_time > timedelta(days=1) or os.path.getsize(self.CACHE_FILE) == 0:
            return True
        return False

    def load_instruments(self, force_download=False):
        """Loads instruments into a pandas DataFrame for fast searching.

        Args:
            force_download: If True, force download. If False, use cache if available.
        """
        with self._load_lock:
            try:
                # SKIP BLOCKING DOWNLOAD on startup if cache exists
                # Schedule background refresh instead for production stability
                if force_download or (self.is_cache_stale() and not os.path.exists(self.CACHE_FILE)):
                    success = self.download_instruments()
                    if not success and not os.path.exists(self.CACHE_FILE):
                        logger.error("No instrument data available.")
                        return
                elif self.is_cache_stale() and os.path.exists(self.CACHE_FILE):
                    # Cache is stale but exists. Use it for now, refresh in background
                    logger.info("Using cached instruments (stale). Schedule background refresh.")

                if not os.path.exists(self.CACHE_FILE):
                    logger.error(f"Cache file not found: {self.CACHE_FILE}")
                    return

                logger.info("Loading instrument data into memory...")
                df = pd.read_json(self.CACHE_FILE)

                # Pre-filter for NFO to speed up future lookups
                df = df[df["exch_seg"] == "NFO"]

                # Clean up columns to save memory
                keep_cols = ["token", "symbol", "name", "expiry", "strike", "lotsize", "instrumenttype"]
                df = df[keep_cols]

                # Standardize strike as float for comparison
                df["strike"] = (
                    df["strike"].astype(float) / 100.0
                )  # AngelOne uses 100x for strikes

                self.df = df
                logger.info(f"✅ Loaded {len(self.df)} NFO instruments into memory.")
                self._build_indexes(df)

            except Exception as e:
                logger.error(f"Error loading instruments: {e}")

    def _build_indexes(self, df) -> None:
        """Build (name, expiry, strike, CE/PE) → token and name → expiries."""
        token_index: dict[tuple, str] = {}
        expiry_index: dict[str, set] = {}
        try:
            for row in df.itertuples(index=False):
                symbol = str(getattr(row, "symbol", ""))
                if symbol.endswith("CE"):
                    opt = "CE"
                elif symbol.endswith("PE"):
                    opt = "PE"
                else:
                    continue
                name = str(getattr(row, "name", ""))
                expiry = str(getattr(row, "expiry", ""))
                try:
                    strike = round(float(getattr(row, "strike", 0) or 0), 2)
                except (TypeError, ValueError):
                    continue
                token = str(getattr(row, "token", ""))
                if not (name and expiry and strike > 0 and token):
                    continue
                token_index.setdefault((name, expiry, strike, opt), token)
                expiry_index.setdefault(name, set()).add(expiry)
        except Exception as exc:
            logger.warning("Instrument index build failed (%s) — falling back to scans", exc)

        self._token_index = token_index
        self._expiry_index = {k: sorted(v) for k, v in expiry_index.items()}
        logger.info(
            "✅ Instrument indexes: %d contracts, %d symbols",
            len(self._token_index), len(self._expiry_index),
        )

    @staticmethod
    def _expiry_variants(expiry: str) -> list[str]:
        """Return the 9-char and 7-char forms of an expiry (03NOV2026 / 03NOV26)."""
        expiry = str(expiry or "")
        out = [expiry]
        if len(expiry) == 9:
            out.append(expiry[:5] + expiry[7:])          # 03NOV2026 -> 03NOV26
        elif len(expiry) == 7:
            out.append(expiry[:5] + "20" + expiry[5:])   # 03NOV26   -> 03NOV2026
        return out

    def get_token(self, name: str, expiry_str: str, strike: float, option_type: str) -> str | None:
        """
        Look up token for a specific option contract (FAST: no background reloads).

        Args:
            name: Symbol name (e.g., 'NIFTY')
            expiry_str: Expiry in format '19FEB2026' (from Greeks API)
            strike: Strike price as float (e.g., 25500.0)
            option_type: 'CE' or 'PE'
        """
        # DO NOT reload here - causes blocking in token mapping loop
        # Background refresh runs separately on schedule

        if self.df is None or self.df.empty or not expiry_str:
            return None

        # Phase 1: O(1) path first (built once per instrument reload).
        try:
            normalized = round(float(strike), 2)
            opt = str(option_type).upper()
            for _exp in self._expiry_variants(expiry_str):
                tok = self._token_index.get((name, _exp, normalized, opt))
                if tok:
                    return tok
        except (TypeError, ValueError):
            pass

        try:
            # Greeks API: 19FEB2026
            # Scrip Master Expiry format is usually: 19FEB2026 (same)

            # Filter by name, strike, and option type
            # FIX #13: Normalize strike to same precision as loaded (divided by 100)
            normalized_strike = float(strike)
            mask = (
                (self.df["name"] == name)
                & (self.df["strike"] == normalized_strike)
                & (self.df["expiry"] == expiry_str)
            )

            # Refine by option type (check if symbol ends with PE/CE)
            matches = self.df[mask]
            if matches.empty:
                # Try adjusting expiry format if it's different (some use 19FEB26)
                short_expiry = expiry_str[:5] + expiry_str[7:]  # 19FEB26
                mask = (
                    (self.df["name"] == name)
                    & (self.df["strike"] == normalized_strike)
                    & (self.df["expiry"] == short_expiry)
                )
                matches = self.df[mask]

            if not matches.empty:
                # Disambiguate PE/CE using symbol suffix
                final_match = matches[matches["symbol"].str.endswith(option_type)]
                if not final_match.empty:
                    return str(final_match.iloc[0]["token"])

            return None

        except Exception as e:
            logger.debug(f"Token lookup failed for {name} {strike} {option_type}: {e}")
            return None

    def get_active_expiries(self, symbol: str) -> list[str]:
        """Returns a list of all active expiry dates for a symbol, sorted chronologically."""
        if self.df is None or self.df.empty:
            return []

        try:
            # Phase 1: use the prebuilt expiry index instead of filtering the
            # whole frame on every call (this runs per chain refresh + per API hit).
            expiries = self._expiry_index.get(symbol)
            if not expiries:
                matches = self.df[self.df["name"] == symbol]
                if matches.empty:
                    return []
                expiries = matches["expiry"].unique()

            # Sort chronologically. AngelOne format is DDMMMYYYY (e.g., 24FEB2026)
            # Need to convert to datetime for proper sorting
            def parse_expiry(exp):
                try:
                    return datetime.strptime(exp, "%d%b%Y")
                except Exception:
                    return datetime.max

            sorted_expiries = sorted(expiries, key=parse_expiry)

            # Filter out past expiries. Use IST (the exchange calendar), not the
            # host clock — the production box runs in UTC.
            today = datetime.now(pytz.timezone("Asia/Kolkata")).date()
            future_expiries = [e for e in sorted_expiries if parse_expiry(e).date() >= today]

            return future_expiries
        except Exception as e:
            logger.error(f"Error getting expiries: {e}")
            return []


# Singleton
_scrip_master = None


def get_scrip_master() -> ScripMaster:
    global _scrip_master
    if _scrip_master is None:
        _scrip_master = ScripMaster()
    return _scrip_master
