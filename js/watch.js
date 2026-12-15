import { getAnime } from "./api.js";
import { initShell } from "./shell.js";
import { initTrailerPlayer, showPlayerFallback, QUALITY_OPTIONS } from "./player.js";
import { isOnShelf } from "./shelf.js";
import {
  coverOf,
  esc,
  formatLabel,
  formatMeta,
  qs,
  rememberMedia,
  scoreOf,
  seasonLabel,
  statusLabel,
  stripHtml,
  syncShelfButtons,
  timeUntil,
  titleOf,
} from "./ui.js";

initShell();

const root = qs("#watch-root");
const rawId = new URLSearchParams(window.location.search).get("id");
const animeId = rawId && /^\d+$/.test(rawId) ? Number(rawId) : null;

const ICONS = {
  play: `<svg data-icon-play viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.4v13.2L19 12 8 5.4Z"/></svg>`,
  pause: `<svg data-icon-pause viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" hidden><rect x="7" y="5" width="3.6" height="14" rx="1"/><rect x="13.4" y="5" width="3.6" height="14" rx="1"/></svg>`,
  volume: `<svg data-icon-volume viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 9.5h3.3L12 5.4v13.2L7.3 14.5H4v-5Z" stroke-linejoin="round"/><path d="M15.5 9.2a4.3 4.3 0 0 1 0 5.6" stroke-linecap="round"/></svg>`,
  muted: `<svg data-icon-muted viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true" hidden><path d="M4 9.5h3.3L12 5.4v13.2L7.3 14.5H4v-5Z" stroke-linejoin="round"/><path d="m15.5 9.5 5 5M20.5 9.5l-5 5" stroke-linecap="round"/></svg>`,
  gear: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="3.1"/><path d="M12 2.8v2.3M12 18.9v2.3M2.8 12h2.3M18.9 12h2.3M5.5 5.5l1.6 1.6M16.9 16.9l1.6 1.6M18.5 5.5l-1.6 1.6M7.1 16.9l-1.6 1.6" stroke-linecap="round"/></svg>`,
  fullscreen: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>`,
};

const qualityOptionsHTML = QUALITY_OPTIONS.map(
  (option) =>
    `<button class="quality-option" type="button" role="menuitemradio" aria-checked="false" data-quality="${option.value}">${option.label}</button>`
).join("");

function streamingLinksOf(media) {
  const seen = new Set();
  return (media.externalLinks || [])
    .filter((link) => link.type === "STREAMING")
    .filter((link) => {
      if (seen.has(link.site)) return false;
      seen.add(link.site);
      return true;
    });
}

function watchLinksHTML(links) {
  if (!links.length) {
    return `<p class="info-note">No official streams are listed for this title yet. Check AniList for regional availability.</p>`;
  }
  return links
    .map(
      (link) => `
      <a class="watch-link" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">
        <span class="watch-link__dot"></span>
        <span class="watch-link__name">${esc(link.site)}</span>
        <span class="watch-link__arrow" aria-hidden="true">↗</span>
      </a>`
    )
    .join("");
}

function episodesHTML(episodes) {
  if (!episodes.length) return "";
  return `
    <h2 style="margin:1.1rem 0 .35rem;font-size:.9rem">Episodes</h2>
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
  `;
}

function upNextHTML(recommendations, currentId) {
  const items = (recommendations || [])
    .map((node) => node.mediaRecommendation)
    .filter(Boolean)
    .filter((item, index, list) => item.id !== currentId && list.findIndex((other) => other.id === item.id) === index)
    .slice(0, 6);

  if (!items.length) return "";

  return items
    .map(
      (item) => `
      <a class="up-next" href="anime.html?id=${item.id}">
        <span class="up-next__poster">
          ${item.coverImage?.large ? `<img src="${esc(item.coverImage.large)}" alt="" loading="lazy" decoding="async">` : ""}
        </span>
        <span class="up-next__body">
          <span class="up-next__title">${esc(titleOf(item))}</span>
          <span class="up-next__meta">${esc(formatMeta(item))}</span>
        </span>
      </a>`
    )
    .join("");
}

