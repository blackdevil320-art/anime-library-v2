/**
 * Pure helpers for caption parsing, download grouping, and display labels.
 * No Telegram/network code here, so this module is safe to unit test.
 */

const QUALITY_ALIASES = new Map([
  ["2160", "2160p"], ["2160p", "2160p"], ["4k", "2160p"], ["uhd", "2160p"],
  ["1440", "1440p"], ["1440p", "1440p"], ["2k", "1440p"],
  ["1080", "1080p"], ["1080p", "1080p"], ["fhd", "1080p"], ["fullhd", "1080p"],
  ["720", "720p"], ["720p", "720p"], ["hd", "720p"],
  ["480", "480p"], ["480p", "480p"],
  ["360", "360p"], ["360p", "360p"],
  ["240", "240p"], ["240p", "240p"],
]);

const QUALITY_ONLY_RE = /^(?:2160p?|1440p?|1080p?|720p?|480p?|360p?|240p?|4k|2k|uhd|fhd|fullhd|hd)$/i;

const AUDIO_TOKEN_RE = /^(?:japanese|jpn|english|eng|hindi|tamil|telugu|spanish|french|german|portuguese|korean|chinese|multi[\s-]?audio|dual[\s-]?audio|original|dub|sub)$/i;

const AUDIO_TAIL_RE = /(?:\s*[-–—|]\s*|\s+)((?:japanese|english|hindi|tamil|telugu|spanish|french|german|portuguese|korean|chinese|jpn|eng)(?:\s*(?:dub|sub))?(?:\s*(?:\+|&|,|\/|and)\s*(?:japanese|english|hindi|tamil|telugu|spanish|french|german|portuguese|korean|chinese|jpn|eng)(?:\s*(?:dub|sub))?)*|multi[\s-]?audio|dual[\s-]?audio|dub|sub)\s*$/i;

const QUALITY_TAIL_RE = /\s*[\[(]?\s*(2160p?|1440p?|1080p?|720p?|480p?|360p?|240p?|4k|2k|uhd|fhd|full[\s-]?hd|hd)\s*[\])]?\s*$/i;

const QUALITY_RANK = {
  "2160p": 2160,
  "1440p": 1440,
  "1080p": 1080,
  "720p": 720,
  "480p": 480,
  "360p": 360,
  "240p": 240,
};

export function isQualityOnly(value) {
  return QUALITY_ONLY_RE.test(String(value || "").trim().replace(/[\s[\]]/g, ""));
}

export function normalizeQuality(value) {
  const key = String(value || "").toLowerCase().replace(/[\s[\]]/g, "");
  return QUALITY_ALIASES.get(key) || "";
}

export function isAudioOnly(value) {
  const compact = String(value || "").toLowerCase().replace(/[\s[\]]/g, "");
  const tokens = compact.split(/[+,&/]|and/).filter(Boolean);
  if (!tokens.length) return false;
  return tokens.every((token) => {
    let base = token;
    for (let index = 0; index < 3; index += 1) {
      const next = base.replace(/(?:audio|tracks?|version)$/g, "");
      if (next === base) break;
      base = next;
    }
    if (!base) return false;
    if (AUDIO_TOKEN_RE.test(base)) return true;
    return /^(?:japanese|english|hindi|tamil|telugu|spanish|french|german|portuguese|korean|chinese)(?:dub|sub)$/.test(base);
  });
}

export function normalizeAudio(value) {
  let text = String(value || "").trim().replace(/\s+/g, " ");
  if (!text) return "";
  text = text
    .replace(/\bmulti[\s-]?audio\b/gi, "Multi Audio")
    .replace(/\bdual[\s-]?audio\b/gi, "Dual Audio")
    .replace(/\bjpn\b/gi, "Japanese")
    .replace(/\beng\b/gi, "English");
  text = text.replace(/\b[a-z]/g, (char) => char.toUpperCase());
  return text.slice(0, 80);
}

export function titleFromFileName(name) {
  const base = String(name || "").replace(/^.*[\\/]/, "");
  const stem = base.slice(0, base.length - (/\.[A-Za-z0-9]{1,8}$/.exec(base)?.[0].length || 0));
  return stem.replace(/[._]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200) || "Untitled";
}

function extractMediaTags(raw) {
  const found = { quality: "", audio: "" };
  const text = String(raw || "").replace(/[\[(]([^\])]{1,40})[\])]/g, (match, inner) => {
    if (!found.quality && isQualityOnly(inner)) {
      found.quality = normalizeQuality(inner);
      return " ";
    }
    if (!found.audio && isAudioOnly(inner)) {
      found.audio = normalizeAudio(inner);
      return " ";
    }
    return match;
  });
  return { text: text.replace(/\s+/g, " ").trim(), ...found };
}

/**
 * Parse captions like:
 *   store Title
 *   store Title | 1080p | Japanese
 *   store Title | 720p | English Dub
 *   store Title 1080p
 *   store Title [1080p] [Multi Audio]
 *
 * The trigger word is removed before parsing. Quality/audio are labels only:
 * the bot does not transcode or mux tracks.
 */
