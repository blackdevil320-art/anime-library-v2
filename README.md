# Anime Library

A cinematic anime discovery and watchlist site built with plain HTML, CSS, and JavaScript. Navy-blue-and-black "dark library" design, powered by the [AniList GraphQL API](https://anilist.gitbook.io/anilist-apiv2-docs/). No build step, no backend, no accounts.

> Your next favorite is already on the shelf.

**Live:** <https://blackdevil320-art.github.io/anime-library-v2/>

## Features

- **Home** — auto-rotating trending hero plus shelves for trending, this season, all-time top rated, and upcoming titles.
- **Browse** — search and filter by genre, year, season, format, and status; sort options; URL-synced filters; "load more" pagination.
- **Detail pages** — banner, poster, synopsis, stats, tags, characters, official trailer, recommendations, related titles, and legal streaming links.
- **Watch page** — custom player for official YouTube trailers with play/pause, mute, seek, fullscreen, and a **quality selector** (Auto / 1080p / 720p / 480p / 360p). Your preference is saved.
- **My Shelf** — local watchlist with statuses (Watching, Planned, Completed, Dropped), episode progress steppers, filters, sorting, and stats. Stored in `localStorage`.
- **Search overlay** — live results with keyboard navigation (`/` to open, arrows, Enter, Esc).
- **Random anime** — "Surprise me" button in the header and on the home page.
- **Liquid-glass controls** — frosted icon buttons with specular highlights, hover sheen, and a click ripple.
- Responsive layout, skeleton loaders, error/retry states, reduced-motion support, and focus-visible styling.

## Run locally

The site uses ES modules and fetches from the AniList API, so it must be served over HTTP — opening `index.html` from the file system won't work.

Any static server works:

```bash
# Python
python -m http.server 4173

# or Node
npx serve -l 4173
```

Then open <http://localhost:4173>.

In VS Code, the **Live Server** extension also works.

## Deploy

The Anime Library site is fully static. The optional Telegram bot in `telegram-anime-bot/` is a **separate Node backend** and is not published with the static site. It accepts owner-only private uploads and publishes grouped quality/audio download options.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/blackdevil320-art/anime-library-v2)

See **[DEPLOY.md](DEPLOY.md)** for the full GitHub Pages + Render runbook, or deploy the static folder to:

- **GitHub Pages** — the included `.github/workflows/pages.yml` publishes only the static files.
- **Netlify** — drag and drop the folder, or connect the repo with no build command.
- **Cloudflare Pages / Vercel** — treat it as a static site with no build step.

## Data and legal notes

- All metadata, artwork, and trailer references come from the **AniList API**. AniList's API is free and keyless; the site batches requests and caches responses in `sessionStorage` for 10 minutes to respect the rate limit.
- Trailers are embedded from **YouTube** using the privacy-enhanced IFrame API. Quality is a *preference* — YouTube may override it based on connection, device, or region.
- **Anime Library does not host or stream full episodes.** "Where to watch" links point to licensed platforms (Crunchyroll, HIDIVE, Netflix, Bilibili, and others) provided by AniList.
- Artwork and trailers belong to their respective rights holders. This is a fan-made discovery project.

## Project structure

```
.
├── index.html            # Home
├── browse.html           # Catalog + filters
├── anime.html            # Detail page (?id=)
├── watch.html            # Trailer player + streams (?id=)
├── watchlist.html        # My Shelf
├── telegram-feed.html    # Downloads + quality/audio variants + Telegram upload link
├── DEPLOY.md             # GitHub Pages + Render/Heroku deployment runbook
├── telegram-anime-bot/   # Separate Node backend (not part of the static site)
├── css/
│   ├── tokens.css        # Colors, type, spacing, motion
│   ├── base.css          # Reset, typography, utilities
│   ├── components.css    # Header, cards, shelves, search, footer
│   └── pages.css         # Hero, browse, detail, watch, shelf layouts
├── js/
│   ├── api.js            # AniList client, batching, caching, rate limits
│   ├── shelf.js          # localStorage watchlist store
│   ├── ui.js             # Cards, shelves, formatting, toasts
│   ├── shell.js          # Header, footer, search overlay, random button
│   ├── player.js         # YouTube IFrame API + quality selector
│   ├── home.js
│   ├── browse.js
│   ├── detail.js
│   ├── watch.js
│   └── watchlist.js
└── assets/favicon.svg
```

## Notes

- Watchlist data lives only in your browser. Clearing site data removes it.
- AniList may not list streaming links for every title or region.
- The site currently loads the current season automatically (Winter / Spring / Summer / Fall).
