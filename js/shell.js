import { searchAnime, getRandomAnimeId } from "./api.js";
import { initPress } from "./press.js";
import { getShelfCount } from "./shelf.js";
import {
  esc,
  titleOf,
  formatMeta,
  scoreOf,
  toast,
  wireImageFallbacks,
  qs,
  qsa,
} from "./ui.js";

const LOGO = `
  <svg class="brand__mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <path d="M4 6.5C7.5 5 12 5 16 7c4-2 8.5-2 12-.5v19c-3.5-1.5-8-1.5-12 .5-4-2-8.5-2-12-.5v-19Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
    <path d="M16 7v19" stroke="currentColor" stroke-width="1" opacity=".55"/>
    <path d="M13 12.4v7.2l6.2-3.6-6.2-3.6Z" fill="currentColor"/>
  </svg>
`;

const ICONS = {
  search: `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5" stroke-linecap="round"/></svg>`,
  shuffle: `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3h5v5M21 3l-7 7M8 21H3v-5M3 21l7-7M21 16v5h-5M14 14l7 7M3 8V3h5M10 10 3 3"/></svg>`,
  menu: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`,
  home: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1v-9.5Z"/></svg>`,
  browse: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.2"/><path d="m14.6 9.4-1.5 3.7-3.7 1.5 1.5-3.7 3.7-1.5Z"/></svg>`,
  series: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="13" rx="2.2"/><path d="M8 3.5 12 6l4-2.5M10.5 10.5v4.6l4-2.3-4-2.3Z"/></svg>`,
  movies: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M7 4.5v15M17 4.5v15M3 9h4M3 15h4M17 9h4M17 15h4"/></svg>`,
  collections: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3.5 8.5 4.2-8.5 4.3-8.5-4.3L12 3.5Z"/><path d="m4 12 8 4 8-4M4 16.2l8 4 8-4"/></svg>`,
  shelf: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h12v16.5l-6-3.8-6 3.8V4Z"/></svg>`,
  downloads: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v10.5m0 0 4-4m-4 4-4-4M5 20h14"/></svg>`,
  telegram: `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M20.7 4.3 18 19.5c-.2 1-.8 1.2-1.6.8l-4.4-3.2-2.1 2c-.2.2-.4.4-.9.4l.3-4.4 8.1-7.3c.4-.3-.1-.5-.5-.2L6.8 13.9 2.5 12.5c-.9-.3-.9-.9.2-1.3l16.6-6.4c.8-.3 1.5.1 1.4 1.5Z"/></svg>`,
};

let initialized = false;

function headerHTML() {
  return `
    <header class="site-header" id="site-header">
      <div class="container header__inner">
        <a class="brand" href="index.html" aria-label="Anime Library — home">
          ${LOGO}
          <span class="brand__word">ANIME <em>LIBRARY</em></span>
        </a>
        <nav class="nav" id="site-nav" aria-label="Main navigation">
          <a class="nav__link" href="index.html" data-nav="home">
            <span class="nav__icon">${ICONS.home}</span>Home
          </a>
          <a class="nav__link" href="series.html" data-nav="series">
            <span class="nav__icon">${ICONS.series}</span>Series
          </a>
          <a class="nav__link" href="movies.html" data-nav="movies">
            <span class="nav__icon">${ICONS.movies}</span>Movies
          </a>
          <a class="nav__link" href="collections.html" data-nav="collections">
            <span class="nav__icon">${ICONS.collections}</span>Collections
          </a>
          <a class="nav__link" href="watchlist.html" data-nav="shelf">
            <span class="nav__icon">${ICONS.shelf}</span>Shelf <span class="nav__badge" data-shelf-count hidden>0</span>
          </a>
        </nav>
        <div class="header__actions">
          <button class="icon-btn" type="button" data-random aria-label="Surprise me — random anime" title="Surprise me">
            ${ICONS.shuffle}
          </button>
          <button class="icon-btn" type="button" id="search-open" aria-label="Search anime" title="Search (press /)">
            ${ICONS.search}
          </button>
          <button class="menu-toggle" type="button" id="menu-toggle" aria-label="Open menu" aria-expanded="false">
            ${ICONS.menu}
          </button>
        </div>
      </div>
    </header>
  `;
}

function searchOverlayHTML() {
  return `
    <div class="search-overlay" id="search-overlay" hidden>
      <div class="search-overlay__backdrop" data-close-search></div>
      <div class="search-overlay__panel" role="dialog" aria-modal="true" aria-label="Search anime">
        <form class="search-bar" id="search-form" role="search">
          ${ICONS.search}
          <input
            id="search-input"
            type="search"
            placeholder="Search titles, genres, studios…"
            autocomplete="off"
            spellcheck="false"
            aria-label="Search anime"
          >
          <kbd>Esc</kbd>
        </form>
        <div class="search-results" id="search-results">
          <p class="search-empty">Start typing to search the library.</p>
        </div>
        <div class="search-footer">
          <span>Use <kbd>↑</kbd> <kbd>↓</kbd> then <kbd>Enter</kbd></span>
          <a href="browse.html" id="search-view-all" aria-label="View all results">Browse the shelves <span aria-hidden="true">→</span></a>
        </div>
      </div>
    </div>
  `;
}

