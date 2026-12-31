# My Agent for Android

An Expo SDK 58 (React Native, TypeScript strict, expo-router) Android app for Nod's API, plus a
dependency-free mock server and unit tests. Everything here lives in this folder.

```
src/app/            screens (expo-router): index (Chat), feed, ideas, goals, library,
                    goal/[id], message, artifact, connect, apps, my-apps, my-app/[id],
                    memory, model, activity, settings
src/notifications/  all notification work: channels, reminders, messages, settings, background task
src/api/            API client (expo/fetch), session (SecureStore), contract types
src/lib/            pure logic: sse, streams, outbox, payloads, chat-state, markdown, address,
                    direction, format, trust, status, ideas, ids
src/state/          AppProvider (session, SSE loop, queue, cache), stream store
src/components/     shared UI, Composer, MessageView, PresentationCard, Markdown, Ring, bars
src/theme/          colour roles, type scale, ThemeProvider (system / light / dark)
dev/mock-server.mjs local mock of the Nod API on port 4311
tests/              Node test runner unit tests (real code, no mocks of it)
plugins/            withLocalhostCleartext: network security config for localhost only
```

## Requirements

- Node.js 24 or newer (tests use Node's built-in TypeScript type stripping) and npm.
- Android Studio with the Android SDK at `%LOCALAPPDATA%\Android\Sdk`, including platform tools
  (for `adb`). The JDK bundled with Android Studio at
  `C:\Program Files\Android\Android Studio\jbr` is enough; no other Java is needed.
- A phone with USB debugging (or an emulator) to install the APK.

Run every command below in **PowerShell** from this folder:

```powershell
cd "$HOME\Desktop\My Agent\mobile"   # adjust to the folder that holds this README
```

## 1. Install packages

```powershell
npm install
```

## 2. Run the checks

```powershell
npm test                 # 234 unit tests (node --test "tests/*.test.ts")
npx tsc --noEmit         # TypeScript strict typecheck of the app
npx expo-doctor          # 20 project checks
```

Optional bundle check (writes `dist/`):

```powershell
npx expo export --platform android
```

If `expo export` stops with `hermesc.exe ... exited with non-zero code: 6` and "permission denied"
for a file in `%TEMP%`, point the tools at a temp folder inside this project and run it again:

```powershell
New-Item -ItemType Directory -Force .tmp | Out-Null
$env:TEMP = "$PWD\.tmp"
$env:TMP  = "$PWD\.tmp"
npx expo export --platform android
```

## 3. Start the mock server (terminal 1)

```powershell
npm run mock
```

It listens on port 4311 on all interfaces, needs the bearer token `mock-token-4311`, and follows
`API.md`. Check it from a second PowerShell window:

```powershell
Invoke-RestMethod http://localhost:4311/api/state -Headers @{ Authorization = "Bearer mock-token-4311" } |
  Select-Object threadId, hasEarlierMessages
```

Any other token (or none) answers `401 {"error":"Wrong access token."}`.

### What to type in chat to play each scenario

| Message contains | What the mock plays |
| --- | --- |
| anything else | streamed reply with multi-byte text split mid-character, live steps, markdown (code, table, link) |
| `work` or `goal` or `plan` | steps, a work card that finishes |
| `approve` | an approval card: body, reason, Approve and Decline, both locked after a tap |
| `question` | a question with single choices; add `multiple` for multiple choices |
| `signin` or `sign in` or `connect` | a sign-in link card with one button |
| `card` or `compare` | rich cards (items, facts, compare, chart, schedule and others) |
| `drop` | the stream is cut mid-reply; the app reconnects with backoff |
| `error` | the turn fails with an error message |
| `no model` | `503` no model connected (the app offers the Model screen) |

My apps: the mock server also serves the My apps service under `/my-apps`: one shopping list app
with two items, and two reminders (one two minutes after the server starts, once, and one weekly).
Open **My apps** from the menu or from a row in Library. To imitate the assistant adding an item
from chat, call `POST /mock/my-apps/add-item` with `{ "name": "Coffee" }` and the app updates by
itself. The drawer shows the app in its tab only while its time window matches. The page uses the
bridge `window.myApp` from the My apps contract, so ticking an item on the phone is saved on the
mock server.

Attachments: use the paperclip (photo or file) or the microphone (voice, with timer and cancel).
Seed data includes messages, a finished schedule run, tasks, a library of files, five connected apps
for the greeting orbit (Gmail, Google Calendar, Google Drive, Slack and Notion, each with a logo on
`/api/apps/<slug>/logo`), memory notes by area, an OpenAI model chosen and OpenRouter waiting for
sign-in, trust entries, usage and an owner name for the avatar initial. In Apps, connecting `n8n`
answers with an error so you can try "Ask in chat". Set `MOCK_EMPTY=1` to start with empty feed,
goals, library and memory (for the empty pages and the greeting without apps); add `MOCK_NO_APPS=1`
to start with no connected apps, or `MOCK_OWNER_NAME=` to start with no owner name.

## 4. Build the debug APK

```powershell
npx expo prebuild --platform android
cd android
$env:JAVA_HOME    = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
.\gradlew.bat assembleDebug
cd ..
```

The debug APK is written to:

```
android\app\build\outputs\apk\debug\app-debug.apk
```

`npx expo prebuild --platform android` regenerates `android/` (it is ignored by git) and applies the
local config plugins. `withLocalhostCleartext` writes `res/xml/network_security_config.xml`: cleartext
HTTP is allowed only for `localhost` and `127.0.0.1`, every other host needs HTTPS. `withNotifications`
adds `USE_EXACT_ALARM` and keeps `SCHEDULE_EXACT_ALARM` up to Android 12. It removes the Firebase
messaging service (`ExpoFirebaseMessagingService` and `FirebaseMessagingService`), the
`FirebaseInstanceIdReceiver` receiver and the permissions `c2dm.permission.RECEIVE` and
`BIND_GET_INSTALL_REFERRER_SERVICE` with `tools:node="remove"`, because library manifests merge
later and the app sends no push messages. The QR scanner's Firebase pieces stay. Edge-to-edge is
on by default in SDK 58.

### Standalone APK (no Metro needed)

A debug APK loads its JavaScript from the Metro dev server. For an APK that runs on its own, build
the release variant, which bundles the JavaScript and is signed with the debug keystore:

```powershell
cd android
$env:JAVA_HOME    = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
.\gradlew.bat assembleRelease
cd ..
```

Output: `android\app\build\outputs\apk\release\app-release.apk`.

## 5. Install on the phone

Connect the phone by USB, unlock it, accept the USB debugging prompt, then:

```powershell
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb devices
& $adb reverse tcp:4311 tcp:4311
& $adb install -r .\android\app\build\outputs\apk\release\app-release.apk
```

`adb reverse` makes `localhost:4311` on the phone reach port 4311 on this PC. Repeat it after each
reconnect or emulator restart (the emulator works the same way). For a phone on Wi-Fi without USB,
run Nod (or the mock) on the PC and use its HTTPS public address instead.

### Installing the debug APK instead

The debug APK needs Metro for its JavaScript. Either build and launch in one step (needs a connected
device or emulator):

```powershell
npx expo run:android
```

or start Metro yourself and forward its port:

```powershell
npx expo start                 # terminal 2, leave running
& $adb reverse tcp:8081 tcp:8081
& $adb install -r .\android\app\build\outputs\apk\debug\app-debug.apk
```

With the mock server, also run `adb reverse tcp:4311 tcp:4311`.

## 6. First run

1. The Connect screen opens. Enter:
   - Server address: `http://localhost:4311`
   - Access token: `mock-token-4311`
2. Tap **Connect**. The Chat screen opens with the seed conversation.
3. Wrong token shows "Wrong access token." from the server (or the app's own wording when there is
   no answer). A non-HTTPS address that is not `localhost`/`127.0.0.1` is refused before any
   request. When the PC cannot be reached the app says so and keeps the saved chat readable.

The token is stored with `expo-secure-store` and is only sent in the `Authorization` header. It is
never logged, never put in a URL, and never shown on screen (the Connect field has a show/hide
toggle for typing only).

## My apps and reminders

- **My apps** lists the small apps My Agent builds for you, with icon, name, description, item count
  and the times an app appears. The assistant and you use the same data. Tap an app to open its
  page full height under a slim bar (back, icon and name, menu: Ask to change, Delete).
- A page runs in a sandboxed frame (`allow-scripts allow-forms`) inside a host page made by the app.
  The page can only use `window.myApp` (`items`, `add`, `update`, `remove`, `onChange`, `info`, `run`,
  `picture`, `addPicture`, `open`). Every call gets an answer with the same id. `run`, `open` and
  `addPicture` wait for the owner without the 20 second limit while a sheet or the picture picker is
  open. A second `run` or `open` while a sheet or a run is open is refused with "Finish the open
  question first.", and an open question is answered with "not sent" when the screen closes. A
  remembered button skips the sheet only when the page sends no note and the rate limit allows it;
  the decision is claimed before the first await, so concurrent calls cannot race it. Item ids must
  be UUIDs and action ids follow the pattern of SPEC-2. A reply for an old page document is dropped
  after a reload, and an oversized call gets an error reply so the page's promise ends.
- Scripts run by hash only. Each JavaScript script in the page starts with a guard that makes
  `RTCPeerConnection`, `webkitRTCPeerConnection`, `RTCDataChannel` and `RTCIceTransport` permanently
  `undefined`; the hash covers guard plus script. Data blocks such as `application/json` stay
  untouched. One tag walker skips comments and raw-text elements such as `script`, `style` and
  `textarea`. If the page cannot be read safely, its scripts get no hash and do not run, and the
  app shows "This app could not be read safely, so its scripts did not run." Inline handlers like
  `onclick="..."` do not run; the app then shows "This app uses an old kind of button. Ask to fix
  it." Forms work and cannot send anything out (`form-action 'none'`).
- Pictures the page adds are made smaller by the phone first: longest side 1600, JPEG, at most 1.5 MB,
  without location data.
- Pages, items, reminders and layout are saved for the current server address through one write
  queue. The notification sync also saves the reminders it fetched, so reminders show on the phone
  offline. Without a connection the saved app opens read only with a clear notice; changes are
  refused, nothing is queued. My apps shows one offline bar with the saved-apps sentence and one
  button; with no saved apps it says "This phone has no saved apps yet. Connect to your PC to load
  them." A deleted app says "This app was deleted on your PC." and is removed from the saved copy.
  A 401 wrong-key answer is shown as the wrong-key text, not as "not set up". Signing out deletes the
  saved copy.
- My apps shows the apps first, then the **Reminders** part, then the **Start with** list. The
  Reminders part lists reminders from the server with text, time and app (when nothing is known yet
  it says "Reminders appear when your PC is reachable.", never "No reminders yet"); deleting one asks
  first. Tapping a reminder notification opens its app (or the main chat). A repeating reminder
  never rings before its first date, and every repeating reminder keeps its next time under the
  200-time cap. When notifications are off and the phone cannot ask again, it shows one line and a
  button that opens the phone's notification settings. When a reminder could not be set, it says
  "Some reminders could not be set on this phone." and the next sync tries again.
- Reminders use the phone's clock at the last sync, so after a time-zone change they follow the new
  time only at the next sync.
- The **Start with** list in My apps and Ideas types a full request in the chat message box (it is
  not sent until you press send). Requests that need a connected app or the web say so.
- **Notifications** in Settings shows the permission state, a button to allow notifications (or a
  button that opens the phone's notification settings when the phone cannot ask again) and switches
  for Reminders and Messages. Permission is asked the first time an upcoming reminder exists while
  the app is in front, from the sync too, and never from the background task or at first start; the
  phone decides with `canAskAgain`, and the question counts as asked only after it was shown, also
  when it was asked from Settings. Reminders are still listed when permission is missing. On the
  first sync of a process with the app in front, every reminder is scheduled again, because a force
  stop or deep sleep drops Android alarms while the notification list still shows them. A background
  task (about every 15 minutes) syncs reminders and announces new replies once per chat. A chat is
  marked "seen in app" only while that chat is open on the screen and the app is in front, so a
  reply that arrives on another screen is still announced. Signing out cancels and dismisses every
  notification, and a sync that was already running stops before it schedules or writes a key back.

## Notes

- `tests/` and `reference/` are outside the TypeScript project (`tsconfig.json` excludes them);
  tests run with `node --test` and import the real files in `src/lib`.
- The app icons and splash images in `assets/` come from the brand files in `brand/`
  (`icon.png`, `adaptive-icon.png`, `monochrome-icon.png`, `splash-icon.png` and `splash-icon-dark.png`).
- Screens behind the avatar: Apps, Memory, Model, Activity, Settings. Theme is system, light or dark
  and is remembered.
