const STORAGE_KEY = "anime-library:shelf:v1";

export const SHELF_STATUSES = [
  { value: "watching", label: "Watching" },
  { value: "planned", label: "Planned" },
  { value: "completed", label: "Completed" },
  { value: "dropped", label: "Dropped" },
];

const STATUS_VALUES = new Set(SHELF_STATUSES.map((status) => status.value));

function titleOf(media) {
  return (
    media.title?.english ||
    media.title?.romaji ||
    media.title?.native ||
    "Untitled anime"
  );
}

function normalize(media) {
  return {
    id: Number(media.id),
    title: titleOf(media),
    altTitle: media.title?.romaji || media.title?.native || "",
    cover: media.coverImage?.extraLarge || media.coverImage?.large || "",
    color: media.coverImage?.color || "#1a1815",
    format: media.format || "",
    episodes: media.episodes || null,
    score: media.averageScore || null,
    seasonYear: media.seasonYear || null,
    status: "planned",
    progress: 0,
    addedAt: Date.now(),
  };
}

export function getShelf() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function persist(shelf) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(shelf));
  } catch {
    /* private mode or storage full */
  }
  window.dispatchEvent(new CustomEvent("shelf:change", { detail: { shelf } }));
}

export function getShelfItems() {
  return Object.values(getShelf()).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
}

export function getShelfCount() {
  return getShelfItems().length;
}

export function getShelfItem(id) {
  return getShelf()[Number(id)] || null;
}

export function isOnShelf(id) {
  return Boolean(getShelf()[Number(id)]);
}

export function addToShelf(media, status = "planned") {
  const shelf = getShelf();
  const id = Number(media.id);
  const nextStatus = STATUS_VALUES.has(status) ? status : "planned";
  const existing = shelf[id];
  const item = existing
    ? { ...existing, status: nextStatus }
    : { ...normalize(media), status: nextStatus };

  shelf[id] = item;
  persist(shelf);
  return { added: !existing, item };
}

export function updateShelfItem(id, patch = {}) {
  const shelf = getShelf();
  const key = Number(id);
  const existing = shelf[key];
  if (!existing) return null;

  const next = { ...existing, ...patch };
  if (patch.status && !STATUS_VALUES.has(patch.status)) next.status = existing.status;
  if (patch.progress !== undefined) {
    const max = existing.episodes || Number.MAX_SAFE_INTEGER;
    next.progress = Math.max(0, Math.min(max, Number(patch.progress) || 0));
  }
  shelf[key] = next;
  persist(shelf);
  return next;
}

export function removeFromShelf(id) {
  const shelf = getShelf();
  const key = Number(id);
  if (!shelf[key]) return false;
  delete shelf[key];
  persist(shelf);
  return true;
}

export function toggleShelf(media) {
  const id = Number(media.id);
  if (isOnShelf(id)) {
    removeFromShelf(id);
    return { added: false };
  }
  return { ...addToShelf(media, "planned"), added: true };
}

export function clearShelf() {
  persist({});
}
