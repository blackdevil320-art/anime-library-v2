import { browseAnime, getHome } from "./api.js";
import { initShell } from "./shell.js";
import { isOnShelf } from "./shelf.js";
import {
  buildShelf,
  coverOf,
  esc,
  formatLabel,
  initReveal,
  qs,
  qsa,
  rememberMedia,
  renderSkeletons as renderCardSkeletons,
  scoreOf,
  stripHtml,
  syncShelfButtons,
  titleOf,
  wireImageFallbacks,
} from "./ui.js";

initShell();

const heroEl = qs("#hero");
const shelvesEl = qs("#home-shelves");
let heroTimer = 0;
let heroIndex = 0;

function heroSkeleton() {
  heroEl.classList.add("hero--loading");
  heroEl.innerHTML = `
    <div class="container hero__content" aria-hidden="true">
      <div class="skeleton skeleton-line" style="width:140px"></div>
      <div class="skeleton skeleton-title"></div>
      <div class="skeleton skeleton-line" style="width:60%"></div>
      <div class="skeleton skeleton-line" style="width:82%"></div>
      <div class="skeleton skeleton-line" style="width:46%"></div>
    </div>
  `;
}

function shelvesSkeleton() {
  shelvesEl.innerHTML = Array.from({ length: 3 })
    .map(
      () => `
      <section class="shelf-section">
        <div class="shelf-head">
          <div style="width:100%">
            <div class="skeleton skeleton-line" style="width:90px"></div>
            <div class="skeleton skeleton-line" style="width:230px;height:1.5rem;margin-top:.6rem"></div>
          </div>
        </div>
        <div class="shelf-track" data-skeleton-track></div>
      </section>`
    )
    .join("");
  qsa("[data-skeleton-track]", shelvesEl).forEach((track) => renderCardSkeletons(track, 6));
}

function metaChips(media) {
  const chips = [];
  const score = scoreOf(media);
  if (score) chips.push(`<span class="chip chip--gold">★ ${score}</span>`);
  chips.push(`<span class="chip">${esc(formatLabel(media.format))}</span>`);
  if (media.seasonYear) chips.push(`<span class="chip">${media.seasonYear}</span>`);
  if (media.episodes) chips.push(`<span class="chip">${media.episodes} eps</span>`);
  else if (media.status === "RELEASING") chips.push(`<span class="chip chip--live">Airing</span>`);
  (media.genres || []).slice(0, 2).forEach((genre) => chips.push(`<span class="chip">${esc(genre)}</span>`));
  return chips.join("");
}

