# telegram-anime-bot

Separate backend bot (not part of the static Anime Library site). See [`../DEPLOY.md`](../DEPLOY.md) for the full GitHub Pages + Render runbook.

- **Private upload**: only `TELEGRAM_OWNER_ID` can upload, in a private chat with your bot.
- **Public download**: generated `site/index.html` + `/files/<name>` links are publicly downloadable.
- **Owned/permitted files only**: you must only upload files you own or have permission to distribute. **Do not upload copyrighted anime episodes or anything else you can't publicly share.**
- **No token leakage**: `TELEGRAM_BOT_TOKEN` is read from env, used only server-side, never sent to clients, never logged, never put in frontend code.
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

## 3. Use

Private-message your bot. Send a file **with caption starting `store`** (`STORE_CAPTION`):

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

Only files you own / may distribute. Photos and documents are stored. Nothing without the `store` caption is stored. Only your owner id can upload.

Bot replies with a **public download** link:

```
PUBLIC_BASE_URL + /download/<id>
```

Generated public site:

- `GET /` → titles grouped with quality/audio download options + **Upload via Telegram** button
- `GET /data.json` → metadata (includes `quality`, `audio`, `groupKey`, `downloadPath`)
- `GET /download/<id>` → friendly `Title [1080p] [Japanese].ext` filename
- `GET /files/<name>` → raw random filename (legacy/direct link)
- `GET /bot.json` → bot username + `https://t.me/<username>` upload link (no token)
- `GET /health`
- `GET /events` → SSE live refresh (`event: update`)
- `WS /ws` → WebSocket live refresh (JSON `{ type: "update", count, items }`)
- `POST /telegram/webhook` → checks `x-telegram-bot-api-secret-token` when `TELEGRAM_WEBHOOK_SECRET` is set

## 4. Storage

Defaults: `UPLOAD_DIR=./data/uploads`, `METADATA_PATH=./data/files.json`, `SITE_DIR=./site`. Uploaded files are stored under random names; original filenames are sanitized metadata. No file execution.

**Local disk is not durable.** On hosts with ephemeral disk, files vanish on restart. Use persistent disk or object storage for production. **Public downloads + private uploads are not a privacy boundary** for sensitive content; use auth + private storage for sensitive files.

## 5. Deploy to Render

A `render.yaml` is included here for deploying **this folder as its own repo**. In the Anime Library monorepo, use the **root** `render.yaml` instead: it sets `rootDir: telegram-anime-bot`. Or create a **Web Service**:

- Runtime: **Node**, `npm install`, `npm start`, `PORT=10000`.
- `BOT_MODE=webhook`.
- `RENDER_EXTERNAL_URL` is set by Render; or set `PUBLIC_BASE_URL` / `WEBHOOK_URL=https://your-service.onrender.com/telegram/webhook`.
- Set secrets in Render dashboard (not in repo): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID`, `TELEGRAM_WEBHOOK_SECRET`.
- **Persistent disk**: mount e.g. `/data`; set `UPLOAD_DIR=/data/uploads`, `METADATA_PATH=/data/files.json`. `site/` is regenerated.
- Point Telegram webhook at `https://your-service.onrender.com/telegram/webhook` (auto via `setWebhook` on start, or manually). HTTPS required.

```bash
# On Render, prefer dashboard env vars. Equivalent:
TELEGRAM_BOT_TOKEN=... TELEGRAM_OWNER_ID=... TELEGRAM_WEBHOOK_SECRET=... \
PUBLIC_BASE_URL=https://your-service.onrender.com \
BOT_MODE=webhook UPLOAD_DIR=/data/uploads METADATA_PATH=/data/files.json npm start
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
- **Storage warning**: Heroku dyno filesystem is **ephemeral** and not shared across dynos. `data/` + generated `site/` reset on restart/redeploy. For public downloads that survive, use **object storage** (S3/R2) or a persistent add-on; `UPLOAD_DIR`/`METADATA_PATH` local defaults are not durable. Keep public downloads only for owned/permitted files; sensitive data needs auth + private storage.
- **No copyrighted anime episodes.**

## 7. Live refresh + Anime Library integration

`telegram-anime-bot` emits **WebSocket** + **SSE** updates after a file is stored; generated `site/` reloads. No secrets to clients.

Anime Library integration page (separate backend): `telegram-feed.html` at project root. Set `<body data-bot-base="https://your-bot.example.com">`. It fetches `/data.json`, groups downloads by title, shows every quality/audio option, and listens on `WS /ws` + `GET /events`. It also reads `/bot.json` and shows an **Upload via Telegram** button when the bot username is available. No token frontend. Only owned/permitted files.

The bot replies to `/start` or `/help` with the upload syntax. An owner can also open the bot from the **Upload via Telegram** button, then send files (or an album) with a `store` caption.

CORS note: serve `telegram-feed.html` from same origin as bot, or add CORS headers to bot for cross-origin `fetch`/`EventSource`/`WebSocket`.

## Notes

- Telegram bot file downloads are subject to Telegram Bot API size limits; `MAX_FILE_BYTES` default `20971520`.
- Rotate token via `@BotFather` `/revoke` if exposed. Keep token out of chat, logs, `.env` commits.
- **No copyrighted anime episodes.** Only distribute files you own or have permission for.
