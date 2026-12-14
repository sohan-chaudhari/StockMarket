import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

import time

from src.api.angelone_client import get_angel_client


def diagnose():
    print("=" * 60)
    print("GREEKS API DIAGNOSTIC TOOL")
    print("=" * 60)

    try:
        client = get_angel_client()
        if not client.is_connected:
            client.login()

        print(f"Client Init: {'SUCCESS' if client.smart_api else 'FAILED'}")
        if not client.smart_api:
            print(
                f"Auth Token: {client.auth_token[:10]}..."
                if client.auth_token
                else "Auth Token: NONE"
            )
            print("Error: Could not initialize AngelOne client. Check config/config.yaml")
            return
    except Exception as e:
        print(f"Error during client initialization: {e}")
        import traceback

        traceback.print_exc()
        return

    symbol = "NIFTY"
    expiries = client.get_active_expiries(symbol)

    print(f"Target Symbol: {symbol}")
    print(f"Active Expiries (ScripMaster): {expiries[:5]}")
    print("-" * 60)

    for exp in expiries[:5]:
        try:
            # Phase 45: Try native SDK GET OI DATA instead
            print(f"Testing OI Data for: {exp}...")
            oi_data = client.smart_api.getOIData({"name": symbol, "expirydate": exp})
            print(f"  OI Status: {oi_data.get('status')}")
            print(f"  OI Message: {oi_data.get('message')}")

            # Phase 45: Try native SDK method instead of manual requests
            print(f"Testing Greeks for: {exp}...")
            data = client.smart_api.optionGreek({"name": symbol, "expirydate": exp})

            print(f"  Greeks Status: {data.get('status')}")
            print(f"  Greeks Message: {data.get('message')}")

            if data.get("status"):
                greeks = data.get("data", [])
                print(f"  Contracts Found: {len(greeks)}")
                if len(greeks) > 0:
                    print(f"  SUCCESS: Found Greeks for {exp} via SDK")
                else:
                    print("  EMPTY: No data returned in list.")
            else:
                print(f"  Error Response: {data}")
        except Exception as e:
            print(f"  Exception: {e}")
        print("-" * 60)
        time.sleep(2.0)  # Rate limit safety


if __name__ == "__main__":
    diagnose()
