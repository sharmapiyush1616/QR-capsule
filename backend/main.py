# python -m uvicorn main:app --reload --host 0.0.0.0 --port 8000
import hashlib
import hmac
import html
import json
import mimetypes
import os
import secrets
import shutil
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

import qrcode
from fastapi import FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel


app = FastAPI(title="QR CAPSULE")

ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.getenv("ALLOWED_ORIGINS", "http://localhost:5502,http://127.0.0.1:5502").split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR = Path(__file__).resolve().parent
UPLOAD_DIR = BASE_DIR / "uploads"
METADATA_DIR = UPLOAD_DIR / "metadata"
DB_PATH = BASE_DIR / "qrcapsule.db"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
METADATA_DIR.mkdir(parents=True, exist_ok=True)

PUBLIC_BASE_URL = os.getenv("PUBLIC_BASE_URL", "").rstrip("/")
MAX_UPLOAD_SIZE = int(os.getenv("MAX_UPLOAD_SIZE", str(25 * 1024 * 1024)))
TOKEN_SECRET = os.getenv("TOKEN_SECRET", secrets.token_hex(32))
TOKEN_TTL_DAYS = int(os.getenv("TOKEN_TTL_DAYS", "7"))
ALLOWED_EXTENSIONS = {
    ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp",
    ".mp4", ".webm", ".mov", ".avi", ".mkv",
    ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
    ".txt", ".csv", ".zip", ".rar", ".7z",
}


def db():
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def init_db():
    with db() as connection:
        connection.executescript(
            """
            PRAGMA foreign_keys = ON;
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS capsules (
                id TEXT PRIMARY KEY,
                owner_id TEXT,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                original_filename TEXT NOT NULL,
                stored_filename TEXT NOT NULL,
                file_type TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                category TEXT NOT NULL DEFAULT 'General',
                tags TEXT NOT NULL DEFAULT '[]',
                sharing_status TEXT NOT NULL DEFAULT 'public',
                qr_filename TEXT,
                public_token TEXT NOT NULL UNIQUE,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                expires_at TEXT,
                FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE SET NULL
            );
            CREATE INDEX IF NOT EXISTS idx_capsules_owner ON capsules(owner_id);
            CREATE INDEX IF NOT EXISTS idx_capsules_title ON capsules(title);
            CREATE INDEX IF NOT EXISTS idx_capsules_category ON capsules(category);
            """
        )


init_db()


def migrate_legacy_files():
    with db() as connection:
        for file_path in UPLOAD_DIR.iterdir():
            if (
                not file_path.is_file()
                or file_path.name.endswith("_qr.png")
                or file_path.name == "qrcode.png"
            ):
                continue
            existing = connection.execute(
                "SELECT 1 FROM capsules WHERE stored_filename = ?",
                (file_path.name,),
            ).fetchone()
            if existing:
                continue
            metadata_path = METADATA_DIR / (file_path.name + ".json")
            metadata = {}
            if metadata_path.is_file():
                try:
                    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
                except json.JSONDecodeError:
                    metadata = {}
            suffix = file_path.suffix.lower()
            mime_type = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
            qr_filename = file_path.stem + "_qr.png"
            now = datetime.now(timezone.utc).isoformat()
            connection.execute(
                """
                INSERT INTO capsules(
                    id, owner_id, title, description, original_filename, stored_filename,
                    file_type, mime_type, file_size, category, tags, sharing_status,
                    qr_filename, public_token, created_at, updated_at
                ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, 'General', '[]', 'public', ?, ?, ?, ?)
                """,
                (
                    uuid.uuid4().hex,
                    metadata.get("title", "Untitled File"),
                    metadata.get("description", ""),
                    metadata.get("original_filename", file_path.name),
                    file_path.name,
                    suffix.lstrip("."),
                    mime_type,
                    file_path.stat().st_size,
                    qr_filename if (UPLOAD_DIR / qr_filename).is_file() else None,
                    secrets.token_urlsafe(24),
                    now,
                    now,
                ),
            )


migrate_legacy_files()


def build_public_url(request: Request, path: str) -> str:
    base_url = PUBLIC_BASE_URL or str(request.base_url).rstrip("/")
    return base_url + "/" + path.lstrip("/")


def safe_filename(filename: str) -> str:
    name = Path(filename or "uploaded-file").name
    suffix = Path(name).suffix.lower()
    if not suffix:
        return uuid.uuid4().hex
    return uuid.uuid4().hex + suffix


