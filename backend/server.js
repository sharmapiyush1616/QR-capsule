import "dotenv/config";
import express from "express";
import cors from "cors";
import mongoose from "mongoose";
import multer from "multer";
import QRCode from "qrcode";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 8000);
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
const JWT_SECRET = process.env.JWT_SECRET
  || (process.env.NODE_ENV === "production" ? "" : "development-only-change-this-secret");
if (!JWT_SECRET) {
  throw new Error("JWT_SECRET is required in production");
}
const uploadDir = path.join(__dirname, "uploads");
fs.mkdirSync(uploadDir, { recursive: true });

app.use(cors({
  origin: process.env.ALLOWED_ORIGINS?.split(",").map((item) => item.trim()) || ["http://localhost:5502", "http://localhost:5173"],
  credentials: true,
}));
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: false, limit: "64kb" }));

mongoose.set("strictQuery", true);
const mongoUri = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/qr-capsule";
const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
}, { timestamps: true, suppressReservedKeysWarning: true });

const capsuleSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  capsuleType: { type: String, enum: ["file", "text", "link"], default: "file" },
  title: { type: String, required: true, trim: true },
  description: { type: String, default: "" },
  content: { type: String, default: "" },
  url: { type: String, default: "" },
  originalFilename: { type: String, required: true },
  storedFilename: { type: String, required: true, unique: true },
  qrFilename: { type: String, required: true },
  mimeType: { type: String, required: true },
  fileType: { type: String, required: true },
  fileSize: { type: Number, required: true },
  category: { type: String, default: "General" },
  tags: { type: [String], default: [] },
  collection: { type: String, default: "Unsorted" },
  favorite: { type: Boolean, default: false },
  sharingStatus: { type: String, enum: ["public", "private"], default: "public" },
  publicToken: { type: String, required: true, unique: true },
  expiresAt: { type: Date, default: null },
  passwordHash: { type: String, default: null },
  viewCount: { type: Number, default: 0 },
  downloadCount: { type: Number, default: 0 },
  qrSettings: {
    foreground: { type: String, default: "#17113b" },
    background: { type: String, default: "#ffffff" },
    size: { type: Number, default: 260 },
  },
}, { timestamps: true, suppressReservedKeysWarning: true });

capsuleSchema.index({ title: "text", description: "text", originalFilename: "text", tags: "text" });

const User = mongoose.model("User", userSchema);
const Capsule = mongoose.model("Capsule", capsuleSchema);

const storage = multer.diskStorage({
  destination: uploadDir,
  filename: (_request, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    callback(null, crypto.randomUUID().replaceAll("-", "") + extension);
  },
});

const allowedExtensions = new Set([
  ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp",
  ".mp4", ".webm", ".mov", ".avi", ".mkv",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".txt", ".csv", ".zip", ".rar", ".7z",
]);

const upload = multer({
  storage,
  limits: { fileSize: Number(process.env.MAX_UPLOAD_SIZE || 25 * 1024 * 1024) },
  fileFilter: (_request, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (!allowedExtensions.has(extension)) return callback(new Error("Unsupported file type"));
    callback(null, true);
  },
});

function baseUrl(request) {
  return PUBLIC_BASE_URL || `${request.protocol}://${request.get("host")}`;
}

function authOptional(request) {
  const token = request.headers["x-session-token"];
  if (!token) return null;
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
}

function authRequired(request, response, next) {
  const payload = authOptional(request);
  if (!payload) return response.status(401).json({ detail: "Login required" });
  request.userId = payload.userId;
  next();
}

async function canManage(request, capsule) {
  if (!capsule.ownerId) return authOptional(request) === null;
  const payload = authOptional(request);
  return Boolean(payload && String(capsule.ownerId) === payload.userId);
}

app.get("/", (request, response, next) => {
  const frontendIndex = path.resolve(__dirname, "..", "frontend", "dist", "index.html");
  if (fs.existsSync(frontendIndex) && process.env.NODE_ENV === "production") {
    return response.sendFile(frontendIndex);
  }
  if (process.env.NODE_ENV === "production") return next();
  return response.json({ message: "QR CAPSULE API is running" });
});

