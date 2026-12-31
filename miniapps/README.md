# My apps service

This service keeps the small apps the assistant builds for the owner. Each app is one HTML page and its data in SQLite. The phone reads and changes data with the phone API. The assistant reads and changes apps, data and reminders with MCP.

It is one Node 24 process with no npm packages. It uses `node:http` and `node:sqlite`.

## Files

- `server.mjs`: settings, start and clean stop on SIGTERM, the `stop` message and `disconnect` (Windows and parent process).
- `src/store.mjs`: SQLite store for apps, items, reminders, to-dos, pictures, layout, media jobs and the revision numbers. Moves an old version 1, 2 or 3 file to version 4 without loss, and adds missing columns (such as `attached_in_chat` and `last_change`) to an existing version 4 file.
- `src/routes.mjs`: HTTP routes for `/health`, `/api/*` and `/mcp`, plus the browser callback `/openrouter/callback` (and its `/my-apps/openrouter/callback` form) and the app link page `/my-apps/open/<app id>` (and `/open/<app id>`). The same paths also work under `/my-apps` for `/api/*`, `/health` and `/open/<app id>`, but not `/mcp`.
- `src/mcp.mjs`: the MCP server and its 26 tools.
- `src/openrouter.mjs`: the OpenRouter client (`OPENROUTER_ORIGIN`, allowed hosts, model list cache, time limits, size counts, no redirects) and key-safe error text.
- `src/media-common.mjs`, `src/media-setup.mjs`, `src/media-jobs.mjs`, `src/media-picture.mjs`, `src/media-worker.mjs`: the media service parts: models, key, uploads, prices, settings, jobs, limits, picture and video workers, polling, files and restart recovery.
- `src/media-files.mjs`: picture and video type checks from the bytes, limits, safe file names and Range streaming.
- `src/media-prices.mjs`: price estimates, cleaned model lists and choice checks.
- `src/checks.mjs`: input checks (including `appears`, `actions`, layout and reminder kinds, due, repeats, notes, snoozes and change keys) and the page check for the model.
- `src/pictures.mjs`: picture type checks, public address checks and the safe fetch for `picture_add`.
- `src/guide.mjs`: the page contract, the instructions and a shortened example page for the model.
- `example/shopping-list.html`: a complete example page that follows the page contract.
- `tests/`: tests that start the real server on a free port with a temporary database.
- `compose.yml`: Docker Compose file. Start it with `PHONE_KEY_SHA256` and `MCP_KEY` set in the environment.

## Settings

The process refuses to start when a setting is missing or malformed. Settings come only from the environment.

| Name | Default | Meaning |
| --- | --- | --- |
| `PHONE_KEY_SHA256` | none | 64 hex characters: the SHA-256 of the phone's access key. The service never holds the phone key itself. |
| `MCP_KEY` | none | At least 32 characters: the key for the assistant on `/mcp`. |
| `PORT` | `4320` | Port inside the container. |
| `HOST` | `127.0.0.1` | Address to listen on. `compose.yml` sets `0.0.0.0` inside the container. |
| `DATA_FILE` | `/data/my-apps.db` | SQLite file path. |
| `CHANGES_WAIT_MS` | `25000` | Longest wait of `GET /api/changes`. Tests set it lower. |
| `OPENROUTER_ORIGIN` | `https://openrouter.ai` | The only other allowed value is `http://127.0.0.1:<port>` for tests. Anything else stops the start. |
| `TZ` | `Europe/London` | Time zone for the days and months of media spending. |
| `MEDIA_POLL_MS` | `15000` | First video poll delay. Tests set it lower. |
| `MEDIA_POLL_MAX_MS` | `1800000` | Longest wait for a video job, 30 minutes. |
| `MEDIA_DOWNLOAD_RETRY_MS` | `86400000` | Longest time to retry loading a paid video file, 24 hours. Tests set it lower. |
| `MEDIA_PICTURE_MAX_BYTES` | `31457280` | Largest picture, 30 MB. |
| `MEDIA_VIDEO_MAX_BYTES` | `314572800` | Largest video, 300 MB. |
| `MEDIA_TOTAL_MAX_BYTES` | `5368709120` | Largest media folder, 5 GB. |
| `MEDIA_UPLOAD_MAX_BYTES` | `15728640` | Largest upload, 15 MB. |
| `MEDIA_LIST_TTL_MS` | `21600000` | Model list cache time, 6 hours. |
| `PUBLIC_URL` | none | The origin the phone uses, for example `https://pc.example.ts.net`. Must be an origin only that uses https, or http on `localhost` or `127.0.0.1`. `compose.yml` passes it from `NOD_PUBLIC_URL`. Empty or unusable: the service still starts, and only the one-tap OpenRouter connection is off (`connect: false`, and `POST /api/media/key/connect` answers 409 with a clear sentence). |
| `MEDIA_CONNECT_TTL_MS` | `600000` | How long a one-tap OpenRouter connection waits for the browser callback, 10 minutes. Tests set it lower. |
| `MEDIA_CONNECT_TIMEOUT_MS` | `20000` | Time limit for the OpenRouter code exchange during one-tap connection. Tests set it lower. |

