import { getAnime } from "./api.js";
import { initShell } from "./shell.js";
import {
  addToShelf,
  getShelfItem,
  removeFromShelf,
  SHELF_STATUSES,
} from "./shelf.js";
import {
  altTitleOf,
  bannerOf,
  buildShelf,
  coverOf,
  esc,
  formatDate,
  formatLabel,
  initials,
  qs,
  scoreOf,
  seasonLabel,
  shelfStatusLabel,
  statusLabel,
  stripHtml,
  timeUntil,
  titleOf,
  toast,
} from "./ui.js";

initShell();

const root = qs("#detail-root");
const rawId = new URLSearchParams(window.location.search).get("id");
const animeId = rawId && /^\d+$/.test(rawId) ? Number(rawId) : null;

const SOURCE_LABELS = {
  ORIGINAL: "Original",
  MANGA: "Manga",
  LIGHT_NOVEL: "Light novel",
  VISUAL_NOVEL: "Visual novel",
  VIDEO_GAME: "Video game",
  NOVEL: "Novel",
  DOUJINSHI: "Doujinshi",
  ANIME: "Anime",
  WEB_NOVEL: "Web novel",
  LIVE_ACTION: "Live action",
  GAME: "Game",
  COMIC: "Comic",
  MULTIMEDIA_PROJECT: "Multimedia project",
  PICTURE_BOOK: "Picture book",
  OTHER: "Other",
};

function showSkeleton() {
  root.innerHTML = `
    <div class="detail-hero" style="min-height:420px">
      <div class="container detail-hero__grid">
        <div class="skeleton" style="aspect-ratio:2/3;border-radius:var(--radius-lg)"></div>
        <div>
          <div class="skeleton skeleton-line" style="width:140px"></div>
          <div class="skeleton skeleton-title"></div>
          <div class="skeleton skeleton-line" style="width:50%"></div>
          <div class="skeleton skeleton-line" style="width:76%"></div>
          <div class="skeleton skeleton-line" style="width:38%"></div>
        </div>
      </div>
    </div>
  `;
}

function showError(message) {
  root.innerHTML = `
    <div class="container">
      <div class="empty-state" style="margin-top:3rem">
        <h2>Couldn't open this title</h2>
        <p>${esc(message)}</p>
        <div style="display:flex;gap:.6rem;justify-content:center;flex-wrap:wrap">
          <a class="btn btn--gold" href="browse.html">Browse the shelves</a>
          <button class="btn btn--quiet" type="button" id="detail-retry">Try again</button>
        </div>
      </div>
    </div>
  `;
  qs("#detail-retry")?.addEventListener("click", load);
}

function infoRow(label, value, { html = false } = {}) {
  if (!value) return "";
  return `
    <div class="info-row">
      <dt>${esc(label)}</dt>
      <dd>${html ? value : esc(value)}</dd>
    </div>
  `;
}

