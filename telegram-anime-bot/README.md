# telegram-anime-bot

Separate backend bot (not part of the static Anime Library site). See [`../DEPLOY.md`](../DEPLOY.md) for the full GitHub Pages + Render runbook.

- **Private upload**: only `TELEGRAM_OWNER_ID` can upload, in a private chat with your bot.
- **Public download**: generated `site/index.html` + `/download/<id>` links are publicly downloadable.
- **Episode library**: owner-created titles (`/add`) with Telegram-hosted episode videos; the bot streams them through `/stream/...` using Telegram file IDs. Only file IDs and metadata are stored locally.
- **Owned/permitted files only**: you must only upload files you own or have permission to distribute. **Do not upload copyrighted anime episodes or anything else you can't publicly share.**
- **No token leakage**: `TELEGRAM_BOT_TOKEN` is read from env or `data/settings.json`, used only server-side, never sent back to the browser, never logged, never put in frontend code. The local **`/admin` dashboard** saves it on the bot server.
- **Admin dashboard**: open `/admin`, sign in with the key from the console or `data/admin-key.txt`, and save the bot token, owner ID, API ID/hash, and CORS origin. Saving restarts the bot with a new `settings.json`; the public URL stays the same while the tunnel runs.
- **No Anime Library changes**: keep the static site separate; this bot does not scrape/host episodes.

## 1. Create your Telegram bot

1. Message `@BotFather` → `/newbot` → copy token. **Do not commit/paste it.**
2. Find your numeric owner id (e.g. `getUpdates`, `@userinfobot`, or `getMe` + `getUpdates`).
3. Set env vars.

## 2. Local run

Requires **Node.js 18+**. No npm packages needed. The bot loads `.env` automatically for local runs; platform env vars take priority.

```bash
cd telegram-anime-bot
cp .env.example .env        # fill in env; do NOT commit .env
# or export vars in your shell

npm install
npm start
```

Required env:

```
TELEGRAM_BOT_TOKEN=your-bot-token
TELEGRAM_OWNER_ID=your-numeric-owner-id
TELEGRAM_WEBHOOK_SECRET=long-random-string   # recommended
```

Optional: `CORS_ORIGIN=https://your-name.github.io` to restrict the feed page's cross-origin access (default `*`). `BOT_USERNAME=YourBot` is a fallback for the **Upload via Telegram** button if `getMe` is unavailable; normally it is discovered automatically.

Webhook URL (public HTTPS required by Telegram):

```
PUBLIC_BASE_URL=https://your-public-host
WEBHOOK_URL=https://your-public-host/telegram/webhook
BOT_MODE=webhook
```

For local testing without public HTTPS, use **long polling** (no webhook secret needed):

```
BOT_MODE=polling
npm start
```

### Run on this PC with a public link (polling + Cloudflare tunnel)

You do not need a paid host to try the full site. The bot can run here and a
Cloudflare quick tunnel gives it a temporary HTTPS URL:

1. In Telegram, open `@BotFather` → `/revoke` → choose the bot → copy the **new** token. (Do this if a token was ever pasted into a chat.)
2. Add the token in the **admin dashboard** (recommended), not in code:
   - Start the launcher (step 4), open the printed **Admin** URL (`/admin`), and sign in with the key printed in the console or stored in `data/admin-key.txt`.
   - Paste the bot token and owner ID, then **Save settings**. The bot restarts automatically on the same tunnel URL.
   - API ID/hash are optional and reserved for future MTProto/userbot uploads; the current bot uses the Bot API.
   - Prefer `.env` instead? Paste the token after `TELEGRAM_BOT_TOKEN=` and keep `BOT_MODE=polling`. A value saved in the dashboard wins over `.env`.
3. Download cloudflared once:

   ```powershell
   New-Item -ItemType Directory -Force .tools | Out-Null
   curl.exe -L -o .tools\cloudflared.exe https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
   ```

