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
import { createRequire } from "module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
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

app.use((_request, response, next) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (process.env.NODE_ENV === "production") {
    response.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

const rateLimitWindows = new Map();
function rateLimit({ windowMs = 15 * 60 * 1000, limit = 20, keyPrefix = "global" } = {}) {
  return (request, response, next) => {
    const key = `${keyPrefix}:${request.ip}`;
    const now = Date.now();
    const entry = rateLimitWindows.get(key);
    if (!entry || entry.resetAt <= now) {
      rateLimitWindows.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > limit) {
      response.setHeader("Retry-After", Math.ceil((entry.resetAt - now) / 1000));
      return response.status(429).json({ detail: "Too many requests. Please try again later." });
    }
    next();
  };
}

mongoose.set("strictQuery", true);
const mongoUri = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/qr-capsule";
const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  recoveryCodeHash: { type: String, default: null },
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
  attachedFiles: {
    type: [{
      originalFilename: { type: String, required: true },
      storedFilename: { type: String, required: true },
      mimeType: { type: String, default: "application/octet-stream" },
      fileType: { type: String, default: "" },
      fileSize: { type: Number, default: 0 },
    }],
    default: [],
  },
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
  aiSummary: { type: String, default: "" },
  aiTags: { type: [String], default: [] },
  aiSuggestedCollection: { type: String, default: "" },
  aiModeration: { type: mongoose.Schema.Types.Mixed, default: null },
  aiOcrText: { type: String, default: "" },
  aiChat: { type: [{ role: String, content: String, createdAt: { type: Date, default: Date.now } }], default: [] },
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

const uploadMultiple = multer({
  storage,
  limits: {
    fileSize: Number(process.env.MAX_UPLOAD_SIZE || 25 * 1024 * 1024),
    files: 20,
  },
  fileFilter: (_request, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (!allowedExtensions.has(extension)) return callback(new Error(`Unsupported file type: ${file.originalname}`));
    callback(null, true);
  },
});

function baseUrl(request) {
  const forwardedProto = String(request.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const forwardedHost = String(request.headers["x-forwarded-host"] || "").split(",")[0].trim();
  const configured = String(PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || "").trim();
  const isPrivateLanUrl = /^https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|10(?:\.\d{1,3}){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2})(?::\d+)?(?:\/|$)/i.test(configured);
  if (configured && !isPrivateLanUrl) return configured;
  const protocol = forwardedProto || request.protocol;
  const host = forwardedHost || request.get("host");
  return `${protocol}://${host}`;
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
    response.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    return response.sendFile(frontendIndex);
  }
  if (process.env.NODE_ENV === "production") return next();
  return response.json({ message: "QR CAPSULE API is running" });
});

app.get("/api/health", (_request, response) => {
  response.json({ message: "QR CAPSULE API is running", status: "ok" });
});

app.post("/auth/register", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, keyPrefix: "register" }), async (request, response, next) => {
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
    const recoveryCode = crypto.randomBytes(5).toString("hex").toUpperCase();
    const recoveryCodeHash = await bcrypt.hash(recoveryCode, 10);
    const user = await User.create({ name, email, passwordHash, recoveryCodeHash });
    const sessionToken = jwt.sign({ userId: String(user._id) }, JWT_SECRET, { expiresIn: "7d" });
    response.status(201).json({
      message: "Registration successful",
      sessionToken,
      recoveryCode,
      user: { id: String(user._id), name: user.name, email: user.email },
    });
  } catch (error) {
    next(error);
  }
});

async function openAiChat(messages, options = {}) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  const model = process.env.OPENAI_MODEL || "gpt-4o-mini";
  const result = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: options.temperature ?? 0.3,
      max_tokens: options.maxTokens ?? 500,
      response_format: options.json ? { type: "json_object" } : undefined,
      messages,
    }),
  });
  if (!result.ok) {
    const detail = await result.text();
    throw new Error(`OpenAI request failed (${result.status}): ${detail.slice(0, 300)}`);
  }
  const data = await result.json();
  return data.choices?.[0]?.message?.content?.trim() || "";
}

function localSuggestions(text, title = "") {
  const source = `${title} ${text}`.trim();
  const words = source.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((word) => word.length > 3);
  const stop = new Set(["this", "that", "with", "from", "have", "your", "about", "capsule", "file"]);
  const counts = new Map();
  for (const word of words) if (!stop.has(word)) counts.set(word, (counts.get(word) || 0) + 1);
  const tags = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([word]) => word);
  const clean = text.replace(/\s+/g, " ").trim();
  return {
    title: title || (clean ? clean.slice(0, 48) : "Untitled capsule"),
    description: clean ? clean.slice(0, 180) : "Shared with QR Capsule",
    summary: clean ? clean.slice(0, 240) : "No content available.",
    tags,
    collection: tags.includes("study") || tags.includes("notes") ? "Study" : tags.includes("work") ? "Work" : "General",
  };
}

function localChatAnswer(context, question) {
  const sentences = context.replace(/\s+/g, " ").split(/[.!?]+/).map((item) => item.trim()).filter((item) => item.length > 12);
  if (!sentences.length) return "This capsule does not contain enough readable text to answer the question.";
  const questionWords = question.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((word) => word.length > 3);
  const ranked = sentences.map((sentence) => {
    const lower = sentence.toLowerCase();
    const score = questionWords.reduce((sum, word) => sum + (lower.includes(word) ? 1 : 0), 0);
    return { sentence, score };
  }).sort((a, b) => b.score - a.score);
  const matches = ranked.filter((item) => item.score > 0).slice(0, 3).map((item) => item.sentence);
  const answer = matches.length ? matches.join(". ") + "." : sentences.slice(0, 3).join(". ") + ".";
  return `Local AI summary: ${answer}`;
}

function localSummarize(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "No readable content is available to summarize.";
  const sentences = clean.split(/[.!?\n]+/).map((item) => item.trim()).filter((item) => item.length > 18);
  if (!sentences.length) return clean.slice(0, 500);
  return sentences.slice(0, 3).join(". ") + (sentences.length > 1 ? "." : "");
}

