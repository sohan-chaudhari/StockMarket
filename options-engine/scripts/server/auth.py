import html
import logging
import re
import secrets
import smtplib
import string
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from functools import wraps

import bcrypt
import hashlib
import jwt
from flask import jsonify, request
from psycopg2.extras import RealDictCursor

from src.utils.config import load_config

logger = logging.getLogger(__name__)

JWT_ALGORITHM = "HS256"
BCRYPT_ROUNDS = 12


def _get_config():
    cfg = load_config()
    auth_cfg = cfg.get("auth", {})
    email_cfg = cfg.get("email", {})
    db_cfg = cfg["database"]
    return auth_cfg, email_cfg, db_cfg


def _jwt_secret():
    secret = _get_config()[0].get("jwt_secret_key")
    if not secret or secret in ("dev-secret-change-in-production", "dev-jwt-secret-for-local-development-only-change-in-production"):
        raise RuntimeError(
            "JWT_SECRET_KEY is not set in config.yaml or .env. "
            "Generate one with: python -c \"import secrets; print(secrets.token_hex(32))\""
        )
    return secret


def _jwt_expiration():
    return int(_get_config()[0].get("jwt_expiration_hours", 24))


def _db_config():
    db = _get_config()[2]
    return {
        "host": db["host"],
        "database": db["database"],
        "user": db["user"],
        "password": db["password"],
        "port": db["port"],
    }


def get_db_connection():
    from src.database.db_manager import get_db_manager
    return get_db_manager().get_connection()


@contextmanager
def get_db():
    conn_or_ctx = get_db_connection()
    if hasattr(conn_or_ctx, "__enter__") and hasattr(conn_or_ctx, "__exit__") and type(conn_or_ctx).__name__ not in ('MagicMock', 'Mock'):
        with conn_or_ctx as conn:
            yield conn
    else:
        try:
            yield conn_or_ctx
        finally:
            try:
                conn_or_ctx.close()
            except Exception:
                pass