app.get("/api/health", (_request, response) => {
  response.json({ message: "QR CAPSULE API is running", status: "ok" });
});

app.post("/auth/register", async (request, response, next) => {
  try {
    const name = String(request.body.name || "").trim();
    const email = String(request.body.email || "").trim().toLowerCase();
    const password = String(request.body.password || "");
    if (name.length < 2) return response.status(422).json({ detail: "Name must be at least 2 characters" });
    if (!email.includes("@")) return response.status(422).json({ detail: "Enter a valid email" });
    if (password.length < 8) return response.status(422).json({ detail: "Password must be at least 8 characters" });
    const existing = await User.findOne({ email });
    if (existing) return response.status(409).json({ detail: "Email is already registered" });
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({ name, email, passwordHash });
    const sessionToken = jwt.sign({ userId: String(user._id) }, JWT_SECRET, { expiresIn: "7d" });
    response.status(201).json({
      message: "Registration successful",
      sessionToken,
      user: { id: String(user._id), name: user.name, email: user.email },
    });
  } catch (error) {
    next(error);
  }
});

app.post("/auth/login", async (request, response, next) => {
  try {
    const email = String(request.body.email || "").trim().toLowerCase();
    const password = String(request.body.password || "");
    const user = await User.findOne({ email });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return response.status(401).json({ detail: "Invalid email or password" });
    }
    const sessionToken = jwt.sign({ userId: String(user._id) }, JWT_SECRET, { expiresIn: "7d" });
    response.json({
      message: "Login successful",
      sessionToken,
      user: { id: String(user._id), name: user.name, email: user.email },
    });
  } catch (error) {
    next(error);
  }
});

app.get("/auth/me", authRequired, async (request, response, next) => {
  try {
    const user = await User.findById(request.userId);
    if (!user) return response.status(404).json({ detail: "User not found" });
    response.json({ id: String(user._id), name: user.name, email: user.email });
  } catch (error) {
    next(error);
  }
});

app.post("/upload-file", upload.single("file"), async (request, response, next) => {
  try {
    if (!request.file) return response.status(422).json({ detail: "File is required" });
    const title = String(request.body.title || "").trim();
    if (!title) {
      fs.unlinkSync(request.file.path);
      return response.status(422).json({ detail: "Title is required" });
    }
    const privateCapsule = request.body.sharingStatus === "private";
    if (privateCapsule && !String(request.body.password || "").trim()) {
      fs.unlinkSync(request.file.path);
      return response.status(422).json({ detail: "A password is required for private capsules" });
    }
    const payload = authOptional(request);
    const extension = path.extname(request.file.originalname).toLowerCase();
    const qrFilename = path.basename(request.file.filename, extension) + "_qr.png";
    const qrPath = path.join(uploadDir, qrFilename);
    const viewUrl = `${baseUrl(request)}/view/${encodeURIComponent(request.file.filename)}`;
    const qrSettings = readQrSettings(request.body);
    await QRCode.toFile(qrPath, viewUrl, {
      width: qrSettings.size,
      color: { dark: qrSettings.foreground, light: qrSettings.background },
    });

    const capsule = await Capsule.create({
      ownerId: payload?.userId || null,
      capsuleType: "file",
      title,
      description: String(request.body.description || "").trim(),
      originalFilename: path.basename(request.file.originalname),
      storedFilename: request.file.filename,
      qrFilename,
      mimeType: request.file.mimetype || "application/octet-stream",
      fileType: extension.slice(1),
      fileSize: request.file.size,
      category: String(request.body.category || "General").trim() || "General",
      tags: String(request.body.tags || "").split(",").map((tag) => tag.trim()).filter(Boolean),
      collection: String(request.body.collection || "Unsorted").trim() || "Unsorted",
      sharingStatus: ["public", "private"].includes(request.body.sharingStatus) ? request.body.sharingStatus : "public",
      publicToken: crypto.randomBytes(24).toString("hex"),
      expiresAt: request.body.expiresAt ? new Date(request.body.expiresAt) : null,
      passwordHash: request.body.password ? await bcrypt.hash(String(request.body.password), 10) : null,
      qrSettings,
    });
    response.status(201).json({
      message: "File uploaded and QR generated successfully",
      filename: capsule.storedFilename,
      fileLink: viewUrl,
      qrLink: `${baseUrl(request)}/files/${encodeURIComponent(qrFilename)}`,
    });
  } catch (error) {
    next(error);
  }
});

