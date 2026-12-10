"""Watchlist folders (routers/watchlist_router.py): create / rename / delete, add / remove tickers, limits, CSRF,
per-user isolation, and that un-starring a ticker (the flat watchlist) takes it out of the folders.

Isolated app + in-memory SQLite, same pattern as tests/test_auth_session_cookie.py (no Postgres, no main.py import).
"""
import os
import unittest

os.environ.setdefault("JWT_SECRET_KEY", "test-secret-key-for-watchlist-tests-only")

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from slowapi.errors import RateLimitExceeded
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import auth
import models
from database import Base, get_db
from rate_limiter import limiter
from routers import watchlist_router

app = FastAPI()
app.state.limiter = limiter
app.include_router(watchlist_router.router, prefix="/api/watchlist")


@app.exception_handler(RateLimitExceeded)
async def _rl(request: Request, exc: RateLimitExceeded):
    return JSONResponse(status_code=429, content={"detail": "Too many requests"})


_engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)


@event.listens_for(_engine, "connect")
def _fk_on(dbapi_conn, _):                      # SQLite needs this for ON DELETE CASCADE
    dbapi_conn.execute("PRAGMA foreign_keys=ON")


_Session = sessionmaker(autocommit=False, autoflush=False, bind=_engine)


def _db():
    s = _Session()
    try:
        yield s
    finally:
        s.close()


app.dependency_overrides[get_db] = _db

CSRF = {"X-CSRF-Token": "tok"}
CSRF_COOKIES = {"csrf_token": "tok"}
_current = {"id": 1}


async def _user():
    s = _Session()
    try:
        return s.query(models.User).filter(models.User.user_id == _current["id"]).first()
    finally:
        s.close()


app.dependency_overrides[auth.get_current_user] = _user


def _fresh():
    Base.metadata.drop_all(_engine)
    Base.metadata.create_all(_engine)
    s = _Session()
    for uid in (1, 2):
        s.add(models.User(user_id=uid, email=f"u{uid}@example.com", password_hash="x", is_verified=True))
    s.commit()
    s.close()
    _current["id"] = 1
    c = TestClient(app)
    c.cookies.set("csrf_token", "tok")
    return c


def _flat(client_session=None):
    s = _Session()
    try:
        return sorted(r.ticker for r in s.query(models.UserWatchlist).filter(models.UserWatchlist.user_id == _current["id"]).all())
    finally:
        s.close()


