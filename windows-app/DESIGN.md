# My Agent for Windows

## What the owner asked for

One Windows app with the My Agent name, logo and look, like the phone app. A normal installer without PowerShell
windows, one icon to start it, everything else in the background. The user never sees Nod, n8n or Docker.

## Decision

Build on Nod's own desktop app (`nod/desktop`, Apache-2.0): Electron, its own PostgreSQL, and a private WSL 2 system for
the browser and workspace. It needs no Docker Desktop. We rebrand it at build time and never edit `../nod`, so a new Nod
version is: change the version, build, test.

Not chosen: a window around the present Docker setup (Docker Desktop stays visible), and a new interface of our own (it
would have to follow every Nod change).

```
My Agent.exe (Electron)
  +- window: Nod's web interface with our brand
  +- engine: Nod server, 127.0.0.1, new port and key at each start (unchanged)
  +- My apps service (../miniapps), 127.0.0.1:4320
  +- phone gateway, 127.0.0.1:4310  <-- Tailscale <-- phone
```

## Rules

- **Licence.** Apache-2.0 allows the change of name, not the use of Nod's or n8n's name and logo as ours. `LICENSE`,
  `NOTICE` and the third-party licences are shipped, with a line that the files were changed, and are opened from
  "Open-source licences" in About. That page is the only place that names Nod and n8n, apart from n8n as an app one can
  connect.
- **Name.** Text the user or the model reads says "My Agent". The change is made on string literals, template text and JSX
  text with the TypeScript parser, never by blind replacing. Identifiers, headers, database values, container and
  distribution names, file formats and addresses keep their value. A check fails the build when `Nod` is left in visible
  text, with a short reviewed list of exceptions.
- **Look.** The colours, type and logo of the phone app (`../mobile/src/theme/tokens.ts`, `../mobile/assets`), light and
  dark. Animated Nod figures are replaced by our mark.
- **Separate.** App id `app.myagent.desktop`, program folder `%LOCALAPPDATA%\Programs\MyAgent` (the older installer uses
  `Programs\My Agent` and holds keys), data folder `%APPDATA%\MyAgent`, own WSL distribution name, link scheme `myagent`,
  own names for the login entry and the uninstaller. It must run next to a real Nod and next to the Docker setup.
- **No calls home.** Analytics, traces and feedback to n8n are off and their screens are gone. The connection service for
  apps (Composio through n8n) stays, because connecting apps needs it, and it is named in the privacy text.
- **Updates.** Nod's update check is off: it would put Nod in our place. An own update address comes later.
- **Phone gateway.** Fixed port, loopback only. Checks the phone's bearer key in constant time, then passes the request to
  the engine with the engine's own key and host. Removes `Origin`, `Cookie`, `Authorization`, `X-Forwarded-*` and any
  `x-nod-*` header that came from outside. Streams answers (server-sent events, files) without holding them, and passes
  uploads. `/my-apps/*` goes to the My apps service. Everything that is not `/api/*` or `/my-apps/*` answers 404. While the
  engine starts it answers 503 with a text. The phone key is kept with `safeStorage`.
- **Phones** is a page in the app, see below. No console window.

## Phones ("Add phone")

In the side menu and in Settings: a list of phones and a button "Add phone".

- **Add phone** is one window with three steps that tick themselves: Tailscale on this PC (missing: "Install", signed out:
  "Sign in", both open the official installer or page), My Agent on the phone (a second, plain QR code or link for the app
  file, once there is a place for it), then the connection code. The page sees by itself when the phone has connected and
  says so with the phone's name.
- **A key for each phone.** The code holds a new random key (43 characters or more), in the format the phone app already
  reads (`{"app":"my-agent","v":1,"address","token"}`). The PC keeps only its SHA-256. An unused code ends after 10
  minutes or when the window closes. The code is covered until "Show code" is pressed, is covered again when the window
  loses the focus, and is kept out of screenshots and screen sharing (`setContentProtection`). It never goes to a log.
- **List:** name (can be changed), when it was added, last seen, "Remove". Removing works at once, also for open
  connections. The owner's present key is taken over as the first phone and can be removed like the others, so changing
  a key means: add again, remove the old one.
- Wrong keys: a growing pause per sender, and a line in the list after ten in a row.

## What makes it feel finished

From Muse and Grok Bot for Windows, and what is normal on Windows 11. "Has" is already in the Nod app and only needs our
look; the rest is ours.

| Area | |
| --- | --- |
| Install | One file, one progress window, starts by itself, no admin question except for Windows' own WSL part, which is explained in one sentence before it appears. Clean uninstall that asks whether to keep the data. |
| First run | Welcome, connect a model, add phone, choose permissions. Each step can be skipped and found again later. |
| Window | Side menu with chats and pinned My apps, chat, and a panel on the right for files, the agent's browser and work in progress. Mica background, dark title bar in dark mode, snap layouts, remembers size and place, works from 480 px width, sharp at 100 to 200 percent. |
| Search and commands | Ctrl+K finds chats, messages, files, My apps, settings and actions. Ctrl+/ lists all shortcuts. Has: Ctrl+comma, Ctrl+1 to 6, Ctrl+D dictation, Ctrl+U attach, zoom. |
| Tray | Has: state, next schedule, open, settings, turn off. Ours: "Ask", "Add phone", pause for one hour. Closing the window keeps it working and says so once. |
| Taskbar | Unread badge, progress for long work, jump list: new message, new chat, add phone. |
| Notifications | Has: replies and approvals. Ours: answer and Approve or Deny in the notification, quiet for the chat on screen, and the phone stays quiet while the PC is in use. |
| Quick bar and screen | Feature 3 of `FEATURES.md`. |
| Voice | Has: dictation, spoken replies. Live voice is feature 4. |
| This PC | Has: computer use and files, off at first. Shown on one page "What My Agent may do", with a plain sentence, the last actions and a stop shortcut. |
| My apps | The same as on the phone: list, pinning, hiding, times, opened in a sandboxed frame in the window. So they work on the PC too. |
| Look | Follow Windows, light, dark. Our colours, type and mark. Reduced motion and high contrast respected, whole app usable with the keyboard and with Narrator. |
| Start and updates | Has: starts with Windows without a window. Updates in the quiet way: downloaded, installed when idle, "Restart to update" in the menu, what is new in simple words. |
| When something is wrong | No internet, model not reachable, WSL missing, disk full: each has one sentence and one button. "Save a report" makes a file without keys or messages. |

## Order

1. Branded app that builds, installs, starts and chats with a new, empty profile (`TASK-1.md`).
2. Phone gateway, Connect phone, My apps service.
3. Independent review, then the move of the owner's data (database, vault key, files, phone key) with a copy of
   everything first. The Docker setup stays, switched off, until the owner is happy.
4. Own update address and code signing: needs the owner's decision (public place for the files, and a yearly or monthly
   cost for signing; without it Windows warns at the first start).

Also part of this app: features 10 (backup and restore, before the data move), 11 (done means done) and 12 (calm by
design) of `../FEATURES.md`.