app.post("/unlock/:filename", async (request, response, next) => {
  try {
    const capsule = await Capsule.findOne({ storedFilename: request.params.filename });
    if (!capsule) return response.status(404).send("Capsule not found");
    if (!capsule.passwordHash) return response.redirect(`/view/${encodeURIComponent(capsule.storedFilename)}`);

    const password = String(request.body.password || "");
    if (!(await bcrypt.compare(password, capsule.passwordHash))) {
      return sendUnlockPage(response, request.params.filename, "Incorrect password");
    }

    const unlockToken = jwt.sign(
      { capsuleId: String(capsule._id), purpose: "capsule-unlock" },
      JWT_SECRET,
      { expiresIn: "24h" },
    );
    response.setHeader("Set-Cookie", `capsuleUnlock=${encodeURIComponent(unlockToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`);
    response.redirect(`/view/${encodeURIComponent(capsule.storedFilename)}`);
  } catch (error) {
    next(error);
  }
});

app.post("/upload-text", async (request, response, next) => {
  try {
    const payload = authOptional(request);
    const title = String(request.body.title || "Shared Text").trim();
    const text = String(request.body.text || "");
    if (!text) return response.status(422).json({ detail: "Text is required" });
    if (request.body.sharingStatus === "private" && !String(request.body.password || "").trim()) {
      return response.status(422).json({ detail: "A password is required for private capsules" });
    }
    const qrSettings = readQrSettings(request.body);
    const storedFilename = crypto.randomUUID().replaceAll("-", "") + ".txt";
    const qrFilename = storedFilename.replace(".txt", "_qr.png");
    fs.writeFileSync(path.join(uploadDir, storedFilename), text);
    const viewUrl = `${baseUrl(request)}/view/${encodeURIComponent(storedFilename)}`;
    await QRCode.toFile(path.join(uploadDir, qrFilename), viewUrl, {
      width: qrSettings.size,
      color: { dark: qrSettings.foreground, light: qrSettings.background },
    });
    await Capsule.create({
      ownerId: payload?.userId || null,
      capsuleType: "text",
      title,
      description: String(request.body.description || "").trim(),
      content: text,
      originalFilename: "shared-text.txt",
      storedFilename,
      qrFilename,
      mimeType: "text/plain",
      fileType: "txt",
      fileSize: Buffer.byteLength(text),
      category: "General",
      tags: [],
      sharingStatus: ["public", "private"].includes(request.body.sharingStatus) ? request.body.sharingStatus : "public",
      expiresAt: request.body.expiresAt ? new Date(request.body.expiresAt) : null,
      passwordHash: request.body.password ? await bcrypt.hash(String(request.body.password), 10) : null,
      publicToken: crypto.randomBytes(24).toString("hex"),
      collection: String(request.body.collection || "Unsorted").trim() || "Unsorted",
      qrSettings,
    });
    response.status(201).json({ message: "Text capsule created", fileLink: viewUrl, qrLink: `${baseUrl(request)}/files/${encodeURIComponent(qrFilename)}` });
  } catch (error) {
    next(error);
  }
});