function render(media) {
  const title = titleOf(media);
  document.title = `${title} — Anime Library`;

  const altTitle = altTitleOf(media);
  const cover = coverOf(media);
  const banner = bannerOf(media);
  const description = stripHtml(media.description || "");
  const genres = media.genres || [];
  const studios = (media.studios?.nodes || []).map((studio) => studio.name);
  const shelfItem = getShelfItem(media.id);
  const nextEpisode = media.nextAiringEpisode;
  const ranking = (media.rankings || []).find((entry) => entry.type === "RATED" && entry.allTime);
  const tags = (media.tags || [])
    .filter((tag) => !tag.isGeneralSpoiler)
    .sort((a, b) => (b.rank || 0) - (a.rank || 0))
    .slice(0, 10);

  const streamingLinks = [];
  const seenSites = new Set();
  (media.externalLinks || [])
    .filter((link) => link.type === "STREAMING")
    .forEach((link) => {
      if (seenSites.has(link.site)) return;
      seenSites.add(link.site);
      streamingLinks.push(link);
    });

  const episodes = (media.streamingEpisodes || []).filter((episode) => episode.url);
  const trailer = media.trailer;
  const trailerThumb =
    trailer?.thumbnail ||
    (trailer?.site === "youtube" ? `https://img.youtube.com/vi/${trailer.id}/hqdefault.jpg` : cover);

  const metaChips = [];
  const score = scoreOf(media);
  if (score) metaChips.push(`<span class="chip chip--gold">★ ${score}</span>`);
  metaChips.push(`<span class="chip">${esc(formatLabel(media.format))}</span>`);
  if (media.episodes) metaChips.push(`<span class="chip">${media.episodes} eps</span>`);
  metaChips.push(`<span class="chip">${esc(statusLabel(media.status))}</span>`);
  if (media.seasonYear) {
    metaChips.push(`<span class="chip">${esc(seasonLabel(media.season))} ${media.seasonYear}</span>`);
  }
  if (nextEpisode) {
    metaChips.push(`<span class="chip chip--live">Ep ${nextEpisode.episode} · in ${esc(timeUntil(nextEpisode.timeUntilAiring))}</span>`);
  }
  genres.slice(0, 4).forEach((genre) => {
    metaChips.push(`<span class="chip"><a href="browse.html?genre=${encodeURIComponent(genre)}">${esc(genre)}</a></span>`);
  });

  const characters = (media.characters?.nodes || []).filter((character) => character.image?.large);

  const detailsRows = [
    infoRow("Japanese", media.title?.native),
    infoRow("Romaji", media.title?.romaji),
    infoRow("Synonyms", (media.synonyms || []).slice(0, 3).join(", ")),
    infoRow("Format", formatLabel(media.format)),
    infoRow("Episodes", media.episodes ? String(media.episodes) : media.status === "RELEASING" ? "Airing" : ""),
    infoRow("Duration", media.duration ? `${media.duration} min` : ""),
    infoRow("Status", statusLabel(media.status)),
    infoRow("Start date", formatDate(media.startDate)),
    infoRow("End date", formatDate(media.endDate)),
    infoRow("Season", media.season ? `${seasonLabel(media.season)} ${media.seasonYear || ""}`.trim() : ""),
    infoRow("Studio", studios.join(", ")),
    infoRow("Source", SOURCE_LABELS[media.source] || media.source),
    infoRow("Country", media.countryOfOrigin),
    infoRow("Score", scoreOf(media) ? `★ ${scoreOf(media)} / 10` : ""),
    infoRow("Mean score", media.meanScore ? `${media.meanScore} / 100` : ""),
    infoRow("Popularity", media.popularity ? media.popularity.toLocaleString() : ""),
    infoRow("Favourites", media.favourites ? media.favourites.toLocaleString() : ""),
    infoRow("Ranking", ranking?.rank ? `#${ranking.rank} highest rated` : ""),
    infoRow("Next episode", nextEpisode ? `Ep ${nextEpisode.episode} · in ${timeUntil(nextEpisode.timeUntilAiring)}` : ""),
  ]
    .filter(Boolean)
    .join("");

  const streamingHTML = streamingLinks.length
    ? streamingLinks
        .map(
          (link) => `
        <a class="watch-link" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">
          <span class="watch-link__dot"></span>
          <span class="watch-link__name">${esc(link.site)}</span>
          <span class="watch-link__arrow" aria-hidden="true">↗</span>
        </a>`
        )
        .join("")
    : `<p class="info-note">No official streams listed for this title yet. Check AniList for regional availability.</p>`;

  const episodesHTML = episodes.length
    ? `
      <h2 style="margin:1.1rem 0 .4rem;font-size:.9rem">Episodes</h2>
      ${episodes
        .slice(0, 6)
        .map(
          (episode) => `
        <a class="episode-link" href="${esc(episode.url)}" target="_blank" rel="noopener noreferrer">
          <span class="episode-link__num">EP</span>
          <span class="episode-link__title">${esc(episode.title || "Episode")}</span>
        </a>`
        )
        .join("")}
    `
    : "";

  const trailerSection = trailer?.id
    ? `
      <section class="detail-section">
        <h2>Official trailer</h2>
        <a class="trailer-card" href="watch.html?id=${media.id}" aria-label="Watch the official trailer for ${esc(title)}">
          <img src="${esc(trailerThumb)}" alt="" loading="lazy" decoding="async">
          <span class="trailer-card__play"><span class="play-circle" aria-hidden="true">▶</span></span>
        </a>
      </section>
    `
    : "";

  const charactersSection = characters.length
    ? `
      <section class="detail-section">
        <h2>Characters</h2>
        <div class="characters">
          ${characters
            .map(
              (character) => `
            <div class="character">
              <div class="character__img">
                <img src="${esc(character.image.large)}" alt="${esc(character.name?.full || "Character")}" loading="lazy" decoding="async">
              </div>
              <span class="character__name">${esc(character.name?.full || "")}</span>
            </div>`
            )
            .join("")}
        </div>
      </section>
    `
    : "";

  const shelfOptions = SHELF_STATUSES.map(
    (status) =>
      `<option value="${status.value}"${shelfItem?.status === status.value ? " selected" : ""}>${status.label}</option>`
  ).join("");

  root.innerHTML = `
    <nav class="crumbs container" aria-label="Breadcrumb">
      <a href="index.html">Home</a><span aria-hidden="true">/</span>
      <a href="browse.html">Browse</a><span aria-hidden="true">/</span>
      <span>${esc(title)}</span>
    </nav>

    <section class="detail-hero">
      <div class="detail-hero__bg" style="--img:url('${esc(banner)}')"></div>
      <div class="detail-hero__scrim"></div>
      <div class="container detail-hero__grid">
        <div class="detail-poster" style="background:${esc(media.coverImage?.color || "#1a1815")}">
          ${cover ? `<img src="${esc(cover)}" alt="${esc(title)} cover" width="250" height="375">` : ""}
        </div>
        <div class="detail-hero__info">
          <p class="eyebrow">${esc(statusLabel(media.status))}${media.seasonYear ? ` · ${media.seasonYear}` : ""}</p>
          <h1 class="detail-title">${esc(title)}</h1>
          ${altTitle ? `<p class="detail-sub">${esc(altTitle)}</p>` : ""}
          <div class="detail-meta">${metaChips.join("")}</div>
          <div class="detail-actions">
            <a class="btn btn--gold" href="watch.html?id=${media.id}">▶ ${trailer ? "Watch trailer" : "Trailer & streams"}</a>
            <label class="sr-only" for="shelf-status">My Shelf status</label>
            <select class="select" id="shelf-status" aria-label="My Shelf status">
              <option value="">+ Add to My Shelf</option>
              ${shelfOptions}
            </select>
            <a class="btn btn--quiet" href="#where-to-watch">Where to watch</a>
          </div>
        </div>
      </div>
    </section>

    <div class="container detail-body">
      <div class="detail-main">
        <section class="detail-section">
          <h2>Synopsis</h2>
          <p class="synopsis">${esc(description || "No synopsis is available for this title yet.")}</p>
        </section>
        ${trailerSection}
        ${charactersSection}
      </div>

      <aside class="detail-side">
        <div class="info-card">
          <h2>Details</h2>
          <dl>${detailsRows}</dl>
          ${
            tags.length
              ? `<div class="detail-meta" style="margin-top:1rem">${tags
                  .map((tag) => `<span class="chip">${esc(tag.name)}</span>`)
                  .join("")}</div>`
              : ""
          }
        </div>

        <div class="info-card" id="where-to-watch">
          <h2>Where to watch</h2>
          ${streamingHTML}
          ${episodesHTML}
          <p class="info-note">Anime Library does not host video. These links open licensed platforms in a new tab.</p>
          <a class="btn btn--ghost btn--sm" style="margin-top:.8rem" href="watch.html?id=${media.id}">Trailer &amp; streams →</a>
        </div>
      </aside>
    </div>

    <div class="container" id="detail-recs"></div>
    <div class="container" id="detail-related"></div>
  `;

  const select = qs("#shelf-status");
  select.addEventListener("change", () => {
    if (!select.value) {
      removeFromShelf(media.id);
      toast("Removed from My Shelf");
      return;
    }
    const existing = getShelfItem(media.id);
    addToShelf(media, select.value);
    toast(
      existing
        ? `Moved to ${shelfStatusLabel(select.value)}`
        : `Added to My Shelf — ${shelfStatusLabel(select.value)}`
    );
  });

  const recommendations = (media.recommendations?.nodes || [])
    .map((node) => node.mediaRecommendation)
    .filter(Boolean)
    .filter((item, index, list) => item.id !== media.id && list.findIndex((other) => other.id === item.id) === index)
    .slice(0, 12);

  if (recommendations.length) {
    const recSection = buildShelf({
      title: "More like this",
      eyebrow: "Recommendations",
      items: recommendations,
    });
    if (recSection) qs("#detail-recs").appendChild(recSection);
  }

  const related = (media.relations?.edges || [])
    .map((edge) => edge.node)
    .filter((node) => node && node.type === "ANIME" && node.id !== media.id)
    .filter((item, index, list) => list.findIndex((other) => other.id === item.id) === index)
    .slice(0, 12);

  if (related.length) {
    const relatedSection = buildShelf({
      title: "Related titles",
      eyebrow: "Same universe",
      items: related,
    });
    if (relatedSection) qs("#detail-related").appendChild(relatedSection);
  }
}

async function load() {
  if (!animeId) {
    showError("No anime was selected. Pick a title from the catalog to see its details.");
    return;
  }

  showSkeleton();
  try {
    const media = await getAnime(animeId);
    if (!media) throw new Error("This title could not be found.");
    render(media);
  } catch (error) {
    showError(error.message);
  }
}

load();
