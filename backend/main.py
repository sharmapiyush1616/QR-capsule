# ===============================
# python -m uvicorn main:app --reload --host 0.0.0.0 --port 8000
#python -m http.server 5502 --directory

from fastapi import FastAPI, UploadFile, File, Request, Form
from fastapi.responses import HTMLResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from pathlib import Path
import shutil
import json
import uuid
import qrcode
import html


# ===============================
# FASTAPI SETUP
# ===============================

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"]
)


# ===============================
# UPLOAD DIRECTORY
# ===============================

UPLOAD_DIR = Path("uploads")
UPLOAD_DIR.mkdir(exist_ok=True)

METADATA_DIR = UPLOAD_DIR / "metadata"
METADATA_DIR.mkdir(exist_ok=True)

app.mount("/files", StaticFiles(directory="uploads"), name="files")


# ===============================
# HOME
# ===============================

@app.get("/")
def home():
    return {"message": "Welcome to QR Capsule!"}


# ===============================
# VIEW UPLOADED FILE
# ===============================

@app.get("/view/{filename}", response_class=HTMLResponse)
def view_file(filename: str):

    file_path = UPLOAD_DIR / filename

    if not file_path.is_file() or file_path.name != filename:
        return HTMLResponse("File not found!", status_code=404)

    metadata_path = METADATA_DIR / (filename + ".json")

    title = "Untitled File"
    description = ""
    original_filename = filename

    if metadata_path.exists():

        with open(metadata_path, "r", encoding="utf-8") as f:
            metadata = json.load(f)

        title = metadata.get("title", "Untitled File")
        description = metadata.get("description", "")
        original_filename = metadata.get("original_filename", filename)

    # Protect HTML from unwanted code
    title = html.escape(title)
    description = html.escape(description)
    original_filename = html.escape(original_filename)

    return f"""
    <!DOCTYPE html>
    <html>

    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">

        <title>QR CAPSULE</title>

        <style>
            body {{
                font-family: Arial, sans-serif;
                background: #17143d;
                color: white;
                text-align: center;
                padding: 30px 15px;
            }}

            .container {{
                max-width: 850px;
                margin: auto;
                background: #242052;
                padding: 30px;
                border-radius: 15px;
            }}

            h1 {{
                color: #a855f7;
            }}

            h2 {{
                font-size: 28px;
            }}

            p {{
                font-size: 17px;
                color: #d1d5db;
            }}

            iframe {{
                width: 100%;
                height: 500px;
                border: none;
                border-radius: 10px;
                background: white;
            }}

            .download-btn {{
                display: inline-block;
                background: linear-gradient(90deg, #536dfe, #a855f7);
                color: white;
                padding: 14px 25px;
                border-radius: 10px;
                text-decoration: none;
                font-weight: bold;
                margin-top: 20px;
            }}
        </style>

    </head>

    <body>

        <div class="container">

            <h1>QR CAPSULE</h1>

            <h2>{title}</h2>

            <p>{description}</p>

            <h3>{original_filename}</h3>

            <iframe src="/files/{filename}">
            </iframe>

            <br>

            <a class="download-btn"
               href="/files/{filename}"
               download="{original_filename}">

                Download File

            </a>

        </div>

    </body>

    </html>
    """


# ===============================
# TEXT DATA
# ===============================

class TextData(BaseModel):
    text: str


@app.post("/upload-text")
def upload_text(data: TextData):

    return {
        "message": "Text received successfully!",
        "your_text": data.text
    }


# ===============================
# UPLOAD FILE + GENERATE QR
# ===============================

@app.post("/upload-file")
async def upload_file(
    request: Request,
    file: UploadFile = File(...),
    title: str = Form(...),
    description: str = Form(...)
):

    # Generate unique filename
    filename = uuid.uuid4().hex + Path(file.filename).suffix

    file_path = UPLOAD_DIR / filename

    # Save uploaded file
    with open(file_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    # Save metadata
    metadata = {
        "title": title,
        "description": description,
        "original_filename": file.filename
    }

    metadata_path = METADATA_DIR / (filename + ".json")

    with open(metadata_path, "w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=4)

    # Generate QR code
    file_link = "http://192.168.2.118:8000/view/" + filename

    qr = qrcode.make(file_link)

    qr_filename = filename.rsplit(".", 1)[0] + "_qr.png"

    qr.save(UPLOAD_DIR / qr_filename)

    return {
        "message": "File uploaded and QR generated successfully!",
        "file_link": file_link,
        "qr_link": "http://192.168.2.118:8000/files/" + qr_filename
    }


# ===============================
# GENERATE GENERAL QR
# ===============================

@app.post("/generate-qr")
def generate_qr(link: str):

    img = qrcode.make(link)

    img.save("qrcode.png")

    return {
        "message": "QR code generated successfully!"
    }


# ===============================
# GENERATE QR FOR OLD FILE
# ===============================

@app.post("/generate-file-qr/{filename}")
def generate_file_qr(filename: str, request: Request):

    file_path = UPLOAD_DIR / filename

    if not file_path.is_file() or file_path.name != filename:
        return {"error": "File not found"}

    file_link = str(request.base_url) + "view/" + filename

    qr = qrcode.make(file_link)

    qr_filename = filename.rsplit(".", 1)[0] + "_qr.png"

    qr.save(UPLOAD_DIR / qr_filename)

    qr_link = str(request.base_url) + "files/" + qr_filename

    return {
        "message": "QR generated successfully!",
        "qr_link": qr_link
    }


# ===============================
# DELETE FILE
# ===============================

@app.delete("/delete-file/{filename}")
def delete_file(filename: str):

    file_path = UPLOAD_DIR / filename

    if not file_path.is_file() or file_path.name != filename:
        return {"error": "File not found"}

    # Delete uploaded file
    file_path.unlink()

    # Delete QR image
    qr_filename = filename.rsplit(".", 1)[0] + "_qr.png"

    qr_path = UPLOAD_DIR / qr_filename

    if qr_path.exists():
        qr_path.unlink()

    # Delete metadata
    metadata_path = METADATA_DIR / (filename + ".json")

    if metadata_path.exists():
        metadata_path.unlink()

    return {
        "message": "File and QR code deleted successfully!"
    }


# ===============================
# MY UPLOADS
# ===============================

@app.get("/my-files")
def get_my_files(request: Request):

    files = []

    for file in UPLOAD_DIR.iterdir():

        if (
            file.is_file()
            and not file.name.endswith("_qr.png")
            and file.name != "qrcode.png"
        ):

            metadata_path = METADATA_DIR / (file.name + ".json")

            title = "Untitled File"
            description = ""
            original_filename = file.name

            if metadata_path.exists():

                with open(metadata_path, "r", encoding="utf-8") as f:
                    metadata = json.load(f)

                title = metadata.get("title", "Untitled File")
                description = metadata.get("description", "")
                original_filename = metadata.get(
                    "original_filename", file.name
                )

            files.append({
                "filename": file.name,
                "original_filename": original_filename,
                "title": title,
                "description": description,
                "file_link": str(request.base_url) + "view/" + file.name
            })

    return {"files": files}