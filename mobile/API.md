# API contract: the app talks to Nod v0.11.4

Every path and shape here was read from Nod's source at tag `nod-v0.11.4`. TypeScript types are in
`reference/nod/*.ts` (Apache 2.0). Treat both as frozen. If something is missing, say so in the
report; never invent an endpoint.

## Connection

- The owner enters a **server address** and an **access token** once. Store both with
  `expo-secure-store`. Never log the token, never put it in a URL, never hardcode an address.
- Every request: `Authorization: Bearer <token>`. Do not send `Origin` or cookies.
- `GET /api/state` with the token is the connection test. 401: wrong token. 403 "This host is not
  permitted.": the address differs from the server's public address. No answer: PC or network is off.
- Nod accepts only its configured public address. Plain `http` is allowed only for `localhost`,
  `127.0.0.1` (USB or emulator through `adb reverse`); anything else must be `https`.
- Errors are JSON `{ "error": string }` with a 4xx/5xx status. Show that text; it is written for owners.

## Live updates: `GET /api/events` (server-sent events)

Use `fetch` from `expo/fetch` and read the body as a stream. Frames are `data: <json>\n\n`; lines
starting with `:` are keep-alives, sent every 15 s. Frames can be split across chunks and multi-byte
characters can be split too: buffer, and decode with a streaming `TextDecoder`.

| `type` | Meaning |
| --- | --- |
| `refresh` | Something changed: refetch `GET /api/state` (coalesce bursts, about 100 ms) and the open screen's data |
| `delta` | `{threadId, turnId, botId?, text, streamId?, done?}`: `text` is the **next fragment**: append it to the text of that `streamId` (or `turn:<turnId>` without one). `done: true` closes the stream; the saved message arrives with the next state. Port the pure reducer in `reference/nod/streams.ts` |
| `activity` | `{items: Activity[]}`: what is running now, replaces the previous list |
| `trace`, `chrome` | Ignore |

Reconnect with backoff (1 s doubling to 30 s), at once when the app returns to the foreground or the
network returns. Close the stream in the background. No bytes for 45 s means the link is dead.

## Chat

- `GET /api/state` returns `AppState` (`contracts.ts`): messages (last 150), turns, tasks, activity,
  `configuration.llmReady`.
- `GET /api/messages?before=<createdAt of the oldest message>&beforeId=<its id>&threadId=<thread>`
  returns `{messages, hasMore}` for older pages, oldest first.
- `POST /api/messages` JSON: `{text, clientMessageId: uuid, threadId, attachmentIds?: uuid[],
  replyToMessageId?, questionAnswer?, approvalAnswer?, chatClearedAt?}` returns
  `SubmitMessageResponse`. Retry with the **same** `clientMessageId`, so nothing is sent twice.
  503 means no model is connected: send the owner to the Model screen.
- Approve or decline: `{text: "Yes"|"No", replyToMessageId: <message id>,
  approvalAnswer: {approvalId: message.approval.id, approved: boolean}, clientMessageId, threadId}`.
- Answer a question with choices: `{text: <chosen labels>, replyToMessageId,
  questionAnswer: {choiceIds: uuid[]}, clientMessageId, threadId}`.
- `POST /api/thread/stop` `{}` stops the current work.
- `POST /api/uploads` multipart `file` returns an `Artifact`; send its `id` in `attachmentIds`.
- Voice: `POST /api/messages/audio` multipart with exactly two parts, in this order: `message` (the
  same JSON as above, as a string, `text` may be empty) and `file` (an `audio/*` recording, 25 MB max).
- Attachments: `Artifact.url` is a path on the server; load it with the bearer header.
- `Message.presentation` holds rich cards (`presentation.ts`). Render `title`, `caption`, `sources` and
  a readable generic layout for the rest. Never drop a message because its card type is unknown.

## Work (goals)

- Tasks come with `/api/state` as `tasks: Task[]`. `GET /api/tasks/:id` returns `TaskDetail` (events).
  `POST /api/tasks/:id/stop` `{}` stops one.
