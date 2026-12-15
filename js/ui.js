import { isOnShelf, toggleShelf, SHELF_STATUSES } from "./shelf.js";

const mediaRegistry = new Map();

export function qs(selector, root = document) {
  return root.querySelector(selector);
}

export function qsa(selector, root = document) {
  return Array.from(root.querySelectorAll(selector));
}

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return char;
    }
  });
}

export function stripHtml(input) {
  if (!input) return "";
  const withBreaks = String(input)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n");
  const doc = new DOMParser().parseFromString(withBreaks, "text/html");
  return (doc.body.textContent || "")
    .replace(/\u00a0/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function titleOf(media) {
  return (
    media?.title?.english ||
    media?.title?.romaji ||
    media?.title?.native ||
    "Untitled anime"
  );
}

export function altTitleOf(media) {
  const main = titleOf(media);
  const candidates = [media?.title?.romaji, media?.title?.native].filter(Boolean);
  return candidates.find((title) => title !== main) || "";
}

export function coverOf(media) {
  return media?.coverImage?.extraLarge || media?.coverImage?.large || "";
}

/** AniList scores are 0-100; show them the way streaming sites do (8.7). */
export function scoreOf(media) {
  const score = Number(media?.averageScore);
  return Number.isFinite(score) && score > 0 ? (score / 10).toFixed(1) : "";
}

export function bannerOf(media) {
  return media?.bannerImage || coverOf(media);
}

export function formatLabel(format) {
  if (!format) return "Anime";
  const labels = {
    TV: "TV",
    TV_SHORT: "TV Short",
    MOVIE: "Movie",
    SPECIAL: "Special",
    OVA: "OVA",
    ONA: "ONA",
    MUSIC: "Music",
  };
  return labels[format] || format.replace(/_/g, " ");
}

export function statusLabel(status) {
  const labels = {
    RELEASING: "Airing",
    FINISHED: "Finished",
    NOT_YET_RELEASED: "Upcoming",
    CANCELLED: "Cancelled",
    HIATUS: "Hiatus",
  };
  return labels[status] || status || "Unknown";
}

export function seasonLabel(season) {
  const labels = { WINTER: "Winter", SPRING: "Spring", SUMMER: "Summer", FALL: "Fall" };
  return labels[season] || "";
}

export function shelfStatusLabel(value) {
  return SHELF_STATUSES.find((status) => status.value === value)?.label || value;
}

export function formatMeta(media) {
  const bits = [];
  if (media?.format) bits.push(formatLabel(media.format));
  if (media?.episodes) bits.push(`${media.episodes} eps`);
  else if (media?.status === "RELEASING") bits.push("Airing");
  if (media?.seasonYear) bits.push(media.seasonYear);
  return bits.join(" · ");
}

export function formatDate(date) {
  if (!date?.year) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!date.month || !date.day) return String(date.year);
  return `${months[date.month - 1]} ${date.day}, ${date.year}`;
}

export function timeUntil(seconds) {
  if (!seconds || seconds <= 0) return "";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function initials(name = "") {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");
}

export function rememberMedia(media) {
  if (media?.id) mediaRegistry.set(Number(media.id), media);
}

/* ============ Toasts ============ */
let toastStack = null;

export function toast(message, type = "success") {
  if (!toastStack) {
    toastStack = document.createElement("div");
    toastStack.className = "toast-stack";
    toastStack.setAttribute("aria-live", "polite");
    document.body.appendChild(toastStack);
  }
  const node = document.createElement("div");
  node.className = `toast toast--${type}`;
  node.textContent = message;
  toastStack.appendChild(node);
  window.setTimeout(() => {
    node.classList.add("is-leaving");
    window.setTimeout(() => node.remove(), 300);
  }, 3400);
}

/* ============ Cards ============ */
export function cardHTML(media, { rank = 0 } = {}) {
  const title = titleOf(media);
  const cover = coverOf(media);
  const score = scoreOf(media);
  const color = media?.coverImage?.color || "#1a1815";
  const onShelf = isOnShelf(media.id);

  return `
    <article class="card reveal" style="--card-color:${esc(color)}">
      <div class="card__poster">
        <a class="card__link" href="anime.html?id=${media.id}" aria-label="${esc(title)} — view details">
          ${cover ? `<img src="${esc(cover)}" alt="${esc(title)} cover" loading="lazy" decoding="async" width="230" height="345">` : ""}
          <span class="card__gradient"></span>
          ${score ? `<span class="card__score">★ ${score}</span>` : ""}
          ${rank ? `<span class="card__rank" aria-hidden="true">${rank}</span>` : ""}
          <span class="card__format">${esc(formatLabel(media.format))}</span>
          <span class="card__hover">
            <span class="card__hover-title">${esc(title)}</span>
            <span class="card__hover-cta">View details →</span>
          </span>
        </a>
        <button
          class="card__shelf${onShelf ? " is-on" : ""}"
          type="button"
          data-shelf-toggle="${media.id}"
          aria-pressed="${onShelf}"
          aria-label="${onShelf ? "Remove from" : "Add to"} My Shelf"
          title="${onShelf ? "On My Shelf" : "Add to My Shelf"}"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path d="M6 4.5h12a1 1 0 0 1 1 1V21l-7-4.2L5 21V5.5a1 1 0 0 1 1-1Z" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>
      <div class="card__info">
        <h3 class="card__title"><a href="anime.html?id=${media.id}">${esc(title)}</a></h3>
        <p class="card__meta">${esc(formatMeta(media))}</p>
      </div>
    </article>
  `;
}

export function wireImageFallbacks(root = document) {
  qsa("img", root).forEach((img) => {
    if (img.dataset.fallbackWired) return;
    img.dataset.fallbackWired = "1";
    img.addEventListener(
      "error",
      () => {
        img.classList.add("is-broken");
        img.removeAttribute("src");
      },
      { once: true }
    );
  });
}

export function syncShelfButtons(root = document) {
  qsa("[data-shelf-toggle]", root).forEach((button) => {
    const onShelf = isOnShelf(button.dataset.shelfToggle);
    button.classList.toggle("is-on", onShelf);
    button.setAttribute("aria-pressed", String(onShelf));
    button.setAttribute("aria-label", `${onShelf ? "Remove from" : "Add to"} My Shelf`);
    button.title = onShelf ? "On My Shelf" : "Add to My Shelf";
    if (button.hasAttribute("data-shelf-label")) {
      button.textContent = onShelf ? "✓ On My Shelf" : "+ My Shelf";
    }
  });
}

export function renderCards(container, items, { append = false, ranked = false } = {}) {
  if (!container) return [];
  const list = (items || []).filter(Boolean);
  list.forEach(rememberMedia);
  const html = list
    .map((media, index) => cardHTML(media, { rank: ranked ? index + 1 : 0 }))
    .join("");
  if (append) container.insertAdjacentHTML("beforeend", html);
  else container.innerHTML = html;
  wireImageFallbacks(container);
  syncShelfButtons(container);
  initReveal(container);
  return list;
}

export function renderSkeletons(container, count = 6) {
  if (!container) return;
  container.innerHTML = Array.from({ length: count })
    .map(
      () => `
      <div class="skeleton-card" aria-hidden="true">
        <div class="skeleton skeleton-card__poster"></div>
        <div class="skeleton skeleton-line"></div>
        <div class="skeleton skeleton-line skeleton-line--short"></div>
      </div>`
    )
    .join("");
}

/* ============ Shelves ============ */
export function buildShelf({
  title,
  eyebrow = "",
  items,
  viewAllHref,
  viewAllLabel = "View all",
  ranked = false,
  tabs = null,
}) {
  const tabList = Array.isArray(tabs) && tabs.length > 1 ? tabs : null;
  const initial = tabList ? tabList[0] : null;
  const shelfItems = initial ? initial.items : items;
  const shelfHref = (initial ? initial.viewAllHref : viewAllHref) || "";

  if (!shelfItems || !shelfItems.length) return null;

  const tabsHTML = tabList
    ? `
      <div class="shelf-tabs" role="tablist" aria-label="${esc(title)} views">
        ${tabList
          .map(
            (tab, index) => `
          <button
            class="shelf-tab${index === 0 ? " is-active" : ""}"
            type="button"
            role="tab"
            aria-selected="${index === 0}"
            data-shelf-tab="${index}"
          >${esc(tab.label)}</button>`
          )
          .join("")}
      </div>`
    : "";

  const section = document.createElement("section");
  section.className = "shelf-section";
  section.innerHTML = `
    <div class="shelf-head">
      <div>
        ${eyebrow ? `<p class="shelf-eyebrow">${esc(eyebrow)}</p>` : ""}
        <h2 class="shelf-title">${esc(title)}</h2>
      </div>
      ${shelfHref ? `<a class="shelf-view" href="${esc(shelfHref)}" aria-label="${esc(viewAllLabel)}: ${esc(title)}">${esc(viewAllLabel)} <span aria-hidden="true">→</span></a>` : ""}
    </div>
    ${tabsHTML}
    <div class="shelf-track-wrap">
      <button class="shelf-arrow shelf-arrow--prev" type="button" aria-label="Scroll left" hidden>‹</button>
      <div class="shelf-track" tabindex="0" aria-label="${esc(title)}"></div>
      <button class="shelf-arrow shelf-arrow--next" type="button" aria-label="Scroll right">›</button>
    </div>
  `;

  const track = section.querySelector(".shelf-track");
  const viewAll = section.querySelector(".shelf-view");
  renderCards(track, shelfItems, { ranked });

  const prev = section.querySelector(".shelf-arrow--prev");
  const next = section.querySelector(".shelf-arrow--next");

  const updateArrows = () => {
    const maxScroll = track.scrollWidth - track.clientWidth;
    prev.hidden = track.scrollLeft < 24;
    next.hidden = maxScroll < 24 || track.scrollLeft >= maxScroll - 24;
  };

  if (tabList) {
    const tabsEl = section.querySelector(".shelf-tabs");
    tabsEl.addEventListener("click", (event) => {
      const button = event.target.closest("[data-shelf-tab]");
      if (!button) return;
      const tab = tabList[Number(button.dataset.shelfTab)];
      if (!tab) return;

      qsa(".shelf-tab", tabsEl).forEach((tabButton) => {
        const active = tabButton === button;
        tabButton.classList.toggle("is-active", active);
        tabButton.setAttribute("aria-selected", String(active));
      });

      renderCards(track, tab.items, { ranked });
      if (viewAll && tab.viewAllHref) viewAll.href = tab.viewAllHref;
      track.scrollLeft = 0;
      requestAnimationFrame(updateArrows);
    });
  }

  prev.addEventListener("click", () => {
    track.scrollBy({ left: -Math.round(track.clientWidth * 0.8), behavior: "smooth" });
  });
  next.addEventListener("click", () => {
    track.scrollBy({ left: Math.round(track.clientWidth * 0.8), behavior: "smooth" });
  });
  track.addEventListener("scroll", updateArrows, { passive: true });
  window.addEventListener("resize", updateArrows);
  requestAnimationFrame(updateArrows);
  window.setTimeout(updateArrows, 400);

  return section;
}

/* ============ Reveal ============ */
const observer =
  "IntersectionObserver" in window
    ? new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              entry.target.classList.add("is-visible");
              observer.unobserve(entry.target);
            }
          });
        },
        { rootMargin: "0px 0px -40px 0px", threshold: 0.04 }
      )
    : null;

export function initReveal(root = document) {
  if (!observer) {
    qsa(".reveal", root).forEach((element) => element.classList.add("is-visible"));
    return;
  }
  qsa(".reveal:not(.is-visible)", root).forEach((element) => observer.observe(element));
}

/* ============ Shelf actions ============ */
document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-shelf-toggle]");
  if (!button) return;
  event.preventDefault();
  const media = mediaRegistry.get(Number(button.dataset.shelfToggle));
  if (!media) return;
  const { added } = toggleShelf(media);
  toast(
    added
      ? `Added “${titleOf(media)}” to My Shelf`
      : `Removed “${titleOf(media)}” from My Shelf`
  );
});

window.addEventListener("shelf:change", () => syncShelfButtons());