def read_capsule(filename: str):
    with db() as connection:
        row = connection.execute(
            "SELECT * FROM capsules WHERE stored_filename = ?",
            (filename,),
        ).fetchone()
    return row


def get_user(session_token: str | None):
    if not session_token:
        return None
    try:
        raw = session_token.encode()
        payload_segment, signature = session_token.rsplit(".", 1)
        expected = hmac.new(TOKEN_SECRET.encode(), payload_segment.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(signature, expected):
            return None
        payload = json.loads(__import__("base64").urlsafe_b64decode(payload_segment + "===").decode())
        if datetime.fromisoformat(payload["expires_at"]) < datetime.now(timezone.utc):
            return None
        with db() as connection:
            return connection.execute("SELECT * FROM users WHERE id = ?", (payload["user_id"],)).fetchone()
    except Exception:
        return None


def create_session_token(user_id: str) -> str:
    payload = {
        "user_id": user_id,
        "expires_at": (datetime.now(timezone.utc) + timedelta(days=TOKEN_TTL_DAYS)).isoformat(),
    }
    encoded = __import__("base64").urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    signature = hmac.new(TOKEN_SECRET.encode(), encoded.encode(), hashlib.sha256).hexdigest()
    return encoded + "." + signature


def hash_password(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    derived = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 120000)
    return f"{salt}${derived.hex()}"


def verify_password(password: str, password_hash: str) -> bool:
    try:
        salt, stored = password_hash.split("$", 1)
        return hmac.compare_digest(hash_password(password, salt).split("$", 1)[1], stored)
    except Exception:
        return False


def require_filename(filename: str):
    capsule = read_capsule(filename)
    if capsule:
        return capsule
    legacy_path = UPLOAD_DIR / filename
    if legacy_path.is_file():
        return None
    raise HTTPException(status_code=404, detail="File not found")


def row_to_capsule(row, request: Request | None = None):
    tags = json.loads(row["tags"]) if row["tags"] else []
    result = {
        "id": row["id"],
        "filename": row["stored_filename"],
        "original_filename": row["original_filename"],
        "title": row["title"],
        "description": row["description"],
        "category": row["category"],
        "tags": tags,
        "file_type": row["file_type"],
        "mime_type": row["mime_type"],
        "file_size": row["file_size"],
        "sharing_status": row["sharing_status"],
        "public_token": row["public_token"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "expires_at": row["expires_at"],
    }
    if request:
        result["file_link"] = build_public_url(request, "view/" + row["stored_filename"])
        if row["qr_filename"]:
            result["qr_link"] = build_public_url(request, "files/" + row["qr_filename"])
    return result


class RegisterData(BaseModel):
    name: str
    email: str
    password: str


class LoginData(BaseModel):
    email: str
    password: str


class CapsuleUpdate(BaseModel):
    title: str | None = None
    description: str | None = None
    category: str | None = None
    tags: list[str] | None = None
    sharing_status: str | None = None
    expires_at: str | None = None


class TextData(BaseModel):
    title: str = "Shared Text"
    description: str = ""
    text: str


@app.get("/", response_class=HTMLResponse)
def home():
    return HTMLResponse("QR CAPSULE API is running.")


@app.post("/auth/register")
def register(data: RegisterData):
    name = data.name.strip()
    email = data.email.strip().lower()
    if len(name) < 2:
        raise HTTPException(status_code=422, detail="Name must be at least 2 characters")
    if "@" not in email:
        raise HTTPException(status_code=422, detail="Enter a valid email")
    if len(data.password) < 8:
        raise HTTPException(status_code=422, detail="Password must be at least 8 characters")
    user_id = uuid.uuid4().hex
    now = datetime.now(timezone.utc).isoformat()
    try:
        with db() as connection:
            connection.execute(
                "INSERT INTO users(id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
                (user_id, name, email, hash_password(data.password), now),
            )
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=409, detail="Email is already registered")
    return {"message": "Registration successful", "session_token": create_session_token(user_id)}


@app.post("/auth/login")
def login(data: LoginData):
    with db() as connection:
        user = connection.execute(
            "SELECT * FROM users WHERE email = ?", (data.email.strip().lower(),)
        ).fetchone()
    if not user or not verify_password(data.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid email or password")
    return {
        "message": "Login successful",
        "session_token": create_session_token(user["id"]),
        "user": {"id": user["id"], "name": user["name"], "email": user["email"]},
    }


@app.get("/auth/me")
def me(x_session_token: str | None = Header(default=None)):
    user = get_user(x_session_token)
    if not user:
        raise HTTPException(status_code=401, detail="Login required")
    return {"id": user["id"], "name": user["name"], "email": user["email"]}


@app.post("/upload-file")
async def upload_file(
    request: Request,
    file: UploadFile = File(...),
    title: str = Form(...),
    description: str = Form(""),
    category: str = Form("General"),
    tags: str = Form(""),
    sharing_status: str = Form("public"),
    x_session_token: str | None = Header(default=None),
):
    title = title.strip()
    if not title:
        raise HTTPException(status_code=422, detail="Title is required")
    if sharing_status not in {"public", "private"}:
        raise HTTPException(status_code=422, detail="Invalid sharing status")

    original_name = Path(file.filename or "uploaded-file").name
    suffix = Path(original_name).suffix.lower()
    if suffix not in ALLOWED_EXTENSIONS:
        raise HTTPException(status_code=415, detail="Unsupported file type")

    stored_filename = safe_filename(original_name)
    file_path = UPLOAD_DIR / stored_filename
    size = 0
    try:
        with file_path.open("wb") as buffer:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD_SIZE:
                    file_path.unlink(missing_ok=True)
                    raise HTTPException(status_code=413, detail=f"Maximum file size is {MAX_UPLOAD_SIZE // 1024 // 1024} MB")
                buffer.write(chunk)
    except HTTPException:
        raise
    except Exception as error:
        file_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail="Unable to save file") from error

    mime_type = file.content_type or mimetypes.guess_type(original_name)[0] or "application/octet-stream"
    tag_list = [tag.strip() for tag in tags.split(",") if tag.strip()]
    now = datetime.now(timezone.utc).isoformat()
    capsule_id = uuid.uuid4().hex
    public_token = secrets.token_urlsafe(24)
    qr_filename = stored_filename.rsplit(".", 1)[0] + "_qr.png"
    user = get_user(x_session_token)

    with db() as connection:
        connection.execute(
            """
            INSERT INTO capsules(
                id, owner_id, title, description, original_filename, stored_filename,
                file_type, mime_type, file_size, category, tags, sharing_status,
                qr_filename, public_token, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                capsule_id, user["id"] if user else None, title, description.strip(),
                original_name, stored_filename, suffix.lstrip("."), mime_type,
                size, category.strip() or "General", json.dumps(tag_list),
                sharing_status, qr_filename, public_token, now, now,
            ),
        )

    file_link = build_public_url(request, f"view/{quote(stored_filename)}")
    qrcode.make(file_link).save(UPLOAD_DIR / qr_filename)
    return {
        "message": "File uploaded and QR generated successfully",
        "filename": stored_filename,
        "file_link": file_link,
        "qr_link": build_public_url(request, f"files/{quote(qr_filename)}"),
    }


@app.post("/upload-text")
async def upload_text(
    request: Request,
    data: TextData,
    x_session_token: str | None = Header(default=None),
):
    stored_filename = uuid.uuid4().hex + ".txt"
    file_path = UPLOAD_DIR / stored_filename
    file_path.write_text(data.text, encoding="utf-8")
    now = datetime.now(timezone.utc).isoformat()
    capsule_id = uuid.uuid4().hex
    public_token = secrets.token_urlsafe(24)
    qr_filename = stored_filename.replace(".txt", "_qr.png")
    user = get_user(x_session_token)
    with db() as connection:
        connection.execute(
            """
            INSERT INTO capsules(
                id, owner_id, title, description, original_filename, stored_filename,
                file_type, mime_type, file_size, category, tags, sharing_status,
                qr_filename, public_token, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                capsule_id, user["id"] if user else None, data.title.strip(),
                data.description.strip(), "shared-text.txt", stored_filename,
                "txt", "text/plain", file_path.stat().st_size, "General",
                "[]", "public", qr_filename, public_token, now, now,
            ),
        )
    file_link = build_public_url(request, f"view/{stored_filename}")
    qrcode.make(file_link).save(UPLOAD_DIR / qr_filename)
    return {"message": "Text capsule created", "file_link": file_link}


@app.get("/view/{filename}", response_class=HTMLResponse)
def view_file(filename: str, request: Request):
    capsule = require_filename(filename)
    if capsule:
        if capsule["sharing_status"] == "private":
            raise HTTPException(status_code=403, detail="This capsule is private")
        if capsule["expires_at"]:
            if datetime.fromisoformat(capsule["expires_at"]) < datetime.now(timezone.utc):
                raise HTTPException(status_code=410, detail="This capsule has expired")
        title = capsule["title"]
        description = capsule["description"]
        original_filename = capsule["original_filename"]
        mime_type = capsule["mime_type"]
    else:
        title = "QR CAPSULE"
        description = ""
        original_filename = filename
        mime_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"

    title = html.escape(title)
    description = html.escape(description)
    original_filename = html.escape(original_filename)
    file_url = build_public_url(request, f"download/{quote(filename)}")
    preview = ""
    if mime_type.startswith("image/"):
        preview = f'<img src="{html.escape(build_public_url(request, f"files/{quote(filename)}"))}" alt="Preview">'
    elif mime_type.startswith("video/"):
        preview = f'<video controls src="{html.escape(build_public_url(request, f"files/{quote(filename)}"))}"></video>'
    elif mime_type == "application/pdf":
        preview = f'<iframe src="{html.escape(build_public_url(request, f"files/{quote(filename)}"))}" title="PDF preview"></iframe>'
    else:
        preview = '<div class="unsupported">Preview is not available for this file type.</div>'
    return HTMLResponse(
        f"""<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>{title}</title><style>body{{margin:0;font-family:Arial,sans-serif;background:#0b1024;color:white;text-align:center;padding:30px 16px}}main{{max-width:900px;margin:auto}}.card{{background:#171b38;border-radius:18px;padding:24px}}h1{{color:#9d8cff}}p{{color:#cbd2ea}}img,video,iframe{{width:100%;max-height:520px;border:0;border-radius:12px;background:white}}a{{display:inline-block;margin-top:20px;background:linear-gradient(90deg,#536dfe,#a855f7);color:white;text-decoration:none;padding:13px 22px;border-radius:10px;font-weight:bold}}.unsupported{{padding:50px 20px;background:#242950;border-radius:12px}}</style>
        </head><body><main><div class="card"><h1>QR CAPSULE</h1><h2>{title}</h2><p>{description}</p><small>{original_filename}</small>{preview}<br><a href="{html.escape(file_url)}" download="{original_filename}">Download File</a></div></main></body></html>"""
    )


@app.get("/download/{filename}")
def download_file(filename: str, x_session_token: str | None = Header(default=None)):
    capsule = require_filename(filename)
    if capsule:
        if capsule["sharing_status"] == "private":
            user = get_user(x_session_token)
            if not user or user["id"] != capsule["owner_id"]:
                raise HTTPException(status_code=403, detail="This capsule is private")
        if capsule["expires_at"] and datetime.fromisoformat(capsule["expires_at"]) < datetime.now(timezone.utc):
            raise HTTPException(status_code=410, detail="This capsule has expired")
        original_filename = capsule["original_filename"]
    else:
        original_filename = filename
    path = UPLOAD_DIR / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(path, filename=original_filename)


@app.get("/files/{filename}")
def get_stored_file(filename: str, x_session_token: str | None = Header(default=None)):
    if filename.endswith("_qr.png") or filename == "qrcode.png":
        path = UPLOAD_DIR / filename
        if not path.is_file():
            raise HTTPException(status_code=404, detail="File not found")
        return FileResponse(path)
    capsule = require_filename(filename)
    if capsule:
        if capsule["sharing_status"] == "private":
            user = get_user(x_session_token)
            if not user or user["id"] != capsule["owner_id"]:
                raise HTTPException(status_code=403, detail="This capsule is private")
        if capsule["expires_at"] and datetime.fromisoformat(capsule["expires_at"]) < datetime.now(timezone.utc):
            raise HTTPException(status_code=410, detail="This capsule has expired")
    path = UPLOAD_DIR / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(path)


@app.get("/my-files")
def get_my_files(request: Request, x_session_token: str | None = Header(default=None)):
    user = get_user(x_session_token)
    with db() as connection:
        if user:
            rows = connection.execute(
                "SELECT * FROM capsules WHERE owner_id = ? ORDER BY created_at DESC",
                (user["id"],),
            ).fetchall()
        else:
            rows = connection.execute(
                "SELECT * FROM capsules WHERE owner_id IS NULL ORDER BY created_at DESC"
            ).fetchall()
    return {"files": [row_to_capsule(row, request) for row in rows]}


@app.get("/capsules/search")
def search_capsules(
    request: Request,
    q: str = "",
    file_type: str = "",
    category: str = "",
    sort: str = "newest",
    x_session_token: str | None = Header(default=None),
):
    user = get_user(x_session_token)
    clauses = ["1 = 1"]
    parameters = []
    if user:
        clauses.append("owner_id = ?")
        parameters.append(user["id"])
    else:
        clauses.append("owner_id IS NULL")
    if q:
        clauses.append(
            "(LOWER(title) LIKE ? OR LOWER(description) LIKE ? OR LOWER(original_filename) LIKE ? OR LOWER(tags) LIKE ?)"
        )
        pattern = f"%{q.lower()}%"
        parameters.extend([pattern, pattern, pattern, pattern])
    if file_type:
        clauses.append("LOWER(file_type) = LOWER(?)")
        parameters.append(file_type)
    if category:
        clauses.append("LOWER(category) = LOWER(?)")
        parameters.append(category)
    order = "created_at DESC" if sort == "newest" else "title COLLATE NOCASE ASC" if sort == "alphabetical" else "created_at ASC"
    with db() as connection:
        rows = connection.execute(
            f"SELECT * FROM capsules WHERE {' AND '.join(clauses)} ORDER BY {order}",
            parameters,
        ).fetchall()
    return {"files": [row_to_capsule(row, request) for row in rows]}


@app.patch("/capsules/{filename}")
def update_capsule(filename: str, update: CapsuleUpdate, x_session_token: str | None = Header(default=None)):
    capsule = require_filename(filename)
    if not capsule:
        raise HTTPException(status_code=404, detail="Legacy metadata cannot be updated")
    user = get_user(x_session_token)
    if capsule["owner_id"] and (not user or user["id"] != capsule["owner_id"]):
        raise HTTPException(status_code=403, detail="You cannot modify this capsule")
    if update.sharing_status and update.sharing_status not in {"public", "private"}:
        raise HTTPException(status_code=422, detail="Invalid sharing status")

    fields = []
    values = []
    for key, value in update.dict(exclude_none=True).items():
        if key == "tags":
            value = json.dumps([tag.strip() for tag in value if tag.strip()])
        if key == "expires_at":
            if value:
                try:
                    datetime.fromisoformat(value)
                except ValueError:
                    raise HTTPException(status_code=422, detail="Expiry must be an ISO date")
        fields.append(key + " = ?")
        values.append(value)
    if not fields:
        raise HTTPException(status_code=422, detail="No changes provided")
    fields.append("updated_at = ?")
    values.append(datetime.now(timezone.utc).isoformat())
    values.append(filename)
    with db() as connection:
        connection.execute(
            f"UPDATE capsules SET {', '.join(fields)} WHERE stored_filename = ?",
            values,
        )
    return {"message": "Capsule updated successfully"}


@app.post("/generate-file-qr/{filename}")
def generate_file_qr(filename: str, request: Request):
    require_filename(filename)
    file_link = build_public_url(request, f"view/{quote(filename)}")
    qr_filename = filename.rsplit(".", 1)[0] + "_qr.png"
    qrcode.make(file_link).save(UPLOAD_DIR / qr_filename)
    with db() as connection:
        connection.execute(
            "UPDATE capsules SET qr_filename = ?, updated_at = ? WHERE stored_filename = ?",
            (qr_filename, datetime.now(timezone.utc).isoformat(), filename),
        )
    return {"message": "QR generated successfully", "qr_link": build_public_url(request, f"files/{quote(qr_filename)}")}


@app.post("/generate-qr")
def generate_qr(request: Request, link: str):
    img = qrcode.make(link)
    img.save(BASE_DIR / "qrcode.png")
    return {"message": "QR code generated successfully", "qr_link": build_public_url(request, "files/qrcode.png")}


@app.delete("/delete-file/{filename}")
def delete_file(filename: str, x_session_token: str | None = Header(default=None)):
    capsule = require_filename(filename)
    if capsule:
        user = get_user(x_session_token)
        if capsule["owner_id"] and (not user or user["id"] != capsule["owner_id"]):
            raise HTTPException(status_code=403, detail="You cannot delete this capsule")
    file_path = UPLOAD_DIR / filename
    if file_path.is_file():
        file_path.unlink()
    for candidate in (capsule["qr_filename"] if capsule and capsule["qr_filename"] else None, filename.rsplit(".", 1)[0] + "_qr.png"):
        if candidate:
            qr_path = UPLOAD_DIR / candidate
            if qr_path.exists():
                qr_path.unlink()
    with db() as connection:
        connection.execute("DELETE FROM capsules WHERE stored_filename = ?", (filename,))
    return {"message": "File and associated assets deleted successfully"}
