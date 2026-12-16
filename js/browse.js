import { browseAnime } from "./api.js";
import { initShell } from "./shell.js";
import {
  esc,
  initReveal,
  qs,
  renderCards,
  renderSkeletons,
  toast,
} from "./ui.js";

initShell();

const SORT_MAP = {
  popularity: "POPULARITY_DESC",
  trending: "TRENDING_DESC",
  score: "SCORE_DESC",
  newest: "START_DATE_DESC",
  title: "TITLE_ROMAJI",
  search: "SEARCH_MATCH",
};

const VALID_SORTS = new Set(Object.keys(SORT_MAP));
const currentYear = new Date().getFullYear();
const lockedFormat = document.body.dataset.format || "";
const pageFile = document.body.dataset.catalogPage || "browse.html";
const catalogLabel = document.body.dataset.catalogLabel || "Browse";
const defaultSort = document.body.dataset.defaultSort || "popularity";

const els = {
  form: qs("#filters"),
  q: qs("#filter-q"),
  genre: qs("#filter-genre"),
  year: qs("#filter-year"),
  season: qs("#filter-season"),
  format: qs("#filter-format"),
  status: qs("#filter-status"),
  sort: qs("#sort-select"),
  grid: qs("#browse-grid"),
  count: qs("#result-count"),
  chips: qs("#filter-chips"),
  loadMore: qs("#load-more"),
  reset: qs("#reset-filters"),
};

const params = new URLSearchParams(window.location.search);
const initialSort = params.get("sort");

const state = {
  q: (params.get("q") || "").trim(),
  genre: params.get("genre") || "",
  year: params.get("year") || "",
  season: params.get("season") || "",
  format: lockedFormat || params.get("format") || "",
  status: params.get("status") || "",
  sort: VALID_SORTS.has(initialSort)
    ? initialSort
    : params.get("q")
      ? "search"
      : defaultSort,
  page: 1,
  total: null,
  hasNext: false,
  loading: false,
  pending: false,
};

if (state.sort === "search" && !state.q) state.sort = defaultSort;
if (state.season && !state.year) state.year = String(currentYear);

function populateYears() {
  for (let year = currentYear + 1; year >= 1960; year -= 1) {
    const option = document.createElement("option");
    option.value = String(year);
    option.textContent = String(year);
    els.year.appendChild(option);
  }
}

function syncControls() {
  els.q.value = state.q;
  els.genre.value = state.genre;
  els.year.value = state.year;
  if (els.season) els.season.value = state.season;
  if (els.format) els.format.value = state.format;
  if (els.status) els.status.value = state.status;
  els.sort.value = state.sort;
}

function readControls() {
  state.q = els.q.value.trim();
  state.genre = els.genre.value;
  state.year = els.year.value;
  state.season = els.season ? els.season.value : "";
  state.format = els.format ? els.format.value : lockedFormat;
  state.status = els.status ? els.status.value : "";
  state.sort = els.sort.value;

  if (state.season && !state.year) {
    state.year = String(currentYear);
    els.year.value = state.year;
  }
  if (state.sort === "search" && !state.q) {
    state.sort = defaultSort;
    els.sort.value = defaultSort;
  }
}

function syncUrl() {
  const query = new URLSearchParams();
  if (state.q) query.set("q", state.q);
  if (state.genre) query.set("genre", state.genre);
  if (state.year) query.set("year", state.year);
  if (state.season) query.set("season", state.season);
  if (state.format && !lockedFormat) query.set("format", state.format);
  if (state.status) query.set("status", state.status);
  if (state.sort !== defaultSort && !(state.q && state.sort === "search")) {
    query.set("sort", state.sort);
  }

  const suffix = query.toString();
  const url = suffix ? `${pageFile}?${suffix}` : pageFile;
  window.history.replaceState(null, "", url);
  document.title = state.q
    ? `${catalogLabel}: “${state.q}” — Anime Library`
    : `${catalogLabel} — Anime Library`;
}

function renderChips() {
  const chips = [];
  const add = (key, label) => {
    chips.push(`
      <span class="filter-chip">${esc(label)}
        <button type="button" data-clear="${key}" aria-label="Remove ${esc(label)} filter">×</button>
      </span>`);
  };

  if (state.q) add("q", `Search: “${state.q}”`);
  if (state.genre) add("genre", `Genre: ${state.genre}`);
  if (state.year) add("year", `Year: ${state.year}`);
  if (state.season) add("season", `Season: ${state.season.charAt(0)}${state.season.slice(1).toLowerCase()}`);
  if (state.format && !lockedFormat) {
    add("format", `Format: ${els.format?.selectedOptions[0]?.textContent || state.format}`);
  }
  if (state.status) add("status", `Status: ${els.status?.selectedOptions[0]?.textContent || state.status}`);

  els.chips.innerHTML = chips.join("");
  els.chips.hidden = chips.length === 0;
}