function localKeyPoints(text, highlighted = false) {
  const clean = String(text || "").replace(/\r/g, "").trim();
  if (!clean) return "No readable content is available.";
  const blocks = clean.split(/\n+/).map((item) => item.trim()).filter((item) => item.length > 12);
  const sentences = clean.split(/[.!?]+/)
    .map((item) => item.replace(/^[\s\-*#0-9.)]+/, "").trim())
    .filter((item) => item.length > 12);
  const stop = new Set(["about", "after", "again", "because", "been", "being", "from", "have", "that", "their", "there", "these", "this", "with", "would"]);
  const frequencies = new Map();
  for (const sentence of sentences) {
    for (const word of sentence.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/)) {
      if (word.length > 4 && !stop.has(word)) frequencies.set(word, (frequencies.get(word) || 0) + 1);
    }
  }
  const ranked = sentences.map((sentence, index) => {
    const words = sentence.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/);
    const score = words.reduce((sum, word) => sum + (frequencies.get(word) || 0), 0) + (index < 2 ? 2 : 0);
    return { sentence, score };
  }).sort((a, b) => b.score - a.score);
  const picks = ranked.slice(0, 6).map((item) => item.sentence).filter(Boolean);
  if (!picks.length) return clean.slice(0, 800);
  return picks.map((item, index) => highlighted ? `**${index + 1}. ${item}**` : `- ${item}`).join("\n");
}

async function extractCapsuleText(capsule, pageRange = "") {
  if (capsule.capsuleType === "text") return capsule.content || "";
  if (capsule.capsuleType === "link") return `${capsule.title || ""}\n${capsule.description || ""}\n${capsule.url || ""}`;
  if (capsule.attachedFiles?.length > 1) {
    const sections = [];
    for (const file of capsule.attachedFiles) {
      const attachedText = await extractCapsuleText({
        capsuleType: "file",
        storedFilename: file.storedFilename,
        originalFilename: file.originalFilename,
        mimeType: file.mimeType,
        attachedFiles: [],
        aiOcrText: "",
      }, pageRange);
      if (attachedText) sections.push(`--- ${file.originalFilename} ---\n${attachedText}`);
    }
    if (sections.length) return sections.join("\n\n");
  }
  if (capsule.aiOcrText) return capsule.aiOcrText;
  const filePath = path.join(uploadDir, capsule.storedFilename);
  if (!fs.existsSync(filePath)) return "";
  const extension = path.extname(capsule.originalFilename || capsule.storedFilename).toLowerCase();
  if (capsule.mimeType === "application/pdf" || extension === ".pdf") {
    const pdfParse = require("pdf-parse/lib/pdf-parse.js");
    let pageNumber = 0;
    const parsed = await pdfParse(fs.readFileSync(filePath), {
      pagerender: async (pageData) => {
        pageNumber += 1;
        const content = await pageData.getTextContent({
          normalizeWhitespace: false,
          disableCombineTextItems: false,
        });
        let lastY;
        let pageText = "";
        for (const item of content.items) {
          if (lastY === item.transform?.[5] || !lastY) pageText += item.str;
          else pageText += `\n${item.str}`;
          lastY = item.transform?.[5];
        }
        return `\n--- Page ${pageNumber} ---\n${pageText}`;
      },
    });
    let text = String(parsed.text || "").trim();
    const range = String(pageRange || "").trim();
    if (range) {
      const match = range.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$|^(\d+)$/);
      if (!match) throw new Error("Enter a valid page number or range, for example 3 or 3-8.");
      const first = Number(match[1] || match[3]);
      const last = Math.min(Number(match[2] || first), parsed.numpages || Number.MAX_SAFE_INTEGER);
      if (first < 1 || last < first) throw new Error("Enter a valid page range.");
      const pages = text.split(/(?=\n--- Page \d+ ---)/).filter((block) => {
        const marker = block.match(/--- Page (\d+) ---/);
        if (!marker) return false;
        const number = Number(marker[1]);
        return number >= first && number <= last;
      });
      if (!pages.length) throw new Error(`No text was found on page ${first}${last !== first ? `-${last}` : ""}.`);
      text = pages.join("\n");
    }
    return text;
  }
  if (capsule.mimeType?.startsWith("text/") || [".txt", ".csv"].includes(extension)) {
    return fs.readFileSync(filePath, "utf8");
  }
  if (capsule.mimeType?.startsWith("image/") && process.env.OPENAI_API_KEY) {
    const base64 = fs.readFileSync(filePath).toString("base64");
    return openAiVisionText(capsule.mimeType, base64);
  }
  return `${capsule.title || ""}\n${capsule.description || ""}\n${capsule.originalFilename || ""}`;
}

const basicTranslations = {
  hi: { "hello": "नमस्ते", "thank you": "धन्यवाद", "important": "महत्वपूर्ण", "welcome": "स्वागत है", "please": "कृपया", "summary": "सारांश", "document": "दस्तावेज़", "information": "जानकारी", "study": "अध्ययन", "work": "काम", "personal": "व्यक्तिगत", "general": "सामान्य", "today": "आज", "tomorrow": "कल", "your": "आपका", "our": "हमारा", "my": "मेरा", "this": "यह", "that": "वह", "is": "है", "are": "हैं", "and": "और", "for": "के लिए", "with": "के साथ", "from": "से" },
  es: { "hello": "hola", "thank you": "gracias", "important": "importante", "welcome": "bienvenido", "please": "por favor", "summary": "resumen", "document": "documento", "information": "información", "study": "estudio", "work": "trabajo", "personal": "personal", "general": "general", "today": "hoy", "tomorrow": "mañana", "your": "tu", "our": "nuestro", "my": "mi", "this": "esto", "that": "eso", "is": "es", "are": "son", "and": "y", "for": "para", "with": "con", "from": "de" },
  fr: { "hello": "bonjour", "thank you": "merci", "important": "important", "welcome": "bienvenue", "please": "s'il vous plaît", "summary": "résumé", "document": "document", "information": "information", "study": "étude", "work": "travail", "personal": "personnel", "general": "général", "today": "aujourd'hui", "tomorrow": "demain", "your": "votre", "our": "notre", "my": "mon", "this": "ceci", "that": "cela", "is": "est", "are": "sont", "and": "et", "for": "pour", "with": "avec", "from": "de" },
};

