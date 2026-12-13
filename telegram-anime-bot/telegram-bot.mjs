import http from "node:http";
import { readFile, writeFile, mkdir, stat, rename, rm } from "node:fs/promises";
import { createReadStream, readFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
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

/* ---------------- Config (secrets only from environment) ---------------- */
const TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const OWNER_ID = String(process.env.TELEGRAM_OWNER_ID || "");
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || "";
const BOT_MODE = (process.env.BOT_MODE || "webhook").toLowerCase();
const PORT = Number(process.env.PORT || 10000);
const STORE_CAPTION = (process.env.STORE_CAPTION || "store").toLowerCase();
const MAX_FILE_BYTES = Number(process.env.MAX_FILE_BYTES || 20 * 1024 * 1024);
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

const CORS_ORIGIN = process.env.CORS_ORIGIN || "*";
let BOT_USERNAME = String(process.env.BOT_USERNAME || "").replace(/^@/, "").trim();

const TELEGRAM_API_ROOT = stripTrailingSlash(
  process.env.TELEGRAM_API_ROOT || "https://api.telegram.org"
);
const TG_API = `${TELEGRAM_API_ROOT}/bot${TOKEN}`;
const TG_FILE_API = `${TELEGRAM_API_ROOT}/file/bot${TOKEN}`;

if (!TOKEN) {
  console.error("Missing TELEGRAM_BOT_TOKEN. Set it in the environment. Do not commit it.");
  process.exit(1);
}
if (!OWNER_ID) {
  console.error("Missing TELEGRAM_OWNER_ID. Set it in the environment. Do not commit it.");
  process.exit(1);
}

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
  return `Telegram uploader\n\n` +
    `Commands:\n` +
    `/start, /help - this help\n` +
    `/add Title | genres | year | synopsis - add a title\n` +
    `/add_post ... - alias of /add\n` +
    `/list - list titles\n` +
    `/episodes Title - episodes and watch links\n` +
    `/search query - search library + downloads\n` +
    `/downloads - latest public downloads\n` +
    `/stats - library and download counts\n` +
    `/id - show Telegram IDs\n\n` +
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
  // The bot token is used only server-side here; it is never sent to clients.
  const response = await fetch(`${TG_FILE_API}/${info.file_path}`);
  if (!response.ok) throw new Error(`Downloading from Telegram failed (${response.status}).`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_FILE_BYTES) throw new Error(`File too large (max ${MAX_FILE_BYTES} bytes).`);
  return { buffer, remotePath: info.file_path };
}

async function sendMessage(chatId, text) {
  return tgApi("sendMessage", { chat_id: chatId, text, disable_web_page_preview: true });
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
    `${show.title || ""} ${Array.isArray(show.genres) ? show.genres.join(" ") : ""} ${show.year || ""} ${show.slug || ""}`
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

  const normalized = normalizeSearch(term);
  const [library, list] = await Promise.all([readLibrary(), readMetadata()]);
  const shows = Object.values(library.shows || {});
  const showMatches = shows.filter((show) => searchableShow(show).includes(normalized)).slice(0, 6);
  const groups = groupItems(list)
    .filter((group) => normalizeSearch(`${group.title} ${group.key}`).includes(normalized))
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

  const normalized = normalizeSearch(term);
  const library = await readLibrary();
  const matches = Object.values(library.shows || {}).filter((show) => searchableShow(show).includes(normalized));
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
    return { show, replaced };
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
  const { buffer, remotePath } = await downloadTelegramFile(file.fileId);
  const declaredSize = Number(file.size || 0);
  if (declaredSize > MAX_FILE_BYTES || buffer.length > MAX_FILE_BYTES) {
    throw new Error(`File too large (max ${MAX_FILE_BYTES} bytes).`);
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
    if (!isOwner(message)) return; // private upload: owner only

    if (message.media_group_id) {
      bufferMediaGroup(message, chatId);
      return;
    }

    const caption = captionOf(message);
    if (/^\/(?:start|help)(?:@\w+)?\b/i.test(caption)) {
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
    if (!isStoreCaption(caption)) {
      // Episode uploads: "Title | 1 | 720p"
      const episode = parseEpisodeCaption(caption);
      if (episode) {
        await storeEpisode(chatId, message, episode);
        return;
      }
      // Only respond to unparseable messages that actually contain a file.
      if (message.video || message.document) {
        await sendMessage(
          chatId,
          `Caption format for the episode library:\nTitle | episode | quality\nExample: Naruto | 1 | 720p\n\nOr use "${STORE_CAPTION} Title | 1080p | Japanese" for a download.`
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
  res.writeHead(status, { "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": CORS_ORIGIN, ...headers });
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

async function proxyTelegramMedia(req, res, { fileId, mime, downloadName, download }) {
  let info;
  try {
    info = await tgApi("getFile", { file_id: fileId });
  } catch (error) {
    console.error(`Telegram getFile failed: ${error.message}`);
    return send(res, 502, "Could not reach Telegram.");
  }
  if (!info?.file_path) return send(res, 404, "Not found");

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
    { command: "start", description: "Start the bot" },
    { command: "help", description: "Show all commands and upload help" },
    { command: "add", description: "Add a title: Title | genres | year | synopsis" },
    { command: "add_post", description: "Add a title (alias of /add)" },
    { command: "list", description: "List episode-library titles" },
    { command: "episodes", description: "List episodes and watch links for a title" },
    { command: "search", description: "Search the library and public downloads" },
    { command: "downloads", description: "Show latest public downloads" },
    { command: "stats", description: "Show library and download counts" },
    { command: "id", description: "Show your Telegram chat and user ID" },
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
  if (BOT_MODE === "webhook" || BOT_MODE === "polling") {
    await loadBotIdentity();
    await setupCommands();
  }
  await generateSite(await readMetadata(), await readLibrary());

  if (BOT_MODE === "webhook") await setupWebhook();

  server.listen(PORT, () => {
    console.log(`Listening on :${PORT}; public base ${PUBLIC_BASE_URL}`);
  });

  if (BOT_MODE === "polling") await polling();
}

start().catch((error) => {
  console.error(`Startup failed: ${error.message}`);
  process.exit(1);
});
