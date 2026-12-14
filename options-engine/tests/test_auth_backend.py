from datetime import datetime
from unittest.mock import MagicMock, patch

import jwt as pyjwt
import pytest
from flask import Flask

pytestmark = pytest.mark.auth


# ── Helper: a cursor mock that returns sequential values on fetchone ─────────

class SeqCursor:
    """A cursor mock that yields preset results on each fetchone/fetchall call."""
    def __init__(self, seq=None):
        self.seq = list(seq) if seq else []
        self.idx = 0
        self.executed = []

    def execute(self, query, params=None):
        self.executed.append((query, params))

    def fetchone(self):
        if self.idx < len(self.seq):
            v = self.seq[self.idx]
            self.idx += 1
            return v
        return None

    def fetchall(self):
        if self.idx < len(self.seq):
            v = self.seq[self.idx]
            self.idx += 1
            return v if isinstance(v, list) else []
        return []

    def close(self):
        pass

    def __iter__(self):
        return self


def make_conn(seq):
    c = SeqCursor(seq)
    conn = MagicMock()
    conn.cursor.return_value = c
    return conn


# ── Fixtures ──────────────────────────────────────────────────────────────────

@pytest.fixture
def empty_db():
    """Default mock connection — no existing data, no results."""
    return make_conn([])


@pytest.fixture
def auth_app(empty_db):
    """Flask app with auth routes; DB, bcrypt, and email mocked."""
    import scripts.server.auth as m

    with (
        patch.object(m, "get_db_connection", return_value=empty_db),
        patch.object(m, "init_auth_db"),
        patch.object(m, "verify_password", return_value=True),
        patch.object(m, "hash_password", return_value="$2b$12$fakehash"),
        patch.object(m, "hash_token", return_value="fake-token-hash"),
        patch.object(m, "verify_token", return_value=True),
        patch.object(m, "generate_token", return_value="test-generated-token"),
        patch.object(m, "generate_otp", return_value="123456"),
        patch.object(m, "send_verification_email"),
        patch.object(m, "send_welcome_email"),
        patch.object(m, "send_password_reset_email"),
        patch.object(m, "send_account_deleted_email"),
        patch.object(m, "log_login_attempt"),
    ):
        from scripts.server.routes_auth import register_routes
        app = Flask(__name__)
        register_routes(app, limiter=None)
        yield app


@pytest.fixture
def valid_token():
    """Real JWT for require_auth tests."""
    from scripts.server.auth import generate_jwt_token
    return generate_jwt_token("test-user-id", "test@example.com")


# ── Unit: validate_password ───────────────────────────────────────────────────

class TestValidatePassword:
    def test_valid_password(self):
        from scripts.server.auth import validate_password
        ok, _ = validate_password("ValidPass123!$")
        assert ok is True

    def test_too_short(self):
        from scripts.server.auth import validate_password
        ok, msg = validate_password("Sh1!a")
        assert ok is False
        assert "12" in msg

    def test_missing_upper(self):
        from scripts.server.auth import validate_password
        ok, msg = validate_password("lowercase123!$")
        assert ok is False
        assert "uppercase" in msg

    def test_missing_lower(self):
        from scripts.server.auth import validate_password
        ok, msg = validate_password("UPPERCASE123!$")
        assert ok is False
        assert "lowercase" in msg

    def test_missing_digit(self):
        from scripts.server.auth import validate_password
        ok, msg = validate_password("NoDigitsHere!$Aa")
        assert ok is False
        assert "number" in msg

    def test_missing_special(self):
        from scripts.server.auth import validate_password
        ok, msg = validate_password("NoSpecialChar1Aa")
        assert ok is False
        assert "special" in msg


# ── Unit: validate_email ──────────────────────────────────────────────────────

class TestValidateEmail:
    def test_valid(self):
        from scripts.server.auth import validate_email
        assert validate_email("test@example.com") is True

    def test_invalid(self):
        from scripts.server.auth import validate_email
        assert validate_email("not-an-email") is False

    def test_empty(self):
        from scripts.server.auth import validate_email
        assert validate_email("") is False


# ── Unit: password hashing ────────────────────────────────────────────────────

class TestHashPassword:
    def test_hash_and_verify_roundtrip(self):
        from scripts.server.auth import hash_password, verify_password
        pw = "TestPass123!$"
        h = hash_password(pw)
        assert h != pw
        assert verify_password(pw, h) is True

    def test_wrong_password_fails(self):
        from scripts.server.auth import hash_password, verify_password
        h = hash_password("CorrectPass123!$")
        assert verify_password("WrongPass123!$", h) is False


