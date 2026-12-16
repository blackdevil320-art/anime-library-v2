# Deploy Anime Library

Two separate deployments:

| Part | What it is | Where it goes |
| --- | --- | --- |
| Anime Library | Static HTML/CSS/JS (`index.html`, `browse.html`, `anime.html`, `watch.html`, `watchlist.html`, `telegram-feed.html`, `css/`, `js/`, `assets/`) | GitHub Pages (or any static host) |
| `telegram-anime-bot/` | Node.js backend + Telegram webhook + episode streaming + public download links | Render (recommended) or Heroku |

The bot is **not** part of the static site. Never put `TELEGRAM_BOT_TOKEN` in frontend code.

**Current status**

- Static site: **deployed** at <https://blackdevil320-art.github.io/anime-library-v2/>
- Repo: <https://github.com/blackdevil320-art/anime-library-v2>
- Telegram bot: **not deployed yet**. Rotate the exposed token first (step 0), then deploy it with the Render Blueprint (step 3).

---

## 0. Before you deploy

1. **Rotate the bot token.** The token was pasted in chat, so it is exposed.
   Open `@BotFather` → `/revoke` → choose your bot → copy the **new** token.
   Do not paste it into chat, source files, or commits.
2. Confirm your numeric owner id: `7052452966`.
3. Install/refresh Git + GitHub CLI (already installed on this machine):
   - `C:\Program Files\Git\cmd\git.exe`
   - `C:\Program Files\GitHub CLI\gh.exe`
   - Restart the terminal if `git` / `gh` are not recognized.
