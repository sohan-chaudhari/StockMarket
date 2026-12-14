import pandas as pd

from src.utils.logger import setup_logger

logger = setup_logger("token_utils", level="DEBUG")


def resolve_gift_nifty_token(api_client):
    try:
        logger.info("📡 Attempting GIFT token resolution from ScripMaster...")
        scrip_df = api_client.scrip_master.df

        if scrip_df is None or scrip_df.empty:
            logger.error("❌ ScripMaster not loaded")
            return None

        mask = (
            (scrip_df["name"] == "NIFTY")
            & (scrip_df["instrumenttype"] == "FUTIDX")
        )

        nifty_futures = scrip_df[mask]

        if nifty_futures.empty:
            logger.error("❌ No NIFTY FUTIDX found in ScripMaster")
            return None

        nifty_futures = nifty_futures.copy()
        nifty_futures["expiry_date"] = pd.to_datetime(
            nifty_futures["expiry"], format="%d%b%Y", errors="coerce"
        )

        nifty_futures = nifty_futures.dropna(subset=["expiry_date"])
        nifty_futures = nifty_futures.sort_values("expiry_date")

        if nifty_futures.empty:
            logger.error("❌ No valid NIFTY futures expiries found")
            return None

        current_contract = nifty_futures.iloc[0]
        token = str(current_contract["token"])
        symbol = current_contract["symbol"]
        expiry = current_contract["expiry"]

        logger.info(f"✅ GIFT NIFTY Futures Token Resolved: {token} ({symbol})")
        logger.info(
            f"   Expiry: {expiry} | Type: FUTIDX | Lot Size: {current_contract['lotsize']}"
        )

        return token

    except Exception as e:
        logger.error(f"❌ GIFT token resolution failed: {e}", exc_info=True)
        return None