To get the SHA-256 of a phone key for `PHONE_KEY_SHA256`:

```
node -e "console.log(require('node:crypto').createHash('sha256').update(process.argv[1]).digest('hex'))" "the phone key"
```

Authentication: every route except `GET /health` and the browser pages `GET /openrouter/callback` and `GET /my-apps/open/<app id>` needs `Authorization: Bearer <key>`. The phone key opens only `/api/*`. `MCP_KEY` opens only `/mcp`. Requests with an `Origin` header are refused with 403. Bodies are JSON up to 2 MB (1.5 MB for pictures), and unknown fields are refused.

App links and cards (Task 10):

- Every app answer has `link`: `PUBLIC_URL` + `/my-apps/open/<app id>` when `PUBLIC_URL` is usable, or `myagent:///my-app/<app id>` without a public address. This covers the MCP tools `app_create`, `app_update`, `app_undo`, `app_get` and `apps_list` (on `app.link` and at the top level of single-app answers), and the phone answers `GET /api/apps`, `GET /api/apps/:id` and `PATCH /api/apps/:id`.
- The result text of `app_create` and `app_update` has one sentence: put this link on its own line at the end of your answer, as `[<app name>](<link>)`; the owner sees it as a card. The tool descriptions and the guide say the same, and say that when the owner asks for an app, a list, a tracker, a planner or a small tool, make it here with `app_create`, not as an HTML file, and never tell the owner to look in "My apps": the app is in the chat and in the Library.
- `GET /my-apps/open/<id>` and `GET /open/<id>` (GET only; other methods 405) need no bearer token and give nothing away. The id must be a UUID (else 404), and the same 200 HTML page answers whether or not the app exists. It uses the same small page style, headers and nonce CSP as the OpenRouter callback page, has an "Open in My Agent" button to `myagent:///my-app/<id>`, and tries that address once by itself. It has no app name and no app content. Extra segments or a trailing slash answer 404.
- App answers for the phone and MCP carry `updatedAt`, `createdAt`, `version` and `lastChange`: `created` or `updated` (a new `last_change` column on `apps`, added safely to an existing data file). The phone matches a card to a chat by these when the assistant forgot the link.

New phone routes: `GET` and `PUT /api/layout` for tabs and hidden apps, `PATCH /api/apps/:id {appears}`, `POST /api/apps/:id/pictures` (raw picture bytes) and `GET /api/apps/:id/pictures/:pictureId`. New MCP tools: `layout_get`, `app_place`, `app_refreshed` and `picture_add`; `items_list` takes `search` and `updatedSince`.

Layout and "To do" (phone 1.5): the built-in entries are `feed`, `todo`, `ideas`, `goals` and `library`; the default tabs are `feed, todo, goals, library, ideas`. A stored old default layout moves once to the new default with the layout revision counted up; any other stored layout keeps its order and gets `todo` at the end. An old 1.4.x phone reads and writes layouts without `todo` (no `?builtins=2`); `todo` keeps its place or goes to the end. A phone 1.5 reads `GET /api/layout?builtins=2` and `PUT /api/layout?builtins=2`; that PUT must name every built-in entry once. The stored layout has at most 12 entries besides `todo`, so the new phone can hold 13 entries (12 plus `todo`) and both phones can save what they read without dropping an entry. `layout_get` and `app_place` know `todo` as "To do".