function playerHTML(media, trailer, streamingLinks) {
  const cover = coverOf(media);
  const isYouTube = trailer?.site === "youtube" && Boolean(trailer?.id);
  const poster =
    (isYouTube && trailer.thumbnail) ||
    (isYouTube ? `https://img.youtube.com/vi/${trailer.id}/hqdefault.jpg` : cover);

  const fallback = isYouTube
    ? `<div class="player__fallback" id="player-fallback" hidden></div>`
    : `
      <div class="player__fallback" id="player-fallback">
        <h2>No trailer available</h2>
        <p>We couldn't find an official trailer for this title. Try the licensed platforms beside it.</p>
        ${
          streamingLinks.length
            ? `<a class="btn btn--gold" href="${esc(streamingLinks[0].url)}" target="_blank" rel="noopener noreferrer">Watch on ${esc(streamingLinks[0].site)} ↗</a>`
            : `<a class="btn btn--ghost" href="https://anilist.co/anime/${media.id}" target="_blank" rel="noopener noreferrer">View on AniList ↗</a>`
        }
      </div>`;

  return `
    <div class="player-shell">
      <div class="player-shell__glow" style="--cover:url('${esc(cover)}')"></div>
      <div class="player" id="player" tabindex="0" aria-label="${esc(titleOf(media))} trailer">
        ${isYouTube ? `<div id="yt-frame"></div>` : ""}
        <div class="player__poster${isYouTube ? "" : " is-hidden"}" id="player-poster" ${isYouTube ? 'role="button" tabindex="0" aria-label="Play trailer"' : 'aria-hidden="true"'}>
          <img src="${esc(poster)}" alt="">
          <span class="player__play" aria-hidden="true">▶</span>
          <span class="player__badge"><span class="chip chip--gold">Official trailer</span></span>
        </div>
        ${
          isYouTube
            ? `
          <div class="player__controls" id="player-controls">
            <button class="player__btn" type="button" data-player="toggle" aria-label="Play">${ICONS.play}${ICONS.pause}</button>
            <button class="player__btn" type="button" data-player="mute" aria-label="Mute">${ICONS.volume}${ICONS.muted}</button>
            <span class="player__time" data-time-current>0:00</span>
            <input class="player__seek" id="player-seek" type="range" min="0" max="1000" value="0" step="1" aria-label="Seek trailer">
            <span class="player__time" data-time-duration>0:00</span>
            <button class="player__quality-btn" type="button" id="quality-btn" aria-haspopup="true" aria-expanded="false" aria-controls="quality-menu">
              ${ICONS.gear}<span id="quality-label">Auto</span>
            </button>
            <button class="player__btn" type="button" data-player="fullscreen" aria-label="Fullscreen">${ICONS.fullscreen}</button>
          </div>
          <div class="quality-menu" id="quality-menu" role="menu" aria-label="Preferred video quality" hidden>
            <p class="quality-menu__title">Preferred quality</p>
            ${qualityOptionsHTML}
            <p class="quality-note">YouTube may adjust quality based on your connection.</p>
          </div>`
            : ""
        }
        ${fallback}
      </div>
    </div>
  `;
}

function metaChips(media) {
  const chips = [];
  const score = scoreOf(media);
  if (score) chips.push(`<span class="chip chip--gold">★ ${score}</span>`);
  chips.push(`<span class="chip">${esc(formatLabel(media.format))}</span>`);
  if (media.episodes) chips.push(`<span class="chip">${media.episodes} eps</span>`);
  if (media.seasonYear) chips.push(`<span class="chip">${media.seasonYear}</span>`);
  chips.push(`<span class="chip">${esc(statusLabel(media.status))}</span>`);
  if (media.nextAiringEpisode) {
    chips.push(
      `<span class="chip chip--live">Ep ${media.nextAiringEpisode.episode} · in ${esc(timeUntil(media.nextAiringEpisode.timeUntilAiring))}</span>`
    );
  }
  (media.genres || []).slice(0, 2).forEach((genre) => chips.push(`<span class="chip">${esc(genre)}</span>`));
  return chips.join("");
}

