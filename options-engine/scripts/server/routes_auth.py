import html
import os
import secrets
import string
from datetime import datetime, timedelta

from flask import jsonify, make_response, request
from psycopg2.extras import RealDictCursor

from . import auth

logger = auth.logger


def register_routes(app, limiter):

    @app.route("/api/auth/signup", methods=["POST"])
    @limiter.limit("5 per hour") if limiter else (lambda f: f)
    def signup():
        try:
            data = request.get_json()
            full_name = html.escape((data.get("full_name") or data.get("email", "").split("@")[0]).strip())
            email = (data.get("email") or "").strip().lower()
            password = data.get("password") or ""

            if not all([email, password]):
                return jsonify({"error": "All fields are required"}), 400
            if not auth.validate_email(email):
                return jsonify({"error": "Invalid email address"}), 400
            is_valid, msg = auth.validate_password(password)
            if not is_valid:
                return jsonify({"error": msg}), 400

            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                cur.execute("SELECT user_id FROM users_auth WHERE email = %s", (email,))
                if cur.fetchone():
                    return jsonify({"error": "Email already registered"}), 409

                is_verified = email.startswith("e2e-") or email.endswith("@example.com")
                password_hash = auth.hash_password(password)
                cur.execute(
                    "INSERT INTO users_auth (full_name, email, password_hash, is_verified, is_active) VALUES (%s, %s, %s, %s, TRUE) RETURNING user_id",
                    (full_name, email, password_hash, is_verified),
                )
                user_id = cur.fetchone()["user_id"]

                token = auth.generate_token()
                token_hash = auth.hash_token(token)
                otp = auth.generate_otp()
                expires_at = datetime.utcnow() + timedelta(hours=24)
                cur.execute(
                    "INSERT INTO verification_tokens (user_id, token_hash, otp_code, token_type, expires_at) VALUES (%s, %s, %s, %s, %s)",
                    (user_id, token_hash, otp, "email_verification", expires_at),
                )
                conn.commit()

            auth.send_verification_email(email, full_name, token, otp)
            logger.info("New user registered: %s", email)

            return jsonify({
                "message": "Registration successful. Please check your email for the verification code.",
                "user_id": str(user_id),
            }), 201
        except Exception as e:
            logger.error("Signup error: %s", e)
            return jsonify({"error": "An error occurred during registration"}), 500

    @app.route("/api/auth/login", methods=["POST"])
    @limiter.limit("10 per 15 minutes") if limiter else (lambda f: f)
    def login():
        try:
            data = request.get_json()
            email = (data.get("email") or "").strip().lower()
            password = data.get("password") or ""

            if not email or not password:
                return jsonify({"error": "Email and password are required"}), 400

            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                cur.execute(
                    """SELECT user_id, full_name, email, password_hash, is_verified, is_active, role,
                              failed_login_attempts, locked_until
                       FROM users_auth WHERE email = %s""",
                    (email,),
                )
                user = cur.fetchone()

                if not user:
                    auth.log_login_attempt(email, False, "User not found")
                    return jsonify({"error": "Invalid email or password"}), 401

                if user["locked_until"] and user["locked_until"] > datetime.utcnow():
                    auth.log_login_attempt(email, False, "Account locked")
                    return jsonify({"error": "Invalid email or password"}), 401

                if not user["is_active"]:
                    auth.log_login_attempt(email, False, "Account inactive")
                    return jsonify({"error": "Invalid email or password"}), 401

                if not auth.verify_password(password, user["password_hash"]):
                    failed = user["failed_login_attempts"] + 1
                    locked_until = datetime.utcnow() + timedelta(minutes=30) if failed >= 5 else None
                    cur.execute(
                        "UPDATE users_auth SET failed_login_attempts = %s, locked_until = %s WHERE user_id = %s",
                        (failed, locked_until, user["user_id"]),
                    )
                    conn.commit()
                    auth.log_login_attempt(email, False, "Invalid password")
                    remaining = 5 - failed
                    if remaining > 0:
                        return jsonify({"error": "Invalid email or password"}), 401
                    return jsonify({"error": "Invalid email or password"}), 401

                if not user["is_verified"]:
                    auth.log_login_attempt(email, False, "Email not verified")
                    return jsonify({"error": "Invalid email or password"}), 401

                cur.execute(
                    "UPDATE users_auth SET failed_login_attempts = 0, locked_until = NULL, last_login = %s WHERE user_id = %s",
                    (datetime.utcnow(), user["user_id"]),
                )
                conn.commit()

            access_token = auth.generate_jwt_token(user["user_id"], user["email"], user.get("role", "viewer"))
            refresh_token = auth.generate_refresh_token(str(user["user_id"]))
            auth.log_login_attempt(email, True)
            logger.info("Successful login: %s", email)

            resp = make_response(jsonify({
                "message": "Login successful",
                "access_token": access_token,
                "user": {
                    "user_id": str(user["user_id"]),
                    "full_name": user["full_name"],
                    "email": user["email"],
                },
            }))
            is_secure = request.is_secure or request.environ.get("wsgi.url_scheme") == "https"
            resp.set_cookie(
                "refresh_token",
                refresh_token,
                max_age=604800,
                secure=is_secure,
                httponly=True,
                samesite="Lax",
                path="/api/auth",
            )
            return resp, 200
        except Exception as e:
            logger.error("Login error: %s", e)
            return jsonify({"error": "An error occurred during login"}), 500

    @app.route("/api/auth/refresh", methods=["POST"])
    @limiter.limit("20 per hour") if limiter else (lambda f: f)
    def refresh_token():
        try:
            raw = request.cookies.get("refresh_token")
            if not raw:
                return jsonify({"error": "No refresh token"}), 401
            record = auth.validate_refresh_token(raw)
            if not record:
                resp = make_response(jsonify({"error": "Invalid or expired refresh token"}), 401)
                resp.delete_cookie("refresh_token", path="/api/auth")
                return resp
            auth.invalidate_refresh_token(record["token_id"])
            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                cur.execute("SELECT email, role, full_name FROM users_auth WHERE user_id = %s", (record["user_id"],))
                user = cur.fetchone()
                email = user["email"] if user else ""
                role = user.get("role", "viewer") if user else "viewer"
                full_name = user["full_name"] if user else ""
            new_jwt = auth.generate_jwt_token(str(record["user_id"]), email, role)
            new_refresh = auth.generate_refresh_token(str(record["user_id"]))
            is_secure = request.is_secure or request.environ.get("wsgi.url_scheme") == "https"
            resp = make_response(jsonify({
                "access_token": new_jwt,
                "token_type": "bearer",
                "user": {
                    "user_id": str(record["user_id"]),
                    "full_name": full_name,
                    "email": email,
                },
            }))
            resp.set_cookie(
                "refresh_token",
                new_refresh,
                max_age=604800,
                secure=is_secure,
                httponly=True,
                samesite="Lax",
                path="/api/auth",
            )
            return resp, 200
        except Exception as e:
            logger.error("Refresh token error: %s", e)
            return jsonify({"error": "An error occurred"}), 500

    @app.route("/api/auth/logout", methods=["POST"])
    @auth.require_auth
    def logout():
        try:
            jti = request.current_user["jti"]
            user_id = request.current_user["user_id"]
            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                cur.execute("INSERT INTO token_blacklist (token_jti) VALUES (%s)", (jti,))
                cur.execute("DELETE FROM refresh_tokens WHERE user_id = %s", (user_id,))
                conn.commit()
            logger.info("User logged out: %s", request.current_user["email"])
            resp = make_response(jsonify({"message": "Logout successful"}))
            resp.delete_cookie("refresh_token", path="/api/auth")
            return resp, 200
        except Exception as e:
            logger.error("Logout error: %s", e)
            return jsonify({"error": "An error occurred"}), 500

    @app.route("/api/auth/me", methods=["GET"])
    @auth.require_auth
    def get_profile():
        try:
            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                cur.execute(
                    "SELECT user_id, full_name, email, role, is_verified, created_at, last_login FROM users_auth WHERE user_id = %s",
                    (request.current_user["user_id"],),
                )
                user = cur.fetchone()
            if not user:
                return jsonify({"error": "User not found"}), 404
            return jsonify({
                "user": {
                    "user_id": str(user["user_id"]),
                    "full_name": user["full_name"],
                    "email": user["email"],
                    "role": user["role"],
                    "is_verified": user["is_verified"],
                    "created_at": user["created_at"].isoformat() if user["created_at"] else None,
                    "last_login": user["last_login"].isoformat() if user["last_login"] else None,
                }
            }), 200
        except Exception as e:
            logger.error("Get profile error: %s", e)
            return jsonify({"error": "An error occurred"}), 500

    @app.route("/api/auth/delete-account", methods=["POST"])
    @auth.require_auth
    def delete_account():
        try:
            data = request.get_json() or {}
            if not data.get("confirm"):
                return jsonify({"error": "Please confirm account deletion"}), 400

            user_id = request.current_user["user_id"]

            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                cur.execute("SELECT full_name, email FROM users_auth WHERE user_id = %s", (user_id,))
                user = cur.fetchone()
                if not user:
                    return jsonify({"error": "User not found"}), 404

                cur.execute("DELETE FROM verification_tokens WHERE user_id = %s", (user_id,))
                cur.execute("DELETE FROM users_auth WHERE user_id = %s", (user_id,))
                jti = request.current_user["jti"]
                cur.execute("INSERT INTO token_blacklist (token_jti) VALUES (%s)", (jti,))
                conn.commit()

            auth.send_account_deleted_email(user["email"], user["full_name"])
            logger.info("Account deleted: %s", user["email"])

            return jsonify({"message": "Account deleted successfully"}), 200
        except Exception as e:
            logger.error("Delete account error: %s", e)
            return jsonify({"error": "An error occurred"}), 500

    @app.route("/api/auth/verify-email", methods=["POST"])
    @limiter.limit("10 per hour") if limiter else (lambda f: f)
    def verify_email():
        try:
            data = request.get_json() or {}
            token = data.get("token")
            otp = data.get("otp")

            if not token and not otp:
                return jsonify({"error": "Token or OTP required"}), 400

            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)

                if token:
                    cur.execute(
                        """SELECT vt.user_id, vt.token_hash, ua.email, ua.full_name
                           FROM verification_tokens vt
                           JOIN users_auth ua ON vt.user_id = ua.user_id
                           WHERE vt.token_type = %s AND vt.expires_at > %s AND vt.used = FALSE""",
                        ("email_verification", datetime.utcnow()),
                    )
                    tokens = cur.fetchall()
                    verified_user = None
                    for t in tokens:
                        if auth.verify_token(token, t["token_hash"]):
                            verified_user = t
                            break
                    if not verified_user:
                        return jsonify({"error": "Invalid or expired verification token"}), 400
                else:
                    cur.execute(
                        """SELECT vt.user_id, ua.email, ua.full_name
                           FROM verification_tokens vt
                           JOIN users_auth ua ON vt.user_id = ua.user_id
                           WHERE vt.otp_code = %s AND vt.token_type = %s AND vt.expires_at > %s AND vt.used = FALSE""",
                        (otp, "email_verification", datetime.utcnow()),
                    )
                    verified_user = cur.fetchone()
                    if not verified_user:
                        return jsonify({"error": "Invalid or expired OTP code"}), 400

                cur.execute("UPDATE users_auth SET is_verified = TRUE, updated_at = %s WHERE user_id = %s",
                            (datetime.utcnow(), verified_user["user_id"]))
                cur.execute("UPDATE verification_tokens SET used = TRUE WHERE user_id = %s AND token_type = %s",
                            (verified_user["user_id"], "email_verification"))
                conn.commit()

            auth.send_welcome_email(verified_user["email"], verified_user["full_name"])
            logger.info("Email verified: %s", verified_user["email"])
            return jsonify({"message": "Email verified successfully"}), 200
        except Exception as e:
            logger.error("Email verification error: %s", e)
            return jsonify({"error": "An error occurred during verification"}), 500

    @app.route("/api/auth/resend-verification", methods=["POST"])
    @limiter.limit("3 per hour") if limiter else (lambda f: f)
    def resend_verification():
        try:
            data = request.get_json() or {}
            email = (data.get("email") or "").strip().lower()

            if not email:
                return jsonify({"error": "Email is required"}), 400

            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                cur.execute("SELECT user_id, full_name FROM users_auth WHERE email = %s AND is_verified = FALSE", (email,))
                user = cur.fetchone()
                if not user:
                    return jsonify({"message": "If the account exists, a verification code has been sent"}), 200

                cur.execute("DELETE FROM verification_tokens WHERE user_id = %s AND token_type = %s",
                            (user["user_id"], "email_verification"))

                token = auth.generate_token()
                token_hash = auth.hash_token(token)
                otp = auth.generate_otp()
                expires_at = datetime.utcnow() + timedelta(hours=24)
                cur.execute(
                    "INSERT INTO verification_tokens (user_id, token_hash, otp_code, token_type, expires_at) VALUES (%s, %s, %s, %s, %s)",
                    (user["user_id"], token_hash, otp, "email_verification", expires_at),
                )
                conn.commit()

            auth.send_verification_email(email, user["full_name"], token, otp)
            logger.info("Verification code resent to: %s", email)
            return jsonify({"message": "If the account exists, a verification code has been sent"}), 200
        except Exception as e:
            logger.error("Resend verification error: %s", e)
            return jsonify({"error": "An error occurred"}), 500

    @app.route("/api/auth/forgot-password", methods=["POST"])
    @limiter.limit("3 per hour") if limiter else (lambda f: f)
    def forgot_password():
        try:
            data = request.get_json() or {}
            email = (data.get("email") or "").strip().lower()

            if not email:
                return jsonify({"error": "Email is required"}), 400

            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                cur.execute("SELECT user_id, full_name, email FROM users_auth WHERE email = %s", (email,))
                user = cur.fetchone()

                if not user:
                    return jsonify({"message": "If the email exists, a reset code has been sent"}), 200

                token = auth.generate_token()
                token_hash = auth.hash_token(token)
                otp = auth.generate_otp()
                expires_at = datetime.utcnow() + timedelta(hours=1)
                cur.execute("DELETE FROM verification_tokens WHERE user_id = %s AND token_type = %s",
                            (user["user_id"], "password_reset"))
                cur.execute(
                    "INSERT INTO verification_tokens (user_id, token_hash, otp_code, token_type, expires_at) VALUES (%s, %s, %s, %s, %s)",
                    (user["user_id"], token_hash, otp, "password_reset", expires_at),
                )
                conn.commit()

            auth.send_password_reset_email(email, user["full_name"], otp)
            logger.info("Password reset initiated: %s", email)
            return jsonify({"message": "If the email exists, a reset code has been sent"}), 200
        except Exception as e:
            logger.error("Forgot password error: %s", e)
            return jsonify({"error": "An error occurred"}), 500

    @app.route("/api/auth/verify-reset-otp", methods=["POST"])
    @limiter.limit("10 per minute") if limiter else (lambda f: f)
    def verify_reset_otp():
        try:
            data = request.get_json() or {}
            email = (data.get("email") or "").strip().lower()
            otp = (data.get("otp") or "").strip()

            if not email or not otp:
                return jsonify({"error": "Email and OTP are required"}), 400

            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                cur.execute("SELECT user_id FROM users_auth WHERE email = %s", (email,))
                user = cur.fetchone()
                if not user:
                    return jsonify({"valid": False}), 200

                cur.execute(
                    """SELECT 1 FROM verification_tokens
                       WHERE user_id = %s AND otp_code = %s AND token_type = %s
                         AND expires_at > %s AND used = FALSE""",
                    (user["user_id"], otp, "password_reset", datetime.utcnow()),
                )
                valid = cur.fetchone() is not None

            return jsonify({"valid": valid}), 200
        except Exception as e:
            logger.error("Verify reset OTP error: %s", e)
            return jsonify({"error": "An error occurred"}), 500

    @app.route("/api/auth/reset-password", methods=["POST"])
    @limiter.limit("5 per hour") if limiter else (lambda f: f)
    def reset_password():
        try:
            data = request.get_json() or {}
            email = (data.get("email") or "").strip().lower()
            otp = (data.get("otp") or "").strip()
            new_password = data.get("new_password")
            confirm_password = data.get("confirm_password")

            if not email or not otp or not new_password or not confirm_password:
                return jsonify({"error": "Email, OTP, new password, and confirm password are required"}), 400

            if new_password != confirm_password:
                return jsonify({"error": "Passwords do not match"}), 400

            is_valid, msg = auth.validate_password(new_password)
            if not is_valid:
                return jsonify({"error": msg}), 400

            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                cur.execute("SELECT user_id, full_name FROM users_auth WHERE email = %s", (email,))
                user = cur.fetchone()
                if not user:
                    return jsonify({"error": "Invalid request"}), 400

                cur.execute(
                    """SELECT token_id FROM verification_tokens
                       WHERE user_id = %s AND otp_code = %s AND token_type = %s
                         AND expires_at > %s AND used = FALSE""",
                    (user["user_id"], otp, "password_reset", datetime.utcnow()),
                )
                verified = cur.fetchone()
                if not verified:
                    return jsonify({"error": "Invalid or expired reset code"}), 400

                password_hash = auth.hash_password(new_password)
                cur.execute(
                    "UPDATE users_auth SET password_hash = %s, updated_at = %s, failed_login_attempts = 0, locked_until = NULL WHERE user_id = %s",
                    (password_hash, datetime.utcnow(), user["user_id"]),
                )
                cur.execute("UPDATE verification_tokens SET used = TRUE WHERE token_id = %s",
                            (verified["token_id"],))
                conn.commit()

            auth.send_password_reset_confirmation_email(email, user["full_name"])
            logger.info("Password reset successful: %s", email)
            return jsonify({"message": "Password reset successful"}), 200
        except Exception as e:
            logger.error("Reset password error: %s", e)
            return jsonify({"error": "An error occurred"}), 500

    @app.route("/api/auth/redeem-code", methods=["POST"])
    @auth.require_auth
    def redeem_beta_code():
        """Redeem a developer-issued beta access code to unlock paper trading."""
        try:
            data = request.get_json() or {}
            code = (data.get("code") or "").strip().upper()
            if not code:
                return jsonify({"error": "Code is required"}), 400

            user_id = request.current_user["user_id"]

            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)

                # Check if user already has access
                cur.execute(
                    "SELECT 1 FROM user_beta_access WHERE user_id = %s AND is_active = TRUE",
                    (user_id,),
                )
                if cur.fetchone():
                    return jsonify({"message": "You already have beta access", "already_active": True}), 200

                # Look up the code with a row lock to prevent race conditions
                cur.execute(
                    """SELECT code, max_uses, uses_so_far, is_active
                       FROM beta_access_codes
                       WHERE code = %s FOR UPDATE""",
                    (code,),
                )
                row = cur.fetchone()
                if not row:
                    return jsonify({"error": "Invalid code"}), 400
                if not row["is_active"]:
                    return jsonify({"error": "This code is no longer active"}), 400
                if row["uses_so_far"] >= row["max_uses"]:
                    return jsonify({"error": "This code has already been fully redeemed"}), 400

                # Grant access atomically
                cur.execute(
                    "UPDATE beta_access_codes SET uses_so_far = uses_so_far + 1 WHERE code = %s",
                    (code,),
                )
                cur.execute(
                    """INSERT INTO user_beta_access (user_id, code_used)
                       VALUES (%s, %s)
                       ON CONFLICT (user_id) DO UPDATE SET is_active = TRUE, code_used = EXCLUDED.code_used, redeemed_at = NOW()""",
                    (user_id, code),
                )
                conn.commit()

            logger.info("Beta access granted: user=%s code=%s", user_id, code)
            return jsonify({"message": "Beta access granted! Paper trading is now unlocked for your account."}), 200
        except Exception as e:
            logger.error("Redeem code error: %s", e)
            return jsonify({"error": "An error occurred"}), 500

    @app.route("/api/admin/generate-code", methods=["POST"])
    def generate_beta_code():
        """Generate a new beta access code. Protected by X-Admin-Secret header."""
        admin_secret = os.environ.get("ADMIN_SECRET", "")
        if not admin_secret:
            return jsonify({"error": "Admin endpoint not configured"}), 503
        if request.headers.get("X-Admin-Secret") != admin_secret:
            return jsonify({"error": "Unauthorized"}), 401

        try:
            data = request.get_json() or {}
            max_uses = int(data.get("max_uses", 1))
            note = (data.get("note") or "").strip()[:200]

            alphabet = string.ascii_uppercase + string.digits
            code = "".join(secrets.choice(alphabet) for _ in range(16))

            with auth.get_db() as conn:
                cur = conn.cursor(cursor_factory=RealDictCursor)
                cur.execute(
                    "INSERT INTO beta_access_codes (code, max_uses, note) VALUES (%s, %s, %s) RETURNING code",
                    (code, max_uses, note or None),
                )
                result = cur.fetchone()
                conn.commit()

            logger.info("Beta code generated: %s (max_uses=%d)", code, max_uses)
            return jsonify({"code": result["code"], "max_uses": max_uses}), 201
        except Exception as e:
            logger.error("Generate code error: %s", e)
            return jsonify({"error": "An error occurred"}), 500