Reminders and to-dos (SPEC-3):

- A reminder has an optional `kind` (`timed` default, `todo`), `due` for a to-do, `againEvery` (5 to 1440 minutes), `againUntil` (`HH:mm`, null means 21:00), `note` (0 to 500), `state` (`open` or `done`), `doneAt`, `snoozedTo` (`{date, time}` or null) and, for repeating ones, `doneDates` (last 60 days). A to-do has no date or time; it never appears in `GET /api/reminders` and appears in `GET /api/todos`.
- `GET /api/reminders?full=1` returns the new fields. Without `full`, the answer is exactly the old one. Done one-time reminders leave `GET /api/reminders`, and all done ones are kept 30 days for undo and then deleted. At most 100 open reminders and 200 open to-dos are allowed.
- Phone routes: `GET /api/todos`, `PATCH /api/todos/settings {dailyAt}`, `POST /api/reminders`, `PATCH /api/reminders/:id`, `POST /api/reminders/:id/done`, `POST /api/reminders/:id/undo` and `POST /api/reminders/:id/snooze {date, time}`. Each phone change carries `clientId` (UUID) and `at` (date-time): the same `clientId` sent twice changes nothing the second time, and a change with an earlier `at` than the last change is ignored. A time ahead of the server counts as now, so a wrong phone clock cannot block a later change. Every change counts up `revision` and wakes `/api/changes`.
- MCP: `reminder_set` takes `kind`, `due`, `againEvery`, `againUntil` and `note` (`date` and `time` are required for `timed` only); new tools `reminder_update`, `reminder_done` and `reminder_snooze`; `reminders_list` takes `state` (`open` default, `done`, `all`) and includes to-dos. The descriptions and the guide say to use these for every "remind me", "do not let me forget", "I have to" or "keep asking me", in any language, not a schedule of your own.

Pictures and videos (SPEC-4):

