import json
import logging

import requests

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("test_stockedge")

BASE_URL = "https://api.stockedge.com/Api"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    "Referer": "https://web.stockedge.com/",
    "Accept": "application/json, text/plain, */*",
    "Origin": "https://web.stockedge.com",
}


def test_endpoint(name, url):
    logger.info(f"Testing {name}...")
    try:
        resp = requests.get(url, headers=HEADERS, timeout=10)
        logger.info(f"Status: {resp.status_code}")
        if resp.status_code == 200:
            data = resp.json()
            # Print first item as sample
            if isinstance(data, list) and len(data) > 0:
                logger.info(f"Sample data: {json.dumps(data[0], indent=2)}")
            else:
                logger.info(f"Response: {json.dumps(data, indent=2)[:500]}...")
            return True
        else:
            logger.error(f"Failed: {resp.text[:200]}")
            return False
    except Exception as e:
        logger.error(f"Error: {e}")
        return False


if __name__ == "__main__":
    endpoints = [
        ("Latest FII Summary", f"{BASE_URL}/FIIDashboardApi/GetLatestFIIActivities?lang=en"),
        (
            "FII Cash Provisional",
            f"{BASE_URL}/FIIDashboardApi/GetFIIDIIProvisional?FiiDiiType=fii&TimeSpan=D&lang=en",
        ),
        (
            "DII Cash Provisional",
            f"{BASE_URL}/FIIDashboardApi/GetFIIDIIProvisional?FiiDiiType=dii&TimeSpan=D&lang=en",
        ),
        (
            "Option Gross OI",
            f"{BASE_URL}/FoParticipantOpenInterestsDashboardApi/GetOptionGrossOIParticipantWise?foParticipantUnderlyingType=1&foOptionTypeEnum=1&lang=en",
        ),
    ]

    results = []
    for name, url in endpoints:
        results.append(test_endpoint(name, url))

    if all(results):
        logger.info("\n✅ ALL STOCKEDGE ENDPOINTS VERIFIED SUCCESSFULLY!")
    else:
        logger.error("\n❌ SOME ENDPOINTS FAILED.")
