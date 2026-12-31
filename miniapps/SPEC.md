# My apps: small apps the assistant builds

## Why

The owner says "make me a shopping list app". The assistant builds it, it stays in **My apps** on the phone and opens
there. The owner and the assistant work on the same data: the owner ticks an item, the assistant sees it; the owner
says "add milk" in chat, it appears in the app. The assistant can remind the owner, as a phone notification.

## Shape

```
phone app --HTTPS, access key--> Tailscale address --+-- /          Nod (unchanged)
                                                     +-- /my-apps   miniapps service (this folder)
Nod (assistant) --MCP, its own key--> http://host.docker.internal:4320/mcp
```

Not chosen: changing Nod (its automatic updates would break) and plain HTML files (they keep no data).

- One Node 24 process, **no npm packages**, `node:http` and `node:sqlite`, started from source in the stock Node
  image. TypeScript is not needed: plain `.mjs` with JSDoc types.
- One SQLite file in a Docker volume (`/data/my-apps.db`, WAL, `foreign_keys` on, schema version in `user_version`).
- Listens on 4320 inside the container; Docker publishes it on `127.0.0.1` only.
- Settings only from the environment; the process refuses to start when one is missing or malformed:
  `PHONE_KEY_SHA256` (64 hex: the SHA-256 of the phone's access key, so this service never holds that key),
  `MCP_KEY` (at least 32 characters), `PORT` (default 4320), `DATA_FILE` (default `/data/my-apps.db`).
- Every route except `GET /health` needs `Authorization: Bearer`. The phone key opens only `/api/*`; `MCP_KEY` opens
  only `/mcp`. Compare SHA-256 digests with `timingSafeEqual`. No CORS headers. Requests with an `Origin` header are
  refused (403): neither caller is a browser page. Keys, app data and HTML are never logged.
- Every path also works with the prefix `/my-apps` (the Tailscale path), for `/api/*` and `/health` only, not `/mcp`.
- Bodies: JSON, at most 2 MB (413 above). Unknown fields are refused with a clear text. Errors are
  `{"error": "text for people"}` with 400, 401, 403, 404, 405, 409, 413 or 500 (500 has a general text).
- Stops cleanly on SIGTERM.

## Data

- **App**: `id` (uuid), `name` (1 to 40 characters, unique without case), `icon` (one emoji), `description` (0 to 200),
  `html` (1 byte to 512 KB), `previousHtml` (for undo), `version` (goes up with each HTML change), `createdAt`,
  `updatedAt`. At most 100 apps.
- **Item**: `id` (uuid), `appId`, `collection` (`[a-z][a-z0-9_-]{0,39}`), `fields` (JSON object, at most 16 KB),
  `createdAt`, `updatedAt`. At most 5000 per app. Deleting an app deletes its items and reminders.
- **Reminder**: `id`, `appId` or null, `text` (1 to 200), `date` (`YYYY-MM-DD`, first day), `time` (`HH:mm`),
  `repeat` (`none`, `daily`, `weekly`, `monthly`), `days` (for weekly only: 1 to 7 different numbers, 1 is Monday),
  `createdAt`. Times are the clock on the owner's phone; no time zones are stored. Real calendar dates only. At most 100.
- `revision`: one number for the whole store that goes up in the same transaction as every change.

## Phone API (`/api`)

| Call | Answer |
| --- | --- |
| `GET /api/apps` | `{revision, apps: [{id,name,icon,description,version,createdAt,updatedAt,itemCount}]}` newest change first |
| `GET /api/apps/:id` | the same fields plus `html`, and `revision` |
| `DELETE /api/apps/:id` | `{ok:true, revision}` |
| `GET /api/apps/:id/items` | `{revision, items}` oldest first |
| `POST /api/apps/:id/items` `{id?, collection, fields}` | `201 {item, revision}`; with an `id` that exists in the same app, the existing item (safe retry) |
| `PATCH /api/apps/:id/items/:itemId` `{fields}` | `{item, revision}`; merges the top level, a `null` value removes a field |
| `DELETE /api/apps/:id/items/:itemId` | `{ok:true, revision}`, also when it is already gone |
| `GET /api/changes?since=<revision>` | waits up to 25 seconds, answers `{revision}` as soon as it is above `since`, else the same number |
| `GET /api/reminders` | `{revision, reminders}` with `appName` and `appIcon` when it has an app |
| `DELETE /api/reminders/:id` | `{ok:true, revision}` |

An item is only reachable through its own app. At most 20 waiting `changes` calls (the oldest is answered early).

## MCP (`POST /mcp`)

Streamable HTTP, stateless, JSON answers (no SSE, no session id; `GET` and `DELETE` answer 405). Supports `initialize`
(echo the client's protocol version when it is one we know, otherwise our newest), `notifications/*` (202, empty),
`ping`, `tools/list`, `tools/call`; other methods: JSON-RPC error -32601. `initialize` returns `instructions`: when to
use My apps, how an app is built (the page contract below), and "read the data with items_list before you answer about
it". Tool failures are `isError: true` with a text the model can act on. Results are compact JSON text.

| Tool | Input | Hints |
| --- | --- | --- |
| `apps_list` | none | read only |
| `app_get` | `appId` | read only |
| `app_create` | `name, icon, description?, html` | |
| `app_update` | `appId, name?, icon?, description?, html?` | |
| `app_undo` | `appId`: swaps the page with the one before | |
| `app_delete` | `appId` | destructive |
| `items_list` | `appId, collection?, limit? (1-500, default 200), offset?` returns also `total` | read only |
| `items_add` | `appId, collection, items: [fields, ...]` 1 to 100, all or none | |
| `items_update` | `appId, changes: [{itemId, fields}]` 1 to 100, all or none | |
| `items_remove` | `appId, itemIds` 1 to 100 | destructive |
| `reminder_set` | `text, date, time, repeat?, days?, appId?` | |
| `reminders_list` | none | read only |
| `reminder_cancel` | `reminderId` | |

All tools set `openWorldHint: false`. Every tool has a JSON schema with descriptions and `additionalProperties: false`.
`app_create` and `app_update` check the page: refuse external `src`, `href` to stylesheets, `@import`, `fetch(`,
`XMLHttpRequest`, `localStorage`, `sessionStorage`, `indexedDB`, `<iframe`, `<form action`, and say what to use instead.
This check only helps the model; the phone enforces the limits.

## Page contract (what the assistant writes)

One HTML document: inline CSS and JavaScript only, no network, no external files. Images as `data:` or inline SVG. The
phone puts this in before the page runs:

```js
window.myApp = {
  items(collection)            // Promise<[{id, collection, createdAt, updatedAt, ...fields}]>
  add(collection, fields)      // Promise<item>
  update(id, fields)           // Promise<item>, merges; null removes a field
  remove(id)                   // Promise<void>
  onChange(callback)           // called when the data changed, also by the assistant; returns a function to stop
}
```

Fields named `id`, `collection`, `createdAt`, `updatedAt` are refused in `fields`. The phone also sets the CSS
variables `--bg, --surface, --ink, --muted, --line, --accent, --on-accent, --danger, --radius, --font`, for light and
dark, and the attribute `data-theme` on `<html>`. Pages use them, fit a 360 px wide screen, have touch targets of 48 px
or more, show text from data with `textContent` (never `innerHTML`), show an empty state, and use `dir="auto"` on text
the owner types.

## Phone app

- **My apps** screen (from the menu, and as a row in Library): list with icon, name, description, count of items; empty
  state with an example sentence that opens the chat with it typed (not sent); delete with a confirmation.
- **App** screen: full height page under a slim bar (back, icon and name, menu: "Ask to change", "Delete").
  "Ask to change" opens the main chat with `Change the app "<name>": ` typed.
- When `/my-apps/health` does not answer 200 the screen says that My apps is not set up on this PC yet: open
  "Start My Agent" on the PC once, and "Connect phone" if the phone uses a local address.
- The page is **untrusted**. `react-native-webview` gets one HTML text (never a URL): a small **host page** made by the
  app, which holds the page in `<iframe sandbox="allow-scripts allow-forms" srcdoc="...">`. Two reasons: Android lets a WebView
  navigate when the app's answer to `onShouldStartLoadWithRequest` takes longer than 250 ms, so a page could carry data
  away in an address; a sandboxed frame without `allow-top-navigation` cannot move the top page, and the host's
  `frame-src 'none'` stops the frame itself from going to an address. The host and the page both start with this CSP,
  before anything of the page: `default-src 'none'; script-src <hashes>; style-src 'unsafe-inline'; img-src data:
  blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri
  'none'`, and `x-dns-prefetch-control: off`. No CSP rule stops WebRTC, and a nested `srcdoc` frame has a fresh window,
  so scripts run **by hash only**: the app puts a guard at the start of each page script that removes the WebRTC names
  for good, and lists only those hashes. Inline handlers such as `onclick="..."` therefore never run. Forms are allowed
  because without that the `submit` event never comes; `form-action 'none'` stops them from sending anything.
  All navigation is also refused in the app; no file access, no DOM storage,
  no cookies, no geolocation, no new windows, no downloads, no media capture, incognito, no mixed content, no debugging
  in release. The access key never enters the page or its messages.
- The bridge takes messages only from the open page, checks each one (known method, types, sizes), works only on the
  open app's id, allows at most 20 calls at a time, and answers with ids. Page errors show a small notice with "Ask to
  fix it", which opens the chat with the error text typed.
- Data and pages are cached so an app opens without a connection, read only, with a clear notice.
- While My apps is open the phone waits on `/api/changes`; not in the background.

## Reminders on the phone

- `expo-notifications` local notifications, channel "Reminders" (high importance). The phone fetches `/api/reminders`
  when the app starts, comes to the front, `revision` changes, the assistant finishes a reply, and in a background task
  (`expo-background-task`, about every 15 minutes, network needed), then makes the scheduled notifications equal to
  that list. A reminder already on the phone rings on time also when the PC is off.
- A pure function turns a reminder into the next times (up to 32 ahead per reminder and 200 in all for repeating ones,
  as dated notifications, soonest first; a monthly one on day 31 rings on the last day of a shorter month). Identifiers
  hold the reminder id and time, so a second sync changes nothing. Passed ones are not scheduled.
- Exact alarms: `USE_EXACT_ALARM` (this app is not on Google Play) and `SCHEDULE_EXACT_ALARM` up to Android 12.
- The same background task looks at `/api/state` and shows a notification "My Agent" for assistant messages that
  arrived since the last look and were not seen in the app, at most one per chat, with the start of the text. Channel
  "Messages". Never for what was already on screen, never for the first look after signing in.
- Notification permission is asked the first time there is a reminder, or from Settings, not at first start. Settings
  gets "Notifications": state, a button to allow, and switches for Reminders and Messages.
- Tapping a reminder opens its app (or the main chat), tapping a message opens that chat. Signing out cancels all and
  stops the task. The access key stays in SecureStore and must be readable by the task while the phone is locked.

## Done means

Unit tests and an end-to-end test against the running service; a real chat with the assistant that makes a shopping
list app, adds an item by chat and sets a reminder; the emulator shows the app, a tick on the phone is seen by the
assistant, and the reminder rings with the server stopped.
