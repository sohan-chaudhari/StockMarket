import sys
import os
from pathlib import Path

# Ensure project root is on sys.path
_root = str(Path(__file__).parent.parent)
if _root not in sys.path:
    sys.path.insert(0, _root)

from scripts.server.auth import hash_password, get_db

def create_user():
    email = "e2e-trace-test@example.com"
    password = "E2eTestPass123!"
    full_name = "E2E Trace Test"
    
    password_hash = hash_password(password)
    
    with get_db() as conn:
        with conn.cursor() as cur:
            # Check if user exists
            cur.execute("SELECT user_id FROM users_auth WHERE email = %s", (email,))
            row = cur.fetchone()
            if row:
                print(f"User {email} already exists. Setting verified and updating password...")
                cur.execute(
                    "UPDATE users_auth SET password_hash = %s, is_verified = TRUE, is_active = TRUE WHERE email = %s",
                    (password_hash, email)
                )
            else:
                print(f"Creating user {email}...")
                cur.execute(
                    "INSERT INTO users_auth (full_name, email, password_hash, is_verified, is_active, role) VALUES (%s, %s, %s, TRUE, TRUE, 'viewer')",
                    (full_name, email, password_hash)
                )
            conn.commit()
            print("User database setup complete.")

if __name__ == "__main__":
    create_user()