- `GET /api/schedules` lists `Schedule[]`,
  `PATCH /api/schedules/:id` `{enabled, expectedRevision}`, `POST /api/schedules/:id/run` `{}`,
  `DELETE /api/schedules/:id`.
- New goals and schedules are created by asking in chat.

## Feed and ideas

- `GET /api/schedule-runs` returns `ScheduleHistory`. The feed is these runs that have a message plus
  finished tasks, newest first.
- `GET /api/schedules/ideas` returns `{ideas: [{title, when, app?}]}`. Tapping one puts
  `"<title>, <when>"` in the composer; the owner sends it.

## Library

- `GET /api/artifacts?before=&q=&type=&sort=` returns `{artifacts: ArtifactEntry[]}`; leave out empty
  parameters. `before` is `<createdAt>_<id>` of the last item; a page holds 50.

## Apps

- `GET /api/apps` returns `Connection[]`; `GET /api/apps/catalog` returns every app that can be
  connected (`slug, name, description, logoUrl?, categories?`), 838 on this server: search and
  virtualise. A `logoUrl` starting with `/` needs the server address and token.
- `POST /api/apps/:slug/connect` `{returnTo: "window"}` starts a sign-in and returns `{url}`,
  which can be relative to the server. Accept only `https` or the server's own origin. Open it with `expo-web-browser` (`openBrowserAsync`). When the owner comes back,
  refetch `/api/apps` until the connection reads `connected`, for at most two minutes.
- `POST /api/apps/:slug/accounts/:connectionId/disconnect` disconnects.
- n8n and Notion can ask for an address or token. If connect answers with an error, show it and offer
  "Ask in chat", which puts `Connect <name>` in the composer.

## Memory

- `GET /api/memory` returns `{saving, sensitive, notes: MemoryNote[], archive: MemoryArchived[], skills, ...}`.
- `PATCH /api/memory/notes/:area/:slug` `{text}` edits, `DELETE` forgets, `POST /api/memory/notes`
  `{area, text}` adds. `path` is `<area>/<slug>`.

## Model

- `GET /api/models` returns `ModelsResponse`.
- OpenRouter: `POST /api/models/oauth` `{provider: "openrouter"}` returns `{url, attempt}`. Open `url`
  in the browser, poll `GET /api/models/oauth/status/:attempt` every 2 s (`waiting`, `failed`, or
  finished), then refetch `/api/models`. Cancel with `DELETE /api/models/oauth/:attempt`.
- `PUT /api/models/selection` with a `ModelSelection` `{connectionId, modelId, effort}` picks the model.
  Default `effort`: `medium` if the model has it, else its first.

## Activity and cost

- `GET /api/trust/entries` returns `{entries, next}`, the record of what the agent did and why; `GET /api/usage/work` the cost.

## Separate chats (bots)

The owner can have several chats. The main chat is "My Agent"; each other chat is a **bot**.
They share one `threadId`, memory and apps, but each has its own messages.

- `GET /api/state` returns `bots: Bot[]` (type `Bot` in `reference/nod/bots.ts`: `id, name, job, status,
  question, lastMessage, latestReply`). Its `messages` hold the **main chat only**. `turns` holds every
  chat's turns; a turn with `botId` belongs to that bot.
- `GET /api/bots/:id/messages?before=<createdAt>&beforeId=<id>` returns `{messages, hasMore}`, oldest
  first, 60 at most. Without parameters it returns the newest page. Load it when that chat opens and
  again on each state refresh while it is open.
- To send to a bot, add `botId` to the body of `POST /api/messages`. Leave it out for the main chat.
- `POST /api/bots` JSON: `{"name": "..."}` only (the body is strict: no other fields). It returns the new
  `Bot` and adds a first greeting message to that chat itself. Errors are `{"error": "..."}` with a text
  written for owners: 400 for a bad name, 409 when the name is taken (without case; `Nod` is always taken)
  or when no model is connected. The name rules are `botName` and `botNameLimit` (24) in Nod's
  `src/shared/bot-profile.ts`.
- `POST /api/thread/stop` `{botId}` stops one bot; `{}` stops the main chat; `{all: true}` stops all.
- `delta` events with `botId` belong to that bot's chat.

## My apps (`/my-apps`)