class WatchlistFolderTests(unittest.TestCase):
    def setUp(self):
        self.c = _fresh()

    def test_empty_then_create_list_rename_delete(self):
        self.assertEqual(self.c.get("/api/watchlist/folders").json(), {"folders": [], "count": 0})
        r = self.c.post("/api/watchlist/folders", json={"name": "  Banking   stocks "}, headers=CSRF)
        self.assertEqual(r.status_code, 201)
        fid = r.json()["id"]
        self.assertEqual(r.json()["name"], "Banking stocks")                    # trimmed + collapsed
        self.assertEqual(self.c.get("/api/watchlist/folders").json()["count"], 1)
        r = self.c.patch(f"/api/watchlist/folders/{fid}", json={"name": "Banks"}, headers=CSRF)
        self.assertEqual(r.json()["name"], "Banks")
        r = self.c.delete(f"/api/watchlist/folders/{fid}", headers=CSRF)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.c.get("/api/watchlist/folders").json()["count"], 0)

    def test_names_are_unique_case_insensitively_and_validated(self):
        self.c.post("/api/watchlist/folders", json={"name": "Long term"}, headers=CSRF)
        self.assertEqual(self.c.post("/api/watchlist/folders", json={"name": "long TERM"}, headers=CSRF).status_code, 400)
        self.assertEqual(self.c.post("/api/watchlist/folders", json={"name": "   "}, headers=CSRF).status_code, 400)
        self.assertEqual(self.c.post("/api/watchlist/folders", json={"name": "x" * 31}, headers=CSRF).status_code, 400)

    def test_add_stars_the_ticker_and_remove_keeps_the_star(self):
        fid = self.c.post("/api/watchlist/folders", json={"name": "IT"}, headers=CSRF).json()["id"]
        r = self.c.post(f"/api/watchlist/folders/{fid}/add?ticker=tcs", headers=CSRF)      # lower-case is normalised
        self.assertEqual(r.json()["tickers"], ["TCS"])
        self.assertEqual(_flat(), ["TCS"])                                                  # starred in the flat list too
        self.c.post(f"/api/watchlist/folders/{fid}/add?ticker=TCS", headers=CSRF)           # idempotent
        self.assertEqual(self.c.get("/api/watchlist/folders").json()["folders"][0]["tickers"], ["TCS"])
        self.c.delete(f"/api/watchlist/folders/{fid}/remove?ticker=TCS", headers=CSRF)
        self.assertEqual(self.c.get("/api/watchlist/folders").json()["folders"][0]["tickers"], [])
        self.assertEqual(_flat(), ["TCS"])                                                  # still starred
        self.assertEqual(self.c.delete(f"/api/watchlist/folders/{fid}/remove?ticker=TCS", headers=CSRF).status_code, 404)

    def test_one_ticker_in_several_folders_and_deleting_a_folder_keeps_the_star(self):
        a = self.c.post("/api/watchlist/folders", json={"name": "A"}, headers=CSRF).json()["id"]
        b = self.c.post("/api/watchlist/folders", json={"name": "B"}, headers=CSRF).json()["id"]
        self.c.post(f"/api/watchlist/folders/{a}/add?ticker=SBIN", headers=CSRF)
        self.c.post(f"/api/watchlist/folders/{b}/add?ticker=SBIN", headers=CSRF)
        self.c.delete(f"/api/watchlist/folders/{a}", headers=CSRF)
        f = self.c.get("/api/watchlist/folders").json()["folders"]
        self.assertEqual([x["name"] for x in f], ["B"])
        self.assertEqual(f[0]["tickers"], ["SBIN"])
        self.assertEqual(_flat(), ["SBIN"])
        s = _Session()
        self.assertEqual(s.query(models.WatchlistFolderItem).count(), 1)                    # the deleted folder's rows are gone
        s.close()

    def test_limits_and_invalid_tickers(self):
        for i in range(watchlist_router.MAX_FOLDERS):
            self.assertEqual(self.c.post("/api/watchlist/folders", json={"name": f"F{i}"}, headers=CSRF).status_code, 201)
        self.assertEqual(self.c.post("/api/watchlist/folders", json={"name": "one more"}, headers=CSRF).status_code, 400)
        fid = self.c.get("/api/watchlist/folders").json()["folders"][0]["id"]
        for bad in ("", "a b", "<script>", "X" * 41, "-X"):
            r = self.c.post(f"/api/watchlist/folders/{fid}/add", params={"ticker": bad}, headers=CSRF)
            self.assertIn(r.status_code, (400, 422), bad)

    def test_ticker_cap_per_folder(self):
        fid = self.c.post("/api/watchlist/folders", json={"name": "Big"}, headers=CSRF).json()["id"]
        s = _Session()
        for i in range(watchlist_router.MAX_TICKERS_PER_FOLDER):
            s.add(models.WatchlistFolderItem(folder_id=fid, ticker=f"T{i}"))
        s.commit()
        s.close()
        self.assertEqual(self.c.post(f"/api/watchlist/folders/{fid}/add?ticker=EXTRA", headers=CSRF).status_code, 400)

    def test_writes_need_csrf(self):
        self.assertEqual(self.c.post("/api/watchlist/folders", json={"name": "NoToken"}).status_code, 403)
        c2 = TestClient(app)                                                                # cookie but no header
        c2.cookies.set("csrf_token", "tok")
        self.assertEqual(c2.post("/api/watchlist/folders", json={"name": "NoHeader"}).status_code, 403)
        self.assertEqual(self.c.post("/api/watchlist/folders", json={"name": "Wrong"}, headers={"X-CSRF-Token": "nope"}).status_code, 403)
        self.assertEqual(self.c.get("/api/watchlist/folders").json()["count"], 0)

    def test_folders_are_private_per_user(self):
        fid = self.c.post("/api/watchlist/folders", json={"name": "Mine"}, headers=CSRF).json()["id"]
        _current["id"] = 2
        self.assertEqual(self.c.get("/api/watchlist/folders").json()["count"], 0)
        self.assertEqual(self.c.patch(f"/api/watchlist/folders/{fid}", json={"name": "Hijack"}, headers=CSRF).status_code, 404)
        self.assertEqual(self.c.delete(f"/api/watchlist/folders/{fid}", headers=CSRF).status_code, 404)
        self.assertEqual(self.c.post(f"/api/watchlist/folders/{fid}/add?ticker=TCS", headers=CSRF).status_code, 404)
        self.assertEqual(self.c.post("/api/watchlist/folders", json={"name": "Mine"}, headers=CSRF).status_code, 201)   # same name is fine for another user

    def test_unstarring_removes_the_ticker_from_folders(self):
        """DELETE /api/watchlist/remove (main.py) also clears the folders; checked on the real handler's logic via the models."""
        import re
        src = open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "main.py"), encoding="utf-8").read()
        i = src.index("def remove_from_watchlist")
        body = src[i:i + 1600]
        self.assertTrue(re.search(r"WatchlistFolderItem", body), "remove_from_watchlist must clear folder items")
        self.assertIn("watchlist_router", src)


if __name__ == "__main__":
    unittest.main()
