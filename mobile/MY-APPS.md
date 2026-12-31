# My apps and reminders in the phone app

STRICT SCOPE: only change files inside this folder. Never read or change any `.env` file. Do not run any adb command,
do not start an emulator, do not start or stop Docker containers. No TODO or FIXME comments, no placeholders. UI text
in English. Alerts go through `src/lib/alert.ts` (`FIXES-4.md` explains why).

**`../miniapps/SPEC-2.md` belongs to this job as much as `SPEC.md`: layout of the tabs, appearing times, buttons that start
the assistant, pictures, links, starters. Where they differ, `SPEC-2.md` wins.**

Read first: `../miniapps/SPEC.md` completely (the contract; "Phone API", "Page contract", "Phone app" and "Reminders on
the phone" are your job), `../miniapps/README.md` and `../miniapps/example/shopping-list.html` (read only), `API.md`,
`DESIGN-DIRECTION.md`, and the screens `library.tsx`, `apps.tsx`, `settings.tsx`.

**Packages:** only with `npx expo install`: `react-native-webview`, `expo-notifications`, `expo-task-manager`,
`expo-background-task`. Nothing else. `expo-notifications` is for **local** notifications only: no push token call, no
Firebase file. After `npx expo prebuild --platform android` list in the report every permission and receiver the
merged manifest gained; remove what local notifications do not need, with a config plugin.

**Address:** the service is at `<server address>/my-apps/api/...` with the same access key as Nod. Reuse the request
code in `src/api/client.ts` (time limits, sign-in errors, no redirects). A 401 from My apps must **not** sign the owner
out of My Agent: it means the PC side is not set up with this key. A 404, 502 or an HTML answer from the address means
"not set up on this PC yet".

**Names:** the existing "Apps" screen (connected services) stays. The new one is always called "My apps".

**Pure parts in `src/lib/`, each with tests in `tests/`:** building the host page (escaping of `srcdoc`, CSP first,
bridge before the page's own code, a page that contains `</script>`, quotes, a doctype or its own CSP), checking and
answering bridge messages, turning reminders into dated notifications (weekly days, month ends, leap day, clock
change, past times, limits, stable identifiers), comparing the wanted and the scheduled notifications, choosing which
chat messages to announce, reading My apps answers.

**The bridge:** the page's calls reach the app, the app calls the API and answers with the same id. Answers go to the
host page with `injectJavaScript`, always through `JSON.stringify` with `<`, U+2028 and U+2029 escaped, never by joining
text. Data that arrives for an app that is no longer open is dropped. Each call has a time limit so the page's promise
always ends.

**Offline:** list, page and items are kept in a file like the state cache, for this server address only, and deleted
on sign-out. Changes without a connection are refused with a clear text; nothing is queued.

**Live:** while a My apps screen is open and the app is in front, wait on `/api/changes`; growing pauses after an
error; stopped on leaving the screen, in the background and on sign-out. When the page's `version` went up, load the new
page, but not while the owner is typing in it: show "Updated. Reload" instead.

**Reminders and messages:** one module owns all notification work. The background task is defined at module level in the
entry path so that Android can start it without the screens. It reads the session itself, ends within 25 seconds, and
never throws. Sync runs one at a time. When the PC cannot be reached, the scheduled reminders stay as they are. The app
must behave well when notification permission is missing: reminders are still listed.
In the "My apps" screen, add a "Reminders" part under the apps: text, when, app; delete with a confirmation.
The mark for "seen in the app" uses what `AppProvider` already knows; do not make a second truth.

**Design:** the same look as the rest: `src/theme/tokens.ts`, `src/components/ui.tsx`, light and dark, touch targets of
48 or more, screen reader labels, empty state with `EmptyArt`, no new colours. The page fills the screen under a slim
bar. While it loads show a calm loading state, not a white flash in dark mode.

**Also:** `settings.tsx` shows a fixed "version 1.1.0": show the real version from `expo-constants`. Version of the app
**1.4.0**, versionCode **7**. Describe My apps in `README.md` and `API.md` in simple English.

**Mock server (`dev/mock-server.mjs`):** add the My apps API under `/my-apps` with the example shopping list, two
reminders (one of them two minutes from the start of the server, once) and a `POST /mock/my-apps/add-item` to imitate
the assistant, so that everything can be tried on an emulator.

Verify: `npm run typecheck`, `npm test`, `npx expo-doctor` when it works offline, `npx expo prebuild --platform android`,
and a release build with Gradle as `README.md` describes. As your very last action write `.phase8_report.md`: changed
files, exact results of the checks, manifest changes, and what you could not check.

Another worker is building `../miniapps` right now, so `README.md` and `example/` there may not exist yet. The two SPEC
files are the contract. When the example is still missing at the time you write the mock server, write your own small
page for it that follows the page contract.