app.post("/create-link", async (request, response, next) => {
  try {
    const payload = authOptional(request);
    const title = String(request.body.title || "Shared Link").trim();
    const url = String(request.body.url || "").trim();
    if (!/^https?:\/\//i.test(url)) return response.status(422).json({ detail: "Enter a valid http or https URL" });
    if (request.body.sharingStatus === "private" && !String(request.body.password || "").trim()) {
      return response.status(422).json({ detail: "A password is required for private capsules" });
    }
    const qrSettings = readQrSettings(request.body);
    const storedFilename = crypto.randomUUID().replaceAll("-", "") + ".link";
    const qrFilename = storedFilename.replace(".link", "_qr.png");
    const viewUrl = `${baseUrl(request)}/view/${encodeURIComponent(storedFilename)}`;
    fs.writeFileSync(path.join(uploadDir, storedFilename), url);
    await QRCode.toFile(path.join(uploadDir, qrFilename), viewUrl, {
      width: qrSettings.size,
      color: { dark: qrSettings.foreground, light: qrSettings.background },
    });
    await Capsule.create({
      ownerId: payload?.userId || null,
      capsuleType: "link",
      title,
      description: String(request.body.description || "").trim(),
      content: url,
      url,
      originalFilename: "shared-link.link",
      storedFilename,
      qrFilename,
      mimeType: "text/x-uri",
      fileType: "link",
      fileSize: Buffer.byteLength(url),
      category: String(request.body.category || "General").trim() || "General",
      tags: String(request.body.tags || "").split(",").map((tag) => tag.trim()).filter(Boolean),
      collection: String(request.body.collection || "Unsorted").trim() || "Unsorted",
      sharingStatus: ["public", "private"].includes(request.body.sharingStatus) ? request.body.sharingStatus : "public",
      expiresAt: request.body.expiresAt ? new Date(request.body.expiresAt) : null,
      passwordHash: request.body.password ? await bcrypt.hash(String(request.body.password), 10) : null,
      publicToken: crypto.randomBytes(24).toString("hex"),
      qrSettings,
    });
    response.status(201).json({ message: "Link capsule created", fileLink: viewUrl, qrLink: `${baseUrl(request)}/files/${encodeURIComponent(qrFilename)}` });
  } catch (error) {
    next(error);
  }
});

app.get("/my-files", async (request, response, next) => {
  try {
    const payload = authOptional(request);
    const filter = payload ? { ownerId: payload.userId } : { ownerId: null };
    const capsules = await Capsule.find(filter).sort({ createdAt: -1 });
    response.json({ files: capsules.map((capsule) => serializeCapsule(capsule, request)) });
  } catch (error) {
    next(error);
  }
});

app.get("/dashboard", authRequired, async (request, response, next) => {
  try {
    const capsules = await Capsule.find({ ownerId: request.userId });
    const now = new Date();
    response.json({
      totals: {
        capsules: capsules.length,
        views: capsules.reduce((sum, capsule) => sum + capsule.viewCount, 0),
        downloads: capsules.reduce((sum, capsule) => sum + capsule.downloadCount, 0),
        favorites: capsules.filter((capsule) => capsule.favorite).length,
      },
      byType: ["file", "text", "link"].map((type) => ({
        type,
        count: capsules.filter((capsule) => capsule.capsuleType === type).length,
      })),
      collections: [...new Set(capsules.map((capsule) => capsule.collection).filter(Boolean))].map((collection) => ({
        name: collection,
        count: capsules.filter((capsule) => capsule.collection === collection).length,
      })),
      expiringSoon: capsules.filter((capsule) =>
        capsule.expiresAt && capsule.expiresAt > now && capsule.expiresAt.getTime() - now.getTime() < 7 * 24 * 60 * 60 * 1000
      ).length,
      recent: capsules.sort((a, b) => b.createdAt - a.createdAt).slice(0, 5).map((capsule) => serializeCapsule(capsule, request)),
    });
  } catch (error) {
    next(error);
  }
});

app.get("/capsules/search", async (request, response, next) => {
  try {
    const payload = authOptional(request);
    const filter = payload ? { ownerId: payload.userId } : { ownerId: null };
    if (request.query.q) {
      const pattern = new RegExp(String(request.query.q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$or = [
        { title: pattern }, { description: pattern }, { originalFilename: pattern }, { tags: pattern },
      ];
    }
    if (request.query.file_type) filter.fileType = String(request.query.file_type).toLowerCase();
    if (request.query.category) filter.category = String(request.query.category);
    const sort = request.query.sort === "alphabetical" ? { title: 1 }
      : request.query.sort === "oldest" ? { createdAt: 1 } : { createdAt: -1 };
    const capsules = await Capsule.find(filter).sort(sort);
    response.json({ files: capsules.map((capsule) => serializeCapsule(capsule, request)) });
  } catch (error) {
    next(error);
  }
});

app.patch("/capsules/:filename", async (request, response, next) => {
  try {
    const capsule = await Capsule.findOne({ storedFilename: request.params.filename });
    if (!capsule) return response.status(404).json({ detail: "File not found" });
    if (!(await canManage(request, capsule))) return response.status(403).json({ detail: "You cannot modify this capsule" });
    const allowed = ["title", "description", "category", "tags", "sharingStatus", "expiresAt", "collection", "favorite", "qrSettings", "password"];
    for (const key of allowed) {
      if (request.body[key] !== undefined) {
        if (key === "tags") {
          capsule.tags = Array.isArray(request.body.tags)
            ? request.body.tags.map((tag) => String(tag).trim()).filter(Boolean)
            : [];
        } else if (key === "expiresAt") {
          capsule.expiresAt = request.body.expiresAt ? new Date(request.body.expiresAt) : null;
        } else if (key === "password") {
          if (request.body.password) {
            capsule.passwordHash = await bcrypt.hash(String(request.body.password), 10);
          } else if (capsule.sharingStatus === "private" && !capsule.passwordHash) {
            return response.status(422).json({ detail: "A password is required for private capsules" });
          }
        } else if (key === "qrSettings") {
          const settings = request.body.qrSettings;
          capsule.qrSettings = {
            foreground: /^#[0-9a-f]{6}$/i.test(settings?.foreground) ? settings.foreground : "#17113b",
            background: /^#[0-9a-f]{6}$/i.test(settings?.background) ? settings.background : "#ffffff",
            size: [180, 260, 360, 520].includes(Number(settings?.size)) ? Number(settings.size) : 260,
          };
          await regenerateCapsuleQr(request, capsule);
        } else {
          capsule[key] = request.body[key];
        }
      }
    }
    if (!["public", "private"].includes(capsule.sharingStatus)) {
      return response.status(422).json({ detail: "Invalid sharing status" });
    }
    await capsule.save();
    response.json({ message: "Capsule updated successfully" });
  } catch (error) {
    next(error);
  }
});

app.post("/generate-file-qr/:filename", async (request, response, next) => {
  try {
    const capsule = await Capsule.findOne({ storedFilename: request.params.filename });
    if (!capsule) return response.status(404).json({ detail: "File not found" });
    if (!(await canManage(request, capsule))) {
      return response.status(403).json({ detail: "You cannot modify this capsule" });
    }
    const qrFilename = capsule.qrFilename || path.basename(capsule.storedFilename, path.extname(capsule.storedFilename)) + "_qr.png";
    const viewUrl = `${baseUrl(request)}/view/${encodeURIComponent(capsule.storedFilename)}`;
    await QRCode.toFile(path.join(uploadDir, qrFilename), viewUrl);
    capsule.qrFilename = qrFilename;
    await capsule.save();
    response.json({ message: "QR generated successfully", qrLink: `${baseUrl(request)}/files/${encodeURIComponent(qrFilename)}` });
  } catch (error) {
    next(error);
  }
});

app.delete("/delete-file/:filename", async (request, response, next) => {
  try {
    const capsule = await Capsule.findOne({ storedFilename: request.params.filename });
    if (!capsule) return response.status(404).json({ detail: "File not found" });
    if (!(await canManage(request, capsule))) return response.status(403).json({ detail: "You cannot delete this capsule" });
    for (const name of [capsule.storedFilename, capsule.qrFilename]) {
      const filePath = path.join(uploadDir, name);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }
    await Capsule.deleteOne({ _id: capsule._id });
    response.json({ message: "File and associated assets deleted successfully" });
  } catch (error) {
    next(error);
  }
});

app.get("/view/:filename", async (request, response, next) => {
  try {
  const filename = request.params.filename;
  const filePath = path.join(uploadDir, filename);
  if (!fs.existsSync(filePath)) return response.status(404).send("File not found");
    const capsule = await Capsule.findOne({ storedFilename: filename });
    if (!(await passProtectedCapsule(capsule, request))) {
    return sendUnlockPage(response, filename);
  }
  if (capsule?.expiresAt && new Date(capsule.expiresAt) < new Date()) {
    return response.status(410).send("This capsule has expired");
    }
    capsule.viewCount += 1;
    await capsule.save();

  const mimeType = guessMime(filename);
  const preview = capsule?.capsuleType === "text"
    ? `<pre style="white-space:pre-wrap;text-align:left;background:#242950;padding:20px;border-radius:12px;max-height:520px;overflow:auto">${escapeHtml(capsule.content || fs.readFileSync(filePath, "utf8"))}</pre>`
    : capsule?.capsuleType === "link"
      ? `<div style="padding:30px"><p>This capsule opens an external link.</p><a href="${escapeHtml(capsule.url)}" target="_blank" rel="noreferrer">Open Link</a></div>`
      : mimeType.startsWith("image/")
    ? `<img src="/files/${encodeURIComponent(filename)}" alt="File preview">`
    : mimeType.startsWith("video/")
      ? `<video controls src="/files/${encodeURIComponent(filename)}"></video>`
      : mimeType === "application/pdf"
        ? `<iframe src="/files/${encodeURIComponent(filename)}" title="PDF preview"></iframe>`
        : `<div class="unsupported">Preview is not available for this file type.</div>`;

    const title = escapeHtml(capsule?.title || filename);
    const description = escapeHtml(capsule?.description || "");
    response.type("html").send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>QR CAPSULE</title><style>body{margin:0;font-family:Arial,sans-serif;background:#0b1024;color:white;text-align:center;padding:30px 16px}main{max-width:900px;margin:auto}.card{background:#171b38;border-radius:18px;padding:24px}h1{color:#9d8cff}img,video,iframe{width:100%;max-height:520px;border:0;border-radius:12px;background:white}a{display:inline-block;margin-top:20px;background:linear-gradient(90deg,#536dfe,#a855f7);color:white;text-decoration:none;padding:13px 22px;border-radius:10px;font-weight:bold}.unsupported{padding:50px 20px;background:#242950;border-radius:12px}</style></head><body><main><div class="card"><h1>QR CAPSULE</h1><h2>${title}</h2><p>${description}</p>${preview}<br><a href="/download/${encodeURIComponent(filename)}" download>Download File</a></div></main></body></html>`);
  } catch (error) {
    next(error);
  }
});

app.get("/files/:filename", async (request, response, next) => {
  try {
    const filename = request.params.filename;
    const filePath = path.join(uploadDir, filename);
    if (!fs.existsSync(filePath)) return response.status(404).json({ detail: "File not found" });
    if (!filename.endsWith("_qr.png") && filename !== "qrcode.png") {
      const capsule = await Capsule.findOne({ storedFilename: filename });
      if (capsule && !(await passProtectedCapsule(capsule, request))) {
        return response.status(401).json({ detail: "Capsule password required" });
      }
    }
    response.sendFile(filePath);
  } catch (error) {
    next(error);
  }
});

app.get("/download/:filename", async (request, response, next) => {
  try {
    const capsule = await Capsule.findOne({ storedFilename: request.params.filename });
    const filePath = path.join(uploadDir, request.params.filename);
    if (!fs.existsSync(filePath)) return response.status(404).json({ detail: "File not found" });
    if (capsule && !(await passProtectedCapsule(capsule, request))) {
      return response.status(401).json({ detail: "Capsule password required" });
    }
    if (capsule?.expiresAt && new Date(capsule.expiresAt) < new Date()) {
      return response.status(410).json({ detail: "This capsule has expired" });
    }
    capsule.downloadCount += 1;
    await capsule.save();
    response.download(filePath, capsule?.originalFilename || request.params.filename);
  } catch (error) {
    next(error);
  }
});

app.post("/generate-qr", async (request, response) => {
  const link = String(request.body.link || "").trim();
  if (!link) return response.status(422).json({ detail: "Link is required" });
  await QRCode.toFile(path.join(uploadDir, "qrcode.png"), link);
  response.json({ message: "QR code generated successfully", qrLink: `${baseUrl(request)}/files/qrcode.png` });
});

function serializeCapsule(capsule, request) {
  return {
    id: String(capsule._id),
    capsuleType: capsule.capsuleType,
    filename: capsule.storedFilename,
    originalFilename: capsule.originalFilename,
    title: capsule.title,
    description: capsule.description,
    category: capsule.category,
    tags: capsule.tags,
    collection: capsule.collection,
    favorite: capsule.favorite,
    viewCount: capsule.viewCount,
    downloadCount: capsule.downloadCount,
    qrSettings: capsule.qrSettings,
    fileType: capsule.fileType,
    mimeType: capsule.mimeType,
    fileSize: capsule.fileSize,
    sharingStatus: capsule.sharingStatus,
    createdAt: capsule.createdAt,
    updatedAt: capsule.updatedAt,
    expiresAt: capsule.expiresAt,
    fileLink: `${baseUrl(request)}/view/${encodeURIComponent(capsule.storedFilename)}`,
    qrLink: `${baseUrl(request)}/files/${encodeURIComponent(capsule.qrFilename)}`,
  };
}

function readQrSettings(body) {
  return {
    foreground: /^#[0-9a-f]{6}$/i.test(body.foreground) ? body.foreground : "#17113b",
    background: /^#[0-9a-f]{6}$/i.test(body.background) ? body.background : "#ffffff",
    size: [180, 260, 360, 520].includes(Number(body.qrSize)) ? Number(body.qrSize) : 260,
  };
}

async function passProtectedCapsule(capsule, request) {
  if (!capsule) return true;
  if (capsule.sharingStatus !== "private") return true;

  const payload = authOptional(request);
  if (payload && String(capsule.ownerId) === payload.userId) return true;

  if (capsule.passwordHash) {
    const password = request.headers["x-capsule-password"] || request.query.password;
    if (password && await bcrypt.compare(String(password), capsule.passwordHash)) return true;

    const cookie = String(request.headers.cookie || "");
    const match = cookie.split(";").map((item) => item.trim()).find((item) => item.startsWith("capsuleUnlock="));
    if (match) {
      try {
        const token = decodeURIComponent(match.slice("capsuleUnlock=".length));
        const unlock = jwt.verify(token, JWT_SECRET);
        if (unlock.purpose === "capsule-unlock" && unlock.capsuleId === String(capsule._id)) return true;
      } catch {
        return false;
      }
    }
  }

  return false;
}

function sendUnlockPage(response, filename, errorMessage = "") {
  return response.status(401).type("html").send(`<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Unlock QR Capsule</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:#090d21;color:#fff;font-family:Arial,sans-serif}
.card{width:min(420px,100%);text-align:center;background:#171b38;border:1px solid #ffffff18;border-radius:20px;padding:32px 24px;box-shadow:0 20px 60px #0005}
.lock{width:64px;height:64px;margin:auto;border-radius:18px;background:linear-gradient(135deg,#7465ff,#9d75ff);display:grid;place-items:center;font-size:30px}
h1{margin:20px 0 8px;font-size:24px}p{color:#abb3d1;margin:0 0 20px}.error{color:#ff91a7!important}
form{display:grid;gap:10px}input,button{width:100%;padding:14px;border-radius:10px;border:0;font-size:16px}input{background:#fff;color:#171b38}button{background:linear-gradient(90deg,#7465ff,#9d75ff);color:#fff;font-weight:bold;cursor:pointer}
</style></head><body><main class="card"><div class="lock">🔒</div><h1>Private Capsule</h1><p>Enter the password to unlock this content.</p>${errorMessage ? `<p class="error">${escapeHtml(errorMessage)}</p>` : ""}
<form method="POST" action="/unlock/${encodeURIComponent(filename)}"><input name="password" type="password" placeholder="Capsule password" minlength="4" required autofocus><button type="submit">Unlock Capsule</button></form></main></body></html>`);
}

async function regenerateCapsuleQr(request, capsule) {
  const qrFilename = capsule.qrFilename || path.basename(capsule.storedFilename, path.extname(capsule.storedFilename)) + "_qr.png";
  const viewUrl = `${baseUrl(request)}/view/${encodeURIComponent(capsule.storedFilename)}`;
  await QRCode.toFile(path.join(uploadDir, qrFilename), viewUrl, {
    width: capsule.qrSettings?.size || 260,
    color: {
      dark: capsule.qrSettings?.foreground || "#17113b",
      light: capsule.qrSettings?.background || "#ffffff",
    },
  });
  capsule.qrFilename = qrFilename;
}

function guessMime(filename) {
  const types = {
    ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".gif": "image/gif", ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm",
  };
  return types[path.extname(filename).toLowerCase()] || "application/octet-stream";
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  })[character]);
}

async function migrateLegacyFiles() {
  if (mongoose.connection.readyState !== 1) return;
  for (const fileName of fs.readdirSync(uploadDir)) {
    if (fileName.endsWith("_qr.png") || fileName === "qrcode.png") continue;
    const filePath = path.join(uploadDir, fileName);
    if (!fs.statSync(filePath).isFile()) continue;
    const existing = await Capsule.findOne({ storedFilename: fileName });
    const extension = path.extname(fileName).toLowerCase();
    const qrFilename = path.basename(fileName, extension) + "_qr.png";
    const qrPath = path.join(uploadDir, qrFilename);
    if (!fs.existsSync(qrPath)) {
      const viewUrl = `${PUBLIC_BASE_URL || "http://localhost:8000"}/view/${encodeURIComponent(fileName)}`;
      await QRCode.toFile(qrPath, viewUrl);
    }
    if (existing) {
      if (!existing.qrFilename || existing.qrFilename !== qrFilename) {
        existing.qrFilename = qrFilename;
        await existing.save();
      }
      const viewUrl = `${PUBLIC_BASE_URL || "http://localhost:8000"}/view/${encodeURIComponent(fileName)}`;
      await QRCode.toFile(qrPath, viewUrl);
      continue;
    }
    await Capsule.create({
      ownerId: null,
      title: path.basename(fileName, extension),
      description: "",
      originalFilename: fileName,
      storedFilename: fileName,
      qrFilename: fs.existsSync(path.join(uploadDir, qrFilename)) ? qrFilename : qrFilename,
      mimeType: guessMime(fileName),
      fileType: extension.slice(1),
      fileSize: fs.statSync(filePath).size,
      category: "General",
      tags: [],
      sharingStatus: "public",
      publicToken: crypto.randomBytes(24).toString("hex"),
    });
  }
}

const frontendDist = path.resolve(__dirname, "..", "frontend", "dist");
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.use((request, response, next) => {
    if (request.method !== "GET" || request.path.startsWith("/auth") || request.path.startsWith("/capsules")
      || request.path.startsWith("/view") || request.path.startsWith("/files") || request.path.startsWith("/download")
      || request.path.startsWith("/dashboard") || request.path.startsWith("/unlock") || request.path.startsWith("/my-files")) {
      return next();
    }
    response.sendFile(path.join(frontendDist, "index.html"));
  });
}

app.use((error, _request, response, _next) => {
  if (error instanceof multer.MulterError) {
    return response.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 422).json({
      detail: error.code === "LIMIT_FILE_SIZE" ? "File exceeds the maximum upload size" : error.message,
    });
  }
  console.error(error);
  response.status(error.status || 500).json({ detail: error.message || "Server error" });
});

async function start() {
  await mongoose.connect(mongoUri).catch((error) => {
    console.error("MongoDB connection failed:", error.message);
  });
  if (mongoose.connection.readyState === 1) await migrateLegacyFiles();
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`QR CAPSULE MERN API running on http://0.0.0.0:${PORT}`);
  });
}

start();
