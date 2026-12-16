import { getCollectionPreviews } from "./api.js";
import { initShell } from "./shell.js";
import { esc, initReveal, qs } from "./ui.js";

initShell();

const COLLECTIONS = [
  {
    title: "Shonen Rush",
    kicker: "Action",
    genre: "Action",
    format: "TV",
    sort: "TRENDING_DESC",
    blurb: "Big fights, louder openings, and heroes who never stay down.",
  },
  {
    title: "Isekai Escapes",
    kicker: "Fantasy",
    genre: "Fantasy",
    format: "TV",
    sort: "POPULARITY_DESC",
    blurb: "Other worlds, new rules, and one very confused protagonist.",
  },
  {
    title: "Romance That Hurts",
    kicker: "Romance",
    genre: "Romance",
    format: "TV",
    sort: "SCORE_DESC",
    blurb: "Slow burns, missed timing, and the good kind of heartache.",
  },
  {
    title: "Mind Games",
    kicker: "Psychological",
    genre: "Psychological",
    format: "TV",
    sort: "TRENDING_DESC",
    blurb: "Unreliable narrators and plans hidden three moves ahead.",
  },
  {
    title: "Cozy Slice of Life",
    kicker: "Slice of Life",
    genre: "Slice of Life",
    format: "TV",
    sort: "SCORE_DESC",
    blurb: "Low stakes, warm light, and nowhere urgent to be.",
  },
  {
    title: "Mecha & Sci-Fi",
    kicker: "Mecha",
    genre: "Mecha",
    format: "TV",
    sort: "POPULARITY_DESC",
    blurb: "Steel giants, orbital politics, and the cost of progress.",
  },
  {
    title: "Sports Underdogs",
    kicker: "Sports",
    genre: "Sports",
    format: "TV",
    sort: "TRENDING_DESC",
    blurb: "The benchwarmer, the buzzer beater, the team that shouldn't win.",
  },
  {
    title: "Movie Night",
    kicker: "Movies",
    genre: "",
    format: "MOVIE",
    sort: "SCORE_DESC",
    blurb: "One sitting, one story. Feature films for a clean night in.",
  },
];

const grid = qs("#collections-grid");
const empty = qs("#collections-empty");
const countEl = qs("#collection-count");
const searchInput = qs("#collection-search");

let cards = [];

function hrefOf(collection) {
  const params = new URLSearchParams();
  if (collection.genre) params.set("genre", collection.genre);
  const sortKey = {
    SCORE_DESC: "score",
    TRENDING_DESC: "trending",
    START_DATE_DESC: "newest",
  }[collection.sort];
  if (sortKey) params.set("sort", sortKey);
  const page = collection.format === "MOVIE" ? "movies.html" : "series.html";
  const query = params.toString();
  return query ? `${page}?${query}` : page;
}

function skeleton() {
  grid.innerHTML = Array.from({ length: 6 })
    .map(
      () => `
      <div class="collection-card is-loading" aria-hidden="true">
        <div class="skeleton collection-card__art"></div>
        <div class="collection-card__body">
          <div class="skeleton skeleton-line" style="width:64px"></div>
          <div class="skeleton skeleton-line" style="width:70%;height:1.1rem"></div>
          <div class="skeleton skeleton-line" style="width:94%"></div>
        </div>
      </div>`
    )
    .join("");
  countEl.textContent = "Loading collections…";
}

function renderEmpty() {
  empty.hidden = false;
  empty.innerHTML = `
    <div class="empty-state">
      <h2>No collection matches that</h2>
      <p>Try a mood like romance, mecha, or movie night.</p>
    </div>`;
  grid.innerHTML = "";
}

function render() {
  const term = String(searchInput?.value || "").trim().toLowerCase();
  const visible = cards.filter((collection) => {
    if (!term) return true;
    return `${collection.title} ${collection.kicker} ${collection.genre} ${collection.blurb}`
      .toLowerCase()
      .includes(term);
  });

  countEl.textContent = `${visible.length} collection${visible.length === 1 ? "" : "s"}`;

  if (!visible.length) {
    renderEmpty();
    return;
  }

  empty.hidden = true;
  grid.innerHTML = visible
    .map((collection, index) => {
      const covers = collection.covers.slice(0, 4);
      const count = "Curated shelf";
      return `
        <a class="collection-card tone-${(index % 6) + 1}" href="${esc(hrefOf(collection))}">
          <span class="collection-card__art">
            ${covers
              .map(
                (src) =>
                  `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">`
              )
              .join("")}
            <span class="collection-card__shade"></span>
            <span class="collection-card__count">${esc(count)}</span>
          </span>
          <span class="collection-card__body">
            <span class="collection-card__eyebrow">${esc(collection.kicker)}</span>
            <span class="collection-card__title">${esc(collection.title)}</span>
            <span class="collection-card__blurb">${esc(collection.blurb)}</span>
            <span class="collection-card__cta">Explore collection <span aria-hidden="true">→</span></span>
          </span>
        </a>`;
    })
    .join("");

  initReveal(grid);
}

async function load() {
  skeleton();
  try {
    cards = await getCollectionPreviews(COLLECTIONS);
    render();
  } catch (error) {
    countEl.textContent = "Collections unavailable";
    grid.innerHTML = "";
    empty.hidden = false;
    empty.innerHTML = `
      <div class="empty-state">
        <h2>Could not load the collections</h2>
        <p>${esc(error.message)}</p>
        <button class="btn btn--gold" type="button" id="collections-retry">Try again</button>
      </div>`;
    qs("#collections-retry")?.addEventListener("click", load);
  }
}

if (searchInput) {
  let timer = 0;
  searchInput.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(render, 160);
  });
}

load();