- The OpenRouter key lives in `openrouter.key` beside the data file with mode 0600, not in SQLite, and never appears in an answer, log or error. `GET /api/media/key` gives `{set, checkedAt, limit, remaining, connect}`; `PUT` checks the key at OpenRouter before saving; `DELETE` removes it.
- One-tap OpenRouter connection (Task 7, PKCE S256): when `PUBLIC_URL` is usable, `connect` is `true`. `POST /api/media/key/connect` (phone bearer) makes a verifier and state (32 random bytes each, kept in memory only for 10 minutes, at most 5 waiting, oldest dropped), and answers `{url, expiresAt}`: `https://openrouter.ai/auth?callback_url=<PUBLIC_URL>/my-apps/openrouter/callback&code_challenge=<S256>&code_challenge_method=S256&key_label=My%20Agent&limit=<monthly limit when above 0>&state=<state>` (the auth address uses the validated OpenRouter origin). `GET /openrouter/callback` (and `/my-apps/openrouter/callback`) needs no bearer token; it accepts only GET and the exact path, compares `state` in constant time with the waiting ones, removes the state before the exchange so it works once only, limits the code length, and exchanges the code at `POST /api/v1/auth/keys` with a time limit, a 64 KB answer limit, no redirects, and only to the validated OpenRouter origin. The key then goes through the same check and save as `PUT /api/media/key`, so paused jobs continue and `/api/changes` wakes. A failed exchange or key check leaves an existing key as it was. Success answers 200 HTML "OpenRouter is connected." with a "Back to My Agent" link to `myagent:///media-settings?openrouter=connected` and one automatic try of that address; denied, unknown/expired state or bad code answer 400 HTML with a plain sentence and a link to `myagent:///media-settings?openrouter=failed`; a failed exchange or key check answers 502 HTML with the same failed link. Every page is self-contained, light and dark, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, strict CSP with nonces, and never includes the key, code, state or verifier.
- Phone routes: `GET /api/media/models?kind=picture|video`, `GET` and `PATCH /api/media/settings`, `POST /api/media/estimate`, `POST /api/media/uploads` (raw picture bytes, JPEG/PNG/WebP, removed after 7 days without use; the header `X-Attached-In-Chat: 1` marks it as attached in the chat), `GET` and `POST /api/media/jobs` (with `clientId`), `GET /api/media/jobs/:id`, `POST /api/media/jobs/:id/confirm` (the only yes; body `{estimate}`), `POST /api/media/jobs/:id/stop`, `POST /api/media/jobs/:id/retry` (Try again: loads a paid video file again without a new order), and `GET`/`DELETE /api/media/:id`. `GET /api/media/:id/file` is for job files and uploads with one HTTP Range (206 or 416), `If-Range` or `ETag`, `nosniff` and streamed from disk.
- Models that need a picture (Task 8): OpenRouter's `required_input_modalities` sets `needsPicture: true|false` in every cleaned model (also in `media_models`). A missing field keeps the old behavior (`needsPicture: false`). A model that requires an input kind we cannot send (video, audio, or anything besides text and image) is left out of the model lists and is refused as not offered. Estimate, create and confirm refuse a model that needs a picture when no input picture is given (for a video: no `inputs` and no `firstFrame`) with a plain 400 sentence and no cost. A default model that needs a picture is allowed; `GET` and `PATCH /api/media/settings` then carry a clear `note` text about it (otherwise `note` is `null`), and text-only requests with that default are refused.
- Picture editing price (Task 8): when a price list has no `input_image` or `input_reference` entry, an edit is priced at the output price (OpenRouter bills only the output). When an input entry exists but cannot be read (token unit, unknown unit or missing cost), the price stays unknown and the owner confirms. The dearest endpoint rule stays.
- Jobs are `waiting`, `queued`, `running`, `done`, `failed`, `stopped` or `unknown`. Pictures within the daily limit (1 USD) start at once; every video, every unknown price, every stale price, and anything above the daily or monthly limit (10 USD) waits for the owner's yes. Running jobs count with their estimate; two starts at once cannot pass the limit. If the price cannot be checked at confirm, the answer is 409 "The price could not be checked now. Try again." and the job stays waiting with nothing started. If an input or the model is gone at confirm, the job ends as failed with the real sentence and costs nothing, and the answer has the same sentence. A sent request without a numeric `usage.cost` counts with its estimate and says it may have cost; only an explicit 0, a clear 4xx refusal or a request never sent is free. A waiting job ends after 24 hours. `POST /api/media/jobs/:id/stop` stops waiting and queued jobs, breaks off a running picture and says it may have cost, and answers 409 for a running video. `DELETE /api/media/:id` removes the file and leaves the cost. A full store refuses new jobs with a sentence and removes nothing by itself. Bytes are reserved in the same write that makes a job and given back at its end. A paid file that no longer fits is kept (small overrun allowed) and the job note tells the owner. A video `seconds` value is at most 300, and at most 60 when the model names no lengths. Every text from outside (refusal, poll error, broken answer, header address, model id, model choices, choice error, model name) is cleaned of the key, key-like tokens and control characters and is at most 200 characters.
- Files sit in the folder `media` beside the data file, written under a temporary name and renamed. Types come from the bytes (JPEG, PNG, WebP, GIF, MP4 with a video `ftyp` brand, WebM with a WebM EBML DocType); SVG is refused. Limits: 30 MB a picture, 300 MB a video, 5 GB in all. Videos are sent with an `Idempotency-Key` saved before the request, polled from the start or after a restart, and loaded from the saved file address; only 401 and 402 while polling wait for the owner to repair the key. A running video or a video that was never sent also waits for the key with a clear note instead of failing. While loading a paid video file, 401, 402 and 403 wait for the key, and 429, 5xx and a broken connection are tried again with growing pauses for at least 24 hours (across a restart); after that the job says the video was paid for but the file could not be loaded, and `POST /api/media/jobs/:id/retry` loads it again without a new order. A crash after saving the file does not download or store it twice. The hourly sweep keeps temp files of an in-progress download and removes old ones; left-over key temp files are removed at start before anything else. A failed price list keeps the last known price for that model, marks it stale, and the owner is asked. Huge Range end or suffix values are clamped. Large files are checked by size and the first 64 bytes, not read whole.
- MCP tools: `picture_make`, `video_make`, `media_status` (`id`, `wait` up to 240 s, ends early when done), `media_get` (gives the file again), `media_models` (search, at most 20; its description and models include `needsPicture`) and `media_attached` (read only). No tool can confirm a price or set a limit, the key or a default model. `picture_make` returns the pictures as MCP `image` content (together at most 40 MB); a finished video comes as MCP `resource` with `blob`, `mimeType` and a safe file name in the `uri` (up to 60 MB, above that only text).
- Pictures attached in the chat (Task 9): `POST /api/media/uploads` with the header `X-Attached-In-Chat: 1` stores `attached_in_chat = 1` in `media_uploads` (a new column, added safely to an existing version 4 file); without the header all is as before. `media_attached` (read only) lists attached pictures from the last 24 hours, newest first, at most 10 (default 4): id, time, type, width and height in pixels, and each picture as image content (the picture itself within a 40 MB total limit). `picture_make` and `video_make` descriptions point to `media_attached` and to our own media ids for earlier results ("make it brighter" = the last picture made in this chat), say that the owner makes pictures and videos only by asking here so make at once, use the owner's default model and a sensible shape, size and length (8 seconds) unless said otherwise, and for a video name the price in one short sentence and that Yes is on the card. Without a key both tools store the request as a job with status `waiting` and reason `connect` (Task 12).
- Waiting for the connection (Task 12): without an OpenRouter key, `picture_make`, `video_make` and `POST /api/media/jobs` store a job with status `waiting`, `waitReason: connect` and `canConfirm: false`; the tool returns at once with the job and the sentence that the card with "Connect OpenRouter" is in the chat, to say in one sentence, without drawing a substitute and without asking again. Confirming such a job answers 409. When a key is saved or one-tap connection succeeds, at most 5 connect jobs from the last 24 hours are checked anew, oldest first, with fresh models and prices and the current limits: a picture within the limit starts, the rest turns to `waitReason: price` or `limit`, and a model that is gone or no longer fits ends as failed with a clear sentence and no cost. Connect jobs older than 24 hours end as stopped with an "expired" sentence and no cost. `width` and `height` in pixels are read from the file header and returned in every finished job file in REST and tool answers (also `media_get` and `picture_make`); older files are filled in when first read. If no model list is reachable without a key, the basic choices are stored and checked when the key arrives.
- `/api/changes` wakes for each job change, not for each progress percent. Names from prompts use letters of any language, at most 40 characters, safe on Windows.

## Compose

The named volume `my-apps-data` is mounted at `/data`. Docker gives a new volume to root, and the service runs as the `node` user, so the compose file has a one-shot service `init-data` that runs as root once, runs `chown -R node:node /data`, and then ends. The main service waits for it to finish successfully. A manual one-time step is not needed when you use `docker compose up`; if you run the image on its own, run this once first:

```
docker run --rm --user 0:0 -v <volume>:/data node:24.21.0-bookworm-slim chown -R node:node /data
```

Set `PHONE_KEY_SHA256` and `MCP_KEY` before `docker compose up -d`. `MY_APPS_PORT` changes the host port (default 4320; published on 127.0.0.1 only). `TZ` changes the time zone for media spending (default `Europe/London`). `NOD_PUBLIC_URL` sets `PUBLIC_URL` for one-tap OpenRouter connection (for example `https://pc.example.ts.net`); when it is empty, only that feature is off. The main service has `mem_limit: 512m`.

- `package.json`: name and the `test` script for `npm test`; it has no dependencies.

## Tests

```
npm test
node --test "tests/*.test.mjs"
```

The tests start the real server with a free port and a temporary database. They need Node 24 and no other packages.
