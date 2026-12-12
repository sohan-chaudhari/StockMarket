"""Watchlist folders: user-made lists ("Banking", "Long term" ...) on top of the flat watchlist.

The flat `user_watchlist` table stays exactly as it is (it is the "All" list and what every star button uses).
A folder only groups tickers; a ticker can sit in several folders. Adding a ticker to a folder also stars it, and
un-starring a ticker (DELETE /api/watchlist/remove) takes it out of every folder.

Routes (mounted under /api/watchlist, all need a signed-in user; writes need the CSRF header + cookie):
    GET    /folders                         -> every folder with its tickers
    POST   /folders          {"name": ..}   -> create
    PATCH  /folders/{id}     {"name": ..}   -> rename
    DELETE /folders/{id}                    -> delete the folder (its tickers stay in the watchlist)
    POST   /folders/{id}/add?ticker=X       -> put a ticker in the folder (and star it)
    DELETE /folders/{id}/remove?ticker=X    -> take a ticker out of the folder only
"""
import re
import secrets
from typing import List

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy.orm import Session

import auth
import models
import schemas
from database import get_db
from rate_limiter import limiter

router = APIRouter()

MAX_FOLDERS = 20
MAX_TICKERS_PER_FOLDER = 100
_TICKER_RE = re.compile(r"^[A-Z0-9][A-Z0-9&\-_.]{0,29}$")


async def _csrf(request: Request):
    """Same double-submit check as main.validate_csrf (kept local: main.py imports this module)."""
    cookie = request.cookies.get("csrf_token", "")
    header = request.headers.get("x-csrf-token", "")
    if not cookie or not header:
        raise HTTPException(status_code=403, detail="CSRF token missing")
    if not secrets.compare_digest(cookie.encode(), header.encode()):
        raise HTTPException(status_code=403, detail="CSRF token mismatch")
    return True


def _clean_name(raw: str) -> str:
    name = " ".join((raw or "").split())            # trim + collapse inner whitespace
    if not name:
        raise HTTPException(status_code=400, detail="Folder name is required")
    if len(name) > 30:
        raise HTTPException(status_code=400, detail="Folder name is at most 30 characters")
    return name


def _clean_ticker(raw: str) -> str:
    t = (raw or "").strip().upper()
    if not _TICKER_RE.match(t):
        raise HTTPException(status_code=400, detail="Invalid ticker")
    return t


def _folder_or_404(db: Session, user_id: int, folder_id: int) -> models.WatchlistFolder:
    f = db.query(models.WatchlistFolder).filter(
        models.WatchlistFolder.id == folder_id, models.WatchlistFolder.user_id == user_id).first()
    if not f:
        raise HTTPException(status_code=404, detail="Folder not found")
    return f


def _name_taken(db: Session, user_id: int, name: str, except_id: int = None) -> bool:
    q = db.query(models.WatchlistFolder).filter(models.WatchlistFolder.user_id == user_id)
    for f in q.all():
        if f.id != except_id and f.name.lower() == name.lower():
            return True
    return False


def _folder_out(db: Session, f: models.WatchlistFolder) -> schemas.WatchlistFolderOut:
    items = db.query(models.WatchlistFolderItem).filter(
        models.WatchlistFolderItem.folder_id == f.id).order_by(models.WatchlistFolderItem.added_at.asc(),
                                                               models.WatchlistFolderItem.id.asc()).all()
    return schemas.WatchlistFolderOut(id=f.id, name=f.name, position=f.position, tickers=[i.ticker for i in items])


@router.get("/folders", response_model=schemas.WatchlistFoldersResponse)
@limiter.limit("120/minute")
def list_folders(request: Request, db: Session = Depends(get_db),
                 current_user: models.User = Depends(auth.get_current_user)):
    folders = db.query(models.WatchlistFolder).filter(
        models.WatchlistFolder.user_id == current_user.user_id
    ).order_by(models.WatchlistFolder.position.asc(), models.WatchlistFolder.id.asc()).all()
    out: List[schemas.WatchlistFolderOut] = [_folder_out(db, f) for f in folders]
    return schemas.WatchlistFoldersResponse(folders=out, count=len(out))