4. Start everything by double-clicking `start-local.cmd`, or from PowerShell:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\start-local.ps1
   ```

5. The script prints a **Bot URL**, **(Admin)** URL, and a **Live feed** link. Open the feed link once; the page saves the bot URL in `localStorage`.
6. Keep the window open. `Ctrl+C` stops the bot and the tunnel.

First run without a token: the bot starts in **setup mode**, serves the setup page at `/`, and waits for `/admin`. After you save the settings, the launcher restarts the bot automatically without changing the tunnel URL.

Notes:

- The quick-tunnel URL changes every restart. Rerun the script and open the new feed link.
- Polling clears any leftover Telegram webhook automatically, so switching from Render to local does not hit `409 Conflict`.
- `/health`, `/data.json`, `/library.json`, `/bot.json`, `/watch/...`, `/stream/...`, `/download/...`, and `/admin` all work through the tunnel.
- Close the window (or press `Ctrl+C`) when done. The bot does not run while the PC is off or asleep.
- Uploads still use Telegram; the website only reads the bot's public endpoints.

## 3. Use

Private-message your bot from the owner account. There are two upload flows.

### A. Episode library (Telegram-hosted videos)

Create a catalog title:

```text
/add Naruto | Action, Adventure | 2002 | A young ninja dreams of becoming Hokage.
```

List titles and episode counts with `/list`. Then send each video or document with an episode caption:

```text
Naruto | 1 | 720p
```

Library qualities are `480p`, `720p`, and `1080p`. Repeat for other episodes and qualities; uploading the same title + episode + quality replaces that file. The bot replies with watch and download links.

- `Title` must match a title created with `/add` (matching is case-insensitive and slug-based).
- Videos stay in Telegram. The bot stores only file IDs and metadata in `data/library.json`.
- Streaming uses the Telegram Bot API `getFile` endpoint and is subject to Telegram's file-size and availability limits. `MAX_FILE_BYTES` defaults to 20 MB.
- `/start` sends a welcome image card explaining what the bot is used for (and planned future use) with inline buttons to Anime Library, the feed/downloads page, Series, Movies, Collections, and (owner only) the admin dashboard. Visitors in a private chat also get the welcome card on `/help`.
- Owner `/help` shows both upload formats and every command.

### B. Public downloads (stored on the bot disk)

Send a file **with caption starting `store`** (`STORE_CAPTION`):

| Caption | Result |
| --- | --- |
| `store` | Store file; title comes from the filename |
| `store Title` | Store file with title `Title` |
| `store Title \| 1080p \| Japanese` | Title + quality + audio labels |
| `store Title \| 720p \| English Dub` | Another variant of the same title |
| `store Title \| 1080p \| Multi Audio` | File that already contains multiple audio tracks |

Quality tags: `2160p`/`4k`, `1440p`/`2k`, `1080p`, `720p`, `480p`, `360p`, `240p`. Audio tags are free text; common values (`Japanese`, `English`, `Hindi`, `English Dub`, `Multi Audio`) are recognized and normalized. Bracket form works too: `store Title [1080p] [Japanese]`. A trailing tag also works: `store Title 1080p`.

**Grouping:** files with the same title become one download card. Upload the same title at different qualities/audio and the feed lists every variant, highest quality first. **The bot does not transcode or mux audio** — each upload is a separate file and the quality/audio tag is a label. For multi-audio, upload a file that already has multiple tracks and tag it `Multi Audio`.

**Albums:** you can send several files as one Telegram album. A `store` caption on any item applies to the whole album. Missing quality/audio tags are inferred from filenames, so `Naruto 1080p.mkv` + `Naruto 720p English Dub.mkv` become two options for `Naruto`. For mixed-quality albums, leave quality/audio out of the album caption (or caption each item). The bot waits ~1.5s for the album to finish arriving; tune with `MEDIA_GROUP_DELAY_MS` if needed.

Only files you own / may distribute. Photos and documents are accepted. Only your owner ID can upload.

### C. Owner management commands

All of these work only in the owner's Telegram chat. The bot command menu (set by `setupCommands`) lists them for the owner.

| Command | What it does |
| --- | --- |
| `/ping` | Telegram API latency, local/cloud API mode, uptime, max upload size |
| `/search query` | Multi-word search across titles, genres, years, synopsis and download tags |
| `/categories` | List genres/tags with counts; `/categories <genre>` lists titles; `/categories <slug> \| Genre1, Genre2` replaces a title's genres |
| `/schedule` | Show the airing schedule; `/schedule <slug> \| Sat \| 20:30` sets it; `/schedule <slug> clear` removes it |
| `/edit` | List titles/groups; `/edit title <slug> \| New title`, `/edit year <slug> \| 2024`, `/edit synopsis <slug> \| Text`, `/edit group <old group> \| New title` |
| `/edit_m` | Custom welcome buttons: `/edit_m add Label \| https://example.com`, `/edit_m remove Label`, `/edit_m clear` (up to 8, shown on `/start` and `/help` cards) |
| `/change_poster <slug>` | Next photo you send becomes the title's custom poster (`/change_poster <slug> clear` reverts) |
| `/del show <slug>` | Two-step delete: bot replies with a 6-character code; confirm with `/del confirm <code>` |
| `/del episode <slug> <episode> [quality]` | Delete one episode or one quality from `library.json` (Telegram files stay untouched) |
| `/del download <group title or id prefix>` | Delete stored downloads for a group or id prefix (also removes local files) |
| `/cancel` | Aborts any pending upload prompt, delete confirmation or poster prompt |
| `/upload_settings` | Show upload limits, counts, channels, custom buttons; `/upload_settings autopublish on\|off` |
| `/add_channel @channel` | Register a channel the bot is an admin of (also accepts `-100...` channel IDs) |
| `/list_channels` | List registered channels and auto-publish state |
| `/remove_channel @channel \| id \| all` | Remove one or all registered channels |
| `/channel_publish <slug> [episode]` | Post a watch/download card for an episode to all registered channels |
| `/get_link_batch [slug] [count]` | Export up to 15 watch/download link blocks (latest titles by default); `/get_link_batch downloads [count]` exports public download links |