4. Create accounts: [GitHub](https://github.com), [Render](https://render.com).
   Heroku is optional.

---

## 1. Push the project to GitHub

Run in the project folder:

```powershell
cd "C:\Users\acer\OneDrive\Documents\Default Project"

git init -b main
git config user.name "Your Name"
git config user.email "you@example.com"

git add .
git commit -m "Anime Library + Telegram bot"
```

Check that secrets/runtime data are **not** staged:

```powershell
git status --short
```

You should not see `.env`, `telegram-anime-bot/data/`, `telegram-anime-bot/site/`, or `node_modules/`.

Log in and create the repo:

```powershell
gh auth login
gh repo create anime-library-v2 --public --source=. --remote=origin --push
```

If `anime-library-v2` is taken, use another name. `gh` prints the repo URL.

---

## 2. Deploy the static site to GitHub Pages

The workflow `.github/workflows/pages.yml` publishes **only** the static files. It does not publish the bot backend.

1. Open the repo on GitHub → **Settings** → **Pages**.
2. Under **Build and deployment** → **Source**, choose **GitHub Actions**.
3. Open the **Actions** tab → **Deploy static site to GitHub Pages** → **Run workflow** (or push a commit to `main`).
4. Wait for the green check. The site URL is:

```text
https://blackdevil320-art.github.io/anime-library-v2/
```

Notes:

- The workflow copies `index.html`, `browse.html`, `anime.html`, `watch.html`, `watchlist.html`, `telegram-feed.html`, `css/`, `js/`, and `assets/` into the Pages artifact.
- If Pages is not enabled, the `configure-pages` step may fail. Enable it manually as above, then re-run.
- GitHub Pages serves over HTTPS, so the AniList API and YouTube embeds work.
- `telegram-feed.html` will show a feed error until the bot is deployed and you set its URL (step 4).

---

## 3. Deploy the Telegram bot to Render

The root `render.yaml` is a Render Blueprint for the monorepo. It sets `rootDir: telegram-anime-bot`.

One-click Blueprint: <https://render.com/deploy?repo=https://github.com/blackdevil320-art/anime-library-v2>

1. Render Dashboard → **New** → **Blueprint**.
2. Connect GitHub and select the `anime-library-v2` repo.
3. Render finds `render.yaml` at the repo root. Click **Apply**.
4. When prompted, enter:
   - `TELEGRAM_BOT_TOKEN` — the **rotated** token
   - `TELEGRAM_OWNER_ID` — `7052452966`
   - `TELEGRAM_WEBHOOK_SECRET` is generated automatically by Render.
5. Wait for the first deploy. Open:

```text
https://<your-service>.onrender.com/health
```

It should return `ok`.

Generate a webhook secret in PowerShell if needed:

```powershell
[guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
```

What `render.yaml` does:

- Node runtime, `npm install`, `npm start`
- `BOT_MODE=webhook`
- Persistent disk mounted at `/data`
- `UPLOAD_DIR=/data/uploads`, `METADATA_PATH=/data/files.json`, `LIBRARY_PATH=/data/library.json`
- `SITE_DIR=./site` (regenerated)
- Health check `/health`

`PUBLIC_BASE_URL` is optional. If it is not set, the bot uses Render's `RENDER_EXTERNAL_URL` automatically, and sets the Telegram webhook on startup.

> **Cost note:** `plan: 0.5c-512mb` is required for a persistent disk. Render free web services do not support disks, so uploaded files disappear on restart/sleep. If you switch to `free`, remove the `disk` block and accept ephemeral storage.

### Render checklist

- [ ] `/health` returns `ok`
- [ ] Render logs show the webhook was set
- [ ] `https://<service>.onrender.com/` loads the generated library + download list
- [ ] `https://<service>.onrender.com/data.json` returns JSON
- [ ] `https://<service>.onrender.com/library.json` returns JSON
- [ ] A private `store` upload works and the file survives a restart (disk attached)
- [ ] An `/add` title + episode upload plays via `/watch/...` and downloads via `/episode/...`

### Option B: run the bot on this PC (free, temporary)

Skip Render while testing. The bot runs in **polling** mode and a temporary HTTPS tunnel gives it a public URL (Cloudflare quick tunnel first, with Tunnelmole and serveo.net SSH fallbacks):

1. `@BotFather` → `/revoke` → choose the bot → copy the new token.
2. The token goes in the **admin dashboard**, not in the website or chat:
   - Start the launcher (step 4), open the printed **Admin** URL, and sign in with the key from the console or `telegram-anime-bot/data/admin-key.txt`.
   - Paste the bot token and owner ID and click **Save settings**. The bot restarts automatically on the same tunnel URL.
   - To use `.env` instead, paste it after `TELEGRAM_BOT_TOKEN=` and keep `BOT_MODE=polling`. A dashboard value wins over `.env`.
3. Download cloudflared once (already downloaded if `.tools/cloudflared.exe` exists):

   ```powershell
   New-Item -ItemType Directory -Force telegram-anime-bot/.tools | Out-Null
   curl.exe -L -o telegram-anime-bot/.tools/cloudflared.exe https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
   ```

4. Start the bot and tunnel:

   ```powershell
   cd telegram-anime-bot
   powershell -ExecutionPolicy Bypass -File .\start-local.ps1
   ```

5. Open the printed **Live feed** link once. The page saves the bot URL in `localStorage`.
6. Keep the window open. `Ctrl+C` stops both processes.

If no token is configured yet, the bot serves a setup page at `/` and waits for `/admin`. Saving settings restarts the bot without restarting the tunnel.

> The tunnel URL changes every restart. The PC must stay on and awake. Downloads and `library.json` live in `telegram-anime-bot/data/` (gitignored). Polling clears any leftover webhook automatically, so switching from Render does not cause `409 Conflict`.

> If Cloudflare quick tunnels are rate-limited or their hostname does not resolve publicly, the launcher falls back to a free Tunnelmole tunnel (`npx --yes tunnelmole 10000`), then to a free `serveo.net` SSH tunnel; if all fail, it runs in local-only mode (`http://127.0.0.1:10000`). Free tunnels are slower than Cloudflare and change URL on every restart; Tunnelmole includes your public IP in the hostname. Free Serveo shows a one-time browser warning on HTML pages such as `/admin` and `/watch/...`; use the local admin URL on this PC, and keep in mind that `library.json`, `/stream/...`, and `/episode/...` work without the warning.

### Option C: 2 GB uploads with a local Bot API server

The cloud Bot API caps bot uploads at 50 MB and `getFile` downloads at 20 MB. A local [telegram-bot-api](https://github.com/tdlib/telegram-bot-api) server raises this to **2000 MB** for uploads and removes the download limit. The launcher starts it automatically when the binary and API ID/hash are present.

1. Build once (MSYS2/MinGW-w64) or install a release:

   ```bash
   git clone --depth 1 https://github.com/tdlib/telegram-bot-api.git
   cd telegram-bot-api && git submodule update --init --depth 1
   export PATH=/mingw64/bin:$PATH
   cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
   cmake --build build -j 4
   ```

2. Install it into the bot folder. The helper copies the exe and every DLL it needs:

   ```powershell
   cd telegram-anime-bot
   powershell -ExecutionPolicy Bypass -File .\setup-local-api.ps1
   ```

   (Or copy `telegram-bot-api.exe` and the MinGW runtime DLLs manually into `.tools/telegram-bot-api/`; the launcher also adds `C:\Users\<you>\msys64\mingw64\bin` to `PATH`.)
3. Save the Telegram **API ID** and **API hash** in `/admin`. On the first run the launcher calls `logOut` on the cloud Bot API once, then starts the local server on `http://127.0.0.1:8081` with `--local` and data in `data/telegram-bot-api/`.
4. The launcher sets `TELEGRAM_API_ROOT=http://127.0.0.1:8081` and `MAX_FILE_BYTES=2097152000` for the bot. Episodes then stream from the local server's disk copy.

Notes:

- Keep `MAX_STORED_FILE_BYTES` (default 100 MB) small: the separate "store ..." download flow keeps a full copy in memory. Episode uploads stream and are not limited by it.
- Switching Bot API servers invalidates old cloud `file_id`s. Re-upload episodes once after the switch.
- Local uploads are stored on disk under `data/telegram-bot-api/`. Plan disk space (18 GB free ≈ nine 2 GB episodes).
- If the local server fails to start, the launcher falls back to the cloud limit automatically.

---

## 4. Connect the website to the bot

Open the Pages site with your bot URL once:

```text
https://blackdevil320-art.github.io/anime-library-v2/telegram-feed.html?bot=https://<your-service>.onrender.com
```

The page saves the bot URL in `localStorage`, so you only need the query parameter once. It then:

- fetches `/library.json` for episodes and `/data.json` for downloads
- listens on `WS /ws` and `GET /events` for live updates
- shows an episode library with quality watch links and best-quality downloads
- groups files by title and shows every quality/audio download option
- opens a quality dialog with file sizes, a short prepare step, and a direct download button
- links downloads to `/download/<id>` (friendly `Title [1080p] [Japanese].ext` filename)
- shows an **Upload via Telegram** button (from `/bot.json`) that opens your bot's private chat

The bot sends `Access-Control-Allow-Origin: *` by default. To restrict it, set `CORS_ORIGIN` on Render to your Pages origin, for example:

```text
https://blackdevil320-art.github.io
```

---

## 5. Test the bot

Open a **private chat** with your bot. Test both flows with files **you own or have permission to distribute**.

### Episode library

1. Create a title:

```text
/add Test Show | Action, Adventure | 2026 | A short synopsis.
```

2. Send a video/document captioned:

```text
Test Show | 1 | 720p
```

3. The bot replies with watch and download links. Open `/watch/test-show/1?quality=720p` and confirm the video plays.
4. Upload the same episode at `480p` and `1080p`, then switch qualities on the watch page.
5. Check `/library.json`; the show should list one episode with three qualities.
6. Confirm `/episode/test-show/1/720p` downloads with a friendly `Test Show - Episode 1 [720p].ext` filename.

### Public downloads

1. Send a file captioned:

```text
store Test file | 1080p | Japanese
```

2. The bot replies with a public download link.
3. Send another file with the same title and a different quality/audio tag:

```text
store Test file | 720p | English Dub
```

4. Check `/data.json` and the feed page; both should show one title with two download options.
5. Click a download option, choose a quality in the dialog, wait for **Your download is ready**, and confirm the file downloads with a friendly filename.
6. Confirm the **Upload via Telegram** button appears on the feed (it needs `/bot.json`, which uses `getMe`). If it is missing, check the Render logs for the bot username warning.

Quality tags: `2160p`/`4k`, `1440p`/`2k`, `1080p`, `720p`, `480p`, `360p`, `240p` for downloads; the episode library supports `480p`, `720p`, and `1080p`. The bot does **not** transcode or mux audio; tags are labels, and each upload is a separate file. For multi-audio, upload a file that already has multiple tracks and tag it `Multi Audio`.

You can also send several files as one Telegram album; a `store` caption on any item applies to the whole album. Quality/audio missing from the caption are inferred from filenames (`Naruto 1080p.mkv`, `Naruto 720p English Dub.mkv`). For mixed-quality albums, leave quality/audio out of the album caption or caption each item. Episode uploads are one video per message.

Only `TELEGRAM_OWNER_ID` can upload. A video with an unrecognized caption gets a format hint instead of being stored.

**Do not upload copyrighted anime episodes.** Only upload files you own or may distribute. Public download links and the episode library are public.

---

## 6. Optional: Heroku

Heroku has no free tier and its filesystem is ephemeral. Use it only if you already have a paid app.

From the project root:

```powershell
heroku create <your-app-name>
heroku config:set TELEGRAM_BOT_TOKEN="<rotated-token>"
heroku config:set TELEGRAM_OWNER_ID="7052452966"
heroku config:set TELEGRAM_WEBHOOK_SECRET="<long-random-string>"
heroku config:set BOT_MODE="webhook"
heroku config:set PUBLIC_BASE_URL="https://<your-app-name>.herokuapp.com"
heroku config:set WEBHOOK_URL="https://<your-app-name>.herokuapp.com/telegram/webhook"
heroku config:set LIBRARY_PATH="data/library.json"

git subtree push --prefix telegram-anime-bot heroku main
```

`git subtree push` sends only `telegram-anime-bot/`, so Heroku finds its `Procfile` and `package.json`.

Heroku notes:

- `Procfile`: `web: npm start`
- `app.json` contains the env names; secrets stay in Heroku config.
- **Dyno storage is ephemeral.** `data/` (including `library.json`) and `site/` reset on restart/redeploy. For durable downloads, use S3/R2 or a persistent add-on and change the storage code. Episode videos stay in Telegram, but the file-ID metadata would need to be restored.
- Webhook requires public HTTPS at `/telegram/webhook`.

---

## 7. Troubleshooting

| Problem | Fix |
| --- | --- |
| `git` / `gh` / `npm` not recognized | Restart the terminal, or call the full path, e.g. `& "C:\Program Files\Git\cmd\git.exe" --version` |
| Pages workflow fails at `configure-pages` | Settings → Pages → Source: **GitHub Actions**, then re-run |
| Render build fails | Check `rootDir: telegram-anime-bot` and the build logs. `npm install` has no dependencies, so failures are usually config/path issues. |
| Webhook not set | Check `PUBLIC_BASE_URL` / `RENDER_EXTERNAL_URL` in Render logs; HTTPS is required |
| `409 Conflict: webhook is active` | The bot is switching modes. Stop polling, or call `deleteWebhook` before polling |
| Uploads disappear after restart | Persistent disk is missing, `LIBRARY_PATH` is not on the disk, or the service is on a free plan |
| Feed shows `Couldn't load feed` | Bot URL is wrong, bot is asleep, or CORS blocks the origin. Open `/data.json` and `/library.json` directly first. |
| Episode won't play | Telegram `getFile` failed, the file is over `MAX_FILE_BYTES`, or the upload predates the library entry. Check Render logs, then re-upload. |
| `/add` says title exists | Send episodes with `Title \| episode \| quality`; `/list` shows existing titles. |
| Token leaked | `@BotFather` → `/revoke`; update the token in `/admin` or `TELEGRAM_BOT_TOKEN`; never commit it |

---

## 8. Security / legal

- Never commit `.env` or real secrets. `.gitignore` covers `.env`, `data/`, `site/`, and `node_modules/`.
- The bot token is server-side only. It is never sent to the browser.
- Public downloads and the episode library are public. Do not use this for sensitive/private files without adding authentication and private storage.
- Only upload files you own or have permission to distribute.
- The static Anime Library links only to official trailers and legal streaming services. The optional bot can stream only owner-uploaded files; **do not upload copyrighted anime episodes** you don't have rights to distribute.
