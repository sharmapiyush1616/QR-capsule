#python -m uvicorn main:app --reload --host 0.0.0.0 --port 8000
#python -m http.server 5501
#python -m http.server 5502 --directory "C:\Users\sharm\OneDrive\Desktop\QR CAPSULE\frontend"
from fastapi import FastAPI, UploadFile, File, Request,  Form
from fastapi.responses import HTMLResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from pathlib import Path
import shutil
import json
import uuid
import qrcode

app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"]
)

UPLOAD_DIR = Path("uploads")
UPLOAD_DIR.mkdir(exist_ok=True)

app.mount("/files", StaticFiles(directory="uploads"), name="files")


@app.get("/")
def home():
    return {"message": "Welcome to QR Capsule!"}
@app.get("/view/{filename}", response_class=HTMLResponse)
def view_file(filename: str):

    file_path = UPLOAD_DIR / filename

    if not file_path.exists():
        return HTMLResponse("File not found!", status_code=404)

    return f"""
    <html>
    <head>
        <title>QR Capsule</title>
    </head>

    <body>
        <h1>QR CAPSULE</h1>
        <h2>Your Content is Ready!</h2>

        <h3>{filename}</h3>

        <iframe src="/files/{filename}"
                width="80%"
                height="500px">
        </iframe>

        <br><br>

        <a href="/files/{filename}" download>
            Download File
        </a>
    </body>
    </html>
    """


class TextData(BaseModel):
    text: str


@app.post("/upload-text")
def upload_text(data: TextData):
    return {
        "message": "Text received successfully!",
        "your_text": data.text
    }


@app.post("/upload-file")
async def upload_file(
    request: Request,
    file: UploadFile = File(...),
    title: str = Form(...),
    description: str = Form(...)
):
    # Generate a unique filename
    filename = uuid.uuid4().hex + Path(file.filename).suffix

    file_path = UPLOAD_DIR / filename

    # Save the uploaded file
    with open(file_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    # Create metadata folder
    metadata_dir = UPLOAD_DIR / "metadata"
    metadata_dir.mkdir(exist_ok=True)

    # Store file information
    metadata = {
        "title": title,
        "description": description,
        "original_filename": file.filename
    }

    metadata_path = metadata_dir / (filename + ".json")

    with open(metadata_path, "w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=4)

    # Generate QR code
    file_link = "http://192.168.2.118:8000/view/" + filename

    qr = qrcode.make(file_link)

    qr_filename = filename.rsplit(".", 1)[0] + "_qr.png"

    qr.save(UPLOAD_DIR / qr_filename)

    # Return response
    return {
        "message": "File uploaded and QR generated successfully!",
        "file_link": file_link,
        "qr_link": "http://192.168.2.118:8000/files/" + qr_filename
    }

@app.post("/generate-qr")
def generate_qr(link: str):

    img = qrcode.make(link)

    img.save("qrcode.png")

    return {
        "message": "QR code generated successfully!"
    }
@app.post("/generate-file-qr/{filename}")
def generate_file_qr(filename: str, request: Request):

    file_path = UPLOAD_DIR / filename

    if not file_path.exists() or file_path.name != filename:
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
@app.delete("/delete-file/{filename}")
def delete_file(filename: str):

    file_path = UPLOAD_DIR / filename

    if not file_path.exists() or file_path.name != filename:
        return {"error": "File not found"}

    # Delete uploaded file
    file_path.unlink()

    # Find and delete its QR image
    qr_filename = filename.rsplit(".", 1)[0] + "_qr.png"
    qr_path = UPLOAD_DIR / qr_filename

    if qr_path.exists():
        qr_path.unlink()

    return {
        "message": "File and QR code deleted successfully!"
    }
@app.get("/my-files")
def get_my_files(request: Request):

    files = []

    for file in UPLOAD_DIR.iterdir():

        if file.is_file() and not file.name.endswith("_qr.png") and file.name != "qrcode.png":

            files.append({
                "filename": file.name,
                "file_link": str(request.base_url) + "view/" + file.name
            })

    return {"files": files}