async function aiSummarizeOrTranslate(text, action, language = "English") {
  if (!String(text || "").trim()) throw new Error("No readable text is available.");
  if (action === "translate") {
    try {
      const answer = await openAiChat([
        { role: "system", content: `Translate accurately to ${language}. Preserve names, numbers, links and document structure. Return only the translation.` },
        { role: "user", content: text.slice(0, 12000) },
      ], { maxTokens: 1600 });
      if (answer) return { output: answer, provider: "openai" };
    } catch (error) {
      console.warn("AI translation fallback:", error.message);
    }
    const languageCode = { Hindi: "hi", Spanish: "es", French: "fr" }[language];
    if (languageCode && basicTranslations[languageCode]) {
      const dictionary = basicTranslations[languageCode];
      const translated = text.replace(/\b[a-z][a-z'-]*\b/gi, (word) => dictionary[word.toLowerCase()] || word);
      return { output: translated, provider: "local-basic" };
    }
    return { output: text, provider: "local-basic" };
  }
  if (["keypoints", "highlight", "simplify"].includes(action)) {
    const prompts = {
      keypoints: "Extract 5-8 of the most important points. Use clear bullet points and include one-sentence takeaway.",
      highlight: "Highlight the most important ideas and important facts. Return only a numbered list; bold every key phrase.",
      simplify: "Rewrite the content in simple, clear language for a general reader. Keep the meaning and important facts; use short paragraphs.",
    };
    try {
      const answer = await openAiChat([
        { role: "system", content: prompts[action] },
        { role: "user", content: text.slice(0, 12000) },
      ], { maxTokens: action === "simplify" ? 1200 : 800 });
      if (answer) return { output: answer, provider: "openai" };
    } catch (error) {
      console.warn(`AI ${action} fallback:`, error.message);
    }
    if (action === "simplify") return { output: localSummarize(text), provider: "local" };
    return { output: localKeyPoints(text, action === "highlight"), provider: "local" };
  }
  try {
    const answer = await openAiChat([
      { role: "system", content: "Create a clear, accurate summary of the capsule content. Include 3-5 concise bullet points and a one-sentence takeaway. Return only the summary." },
      { role: "user", content: text.slice(0, 12000) },
    ], { maxTokens: 800 });
    if (answer) return { output: answer, provider: "openai" };
  } catch (error) {
    console.warn("AI summary fallback:", error.message);
  }
  return { output: localSummarize(text), provider: "local" };
}

function semanticTokens(value) {
  const stopWords = new Set(["about", "capsule", "from", "have", "that", "this", "with", "your", "what", "which", "where", "when"]);
  return new Set(String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2 && !stopWords.has(word))
    .map((word) => word.length > 5 ? word.replace(/(ies|ing|ed|s)$/i, "") : word));
}

function semanticScore(query, capsule) {
  const queryTokens = semanticTokens(query);
  const capsuleTokens = semanticTokens([
    capsule.title,
    capsule.description,
    capsule.category,
    capsule.collection,
    ...(capsule.tags || []),
    ...(capsule.aiTags || []),
    capsule.aiSummary,
    capsule.aiOcrText,
    capsule.content,
  ].join(" "));
  let score = 0;
  for (const token of queryTokens) {
    if (capsuleTokens.has(token)) score += 1;
  }
  return queryTokens.size ? score / queryTokens.size : 0;
}

async function suggestMetadata(text, title = "") {
  const prompt = `Analyze this capsule content and return JSON with:
- title: concise useful title
- description: 1-2 sentence description
- summary: concise summary
- tags: array of 3-8 short lowercase tags
- collection: one of Study, Work, Personal, General, or a specific useful collection name

Title: ${title || "(none)"}
Content: ${text.slice(0, 12000)}`;
  try {
    const answer = await openAiChat([
      { role: "system", content: "Return only valid JSON. Be concise and useful." },
      { role: "user", content: prompt },
    ], { json: true, maxTokens: 700 });
    if (answer) {
      const parsed = JSON.parse(answer);
      return {
        title: String(parsed.title || title).trim().slice(0, 100),
        description: String(parsed.description || "").trim().slice(0, 300),
        summary: String(parsed.summary || "").trim().slice(0, 500),
        tags: Array.isArray(parsed.tags) ? parsed.tags.map((tag) => String(tag).toLowerCase().trim()).filter(Boolean).slice(0, 8) : [],
        collection: String(parsed.collection || "General").trim().slice(0, 50),
      };
    }
  } catch (error) {
    console.warn("AI metadata fallback:", error.message);
  }
  return localSuggestions(text, title);
}

async function moderateText(text) {
  const prompt = `Moderate the following content for harmful, abusive, explicit, scam, or sensitive private information.
Return JSON: {"risk":"low|medium|high","reasons":[...],"safe":true|false,"recommendation":"..."}
Content: ${text.slice(0, 12000)}`;
  try {
    const answer = await openAiChat([
      { role: "system", content: "Content safety classifier. Return only valid JSON." },
      { role: "user", content: prompt },
    ], { json: true, maxTokens: 500 });
    if (answer) return JSON.parse(answer);
  } catch (error) {
    console.warn("AI moderation fallback:", error.message);
  }
  const lowered = text.toLowerCase();
  const risky = ["password", "credit card", "bank account", "otp", "ssn", "private key"];
  const found = risky.filter((item) => lowered.includes(item));
  return {
    risk: found.length ? "medium" : "low",
    reasons: found,
    safe: found.length === 0,
    recommendation: found.length ? "Review sensitive information before sharing." : "No obvious sensitive content detected.",
  };
}

app.get("/ai/search", authRequired, async (request, response, next) => {
  try {
    const query = String(request.query.q || "").trim();
    if (!query) return response.status(422).json({ detail: "Search text is required" });
    const capsules = await Capsule.find({ ownerId: request.userId });
    const results = capsules
      .map((capsule) => ({ capsule, score: semanticScore(query, capsule) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .map((item) => ({
        score: Math.round(item.score * 100),
        capsule: serializeCapsule(item.capsule, request),
      }));
    response.json({ results, provider: "local" });
  } catch (error) {
    next(error);
  }
});

app.get("/ai/workspace/analyze", authRequired, async (request, response, next) => {
  try {
    const capsules = await Capsule.find({ ownerId: request.userId });
    const now = new Date();
    const totals = {
      total: capsules.length,
      private: capsules.filter((capsule) => capsule.sharingStatus === "private").length,
      favorites: capsules.filter((capsule) => capsule.favorite).length,
      dormant: capsules.filter((capsule) => capsule.viewCount === 0 && capsule.downloadCount === 0).length,
      expiring: capsules.filter((capsule) => capsule.expiresAt && capsule.expiresAt > now).length,
      missingDescriptions: capsules.filter((capsule) => !String(capsule.description || "").trim()).length,
      untagged: capsules.filter((capsule) => !(capsule.tags?.length || capsule.aiTags?.length)).length,
    };
    const counts = new Map();
    for (const capsule of capsules) {
      for (const topic of [...(capsule.tags || []), ...(capsule.aiTags || []), capsule.collection, capsule.category]) {
        const name = String(topic || "").trim();
        if (name && name.toLowerCase().length && name.toLowerCase() !== "unsorted" && name.toLowerCase() !== "general") {
          counts.set(name, (counts.get(name) || 0) + 1);
        }
      }
    }
    const topTopics = [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);
    const described = totals.total - totals.missingDescriptions;
    const knowledgeScore = totals.total
      ? Math.round(((described + (totals.total - totals.untagged) + totals.favorites) / (totals.total * 3)) * 100)
      : 0;
    const needsAttention = totals.missingDescriptions + totals.untagged + totals.dormant;

    const actions = [];
    if (totals.untagged) actions.push({ title: "Organize untagged content", detail: `${totals.untagged} capsules have no usable tags`, target: "uploads" });
    if (totals.missingDescriptions) actions.push({ title: "Improve capsule descriptions", detail: `${totals.missingDescriptions} capsules are missing descriptions`, target: "uploads" });
    if (totals.dormant) actions.push({ title: "Review dormant capsules", detail: `${totals.dormant} capsules have no views or downloads`, target: "uploads" });
    if (totals.private) actions.push({ title: "Review private access", detail: `${totals.private} capsules require password protection`, target: "collections" });
    if (!actions.length) actions.push({ title: "Library is well organized", detail: "No major metadata or engagement gaps detected", target: "collections" });

    const corpus = capsules.map((capsule) => [
      capsule.title,
      capsule.description,
      capsule.category,
      capsule.collection,
      capsule.aiSummary,
      capsule.aiOcrText,
    ].filter(Boolean).join(" ")).join("\n").slice(0, 10000);
    let summary = totals.total
      ? `Your workspace contains ${totals.total} capsules across ${topTopics.length ? topTopics.length : "no indexed"} dominant topics. ${totals.dormant} are currently dormant and ${totals.private} are private.`
      : "Your AI workspace is ready. Create your first capsule to generate an intelligent library briefing.";
    try {
      if (process.env.OPENAI_API_KEY && corpus) {
        const aiSummary = await openAiChat([
          { role: "system", content: "You are an executive knowledge assistant. Analyze a user's capsule library and return one concise, actionable two-sentence briefing. Do not invent facts." },
          { role: "user", content: `Metrics: ${JSON.stringify(totals)}\nTopics: ${JSON.stringify(topTopics)}\nContent:\n${corpus}` },
        ], { maxTokens: 180 });
        if (aiSummary) summary = aiSummary;
      }
    } catch (error) {
      console.warn("Workspace AI summary fallback:", error.message);
    }

    const insights = [
      {
        label: "Knowledge",
        title: `${knowledgeScore}% library readiness`,
        detail: knowledgeScore >= 75 ? "Your library has strong descriptions and discovery metadata." : "Adding descriptions and tags will improve AI discovery.",
      },
      {
        label: "Privacy",
        title: `${totals.private} protected capsules`,
        detail: totals.private ? "Review private content periodically and remove expired access." : "No private capsules detected.",
      },
      {
        label: "Engagement",
        title: `${totals.dormant} dormant capsules`,
        detail: totals.dormant ? "Share or remove low-engagement capsules to keep the library focused." : "Every capsule has received activity.",
      },
    ];
    response.json({
      summary,
      provider: process.env.OPENAI_API_KEY ? "openai" : "local",
      metrics: { ...totals, knowledgeScore, needsAttention },
      topTopics,
      actions,
      insights,
    });
  } catch (error) {
    next(error);
  }
});

app.post("/ai/suggest", async (request, response, next) => {
  try {
    const text = String(request.body.text || request.body.description || "");
    const result = await suggestMetadata(text, String(request.body.title || ""));
    const moderation = await moderateText(text);
    response.json({ ...result, moderation, provider: process.env.OPENAI_API_KEY ? "openai" : "local" });
  } catch (error) {
    next(error);
  }
});

app.post("/auth/login", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, keyPrefix: "login" }), async (request, response, next) => {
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

app.post("/auth/recovery/setup", authRequired, async (request, response, next) => {
  try {
    const user = await User.findById(request.userId);
    if (!user) return response.status(404).json({ detail: "Account not found" });
    const recoveryCode = crypto.randomBytes(5).toString("hex").toUpperCase();
    user.recoveryCodeHash = await bcrypt.hash(recoveryCode, 10);
    await user.save();
    response.json({
      message: "Recovery code created",
      recoveryCode,
    });
  } catch (error) {
    next(error);
  }
});

app.post("/auth/recover", rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, keyPrefix: "recover" }), async (request, response, next) => {
  try {
    const email = String(request.body.email || "").trim().toLowerCase();
    const recoveryCode = String(request.body.recoveryCode || "").trim().toUpperCase();
    const password = String(request.body.password || "");
    if (!email.includes("@")) return response.status(422).json({ detail: "Enter a valid email" });
    if (!recoveryCode) return response.status(422).json({ detail: "Recovery code is required" });
    if (password.length < 8) return response.status(422).json({ detail: "Password must be at least 8 characters" });
    const user = await User.findOne({ email });
    if (!user?.recoveryCodeHash) return response.status(401).json({ detail: "Invalid email or recovery code" });
    const valid = await bcrypt.compare(recoveryCode, user.recoveryCodeHash);
    if (!valid) return response.status(401).json({ detail: "Invalid email or recovery code" });
    user.passwordHash = await bcrypt.hash(password, 12);
    await user.save();
    const sessionToken = jwt.sign({ userId: String(user._id) }, JWT_SECRET, { expiresIn: "7d" });
    response.json({
      message: "Password reset successful",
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

app.post("/upload-file", uploadMultiple.array("files", 20), async (request, response, next) => {
  try {
    if (!request.files?.length) return response.status(422).json({ detail: "At least one file is required" });
    const title = String(request.body.title || "").trim();
    if (!title) {
      request.files.forEach((file) => fs.existsSync(file.path) && fs.unlinkSync(file.path));
      return response.status(422).json({ detail: "Title is required" });
    }
    const privateCapsule = request.body.sharingStatus === "private";
    if (privateCapsule && !String(request.body.password || "").trim()) {
      request.files.forEach((file) => fs.existsSync(file.path) && fs.unlinkSync(file.path));
      return response.status(422).json({ detail: "A password is required for private capsules" });
    }
    const payload = authOptional(request);
    const qrSettings = readQrSettings(request.body);
    const tags = String(request.body.tags || "").split(",").map((tag) => tag.trim()).filter(Boolean);
    const primaryFile = request.files[0];
    const primaryExtension = path.extname(primaryFile.originalname).toLowerCase();
    const qrFilename = path.basename(primaryFile.filename, primaryExtension) + "_qr.png";
    const qrPath = path.join(uploadDir, qrFilename);
    const viewUrl = `${baseUrl(request)}/view/${encodeURIComponent(primaryFile.filename)}`;
    await QRCode.toFile(qrPath, viewUrl, {
      width: qrSettings.size,
      color: { dark: qrSettings.foreground, light: qrSettings.background },
    });

    const attachedFiles = request.files.map((file) => {
      const extension = path.extname(file.originalname).toLowerCase();
      return {
        originalFilename: path.basename(file.originalname),
        storedFilename: file.filename,
        mimeType: file.mimetype || "application/octet-stream",
        fileType: extension.slice(1),
        fileSize: file.size,
      };
    });
    const capsule = await Capsule.create({
      ownerId: payload?.userId || null,
      capsuleType: "file",
      title,
      description: String(request.body.description || "").trim(),
      originalFilename: attachedFiles.map((file) => file.originalFilename).join(", "),
      storedFilename: primaryFile.filename,
      attachedFiles,
      qrFilename,
      mimeType: primaryFile.mimetype || "application/octet-stream",
      fileType: primaryExtension.slice(1),
      fileSize: attachedFiles.reduce((total, file) => total + file.fileSize, 0),
      category: String(request.body.category || "General").trim() || "General",
      tags,
      collection: String(request.body.collection || "Unsorted").trim() || "Unsorted",
      sharingStatus: ["public", "private"].includes(request.body.sharingStatus) ? request.body.sharingStatus : "public",
      publicToken: crypto.randomBytes(24).toString("hex"),
      expiresAt: request.body.expiresAt ? new Date(request.body.expiresAt) : null,
      passwordHash: request.body.password ? await bcrypt.hash(String(request.body.password), 10) : null,
      qrSettings,
    });
    const capsules = [{
      filename: capsule.storedFilename,
      title: capsule.title,
      fileLink: viewUrl,
      qrLink: `${baseUrl(request)}/files/${encodeURIComponent(qrFilename)}`,
    }];
    response.status(201).json({
      message: `${request.files.length} file${request.files.length === 1 ? "" : "s"} uploaded and one QR code generated`,
      filename: capsules[0].filename,
      fileLink: capsules[0].fileLink,
      qrLink: capsules[0].qrLink,
      capsules,
    });
  } catch (error) {
    next(error);
  }
});

app.post("/unlock/:filename", async (request, response, next) => {
  try {
    const capsule = await Capsule.findOne({
      $or: [{ storedFilename: request.params.filename }, { "attachedFiles.storedFilename": request.params.filename }],
    });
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

app.post("/capsules/:filename/ai/analyze", authRequired, async (request, response, next) => {
  try {
    const capsule = await Capsule.findOne({ storedFilename: request.params.filename, ownerId: request.userId });
    if (!capsule) return response.status(404).json({ detail: "Capsule not found" });
    const text = await extractCapsuleText(capsule);
    const metadata = await suggestMetadata(text, capsule.title);
    const moderation = await moderateText(text);
    capsule.aiSummary = metadata.summary;
    capsule.aiTags = metadata.tags;
    capsule.aiSuggestedCollection = metadata.collection;
    capsule.aiModeration = moderation;
    await capsule.save();
    response.json({ ...metadata, moderation });
  } catch (error) {
    next(error);
  }
});

app.post("/capsules/:filename/ai/chat", authRequired, async (request, response, next) => {
  try {
    const capsule = await Capsule.findOne({ storedFilename: request.params.filename, ownerId: request.userId });
    if (!capsule) return response.status(404).json({ detail: "Capsule not found" });
    const question = String(request.body.message || "").trim();
    if (!question) return response.status(422).json({ detail: "Message is required" });
    const pageRange = String(request.body.pageRange || "").slice(0, 30);
    const extractedText = await extractCapsuleText(capsule, pageRange);
    const context = [
      capsule.title,
      capsule.description,
      capsule.url,
      extractedText,
      capsule.aiSummary,
    ].filter(Boolean).join("\n").slice(0, 12000);
    let answer = "";
    try {
      answer = await openAiChat([
        { role: "system", content: "You are a helpful assistant answering questions only from the provided capsule context. If the context does not contain the answer, say so clearly." },
        { role: "user", content: `Capsule context:\n${context}\n\nQuestion: ${question}` },
      ], { maxTokens: 700 });
    } catch (error) {
      answer = "";
      console.warn("AI chat fallback:", error.message);
    }
    if (!answer) {
      answer = localChatAnswer(context, question);
    }
    capsule.aiChat.push({ role: "user", content: question });
    capsule.aiChat.push({ role: "assistant", content: answer });
    if (capsule.aiChat.length > 40) capsule.aiChat = capsule.aiChat.slice(-40);
    await capsule.save();
    response.json({ answer, provider: answer.startsWith("Local AI summary:") ? "local" : "openai", history: capsule.aiChat });
  } catch (error) {
    next(error);
  }
});

app.post("/capsules/:filename/ai/action", authRequired, async (request, response, next) => {
  try {
    const capsule = await Capsule.findOne({ storedFilename: request.params.filename, ownerId: request.userId });
    if (!capsule) return response.status(404).json({ detail: "Capsule not found" });
    const supportedActions = new Set(["translate", "summarize", "keypoints", "highlight", "simplify"]);
    const action = supportedActions.has(request.body.action) ? request.body.action : "summarize";
    const language = String(request.body.language || "English").slice(0, 40);
    const pageRange = String(request.body.pageRange || "").slice(0, 30);
    const text = await extractCapsuleText(capsule, pageRange);
    const result = await aiSummarizeOrTranslate(text, action, language);
    if (action === "summarize") {
      capsule.aiSummary = result.output.slice(0, 500);
      await capsule.save();
    }
    response.json({ action, language, pageRange: pageRange || null, ...result });
  } catch (error) {
    next(error);
  }
});

app.post("/capsules/:filename/ai/public-action", async (request, response, next) => {
  try {
    const capsule = await Capsule.findOne({
      $or: [{ storedFilename: request.params.filename }, { "attachedFiles.storedFilename": request.params.filename }],
    });
    if (!capsule) return response.status(404).json({ detail: "Capsule not found" });
    if (!(await passProtectedCapsule(capsule, request))) return response.status(401).json({ detail: "Capsule password required" });
    if (capsule.expiresAt && new Date(capsule.expiresAt) < new Date()) return response.status(410).json({ detail: "This capsule has expired" });
    const supportedActions = new Set(["translate", "summarize", "keypoints", "highlight", "simplify"]);
    const action = supportedActions.has(request.body.action) ? request.body.action : "summarize";
    const language = String(request.body.language || "English").slice(0, 40);
    const pageRange = String(request.body.pageRange || "").slice(0, 30);
    const text = await extractCapsuleText(capsule, pageRange);
    const result = await aiSummarizeOrTranslate(text, action, language);
    response.json({ action, language, pageRange: pageRange || null, ...result });
  } catch (error) {
    next(error);
  }
});

app.post("/capsules/:filename/ai/ocr", authRequired, async (request, response, next) => {
  try {
    const capsule = await Capsule.findOne({ storedFilename: request.params.filename, ownerId: request.userId });
    if (!capsule) return response.status(404).json({ detail: "Capsule not found" });
    const filePath = path.join(uploadDir, capsule.storedFilename);
    if (!fs.existsSync(filePath)) return response.status(404).json({ detail: "File not found" });

    let text = "";
    if (capsule.mimeType === "application/pdf" || path.extname(capsule.originalFilename || "").toLowerCase() === ".pdf") {
      const pdfParse = require("pdf-parse/lib/pdf-parse.js");
      const parsed = await pdfParse(fs.readFileSync(filePath));
      text = String(parsed.text || "").trim();
    } else if (capsule.mimeType.startsWith("text/")) {
      text = fs.readFileSync(filePath, "utf8");
    } else if (capsule.mimeType.startsWith("image/") && process.env.OPENAI_API_KEY) {
      const base64 = fs.readFileSync(filePath).toString("base64");
      text = await openAiVisionText(capsule.mimeType, base64);
    }

    if (!text) text = "No readable text was found in this capsule.";
    const metadata = await suggestMetadata(text, capsule.title);
    const moderation = await moderateText(text);
    capsule.aiOcrText = text.slice(0, 50000);
    capsule.aiSummary = metadata.summary;
    capsule.aiTags = metadata.tags;
    capsule.aiSuggestedCollection = metadata.collection;
    capsule.aiModeration = moderation;
    await capsule.save();
    response.json({ text: capsule.aiOcrText, ...metadata, moderation });
  } catch (error) {
    next(error);
  }
});

async function openAiVisionText(mimeType, base64) {
  const apiKey = process.env.OPENAI_API_KEY;
  const result = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: process.env.OPENAI_VISION_MODEL || "gpt-4o-mini",
      max_tokens: 1200,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "Extract all readable text from this image. Preserve useful structure and return plain text only." },
          { type: "image_url", image_url: { url: `data:${mimeType};base64,${base64}` } },
        ],
      }],
    }),
  });
  if (!result.ok) throw new Error(`OpenAI OCR failed (${result.status})`);
  const data = await result.json();
  return data.choices?.[0]?.message?.content?.trim() || "";
}

app.get("/capsules/:filename/ai/recommendations", authRequired, async (request, response, next) => {
  try {
    const capsule = await Capsule.findOne({ storedFilename: request.params.filename, ownerId: request.userId });
    if (!capsule) return response.status(404).json({ detail: "Capsule not found" });
    const others = await Capsule.find({ ownerId: request.userId, storedFilename: { $ne: capsule.storedFilename } }).limit(30);
    const source = new Set([...(capsule.tags || []), ...(capsule.aiTags || []), capsule.category, capsule.collection].map((value) => String(value || "").toLowerCase()).filter(Boolean));
    const recommendations = others.map((item) => {
      const values = new Set([...(item.tags || []), ...(item.aiTags || []), item.category, item.collection].map((value) => String(value || "").toLower()));
      const score = [...source].reduce((sum, value) => sum + (values.has(value) ? 1 : 0), 0);
      return { capsule: serializeCapsule(item, request), score };
    }).sort((a, b) => b.score - a.score).slice(0, 6);
    response.json({ recommendations });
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
    const attachedNames = (capsule.attachedFiles || []).map((file) => file.storedFilename);
    for (const name of [...new Set([capsule.storedFilename, capsule.qrFilename, ...attachedNames])]) {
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
    const capsule = await Capsule.findOne({
      $or: [{ storedFilename: filename }, { "attachedFiles.storedFilename": filename }],
    });
    if (capsule && !(capsule.attachedFiles?.length > 1)) {
      const suffix = ` - ${path.basename(capsule.originalFilename || "", path.extname(capsule.originalFilename || ""))}${path.extname(capsule.originalFilename || "")}`;
      const baseTitle = capsule.title.endsWith(suffix)
        ? capsule.title.slice(0, -suffix.length)
        : "";
      if (baseTitle && capsule.createdAt) {
        const escapedBase = baseTitle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const siblings = await Capsule.find({
          ownerId: capsule.ownerId || null,
          title: new RegExp(`^${escapedBase} - `),
          createdAt: {
            $gte: new Date(capsule.createdAt.getTime() - 10 * 60 * 1000),
            $lte: new Date(capsule.createdAt.getTime() + 10 * 60 * 1000),
          },
        }).select("originalFilename storedFilename mimeType");
        if (siblings.length > 1) {
          capsule.attachedFiles = siblings.map((sibling) => ({
            originalFilename: sibling.originalFilename,
            storedFilename: sibling.storedFilename,
            mimeType: sibling.mimeType,
            fileType: path.extname(sibling.originalFilename).slice(1),
            fileSize: sibling.fileSize || 0,
          }));
        }
      }
    }
    if (!(await passProtectedCapsule(capsule, request))) {
    return sendUnlockPage(response, filename);
  }
  if (capsule?.expiresAt && new Date(capsule.expiresAt) < new Date()) {
    return response.status(410).send("This capsule has expired");
    }
    if (capsule) {
      capsule.viewCount += 1;
      await capsule.save();
    }

    const title = escapeHtml(capsule?.title || filename);
    const description = escapeHtml(capsule?.description || "");
    const multiFileCount = capsule?.attachedFiles?.length || 0;
    const mimeType = guessMime(filename);
    const preview = multiFileCount > 1
      ? ""
      : capsule?.capsuleType === "text"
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
    const attachedFiles = (() => {
      if (!capsule) return "";
      let files = capsule.attachedFiles?.length
        ? [...capsule.attachedFiles]
        : [{
            originalFilename: capsule.originalFilename || filename,
            storedFilename: capsule.storedFilename || filename,
            mimeType: capsule.mimeType || guessMime(filename),
          }];
      const uniqueFiles = files.filter((file, index, all) =>
        all.findIndex((item) => item.storedFilename === file.storedFilename) === index
      );
      if (uniqueFiles.length < 2) return "";
      return `<section class="file-list"><h3>Files in this capsule (${uniqueFiles.length})</h3>${uniqueFiles.map((file) => {
          const fileName = escapeHtml(file.originalFilename);
          const storedName = encodeURIComponent(file.storedFilename);
          return `<div class="file-row"><span>${fileName}</span><span><a href="/files/${storedName}" target="_blank" rel="noreferrer">Open</a><a href="/download/${storedName}" download>Download</a></span></div>`;
        }).join("")}</section>`;
    })();
    const singleDownload = capsule?.attachedFiles?.length > 1
      ? ""
      : `<br><a class="download" href="/download/${encodeURIComponent(filename)}" download>Download File</a>`;
    const aiPanel = `<section class="ai-panel"><div class="ai-heading"><div><span>AI CAPSULE ASSISTANT</span><h3>Understand this capsule</h3></div><b id="aiProvider">Ready</b></div><div class="ai-tools"><button data-action="summarize" type="button">✦ Summarize</button><button data-action="keypoints" type="button">Key points</button><button data-action="highlight" type="button">Highlight</button><button data-action="simplify" type="button">Explain simply</button><input id="pageRange" aria-label="PDF pages" placeholder="Pages: 3 or 3-8"><select id="language" aria-label="Translation language"><option value="Hindi">Hindi</option><option value="English">English</option><option value="Spanish">Spanish</option><option value="French">French</option><option value="German">German</option></select><button data-action="translate" type="button">Translate</button></div><pre id="aiOutput" hidden></pre></section>`;
    response.type("html").send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>QR CAPSULE</title><style>body{margin:0;font-family:Arial,sans-serif;background:#090d21;color:white;text-align:center;padding:30px 16px}main{max-width:900px;margin:auto}.card{background:#171b38;border-radius:18px;padding:24px}h1{color:#9d8cff}img,video,iframe{width:100%;max-height:520px;border:0;border-radius:12px;background:white}.download{display:inline-block;margin-top:20px;background:linear-gradient(90deg,#536dfe,#a855f7);color:white;text-decoration:none;padding:13px 22px;border-radius:10px;font-weight:bold}.unsupported{padding:50px 20px;background:#242950;border-radius:12px}    .file-list{margin-top:16px;text-align:left}.file-list h3{margin:0 0 8px}.file-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:8px;padding:12px 14px;border:1px solid rgba(255,255,255,.1);border-radius:10px;background:#242950}.file-row>span:first-child{overflow:hidden;text-overflow:ellipsis}.file-row>span:last-child{display:flex;gap:8px;flex-shrink:0}.file-row a{padding:7px 9px;border-radius:8px;background:#303862;color:#fff;text-decoration:none}.ai-panel{margin-top:18px;text-align:left;border:1px solid rgba(157,140,255,.22);border-radius:16px;background:#11162f;padding:16px}.ai-heading{display:flex;justify-content:space-between;align-items:center}.ai-heading span{color:#b6adff;font-size:10px;font-weight:bold;letter-spacing:1.5px}.ai-heading h3{margin:5px 0 0}.ai-heading b{color:#67ddb0;font-size:11px}.ai-tools{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-top:14px}.ai-tools button,.ai-tools select,.ai-tools input{min-width:0;min-height:42px;border:1px solid rgba(255,255,255,.1);border-radius:9px;background:#1b2142;color:white;padding:9px}.ai-tools button{cursor:pointer}.ai-tools button:first-child{background:linear-gradient(135deg,#7465ff,#9d75ff);border:0;font-weight:bold}.ai-tools input::placeholder{color:#9ea5c2}#aiOutput{max-height:320px;overflow:auto;white-space:pre-wrap;text-align:left;margin:14px 0 0;border-radius:10px;background:#22284d;padding:14px;font:14px/1.55 Arial,sans-serif}@media(max-width:600px){.ai-tools{grid-template-columns:1fr}.card{padding:16px}}</style></head><body><main><div class="card"><h1>QR CAPSULE</h1>    <h2>${title}</h2><p>${description}</p>${preview}${attachedFiles}${singleDownload}${aiPanel}</div></main><script>
const output=document.getElementById('aiOutput'),provider=document.getElementById('aiProvider');
async function runAI(action,button){button.disabled=true;output.hidden=false;output.textContent='AI is reading this capsule...';provider.textContent='Working';try{const result=await fetch('/capsules/${encodeURIComponent(filename)}/ai/public-action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,language:document.getElementById('language').value,pageRange:document.getElementById('pageRange').value})});const data=await result.json();if(!result.ok)throw new Error(data.detail||'AI request failed');output.textContent=(data.pageRange?'Scope: pages '+data.pageRange+'\\n\\n':'')+data.output;provider.textContent=data.provider==='openai'?'OpenAI':data.provider==='local-basic'?'Basic translation':'Local AI';}catch(error){output.textContent=error.message;provider.textContent='Unavailable';}finally{button.disabled=false;}}
document.querySelectorAll('[data-action]').forEach((button)=>button.addEventListener('click',()=>runAI(button.dataset.action,button)));
</script></body></html>`);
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
      const capsule = await Capsule.findOne({
        $or: [{ storedFilename: filename }, { "attachedFiles.storedFilename": filename }],
      });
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
    const capsule = await Capsule.findOne({
      $or: [{ storedFilename: request.params.filename }, { "attachedFiles.storedFilename": request.params.filename }],
    });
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
    const attachedFile = (capsule?.attachedFiles || []).find((file) => file.storedFilename === request.params.filename);
    response.download(filePath, attachedFile?.originalFilename || capsule?.originalFilename || request.params.filename);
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
    aiSummary: capsule.aiSummary,
    aiTags: capsule.aiTags,
    aiSuggestedCollection: capsule.aiSuggestedCollection,
    aiModeration: capsule.aiModeration,
    aiOcrText: capsule.aiOcrText,
    aiChat: capsule.aiChat,
    fileType: capsule.fileType,
    mimeType: capsule.mimeType,
    fileSize: capsule.fileSize,
    sharingStatus: capsule.sharingStatus,
    createdAt: capsule.createdAt,
    updatedAt: capsule.updatedAt,
    expiresAt: capsule.expiresAt,
    fileLink: `${baseUrl(request)}/view/${encodeURIComponent(capsule.storedFilename)}`,
    qrLink: `${baseUrl(request)}/files/${encodeURIComponent(capsule.qrFilename)}`,
    attachedFiles: (capsule.attachedFiles || []).map((file) => ({
      originalFilename: file.originalFilename,
      storedFilename: file.storedFilename,
      mimeType: file.mimeType,
      fileType: file.fileType,
      fileSize: file.fileSize,
    })),
    attachedFileCount: capsule.attachedFiles?.length || 0,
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
      try {
        await QRCode.toFile(qrPath, viewUrl);
      } catch (error) {
        console.warn(`Could not create QR for legacy file ${fileName}: ${error.message}`);
      }
    }

    if (existing) {
      if (!existing.qrFilename || existing.qrFilename !== qrFilename) {
        existing.qrFilename = qrFilename;
        await existing.save();
      }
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

async function refreshPublicCapsuleQrs() {
  if (mongoose.connection.readyState !== 1) return;
  const configured = String(PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/$/, "");
  const isPrivateLanUrl = /^https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|10(?:\.\d{1,3}){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2})(?::\d+)?(?:\/|$)/i.test(configured);
  if (!configured || isPrivateLanUrl) return;
  const capsules = await Capsule.find({ storedFilename: { $exists: true, $ne: "" } }).select("storedFilename qrFilename qrSettings");
  for (const capsule of capsules) {
    const qrFilename = capsule.qrFilename || path.basename(capsule.storedFilename, path.extname(capsule.storedFilename)) + "_qr.png";
    const qrPath = path.join(uploadDir, qrFilename);
    if (fs.existsSync(qrPath)) continue;
    const viewUrl = `${configured}/view/${encodeURIComponent(capsule.storedFilename)}`;
    await QRCode.toFile(qrPath, viewUrl, {
      width: capsule.qrSettings?.size || 260,
      color: {
        dark: capsule.qrSettings?.foreground || "#17113b",
        light: capsule.qrSettings?.background || "#ffffff",
      },
    });
  }
}

const frontendDist = path.resolve(__dirname, "..", "frontend", "dist");
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist, {
    setHeaders(response, filePath) {
      if (filePath.endsWith("index.html") || filePath.endsWith("sw.js") || filePath.endsWith("manifest.webmanifest")) {
        response.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      }
    },
  }));
  app.use((request, response, next) => {
    if (request.method !== "GET" || request.path.startsWith("/auth") || request.path.startsWith("/capsules")
      || request.path.startsWith("/view") || request.path.startsWith("/files") || request.path.startsWith("/download")
      || request.path.startsWith("/dashboard") || request.path.startsWith("/unlock") || request.path.startsWith("/my-files")) {
      return next();
    }
    response.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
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
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`QR CAPSULE MERN API running on http://0.0.0.0:${PORT}`);
  });
  mongoose.connect(mongoUri, {
    serverSelectionTimeoutMS: process.env.NODE_ENV === "test" ? 3000 : 10000,
  }).then(async () => {
    await migrateLegacyFiles();
    await refreshPublicCapsuleQrs();
  }).catch((error) => {
    console.error("MongoDB connection failed:", error.message);
  });
}

start();
