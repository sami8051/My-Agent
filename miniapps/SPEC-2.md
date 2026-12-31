# My apps, part 2: everything the owner knows from Muse

Extends `SPEC.md`, which stays valid. The owner asked for all that Meta's Muse offers for its small apps ("Spaces"). What
Meta and two people who use it describe, and what we do:

| In Muse | Here |
| --- | --- |
| Made and changed by talking | `app_create`, `app_update`; also `app_undo`, which Muse does not mention |
| Tick, note, edit inside the app, saved | the bridge |
| Pin to the side menu, move into the main tabs, swap any time | **Layout** |
| Hide | **Layout** |
| Choose when it appears, such as a planner on workdays and weekend plans on Saturday | **Appearing** |
| Connected apps keep it up to date in the background | **Fresh data** |
| A button in the app starts work by the assistant | **Buttons** |
| A one-line result in chat, the details in the app | **Fresh data**, and the "Messages" notification |
| Shopping hub, school board, music tracker, wedding planner, trivia, podcast studio, order tracker, client hub, trip planner, mood board | **Starters**, **Pictures**, **Links** |

Not in Muse either: sharing with others. Not here: Bluetooth devices. On the PC, My apps open in the Windows app (`../windows-app/DESIGN.md`).

## Layout

One record for the store: `{tabs: [entry, ...], hidden: [appId, ...]}`. An entry is `feed`, `ideas`, `goals`, `library` or
`app:<uuid>`. `tabs` holds 0 to 12 different entries in order; the phone shows Chat first and then the first four entries
that appear now. Every app that is neither in the visible tabs nor hidden is in the menu. A built-in screen outside the
visible tabs is in the menu too, so nothing can get lost. An app cannot be in both lists. Default:
`{tabs: ["feed","ideas","goals","library"], hidden: []}`. Deleting an app takes it out. Changes raise `revision`.

- Phone: `GET /api/layout` and `PUT /api/layout` with the whole record and the `revision` it was read at; 409 when the
  layout changed since (its own number, not the number for the whole store).
- MCP: `layout_get` (read only) and `app_place {appId, place: "tab" | "menu" | "hidden", position?}`.
- Hidden apps keep working: the assistant still reads and fills them, and their reminders ring.

## Appearing

An app has `appears`: null (always) or `{days: [1-7, ...], from?: "HH:mm", to?: "HH:mm"}`; `from` and `to` come together
and may pass midnight (the part after midnight belongs to the day it started). It is decided by the phone's clock with a
pure function and looked at again when it changes, not only at start. Outside its time an app is not in the tabs or the
menu, but "My apps" always lists it, with its times, and it can be opened there. Set with `app_create` and `app_update`
(`appears`), and on the phone with `PATCH /api/apps/:id {appears}`.

## Buttons that start the assistant

- An app has up to 10 `actions`: `{id: "[a-z][a-z0-9_-]{0,29}", label: 1-40 characters, prompt: 1-1000 characters}`, given
  with `app_create` and `app_update` (the list is replaced as a whole). The phone gets them with `GET /api/apps/:id`.
- The page calls `myApp.run(actionId, note?)`, `note` up to 300 characters. It never gives the prompt itself. The promise
  ends with `{sent: true}` or `{sent: false}` when the owner says no.
- Such a message counts as the owner's own words for the assistant, and the page is untrusted. So the phone always shows a
  sheet of its own first, with the label, the full prompt and the note, and "Send" and "Cancel". "Don't ask again for this
  button" exists only when there is no note; it holds for this app, this action and exactly this prompt, and is
  forgotten when the prompt changes. Remembered buttons run at most once in 30 seconds and six times in an hour; above
  that the sheet comes back.
- The message goes to the main chat through the normal way of sending (`outbox.ts`): `[<app name>] <prompt>` and, when
  there is one, a line `Note from the app: <note>`. The app shows "Working" until that turn ends, and new data arrives by
  itself. Without a connection the button says so and sends nothing.

## Fresh data

No new machinery: the assistant uses its own schedules. The guide for the model says: when an app shows data from
connected apps or the web, fill it once now, then save a schedule of your own that names the app and its id, reads only
what is new, writes with `items_add` and `items_update`, and answers in chat with one line only when something needs the
owner or changed, otherwise with nothing. Suggest how often and say what it costs before saving; twice a day is plenty for
prices. Give such an app a "Check now" button with an action that does the same. An app has `refreshedAt`, set by
`items_add`, `items_update` and `items_remove` over MCP and by a new tool `app_refreshed {appId}` for a check that found
nothing; the page reads it with `myApp.info()` (`{name, refreshedAt, theme}`) and shows "Updated ...". Reminders and
schedules are different things: a fixed text at a fixed time is `reminder_set`; anything that has to look at data first is
a schedule.

`items_list` also takes `search` (text, 1 to 100 characters, in any field value, without case) and `updatedSince`.

## Pictures

- Kept in the store: `id`, `appId`, `type` (`image/jpeg`, `image/png` or `image/webp`, checked by the first bytes), up to
  1.5 MB each, 300 per app and 500 MB in all. A field of an item holds a picture as the text `picture:<uuid>`. Deleting the
  app deletes its pictures; pictures that no item has used for 24 hours are removed (checked at start and once a day).
- Phone: `POST /api/apps/:id/pictures` (the raw bytes with their content type; body limit 1.5 MB for this route) and
  `GET /api/apps/:id/pictures/:pictureId`.
- MCP: `picture_add {appId, url}` fetches a public picture and returns the reference. Rules against misuse: only `https` on
  port 443, no user name in the address; the name is looked up once, every address found must be public (no private,
  loopback, link-local, shared 100.64/10, multicast, reserved or mapped ones, in IPv4 and IPv6), and the connection goes to
  the address that was checked, with the right TLS name; at most 3 redirects, each checked the same way; 10 seconds and
  1.5 MB in all; no cookies or keys are sent. Errors say what to do, never what an internal address answered.
- Page: `myApp.picture(reference)` gives a `blob:` address, `myApp.addPicture()` opens the phone's picture chooser and gives a
  reference or null. The phone makes the picture smaller (longest side 1600, JPEG) and removes its location data first.

## Links

`myApp.open(url)`: `https`, `tel`, `mailto` and `geo` only. The phone shows the full address in its own sheet and opens it
in the browser or the right app when the owner agrees. No "don't ask again".

## Starters

`My apps` has a "Start with" list, also when there are apps already (then below them), and Ideas gets the same group:
shopping and gifts, weekly planner, trip, school, new music and concerts, event with guests, quiz, podcast or video ideas,
orders, clients, price watch, mood board, habits. Our own words and `lucide` icons. A tap types a full, good request in the
main chat (not sent); the ones that need a connected app say so in one line.

## Also

- `apps` and `app` answers gain `appears`, `actions` (only `app`), `refreshedAt`.
- The database moves from version 1 to 2 without losing anything; a test starts from a version 1 file.
- `app_create` answers with the next steps for the model: place it if the owner asked, offer fresh data, tell the owner where
  it is.
