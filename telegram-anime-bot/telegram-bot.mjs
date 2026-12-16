import http from "node:http";
import { readFile, writeFile, mkdir, stat, rename, rm } from "node:fs/promises";
import { createReadStream, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { randomUUID, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  episodeDownloadName,
  formatBytes,
  friendlyDownloadName,
  groupItems,
  groupKeyOf,
  LIBRARY_QUALITIES,
  normalizeQuality,
  parseEpisodeCaption,
  parseStoreCaption,
  qualityRank,
  slugifyTitle,
} from "./media.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* Load .env for local runs. Platform env vars always win; .env is gitignored. */
try {
  const envText = readFileSync(path.join(__dirname, ".env"), "utf8");
  for (const line of envText.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || line.trim().startsWith("#")) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(match[1] in process.env)) process.env[match[1]] = value;
  }
} catch {
  /* no .env file: use the real environment */
}

/* ---------------- Config (settings file + environment) ---------------- */
const DATA_DIR = path.join(__dirname, "data");
const SETTINGS_PATH = path.resolve(process.env.SETTINGS_PATH || path.join(DATA_DIR, "settings.json"));
const ADMIN_KEY_PATH = path.join(path.dirname(SETTINGS_PATH), "admin-key.txt");

function loadSettings() {
  try {
    const parsed = JSON.parse(readFileSync(SETTINGS_PATH, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

const SETTINGS = loadSettings();

// A saved admin setting wins over .env; environment-only values (public URL,
// webhook secret, storage paths) still come from the environment.
const TOKEN = String(SETTINGS.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN || "").trim();
const OWNER_ID = String(SETTINGS.telegramOwnerId || process.env.TELEGRAM_OWNER_ID || "").trim();
const API_ID = String(SETTINGS.telegramApiId || process.env.TELEGRAM_API_ID || "").trim();
const API_HASH = String(SETTINGS.telegramApiHash || process.env.TELEGRAM_API_HASH || "").trim();
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || "";
const BOT_MODE = (process.env.BOT_MODE || "webhook").toLowerCase();
const PORT = Number(process.env.PORT || 10000);
const STORE_CAPTION = (process.env.STORE_CAPTION || "store").toLowerCase();
const MAX_FILE_BYTES = Number(process.env.MAX_FILE_BYTES || 20 * 1024 * 1024);
// The "store ..." download flow keeps a local copy in memory, so it stays small.
const MAX_STORED_FILE_BYTES = Number(process.env.MAX_STORED_FILE_BYTES || 100 * 1024 * 1024);
const MEDIA_GROUP_DELAY_MS = Math.max(300, Number(process.env.MEDIA_GROUP_DELAY_MS) || 1500);

const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, "data", "uploads"));
const SITE_DIR = path.resolve(process.env.SITE_DIR || path.join(__dirname, "site"));
const METADATA_PATH = path.resolve(process.env.METADATA_PATH || path.join(__dirname, "data", "files.json"));
const LIBRARY_PATH = path.resolve(
  process.env.LIBRARY_PATH || path.join(path.dirname(METADATA_PATH), "library.json")
);

const WEBHOOK_PATH = "/telegram/webhook";
const PUBLIC_BASE_URL = stripTrailingSlash(
  process.env.PUBLIC_BASE_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    `http://localhost:${PORT}`
);
const WEBHOOK_URL = stripTrailingSlash(process.env.WEBHOOK_URL || `${PUBLIC_BASE_URL}${WEBHOOK_PATH}`);
const SITE_BASE = stripTrailingSlash(
  process.env.ANIME_SITE_URL || "https://blackdevil320-art.github.io/anime-library-v2"
);
const WELCOME_IMAGE_PATH = path.join(__dirname, "assets", "welcome.png");

const CORS_ORIGIN = SETTINGS.corsOrigin || process.env.CORS_ORIGIN || "*";
let BOT_USERNAME = String(process.env.BOT_USERNAME || "").replace(/^@/, "").trim();

const TELEGRAM_API_ROOT = stripTrailingSlash(
  process.env.TELEGRAM_API_ROOT || "https://api.telegram.org"
);
const TG_API = `${TELEGRAM_API_ROOT}/bot${TOKEN}`;
const TG_FILE_API = `${TELEGRAM_API_ROOT}/file/bot${TOKEN}`;

const SETUP_MODE = !TOKEN || !OWNER_ID;
const SETUP_MESSAGE = "Telegram is not configured yet. Open /admin in the browser and add the bot token and owner ID.";
if (SETUP_MODE) {
  console.log(SETUP_MESSAGE);
}

/* ---------------- Admin dashboard ---------------- */
const ADMIN_SESSION_MS = 30 * 60 * 1000;
const adminSessions = new Map();
const loginFailures = new Map();

function loadOrCreateAdminKey() {
  const fromEnv = String(process.env.ADMIN_KEY || "").trim();
  if (fromEnv) return fromEnv;
  try {
    const existing = readFileSync(ADMIN_KEY_PATH, "utf8").trim();
    if (existing) return existing;
  } catch {
    /* first run */
  }
  const key = randomBytes(18).toString("base64url");
  mkdirSync(path.dirname(ADMIN_KEY_PATH), { recursive: true });
  writeFileSync(ADMIN_KEY_PATH, key, { mode: 0o600 });
  return key;
}

const ADMIN_KEY = loadOrCreateAdminKey();

function digestText(value) {
  return createHash("sha256").update(String(value || "")).digest();
}

function safeEqual(a, b) {
  return timingSafeEqual(digestText(a), digestText(b));
}

function bearerToken(req) {
  const value = String(req.headers.authorization || "");
  return value.startsWith("Bearer ") ? value.slice(7).trim() : "";
}

function createAdminSession() {
  const now = Date.now();
  for (const [token, expiresAt] of adminSessions) {
    if (expiresAt <= now) adminSessions.delete(token);
  }
  const token = randomBytes(24).toString("base64url");
  adminSessions.set(token, now + ADMIN_SESSION_MS);
  return token;
}

function hasAdminSession(req) {
  const token = bearerToken(req);
  if (!token) return false;
  const expiresAt = adminSessions.get(token);
  if (!expiresAt) return false;
  if (expiresAt <= Date.now()) {
    adminSessions.delete(token);
    return false;
  }
  return true;
}

function maskSecret(value) {
  const text = String(value || "");
  if (!text) return "";
  return text.length <= 8 ? "••••" : `••••${text.slice(-4)}`;
}

function clientAddress(req) {
  const forwarded = String(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"] || "")
    .split(",")[0]
    .trim();
  return (forwarded || String(req.socket.remoteAddress || "")).replace(/^::ffff:/, "");
}

function canAttemptLogin(ip) {
  const entry = loginFailures.get(ip);
  if (!entry) return true;
  if (entry.resetAt <= Date.now()) {
    loginFailures.delete(ip);
    return true;
  }
  return entry.count < 8;
}

function recordLoginFailure(ip) {
  const entry = loginFailures.get(ip);
  if (!entry || entry.resetAt <= Date.now()) {
    loginFailures.set(ip, { count: 1, resetAt: Date.now() + 10 * 60 * 1000 });
    return;
  }
  entry.count += 1;
}

function bodyLength(body) {
  if (body === undefined || body === null) return 0;
  return Buffer.isBuffer(body) ? body.length : Buffer.byteLength(String(body));
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": bodyLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
  });
  res.end(body);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": bodyLength(html),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'",
  });
  res.end(html);
}

function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Request body is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("Invalid JSON body."));
      }
    });
    req.on("error", reject);
  });
}

async function testTelegramToken(rawToken) {
  const token = String(rawToken || TOKEN || "").trim();
  if (!token) throw new Error("No bot token saved yet.");
  const response = await fetch(`${TELEGRAM_API_ROOT}/bot${token}/getMe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok) {
    throw new Error(data?.description || `Telegram getMe failed (${response.status})`);
  }
  return data.result;
}

function adminSettingsView() {
  return {
    configured: !SETUP_MODE,
    token: { set: Boolean(TOKEN), preview: maskSecret(TOKEN) },
    ownerId: OWNER_ID,
    apiId: API_ID,
    apiHash: { set: Boolean(API_HASH), preview: maskSecret(API_HASH) },
    corsOrigin: CORS_ORIGIN,
    botUsername: BOT_USERNAME,
    mode: BOT_MODE,
    publicBaseUrl: PUBLIC_BASE_URL,
  };
}

async function saveAdminSettings(input) {
  const body = input && typeof input === "object" ? input : {};
  const current = loadSettings();

  const tokenInput = String(body.botToken || "").trim();
  if (tokenInput && !/^\d{5,15}:[A-Za-z0-9_-]{20,}$/.test(tokenInput)) {
    throw new Error("Bot token format looks wrong. Copy the full token from BotFather.");
  }
  const nextToken = tokenInput || String(current.telegramBotToken || TOKEN || "").trim();
  if (!nextToken) throw new Error("Bot token is required for the first setup.");

  const ownerId = String(body.ownerId || "").trim();
  if (!/^\d{5,20}$/.test(ownerId)) {
    throw new Error("Owner ID must be a numeric Telegram user ID.");
  }

  const apiId = String(body.apiId || "").trim();
  if (apiId && !/^\d{1,12}$/.test(apiId)) throw new Error("API ID must be numeric.");

  const apiHashInput = String(body.apiHash || "").trim();
  if (apiHashInput && !/^[a-fA-F0-9]{32}$/.test(apiHashInput)) {
    throw new Error("API hash must be 32 hex characters.");
  }
  const nextApiHash = apiHashInput || String(current.telegramApiHash || API_HASH || "").trim();

  const corsOrigin = String(body.corsOrigin || "*").trim();
  if (corsOrigin !== "*" && !/^https?:\/\/[^\s]+$/i.test(corsOrigin)) {
    throw new Error("CORS origin must be * or an http(s) URL.");
  }

  const next = {
    ...current,
    telegramBotToken: nextToken,
    telegramOwnerId: ownerId,
    telegramApiId: apiId,
    telegramApiHash: nextApiHash,
    corsOrigin,
    updatedAt: new Date().toISOString(),
  };
  await mkdir(path.dirname(SETTINGS_PATH), { recursive: true });
  await writeFileAtomic(SETTINGS_PATH, JSON.stringify(next, null, 2));
  return next;
}

async function adminStatus() {
  const [library, list] = await Promise.all([readLibrary(), readMetadata()]);
  const shows = Object.keys(library.shows || {});
  let episodes = 0;
  for (const slug of Object.keys(library.episodes || {})) {
    episodes += Object.keys(library.episodes[slug] || {}).length;
  }
  return {
    configured: !SETUP_MODE,
    mode: BOT_MODE,
    uptime: Math.floor(process.uptime()),
    titles: shows.length,
    episodes,
    downloads: list.length,
    botUsername: BOT_USERNAME,
    publicBaseUrl: PUBLIC_BASE_URL,
    apiRoot: TELEGRAM_API_ROOT,
    localApi: TELEGRAM_API_ROOT !== "https://api.telegram.org",
    maxUploadBytes: MAX_FILE_BYTES,
  };
}

function adminLibraryView(library) {
  const shows = Object.entries(library.shows || {})
    .map(([slug, show]) => {
      const numbers = episodeNumbers(library, { ...show, slug });
      const qualities = [
        ...new Set(
          numbers.flatMap((number) =>
            Object.keys(library.episodes?.[slug]?.[String(number)] || {})
          )
        ),
      ].sort((a, b) => qualityRank(b) - qualityRank(a));
      return {
        slug,
        title: show.title || slug,
        year: show.year || "",
        episodeCount: numbers.length,
        qualities,
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
  return { shows, botUsername: BOT_USERNAME };
}

async function handleAdmin(req, res, pathname) {
  try {
    if (req.method === "GET" && (pathname === "/admin" || pathname === "/admin/")) {
      const html = await readFile(path.join(__dirname, "admin.html"), "utf8");
      return sendHtml(res, 200, html);
    }

    if (req.method === "POST" && pathname === "/admin/api/login") {
      const ip = clientAddress(req);
      if (!canAttemptLogin(ip)) {
        return sendJson(res, 429, { error: "Too many attempts. Try again in a few minutes." });
      }
      const body = await readJsonBody(req);
      if (!safeEqual(body.key, ADMIN_KEY)) {
        recordLoginFailure(ip);
        return sendJson(res, 401, { error: "Invalid admin key." });
      }
      loginFailures.delete(ip);
      return sendJson(res, 200, {
        token: createAdminSession(),
        expiresIn: Math.floor(ADMIN_SESSION_MS / 1000),
      });
    }

    if (!pathname.startsWith("/admin/api/")) {
      return sendJson(res, 404, { error: "Not found." });
    }
    if (!hasAdminSession(req)) {
      return sendJson(res, 401, { error: "Sign in first." });
    }

    if (req.method === "POST" && pathname === "/admin/api/logout") {
      adminSessions.delete(bearerToken(req));
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "GET" && pathname === "/admin/api/settings") {
      return sendJson(res, 200, adminSettingsView());
    }
    if (req.method === "GET" && pathname === "/admin/api/status") {
      return sendJson(res, 200, await adminStatus());
    }
    if (req.method === "GET" && pathname === "/admin/api/library") {
      const library = await readLibrary();
      return sendJson(res, 200, adminLibraryView(library));
    }
    if (req.method === "POST" && pathname === "/admin/api/test") {
      const body = await readJsonBody(req);
      const me = await testTelegramToken(body.botToken);
      return sendJson(res, 200, {
        ok: true,
        username: String(me?.username || ""),
        first_name: String(me?.first_name || ""),
      });
    }
    if (req.method === "POST" && pathname === "/admin/api/settings") {
      const body = await readJsonBody(req);
      await saveAdminSettings(body);
      sendJson(res, 200, { ok: true, restart: true });
      // The launcher watches for this code and starts the bot again with the
      // new settings. Running the bot manually? Restart it once.
      setTimeout(() => process.exit(42), 500);
      return;
    }

    return sendJson(res, 404, { error: "Unknown admin endpoint." });
  } catch (error) {
    return sendJson(res, 400, { error: error.message });
  }
}

console.log(`Admin panel: ${PUBLIC_BASE_URL}/admin`);
if (!process.env.ADMIN_KEY) console.log(`Admin key: ${ADMIN_KEY}`);

/* ---------------- Small helpers ---------------- */
function stripTrailingSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function safeOriginalName(name) {
  const base = path.basename(String(name || "file")).replace(/[\r\n\0]/g, "").slice(0, 160);
  return base.replace(/[^A-Za-z0-9._ -]/g, "_").trim() || "file";
}

function safeExt(name) {
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || ""));
  return match ? `.${match[1].toLowerCase()}` : "";
}

function captionOf(message) {
  return String(message?.caption || message?.text || "").trim();
}

function isStoreCaption(caption) {
  const value = String(caption || "");
  if (value.toLowerCase().slice(0, STORE_CAPTION.length) !== STORE_CAPTION) return false;
  const next = value.charAt(STORE_CAPTION.length);
  return next === "" || /[\s\-:|]/.test(next);
}

function helpText() {
  return `Anime Library Bot — owner guide\n\n` +
    `/start - welcome card with site buttons\n` +
    `/help - this guide\n` +
    `/add Title | genres | year | synopsis - add a title\n` +
    `/add_post ... - alias of /add\n` +
    `/list - list titles\n` +
    `/episodes Title - episodes, schedule and watch links\n` +
    `/upload <slug> - set an episode upload target\n` +
    `/done, /cancel - clear upload mode or a pending action\n` +
    `/search query - search titles, genres, years and downloads\n` +
    `/downloads - latest public downloads\n` +
    `/stats - library and download counts\n` +
    `/id - show Telegram IDs\n` +
    `/ping - Telegram API latency and uptime\n\n` +
    `Manage:\n` +
    `/categories - list genres; /categories <genre>; /categories <slug> | G1, G2\n` +
    `/schedule - airing list; /schedule <slug> | Mon | 20:30; /schedule <slug> clear\n` +
    `/edit - rename titles, years, synopsis or download groups\n` +
    `/edit_m - manage custom welcome buttons\n` +
    `/change_poster <slug> - set a custom poster photo\n` +
    `/del - delete a title, episode or download (two-step confirm)\n` +
    `/upload_settings - upload options; /upload_settings autopublish on|off\n\n` +
    `Channels:\n` +
    `/add_channel @channel - register a channel (bot must be admin)\n` +
    `/list_channels - list registered channels\n` +
    `/remove_channel @channel | id | all\n` +
    `/channel_publish <slug> [episode] - post watch/download buttons\n` +
    `/get_link_batch [slug] [count] - export links; /get_link_batch downloads [count]\n\n` +
    `Downloads (stored on the bot):\n` +
    `${STORE_CAPTION} Title | 1080p | Japanese\n\n` +
    `Episode library (streamed from Telegram):\n` +
    `/add Title | genres | year | synopsis\n` +
    `Title | 1 | 720p\n\n` +
    `Library qualities: ${LIBRARY_QUALITIES.join(", ")}.\n` +
    `Only files you own or have permission to distribute. No copyrighted anime episodes.`;
}

function isOwner(message) {
  if (message?.chat?.type !== "private") return false; // private uploads only
  const fromId = message?.from?.id ?? message?.sender_chat?.id;
  const chatId = message?.chat?.id;
  return String(fromId) === OWNER_ID || String(chatId) === OWNER_ID;
}

function extractFile(message) {
  if (message?.document) {
    const d = message.document;
    return { fileId: d.file_id, fileName: d.file_name || "document", mime: d.mime_type || "application/octet-stream", size: d.file_size };
  }
  if (message?.photo?.length) {
    const p = message.photo[message.photo.length - 1];
    return { fileId: p.file_id, fileName: `photo-${p.file_id}.jpg`, mime: "image/jpeg", size: p.file_size };
  }
  if (message?.video) {
    const v = message.video;
    return { fileId: v.file_id, fileName: v.file_name || `video-${v.file_id}.mp4`, mime: v.mime_type || "video/mp4", size: v.file_size };
  }
  if (message?.animation) {
    const a = message.animation;
    return { fileId: a.file_id, fileName: a.file_name || `animation-${a.file_id}.gif`, mime: a.mime_type || "image/gif", size: a.file_size };
  }
  if (message?.audio) {
    const a = message.audio;
    return { fileId: a.file_id, fileName: a.file_name || `audio-${a.file_id}.mp3`, mime: a.mime_type || "audio/mpeg", size: a.file_size };
  }
  if (message?.voice) {
    const v = message.voice;
    return { fileId: v.file_id, fileName: `voice-${v.file_id}.ogg`, mime: v.mime_type || "audio/ogg", size: v.file_size };
  }
  return null;
}

/* ---------------- Telegram API ---------------- */
async function tgApi(method, payload) {
  const response = await fetch(`${TG_API}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload || {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok) {
    throw new Error(data?.description || `Telegram ${method} failed (${response.status})`);
  }
  return data.result;
}

async function downloadTelegramFile(fileId) {
  const info = await tgApi("getFile", { file_id: fileId });
  if (!info?.file_path) throw new Error("Telegram did not return a file_path.");
  // A local Bot API server (--local) returns an absolute path on this disk.
  if (path.isAbsolute(info.file_path)) {
    const buffer = await readFile(info.file_path);
    if (buffer.length > MAX_STORED_FILE_BYTES) {
      throw new Error(`File too large for the local store (max ${MAX_STORED_FILE_BYTES} bytes).`);
    }
    return { buffer, remotePath: path.basename(info.file_path) };
  }
  // The bot token is used only server-side here; it is never sent to clients.
  const response = await fetch(`${TG_FILE_API}/${info.file_path}`);
  if (!response.ok) throw new Error(`Downloading from Telegram failed (${response.status}).`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_STORED_FILE_BYTES) {
    throw new Error(`File too large for the local store (max ${MAX_STORED_FILE_BYTES} bytes).`);
  }
  return { buffer, remotePath: info.file_path };
}

async function sendMessage(chatId, text) {
  return tgApi("sendMessage", { chat_id: chatId, text, disable_web_page_preview: true });
}

function publicFeedUrl() {
  const isLocal = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(PUBLIC_BASE_URL);
  return isLocal
    ? `${SITE_BASE}/telegram-feed.html`
    : `${SITE_BASE}/telegram-feed.html?bot=${encodeURIComponent(PUBLIC_BASE_URL)}`;
}

function welcomeCaption(isOwnerChat) {
  const heading = isOwnerChat
    ? "<b>Anime Library Bot — Owner</b> 🎬"
    : "<b>Anime Library Bot</b> 🎬";
  const footer = isOwnerChat
    ? "Send /help for all commands and upload syntax. Only upload content you own or have permission to distribute."
    : "Tap a button below to open Anime Library. Only upload content you own or have permission to distribute.";
  return `${heading}\n\n` +
    `A Telegram-powered anime library. The owner uploads owned or permitted episodes once, and the website streams or serves them to everyone.\n\n` +
    `<b>What this bot is used for</b>\n` +
    `• Owner-only uploads to the episode library (up to 2 GB)\n` +
    `• Public Watch &amp; Download links on the Anime Library site\n` +
    `• Keeping the website library in sync with Telegram\n\n` +
    `<b>Future use</b>\n` +
    `• A growing catalog of series, movies &amp; collections\n` +
    `• More episodes and qualities added from Telegram\n` +
    `• Faster, easier sharing as the library grows\n\n` +
    footer;
}

function welcomeKeyboard(isOwnerChat, customButtons = []) {
  const rows = [
    [
      { text: "🌐 Anime Library", url: `${SITE_BASE}/` },
      { text: "⬇️ Feed & Downloads", url: publicFeedUrl() },
    ],
    [
      { text: "🎬 Series", url: `${SITE_BASE}/series.html` },
      { text: "🎞️ Movies", url: `${SITE_BASE}/movies.html` },
      { text: "🔥 Collections", url: `${SITE_BASE}/collections.html` },
    ],
  ];
  for (const button of Array.isArray(customButtons) ? customButtons.slice(0, 8) : []) {
    if (button?.label && /^https?:\/\//i.test(String(button.url || ""))) {
      rows.push([{ text: String(button.label), url: String(button.url) }]);
    }
  }
  if (isOwnerChat) {
    rows.push([{ text: "🛠 Admin dashboard", url: `${PUBLIC_BASE_URL}/admin` }]);
  }
  return { inline_keyboard: rows };
}

let welcomePhotoCache = null;
async function sendWelcome(chatId, { owner = false } = {}) {
  const caption = welcomeCaption(owner);
  const config = await readBotConfig();
  const reply_markup = welcomeKeyboard(owner, config.customButtons);
  try {
    if (!welcomePhotoCache) welcomePhotoCache = await readFile(WELCOME_IMAGE_PATH);
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("photo", new Blob([welcomePhotoCache], { type: "image/png" }), "anime-library.png");
    form.append("caption", caption);
    form.append("parse_mode", "HTML");
    form.append("reply_markup", JSON.stringify(reply_markup));
    const response = await fetch(`${TG_API}/sendPhoto`, { method: "POST", body: form });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok) {
      throw new Error(data?.description || `Telegram sendPhoto failed (${response.status})`);
    }
    return data.result;
  } catch (error) {
    console.error(`Welcome photo failed, falling back to text: ${error.message}`);
    return tgApi("sendMessage", {
      chat_id: chatId,
      text: caption,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup,
    });
  }
}