@router.post("/folders", response_model=schemas.WatchlistFolderOut, status_code=201, dependencies=[Depends(_csrf)])
@limiter.limit("60/minute")
def create_folder(request: Request, body: schemas.WatchlistFolderName, db: Session = Depends(get_db),
                  current_user: models.User = Depends(auth.get_current_user)):
    name = _clean_name(body.name)
    uid = current_user.user_id
    existing = db.query(models.WatchlistFolder).filter(models.WatchlistFolder.user_id == uid).all()
    if len(existing) >= MAX_FOLDERS:
        raise HTTPException(status_code=400, detail=f"At most {MAX_FOLDERS} folders")
    if _name_taken(db, uid, name):
        raise HTTPException(status_code=400, detail=f"A folder named '{name}' already exists")
    f = models.WatchlistFolder(user_id=uid, name=name, position=(max([x.position for x in existing]) + 1) if existing else 0)
    db.add(f)
    db.commit()
    db.refresh(f)
    return _folder_out(db, f)


@router.patch("/folders/{folder_id}", response_model=schemas.WatchlistFolderOut, dependencies=[Depends(_csrf)])
@limiter.limit("60/minute")
def rename_folder(request: Request, folder_id: int, body: schemas.WatchlistFolderName, db: Session = Depends(get_db),
                  current_user: models.User = Depends(auth.get_current_user)):
    f = _folder_or_404(db, current_user.user_id, folder_id)
    name = _clean_name(body.name)
    if _name_taken(db, current_user.user_id, name, except_id=f.id):
        raise HTTPException(status_code=400, detail=f"A folder named '{name}' already exists")
    f.name = name
    db.commit()
    return _folder_out(db, f)


@router.delete("/folders/{folder_id}", response_model=schemas.WatchlistRemoveResponse, dependencies=[Depends(_csrf)])
@limiter.limit("60/minute")
def delete_folder(request: Request, folder_id: int, db: Session = Depends(get_db),
                  current_user: models.User = Depends(auth.get_current_user)):
    f = _folder_or_404(db, current_user.user_id, folder_id)
    db.query(models.WatchlistFolderItem).filter(models.WatchlistFolderItem.folder_id == f.id).delete(synchronize_session=False)
    db.delete(f)
    db.commit()
    return schemas.WatchlistRemoveResponse(message=f"Folder '{f.name}' deleted")


@router.post("/folders/{folder_id}/add", response_model=schemas.WatchlistFolderOut, dependencies=[Depends(_csrf)])
@limiter.limit("120/minute")
def add_to_folder(request: Request, folder_id: int, ticker: str = Query(..., max_length=40),
                  db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    uid = current_user.user_id
    f = _folder_or_404(db, uid, folder_id)
    t = _clean_ticker(ticker)
    already = db.query(models.WatchlistFolderItem).filter(
        models.WatchlistFolderItem.folder_id == f.id, models.WatchlistFolderItem.ticker == t).first()
    if not already:
        count = db.query(models.WatchlistFolderItem).filter(models.WatchlistFolderItem.folder_id == f.id).count()
        if count >= MAX_TICKERS_PER_FOLDER:
            raise HTTPException(status_code=400, detail=f"At most {MAX_TICKERS_PER_FOLDER} stocks per folder")
        db.add(models.WatchlistFolderItem(folder_id=f.id, ticker=t))
    starred = db.query(models.UserWatchlist).filter(
        models.UserWatchlist.user_id == uid, models.UserWatchlist.ticker == t).first()
    if not starred:
        db.add(models.UserWatchlist(user_id=uid, ticker=t))
    db.commit()
    return _folder_out(db, f)


@router.delete("/folders/{folder_id}/remove", response_model=schemas.WatchlistFolderOut, dependencies=[Depends(_csrf)])
@limiter.limit("120/minute")
def remove_from_folder(request: Request, folder_id: int, ticker: str = Query(..., max_length=40),
                       db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    f = _folder_or_404(db, current_user.user_id, folder_id)
    t = _clean_ticker(ticker)
    n = db.query(models.WatchlistFolderItem).filter(
        models.WatchlistFolderItem.folder_id == f.id, models.WatchlistFolderItem.ticker == t).delete(synchronize_session=False)
    if not n:
        raise HTTPException(status_code=404, detail=f"'{t}' is not in this folder")
    db.commit()
    return _folder_out(db, f)