function footerHTML() {
  return `
    <footer class="site-footer">
      <div class="container footer__inner">
        <div class="footer__brand">
          <a class="brand" href="index.html" aria-label="Anime Library — home">
            ${LOGO}
            <span class="brand__word">ANIME <em>LIBRARY</em></span>
          </a>
          <p>Your next favorite is already on the shelf. Discover new series, keep a watchlist, and find where to stream — legally.</p>
        </div>
        <div>
          <h2 class="footer__title">Explore</h2>
          <ul class="footer__links">
            <li><a href="index.html">Home</a></li>
            <li><a href="series.html">Anime series</a></li>
            <li><a href="movies.html">Anime movies</a></li>
            <li><a href="collections.html">Collections</a></li>
            <li><a href="watchlist.html">My Shelf</a></li>
            <li><a href="telegram-feed.html">Downloads</a></li>
            <li><button type="button" data-random>Surprise me</button></li>
          </ul>
        </div>
        <div>
          <h2 class="footer__title">About</h2>
          <ul class="footer__links">
            <li><a href="https://anilist.co" target="_blank" rel="noopener noreferrer">Data by AniList</a></li>
            <li>Trailers via YouTube</li>
            <li>Full episodes on licensed platforms</li>
          </ul>
        </div>
      </div>
      <div class="container footer__bottom">
        <span>© 2026 Anime Library — a fan-made discovery project.</span>
        <span>Artwork and trailers belong to their respective owners.</span>
      </div>
    </footer>
  `;
}

function bottomNavHTML() {
  return `
    <nav class="bottom-nav" aria-label="Quick navigation">
      <a class="bottom-nav__link" href="index.html" data-nav="home">
        <span class="bottom-nav__icon">${ICONS.home}</span>Home
      </a>
      <a class="bottom-nav__link" href="series.html" data-nav="series">
        <span class="bottom-nav__icon">${ICONS.series}</span>Series
      </a>
      <a class="bottom-nav__link" href="movies.html" data-nav="movies">
        <span class="bottom-nav__icon">${ICONS.movies}</span>Movies
      </a>
      <a class="bottom-nav__link" href="collections.html" data-nav="collections">
        <span class="bottom-nav__icon">${ICONS.collections}</span>Collections
      </a>
      <a class="bottom-nav__link" href="watchlist.html" data-nav="shelf">
        <span class="bottom-nav__icon">${ICONS.shelf}</span>Shelf
        <span class="bottom-nav__badge" data-shelf-count hidden>0</span>
      </a>
    </nav>
  `;
}

function telegramFabHTML() {
  return `
    <a class="telegram-fab" href="telegram-feed.html" aria-label="Open the Telegram download feed">
      <span class="telegram-fab__icon">${ICONS.telegram}</span>
      <span class="telegram-fab__label">Telegram</span>
    </a>
  `;
}

function updateShelfBadge() {
  const count = getShelfCount();
  qsa("[data-shelf-count]").forEach((badge) => {
    badge.textContent = String(count);
    badge.hidden = count === 0;
  });
}

function markActiveNav() {
  const page = document.body.dataset.page || "";
  qsa("[data-nav]").forEach((link) => {
    link.classList.toggle("is-active", link.dataset.nav === page);
  });
}

async function surpriseMe(button) {
  if (button.dataset.loading === "1") return;
  button.dataset.loading = "1";
  button.classList.add("is-loading");
  try {
    const id = await getRandomAnimeId();
    window.location.href = `anime.html?id=${id}`;
  } catch (error) {
    toast(error.message, "error");
    button.classList.remove("is-loading");
    delete button.dataset.loading;
  }
}