async function loadBotIdentity() {
  try {
    const me = await tgApi("getMe", {});
    const username = String(me?.username || "").replace(/^@/, "").trim();
    if (username) BOT_USERNAME = username;
  } catch (error) {
    // Username is optional; never log the token.
    console.error(`Could not load bot username: ${error.message}`);
  }
}

/* ---------------- Live refresh: WebSocket + SSE ---------------- */
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const wsClients = new Set();
const sseClients = new Set();

function wsAcceptKey(key) {
  return createHash("sha1").update(String(key) + WS_GUID).digest("base64");
}

function wsSend(socket, data) {
  const payload = Buffer.from(data);
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81; header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  try { socket.write(Buffer.concat([header, payload])); } catch { wsClients.delete(socket); }
}

function broadcastUpdate(list) {
  const payload = JSON.stringify({ type: "update", count: list.length, items: list });
  for (const socket of wsClients) wsSend(socket, payload);
  const sse = `event: update\ndata: ${payload}\n\n`;
  for (const res of sseClients) { try { res.write(sse); } catch { sseClients.delete(res); } }
}

/* ---------------- Storage + generated website ---------------- */
async function readMetadata() {
  try {
    const raw = await readFile(METADATA_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeFileAtomic(filePath, data) {
  const tempPath = `${filePath}.tmp`;
  await writeFile(tempPath, data);
  try {
    await rename(tempPath, filePath);
  } catch (error) {
    // Windows can refuse to replace a file that is being read; fall back.
    if (!["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
    await writeFile(filePath, data);
    await rm(tempPath, { force: true });
  }
}

async function writeMetadata(list) {
  await mkdir(path.dirname(METADATA_PATH), { recursive: true });
  await writeFileAtomic(METADATA_PATH, JSON.stringify(list, null, 2));
}

// Serialize read-modify-write so album uploads cannot lose records.
let metadataQueue = Promise.resolve();
function withMetadataLock(task) {
  const result = metadataQueue.then(task, task);
  metadataQueue = result.catch(() => {});
  return result;
}

async function ensureDirs() {
  await mkdir(UPLOAD_DIR, { recursive: true });
  await mkdir(SITE_DIR, { recursive: true });
  await mkdir(path.dirname(METADATA_PATH), { recursive: true });
  await mkdir(path.dirname(LIBRARY_PATH), { recursive: true });
}

/* ---------------- Episode library metadata ---------------- */
function emptyLibrary() {
  return { shows: {}, episodes: {} };
}

async function readLibrary() {
  try {
    const parsed = JSON.parse(await readFile(LIBRARY_PATH, "utf8"));
    return {
      shows: parsed && typeof parsed.shows === "object" && parsed.shows ? parsed.shows : {},
      episodes: parsed && typeof parsed.episodes === "object" && parsed.episodes ? parsed.episodes : {},
    };
  } catch {
    return emptyLibrary();
  }
}

async function writeLibrary(data) {
  await mkdir(path.dirname(LIBRARY_PATH), { recursive: true });
  await writeFileAtomic(LIBRARY_PATH, JSON.stringify(data, null, 2));
}

let libraryQueue = Promise.resolve();
function withLibraryLock(task) {
  const result = libraryQueue.then(task, task);
  libraryQueue = result.catch(() => {});
  return result;
}

/* ---------------- Bot config: custom buttons, channels, upload settings ---------------- */
const BOT_CONFIG_PATH = path.resolve(
  process.env.BOT_CONFIG_PATH || path.join(path.dirname(SETTINGS_PATH), "bot-config.json")
);

function emptyBotConfig() {
  return { customButtons: [], channels: [], autoPublish: false };
}

async function readBotConfig() {
  try {
    const parsed = JSON.parse(await readFile(BOT_CONFIG_PATH, "utf8"));
    return {
      customButtons: Array.isArray(parsed?.customButtons)
        ? parsed.customButtons
            .filter((item) => item && typeof item.label === "string" && /^https?:\/\//i.test(String(item.url || "")))
            .map((item) => ({ label: String(item.label).trim().slice(0, 40), url: String(item.url).trim() }))
            .filter((item) => item.label)
            .slice(0, 8)
        : [],
      channels: Array.isArray(parsed?.channels)
        ? parsed.channels
            .filter((item) => item && item.id !== undefined && item.id !== null)
            .map((item) => ({
              id: typeof item.id === "number" ? item.id : String(item.id),
              title: String(item.title || item.username || item.id),
              username: String(item.username || "").replace(/^@/, ""),
              addedAt: String(item.addedAt || ""),
            }))
        : [],
      autoPublish: Boolean(parsed?.autoPublish),
    };
  } catch {
    return emptyBotConfig();
  }
}

async function writeBotConfig(data) {
  await mkdir(path.dirname(BOT_CONFIG_PATH), { recursive: true });
  await writeFileAtomic(BOT_CONFIG_PATH, JSON.stringify(data, null, 2));
}

let configQueue = Promise.resolve();
function withConfigLock(task) {
  const result = configQueue.then(task, task);
  configQueue = result.catch(() => {});
  return result;
}

async function updateBotConfig(mutator) {
  return withConfigLock(async () => {
    const config = await readBotConfig();
    const result = await mutator(config);
    await writeBotConfig(config);
    return result;
  });
}

function libraryPublic(library) {
  const shows = Object.values(library.shows || {}).map((show) => {
    const media = library.episodes?.[show.slug] || {};
    const episodes = Object.keys(media)
      .map((value) => Number(value))
      .filter((number) => Number.isInteger(number) && number > 0)
      .sort((a, b) => a - b)
      .map((number) => {
        const qualities = Object.entries(media[String(number)] || {})
          .map(([quality, item]) => ({
            quality,
            size: Number(item?.fileSize || 0),
            streamPath: `/stream/${encodeURIComponent(show.slug)}/${number}/${encodeURIComponent(quality)}`,
            downloadPath: `/episode/${encodeURIComponent(show.slug)}/${number}/${encodeURIComponent(quality)}`,
          }))
          .sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality));
        return { number, qualities };
      })
      .filter((episode) => episode.qualities.length);

    return {
      slug: show.slug,
      title: show.title,
      genres: Array.isArray(show.genres) ? show.genres : [],
      year: Number(show.year || 0),
      synopsis: String(show.synopsis || ""),
      schedule: show.schedule?.day ? { day: show.schedule.day, time: show.schedule.time || "" } : null,
      posterUrl: show.poster?.fileId
        ? `${PUBLIC_BASE_URL}/poster/${encodeURIComponent(show.slug)}?v=${encodeURIComponent(show.poster.updatedAt || "1")}`
        : "",
      episodeCount: episodes.length,
      updatedAt: show.updatedAt || show.createdAt || "",
      episodes,
    };
  });

  shows.sort((a, b) =>
    String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")) ||
    a.title.localeCompare(b.title)
  );
  return { shows };
}

async function regenerateBotSite() {
  const [list, library] = await Promise.all([readMetadata(), readLibrary()]);
  await generateSite(list, library);
}

function videoMime(fileName, mime) {
  if (mime && mime.startsWith("video/")) return mime;
  const map = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".webm": "video/webm",
    ".mkv": "video/x-matroska",
    ".mov": "video/quicktime",
    ".avi": "video/x-msvideo",
  };
  return map[safeExt(fileName)] || mime || "application/octet-stream";
}

async function addLibraryShow(chatId, caption) {
  const raw = String(caption || "").replace(/^\/add\b/i, "").trim();
  const parts = raw.split("|").map((part) => part.trim());
  if (parts.length !== 4) {
    await sendMessage(chatId, "Format: /add Title | genres | year | synopsis\nExample: /add Naruto | Action, Adventure | 2002 | A young ninja dreams of becoming Hokage.");
    return;
  }

  const [title, genresText, yearText, synopsis] = parts;
  const year = Number(yearText);
  if (!title || title.length > 80 || !Number.isInteger(year) || year < 1900 || year > new Date().getFullYear() + 2) {
    await sendMessage(chatId, "Use /add Title | genres | year | synopsis with a valid title and release year.");
    return;
  }

  const slug = slugifyTitle(title);
  if (!slug) {
    await sendMessage(chatId, "Use a title with Latin letters or numbers so it can be used in a URL.");
    return;
  }

  const genres = genresText.split(",").map((item) => item.trim()).filter(Boolean).slice(0, 8);
  const now = new Date().toISOString();
  const result = await withLibraryLock(async () => {
    const library = await readLibrary();
    if (library.shows[slug]) return { exists: true, show: library.shows[slug] };
    library.shows[slug] = {
      slug,
      title,
      genres: genres.length ? genres : ["Anime"],
      year,
      synopsis: synopsis.slice(0, 500),
      createdAt: now,
      updatedAt: now,
    };
    await writeLibrary(library);
    return { exists: false, show: library.shows[slug] };
  });

  if (result.exists) {
    await sendMessage(chatId, `"${result.show.title}" is already in the episode library. Send its video with: ${result.show.title} | 1 | 720p`);
    return;
  }

  await regenerateBotSite();
  await sendMessage(
    chatId,
    `Added "${title}".\nNow send a video or document with caption:\n${title} | 1 | 720p\n\nQualities: ${LIBRARY_QUALITIES.join(", ")}.`
  );
}

async function listLibraryShows(chatId) {
  const library = await readLibrary();
  const shows = Object.values(library.shows || {});
  if (!shows.length) {
    await sendMessage(chatId, `No episode library titles yet.\nAdd one with:\n/add Title | genres | year | synopsis`);
    return;
  }

  const lines = shows.slice(0, 30).map((show) => {
    const count = Object.keys(library.episodes?.[show.slug] || {}).length;
    return `• ${show.title} (${show.year || "—"}) — ${count} episode${count === 1 ? "" : "s"}`;
  });
  if (shows.length > 30) lines.push(`…and ${shows.length - 30} more.`);
  await sendMessage(chatId, lines.join("\n"));
}

function normalizeSearch(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

function searchableShow(show) {
  return normalizeSearch(
    `${show.title || ""} ${Array.isArray(show.genres) ? show.genres.join(" ") : ""} ${show.year || ""} ${show.slug || ""} ${show.synopsis || ""}`
  );
}

function episodeNumbers(library, show) {
  return Object.keys(library.episodes?.[show.slug] || {})
    .map(Number)
    .filter((number) => Number.isInteger(number) && number > 0)
    .sort((a, b) => a - b);
}

function commandArg(text, command) {
  const match = new RegExp(`^/${command}(?:@\\w+)?\\s*([\\s\\S]*)$`, "i").exec(String(text || ""));
  return match ? match[1].trim() : "";
}

function formatDuration(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(value / 86400);
  const hours = Math.floor((value % 86400) / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

async function searchLibrary(chatId, query) {
  const term = String(query || "").trim();
  if (!term) {
    await sendMessage(chatId, "Usage: /search <title or genre>\nExample: /search apothecary");
    return;
  }

  const tokens = searchTokens(term);
  const [library, list] = await Promise.all([readLibrary(), readMetadata()]);
  const shows = Object.values(library.shows || {});
  const showMatches = shows.filter((show) => matchesTokens(searchableShow(show), tokens)).slice(0, 6);
  const groups = groupItems(list)
    .filter((group) =>
      matchesTokens(
        `${group.title} ${group.key} ${group.variants.map((item) => `${item.quality || ""} ${item.audio || ""}`).join(" ")}`,
        tokens
      )
    )
    .slice(0, 6);

  const lines = [];
  if (showMatches.length) {
    lines.push("Episode library:");
    for (const show of showMatches) {
      const episodes = episodeNumbers(library, show);
      const first = episodes[0];
      lines.push(`- ${show.title} (${show.year || "-"}) - ${episodes.length} episode${episodes.length === 1 ? "" : "s"}`);
      if (first) lines.push(`  ${PUBLIC_BASE_URL}/watch/${encodeURIComponent(show.slug)}/${first}`);
    }
  }
  if (groups.length) {
    if (lines.length) lines.push("");
    lines.push("Public downloads:");
    for (const group of groups) {
      const best = group.best || {};
      const details = [best.quality, best.audio, formatBytes(best.size)].filter(Boolean);
      lines.push(
        `- ${group.title}${details.length ? ` - ${details.join(" - ")}` : ""} (${group.variants.length} file${group.variants.length === 1 ? "" : "s"})`
      );
      if (best.downloadPath) lines.push(`  ${PUBLIC_BASE_URL}${best.downloadPath}`);
    }
  }
  if (!lines.length) lines.push(`No matches for "${term}".`);
  await sendMessage(chatId, lines.join("\n").slice(0, 3900));
}

async function listShowEpisodes(chatId, query) {
  const term = String(query || "").trim();
  if (!term) {
    await sendMessage(chatId, "Usage: /episodes <title>\nExample: /episodes apothecary");
    return;
  }

  const tokens = searchTokens(term);
  const library = await readLibrary();
  const matches = Object.values(library.shows || {}).filter((show) => matchesTokens(searchableShow(show), tokens));
  if (!matches.length) {
    await sendMessage(chatId, `No title matches "${term}". Use /list to see titles.`);
    return;
  }
  if (matches.length > 1) {
    const lines = [`Multiple titles match "${term}":`];
    for (const show of matches.slice(0, 12)) lines.push(`- ${show.title} (${show.year || "-"})`);
    lines.push("Use a more specific title.");
    await sendMessage(chatId, lines.join("\n"));
    return;
  }

  const show = matches[0];
  const episodes = episodeNumbers(library, show);
  if (!episodes.length) {
    await sendMessage(chatId, `${show.title} has no episodes yet.\nUpload one as: ${show.title} | 1 | 720p`);
    return;
  }

  const lines = [`${show.title} (${show.year || "-"}) - ${episodes.length} episode${episodes.length === 1 ? "" : "s"}`];
  if (show.schedule?.day) lines.push(`Schedule: ${show.schedule.day} ${show.schedule.time || ""}`.trim());
  for (const number of episodes.slice(0, 25)) {
    const qualities = Object.keys(library.episodes?.[show.slug]?.[String(number)] || {})
      .sort((a, b) => qualityRank(b) - qualityRank(a));
    lines.push(`Episode ${number}: ${qualities.join(" / ") || "-"}`);
    const suffix = qualities[0] ? `?quality=${encodeURIComponent(qualities[0])}` : "";
    lines.push(`  ${PUBLIC_BASE_URL}/watch/${encodeURIComponent(show.slug)}/${number}${suffix}`);
  }
  if (episodes.length > 25) lines.push(`...and ${episodes.length - 25} more.`);
  await sendMessage(chatId, lines.join("\n").slice(0, 3900));
}

async function listPublicDownloads(chatId) {
  const list = await readMetadata();
  const groups = groupItems(list);
  if (!groups.length) {
    await sendMessage(chatId, `No public downloads yet.\nUpload one with:\n${STORE_CAPTION} Title | 1080p | Japanese`);
    return;
  }

  const lines = [`Public downloads - ${list.length} file${list.length === 1 ? "" : "s"} / ${groups.length} title${groups.length === 1 ? "" : "s"}`];
  for (const group of groups.slice(0, 12)) {
    const best = group.best || {};
    const details = [best.quality, best.audio, formatBytes(best.size)].filter(Boolean);
    lines.push(`- ${group.title}${details.length ? ` - ${details.join(" - ")}` : ""} (${group.variants.length} file${group.variants.length === 1 ? "" : "s"})`);
    if (best.downloadPath) lines.push(`  ${PUBLIC_BASE_URL}${best.downloadPath}`);
  }
  if (groups.length > 12) lines.push(`...and ${groups.length - 12} more titles.`);
  await sendMessage(chatId, lines.join("\n").slice(0, 3900));
}

async function showStats(chatId) {
  const [library, list] = await Promise.all([readLibrary(), readMetadata()]);
  const shows = Object.values(library.shows || {});
  let episodes = 0;
  let qualityFiles = 0;
  let episodeBytes = 0;
  for (const show of shows) {
    for (const number of episodeNumbers(library, show)) {
      const variants = library.episodes?.[show.slug]?.[String(number)] || {};
      const qualities = Object.keys(variants);
      episodes += 1;
      qualityFiles += qualities.length;
      for (const quality of qualities) episodeBytes += Number(variants[quality]?.fileSize || 0);
    }
  }
  const groups = groupItems(list);
  const downloadBytes = list.reduce((sum, item) => sum + Number(item.size || 0), 0);
  const lines = [
    `Library: ${shows.length} title${shows.length === 1 ? "" : "s"} / ${episodes} episode${episodes === 1 ? "" : "s"} / ${qualityFiles} quality file${qualityFiles === 1 ? "" : "s"}`,
    `Downloads: ${groups.length} title${groups.length === 1 ? "" : "s"} / ${list.length} file${list.length === 1 ? "" : "s"} - ${formatBytes(downloadBytes)}`,
    `Episode media: ${formatBytes(episodeBytes)}`,
    `Mode: ${BOT_MODE} - uptime ${formatDuration(process.uptime())}`,
  ];
  await sendMessage(chatId, lines.join("\n"));
}

async function showTelegramIds(chatId, message) {
  const userId = message?.from?.id ?? "-";
  await sendMessage(chatId, `Chat ID: ${chatId}\nYour user ID: ${userId}\nOwner ID: ${OWNER_ID}`);
}

/* ---------------- Library manager commands ---------------- */

const pendingPosterPrompt = new Map();
const pendingDeletes = new Map();
const PENDING_POSTER_MS = 15 * 60 * 1000;
const PENDING_DELETE_MS = 5 * 60 * 1000;
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_ALIASES = new Map([
  ["mon", "Mon"], ["monday", "Mon"],
  ["tue", "Tue"], ["tues", "Tue"], ["tuesday", "Tue"],
  ["wed", "Wed"], ["wednesday", "Wed"],
  ["thu", "Thu"], ["thur", "Thu"], ["thurs", "Thu"], ["thursday", "Thu"],
  ["fri", "Fri"], ["friday", "Fri"],
  ["sat", "Sat"], ["saturday", "Sat"],
  ["sun", "Sun"], ["sunday", "Sun"],
]);

function searchTokens(term) {
  return normalizeSearch(term).split(/\s+/).filter(Boolean);
}

function matchesTokens(text, tokens) {
  if (!tokens.length) return true;
  const haystack = normalizeSearch(text);
  return tokens.every((token) => haystack.includes(token));
}

function normalizeKey(value) {
  return normalizeSearch(value).replace(/\s+/g, " ");
}

function findShowByQuery(library, query) {
  const slug = String(query || "").trim().toLowerCase();
  if (!slug) return null;
  if (library.shows?.[slug]) return library.shows[slug];
  const tokens = searchTokens(query);
  if (!tokens.length) return null;
  const matches = Object.values(library.shows || {}).filter((show) => matchesTokens(searchableShow(show), tokens));
  return matches.length === 1 ? matches[0] : null;
}

function normalizeDayName(value) {
  const key = String(value || "").trim().toLowerCase().replace(/\.$/, "");
  return DAY_ALIASES.get(key) || "";
}

function normalizeClockTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || "").trim());
  if (!match) return "";
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return "";
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function normalizeGenres(rawGenres) {
  const seen = new Set();
  const result = [];
  for (const piece of String(rawGenres || "").split(",")) {
    const name = piece.replace(/\s+/g, " ").trim().slice(0, 30);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(name);
    if (result.length >= 8) break;
  }
  return result;
}

async function showPing(chatId) {
  const started = Date.now();
  let apiMs = null;
  let errorText = "";
  try {
    await tgApi("getMe", {});
    apiMs = Date.now() - started;
  } catch (error) {
    errorText = error.message;
  }
  const localApi = TELEGRAM_API_ROOT !== "https://api.telegram.org";
  const lines = [
    "Pong",
    apiMs !== null
      ? `Telegram API: ${apiMs} ms (${localApi ? "local Bot API" : "cloud Bot API"})`
      : `Telegram API: error - ${errorText}`,
    `Mode: ${BOT_MODE} · Uptime: ${formatDuration(process.uptime())}`,
    `Max upload: ${formatBytes(MAX_FILE_BYTES)}`,
  ];
  await sendMessage(chatId, lines.join("\n"));
}

async function manageCategories(chatId, arg) {
  const raw = String(arg || "").trim();
  const library = await readLibrary();

  if (raw.includes("|")) {
    const at = raw.indexOf("|");
    const slug = raw.slice(0, at).trim().toLowerCase();
    const genres = normalizeGenres(raw.slice(at + 1));
    if (!library.shows?.[slug]) {
      await sendMessage(chatId, `No title with slug "${slug}". Use /list to see slugs.`);
      return;
    }
    if (!genres.length) {
      await sendMessage(chatId, "Add at least one genre: /categories <slug> | Action, Adventure");
      return;
    }
    const result = await withLibraryLock(async () => {
      const fresh = await readLibrary();
      const target = fresh.shows?.[slug];
      if (!target) return null;
      target.genres = genres;
      target.updatedAt = new Date().toISOString();
      await writeLibrary(fresh);
      return target;
    });
    if (!result) {
      await sendMessage(chatId, `No title with slug "${slug}".`);
      return;
    }
    await regenerateBotSite();
    await sendMessage(chatId, `Genres for "${result.title}": ${result.genres.join(", ")}`);
    return;
  }

  if (!raw) {
    const counts = new Map();
    for (const show of Object.values(library.shows || {})) {
      for (const genre of Array.isArray(show.genres) ? show.genres : []) {
        const label = String(genre || "").trim();
        if (!label) continue;
        const lower = label.toLowerCase();
        if (!counts.has(lower)) counts.set(lower, { label, count: 0 });
        counts.get(lower).count += 1;
      }
    }
    if (!counts.size) {
      await sendMessage(chatId, "No genres yet. Add a title with /add, then set genres with /categories <slug> | Genre1, Genre2");
      return;
    }
    const sorted = [...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    const lines = [
      "Genres / tags:",
      ...sorted.map((item) => `• ${item.label} — ${item.count} title${item.count === 1 ? "" : "s"}`),
      "",
      "List titles: /categories <genre>",
      "Set genres: /categories <slug> | Genre1, Genre2",
    ];
    await sendMessage(chatId, lines.join("\n").slice(0, 3900));
    return;
  }

  const tokens = searchTokens(raw);
  const genreMatches = Object.values(library.shows || {}).filter((show) =>
    (Array.isArray(show.genres) ? show.genres : []).some((genre) => {
      const normalized = normalizeSearch(genre);
      return normalized === normalizeSearch(raw) || matchesTokens(genre, tokens);
    })
  );
  if (genreMatches.length) {
    const lines = [`Titles tagged "${raw}":`];
    for (const show of genreMatches.slice(0, 20)) {
      lines.push(`• ${show.title} (${show.year || "-"}) — /episodes ${show.slug}`);
    }
    if (genreMatches.length > 20) lines.push(`…and ${genreMatches.length - 20} more.`);
    await sendMessage(chatId, lines.join("\n").slice(0, 3900));
    return;
  }

  const show = library.shows?.[raw.toLowerCase()];
  if (show) {
    await sendMessage(
      chatId,
      `${show.title} — genres: ${(Array.isArray(show.genres) ? show.genres : []).join(", ") || "none"}\n` +
        `Change: /categories ${show.slug} | Genre1, Genre2`
    );
    return;
  }
  await sendMessage(chatId, `No genre or title matched "${raw}".\nSee all genres with /categories.\nSet genres: /categories <slug> | Genre1, Genre2`);
}

async function manageSchedule(chatId, arg) {
  const raw = String(arg || "").trim();
  const library = await readLibrary();

  if (!raw) {
    const scheduled = Object.values(library.shows || {})
      .filter((show) => show.schedule?.day)
      .sort((a, b) =>
        DAY_NAMES.indexOf(a.schedule.day) - DAY_NAMES.indexOf(b.schedule.day) ||
        String(a.schedule.time || "").localeCompare(String(b.schedule.time || ""))
      );
    if (!scheduled.length) {
      await sendMessage(
        chatId,
        "No airing schedule set yet.\nSet one with: /schedule <slug> | <Day> | <HH:MM>\nExample: /schedule one-punch-man | Sat | 20:30"
      );
      return;
    }
    const lines = ["Airing schedule"];
    let currentDay = "";
    for (const show of scheduled) {
      if (show.schedule.day !== currentDay) {
        currentDay = show.schedule.day;
        lines.push("", currentDay);
      }
      lines.push(`• ${show.schedule.time || "--:--"} — ${show.title} (/episodes ${show.slug})`);
    }
    const unscheduled = Object.values(library.shows || {}).length - scheduled.length;
    if (unscheduled > 0) lines.push("", `${unscheduled} title${unscheduled === 1 ? "" : "s"} without a schedule.`);
    lines.push("Set: /schedule <slug> | <Day> | <HH:MM> · Clear: /schedule <slug> clear");
    await sendMessage(chatId, lines.join("\n").slice(0, 3900));
    return;
  }

  if (raw.includes("|")) {
    const parts = raw.split("|").map((part) => part.trim());
    if (parts.length !== 3) {
      await sendMessage(chatId, "Usage: /schedule <slug> | <Day> | <HH:MM>\nExample: /schedule one-punch-man | Sat | 20:30");
      return;
    }
    const slug = parts[0].toLowerCase();
    if (!library.shows?.[slug]) {
      await sendMessage(chatId, `No title with slug "${parts[0]}". Use /list to see slugs.`);
      return;
    }
    const day = normalizeDayName(parts[1]);
    const time = normalizeClockTime(parts[2]);
    if (!day || !time) {
      await sendMessage(chatId, `Use a day (Mon..Sun) and 24-hour time HH:MM.\nExample: /schedule ${slug} | Sat | 20:30`);
      return;
    }
    const result = await withLibraryLock(async () => {
      const fresh = await readLibrary();
      const target = fresh.shows?.[slug];
      if (!target) return null;
      target.schedule = { day, time };
      target.updatedAt = new Date().toISOString();
      await writeLibrary(fresh);
      return target;
    });
    if (!result) {
      await sendMessage(chatId, `No title with slug "${slug}".`);
      return;
    }
    await regenerateBotSite();
    await sendMessage(chatId, `Schedule set for "${result.title}": ${day} ${time}`);
    return;
  }

  const clearMatch = /^([a-z0-9-]+)\s+clear$/i.exec(raw);
  if (clearMatch) {
    const slug = clearMatch[1].toLowerCase();
    const result = await withLibraryLock(async () => {
      const fresh = await readLibrary();
      const target = fresh.shows?.[slug];
      if (!target) return null;
      delete target.schedule;
      target.updatedAt = new Date().toISOString();
      await writeLibrary(fresh);
      return target;
    });
    if (!result) {
      await sendMessage(chatId, `No title with slug "${slug}".`);
      return;
    }
    await regenerateBotSite();
    await sendMessage(chatId, `Schedule cleared for "${result.title}".`);
    return;
  }

  const slug = raw.toLowerCase();
  const show = library.shows?.[slug];
  if (!show) {
    await sendMessage(chatId, `No title with slug "${raw}". Use /list to see slugs.`);
    return;
  }
  await sendMessage(
    chatId,
    show.schedule?.day
      ? `${show.title} airs ${show.schedule.day} at ${show.schedule.time || "--:--"}.\nClear: /schedule ${show.slug} clear`
      : `${show.title} has no schedule yet.\nSet: /schedule ${show.slug} | <Day> | <HH:MM>`
  );
}

async function manageCustomButtons(chatId, arg) {
  const raw = String(arg || "").trim();
  const config = await readBotConfig();
  if (!raw) {
    const lines = ["Welcome card custom buttons"];
    if (config.customButtons.length) {
      config.customButtons.forEach((button, index) => lines.push(`${index + 1}. ${button.label} — ${button.url}`));
    } else {
      lines.push("(none yet)");
    }
    lines.push("", "Add: /edit_m add Label | https://example.com", "Remove: /edit_m remove Label", "Clear all: /edit_m clear");
    await sendMessage(chatId, lines.join("\n").slice(0, 3900));
    return;
  }

  const addMatch = /^add\s+([\s\S]+?)\s*\|\s*(\S+)$/i.exec(raw);
  if (addMatch) {
    const label = addMatch[1].replace(/\s+/g, " ").trim().slice(0, 40);
    const url = addMatch[2].trim();
    let parsed = null;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    if (!label) {
      await sendMessage(chatId, "Add a button label: /edit_m add Label | https://example.com");
      return;
    }
    if (!parsed || !/^https?:$/.test(parsed.protocol)) {
      await sendMessage(chatId, "Button URL must start with http:// or https://");
      return;
    }
    const result = await updateBotConfig((cfg) => {
      const existing = cfg.customButtons.find((button) => button.label.toLowerCase() === label.toLowerCase());
      if (existing) {
        existing.label = label;
        existing.url = url;
        return { updated: true };
      }
      if (cfg.customButtons.length >= 8) return { full: true };
      cfg.customButtons.push({ label, url });
      return { updated: false };
    });
    if (result.full) {
      await sendMessage(chatId, "Maximum 8 custom buttons. Remove one first.");
      return;
    }
    await sendMessage(chatId, `${result.updated ? "Updated" : "Added"} button "${label}".\nIt appears on /start and /help welcome cards.`);
    return;
  }

  const removeMatch = /^(?:remove|del|delete)\s+([\s\S]+)$/i.exec(raw);
  if (removeMatch) {
    const label = removeMatch[1].replace(/\s+/g, " ").trim();
    const removed = await updateBotConfig((cfg) => {
      const index = cfg.customButtons.findIndex((button) => button.label.toLowerCase() === label.toLowerCase());
      if (index < 0) return false;
      cfg.customButtons.splice(index, 1);
      return true;
    });
    await sendMessage(chatId, removed ? `Removed button "${label}".` : `No custom button named "${label}". Use /edit_m to list.`);
    return;
  }

  if (/^clear$/i.test(raw)) {
    await updateBotConfig((cfg) => {
      cfg.customButtons = [];
    });
    await sendMessage(chatId, "Cleared all custom welcome buttons.");
    return;
  }

  await sendMessage(
    chatId,
    "Usage:\n/edit_m\n/edit_m add Label | https://example.com\n/edit_m remove Label\n/edit_m clear"
  );
}

async function manageEdit(chatId, arg) {
  const raw = String(arg || "").trim();
  const [library, list] = await Promise.all([readLibrary(), readMetadata()]);

  if (!raw) {
    const shows = Object.values(library.shows || {});
    const groups = groupItems(list);
    const lines = [
      "Edit library",
      "/edit title <slug> | New title",
      "/edit year <slug> | 2024",
      "/edit synopsis <slug> | New synopsis",
      "/edit group <current group> | New group title",
      "",
      "Titles:",
    ];
    if (shows.length) {
      for (const show of shows.slice(0, 20)) lines.push(`• ${show.slug} — ${show.title} (${show.year || "-"})`);
      if (shows.length > 20) lines.push(`…and ${shows.length - 20} more.`);
    } else {
      lines.push("(none)");
    }
    lines.push("", "Download groups:");
    if (groups.length) {
      for (const group of groups.slice(0, 15)) {
        lines.push(`• ${group.title} — ${group.variants.length} file${group.variants.length === 1 ? "" : "s"} (key: ${group.key})`);
      }
      if (groups.length > 15) lines.push(`…and ${groups.length - 15} more.`);
    } else {
      lines.push("(none)");
    }
    await sendMessage(chatId, lines.join("\n").slice(0, 3900));
    return;
  }

  const titleMatch = /^title\s+([a-z0-9-]+)\s*\|\s*([\s\S]+)$/i.exec(raw);
  if (titleMatch) {
    const slug = titleMatch[1].toLowerCase();
    const newTitle = titleMatch[2].replace(/\s+/g, " ").trim().slice(0, 80);
    if (!newTitle) {
      await sendMessage(chatId, "New title cannot be empty.");
      return;
    }
    const result = await withLibraryLock(async () => {
      const fresh = await readLibrary();
      const target = fresh.shows?.[slug];
      if (!target) return null;
      target.title = newTitle;
      target.updatedAt = new Date().toISOString();
      await writeLibrary(fresh);
      return target;
    });
    if (!result) {
      await sendMessage(chatId, `No title with slug "${slug}". Use /edit to list titles.`);
      return;
    }
    await regenerateBotSite();
    await sendMessage(
      chatId,
      `Title updated to "${result.title}".\nSlug stays "${result.slug}".\nNote: the site detail page matches titles against AniList — keep the AniList title if you want them linked.`
    );
    return;
  }

  const yearMatch = /^year\s+([a-z0-9-]+)\s*\|\s*(\d{4})$/i.exec(raw);
  if (yearMatch) {
    const slug = yearMatch[1].toLowerCase();
    const year = Number(yearMatch[2]);
    if (!Number.isInteger(year) || year < 1900 || year > new Date().getFullYear() + 2) {
      await sendMessage(chatId, "Use a valid release year, e.g. /edit year naruto | 2002");
      return;
    }
    const result = await withLibraryLock(async () => {
      const fresh = await readLibrary();
      const target = fresh.shows?.[slug];
      if (!target) return null;
      target.year = year;
      target.updatedAt = new Date().toISOString();
      await writeLibrary(fresh);
      return target;
    });
    if (!result) {
      await sendMessage(chatId, `No title with slug "${slug}".`);
      return;
    }
    await regenerateBotSite();
    await sendMessage(chatId, `Year for "${result.title}" updated to ${year}.`);
    return;
  }

  const synopsisMatch = /^synopsis\s+([a-z0-9-]+)\s*\|\s*([\s\S]+)$/i.exec(raw);
  if (synopsisMatch) {
    const slug = synopsisMatch[1].toLowerCase();
    const synopsis = synopsisMatch[2].replace(/\s+/g, " ").trim().slice(0, 500);
    if (!synopsis) {
      await sendMessage(chatId, "Synopsis cannot be empty.");
      return;
    }
    const result = await withLibraryLock(async () => {
      const fresh = await readLibrary();
      const target = fresh.shows?.[slug];
      if (!target) return null;
      target.synopsis = synopsis;
      target.updatedAt = new Date().toISOString();
      await writeLibrary(fresh);
      return target;
    });
    if (!result) {
      await sendMessage(chatId, `No title with slug "${slug}".`);
      return;
    }
    await regenerateBotSite();
    await sendMessage(chatId, `Synopsis updated for "${result.title}".`);
    return;
  }

  const groupMatch = /^group\s+([\s\S]+?)\s*\|\s*([\s\S]+)$/i.exec(raw);
  if (groupMatch) {
    const targetKey = normalizeKey(groupMatch[1]);
    const newTitle = groupMatch[2].replace(/\s+/g, " ").trim().slice(0, 80);
    if (!targetKey || !newTitle) {
      await sendMessage(chatId, "Usage: /edit group <current group> | New group title");
      return;
    }
    const changed = await withMetadataLock(async () => {
      const items = await readMetadata();
      let count = 0;
      for (const item of items) {
        const key = groupKeyOf(item);
        const titleKey = normalizeKey(item.animeName || item.originalName || "");
        if (key === targetKey || titleKey === targetKey) {
          item.animeName = newTitle;
          item.groupKey = newTitle.toLowerCase().replace(/\s+/g, " ");
          count += 1;
        }
      }
      if (count) {
        await writeMetadata(items);
        await generateSite(items, await readLibrary());
      }
      return count;
    });
    await sendMessage(
      chatId,
      changed
        ? `Updated ${changed} file${changed === 1 ? "" : "s"} to group "${newTitle}".`
        : `No download group matched "${groupMatch[1]}". Use /edit to list groups.`
    );
    return;
  }

  await sendMessage(chatId, "Unknown /edit target. Send /edit to see usage and current titles/groups.");
}

function episodeLinkBlock(title, episodeNumber, quality, slug) {
  const encodedSlug = encodeURIComponent(slug);
  const watchUrl = `${PUBLIC_BASE_URL}/watch/${encodedSlug}/${episodeNumber}?quality=${encodeURIComponent(quality)}`;
  const downloadUrl = `${PUBLIC_BASE_URL}/episode/${encodedSlug}/${episodeNumber}/${encodeURIComponent(quality)}`;
  return `${title} — E${episodeNumber} ${quality}\nWatch: ${watchUrl}\nDownload: ${downloadUrl}`;
}

async function getLinkBatch(chatId, arg) {
  const tokens = String(arg || "").trim().split(/\s+/).filter(Boolean);
  const [library, list] = await Promise.all([readLibrary(), readMetadata()]);

  if (tokens[0] && tokens[0].toLowerCase() === "downloads") {
    const count = Math.min(15, Math.max(1, Number(tokens[1]) || 5));
    const groups = groupItems(list);
    if (!groups.length) {
      await sendMessage(chatId, "No public downloads yet.");
      return;
    }
    const blocks = [];
    for (const group of groups) {
      for (const item of group.variants) {
        if (blocks.length >= count) break;
        const tags = [item.quality, item.audio].filter(Boolean).join(" · ");
        const downloadPath = item.downloadPath || `/download/${encodeURIComponent(item.id)}`;
        blocks.push(`${group.title}${tags ? ` — ${tags}` : ""}\n${PUBLIC_BASE_URL}${downloadPath}`);
      }
      if (blocks.length >= count) break;
    }
    await sendMessage(chatId, `Download links (${blocks.length})\n\n${blocks.join("\n\n")}`.slice(0, 3900));
    return;
  }

  let show = null;
  let count = 5;
  if (tokens[0] && /^\d+$/.test(tokens[0])) {
    count = Math.min(15, Math.max(1, Number(tokens[0])));
  } else if (tokens[0]) {
    show = findShowByQuery(library, tokens[0]);
    if (!show) {
      await sendMessage(chatId, `No title matched "${tokens[0]}". Use /list to see slugs, or /get_link_batch downloads [count].`);
      return;
    }
    if (tokens[1] && /^\d+$/.test(tokens[1])) count = Math.min(15, Math.max(1, Number(tokens[1])));
  }

  const shows = show
    ? [show]
    : Object.values(library.shows || {}).sort((a, b) =>
        String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
      );
  const blocks = [];
  for (const item of shows) {
    for (const episodeNumber of episodeNumbers(library, item)) {
      const qualities = Object.keys(library.episodes?.[item.slug]?.[String(episodeNumber)] || {}).sort(
        (a, b) => qualityRank(b) - qualityRank(a)
      );
      for (const quality of qualities) {
        if (blocks.length >= count) break;
        blocks.push(episodeLinkBlock(item.title || item.slug, episodeNumber, quality, item.slug));
      }
      if (blocks.length >= count) break;
    }
    if (blocks.length >= count) break;
  }
  if (!blocks.length) {
    await sendMessage(chatId, show ? `${show.title} has no episodes yet.` : "No library episodes yet.");
    return;
  }
  const header = show ? `${show.title} — link batch (${blocks.length})` : `Latest link batch (${blocks.length})`;
  const footer = "More: /get_link_batch [slug] [count] or /get_link_batch downloads [count]";
  await sendMessage(chatId, `${header}\n\n${blocks.join("\n\n")}\n\n${footer}`.slice(0, 3900));
}

function deleteCode() {
  return randomBytes(3).toString("hex").toUpperCase();
}

function pendingDeleteFor(chatId) {
  const key = String(chatId);
  const pending = pendingDeletes.get(key);
  if (!pending) return null;
  if (pending.expiresAt <= Date.now()) {
    pendingDeletes.delete(key);
    return null;
  }
  return pending;
}

async function planDelete(chatId, arg) {
  const raw = String(arg || "").trim();
  const usage =
    "Delete (two-step)\n" +
    "/del show <slug>\n" +
    "/del episode <slug> <episode> [quality]\n" +
    "/del download <group title or file id prefix>\n" +
    "Then confirm with: /del confirm <code>\n" +
    "/cancel aborts the pending delete.";
  if (!raw) {
    await sendMessage(chatId, usage);
    return;
  }

  const confirmMatch = /^confirm\s+([A-Za-z0-9]+)$/i.exec(raw);
  if (confirmMatch) {
    const pending = pendingDeleteFor(chatId);
    if (!pending) {
      await sendMessage(chatId, "No pending delete. Start with /del <target>.");
      return;
    }
    if (confirmMatch[1].toUpperCase() !== pending.code) {
      await sendMessage(chatId, "Wrong confirmation code. Try again or /cancel.");
      return;
    }
    pendingDeletes.delete(String(chatId));
    await executeDelete(chatId, pending.plan);
    return;
  }

  const [library, list] = await Promise.all([readLibrary(), readMetadata()]);
  let plan = null;
  let summary = "";

  const showMatch = /^show\s+([a-z0-9-]+)$/i.exec(raw);
  if (showMatch) {
    const slug = showMatch[1].toLowerCase();
    const show = library.shows?.[slug];
    if (!show) {
      await sendMessage(chatId, `No title with slug "${slug}".`);
      return;
    }
    const episodes = episodeNumbers(library, show);
    let qualityCount = 0;
    for (const number of episodes) qualityCount += Object.keys(library.episodes?.[slug]?.[String(number)] || {}).length;
    plan = { kind: "show", slug };
    summary =
      `Delete title "${show.title}" (${slug}) and its ${episodes.length} episode${episodes.length === 1 ? "" : "s"} / ` +
      `${qualityCount} file entr${qualityCount === 1 ? "y" : "ies"} from library.json?\nTelegram files are not deleted from Telegram.`;
  } else {
    const episodeMatch = /^episode\s+([a-z0-9-]+)\s+(\d+)(?:\s+([a-z0-9]+))?$/i.exec(raw);
    if (episodeMatch) {
      const slug = episodeMatch[1].toLowerCase();
      const episodeNumber = Number(episodeMatch[2]);
      const qualityRaw = episodeMatch[3] ? normalizeQuality(episodeMatch[3]) || episodeMatch[3].toLowerCase() : "";
      const show = library.shows?.[slug];
      const variants = show ? library.episodes?.[slug]?.[String(episodeNumber)] || {} : {};
      if (!show || !Number.isInteger(episodeNumber) || episodeNumber < 1 || !Object.keys(variants).length) {
        await sendMessage(chatId, `No matching episode found.`);
        return;
      }
      if (qualityRaw && !variants[qualityRaw]) {
        await sendMessage(chatId, `Episode ${episodeNumber} has no ${qualityRaw} file. Available: ${Object.keys(variants).join(", ")}`);
        return;
      }
      plan = { kind: "episode", slug, episode: episodeNumber, quality: qualityRaw || null };
      summary = qualityRaw
        ? `Delete "${show.title}" episode ${episodeNumber} ${qualityRaw} from library.json?`
        : `Delete "${show.title}" episode ${episodeNumber} (${Object.keys(variants).join(" / ")}) from library.json?`;
    } else {
      const dlMatch = /^download\s+([\s\S]+)$/i.exec(raw);
      if (dlMatch) {
        const target = dlMatch[1].trim();
        const targetKey = normalizeKey(target);
        const groupMatches = list.filter((item) => {
          const key = groupKeyOf(item);
          const titleKey = normalizeKey(item.animeName || item.originalName || "");
          return key === targetKey || titleKey === targetKey;
        });
        let matches = groupMatches;
        if (groupMatches.length) {
          plan = { kind: "downloadGroup", key: groupKeyOf(groupMatches[0]) };
        } else if (target.length >= 6) {
          matches = list.filter((item) => String(item.id || "").toLowerCase().startsWith(target.toLowerCase()));
          if (matches.length) plan = { kind: "downloadIds", ids: matches.map((item) => item.id) };
        }
        if (!matches.length) {
          await sendMessage(chatId, `No download matched "${target}". Use /downloads to see titles.`);
          return;
        }
        const bytes = matches.reduce((sum, item) => sum + Number(item.size || 0), 0);
        const titles = [...new Set(matches.map((item) => item.animeName || "Untitled"))].slice(0, 5).join(", ");
        summary = `Delete ${matches.length} download file${matches.length === 1 ? "" : "s"} (${formatBytes(bytes)}) for: ${titles}?`;
      }
    }
  }

  if (!plan) {
    await sendMessage(chatId, usage);
    return;
  }
  const code = deleteCode();
  pendingDeletes.set(String(chatId), { code, plan, expiresAt: Date.now() + PENDING_DELETE_MS });
  await sendMessage(
    chatId,
    `${summary}\n\nThis is permanent. Reply within 5 minutes:\n/del confirm ${code}\nOr /cancel to abort.`
  );
}

async function executeDelete(chatId, plan) {
  if (plan.kind === "show") {
    const removed = await withLibraryLock(async () => {
      const library = await readLibrary();
      const show = library.shows?.[plan.slug];
      if (!show) return null;
      delete library.shows[plan.slug];
      delete library.episodes?.[plan.slug];
      await writeLibrary(library);
      return show;
    });
    if (!removed) {
      await sendMessage(chatId, "That title was already removed.");
      return;
    }
    await regenerateBotSite();
    await sendMessage(chatId, `Deleted "${removed.title}" from the episode library. Telegram files are untouched.`);
    return;
  }

  if (plan.kind === "episode") {
    const result = await withLibraryLock(async () => {
      const library = await readLibrary();
      const show = library.shows?.[plan.slug];
      const variants = library.episodes?.[plan.slug]?.[String(plan.episode)];
      if (!show || !variants) return null;
      const removedQualities = plan.quality ? [plan.quality] : Object.keys(variants);
      if (plan.quality) delete variants[plan.quality];
      if (!plan.quality || !Object.keys(variants).length) {
        delete library.episodes[plan.slug][String(plan.episode)];
      }
      if (!Object.keys(library.episodes?.[plan.slug] || {}).length) delete library.episodes[plan.slug];
      show.updatedAt = new Date().toISOString();
      await writeLibrary(library);
      return { show, removedQualities };
    });
    if (!result) {
      await sendMessage(chatId, "That episode was already removed.");
      return;
    }
    await regenerateBotSite();
    await sendMessage(
      chatId,
      `Deleted "${result.show.title}" episode ${plan.episode}${plan.quality ? ` (${plan.quality})` : ""} from the episode library.`
    );
    return;
  }

  if (plan.kind === "downloadGroup" || plan.kind === "downloadIds") {
    const removed = await withMetadataLock(async () => {
      const items = await readMetadata();
      const keep = [];
      const gone = [];
      for (const item of items) {
        const match = plan.kind === "downloadGroup" ? groupKeyOf(item) === plan.key : plan.ids.includes(item.id);
        if (match) gone.push(item);
        else keep.push(item);
      }
      if (!gone.length) return null;
      for (const item of gone) {
        if (!item.storedName) continue;
        const full = path.join(UPLOAD_DIR, item.storedName);
        if (path.dirname(full) !== UPLOAD_DIR || path.basename(full) !== item.storedName) continue;
        await rm(full, { force: true }).catch(() => {});
      }
      await writeMetadata(keep);
      await generateSite(keep, await readLibrary());
      return gone;
    });
    if (!removed) {
      await sendMessage(chatId, "Those downloads were already removed.");
      return;
    }
    const bytes = removed.reduce((sum, item) => sum + Number(item.size || 0), 0);
    const titles = [...new Set(removed.map((item) => item.animeName || "Untitled"))].slice(0, 6).join(", ");
    await sendMessage(chatId, `Deleted ${removed.length} download file${removed.length === 1 ? "" : "s"} (${formatBytes(bytes)}) for ${titles}.`);
    return;
  }

  await sendMessage(chatId, "Unknown delete plan.");
}

function pendingPosterFor(chatId) {
  const key = String(chatId);
  const pending = pendingPosterPrompt.get(key);
  if (!pending) return null;
  if (pending.expiresAt <= Date.now()) {
    pendingPosterPrompt.delete(key);
    return null;
  }
  return pending;
}

function posterImageFromMessage(message) {
  if (message?.photo?.length) {
    const photo = message.photo[message.photo.length - 1];
    return { fileId: photo.file_id, mime: "image/jpeg", size: Number(photo.file_size || 0) };
  }
  if (message?.document && String(message.document.mime_type || "").startsWith("image/")) {
    return {
      fileId: message.document.file_id,
      mime: message.document.mime_type,
      size: Number(message.document.file_size || 0),
    };
  }
  return null;
}

async function preparePosterChange(chatId, arg) {
  const raw = String(arg || "").trim();
  const library = await readLibrary();
  if (!raw) {
    const shows = Object.values(library.shows || {});
    const lines = ["Change series artwork", "Usage: /change_poster <slug>", "/change_poster <slug> clear", ""];
    if (shows.length) {
      for (const show of shows.slice(0, 20)) {
        lines.push(`• ${show.slug} — ${show.title} (${show.poster?.fileId ? "custom poster" : "no custom poster"})`);
      }
    } else {
      lines.push("(no titles yet; use /add)");
    }
    await sendMessage(chatId, lines.join("\n").slice(0, 3900));
    return;
  }

  const clearMatch = /^([a-z0-9-]+)\s+clear$/i.exec(raw);
  if (clearMatch) {
    const slug = clearMatch[1].toLowerCase();
    const result = await withLibraryLock(async () => {
      const fresh = await readLibrary();
      const show = fresh.shows?.[slug];
      if (!show) return null;
      delete show.poster;
      show.updatedAt = new Date().toISOString();
      await writeLibrary(fresh);
      return show;
    });
    if (!result) {
      await sendMessage(chatId, `No title with slug "${slug}".`);
      return;
    }
    await regenerateBotSite();
    await sendMessage(chatId, `Cleared custom poster for "${result.title}".`);
    return;
  }

  const slug = raw.toLowerCase();
  const show = library.shows?.[slug];
  if (!show) {
    await sendMessage(chatId, `No title with slug "${raw}". Use /change_poster to list titles.`);
    return;
  }
  pendingPosterPrompt.set(String(chatId), { slug, expiresAt: Date.now() + PENDING_POSTER_MS });
  await sendMessage(
    chatId,
    `Send a photo for "${show.title}" (JPG/PNG, up to 10 MB).\nIt will appear on the Telegram feed page.\nSend /cancel to stop.`
  );
}

async function setShowPoster(chatId, slug, image) {
  if (image.size > 10 * 1024 * 1024) {
    await sendMessage(chatId, "That image is too large. Send a photo up to 10 MB.");
    return;
  }
  try {
    const info = await tgApi("getFile", { file_id: image.fileId });
    if (Number(info?.file_size || 0) > 10 * 1024 * 1024) {
      await sendMessage(chatId, "That image is too large. Send a photo up to 10 MB.");
      return;
    }
  } catch (error) {
    await sendMessage(chatId, `Could not read that image from Telegram: ${error.message}`);
    return;
  }
  const now = new Date().toISOString();
  const result = await withLibraryLock(async () => {
    const fresh = await readLibrary();
    const show = fresh.shows?.[slug];
    if (!show) return null;
    show.poster = { fileId: image.fileId, mime: image.mime || "image/jpeg", updatedAt: now };
    show.updatedAt = now;
    await writeLibrary(fresh);
    return show;
  });
  if (!result) {
    await sendMessage(chatId, "That title no longer exists.");
    return;
  }
  await regenerateBotSite();
  const url = `${PUBLIC_BASE_URL}/poster/${encodeURIComponent(slug)}?v=${encodeURIComponent(now)}`;
  await sendMessage(chatId, `Poster updated for "${result.title}".\n${url}`);
}

function normalizeChannelRef(value) {
  return String(value || "")
    .trim()
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, "")
    .replace(/^@/, "")
    .replace(/\/+$/, "");
}

let cachedBotId = "";
async function getBotId() {
  if (cachedBotId) return cachedBotId;
  const me = await tgApi("getMe", {});
  cachedBotId = String(me?.id || "");
  return cachedBotId;
}

async function addChannels(chatId, arg) {
  const refs = String(arg || "")
    .split(/[\s,]+/)
    .map((item) => normalizeChannelRef(item))
    .filter(Boolean);
  if (!refs.length) {
    await sendMessage(chatId, "Usage: /add_channel @channelusername or -1001234567890\nMake the bot an admin in the channel first.");
    return;
  }
  let botId = "";
  try {
    botId = await getBotId();
  } catch (error) {
    await sendMessage(chatId, `Could not load bot identity: ${error.message}`);
    return;
  }
  const lines = [];
  for (const ref of refs.slice(0, 5)) {
    try {
      const target = /^-?\d+$/.test(ref) ? Number(ref) : `@${ref}`;
      const chat = await tgApi("getChat", { chat_id: target });
      if (!chat?.id || (chat.type !== "channel" && chat.type !== "supergroup")) {
        lines.push(`• ${ref}: not a Telegram channel.`);
        continue;
      }
      const member = await tgApi("getChatMember", { chat_id: chat.id, user_id: botId });
      if (!["administrator", "creator"].includes(String(member?.status || ""))) {
        lines.push(`• ${chat.title || ref}: add the bot as a channel admin first.`);
        continue;
      }
      const result = await updateBotConfig((cfg) => {
        if (cfg.channels.some((item) => String(item.id) === String(chat.id))) return { exists: true };
        cfg.channels.push({
          id: chat.id,
          title: chat.title || chat.username || String(chat.id),
          username: chat.username || "",
          addedAt: new Date().toISOString(),
        });
        return { exists: false };
      });
      lines.push(
        result.exists
          ? `• ${chat.title || ref}: already registered.`
          : `• Added ${chat.title || ref}${chat.username ? ` (@${chat.username})` : ""}.`
      );
    } catch (error) {
      lines.push(`• ${ref}: ${error.message}`);
    }
  }
  await sendMessage(chatId, lines.join("\n").slice(0, 3900));
}

async function listChannels(chatId) {
  const config = await readBotConfig();
  if (!config.channels.length) {
    await sendMessage(chatId, "No channels registered yet.\nAdd one with: /add_channel @channelusername (bot must be an admin there).");
    return;
  }
  const lines = [`Registered channels (${config.channels.length})`];
  for (const channel of config.channels) {
    const added = channel.addedAt ? channel.addedAt.slice(0, 10) : "-";
    lines.push(`• ${channel.title}${channel.username ? ` (@${channel.username})` : ""} — ${channel.id} · added ${added}`);
  }
  lines.push("", `Auto-publish new episodes: ${config.autoPublish ? "ON" : "OFF"} · /upload_settings autopublish on|off`);
  await sendMessage(chatId, lines.join("\n"));
}

async function removeChannel(chatId, arg) {
  const raw = String(arg || "").trim();
  if (!raw) {
    await sendMessage(chatId, "Usage: /remove_channel @channelusername | <channel id> | all");
    return;
  }
  const config = await readBotConfig();
  if (!config.channels.length) {
    await sendMessage(chatId, "No channels registered.");
    return;
  }
  if (raw.toLowerCase() === "all") {
    const count = config.channels.length;
    await updateBotConfig((cfg) => {
      cfg.channels = [];
    });
    await sendMessage(chatId, `Removed ${count} registered channel${count === 1 ? "" : "s"}.`);
    return;
  }
  const target = normalizeChannelRef(raw).toLowerCase();
  const removed = await updateBotConfig((cfg) => {
    const index = cfg.channels.findIndex(
      (channel) =>
        String(channel.id).toLowerCase() === target ||
        channel.username.toLowerCase() === target ||
        channel.title.toLowerCase() === target
    );
    if (index < 0) return null;
    return cfg.channels.splice(index, 1)[0];
  });
  await sendMessage(
    chatId,
    removed
      ? `Removed ${removed.title}${removed.username ? ` (@${removed.username})` : ""}.`
      : `No registered channel matched "${raw}". Use /list_channels.`
  );
}

function episodePostPayload(show, episodeNumber, variants) {
  const qualities = Object.keys(variants || {}).sort((a, b) => qualityRank(b) - qualityRank(a));
  const best = qualities.find((quality) => variants[quality]?.fileId) || qualities[0];
  if (!best) return null;
  const slug = encodeURIComponent(show.slug);
  const watchUrl = `${PUBLIC_BASE_URL}/watch/${slug}/${episodeNumber}?quality=${encodeURIComponent(best)}`;
  const downloadUrl = `${PUBLIC_BASE_URL}/episode/${slug}/${episodeNumber}/${encodeURIComponent(best)}`;
  const text =
    `<b>${esc(show.title || show.slug)}</b>\n` +
    `Episode ${episodeNumber} · ${esc(qualities.join(" / "))}\n\n` +
    `Watch or download from Anime Library. Only files you own or may distribute.`;
  const reply_markup = {
    inline_keyboard: [
      [
        { text: `▶️ Watch ${best}`, url: watchUrl },
        { text: "⬇️ Download", url: downloadUrl },
      ],
      [{ text: "🌐 Open Anime Library", url: publicFeedUrl() }],
    ],
  };
  return { text, reply_markup };
}

async function publishEpisodeToChannels(show, episodeNumber, variants, configOverride = null) {
  const config = configOverride || (await readBotConfig());
  if (!config.channels.length) return { total: 0, published: [], failed: [] };
  const payload = episodePostPayload(show, episodeNumber, variants);
  if (!payload) {
    return {
      total: config.channels.length,
      published: [],
      failed: [{ title: "All", error: "No episode file found." }],
    };
  }
  const published = [];
  const failed = [];
  for (const channel of config.channels) {
    try {
      await tgApi("sendMessage", {
        chat_id: channel.id,
        text: payload.text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        reply_markup: payload.reply_markup,
      });
      published.push(channel.title);
    } catch (error) {
      failed.push({ title: channel.title, error: error.message });
    }
  }
  return { total: config.channels.length, published, failed };
}

function publishSummaryText(show, episodeNumber, result) {
  if (!result.total) return "No channels registered. Add one with /add_channel @channelusername.";
  const lines = [];
  if (result.published.length) {
    lines.push(
      `Published "${show.title}" episode ${episodeNumber} to ${result.published.length} channel${result.published.length === 1 ? "" : "s"}: ${result.published.join(", ")}`
    );
  }
  if (result.failed.length) {
    lines.push(`Failed (${result.failed.length}):`);
    for (const item of result.failed.slice(0, 5)) lines.push(`• ${item.title}: ${String(item.error).slice(0, 120)}`);
  }
  return lines.join("\n").slice(0, 3900);
}

async function publishToChannels(chatId, arg) {
  const tokens = String(arg || "").trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) {
    await sendMessage(
      chatId,
      "Usage: /channel_publish <slug> [episode]\nExample: /channel_publish one-punch-man 1\nOmit episode to publish the latest episode.\nAdd channels first with /add_channel @channelusername."
    );
    return;
  }
  const library = await readLibrary();
  const show = findShowByQuery(library, tokens[0]);
  if (!show) {
    await sendMessage(chatId, `No title matched "${tokens[0]}". Use /list to see slugs.`);
    return;
  }
  const episodes = episodeNumbers(library, show);
  if (!episodes.length) {
    await sendMessage(chatId, `${show.title} has no episodes yet.`);
    return;
  }
  let episodeNumber = episodes[episodes.length - 1];
  if (tokens[1]) {
    episodeNumber = Number(tokens[1]);
    if (!Number.isInteger(episodeNumber) || !episodes.includes(episodeNumber)) {
      await sendMessage(chatId, `${show.title} has no episode ${tokens[1]}. Available: ${episodes.join(", ")}`);
      return;
    }
  }
  const config = await readBotConfig();
  const variants = library.episodes?.[show.slug]?.[String(episodeNumber)] || {};
  const result = await publishEpisodeToChannels(show, episodeNumber, variants, config);
  await sendMessage(chatId, publishSummaryText(show, episodeNumber, result));
}

async function showUploadSettings(chatId, arg) {
  const raw = String(arg || "").trim();
  if (raw) {
    const match = /^autopublish\s+(on|off|true|false|1|0)$/i.exec(raw);
    if (!match) {
      await sendMessage(chatId, "Usage:\n/upload_settings\n/upload_settings autopublish on|off");
      return;
    }
    const enabled = /^(on|true|1)$/i.test(match[1]);
    const config = await updateBotConfig((cfg) => {
      cfg.autoPublish = enabled;
      return cfg;
    });
    const note = enabled && !config.channels.length ? "\nNo channels registered yet — add one with /add_channel @channel." : "";
    await sendMessage(chatId, `Auto-publish new episodes: ${enabled ? "ON" : "OFF"}.${note}`);
    return;
  }
  const [config, library, list] = await Promise.all([readBotConfig(), readLibrary(), readMetadata()]);
  const localApi = TELEGRAM_API_ROOT !== "https://api.telegram.org";
  const lines = [
    "Upload settings",
    `Max upload: ${formatBytes(MAX_FILE_BYTES)} (${localApi ? "local Bot API" : "cloud Bot API"})`,
    `Library qualities: ${LIBRARY_QUALITIES.join(", ")}`,
    `Episode titles: ${Object.keys(library.shows || {}).length}`,
    `Stored downloads: ${list.length} file${list.length === 1 ? "" : "s"}`,
    `Auto-publish new episodes: ${config.autoPublish ? "ON" : "OFF"}`,
    `Registered channels: ${config.channels.length}`,
    `Custom welcome buttons: ${config.customButtons.length}`,
    "",
    "Toggle auto-publish: /upload_settings autopublish on|off",
  ];
  await sendMessage(chatId, lines.join("\n"));
}

function pendingUploadFor(chatId) {
  const key = String(chatId);
  const pending = pendingUploadPrompt.get(key);
  if (!pending) return null;
  if (pending.expiresAt <= Date.now()) {
    pendingUploadPrompt.delete(key);
    return null;
  }
  return pending;
}

function parsePendingEpisodeCaption(caption, pending) {
  if (!pending) return null;
  const parts = String(caption || "").split("|").map((part) => part.trim());
  if (parts.length !== 2) return null;

  const [episodeText, qualityText] = parts;
  const episode = Number(episodeText);
  if (!Number.isInteger(episode) || episode < 1 || episode > 5000) return null;

  const quality = normalizeQuality(qualityText);
  if (!LIBRARY_QUALITIES.includes(quality)) return null;
  return { title: pending.title, slug: pending.slug, episode, quality };
}

async function beginUpload(chatId, rawSlug) {
  const slug = String(rawSlug || "").trim().toLowerCase();
  if (!slug) {
    await sendMessage(chatId, "Usage: /upload <slug>\nUse /list to see title slugs.");
    return;
  }

  const library = await readLibrary();
  const show = library.shows?.[slug];
  if (!show) {
    await sendMessage(chatId, `No title with slug "${slug}". Use /list to see the titles.`);
    return;
  }

  pendingUploadPrompt.set(String(chatId), {
    slug,
    title: show.title || slug,
    expiresAt: Date.now() + PENDING_UPLOAD_MS,
  });

  await sendMessage(
    chatId,
    `Upload mode: ${show.title || slug}\n\n` +
      `Send the episode as a video or document with caption:\n` +
      `<episode> | <quality>\n` +
      `Example: 1 | 1080p\n\n` +
      `Qualities: ${LIBRARY_QUALITIES.join(", ")}\n` +
      `Send /done when finished.`
  );
}

async function storeEpisode(chatId, message, episode) {
  const file = extractFile(message);
  if (!file || (!message.video && !message.document)) {
    await sendMessage(chatId, "Send the episode as a video or document with caption: Title | episode | quality");
    return;
  }

  if (Number(file.size || 0) > MAX_FILE_BYTES) {
    await sendMessage(chatId, `That file is too large to stream through the Telegram Bot API (max ${formatBytes(MAX_FILE_BYTES)}).`);
    return;
  }

  const initial = await readLibrary();
  if (!initial.shows[episode.slug]) {
    await sendMessage(chatId, `Title not found. Add it first with:\n/add ${episode.title} | genres | year | synopsis`);
    return;
  }

  const now = new Date().toISOString();
  const result = await withLibraryLock(async () => {
    const library = await readLibrary();
    const show = library.shows[episode.slug];
    if (!show) return null;
    const key = String(episode.episode);
    library.episodes[episode.slug] ||= {};
    library.episodes[episode.slug][key] ||= {};
    const replaced = Boolean(library.episodes[episode.slug][key][episode.quality]);
    library.episodes[episode.slug][key][episode.quality] = {
      fileId: file.fileId,
      fileSize: Number(file.size || 0),
      mime: videoMime(file.fileName, file.mime),
      fileName: safeOriginalName(file.fileName),
      uploadedAt: now,
    };
    show.updatedAt = now;
    await writeLibrary(library);
    return { show: { ...show }, replaced, variants: { ...library.episodes[episode.slug][key] } };
  });

  if (!result) {
    await sendMessage(chatId, "Could not update the episode library. Try /add again.");
    return;
  }

  await regenerateBotSite();
  const slug = encodeURIComponent(episode.slug);
  const watchUrl = `${PUBLIC_BASE_URL}/watch/${slug}/${episode.episode}?quality=${encodeURIComponent(episode.quality)}`;
  const downloadUrl = `${PUBLIC_BASE_URL}/episode/${slug}/${episode.episode}/${encodeURIComponent(episode.quality)}`;
  await sendMessage(
    chatId,
    `${result.replaced ? "Replaced" : "Uploaded"} ${result.show.title} — episode ${episode.episode} (${episode.quality}).\n` +
      `Watch: ${watchUrl}\nDownload: ${downloadUrl}`
  );

  if (!result.replaced) {
    const config = await readBotConfig();
    if (config.autoPublish && config.channels.length) {
      const publishResult = await publishEpisodeToChannels(result.show, episode.episode, result.variants, config);
      if (publishResult.published.length || publishResult.failed.length) {
        const summary = publishSummaryText(result.show, episode.episode, publishResult);
        if (summary) await sendMessage(chatId, summary);
      }
    }
  }
}

async function generateSite(list, library = emptyLibrary()) {
  await mkdir(SITE_DIR, { recursive: true });
  const groups = groupItems(list);
  const uploadUrl = BOT_USERNAME ? `https://t.me/${encodeURIComponent(BOT_USERNAME)}` : "";
  const uploadCallout = uploadUrl
    ? `<p class="upload"><a href="${esc(uploadUrl)}" target="_blank" rel="noopener">Upload via Telegram</a><span>Owner only · <code>${esc(STORE_CAPTION)} Title | 1080p | Japanese</code> or <code>Title | 1 | 720p</code></span></p>`
    : "";
  const libraryShows = libraryPublic(library).shows;
  const libraryCards = libraryShows.map((show) => {
    const slug = encodeURIComponent(show.slug);
    const episodes = show.episodes.map((episode) => {
      const qualities = episode.qualities.map((item) =>
        `<a href="/watch/${slug}/${episode.number}?quality=${encodeURIComponent(item.quality)}">${esc(item.quality)}</a>`
      ).join("");
      const best = episode.qualities[0];
      const download = best ? `/episode/${slug}/${episode.number}/${encodeURIComponent(best.quality)}` : "#";
      return `<div class="episode"><span class="episode__num">Ep ${episode.number}</span><span class="episode__qualities">${qualities}</span><a class="episode__download" href="${download}" download>Download</a></div>`;
    }).join("");
    const meta = [show.year || "", show.genres.length ? show.genres.join(", ") : ""].filter(Boolean).join(" · ");
    return `<li class="lib-show">
      <div class="group__head"><h3>${esc(show.title)}</h3><span class="group__count">${esc(meta)}</span></div>
      ${show.synopsis ? `<p class="lib-synopsis">${esc(show.synopsis)}</p>` : ""}
      <div class="episodes">${episodes || '<p class="empty">No episodes yet.</p>'}</div>
    </li>`;
  }).join("");
  const cards = groups.map((group) => {
    const options = group.variants.map((item, index) => `
        <a class="option${index === 0 ? " option--best" : ""}" href="${esc(item.downloadPath)}" download>
          <span class="option__quality">${esc(item.quality || "Original")}</span>
          <span class="option__audio">${esc(item.audio || "Original audio")}</span>
          <span class="option__size">${esc(formatBytes(item.size))}</span>
          <span class="option__cta">Download ↓</span>
        </a>`).join("");
    return `
    <li class="group">
      <div class="group__head">
        <h2>${esc(group.title)}</h2>
        <span class="group__count">${group.variants.length} option${group.variants.length === 1 ? "" : "s"}</span>
      </div>
      <div class="options">${options}</div>
    </li>`;
  }).join("");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Telegram Anime Bot — Downloads</title>
<style>
*{box-sizing:border-box}
body{font-family:system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;background:#05070c;color:#f4f0e6}
a{color:#9ec1ff;text-decoration:none}
h1{font-size:1.6rem;margin:0 0 .4rem}
h2{font-size:1.2rem;margin:2rem 0 .6rem}
h3{margin:0;font-size:1rem}
.lede{color:#9aa3b5;font-size:.9rem;line-height:1.5;margin:0 0 1.5rem}
.section-note{color:#7f889b;font-size:.76rem;line-height:1.5;margin:.2rem 0 .9rem}
.upload{display:flex;flex-wrap:wrap;align-items:center;gap:.6rem;margin:0 0 1.5rem}
.upload a{display:inline-flex;align-items:center;padding:.5rem .9rem;border-radius:999px;background:#4d8dff;color:#05070c;font-weight:700;font-size:.8rem}
.upload span{color:#9aa3b5;font-size:.78rem}
.upload code{color:#cfe0ff}
#list,.lib-list{list-style:none;margin:0;padding:0;display:grid;gap:1rem}
.lib-show{padding:1rem;border:1px solid #26324d;border-radius:14px;background:linear-gradient(145deg,#0d1526,#080b13)}
.lib-synopsis{color:#c3cad8;font-size:.82rem;line-height:1.5;margin:.5rem 0 0}
.episodes{display:grid;gap:.4rem;margin-top:.8rem}
.episode{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;padding:.45rem .55rem;border:1px solid #1f2a42;border-radius:9px;background:#0a101d}
.episode__num{color:#c3cad8;font-size:.76rem;font-weight:600;min-width:3rem}
.episode__qualities{display:flex;flex-wrap:wrap;gap:.3rem}
.episode__qualities a{padding:.16rem .45rem;border-radius:999px;background:rgba(77,141,255,.18);color:#cfe0ff;font-size:.68rem;font-weight:700}
.episode__qualities a:hover{background:rgba(77,141,255,.32)}
.episode__download{margin-left:auto;color:#9ec1ff;font-size:.7rem;font-weight:600}
@media (max-width:520px){.episode__download{margin-left:0}}
.group{padding:1rem;border:1px solid #26324d;border-radius:14px;background:linear-gradient(145deg,#0d1526,#080b13)}
.group__head{display:flex;align-items:baseline;justify-content:space-between;gap:.75rem;margin-bottom:.75rem}
.group__head h2{font-size:1.05rem;margin:0}
.group__count{color:#9aa3b5;font-size:.75rem;white-space:nowrap}
.options{display:grid;gap:.5rem;grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}
.option{display:flex;align-items:center;gap:.55rem;padding:.6rem .7rem;border:1px solid #26324d;border-radius:10px;background:#0a101d;transition:border-color .2s,background .2s,transform .2s}
.option:hover{border-color:#4d8dff;background:#101a30;transform:translateY(-1px)}
.option--best{border-color:rgba(77,141,255,.55);background:rgba(77,141,255,.12)}
.option__quality{padding:.18rem .45rem;border-radius:999px;background:rgba(77,141,255,.18);color:#cfe0ff;font-size:.7rem;font-weight:700;white-space:nowrap}
.option__audio{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#c3cad8;font-size:.78rem}
.option__size{margin-left:auto;color:#7f889b;font-size:.7rem;white-space:nowrap}
.option__cta{color:#9ec1ff;font-size:.72rem;font-weight:600;white-space:nowrap}
.empty{color:#9aa3b5}
@media (max-width:520px){.options{grid-template-columns:1fr}.option__size{display:none}}
</style>
</head><body>
<h1>Telegram Anime Bot</h1>
<p class="lede">Private-upload Telegram bot. Only files owned by / permitted for distribution by the uploader. No copyrighted anime episodes. One title can have several quality/audio variants.</p>
${uploadCallout}
<h2>Episode library</h2>
<p class="section-note">Owner-uploaded episodes streamed through the bot. Qualities: ${esc(LIBRARY_QUALITIES.join(", "))}.</p>
<ul class="lib-list">${libraryCards || '<li class="empty">No library episodes yet.</li>'}</ul>
<h2>Public downloads</h2>
<ul id="list">${cards || '<li class="empty">No files yet.</li>'}</ul>
<script>
(function(){
  var scheme = location.protocol === "https:" ? "wss" : "ws";
  var url = scheme + "://" + location.host + "/ws";
  try {
    var ws = new WebSocket(url);
    ws.onmessage = function(){ location.reload(); };
  } catch (e) {}
  // Fallback: SSE
  try {
    var es = new EventSource("/events");
    es.addEventListener("update", function(){ location.reload(); });
  } catch (e) {}
})();
</script>
</body></html>`;

  await writeFileAtomic(path.join(SITE_DIR, "index.html"), html);
  await writeFileAtomic(path.join(SITE_DIR, "data.json"), JSON.stringify(list, null, 2));
  broadcastUpdate(list);
}

async function storeFile(message, file, caption) {
  const declaredSize = Number(file.size || 0);
  if (declaredSize > MAX_STORED_FILE_BYTES) {
    throw new Error(`File too large for the local store (max ${formatBytes(MAX_STORED_FILE_BYTES)}).`);
  }
  const { buffer, remotePath } = await downloadTelegramFile(file.fileId);
  if (buffer.length > MAX_STORED_FILE_BYTES) {
    throw new Error(`File too large for the local store (max ${formatBytes(MAX_STORED_FILE_BYTES)}).`);
  }

  const id = randomUUID();
  const ext = safeExt(file.fileName) || safeExt(remotePath);
  const storedName = `${id}${ext}`;
  const destination = path.join(UPLOAD_DIR, storedName);

  // Stored under a random name; original name is metadata only, never used in a path.
  await writeFile(destination, buffer);

  // "store Title | 1080p | Japanese" — quality/audio are labels only.
  const parsed = parseStoreCaption(caption, {
    trigger: STORE_CAPTION,
    fallbackName: file.fileName,
  });
  const originalName = safeOriginalName(file.fileName);

  const record = {
    id,
    animeName: parsed.title,
    groupKey: groupKeyOf({ animeName: parsed.title, originalName }),
    quality: parsed.quality,
    audio: parsed.audio,
    originalName,
    storedName,
    mime: file.mime || "application/octet-stream",
    size: buffer.length,
    createdAt: new Date().toISOString(),
    downloadPath: `/download/${id}`,
  };

  await withMetadataLock(async () => {
    const list = await readMetadata();
    list.unshift(record);
    await writeMetadata(list);
    await generateSite(list, await readLibrary());
  });
  return record;
}

/* ---------------- Telegram albums (media groups) ---------------- */
const pendingMediaGroups = new Map();

/* /admin -> "Upload episode" sets a per-chat upload target for the next files. */
const pendingUploadPrompt = new Map();
const PENDING_UPLOAD_MS = 60 * 60 * 1000;

function bufferMediaGroup(message, chatId) {
  const groupId = String(message.media_group_id);
  let entry = pendingMediaGroups.get(groupId);
  if (!entry) {
    entry = { chatId, messages: [], caption: "", timer: null };
    pendingMediaGroups.set(groupId, entry);
  }

  if (!entry.messages.some((item) => item.message_id === message.message_id)) {
    entry.messages.push(message);
  }
  const caption = captionOf(message);
  if (!entry.caption && isStoreCaption(caption)) entry.caption = caption;

  // Telegram delivers album items as separate updates; wait for the last one.
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    pendingMediaGroups.delete(groupId);
    processMediaGroup(entry).catch(async (error) => {
      console.error(`Media group ${groupId} failed: ${error.message}`);
      try {
        await sendMessage(entry.chatId, `Error: ${error.message}`);
      } catch {
        /* don't leak token in error reporting */
      }
    });
  }, MEDIA_GROUP_DELAY_MS);
  entry.timer.unref?.();
}

async function processMediaGroup(entry) {
  if (!entry.caption) return; // not a store album

  const records = [];
  const errors = [];

  for (const message of entry.messages) {
    const file = extractFile(message);
    if (!file) continue;
    const itemCaption = captionOf(message);
    const caption = isStoreCaption(itemCaption) ? itemCaption : entry.caption;
    try {
      records.push(await storeFile(message, file, caption));
    } catch (error) {
      errors.push(`${file.fileName}: ${error.message}`);
    }
  }

  if (!records.length && !errors.length) return;

  const lines = [];
  if (records.length) {
    lines.push(`Stored ${records.length} file${records.length === 1 ? "" : "s"}.`);
    for (const record of records.slice(0, 8)) {
      const tags = [record.quality, record.audio].filter(Boolean).join(" · ");
      const title = String(record.animeName || "Untitled").slice(0, 60);
      lines.push(`• ${title}${tags ? ` — ${tags}` : ""}`);
    }
    if (records.length > 8) lines.push(`…and ${records.length - 8} more.`);
    if (records.length === 1) {
      lines.push(`Public download: ${PUBLIC_BASE_URL}${records[0].downloadPath}`);
    } else {
      lines.push(`All downloads: ${PUBLIC_BASE_URL}/`);
    }
  }

  if (errors.length) {
    lines.push(`Failed:\n${errors.slice(0, 5).map((error) => `• ${String(error).slice(0, 120)}`).join("\n")}`);
    if (errors.length > 5) lines.push(`…and ${errors.length - 5} more.`);
  }

  const text = lines.join("\n");
  try {
    await sendMessage(entry.chatId, text.length > 3900 ? `${text.slice(0, 3900)}…` : text);
  } catch (error) {
    console.error(`Could not send album summary: ${error.message}`);
  }
}

/* ---------------- Update handling ---------------- */
async function handleUpdate(update) {
  const message = update?.message || update?.channel_post;
  if (!message) return;
  const chatId = message.chat?.id;

  try {
    const caption = captionOf(message);
    if (!isOwner(message)) {
      // Public visitors can open the welcome card; uploads stay owner-only.
      if (message?.chat?.type === "private" && /^\/(?:start|help)(?:@\w+)?\b/i.test(caption)) {
        await sendWelcome(chatId, { owner: false });
      }
      return;
    }

    if (message.media_group_id) {
      bufferMediaGroup(message, chatId);
      return;
    }

    if (/^\/(?:start|help)(?:@\w+)?\b/i.test(caption)) {
      const startArg = commandArg(caption, "start");
      if (/^up_/i.test(startArg)) {
        await beginUpload(chatId, startArg.slice(3));
        return;
      }
      if (/^\/start(?:@\w+)?\b/i.test(caption)) {
        await sendWelcome(chatId, { owner: true });
        return;
      }
      await sendMessage(chatId, helpText());
      return;
    }
    if (/^\/add_post(?:@\w+)?\b/i.test(caption)) {
      await addLibraryShow(chatId, caption.replace(/^\/add_post(?:@\w+)?/i, "/add"));
      return;
    }
    if (/^\/add(?:@\w+)?\b/i.test(caption)) {
      await addLibraryShow(chatId, caption);
      return;
    }
    if (/^\/list(?:@\w+)?\b/i.test(caption)) {
      await listLibraryShows(chatId);
      return;
    }
    if (/^\/episodes(?:@\w+)?\b/i.test(caption)) {
      await listShowEpisodes(chatId, commandArg(caption, "episodes"));
      return;
    }
    if (/^\/search(?:@\w+)?\b/i.test(caption)) {
      await searchLibrary(chatId, commandArg(caption, "search"));
      return;
    }
    if (/^\/downloads(?:@\w+)?\b/i.test(caption)) {
      await listPublicDownloads(chatId);
      return;
    }
    if (/^\/stats(?:@\w+)?\b/i.test(caption)) {
      await showStats(chatId);
      return;
    }
    if (/^\/id(?:@\w+)?\b/i.test(caption)) {
      await showTelegramIds(chatId, message);
      return;
    }
    if (/^\/ping(?:@\w+)?\b/i.test(caption)) {
      await showPing(chatId);
      return;
    }
    if (/^\/categories(?:@\w+)?\b/i.test(caption)) {
      await manageCategories(chatId, commandArg(caption, "categories"));
      return;
    }
    if (/^\/schedule(?:@\w+)?\b/i.test(caption)) {
      await manageSchedule(chatId, commandArg(caption, "schedule"));
      return;
    }
    if (/^\/edit_m(?:@\w+)?\b/i.test(caption)) {
      await manageCustomButtons(chatId, commandArg(caption, "edit_m"));
      return;
    }
    if (/^\/edit(?:@\w+)?\b/i.test(caption)) {
      await manageEdit(chatId, commandArg(caption, "edit"));
      return;
    }
    if (/^\/change_poster(?:@\w+)?\b/i.test(caption)) {
      await preparePosterChange(chatId, commandArg(caption, "change_poster"));
      return;
    }
    if (/^\/get_link_batch(?:@\w+)?\b/i.test(caption)) {
      await getLinkBatch(chatId, commandArg(caption, "get_link_batch"));
      return;
    }
    if (/^\/del(?:@\w+)?\b/i.test(caption)) {
      await planDelete(chatId, commandArg(caption, "del"));
      return;
    }
    if (/^\/add_channel(?:@\w+)?\b/i.test(caption)) {
      await addChannels(chatId, commandArg(caption, "add_channel"));
      return;
    }
    if (/^\/remove_channel(?:@\w+)?\b/i.test(caption)) {
      await removeChannel(chatId, commandArg(caption, "remove_channel"));
      return;
    }
    if (/^\/list_channels(?:@\w+)?\b/i.test(caption)) {
      await listChannels(chatId);
      return;
    }
    if (/^\/channel_publish(?:@\w+)?\b/i.test(caption)) {
      await publishToChannels(chatId, commandArg(caption, "channel_publish"));
      return;
    }
    if (/^\/upload_settings(?:@\w+)?\b/i.test(caption)) {
      await showUploadSettings(chatId, commandArg(caption, "upload_settings"));
      return;
    }
    if (/^\/upload(?:@\w+)?\b/i.test(caption)) {
      await beginUpload(chatId, commandArg(caption, "upload"));
      return;
    }
    if (/^\/(?:done|cancel)(?:@\w+)?\b/i.test(caption)) {
      const key = String(chatId);
      const isCancel = /^\/cancel(?:@\w+)?\b/i.test(caption);
      const hadUpload = pendingUploadPrompt.delete(key);
      const hadDelete = pendingDeletes.delete(key);
      const hadPoster = pendingPosterPrompt.delete(key);
      if (isCancel) {
        await sendMessage(
          chatId,
          hadUpload || hadDelete || hadPoster ? "Pending upload, delete and poster actions cleared." : "Nothing pending."
        );
      } else {
        await sendMessage(chatId, "Upload mode cleared.");
      }
      return;
    }
    const posterPrompt = pendingPosterFor(chatId);
    if (posterPrompt) {
      const image = posterImageFromMessage(message);
      if (image) {
        pendingPosterPrompt.delete(String(chatId));
        await setShowPoster(chatId, posterPrompt.slug, image);
        return;
      }
      await sendMessage(chatId, `Send a photo for "${posterPrompt.slug}", or /cancel to stop.`);
      return;
    }
    if (!isStoreCaption(caption)) {
      // Episode uploads: "Title | 1 | 720p", or "1 | 720p" after /upload.
      const pending = pendingUploadFor(chatId);
      const episode = parseEpisodeCaption(caption) || parsePendingEpisodeCaption(caption, pending);
      if (episode) {
        await storeEpisode(chatId, message, episode);
        if (pending && episode.slug === pending.slug) {
          pending.expiresAt = Date.now() + PENDING_UPLOAD_MS;
        }
        return;
      }
      // Only respond to unparseable messages that actually contain a file.
      if (message.video || message.document) {
        await sendMessage(
          chatId,
          pending
            ? `Upload mode: ${pending.title}\nCaption: <episode> | <quality>\nExample: 1 | 1080p\nSend /done when finished.`
            : `Caption format for the episode library:\nTitle | episode | quality\nExample: Naruto | 1 | 720p\n\nOr use "${STORE_CAPTION} Title | 1080p | Japanese" for a download.`
        );
      }
      return;
    }

    const file = extractFile(message);
    if (!file) {
      await sendMessage(chatId, helpText());
      return;
    }

    // You must only upload files you own or have permission to distribute.
    const record = await storeFile(message, file, caption);
    const url = `${PUBLIC_BASE_URL}${record.downloadPath}`;
    const details = [
      `Title: ${record.animeName}`,
      record.quality ? `Quality: ${record.quality}` : "",
      record.audio ? `Audio: ${record.audio}` : "",
      `Size: ${formatBytes(record.size)}`,
      `Public download: ${url}`,
    ].filter(Boolean).join("\n");
    await sendMessage(
      chatId,
      `Stored.\n${details}\n\nSame title + different quality/audio tags are grouped as one download card.`
    );
  } catch (error) {
    const text = `Error: ${error.message}`;
    try {
      if (chatId !== undefined) await sendMessage(chatId, text);
    } catch {
      /* don't leak token in error reporting */
    }
  }
}

/* ---------------- HTTP server: webhook + public downloads ---------------- */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": CORS_ORIGIN,
    "Content-Length": bodyLength(body),
    ...headers,
  });
  res.end(body);
}

function contentDisposition(rawName) {
  const name = String(rawName || "download").replace(/["\\\r\n]/g, "_");
  const asciiName = name.replace(/[^\x20-\x7E]/g, "_");
  let encodedName = asciiName;
  try {
    encodedName = encodeURIComponent(name)
      .replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  } catch {
    /* keep ASCII fallback for malformed Unicode */
  }
  return `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`;
}

async function serveFile(res, filePath, { download, contentType, downloadName } = {}) {
  try {
    const s = await stat(filePath);
    if (!s.isFile()) return send(res, 404, "Not found");
    res.writeHead(200, {
      "Content-Type": contentType || "application/octet-stream",
      "Content-Length": s.size,
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": CORS_ORIGIN,
      ...(download ? {
        "Content-Disposition": contentDisposition(downloadName || path.basename(filePath)),
      } : {}),
    });
    const stream = createReadStream(filePath);
    stream.on("error", () => {
      if (!res.headersSent) send(res, 404, "Not found");
      else res.end();
    });
    stream.pipe(res);
  } catch {
    send(res, 404, "Not found");
  }
}

function libraryMedia(library, slug, episodeNumber, quality) {
  const show = library.shows?.[slug];
  const media = library.episodes?.[slug]?.[String(episodeNumber)]?.[quality];
  if (!show || !media?.fileId) return null;
  return { show, media };
}

async function serveLocalFile(req, res, filePath, { download, contentType, downloadName } = {}) {
  try {
    const s = await stat(filePath);
    if (!s.isFile()) return send(res, 404, "Not found");
    const total = s.size;
    const headers = {
      "Content-Type": contentType || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": CORS_ORIGIN,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=0, must-revalidate",
    };
    if (download) headers["Content-Disposition"] = contentDisposition(downloadName || path.basename(filePath));

    const match = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || "").trim());
    if (match) {
      let start = match[1] ? Number(match[1]) : NaN;
      let end = match[2] ? Number(match[2]) : NaN;
      if (!Number.isFinite(start) && Number.isFinite(end)) {
        start = Math.max(0, total - end);
        end = total - 1;
      } else {
        if (!Number.isFinite(start)) start = 0;
        if (!Number.isFinite(end)) end = total - 1;
      }
      if (start < 0 || start >= total || end < start) {
        res.writeHead(416, {
          "Content-Range": `bytes */${total}`,
          "Access-Control-Allow-Origin": CORS_ORIGIN,
        });
        res.end();
        return;
      }
      end = Math.min(end, total - 1);
      headers["Content-Range"] = `bytes ${start}-${end}/${total}`;
      headers["Content-Length"] = end - start + 1;
      res.writeHead(206, headers);
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      const stream = createReadStream(filePath, { start, end });
      stream.on("error", () => res.destroy());
      stream.pipe(res);
      return;
    }

    headers["Content-Length"] = total;
    res.writeHead(200, headers);
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = createReadStream(filePath);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  } catch {
    send(res, 404, "Not found");
  }
}

async function proxyTelegramMedia(req, res, { fileId, mime, downloadName, download }) {
  let info;
  try {
    info = await tgApi("getFile", { file_id: fileId });
  } catch (error) {
    console.error(`Telegram getFile failed: ${error.message}`);
    return send(res, 502, "Could not reach Telegram.");
  }
  if (!info?.file_path) return send(res, 404, "Not found");
  // A local Bot API server (--local) returns an absolute path instead of a URL.
  if (path.isAbsolute(info.file_path)) {
    return serveLocalFile(req, res, info.file_path, { download, contentType: mime, downloadName });
  }

  const headers = {};
  const range = String(req.headers.range || "").trim();
  if (/^bytes=\d*-\d*$/.test(range)) headers.Range = range;

  let upstream;
  try {
    upstream = await fetch(`${TG_FILE_API}/${info.file_path}`, { headers });
  } catch (error) {
    console.error(`Telegram file fetch failed: ${error.message}`);
    return send(res, 502, "Could not fetch the file.");
  }

  if (upstream.status === 416) {
    res.writeHead(416, {
      "Content-Range": upstream.headers.get("content-range") || "bytes */*",
      "Access-Control-Allow-Origin": CORS_ORIGIN,
    });
    res.end();
    return;
  }

  if (!upstream.ok && upstream.status !== 206) {
    return send(res, upstream.status === 404 ? 404 : 502, "Could not fetch the file.");
  }

  const outHeaders = {
    "Content-Type": upstream.headers.get("content-type") || mime || "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": CORS_ORIGIN,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=0, must-revalidate",
  };
  const length = upstream.headers.get("content-length");
  if (length) outHeaders["Content-Length"] = length;
  const contentRange = upstream.headers.get("content-range");
  if (contentRange) outHeaders["Content-Range"] = contentRange;
  if (download) outHeaders["Content-Disposition"] = contentDisposition(downloadName);

  res.writeHead(upstream.status, outHeaders);
  if (req.method === "HEAD" || !upstream.body) {
    res.end();
    return;
  }

  try {
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (error) {
    if (!res.destroyed) res.destroy(error);
  }
}

function renderSetupPage() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Anime Library bot setup</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;font-family:"Segoe UI",system-ui,sans-serif;color:#e8eefc;background:radial-gradient(800px 500px at 15% 0%,rgba(245,196,81,.16),transparent 60%),#050914}
.card{width:min(520px,100%);padding:32px;border:1px solid rgba(255,255,255,.09);border-radius:22px;background:linear-gradient(180deg,#0e1730,#09101f);box-shadow:0 24px 60px rgba(0,0,0,.4)}
.eyebrow{margin:0 0 8px;color:#f5c451;font-size:11px;font-weight:700;letter-spacing:.18em;text-transform:uppercase}
h1{margin:0 0 10px;font-size:28px}
p{color:#8fa0c0;line-height:1.6;font-size:14px}
a{display:inline-flex;margin-top:14px;padding:12px 18px;border-radius:12px;background:linear-gradient(145deg,#ffdf8a,#f5c451);color:#171002;font-weight:800;text-decoration:none}
code{color:#ffdf8a}
</style></head><body>
<div class="card">
<p class="eyebrow">Anime Library</p>
<h1>Bot setup needed</h1>
<p>Open the admin dashboard and add your Telegram bot token and owner ID. The values are stored on this bot server, never in the static website.</p>
<a href="/admin">Open admin dashboard</a>
<p style="margin-top:18px;font-size:12px">The admin key is printed in the bot console and stored in <code>data/admin-key.txt</code>.</p>
</div></body></html>`;
}

function renderWatchPage(show, episodeNumber, selectedQuality, variants) {
  const slug = encodeURIComponent(show.slug);
  const qualities = LIBRARY_QUALITIES.filter((quality) => variants[quality]);
  const quality = qualities.includes(selectedQuality) ? selectedQuality : qualities[0];
  if (!quality) return "";
  const streamPath = `/stream/${slug}/${episodeNumber}/${encodeURIComponent(quality)}`;
  const downloadPath = `/episode/${slug}/${episodeNumber}/${encodeURIComponent(quality)}`;
  const qualityLinks = qualities.map((item) =>
    `<a class="${item === quality ? "active" : ""}" href="/watch/${slug}/${episodeNumber}?quality=${encodeURIComponent(item)}"${item === quality ? ' aria-current="true"' : ""}>${esc(item)}</a>`
  ).join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(show.title)} — Episode ${episodeNumber} — Telegram Library</title>
<style>
*{box-sizing:border-box}
body{font-family:system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;background:#05070c;color:#f4f0e6}
a{color:#9ec1ff;text-decoration:none}
.back{font-size:.78rem;color:#9aa3b5}
h1{font-size:1.5rem;margin:1rem 0 .2rem}
.meta{color:#9aa3b5;font-size:.82rem;margin:0 0 1rem}
video{display:block;width:100%;max-height:70vh;border-radius:14px;border:1px solid #26324d;background:#000}
.qualities{display:flex;flex-wrap:wrap;gap:.4rem;margin:1rem 0}
.qualities a{padding:.35rem .75rem;border:1px solid #26324d;border-radius:999px;color:#cfe0ff;font-size:.76rem}
.qualities a.active{background:#4d8dff;border-color:#4d8dff;color:#05070c;font-weight:700}
.actions{display:flex;flex-wrap:wrap;gap:.6rem}
.actions a{padding:.55rem .9rem;border-radius:999px;border:1px solid #26324d;font-size:.8rem}
.actions a.primary{background:#4d8dff;border-color:#4d8dff;color:#05070c;font-weight:700}
.note{color:#7f889b;font-size:.72rem;line-height:1.5;margin-top:1.5rem}
</style>
</head><body>
<a class="back" href="/">← Telegram library</a>
<h1>${esc(show.title)}</h1>
<p class="meta">Episode ${episodeNumber} · ${esc(quality)}${show.year ? ` · ${esc(show.year)}` : ""}</p>
<video controls playsinline preload="metadata" src="${streamPath}"></video>
<div class="qualities" aria-label="Video quality">${qualityLinks}</div>
<div class="actions">
  <a class="primary" href="${downloadPath}" download>Download episode</a>
  <a href="/">All titles</a>
</div>
<p class="note">Only files owned by / permitted for distribution by the uploader. No copyrighted anime episodes. Streaming uses the Telegram Bot API; availability depends on Telegram's file limits.</p>
</body></html>`;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, PUBLIC_BASE_URL);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === "/admin" || pathname.startsWith("/admin/")) {
      return handleAdmin(req, res, pathname);
    }

    if (req.method === "GET" && pathname === "/health") return send(res, 200, "ok");

    if (req.method === "GET" && pathname === "/bot.json") {
      const uploadUrl = BOT_USERNAME ? `https://t.me/${encodeURIComponent(BOT_USERNAME)}` : "";
      return send(res, 200, JSON.stringify({ username: BOT_USERNAME, uploadUrl }), {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
    }

    if (req.method === "GET" && pathname === "/library.json") {
      const library = await readLibrary();
      return send(res, 200, JSON.stringify(libraryPublic(library)), {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
    }

    if (req.method === "GET" && pathname.startsWith("/watch/")) {
      const parts = pathname.split("/").filter(Boolean);
      const episodeNumber = Number(parts[2]);
      const library = await readLibrary();
      const show = parts.length === 3 && /^[a-z0-9-]{1,64}$/.test(parts[1]) ? library.shows[parts[1]] : null;
      const variants = show ? library.episodes?.[show.slug]?.[String(episodeNumber)] || {} : {};
      if (!show || !Number.isInteger(episodeNumber) || episodeNumber < 1 || !Object.keys(variants).length) {
        return send(res, 404, "Not found");
      }
      return send(res, 200, renderWatchPage(show, episodeNumber, url.searchParams.get("quality") || "", variants), {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
    }

    if (req.method === "GET" && pathname.startsWith("/poster/")) {
      const parts = pathname.split("/").filter(Boolean);
      const poster = parts.length === 2 && /^[a-z0-9-]{1,64}$/.test(parts[1]) ? (await readLibrary()).shows?.[parts[1]]?.poster : null;
      if (!poster?.fileId) return send(res, 404, "Not found");
      return proxyTelegramMedia(req, res, {
        fileId: poster.fileId,
        mime: poster.mime || "image/jpeg",
        download: false,
      });
    }

    if ((req.method === "GET" || req.method === "HEAD") && (pathname.startsWith("/stream/") || pathname.startsWith("/episode/"))) {
      const parts = pathname.split("/").filter(Boolean);
      const episodeNumber = Number(parts[2]);
      const quality = parts[3];
      if (
        parts.length !== 4 ||
        !/^[a-z0-9-]{1,64}$/.test(parts[1]) ||
        !Number.isInteger(episodeNumber) ||
        episodeNumber < 1 ||
        !LIBRARY_QUALITIES.includes(quality)
      ) {
        return send(res, 404, "Not found");
      }
      const library = await readLibrary();
      const entry = libraryMedia(library, parts[1], episodeNumber, quality);
      if (!entry) return send(res, 404, "Not found");
      const download = pathname.startsWith("/episode/");
      return proxyTelegramMedia(req, res, {
        fileId: entry.media.fileId,
        mime: entry.media.mime,
        downloadName: episodeDownloadName(entry.show, episodeNumber, quality, entry.media.fileName),
        download,
      });
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": CORS_ORIGIN,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, x-telegram-bot-api-secret-token",
      });
      res.end();
      return;
    }

    // SSE fallback for live refresh
    if (req.method === "GET" && pathname === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Origin": CORS_ORIGIN,
      });
      res.write("retry: 3000\n\n");
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    }

    // Telegram webhook
    if (req.method === "POST" && pathname === WEBHOOK_PATH) {
      if (WEBHOOK_SECRET) {
        const provided = req.headers["x-telegram-bot-api-secret-token"] || "";
        if (provided !== WEBHOOK_SECRET) return send(res, 401, "Unauthorized");
      }
      const body = await readBody(req);
      let update;
      try { update = JSON.parse(body.toString("utf8")); } catch { return send(res, 400, "Bad JSON"); }
      await handleUpdate(update);
      return send(res, 200, "ok");
    }

    // Friendly download URL: metadata lookup gives title-quality-audio filename.
    if (req.method === "GET" && pathname.startsWith("/download/")) {
      const id = pathname.slice("/download/".length);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return send(res, 404, "Not found");
      const list = await readMetadata();
      const record = list.find((item) => item.id === id);
      if (!record?.storedName) return send(res, 404, "Not found");
      const full = path.join(UPLOAD_DIR, record.storedName);
      if (path.dirname(full) !== UPLOAD_DIR) return send(res, 404, "Not found");
      return serveFile(res, full, {
        download: true,
        contentType: record.mime || "application/octet-stream",
        downloadName: friendlyDownloadName(record),
      });
    }

    // Public downloads only; no token; safe name; no directory traversal
    if (req.method === "GET" && pathname.startsWith("/files/")) {
      const name = pathname.slice("/files/".length);
      if (!name || name.includes("/") || name.includes("\\") || name.includes("..")) return send(res, 404, "Not found");
      const full = path.join(UPLOAD_DIR, name);
      if (path.dirname(full) !== UPLOAD_DIR) return send(res, 404, "Not found");
      return serveFile(res, full, { download: true });
    }

    // Generated public website
    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      if (SETUP_MODE) return sendHtml(res, 200, renderSetupPage());
      return serveFile(res, path.join(SITE_DIR, "index.html"), { contentType: "text/html; charset=utf-8" });
    }
    if (req.method === "GET" && pathname === "/data.json") {
      return serveFile(res, path.join(SITE_DIR, "data.json"), { contentType: "application/json; charset=utf-8" });
    }

    send(res, 404, "Not found");
  } catch (error) {
    send(res, 500, `Server error: ${error.message}`);
  }
});

server.on("upgrade", (req, socket) => {
  try {
    const url = new URL(req.url, PUBLIC_BASE_URL);
    if (url.pathname !== "/ws") { socket.destroy(); return; }
    const key = req.headers["sec-websocket-key"];
    if (!key) { socket.destroy(); return; }
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${wsAcceptKey(key)}\r\n\r\n`
    );
    wsClients.add(socket);
    socket.on("close", () => wsClients.delete(socket));
    socket.on("error", () => wsClients.delete(socket));
  } catch {
    socket.destroy();
  }
});

/* ---------------- Startup ---------------- */
async function setupCommands() {
  const commands = [
    { command: "start", description: "Welcome card and site buttons" },
    { command: "help", description: "Show all commands and upload help" },
    { command: "add", description: "Add a title: Title | genres | year | synopsis" },
    { command: "add_post", description: "Add a title (alias of /add)" },
    { command: "list", description: "List episode-library titles" },
    { command: "episodes", description: "List episodes and watch links for a title" },
    { command: "search", description: "Search the library and public downloads" },
    { command: "downloads", description: "Show latest public downloads" },
    { command: "stats", description: "Show library and download counts" },
    { command: "id", description: "Show your Telegram chat and user ID" },
    { command: "ping", description: "Telegram API latency and uptime" },
    { command: "categories", description: "List, browse or set genres" },
    { command: "schedule", description: "View or set the airing schedule" },
    { command: "edit", description: "Rename titles, years, synopsis or download groups" },
    { command: "edit_m", description: "Manage custom welcome buttons" },
    { command: "change_poster", description: "Set a custom poster photo for a title" },
    { command: "del", description: "Delete a title, episode or download (confirm)" },
    { command: "upload_settings", description: "Show upload options and auto-publish" },
    { command: "add_channel", description: "Register a Telegram channel for updates" },
    { command: "list_channels", description: "List registered channels" },
    { command: "remove_channel", description: "Remove a registered channel" },
    { command: "channel_publish", description: "Publish an episode to channels" },
    { command: "get_link_batch", description: "Export a batch of watch/download links" },
  ];

  // Show the menu only in the owner's private chat when possible. If Telegram
  // has never seen that chat, fall back to the default scope.
  try {
    await tgApi("setMyCommands", {
      commands,
      scope: { type: "chat", chat_id: OWNER_ID },
    });
    console.log("Bot command menu set for the owner chat.");
  } catch (error) {
    try {
      await tgApi("setMyCommands", { commands });
      console.log("Bot command menu set globally.");
    } catch (fallbackError) {
      console.error(`Could not set bot commands: ${fallbackError.message}`);
    }
  }
}

async function setupWebhook() {
  await tgApi("setWebhook", {
    url: WEBHOOK_URL,
    secret_token: WEBHOOK_SECRET || undefined,
    allowed_updates: ["message", "channel_post"],
    drop_pending_updates: false,
  });
}

async function polling() {
  // A leftover webhook blocks getUpdates with 409 Conflict. Clear it first so
  // switching a deployed bot to local polling just works.
  try {
    await tgApi("deleteWebhook", { drop_pending_updates: false });
    console.log("Polling mode: webhook cleared.");
  } catch (error) {
    console.error(`Could not clear webhook: ${error.message}`);
  }

  let offset = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      const updates = await tgApi("getUpdates", {
        timeout: 25,
        offset,
        allowed_updates: ["message", "channel_post"],
      });
      for (const update of updates) {
        offset = update.update_id + 1;
        await handleUpdate(update);
      }
    } catch (error) {
      console.error(`Polling error: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

async function start() {
  await ensureDirs();
  if (!SETUP_MODE) {
    if (BOT_MODE === "webhook" || BOT_MODE === "polling") {
      await loadBotIdentity();
      await setupCommands();
    }
  }
  await generateSite(await readMetadata(), await readLibrary());

  if (!SETUP_MODE && BOT_MODE === "webhook") await setupWebhook();

  server.listen(PORT, () => {
    console.log(`Listening on :${PORT}; public base ${PUBLIC_BASE_URL}`);
    if (SETUP_MODE) console.log(`Setup page: ${PUBLIC_BASE_URL}/admin`);
  });

  if (!SETUP_MODE && BOT_MODE === "polling") await polling();
}

start().catch((error) => {
  console.error(`Startup failed: ${error.message}`);
  process.exit(1);
});