# ── Unit: JWT ─────────────────────────────────────────────────────────────────

class TestJWT:
    def test_generate_and_decode(self):
        import uuid

        from scripts.server.auth import decode_jwt_token, generate_jwt_token
        uid = str(uuid.uuid4())
        email = "test@example.com"
        token = generate_jwt_token(uid, email)
        payload = decode_jwt_token(token)
        assert payload["user_id"] == uid
        assert payload["email"] == email
        assert "jti" in payload

    def test_expired_token_raises(self):
        from scripts.server.auth import _jwt_secret, decode_jwt_token
        secret = _jwt_secret()
        token = pyjwt.encode({
            "user_id": "test", "email": "t@t.com", "jti": "x",
            "exp": datetime.utcnow() - __import__("datetime").timedelta(hours=1),
        }, secret, algorithm="HS256")
        with pytest.raises(pyjwt.ExpiredSignatureError):
            decode_jwt_token(token)

    def test_invalid_signature_raises(self):
        from scripts.server.auth import decode_jwt_token
        token = pyjwt.encode({
            "user_id": "test", "email": "t@t.com", "jti": "x",
            "exp": 9999999999,
        }, "wrong-secret", algorithm="HS256")
        with pytest.raises(pyjwt.InvalidSignatureError):
            decode_jwt_token(token)


# ── Unit: token hashing ───────────────────────────────────────────────────────

class TestTokenHashing:
    def test_hash_and_verify_roundtrip(self):
        from scripts.server.auth import hash_token, verify_token
        data = "test-data"
        h = hash_token(data)
        assert verify_token(data, h) is True

    def test_wrong_data_fails(self):
        from scripts.server.auth import hash_token, verify_token
        h = hash_token("correct")
        assert verify_token("wrong", h) is False


# ── Unit: init_auth_db SQL generation ─────────────────────────────────────────

class TestInitAuthDb:
    def test_creates_all_four_tables(self):
        import scripts.server.auth as m
        conn = MagicMock()
        cur = MagicMock()
        conn.cursor.return_value = cur
        with patch.object(m, "get_db_connection", return_value=conn):
            m.init_auth_db()
        calls = [c[0][0] for c in cur.execute.call_args_list]
        assert any("CREATE TABLE IF NOT EXISTS users_auth" in c for c in calls)
        assert any("CREATE TABLE IF NOT EXISTS verification_tokens" in c for c in calls)
        assert any("CREATE TABLE IF NOT EXISTS login_attempts" in c for c in calls)
        assert any("CREATE TABLE IF NOT EXISTS token_blacklist" in c for c in calls)


# ── Route: signup ─────────────────────────────────────────────────────────────

class TestSignupRoute:
    def test_signup_success(self, auth_app):
        import scripts.server.auth as m
        # Override get_db_connection for this test to return a conn that
        # yields the INSERT result
        conn = make_conn([
            None,                            # SELECT existing user → none
            {"user_id": "new-uuid-12345"},    # INSERT RETURNING user_id
        ])
        with patch.object(m, "get_db_connection", return_value=conn):
            with auth_app.test_client() as client:
                resp = client.post("/api/auth/signup", json={
                    "full_name": "Test User",
                    "email": "new@example.com",
                    "password": "ValidPass123!$",
                })
        assert resp.status_code == 201
        data = resp.get_json()
        assert "message" in data
        assert data.get("user_id") == "new-uuid-12345"

    def test_signup_missing_name(self, auth_app):
        import scripts.server.auth as m
        conn = make_conn([
            None,                            # SELECT existing user → none
            {"user_id": "new-uuid-67890"},    # INSERT RETURNING user_id
        ])
        with patch.object(m, "get_db_connection", return_value=conn):
            with auth_app.test_client() as client:
                resp = client.post("/api/auth/signup", json={
                    "email": "new@example.com", "password": "ValidPass123!$",
                })
        assert resp.status_code == 201
        data = resp.get_json()
        assert "message" in data
        assert data.get("user_id") == "new-uuid-67890"

    def test_signup_missing_email(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/signup", json={
                "full_name": "Test", "password": "ValidPass123!$",
            })
            assert resp.status_code == 400

    def test_signup_missing_password(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/signup", json={
                "full_name": "Test", "email": "new@example.com",
            })
            assert resp.status_code == 400

    def test_signup_weak_password(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/signup", json={
                "full_name": "Test", "email": "new@example.com",
                "password": "short",
            })
            assert resp.status_code == 400

    def test_signup_invalid_email(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/signup", json={
                "full_name": "Test", "email": "bad-email",
                "password": "ValidPass123!$",
            })
            assert resp.status_code == 400