function initSearch() {
  const overlay = qs("#search-overlay");
  const panel = qs(".search-overlay__panel", overlay);
  const input = qs("#search-input");
  const resultsEl = qs("#search-results");
  const viewAll = qs("#search-view-all");
  const form = qs("#search-form");

  let results = [];
  let activeIndex = -1;
  let debounceTimer = 0;
  let searchToken = 0;
  let lastFocused = null;

  function setViewAll(term) {
    viewAll.href = term
      ? `browse.html?q=${encodeURIComponent(term)}`
      : "browse.html";
  }

  function open() {
    lastFocused = document.activeElement;
    overlay.hidden = false;
    document.body.style.overflow = "hidden";
    window.setTimeout(() => {
      input.focus();
      input.select();
    }, 30);
  }

  function close() {
    overlay.hidden = true;
    document.body.style.overflow = "";
    activeIndex = -1;
    if (lastFocused && typeof lastFocused.focus === "function") lastFocused.focus();
  }

  function setActive(nextIndex) {
    const items = qsa(".search-result", resultsEl);
    if (!items.length) return;
    activeIndex = (nextIndex + items.length) % items.length;
    items.forEach((item, index) => item.classList.toggle("is-active", index === activeIndex));
    items[activeIndex].scrollIntoView({ block: "nearest" });
  }

  function renderResults(list, term) {
    if (!list.length) {
      resultsEl.innerHTML = `<p class="search-empty">No results for “${esc(term)}”. Try a different title.</p>`;
      return;
    }
    resultsEl.innerHTML = list
      .map(
        (media) => `
        <a class="search-result" href="anime.html?id=${media.id}">
          ${
            media.coverImage?.large
              ? `<img class="search-result__poster" src="${esc(media.coverImage.large)}" alt="" loading="lazy" decoding="async">`
              : `<span class="search-result__poster"></span>`
          }
          <span class="search-result__body">
            <span class="search-result__title">${esc(titleOf(media))}</span>
            <span class="search-result__meta">${esc(formatMeta(media))}</span>
          </span>
          ${scoreOf(media) ? `<span class="search-result__score">★ ${scoreOf(media)}</span>` : ""}
        </a>`
      )
      .join("");
    wireImageFallbacks(resultsEl);
    activeIndex = -1;
  }

  async function runSearch(term, token) {
    resultsEl.innerHTML = `<p class="search-empty">Searching the shelves…</p>`;
    try {
      const list = await searchAnime(term, 8);
      if (token !== searchToken) return;
      results = list;
      renderResults(list, term);
    } catch (error) {
      if (token !== searchToken) return;
      results = [];
      resultsEl.innerHTML = `<p class="search-empty">${esc(error.message)}</p>`;
    }
  }

  input.addEventListener("input", () => {
    searchToken += 1;
    const term = input.value.trim();
    setViewAll(term);
    window.clearTimeout(debounceTimer);

    if (term.length < 2) {
      results = [];
      activeIndex = -1;
      resultsEl.innerHTML = `<p class="search-empty">Type at least two characters to search the library.</p>`;
      return;
    }

    const token = searchToken;
    debounceTimer = window.setTimeout(() => runSearch(term, token), 400);
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(activeIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(activeIndex - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (activeIndex >= 0 && results[activeIndex]) {
        window.location.href = `anime.html?id=${results[activeIndex].id}`;
        return;
      }
      const term = input.value.trim();
      if (term.length >= 2) {
        window.location.href = `browse.html?q=${encodeURIComponent(term)}`;
      }
    }
  });

  form.addEventListener("submit", (event) => event.preventDefault());

  qs("[data-close-search]", overlay).addEventListener("click", close);
  qs("#search-open").addEventListener("click", open);

  overlay.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const focusables = qsa(
      'a[href], button:not([disabled]), input, [tabindex]:not([tabindex="-1"])',
      panel
    ).filter((element) => element.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  document.addEventListener("keydown", (event) => {
    const tag = document.activeElement?.tagName?.toLowerCase();
    const typing = tag === "input" || tag === "textarea" || tag === "select" ||
      document.activeElement?.isContentEditable;

    if (event.key === "Escape") {
      if (!overlay.hidden) {
        event.preventDefault();
        close();
      }
      return;
    }

    if (event.key === "/" && overlay.hidden && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      open();
    }
  });

  return { open, close };
}

export function initShell() {
  if (initialized) return;
  initialized = true;

  const skipLink = qs(".skip-link");
  if (skipLink) skipLink.insertAdjacentHTML("afterend", headerHTML());
  else document.body.insertAdjacentHTML("afterbegin", headerHTML());
  document.body.insertAdjacentHTML("beforeend", searchOverlayHTML());
  document.body.insertAdjacentHTML("beforeend", footerHTML());
  document.body.insertAdjacentHTML("beforeend", bottomNavHTML());
  document.body.insertAdjacentHTML("beforeend", telegramFabHTML());

  markActiveNav();
  updateShelfBadge();
  window.addEventListener("shelf:change", updateShelfBadge);

  const header = qs("#site-header");
  const menuToggle = qs("#menu-toggle");

  const closeMenu = () => {
    header.classList.remove("nav-open");
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.setAttribute("aria-label", "Open menu");
  };

  menuToggle.addEventListener("click", () => {
    const open = header.classList.toggle("nav-open");
    menuToggle.setAttribute("aria-expanded", String(open));
    menuToggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
  });

  qsa(".nav__link", header).forEach((link) => link.addEventListener("click", closeMenu));

  document.addEventListener("click", (event) => {
    if (!header.classList.contains("nav-open")) return;
    if (header.contains(event.target)) return;
    closeMenu();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeMenu();
  });

  const onScroll = () => header.classList.toggle("is-scrolled", window.scrollY > 8);
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  initSearch();
  initPress();

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-random]");
    if (!button) return;
    event.preventDefault();
    surpriseMe(button);
  });
}
