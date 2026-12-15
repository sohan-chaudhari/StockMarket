"""Tests for profile management endpoints in routers/auth_router.py.

Covers:
  * PATCH /api/auth/me (CSRF required, display name update, whitespace rejection)
  * POST /api/auth/change-password (CSRF, current password verification, strength checks, login with new password)
  * POST /api/auth/delete-account (CSRF, password verification, deletes UserChartSettings/WatchlistFolder/Position/etc., blacklists JWT and clears cookie)
"""
import os
import unittest

os.environ.setdefault("JWT_SECRET_KEY", "test-secret-key-for-auth-tests-only")

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from slowapi.errors import RateLimitExceeded
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import auth
import models
from database import Base, get_db
from rate_limiter import limiter
from routers import auth_router


app = FastAPI()
app.state.limiter = limiter
app.include_router(auth_router.router, prefix="/api/auth")


@app.exception_handler(RateLimitExceeded)
async def _rate_limit_handler(request: Request, exc: RateLimitExceeded):
    return JSONResponse(status_code=429, content={"detail": "Too many requests"})


_engine = create_engine(
    "sqlite:///:memory:",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
_TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=_engine)


def _override_get_db():
    db = _TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


app.dependency_overrides[get_db] = _override_get_db

PASSWORD = "Str0ng!Passw0rd123"
NEW_PASSWORD = "Updated!Passw0rd456"
EMAIL = "profile@example.com"


class ProfileAccountTests(unittest.TestCase):
    def setUp(self):
        Base.metadata.drop_all(_engine)
        Base.metadata.create_all(_engine)
        limiter.reset()
        auth_router._otp_attempts.clear()

        db = _TestingSessionLocal()
        try:
            user = models.User(
                email=EMAIL,
                password_hash=auth.get_password_hash(PASSWORD),
                full_name="Original Trader",
                is_active=True,
                is_verified=True,
            )
            db.add(user)
            db.flush()
            self.uid = user.user_id

            folder = models.WatchlistFolder(user_id=self.uid, name="Bank", position=0)
            db.add(folder)
            db.flush()
            db.add(models.WatchlistFolderItem(folder_id=folder.id, ticker="HDFCBANK"))
            db.add(models.UserWatchlist(user_id=self.uid, ticker="RELIANCE"))
            db.add(models.UserChartSettings(user_id=self.uid, ticker="NIFTY", timeframe="5m"))
            db.add(
                models.Position(
                    user_id=self.uid,
                    ticker="TCS",
                    position_type="LONG",
                    quantity=1,
                    entry_price=4000.0,
                    total_investment=4000.0,
                )
            )
            db.commit()
        finally:
            db.close()

        self.client = TestClient(app)
        res = self.client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD})
        self.assertEqual(res.status_code, 200)
        self.csrf = "test-csrf-token-123"
        self.client.cookies.set("csrf_token", self.csrf)
        self.headers = {"X-CSRF-Token": self.csrf}

    def test_update_profile_requires_csrf_and_updates_name(self):
        no_csrf = self.client.patch("/api/auth/me", json={"full_name": "No CSRF"})
        self.assertEqual(no_csrf.status_code, 403)

        blank = self.client.patch("/api/auth/me", json={"full_name": "   "}, headers=self.headers)
        self.assertEqual(blank.status_code, 400)

        ok = self.client.patch("/api/auth/me", json={"full_name": "  Sohan Chaudhari  "}, headers=self.headers)
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.json()["full_name"], "Sohan Chaudhari")

        me = self.client.get("/api/auth/me")
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.json()["full_name"], "Sohan Chaudhari")

    def test_change_password_validates_and_rotates_credentials(self):
        wrong = self.client.post(
            "/api/auth/change-password",
            json={"current_password": "Wrong!Password999", "new_password": NEW_PASSWORD},
            headers=self.headers,
        )
        self.assertEqual(wrong.status_code, 401)

        weak = self.client.post(
            "/api/auth/change-password",
            json={"current_password": PASSWORD, "new_password": "short"},
            headers=self.headers,
        )
        self.assertEqual(weak.status_code, 400)

        same = self.client.post(
            "/api/auth/change-password",
            json={"current_password": PASSWORD, "new_password": PASSWORD},
            headers=self.headers,
        )
        self.assertEqual(same.status_code, 400)

        ok = self.client.post(
            "/api/auth/change-password",
            json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
            headers=self.headers,
        )
        self.assertEqual(ok.status_code, 200)

        fresh = TestClient(app)
        old_login = fresh.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD})
        self.assertEqual(old_login.status_code, 401)

        new_login = fresh.post("/api/auth/login", json={"email": EMAIL, "password": NEW_PASSWORD})
        self.assertEqual(new_login.status_code, 200)

    def test_delete_account_cleans_child_rows_and_revokes_session(self):
        wrong = self.client.post(
            "/api/auth/delete-account",
            json={"password": "Wrong!Password999"},
            headers=self.headers,
        )
        self.assertEqual(wrong.status_code, 401)

        ok = self.client.post(
            "/api/auth/delete-account",
            json={"password": PASSWORD},
            headers=self.headers,
        )
        self.assertEqual(ok.status_code, 200)

        # Subsequent /me must be rejected
        me = self.client.get("/api/auth/me")
        self.assertEqual(me.status_code, 401)

        db = _TestingSessionLocal()
        try:
            self.assertIsNone(db.query(models.User).filter(models.User.user_id == self.uid).first())
            self.assertEqual(db.query(models.UserChartSettings).filter(models.UserChartSettings.user_id == self.uid).count(), 0)
            self.assertEqual(db.query(models.WatchlistFolder).filter(models.WatchlistFolder.user_id == self.uid).count(), 0)
            self.assertEqual(db.query(models.UserWatchlist).filter(models.UserWatchlist.user_id == self.uid).count(), 0)
            self.assertEqual(db.query(models.Position).filter(models.Position.user_id == self.uid).count(), 0)
        finally:
            db.close()


if __name__ == "__main__":
    unittest.main()