When auto-publish is on, a new episode upload is posted to all registered channels automatically.

Bot replies with a **public download** link:

```text
PUBLIC_BASE_URL + /download/<id>
```

Generated public site:

- `GET /` → episode library + titles grouped with quality/audio download options + **Upload via Telegram** button
- `GET /library.json` → episode-library titles, episodes, qualities, sizes, stream/download paths
- `GET /watch/<slug>/<episode>?quality=<quality>` → episode player with quality switcher
- `GET /stream/<slug>/<episode>/<quality>` → video stream proxied from Telegram (Range supported when Telegram supports it)
- `GET /episode/<slug>/<episode>/<quality>` → friendly `Title - Episode 1 [720p].mp4` download
- `GET /poster/<slug>` → custom title poster proxied from Telegram (set with `/change_poster`)
- `GET /data.json` → download metadata (includes `quality`, `audio`, `groupKey`, `downloadPath`)
- `GET /download/<id>` → friendly `Title [1080p] [Japanese].ext` filename
- `GET /files/<name>` → raw random filename (legacy/direct link)
- `GET /bot.json` → bot username + `https://t.me/<username>` upload link (no token)
- `GET /admin` → admin dashboard (admin key required; no token is ever rendered)
- `POST /admin/api/login`, `GET /admin/api/settings`, `POST /admin/api/settings`, `POST /admin/api/test`, `POST /admin/api/logout` → dashboard-only JSON API
- `GET /health`
- `GET /events` → SSE live refresh (`event: update`)
- `WS /ws` → WebSocket live refresh (JSON `{ type: "update", count, items }`)
- `POST /telegram/webhook` → checks `x-telegram-bot-api-secret-token` when `TELEGRAM_WEBHOOK_SECRET` is set

## 4. Storage

Defaults: `UPLOAD_DIR=./data/uploads`, `METADATA_PATH=./data/files.json`, `LIBRARY_PATH=./data/library.json`, `SITE_DIR=./site`, `BOT_CONFIG_PATH=./data/bot-config.json` (custom welcome buttons, registered channels, auto-publish flag). Download uploads are stored under random names; original filenames are sanitized metadata. Episode videos are not downloaded — only Telegram file IDs and metadata are stored. No file execution.

Dashboard config lives in `data/settings.json`; the admin key is in `data/admin-key.txt` (or `ADMIN_KEY`). Both are gitignored. The admin key can be regenerated by deleting the file while the bot is stopped.

**Local disk is not durable.** On hosts with ephemeral disk, download files and `library.json` vanish on restart. Use a persistent disk or object storage for production. Episode videos remain in Telegram even if local metadata is lost, but you would need to re-upload to rebuild the library. **Public downloads + private uploads are not a privacy boundary** for sensitive content; use auth + private storage for sensitive files.

## 5. Deploy to Render

A `render.yaml` is included here for deploying **this folder as its own repo**. In the Anime Library monorepo, use the **root** `render.yaml` instead: it sets `rootDir: telegram-anime-bot`. Or create a **Web Service**:

