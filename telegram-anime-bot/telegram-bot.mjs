import http from "node:http";
import { readFile, writeFile, mkdir, stat, rename, rm } from "node:fs/promises";
import { createReadStream, readFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatBytes,
  friendlyDownloadName,
  groupItems,
  groupKeyOf,
  parseStoreCaption,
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

const WEBHOOK_PATH = "/telegram/webhook";
const PUBLIC_BASE_URL = stripTrailingSlash(
  process.env.PUBLIC_BASE_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    `http://localhost:${PORT}`
);
const WEBHOOK_URL = stripTrailingSlash(process.env.WEBHOOK_URL || `${PUBLIC_BASE_URL}${WEBHOOK_PATH}`);

const CORS_ORIGIN = process.env.CORS_ORIGIN || "*";
let BOT_USERNAME = String(process.env.BOT_USERNAME || "").replace(/^@/, "").trim();

const TG_API = `https://api.telegram.org/bot${TOKEN}`;
const TG_FILE_API = `https://api.telegram.org/file/bot${TOKEN}`;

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

function storeHelp() {
  return `Send a file with a caption starting "${STORE_CAPTION}".\n\n` +
    `Examples:\n` +
    `${STORE_CAPTION} Title\n` +
    `${STORE_CAPTION} Title | 1080p | Japanese\n` +
    `${STORE_CAPTION} Title | 720p | English Dub\n` +
    `${STORE_CAPTION} Title | 1080p | Multi Audio\n\n` +
    `Use the same title with different quality/audio tags to group them as download options.`;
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
}

async function generateSite(list) {
  await mkdir(SITE_DIR, { recursive: true });
  const groups = groupItems(list);
  const uploadUrl = BOT_USERNAME ? `https://t.me/${encodeURIComponent(BOT_USERNAME)}` : "";
  const uploadCallout = uploadUrl
    ? `<p class="upload"><a href="${esc(uploadUrl)}" target="_blank" rel="noopener">Upload via Telegram</a><span>Owner only · caption <code>${esc(STORE_CAPTION)} Title | 1080p | Japanese</code></span></p>`
    : "";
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
.lede{color:#9aa3b5;font-size:.9rem;line-height:1.5;margin:0 0 1.5rem}
.upload{display:flex;flex-wrap:wrap;align-items:center;gap:.6rem;margin:0 0 1.5rem}
.upload a{display:inline-flex;align-items:center;padding:.5rem .9rem;border-radius:999px;background:#4d8dff;color:#05070c;font-weight:700;font-size:.8rem}
.upload span{color:#9aa3b5;font-size:.78rem}
.upload code{color:#cfe0ff}
#list{list-style:none;margin:0;padding:0;display:grid;gap:1rem}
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
<h1>Public downloads</h1>
<p class="lede">Private-upload Telegram bot. Only files owned by / permitted for distribution by the uploader. No copyrighted anime episodes. One title can have several quality/audio variants.</p>
${uploadCallout}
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
    await generateSite(list);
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
    if (/^\/(?:start|help)\b/i.test(caption)) {
      await sendMessage(chatId, storeHelp());
      return;
    }
    if (!isStoreCaption(caption)) return; // trigger caption

    const file = extractFile(message);
    if (!file) {
      await sendMessage(chatId, storeHelp());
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

async function serveFile(res, filePath, { download, contentType, downloadName } = {}) {
  try {
    const s = await stat(filePath);
    if (!s.isFile()) return send(res, 404, "Not found");
    const rawName = String(downloadName || path.basename(filePath)).replace(/["\\\r\n]/g, "_");
    const asciiName = rawName.replace(/[^\x20-\x7E]/g, "_");
    let encodedName = asciiName;
    try {
      encodedName = encodeURIComponent(rawName)
        .replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    } catch {
      /* keep ASCII fallback for malformed Unicode */
    }
    res.writeHead(200, {
      "Content-Type": contentType || "application/octet-stream",
      "Content-Length": s.size,
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": CORS_ORIGIN,
      ...(download ? {
        "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`,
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
async function setupWebhook() {
  await tgApi("setWebhook", {
    url: WEBHOOK_URL,
    secret_token: WEBHOOK_SECRET || undefined,
    allowed_updates: ["message", "channel_post"],
    drop_pending_updates: false,
  });
}

async function polling() {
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
  }
  await generateSite(await readMetadata());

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