export function parseStoreCaption(caption, { trigger = "store", fallbackName = "" } = {}) {
  let raw = String(caption || "").slice(String(trigger || "store").length).trim();
  raw = raw.replace(/^[-:|]\s*/, "");

  let quality = "";
  let audio = "";
  const titleParts = [];

  for (const part of raw.split("|").map((value) => value.trim()).filter(Boolean)) {
    const tagged = extractMediaTags(part);
    if (!quality && tagged.quality) quality = tagged.quality;
    if (!audio && tagged.audio) audio = tagged.audio;

    const text = tagged.text;
    if (!text) continue;
    if (!quality && isQualityOnly(text)) {
      quality = normalizeQuality(text);
      continue;
    }
    if (!audio && isAudioOnly(text)) {
      audio = normalizeAudio(text);
      continue;
    }
    titleParts.push(text);
  }

  let title = titleParts.join(" | ").trim();

  // Support "store Title 1080p Japanese" without pipes (either order).
  for (let pass = 0; pass < 2 && (!quality || !audio); pass += 1) {
    if (!quality) {
      const match = title.match(QUALITY_TAIL_RE);
      if (match) {
        quality = normalizeQuality(match[1]);
        title = title.slice(0, match.index).trim();
      }
    }

    if (!audio) {
      const match = title.match(AUDIO_TAIL_RE);
      if (match) {
        audio = normalizeAudio(match[1]);
        title = title.slice(0, match.index).trim();
      }
    }
  }

  title = title.replace(/\s*[-–—:|]\s*$/, "").trim().slice(0, 200);

  // Fall back to filename metadata: "Naruto 1080p.mkv" -> quality 1080p.
  if ((!title || !quality || !audio) && fallbackName) {
    const fromName = parseStoreCaption(`store ${titleFromFileName(fallbackName)}`, { trigger: "store" });
    if (!title) title = fromName.title;
    if (!quality) quality = fromName.quality;
    if (!audio) audio = fromName.audio;
  }

  if (!title) title = "Untitled";

  return { title, quality, audio };
}

export function qualityRank(value) {
  return QUALITY_RANK[String(value || "").toLowerCase()] || 0;
}

export function groupKeyOf(item) {
  const key = String(item?.groupKey || item?.animeName || item?.originalName || "untitled")
    .trim()
    .toLowerCase();
  return key.replace(/\s+/g, " ") || "untitled";
}

export function groupItems(list) {
  const groups = new Map();

  for (const item of Array.isArray(list) ? list : []) {
    const key = groupKeyOf(item);
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        title: item.animeName || item.originalName || "Untitled",
        variants: [],
        updatedAt: item.createdAt || "",
      });
    }
    const group = groups.get(key);
    group.variants.push(item);
    if (String(item.createdAt || "") > String(group.updatedAt || "")) {
      group.updatedAt = item.createdAt;
    }
  }

  const result = [...groups.values()];
  for (const group of result) {
    group.variants.sort((a, b) =>
      qualityRank(b.quality) - qualityRank(a.quality) ||
      String(a.audio || "").localeCompare(String(b.audio || "")) ||
      String(b.createdAt || "").localeCompare(String(a.createdAt || ""))
    );
    group.best = group.variants[0];
  }

  result.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  return result;
}

export function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (!Number.isFinite(value) || value <= 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let index = 0;
  let size = value;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size.toFixed(size >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

export const LIBRARY_QUALITIES = ["1080p", "720p", "480p"];

export function slugifyTitle(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

/**
 * Parse episode captions like "Naruto | 1 | 720p".
 * Returns null when the caption is not a valid episode upload.
 */
export function parseEpisodeCaption(caption) {
  const parts = String(caption || "").split("|").map((part) => part.trim());
  if (parts.length !== 3) return null;

  const [title, episodeText, qualityText] = parts;
  const episode = Number(episodeText);
  if (!title || !Number.isInteger(episode) || episode < 1 || episode > 5000) return null;

  const quality = normalizeQuality(qualityText);
  if (!LIBRARY_QUALITIES.includes(quality)) return null;

  const slug = slugifyTitle(title);
  if (!slug) return null;
  return { title, slug, episode, quality };
}

export function episodeDownloadName(show, episode, quality, originalName) {
  const title = String(show?.title || show?.slug || "episode")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "episode";
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(String(originalName || ""))?.[0] || ".mp4";
  return `${title} - Episode ${Number(episode) || 1} [${quality}]${ext}`;
}

export function friendlyDownloadName(record) {
  const title = String(record?.animeName || record?.originalName || "download")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "download";

  const bits = [title];
  if (record?.quality) bits.push(`[${record.quality}]`);
  if (record?.audio) bits.push(`[${record.audio}]`);

  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(String(record?.originalName || record?.storedName || ""))?.[0] || "";
  return `${bits.join(" ").slice(0, 160)}${ext}`;
}