- Runtime: **Node**, `npm install`, `npm start`, `PORT=10000`.
- `BOT_MODE=webhook`.
- `RENDER_EXTERNAL_URL` is set by Render; or set `PUBLIC_BASE_URL` / `WEBHOOK_URL=https://your-service.onrender.com/telegram/webhook`.
- Set secrets in Render dashboard (not in repo): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID`, `TELEGRAM_WEBHOOK_SECRET`.
- **Persistent disk**: mount e.g. `/data`; set `UPLOAD_DIR=/data/uploads`, `METADATA_PATH=/data/files.json`, `LIBRARY_PATH=/data/library.json`. `site/` is regenerated.
- Point Telegram webhook at `https://your-service.onrender.com/telegram/webhook` (auto via `setWebhook` on start, or manually). HTTPS required.

```bash
# On Render, prefer dashboard env vars. Equivalent:
TELEGRAM_BOT_TOKEN=... TELEGRAM_OWNER_ID=... TELEGRAM_WEBHOOK_SECRET=... \
PUBLIC_BASE_URL=https://your-service.onrender.com \
BOT_MODE=webhook UPLOAD_DIR=/data/uploads METADATA_PATH=/data/files.json \
LIBRARY_PATH=/data/library.json npm start
```

## 6. Deploy to Heroku

A `Procfile` and `app.json` are included. No Anime Library changes.

```bash
# From the Anime Library repo root (recommended):
heroku create your-app-name
git subtree push --prefix telegram-anime-bot heroku main

# Or deploy this folder as its own repo:
cd telegram-anime-bot
git init && git add . && git commit -m "telegram bot"
git push heroku main
```

Set env in Heroku dashboard or CLI (not in repo):

```bash
heroku config:set TELEGRAM_BOT_TOKEN="your-rotated-token"
heroku config:set TELEGRAM_OWNER_ID="7052452966"
heroku config:set TELEGRAM_WEBHOOK_SECRET="long-random-string"
heroku config:set BOT_MODE="webhook"
heroku config:set PUBLIC_BASE_URL="https://your-app.herokuapp.com"
heroku config:set WEBHOOK_URL="https://your-app.herokuapp.com/telegram/webhook"
```

- Buildpack `heroku/nodejs`; `Procfile`: `web: npm start`. Heroku sets `PORT`.
- Webhook needs **public HTTPS** `/telegram/webhook`; set after app name is known. `setWebhook` runs on start, or set manually.
- **Storage warning**: Heroku dyno filesystem is **ephemeral** and not shared across dynos. `data/` (including `library.json`) + generated `site/` reset on restart/redeploy. For public downloads that survive, use **object storage** (S3/R2) or a persistent add-on; `UPLOAD_DIR`/`METADATA_PATH`/`LIBRARY_PATH` local defaults are not durable. Episode videos stay in Telegram, but the file-ID metadata would need to be restored. Keep public downloads only for owned/permitted files; sensitive data needs auth + private storage.
- **No copyrighted anime episodes.** Only distribute files you own or have permission for.

## 7. Live refresh + Anime Library integration

`telegram-anime-bot` emits **WebSocket** + **SSE** updates after a file is stored; generated `site/` reloads. No secrets to clients.

Anime Library integration page (separate backend): `telegram-feed.html` at project root. Set `<body data-bot-base="https://your-bot.example.com">` or append `?bot=https://your-bot.example.com`. It fetches `/library.json` for the episode library and `/data.json` for grouped downloads, listens on `WS /ws` + `GET /events`, and reads `/bot.json` to show an **Upload via Telegram** button when the bot username is available. No token frontend. Only owned/permitted files.

`/start` in a private chat replies with a welcome image card (`assets/welcome.png`) that lists what the bot is used for and its future use, plus inline buttons for the site, feed/downloads, Series, Movies, Collections, and the admin dashboard (owner only). Non-owner `/help` also returns the welcome card; the owner's `/help` returns the full command guide. An owner can open the bot from the **Upload via Telegram** button, then send episode captions (`Title | 1 | 720p`) or downloads with a `store` caption.

CORS note: serve `telegram-feed.html` from same origin as bot, or add CORS headers to bot for cross-origin `fetch`/`EventSource`/`WebSocket`. Streaming and downloads are served by the bot origin.

## Notes

- Telegram file downloads are subject to Telegram Bot API size limits; `MAX_FILE_BYTES` default `20971520`. Episode streaming uses `getFile`, so the same limit applies.
- Rotate token via `@BotFather` `/revoke` if exposed. Keep token out of chat, logs, `.env` commits.
- **No copyrighted anime episodes.** Only distribute files you own or have permission for.
