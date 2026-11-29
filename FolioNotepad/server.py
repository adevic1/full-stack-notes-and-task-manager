import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import time
from pathlib import Path
from typing import Literal, Optional
from urllib.parse import urlencode

import httpx
from dotenv import load_dotenv
from fastapi import Cookie, Depends, FastAPI, HTTPException, Request, Response, status
from fastapi.responses import FileResponse, RedirectResponse
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

DB_PATH = BASE_DIR / "folio.db"
SESSION_COOKIE_NAME = "folio_session"
SESSION_TTL_SECONDS = 60 * 60 * 24 * 30  # 30 days
OAUTH_STATE_TTL_SECONDS = 600  # 10 minutes

GOOGLE_CLIENT_ID = os.getenv("GOOGLE_CLIENT_ID", "").strip()
GOOGLE_CLIENT_SECRET = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
GOOGLE_REDIRECT_URI = os.getenv(
    "GOOGLE_REDIRECT_URI", "http://localhost:8000/api/auth/google/callback"
).strip()

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

app = FastAPI(title="Folio Backend", version="1.0.0")


# ---------------------------------------------------------------------------
# Database Helpers
# ---------------------------------------------------------------------------
def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                email TEXT UNIQUE NOT NULL,
                name TEXT NOT NULL,
                password_hash TEXT,
                google_sub TEXT UNIQUE,
                avatar_url TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS oauth_states (
                state TEXT PRIMARY KEY,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS notes (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                body TEXT NOT NULL DEFAULT '',
                pinned INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                title TEXT NOT NULL,
                importance TEXT NOT NULL DEFAULT 'medium',
                completed INTEGER NOT NULL DEFAULT 0,
                completed_at INTEGER,
                created_at INTEGER NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            """
        )


init_db()


# ---------------------------------------------------------------------------
# Security & Auth Helpers
# ---------------------------------------------------------------------------
def now_ms() -> int:
    return int(time.time() * 1000)


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1)
    return f"{salt.hex()}${derived.hex()}"


def verify_password(password: str, stored_hash: Optional[str]) -> bool:
    if not stored_hash or "$" not in stored_hash:
        return False
    salt_hex, hash_hex = stored_hash.split("$", 1)
    try:
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
    except ValueError:
        return False
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1)
    return hmac.compare_digest(derived, expected)


def create_session(conn: sqlite3.Connection, user_id: str) -> str:
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    conn.execute(
        "INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
        (token, user_id, now + SESSION_TTL_SECONDS, now),
    )
    return token


def set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=SESSION_TTL_SECONDS,
        path="/",
    )


def seed_welcome_note(conn: sqlite3.Connection, user_id: str) -> None:
    ts = now_ms()
    conn.execute(
        """
        INSERT INTO notes (id, user_id, title, body, pinned, updated_at, created_at)
        VALUES (?, ?, ?, ?, 1, ?, ?)
        """,
        (
            secrets.token_hex(16),
            user_id,
            "Welcome to Folio",
            (
                "Your notes and priority tasks are now synced to your account.\n\n"
                "Tips:\n"
                "• Click '+ New Note' to capture thoughts or meeting notes.\n"
                "• Add tasks and categorize them by High, Medium, or Low priority.\n"
                "• Open the Analytics tab to track your daily, weekly, monthly, and yearly completion rates."
            ),
            ts,
            ts,
        ),
    )


def user_public(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "email": row["email"],
        "name": row["name"],
        "avatarUrl": row["avatar_url"],
    }


def get_current_user(
    folio_session: Optional[str] = Cookie(default=None),
) -> sqlite3.Row:
    if not folio_session:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")

    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT u.*, s.expires_at
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token = ?
            """,
            (folio_session,),
        ).fetchone()

        if not row or row["expires_at"] < int(time.time()):
            if row:
                conn.execute("DELETE FROM sessions WHERE token = ?", (folio_session,))
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session expired")

        return row


# ---------------------------------------------------------------------------
# Pydantic Schemas
# ---------------------------------------------------------------------------
class RegisterPayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    email: str = Field(..., min_length=3, max_length=160)
    password: str = Field(..., min_length=6, max_length=128)


class LoginPayload(BaseModel):
    email: str = Field(..., min_length=3, max_length=160)
    password: str = Field(..., min_length=1, max_length=128)


class NoteCreatePayload(BaseModel):
    title: str = ""
    body: str = ""
    pinned: bool = False


class NoteUpdatePayload(BaseModel):
    title: Optional[str] = None
    body: Optional[str] = None
    pinned: Optional[bool] = None


class TaskCreatePayload(BaseModel):
    title: str = Field(..., min_length=1, max_length=300)
    importance: Literal["high", "medium", "low"] = "medium"


class TaskUpdatePayload(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=300)
    importance: Optional[Literal["high", "medium", "low"]] = None
    completed: Optional[bool] = None


# ---------------------------------------------------------------------------
# Auth Endpoints
# ---------------------------------------------------------------------------
@app.get("/api/auth/config")
def auth_config():
    return {
        "googleEnabled": bool(GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET),
    }


@app.post("/api/auth/register")
def register(payload: RegisterPayload, response: Response):
    email = payload.email.strip().lower()
    name = payload.name.strip()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    if not name:
        raise HTTPException(status_code=400, detail="Name is required.")

    with get_conn() as conn:
        existing = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
        if existing:
            raise HTTPException(status_code=409, detail="An account with this email already exists.")

        user_id = secrets.token_hex(16)
        conn.execute(
            """
            INSERT INTO users (id, email, name, password_hash, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (user_id, email, name, hash_password(payload.password), now_ms()),
        )
        seed_welcome_note(conn, user_id)
        token = create_session(conn, user_id)
        user_row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()

    set_session_cookie(response, token)
    return {"user": user_public(user_row)}


@app.post("/api/auth/login")
def login(payload: LoginPayload, response: Response):
    email = payload.email.strip().lower()
    with get_conn() as conn:
        user_row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if not user_row or not verify_password(payload.password, user_row["password_hash"]):
            if user_row and user_row["google_sub"] and not user_row["password_hash"]:
                raise HTTPException(
                    status_code=401,
                    detail="This account uses Google Sign-In. Please continue with Google.",
                )
            raise HTTPException(status_code=401, detail="Invalid email or password.")

        token = create_session(conn, user_row["id"])

    set_session_cookie(response, token)
    return {"user": user_public(user_row)}


@app.post("/api/auth/logout")
def logout(response: Response, folio_session: Optional[str] = Cookie(default=None)):
    if folio_session:
        with get_conn() as conn:
            conn.execute("DELETE FROM sessions WHERE token = ?", (folio_session,))
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"ok": True}


@app.get("/api/auth/me")
def me(current_user: sqlite3.Row = Depends(get_current_user)):
    return {"user": user_public(current_user)}


# ---------------------------------------------------------------------------
# Google OAuth 2.0 Endpoints
# ---------------------------------------------------------------------------
@app.get("/api/auth/google/login")
def google_login():
    if not GOOGLE_CLIENT_ID or not GOOGLE_CLIENT_SECRET:
        return RedirectResponse(url="/?auth_error=google_not_configured")

    state = secrets.token_urlsafe(24)
    now = int(time.time())
    with get_conn() as conn:
        conn.execute("DELETE FROM oauth_states WHERE created_at < ?", (now - OAUTH_STATE_TTL_SECONDS,))
        conn.execute("INSERT INTO oauth_states (state, created_at) VALUES (?, ?)", (state, now))

    params = urlencode(
        {
            "client_id": GOOGLE_CLIENT_ID,
            "redirect_uri": GOOGLE_REDIRECT_URI,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "access_type": "online",
            "prompt": "select_account",
        }
    )
    return RedirectResponse(url=f"https://accounts.google.com/o/oauth2/v2/auth?{params}")


@app.get("/api/auth/google/callback")
async def google_callback(
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
):
    if error or not code or not state:
        return RedirectResponse(url="/?auth_error=google_cancelled")

    now = int(time.time())
    with get_conn() as conn:
        state_row = conn.execute(
            "SELECT state FROM oauth_states WHERE state = ? AND created_at >= ?",
            (state, now - OAUTH_STATE_TTL_SECONDS),
        ).fetchone()
        conn.execute("DELETE FROM oauth_states WHERE state = ?", (state,))

    if not state_row:
        return RedirectResponse(url="/?auth_error=google_state_invalid")

    async with httpx.AsyncClient(timeout=15.0) as client:
        token_resp = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": GOOGLE_CLIENT_ID,
                "client_secret": GOOGLE_CLIENT_SECRET,
                "redirect_uri": GOOGLE_REDIRECT_URI,
                "grant_type": "authorization_code",
            },
        )
        if token_resp.status_code != 200:
            return RedirectResponse(url="/?auth_error=google_token_failed")

        access_token = token_resp.json().get("access_token")
        if not access_token:
            return RedirectResponse(url="/?auth_error=google_token_failed")

        userinfo_resp = await client.get(
            "https://www.googleapis.com/oauth2/v2/userinfo",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if userinfo_resp.status_code != 200:
            return RedirectResponse(url="/?auth_error=google_profile_failed")

        profile = userinfo_resp.json()

    google_sub = str(profile.get("id") or "")
    email = str(profile.get("email") or "").strip().lower()
    name = str(profile.get("name") or email.split("@")[0] or "User").strip()
    avatar_url = profile.get("picture")

    if not google_sub or not email:
        return RedirectResponse(url="/?auth_error=google_profile_incomplete")

    with get_conn() as conn:
        user_row = conn.execute(
            "SELECT * FROM users WHERE google_sub = ? OR email = ?",
            (google_sub, email),
        ).fetchone()

        if user_row:
            conn.execute(
                """
                UPDATE users
                SET google_sub = COALESCE(google_sub, ?),
                    avatar_url = COALESCE(?, avatar_url),
                    name = CASE WHEN name = '' THEN ? ELSE name END
                WHERE id = ?
                """,
                (google_sub, avatar_url, name, user_row["id"]),
            )
            user_id = user_row["id"]
        else:
            user_id = secrets.token_hex(16)
            conn.execute(
                """
                INSERT INTO users (id, email, name, google_sub, avatar_url, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (user_id, email, name, google_sub, avatar_url, now_ms()),
            )
            seed_welcome_note(conn, user_id)

        session_token = create_session(conn, user_id)

    redirect = RedirectResponse(url="/")
    set_session_cookie(redirect, session_token)
    return redirect


# ---------------------------------------------------------------------------
# Notes Endpoints
# ---------------------------------------------------------------------------
def note_to_dict(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "title": row["title"],
        "body": row["body"],
        "pinned": bool(row["pinned"]),
        "updatedAt": row["updated_at"],
        "createdAt": row["created_at"],
    }


@app.get("/api/notes")
def list_notes(current_user: sqlite3.Row = Depends(get_current_user)):
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM notes
            WHERE user_id = ?
            ORDER BY pinned DESC, updated_at DESC
            """,
            (current_user["id"],),
        ).fetchall()
    return {"notes": [note_to_dict(r) for r in rows]}


@app.post("/api/notes", status_code=201)
def create_note(payload: NoteCreatePayload, current_user: sqlite3.Row = Depends(get_current_user)):
    note_id = secrets.token_hex(16)
    ts = now_ms()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO notes (id, user_id, title, body, pinned, updated_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (note_id, current_user["id"], payload.title, payload.body, int(payload.pinned), ts, ts),
        )
        row = conn.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
    return {"note": note_to_dict(row)}


@app.put("/api/notes/{note_id}")
def update_note(
    note_id: str,
    payload: NoteUpdatePayload,
    current_user: sqlite3.Row = Depends(get_current_user),
):
    with get_conn() as conn:
        existing = conn.execute(
            "SELECT * FROM notes WHERE id = ? AND user_id = ?",
            (note_id, current_user["id"]),
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Note not found")

        title = payload.title if payload.title is not None else existing["title"]
        body = payload.body if payload.body is not None else existing["body"]
        pinned = int(payload.pinned) if payload.pinned is not None else existing["pinned"]
        ts = now_ms()

        conn.execute(
            """
            UPDATE notes
            SET title = ?, body = ?, pinned = ?, updated_at = ?
            WHERE id = ? AND user_id = ?
            """,
            (title, body, pinned, ts, note_id, current_user["id"]),
        )
        row = conn.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
    return {"note": note_to_dict(row)}


@app.delete("/api/notes/{note_id}")
def delete_note(note_id: str, current_user: sqlite3.Row = Depends(get_current_user)):
    with get_conn() as conn:
        cur = conn.execute(
            "DELETE FROM notes WHERE id = ? AND user_id = ?",
            (note_id, current_user["id"]),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Note not found")
    return {"ok": True}


# ---------------------------------------------------------------------------
# Tasks Endpoints
# ---------------------------------------------------------------------------
def task_to_dict(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "title": row["title"],
        "importance": row["importance"],
        "completed": bool(row["completed"]),
        "completedAt": row["completed_at"],
        "createdAt": row["created_at"],
    }


@app.get("/api/tasks")
def list_tasks(current_user: sqlite3.Row = Depends(get_current_user)):
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM tasks
            WHERE user_id = ?
            ORDER BY created_at DESC
            """,
            (current_user["id"],),
        ).fetchall()
    return {"tasks": [task_to_dict(r) for r in rows]}


@app.post("/api/tasks", status_code=201)
def create_task(payload: TaskCreatePayload, current_user: sqlite3.Row = Depends(get_current_user)):
    clean_title = payload.title.strip()
    if not clean_title:
        raise HTTPException(status_code=400, detail="Task title cannot be empty.")
    task_id = secrets.token_hex(16)
    ts = now_ms()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO tasks (id, user_id, title, importance, completed, completed_at, created_at)
            VALUES (?, ?, ?, ?, 0, NULL, ?)
            """,
            (task_id, current_user["id"], clean_title, payload.importance, ts),
        )
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    return {"task": task_to_dict(row)}


@app.put("/api/tasks/{task_id}")
def update_task(
    task_id: str,
    payload: TaskUpdatePayload,
    current_user: sqlite3.Row = Depends(get_current_user),
):
    with get_conn() as conn:
        existing = conn.execute(
            "SELECT * FROM tasks WHERE id = ? AND user_id = ?",
            (task_id, current_user["id"]),
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Task not found")

        title = payload.title.strip() if payload.title is not None else existing["title"]
        if not title:
            raise HTTPException(status_code=400, detail="Task title cannot be empty.")

        importance = payload.importance if payload.importance is not None else existing["importance"]
        if payload.completed is not None:
            completed = int(payload.completed)
            if payload.completed and not existing["completed"]:
                completed_at = now_ms()
            elif not payload.completed:
                completed_at = None
            else:
                completed_at = existing["completed_at"]
        else:
            completed = existing["completed"]
            completed_at = existing["completed_at"]

        conn.execute(
            """
            UPDATE tasks
            SET title = ?, importance = ?, completed = ?, completed_at = ?
            WHERE id = ? AND user_id = ?
            """,
            (title, importance, completed, completed_at, task_id, current_user["id"]),
        )
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    return {"task": task_to_dict(row)}


@app.delete("/api/tasks/completed")
def clear_completed_tasks(current_user: sqlite3.Row = Depends(get_current_user)):
    with get_conn() as conn:
        conn.execute(
            "DELETE FROM tasks WHERE user_id = ? AND completed = 1",
            (current_user["id"],),
        )
    return {"ok": True}


@app.delete("/api/tasks/{task_id}")
def delete_task(task_id: str, current_user: sqlite3.Row = Depends(get_current_user)):
    with get_conn() as conn:
        cur = conn.execute(
            "DELETE FROM tasks WHERE id = ? AND user_id = ?",
            (task_id, current_user["id"]),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Task not found")
    return {"ok": True}


# ---------------------------------------------------------------------------
# Static Frontend Serving
# ---------------------------------------------------------------------------
@app.get("/")
def serve_index():
    return FileResponse(BASE_DIR / "index.html")


@app.get("/styles.css")
def serve_css():
    return FileResponse(BASE_DIR / "styles.css", media_type="text/css")


@app.get("/app.js")
def serve_js():
    return FileResponse(BASE_DIR / "app.js", media_type="application/javascript")


if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", "8000"))
    uvicorn.run("server:app", host="127.0.0.1", port=port, reload=False)