function renderHero(items) {
  if (!items.length) {
    heroEl.innerHTML = "";
    return;
  }

  items.forEach(rememberMedia);
  const slides = items
    .map((media, index) => {
      const title = titleOf(media);
      const synopsis = stripHtml(media.description || "");
      const excerpt = synopsis.length > 320 ? `${synopsis.slice(0, 320).trim()}…` : synopsis;
      const onShelf = isOnShelf(media.id);
      const heading = index === 0 ? "h1" : "h2";

      return `
        <article class="hero__slide${index === 0 ? " is-active" : ""}" data-slide="${index}" aria-hidden="${index !== 0}"${index === 0 ? "" : " inert"} style="--hero-img:url('${esc(coverOf(media))}')">
          <div class="hero__bg" style="--hero-img:url('${esc(media.bannerImage || coverOf(media))}')" role="img" aria-label="${esc(title)} artwork"></div>
          <div class="hero__scrim"></div>
          <div class="container hero__content">
            <p class="hero__eyebrow"><span class="hero__rank">#${index + 1}</span> Trending now</p>
            <${heading} class="hero__title">${esc(title)}</${heading}>
            <div class="hero__meta">${metaChips(media)}</div>
            ${excerpt ? `<p class="hero__synopsis">${esc(excerpt)}</p>` : ""}
            <div class="hero__actions">
              <a class="btn btn--gold" href="watch.html?id=${media.id}">▶ Watch trailer</a>
              <button class="btn btn--ghost${onShelf ? " is-on" : ""}" type="button" data-shelf-toggle="${media.id}" data-shelf-label aria-pressed="${onShelf}">
                ${onShelf ? "✓ On My Shelf" : "+ My Shelf"}
              </button>
              <a class="btn btn--quiet" href="anime.html?id=${media.id}" aria-label="View details for ${esc(titleOf(media))}">View details</a>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  const dots = items
    .map(
      (media, index) => `
      <button
        class="hero__dot${index === 0 ? " is-active" : ""}"
        type="button"
        role="tab"
        aria-selected="${index === 0}"
        aria-label="Featured: ${esc(titleOf(media))}"
        data-hero-dot="${index}"
      ></button>`
    )
    .join("");

  heroEl.innerHTML = `
    <div class="hero__slides">${slides}</div>
    <div class="hero__dots" role="tablist" aria-label="Featured titles">${dots}</div>
  `;

  wireImageFallbacks(heroEl);
  syncShelfButtons(heroEl);
  initHeroRotation();
}

function initHeroRotation() {
  const slides = qsa(".hero__slide", heroEl);
  const dots = qsa(".hero__dot", heroEl);
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const goTo = (index, userInitiated = false) => {
    heroIndex = (index + slides.length) % slides.length;
    slides.forEach((slide, slideIndex) => {
      const active = slideIndex === heroIndex;
      slide.classList.toggle("is-active", active);
      slide.setAttribute("aria-hidden", String(!active));
      slide.inert = !active;
    });
    dots.forEach((dot, dotIndex) => {
      const active = dotIndex === heroIndex;
      dot.classList.toggle("is-active", active);
      dot.setAttribute("aria-selected", String(active));
    });
    if (userInitiated) restart();
  };

  const stop = () => {
    if (heroTimer) window.clearInterval(heroTimer);
    heroTimer = 0;
  };

  const start = () => {
    if (reduceMotion || slides.length < 2) return;
    stop();
    heroTimer = window.setInterval(() => goTo(heroIndex + 1), 8000);
  };

  const restart = () => {
    stop();
    start();
  };

  dots.forEach((dot, index) => dot.addEventListener("click", () => goTo(index, true)));
  heroEl.addEventListener("pointerenter", stop);
  heroEl.addEventListener("pointerleave", start);
  heroEl.addEventListener("focusin", stop);
  heroEl.addEventListener("focusout", () => {
    if (!heroEl.contains(document.activeElement)) start();
  });

  start();
}

function renderShelves(data, latest = {}) {
  shelvesEl.innerHTML = "";
  const rows = [
    {
      title: "Trending Now",
      eyebrow: "Right now",
      ranked: true,
      tabs: [
        {
          label: "Overall",
          items: data.trending,
          viewAllHref: "browse.html?sort=trending",
        },
        {
          label: "This Season",
          items: data.seasonal,
          viewAllHref: `browse.html?season=${data.season}&year=${data.year}&sort=popularity`,
        },
        {
          label: "Top Rated",
          items: data.top,
          viewAllHref: "browse.html?sort=score",
        },
      ],
    },
    {
      title: "Latest Movies",
      eyebrow: "Fresh films",
      items: latest.movies || [],
      viewAllHref: "movies.html?sort=newest",
    },
    {
      title: "Latest Series",
      eyebrow: "New episodes",
      items: latest.series || [],
      viewAllHref: "series.html?sort=newest",
    },
    {
      title: "Coming Soon",
      eyebrow: "Upcoming",
      items: data.upcoming,
      viewAllHref: "browse.html?status=NOT_YET_RELEASED&sort=popularity",
    },
  ];

  rows.forEach((row) => {
    const section = buildShelf(row);
    if (section) shelvesEl.appendChild(section);
  });
}

async function load() {
  heroSkeleton();
  shelvesSkeleton();

  try {
    const [data, latestMovies, latestSeries] = await Promise.all([
      getHome(),
      browseAnime({ format: "MOVIE", sort: "START_DATE_DESC", perPage: 12 }).catch(() => null),
      browseAnime({ format: "TV", sort: "START_DATE_DESC", perPage: 12 }).catch(() => null),
    ]);
    heroEl.classList.remove("hero--loading");
    renderHero(data.trending.slice(0, 5));
    renderShelves(data, {
      movies: latestMovies?.media || [],
      series: latestSeries?.media || [],
    });
  } catch (error) {
    heroEl.classList.remove("hero--loading");
    heroEl.innerHTML = "";
    shelvesEl.innerHTML = `
      <div class="empty-state">
        <h2>The shelves are empty</h2>
        <p>${esc(error.message)}</p>
        <button class="btn btn--gold" type="button" id="home-retry">Try again</button>
      </div>
    `;
    qs("#home-retry")?.addEventListener("click", load);
  }
}

load();