function setCount(total) {
  if (total === null) {
    els.count.textContent = "Loading the catalog…";
    return;
  }
  const totalLabel = total >= 5000 ? "5,000+" : total.toLocaleString();
  els.count.innerHTML = `<strong>${totalLabel}</strong> ${
    total === 1 ? "title" : "titles"
  } found`;
}

function showEmpty() {
  els.grid.innerHTML = `
    <div class="empty-state" style="grid-column:1/-1">
      <h2>Nothing on this shelf</h2>
      <p>No titles match these filters. Try widening your search or clearing a few.</p>
      <button class="btn btn--gold" type="button" id="empty-reset">Clear filters</button>
    </div>
  `;
  qs("#empty-reset")?.addEventListener("click", resetFilters);
}

function showError(error) {
  els.grid.innerHTML = `
    <div class="empty-state" style="grid-column:1/-1">
      <h2>Couldn't load the catalog</h2>
      <p>${esc(error.message)}</p>
      <button class="btn btn--gold" type="button" id="browse-retry">Try again</button>
    </div>
  `;
  qs("#browse-retry")?.addEventListener("click", () => loadPage({ reset: true }));
}

async function loadPage({ reset = false } = {}) {
  if (state.loading) {
    if (reset) state.pending = true;
    return;
  }
  state.loading = true;

  if (reset) {
    state.page = 1;
    renderSkeletons(els.grid, 12);
    els.loadMore.hidden = true;
    setCount(null);
  } else {
    els.loadMore.disabled = true;
    els.loadMore.textContent = "Loading…";
  }

  try {
    const pageData = await browseAnime({
      page: state.page,
      perPage: 24,
      search: state.q,
      genre: state.genre,
      year: state.year,
      season: state.season,
      format: state.format,
      status: state.status,
      sort: SORT_MAP[state.sort] || "POPULARITY_DESC",
    });

    if (reset) els.grid.innerHTML = "";
    renderCards(els.grid, pageData.media, { append: !reset });

    state.total = pageData.pageInfo.total;
    state.hasNext = pageData.pageInfo.hasNextPage;
    setCount(state.total);
    els.loadMore.hidden = !state.hasNext;

    if (reset && pageData.media.length === 0) showEmpty();
    state.page += 1;
    initReveal(els.grid);
  } catch (error) {
    if (reset) {
      els.grid.innerHTML = "";
      els.count.textContent = "Something went wrong";
      showError(error);
    } else {
      toast(error.message, "error");
    }
  } finally {
    state.loading = false;
    els.loadMore.disabled = false;
    els.loadMore.textContent = "Load more";
    if (state.pending) {
      state.pending = false;
      loadPage({ reset: true });
    }
  }
}

function commit() {
  readControls();
  syncUrl();
  renderChips();
  loadPage({ reset: true });
}

function resetFilters() {
  state.q = "";
  state.genre = "";
  state.year = "";
  state.season = "";
  state.format = lockedFormat;
  state.status = "";
  state.sort = defaultSort;
  state.page = 1;
  syncControls();
  syncUrl();
  renderChips();
  loadPage({ reset: true });
}

let debounceTimer = 0;

els.q.addEventListener("input", () => {
  window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(commit, 450);
});

[els.genre, els.year, els.season, els.format, els.status, els.sort]
  .filter(Boolean)
  .forEach((select) => {
    select.addEventListener("change", commit);
  });

els.form.addEventListener("submit", (event) => event.preventDefault());
els.form.addEventListener("reset", (event) => {
  event.preventDefault();
  resetFilters();
});

els.loadMore.addEventListener("click", () => loadPage());

els.chips.addEventListener("click", (event) => {
  const button = event.target.closest("[data-clear]");
  if (!button) return;
  const key = button.dataset.clear;
  if (!(key in state)) return;
  state[key] = "";
  if (key === "q" && state.sort === "search") state.sort = defaultSort;
  syncControls();
  syncUrl();
  renderChips();
  loadPage({ reset: true });
});

populateYears();
syncControls();
syncUrl();
renderChips();
loadPage({ reset: true });
