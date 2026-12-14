"""
Standalone SSE Client Diagnostic with Auto-Authentication.
Connects directly to the running dashboard server's SSE stream and prints
every received event.

Usage:
    python scripts/diagnose_sse_client.py
"""

import sys
import json
import time
import requests

# Reconfigure stdout to utf-8 for Windows console emojis
if sys.stdout and hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

def get_auth_token():
    login_url = "http://localhost:5001/api/auth/login"
    credentials = {
        "email": "e2e-trace-test@example.com",
        "password": "E2eTestPass123!"
    }
    print("Attempting automatic authentication using E2E test user...")
    try:
        resp = requests.post(login_url, json=credentials, timeout=5)
        if resp.status_code == 200:
            token = resp.json().get("access_token")
            print("✅ Authentication successful!")
            return token
        else:
            print(f"⚠️ Login failed (HTTP {resp.status_code}): {resp.text.strip()}")
            return None
    except Exception as e:
        print(f"⚠️ Could not authenticate: {e}")
        return None

def run_client():
    url = "http://localhost:5001/api/price_stream?symbol=NIFTY"
    
    # Authenticate
    token = get_auth_token()
    
    headers = {
        "Accept": "text/event-stream",
        "Cache-Control": "no-cache",
    }
    
    if token:
        headers["Authorization"] = f"Bearer {token}"
        
    print(f"Connecting to SSE stream at {url}...")
    print("Make sure `python scripts/dashboard_server.py` is running in another terminal!")
    print("Press Ctrl+C to stop.\n")

    try:
        # Connect to stream
        response = requests.get(url, headers=headers, stream=True, timeout=30)
        
        if response.status_code != 200:
            print(f"❌ Connection failed with HTTP status code {response.status_code}")
            print(response.text)
            return
            
        print("✅ Connected! Waiting for SSE events...")
        print("=" * 80)
        
        for line in response.iter_lines():
            if line:
                line_str = line.decode('utf-8').strip()
                if line_str.startswith("data:"):
                    data_content = line_str[5:].strip()
                    try:
                        payload = json.loads(data_content)
                        print(f"\n[{time.strftime('%H:%M:%S')}] 🔔 RECEIVED SSE EVENT:")
                        print(json.dumps(payload, indent=4))
                        print("-" * 60)
                    except json.JSONDecodeError:
                        print(f"[{time.strftime('%H:%M:%S')}] 🔔 Raw Data: {data_content}")
                        
    except requests.exceptions.ConnectionError:
        print("\n❌ Connection error: Could not connect to http://localhost:5001.")
        print("Please verify that the dashboard server is active.")
    except KeyboardInterrupt:
        print("\nSSE client stopped by user.")

if __name__ == "__main__":
    run_client()