My apps is a separate small service on the same PC. The phone reaches it at
`<server address>/my-apps/api/...` with the same access key as Nod (`Authorization: Bearer <token>`).
The contract is `../miniapps/SPEC.md` and `../miniapps/SPEC-2.md`.

| Call | Answer |
| --- | --- |
| `GET /my-apps/health` | `200 { "ok": true }` when the service is up |
| `GET /my-apps/api/apps` | `{revision, apps: [{id,name,icon,description,version,createdAt,updatedAt,itemCount,appears,refreshedAt}]}` newest change first |
| `GET /my-apps/api/apps/:id` | the same fields plus `html`, `actions`, and `revision` |
| `PATCH /my-apps/api/apps/:id` | `{appears}` sets when the app appears |
| `DELETE /my-apps/api/apps/:id` | `{ok:true, revision}` |
| `GET /my-apps/api/apps/:id/items` | `{revision, items}` oldest first |
| `POST /my-apps/api/apps/:id/items` | `{id?, collection, fields}` gives `201 {item, revision}`; sending the same `id` again returns the existing item |
| `PATCH /my-apps/api/apps/:id/items/:itemId` | `{fields}` merges the top level; a `null` value removes a field |
| `DELETE /my-apps/api/apps/:id/items/:itemId` | `{ok:true, revision}` |
| `POST /my-apps/api/apps/:id/pictures` | raw image bytes (`image/jpeg`, `image/png` or `image/webp`, at most 1.5 MB); gives `{id, reference: "picture:<id>"}` |
| `GET /my-apps/api/apps/:id/pictures/:pictureId` | the picture bytes with their content type |
| `GET /my-apps/api/changes?since=<revision>` | waits up to 25 seconds; gives `{revision}` as soon as it is above `since` |
| `GET /my-apps/api/reminders` | `{revision, reminders}` with `appName` and `appIcon` for a reminder that belongs to an app |
| `DELETE /my-apps/api/reminders/:id` | `{ok:true, revision}` |
| `GET /my-apps/api/layout` | `{revision, layout: {tabs, hidden}}` |
| `PUT /my-apps/api/layout` | `{layout, revision}`; `409` when the layout changed since that revision |

Errors are JSON `{ "error": "text for people" }`. A `401` from My apps does not sign the phone out
of My Agent: it means the PC side does not know this phone's access key yet. A `404`, a `502` or an
HTML answer means My apps is not set up on this PC yet; a `404` for one app while `GET
/my-apps/health` answers `200` means that app was deleted on the PC, so the phone says "This app was
deleted on your PC." and removes it from the saved copy. Pages, data, reminders and layout are
cached per server address for offline reading (the notification sync also saves fetched reminders);
changes without a connection are refused and nothing is queued.

Every phone call uses the prefix `/my-apps/api` once, from one place in the client. For
`POST /my-apps/api/apps/:id/pictures` the phone first makes the chosen picture smaller: longest side
1600 pixels, JPEG, at most 1.5 MB, and no location data; it lowers the quality in steps until the
picture fits.

The page runs in a sandboxed frame that allows scripts and forms only, under a CSP that allows
scripts by hash only (no `'unsafe-inline'` in `script-src`). Each JavaScript script starts with a
guard that makes the WebRTC names permanently `undefined`, and the hash covers guard plus script.
Data blocks such as `application/json` stay as they are. Forms cannot send anything (`form-action
'none'`). Inline handlers like `onclick="..."` do not run and the app shows a notice.

Reminders are local notifications. The phone asks for notification permission the first time an
upcoming reminder exists while the app is in front (also from the foreground sync, never from the
background task) and only after the question was shown. On the first sync of a process with the app
in front it schedules every reminder again, because a force stop can drop Android alarms while the
scheduled list still shows them. Reminders are still listed when permission is missing, and when
the phone cannot ask again a line with a button opens the phone's notification settings.

The mock server has these routes under `http://localhost:4311/my-apps` with the same token, plus
`POST /mock/my-apps/add-item` with `{ "name": "..." }` to imitate the assistant adding a shopping
list item (the mock also serves plain `/mock/my-apps/add-item` outside `/my-apps`).