def init_auth_db():
    with get_db() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS users_auth (
                user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                full_name VARCHAR(255) NOT NULL,
                email VARCHAR(255) UNIQUE NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                role VARCHAR(50) NOT NULL DEFAULT 'viewer',
                is_verified BOOLEAN DEFAULT FALSE,
                is_active BOOLEAN DEFAULT TRUE,
                failed_login_attempts INTEGER DEFAULT 0,
                locked_until TIMESTAMP NULL,
                last_login TIMESTAMP NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                deleted_at TIMESTAMP NULL
            )
        """)
        cur.execute("CREATE INDEX IF NOT EXISTS idx_users_email ON users_auth(email)")
        cur.execute("""
            CREATE TABLE IF NOT EXISTS verification_tokens (
                token_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                user_id UUID NOT NULL REFERENCES users_auth(user_id) ON DELETE CASCADE,
                token_hash VARCHAR(255) NOT NULL,
                otp_code VARCHAR(6) NOT NULL,
                token_type VARCHAR(50) NOT NULL,
                expires_at TIMESTAMP NOT NULL,
                used BOOLEAN DEFAULT FALSE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS login_attempts (
                attempt_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                email VARCHAR(255) NOT NULL,
                ip_address VARCHAR(50) NOT NULL,
                user_agent TEXT,
                success BOOLEAN NOT NULL,
                failure_reason VARCHAR(255),
                attempted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS token_blacklist (
                token_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                token_jti VARCHAR(255) UNIQUE NOT NULL,
                blacklisted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS refresh_tokens (
                token_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                user_id UUID NOT NULL REFERENCES users_auth(user_id) ON DELETE CASCADE,
                token_hash VARCHAR(255) NOT NULL,
                expires_at TIMESTAMP NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        cur.execute("CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id)")
        cur.execute("ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS token_lookup VARCHAR(64)")
        cur.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_refresh_token_lookup "
            "ON refresh_tokens(token_lookup) WHERE token_lookup IS NOT NULL"
        )
        conn.commit()
    logger.info("Auth tables initialized")


def validate_password(password):
    if len(password) < 12:
        return False, "Password must be at least 12 characters long"
    if not re.search(r"[A-Z]", password):
        return False, "Password must contain at least one uppercase letter"
    if not re.search(r"[a-z]", password):
        return False, "Password must contain at least one lowercase letter"
    if not re.search(r"[0-9]", password):
        return False, "Password must contain at least one number"
    if not re.search(r'[!@#$%^&*(),.?":{}|<>]', password):
        return False, "Password must contain at least one special character"
    return True, "Password is valid"


def validate_email(email):
    pattern = r"^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$"
    return re.match(pattern, email) is not None


def hash_password(password):
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt(rounds=BCRYPT_ROUNDS)).decode()


def verify_password(password, password_hash):
    return bcrypt.checkpw(password.encode(), password_hash.encode())


def generate_token(length=32):
    return secrets.token_urlsafe(length)


def generate_otp():
    return "".join(secrets.choice(string.digits) for _ in range(6))


def hash_token(token):
    return bcrypt.hashpw(token.encode(), bcrypt.gensalt()).decode()


def verify_token(token, token_hash):
    return bcrypt.checkpw(token.encode(), token_hash.encode())


def _token_lookup_hash(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode()).hexdigest()


def generate_jwt_token(user_id, email, role="viewer"):
    payload = {
        "user_id": str(user_id),
        "email": email,
        "role": role,
        "exp": datetime.now(timezone.utc) + timedelta(hours=_jwt_expiration()),
        "iat": datetime.now(timezone.utc),
        "jti": secrets.token_urlsafe(32),
    }
    return jwt.encode(payload, _jwt_secret(), algorithm=JWT_ALGORITHM)


def decode_jwt_token(token):
    return jwt.decode(token, _jwt_secret(), algorithms=[JWT_ALGORITHM])


REFRESH_TOKEN_EXPIRY_DAYS = 7


def generate_refresh_token(user_id):
    raw = secrets.token_urlsafe(48)
    hashed = hash_token(raw)
    lookup = _token_lookup_hash(raw)
    expires = datetime.now(timezone.utc) + timedelta(days=REFRESH_TOKEN_EXPIRY_DAYS)
    with get_db() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "INSERT INTO refresh_tokens (user_id, token_hash, token_lookup, expires_at) VALUES (%s, %s, %s, %s)",
            (user_id, hashed, lookup, expires),
        )
        conn.commit()
    return raw


def validate_refresh_token(raw_token):
    if not raw_token:
        return None
    lookup = _token_lookup_hash(raw_token)
    with get_db() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        # O(1) fast path: SHA-256 index lookup
        cur.execute(
            "SELECT token_id, user_id, token_hash, expires_at FROM refresh_tokens "
            "WHERE token_lookup = %s AND expires_at > %s",
            (lookup, datetime.now(timezone.utc)),
        )
        row = cur.fetchone()
        if row:
            return dict(row) if verify_token(raw_token, row["token_hash"]) else None
        # O(n) fallback for legacy tokens without token_lookup (auto-expires within 7 days)
        cur.execute(
            "SELECT token_id, user_id, token_hash, expires_at FROM refresh_tokens "
            "WHERE token_lookup IS NULL AND expires_at > %s ORDER BY created_at DESC",
            (datetime.now(timezone.utc),),
        )
        for row in cur.fetchall():
            if verify_token(raw_token, row["token_hash"]):
                cur.execute(
                    "UPDATE refresh_tokens SET token_lookup = %s WHERE token_id = %s",
                    (lookup, row["token_id"]),
                )
                conn.commit()
                return dict(row)
    return None


def invalidate_refresh_token(token_id):
    with get_db() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("DELETE FROM refresh_tokens WHERE token_id = %s", (token_id,))
        conn.commit()


def invalidate_all_refresh_tokens(user_id):
    with get_db() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("DELETE FROM refresh_tokens WHERE user_id = %s", (user_id,))
        conn.commit()


def _cleanup_blacklist():
    try:
        with get_db() as conn:
            cur = conn.cursor()
            cur.execute("DELETE FROM token_blacklist WHERE blacklisted_at < NOW() - INTERVAL '24 hours'")
            conn.commit()
            deleted = cur.rowcount
            if deleted > 0:
                import logging
                logging.getLogger(__name__).info(f"Cleaned {deleted} expired blacklisted tokens")
    except Exception as e:
        import logging
        logging.getLogger(__name__).error(f"Blacklist cleanup failed: {e}")

def _cleanup_login_attempts():
    try:
        with get_db() as conn:
            cur = conn.cursor()
            cur.execute("DELETE FROM login_attempts WHERE attempted_at < NOW() - INTERVAL '90 days'")
            conn.commit()
            deleted = cur.rowcount
            if deleted > 0:
                import logging
                logging.getLogger(__name__).info(f"Cleaned {deleted} old login attempts")
    except Exception as e:
        import logging
        logging.getLogger(__name__).error(f"Login attempts cleanup failed: {e}")

# "Not revoked" answers are remembered briefly: every request otherwise paid a
# blacklist query (2 round trips; ~0.2-0.4 s against the remote options DB). A
# token revoked meanwhile is refused at most _JTI_CLEAR_TTL seconds later.
_JTI_CLEAR_TTL = 30.0
_jti_clear: dict = {}
_jti_lock = __import__("threading").Lock()


def _jti_recently_clear(jti) -> bool:
    import time as _t
    with _jti_lock:
        until = _jti_clear.get(jti)
        return until is not None and until > _t.monotonic()


def _remember_jti_clear(jti) -> None:
    import time as _t
    now = _t.monotonic()
    with _jti_lock:
        if len(_jti_clear) > 5000:
            for k in [k for k, v in _jti_clear.items() if v <= now]:
                _jti_clear.pop(k, None)
        _jti_clear[jti] = now + _JTI_CLEAR_TTL


def require_auth(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        token = request.headers.get("Authorization")
        if not token:
            return jsonify({"error": "Authentication required"}), 401
        try:
            if token.startswith("Bearer "):
                token = token[7:]
            data = decode_jwt_token(token)
            if not _jti_recently_clear(data["jti"]):
                with get_db() as conn:
                    cur = conn.cursor(cursor_factory=RealDictCursor)
                    cur.execute("SELECT 1 FROM token_blacklist WHERE token_jti = %s", (data["jti"],))
                    if cur.fetchone():
                        return jsonify({"error": "Token has been revoked"}), 401
                _remember_jti_clear(data["jti"])
            request.current_user = data
        except jwt.ExpiredSignatureError:
            return jsonify({"error": "Token has expired"}), 401
        except jwt.InvalidTokenError:
            return jsonify({"error": "Invalid token"}), 401
        except Exception:
            logger.exception("Auth error during request authentication")
            return jsonify({"error": "Authentication service unavailable"}), 503
        return f(*args, **kwargs)
    return decorated


def _email_cfg():
    return _get_config()[1]


def send_email(to_email, subject, html_content):
    try:
        cfg = _email_cfg()
        msg = MIMEMultipart("alternative")
        msg["Subject"] = subject
        msg["From"] = f"Leverage Corporation <{cfg['sender_email']}>"
        msg["To"] = to_email
        msg.attach(MIMEText(html_content, "html"))
        with smtplib.SMTP(cfg["smtp_server"], int(cfg["smtp_port"])) as server:
            server.starttls()
            server.login(cfg["sender_email"], cfg["sender_password"])
            server.send_message(msg)
        logger.info("Email sent to %s", to_email)
        return True
    except Exception as e:
        logger.error("Email send failed to %s: %s", to_email, e)
        return False


def _email_template(title, content_lines):
    lines = "\n".join(f"<p>{line}</p>" for line in content_lines)
    return f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
body{{font-family:Arial,sans-serif;background:#000;color:#fff;margin:0;padding:0}}
.container{{max-width:600px;margin:40px auto;background:#0a0a0a;border:1px solid #333;border-radius:8px;padding:40px}}
.logo{{text-align:center;margin-bottom:30px}}
.logo h1{{color:#fff;font-size:28px;margin:0}}
.content{{color:#e0e0e0;line-height:1.6}}
.button{{display:inline-block;background:#fff;color:#000;padding:14px 30px;text-decoration:none;border-radius:6px;font-weight:bold;margin:20px 0}}
.otp-box{{background:#1a1a1a;border:1px solid #333;padding:20px;text-align:center;margin:20px 0;border-radius:6px}}
.otp-code{{font-size:32px;letter-spacing:8px;font-weight:bold;color:#fff}}
.footer{{margin-top:30px;padding-top:20px;border-top:1px solid #333;color:#999;font-size:12px;text-align:center}}
.warning{{background:#2a1a1a;border-left:4px solid #ff4444;padding:15px;margin:20px 0}}
</style></head><body>
<div class="container"><div class="logo"><h1>Leverage Corporation</h1></div>
<div class="content">{lines}</div>
<div class="footer"><p>&copy; 2026 Leverage Corporation. All rights reserved.</p>
<p>This is an automated message, please do not reply.</p></div></div></body></html>"""


def _build_email(body_html):
    return _email_template("", [body_html])


def send_verification_email(email, name, token, otp):
    safe_name = html.escape(name)
    body = _build_email(f"""
<h2 style="color:#fff;">Verify Your Email Address</h2>
<p>Hello {safe_name},</p>
<p>Thank you for signing up! Please verify your email address.</p>
<h3 style="color:#fff;">Enter this Verification Code</h3>
<div class="otp-box"><div class="otp-code">{otp}</div>
<p style="margin:10px 0 0 0;color:#999;font-size:12px;">This code expires in 24 hours</p></div>
<p style="color:#999;font-size:13px;">If you didn't create an account, please ignore this email.</p>
""")
    return send_email(email, "Verify Your Email - Leverage Corporation", body)


def send_welcome_email(email, name):
    safe_name = html.escape(name)
    body = _build_email(f"""
<h2 style="color:#fff;">Welcome to Leverage Corporation!</h2>
<p>Dear {safe_name},</p>
<p>We're thrilled to have you join our community! Your account has been successfully verified
and you're all set to explore our platform.</p>
<p>If you have any questions or need assistance, our support team is always here to help.</p>
<p>Best regards,<br><strong>The Leverage Corporation Team</strong></p>
""")
    return send_email(email, "Welcome to Leverage Corporation", body)


def send_password_reset_email(email, name, otp):
    safe_name = html.escape(name)
    body = _build_email(f"""
<h2 style="color:#fff;">Password Reset Code</h2>
<p>Hello {safe_name},</p>
<p>We received a request to reset your password. Enter the code below in the app to create a new password:</p>
<div class="otp-box"><div class="otp-code">{otp}</div>
<p style="margin:10px 0 0 0;color:#999;font-size:12px;">This code expires in 1 hour</p></div>
<p style="color:#999;font-size:13px;">If you didn't request this, please ignore this email and ensure your account is secure.</p>
""")
    return send_email(email, "Password Reset Code - Leverage Corporation", body)


def send_password_reset_confirmation_email(email, name):
    safe_name = html.escape(name)
    body = _build_email(f"""
<h2 style="color:#fff;">Password Reset Successful</h2>
<p>Hello {safe_name},</p>
<p>Your password has been changed successfully. If you made this change, no further action is needed.</p>
<div class="warning"><p style="margin:0;"><strong>Didn't make this change?</strong></p>
<p style="margin:5px 0 0 0;">Please contact our support team immediately and secure your account.</p></div>
<p style="color:#999;font-size:13px;">This is an automated security notification from Leverage Corporation.</p>
""")
    return send_email(email, "Password Changed - Leverage Corporation", body)


def send_account_deleted_email(email, name):
    safe_name = html.escape(name)
    html_body = _build_email(f"""
<h2 style="color:#fff;">Account Deleted</h2>
<p>Dear {safe_name},</p>
<p>Your account has been successfully deleted. All your data has been permanently removed
from our systems.</p>
<p>If you ever change your mind, you can create a new account at any time.</p>
<p>Thank you for being a part of Leverage Corporation. We wish you all the best!</p>
<p>Warm regards,<br><strong>The Leverage Corporation Team</strong></p>
""")
    return send_email(email, "Goodbye from Leverage Corporation", html_body)


def log_login_attempt(email, success, failure_reason=None):
    try:
        with get_db() as conn:
            cur = conn.cursor(cursor_factory=RealDictCursor)
            ip = request.remote_addr if request else "unknown"
            ua = request.headers.get("User-Agent") if request else None
            cur.execute(
                "INSERT INTO login_attempts (email, ip_address, user_agent, success, failure_reason) VALUES (%s, %s, %s, %s, %s)",
                (email, ip, ua, success, failure_reason),
            )
            conn.commit()
    except Exception as e:
        logger.error("Failed to log login attempt: %s", e)