# ── Route: login ──────────────────────────────────────────────────────────────

class TestLoginRoute:
    def test_login_missing_email(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/login", json={"password": "TestPass123!$"})
            assert resp.status_code == 400

    def test_login_missing_password(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/login", json={"email": "test@example.com"})
            assert resp.status_code == 400

    def test_login_empty_body(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/login", json={})
            assert resp.status_code == 400

    def test_login_success(self, auth_app):
        import scripts.server.auth as m
        conn = make_conn([
            {  # user row
                "user_id": "test-uuid",
                "full_name": "Test User",
                "email": "test@example.com",
                "password_hash": "fake-hash",
                "is_verified": True,
                "is_active": True,
                "failed_login_attempts": 0,
                "locked_until": None,
            },
        ])
        with patch.object(m, "get_db_connection", return_value=conn):
            with auth_app.test_client() as client:
                resp = client.post("/api/auth/login", json={
                    "email": "test@example.com",
                    "password": "TestPass123!$",
                })
        assert resp.status_code == 200
        data = resp.get_json()
        assert "access_token" in data
        assert data["user"]["email"] == "test@example.com"


# ── Route: require-auth decorator ─────────────────────────────────────────────

class TestRequireAuth:
    def test_no_auth_header_401(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.get("/api/auth/me")
            assert resp.status_code == 401

    def test_invalid_token_401(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.get("/api/auth/me",
                              headers={"Authorization": "Bearer invalid-token"})
            assert resp.status_code == 401

    def test_bearer_valid(self, auth_app, valid_token):
        import scripts.server.auth as m
        # require_auth calls fetchone (blacklist → None),
        # then get_profile calls fetchone (user → row)
        conn = make_conn([
            None,  # blacklist check → not blacklisted
            {      # user row for get_profile
                "user_id": "test-user-id",
                "full_name": "Test User",
                "email": "test@example.com",
                "role": "viewer",
                "is_verified": True,
                "created_at": datetime(2025, 1, 1),
                "last_login": datetime(2025, 6, 1),
            },
        ])
        with patch.object(m, "get_db_connection", return_value=conn):
            with auth_app.test_client() as client:
                resp = client.get("/api/auth/me",
                                  headers={"Authorization": f"Bearer {valid_token}"})
        assert resp.status_code == 200
        data = resp.get_json()
        assert data["user"]["email"] == "test@example.com"

    def test_query_param_rejected(self, auth_app, valid_token):
        # Query-param token auth was removed for security (F1+M3)
        with auth_app.test_client() as client:
            resp = client.get(f"/api/auth/me?token={valid_token}")
        assert resp.status_code == 401

    def test_bearer_in_post(self, auth_app, valid_token):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/logout",
                               headers={"Authorization": f"Bearer {valid_token}"})
            assert resp.status_code == 200


# ── Route: logout ─────────────────────────────────────────────────────────────

class TestLogoutRoute:
    def test_without_auth(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/logout")
            assert resp.status_code == 401

    def test_success(self, auth_app, valid_token):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/logout",
                               headers={"Authorization": f"Bearer {valid_token}"})
            assert resp.status_code == 200


# ── Route: get-profile (me) ───────────────────────────────────────────────────

class TestMeRoute:
    def test_without_auth(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.get("/api/auth/me")
            assert resp.status_code == 401

    def test_success(self, auth_app, valid_token):
        import scripts.server.auth as m
        conn = make_conn([
            None,  # blacklist check
            {      # user row
                "user_id": "test-user-id",
                "full_name": "Test User",
                "email": "test@example.com",
                "role": "viewer",
                "is_verified": True,
                "created_at": datetime(2025, 1, 1),
                "last_login": datetime(2025, 6, 1),
            },
        ])
        with patch.object(m, "get_db_connection", return_value=conn):
            with auth_app.test_client() as client:
                resp = client.get("/api/auth/me",
                                  headers={"Authorization": f"Bearer {valid_token}"})
        assert resp.status_code == 200
        data = resp.get_json()
        assert data["user"]["email"] == "test@example.com"
        assert data["user"]["full_name"] == "Test User"


# ── Route: delete-account ─────────────────────────────────────────────────────

class TestDeleteAccountRoute:
    def test_without_auth(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/delete-account", json={})
            assert resp.status_code == 401

    def test_without_confirm(self, auth_app, valid_token):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/delete-account",
                               headers={"Authorization": f"Bearer {valid_token}"},
                               json={})
            assert resp.status_code == 400

    def test_correct_confirm(self, auth_app, valid_token):
        import scripts.server.auth as m
        conn = make_conn([
            None,  # blacklist check
            {      # user row for DELETE lookup
                "user_id": "test-user-id",
                "full_name": "Test User",
                "email": "test@example.com",
            },
        ])
        with patch.object(m, "get_db_connection", return_value=conn):
            with auth_app.test_client() as client:
                resp = client.post("/api/auth/delete-account",
                                   headers={"Authorization": f"Bearer {valid_token}"},
                                   json={"confirm": "DELETE"})
        assert resp.status_code == 200

    def test_wrong_confirm_is_accepted(self, auth_app, valid_token):
        import scripts.server.auth as m
        conn = make_conn([
            None,
            {"user_id": "uid", "full_name": "T", "email": "t@t.co"},
        ])
        with patch.object(m, "get_db_connection", return_value=conn):
            with auth_app.test_client() as client:
                resp = client.post("/api/auth/delete-account",
                                   headers={"Authorization": f"Bearer {valid_token}"},
                                   json={"confirm": "NOTDELETE"})
        assert resp.status_code == 200


# ── Route: verify-email ───────────────────────────────────────────────────────

class TestVerifyEmailRoute:
    def test_without_token_or_otp(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/verify-email", json={})
            assert resp.status_code == 400

    def test_with_token(self, auth_app):
        import scripts.server.auth as m
        conn = make_conn([
            [{"user_id": "uid", "token_hash": "fh", "email": "e@e.co", "full_name": "T"}],
        ])
        with patch.object(m, "get_db_connection", return_value=conn):
            with auth_app.test_client() as client:
                resp = client.post("/api/auth/verify-email",
                                   json={"token": "some-token"})
        assert resp.status_code == 200

    def test_with_otp(self, auth_app):
        import scripts.server.auth as m
        conn = make_conn([
            {  # OTP lookup
                "user_id": "uid", "email": "e@e.co", "full_name": "T",
            },
        ])
        with patch.object(m, "get_db_connection", return_value=conn):
            with auth_app.test_client() as client:
                resp = client.post("/api/auth/verify-email",
                                   json={"otp": "123456"})
        assert resp.status_code == 200


# ── Route: forgot-password ────────────────────────────────────────────────────

class TestForgotPasswordRoute:
    def test_without_email(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/forgot-password", json={})
            assert resp.status_code == 400

    def test_with_email_found(self, auth_app):
        import scripts.server.auth as m
        conn = make_conn([
            {  # user found
                "user_id": "uid", "full_name": "T", "email": "test@example.com",
            },
        ])
        with patch.object(m, "get_db_connection", return_value=conn):
            with auth_app.test_client() as client:
                resp = client.post("/api/auth/forgot-password",
                                   json={"email": "test@example.com"})
        assert resp.status_code == 200

    def test_email_not_found(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/forgot-password",
                               json={"email": "missing@example.com"})
            assert resp.status_code == 200


# ── Route: reset-password (OTP-based) ─────────────────────────────────────────

class TestResetPasswordRoute:
    def test_without_fields(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/reset-password",
                               json={"new_password": "NewPass123!$"})
            assert resp.status_code == 400

    def test_without_otp(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/reset-password", json={
                "email": "test@example.com", "new_password": "NewPass123!$",
            })
            assert resp.status_code == 400

    def test_passwords_dont_match(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/reset-password", json={
                "email": "test@example.com", "otp": "123456",
                "new_password": "NewValidPass123!$",
                "confirm_password": "DifferentPass123!$",
            })
            assert resp.status_code == 400

    def test_weak_password(self, auth_app):
        with auth_app.test_client() as client:
            resp = client.post("/api/auth/reset-password", json={
                "email": "test@example.com", "otp": "123456",
                "new_password": "short", "confirm_password": "short",
            })
            assert resp.status_code == 400

    def test_success(self, auth_app):
        import scripts.server.auth as m
        conn = make_conn([
            {  # user row (email lookup)
                "user_id": "uid", "full_name": "Test User",
            },
            {  # verified token row (otp lookup)
                "token_id": "tok-1",
            },
        ])
        with patch.object(m, "get_db_connection", return_value=conn):
            with auth_app.test_client() as client:
                resp = client.post("/api/auth/reset-password", json={
                    "email": "test@example.com", "otp": "123456",
                    "new_password": "NewValidPass123!$",
                    "confirm_password": "NewValidPass123!$",
                })
        assert resp.status_code == 200