function showSkeleton() {
  root.innerHTML = `
    <div class="watch-grid" aria-hidden="true">
      <div class="watch-main">
        <div class="skeleton" style="aspect-ratio:16/9;border-radius:var(--radius-lg)"></div>
        <div class="skeleton skeleton-line" style="width:62%;margin-top:1.6rem"></div>
        <div class="skeleton skeleton-line" style="width:38%"></div>
        <div class="skeleton skeleton-line" style="width:82%"></div>
      </div>
      <div>
        <div class="skeleton" style="height:220px;border-radius:var(--radius-lg)"></div>
      </div>
    </div>
  `;
}

function showError(message) {
  root.innerHTML = `
    <div class="empty-state" style="margin-top:3rem">
      <h2>Couldn't open the player</h2>
      <p>${esc(message)}</p>
      <div style="display:flex;gap:.6rem;justify-content:center;flex-wrap:wrap">
        <a class="btn btn--gold" href="browse.html">Browse the shelves</a>
        <button class="btn btn--quiet" type="button" id="watch-retry">Try again</button>
      </div>
    </div>
  `;
  qs("#watch-retry")?.addEventListener("click", load);
}

function render(media) {
  const title = titleOf(media);
  document.title = `${title} — Watch — Anime Library`;

  const trailer = media.trailer;
  const isYouTube = trailer?.site === "youtube" && Boolean(trailer?.id);
  const streamingLinks = streamingLinksOf(media);
  const episodes = (media.streamingEpisodes || []).filter((episode) => episode.url);
  const description = stripHtml(media.description || "");
  const onShelf = isOnShelf(media.id);
  const upNext = upNextHTML(media.recommendations?.nodes, media.id);

  root.innerHTML = `
    <nav class="crumbs" aria-label="Breadcrumb">
      <a href="index.html">Home</a><span aria-hidden="true">/</span>
      <a href="browse.html">Browse</a><span aria-hidden="true">/</span>
      <a href="anime.html?id=${media.id}">${esc(title)}</a><span aria-hidden="true">/</span>
      <span>${trailer ? "Trailer" : "Streams"}</span>
    </nav>

    <div class="watch-grid">
      <div class="watch-main">
        ${playerHTML(media, trailer, streamingLinks)}

        <div class="watch-head">
          <p class="eyebrow">${isYouTube ? "Now playing · Official trailer" : "Find where to watch"}</p>
          <h1>${esc(title)}</h1>
          <div class="watch-meta">${metaChips(media)}</div>
          ${description ? `<p class="watch-synopsis">${esc(description)}</p>` : ""}
          <div class="watch-actions">
            <a class="btn btn--quiet" href="anime.html?id=${media.id}">Full details</a>
            <button class="btn btn--ghost${onShelf ? " is-on" : ""}" type="button" data-shelf-toggle="${media.id}" data-shelf-label aria-pressed="${onShelf}">
              ${onShelf ? "✓ On My Shelf" : "+ My Shelf"}
            </button>
          </div>
        </div>
      </div>

      <aside class="watch-side">
        <section class="side-card">
          <h2>Where to watch</h2>
          ${watchLinksHTML(streamingLinks)}
          ${episodesHTML(episodes)}
          <p class="info-note">Links open licensed platforms in a new tab. Anime Library does not host episodes.</p>
        </section>
        ${upNext ? `<section class="side-card"><h2>Up next</h2>${upNext}</section>` : ""}
      </aside>
    </div>
  `;

  rememberMedia(media);
  syncShelfButtons(root);

  if (isYouTube) {
    const playerRoot = qs("#player");
    initTrailerPlayer({ root: playerRoot, videoId: trailer.id }).catch(() => {
      showPlayerFallback({
        root: playerRoot,
        videoId: trailer.id,
        message: "The player could not be loaded. Check your connection or open the trailer on YouTube.",
      });
    });
  }
}

async function load() {
  if (!animeId) {
    showError("No anime was selected. Pick a title from the catalog first.");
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
