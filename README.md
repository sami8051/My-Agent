<p align="center">
  <img src="docs/images/hero.png" alt="My Agent on a Windows PC and an Android phone" width="100%">
</p>

<h1 align="center">My Agent</h1>

<p align="center">
  A personal AI agent that lives on your own PC and goes with you on your phone.<br>
  It remembers, works in the background, connects your apps and builds small apps for you.
</p>

<p align="center">
  <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-29362B">
  <img alt="Android" src="https://img.shields.io/badge/Android-app-7DA35A">
  <img alt="Engine: Nod 0.11.4" src="https://img.shields.io/badge/engine-Nod%200.11.4-1F9D74">
  <img alt="License: PolyForm Noncommercial" src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-29362B">
  <img alt="Status: in development" src="https://img.shields.io/badge/status-in%20development-E8923A">
</p>

<p align="center">
  <a href="#what-it-does">What it does</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#install">Install</a> ·
  <a href="#connect-your-phone">Connect your phone</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#development">Development</a>
</p>

---

## What it does

| | |
| --- | --- |
| **Chat that gets things done** | Ask in plain words. The agent plans, uses its own browser and Linux workspace, and reports back. Long jobs run as tasks. |
| **Long memory** | It keeps what you tell it about yourself, your people and your habits. You can read, change and delete every note. |
| **Your apps, connected** | Mail, calendar, files, notes and hundreds more, plus [n8n](https://n8n.io) workflows on your own PC. |
| **Builds small apps for you** | "Make me a shopping list app" gives you a working app in the chat. You and the agent share its data, and it opens on the PC and on the phone. |
| **Reminders** | Kept by your PC and shown on the phone, also when the phone is offline. |
| **Pictures and videos** | Ask in the chat. The agent writes a full professional prompt first, then uses the image or video model you chose. Daily and monthly limits, and every video needs your yes to its price. |
| **Your Chrome and your PC** | With your permission it works in your signed-in Chrome through its own extension, and with apps on the PC. |
| **Any model** | Choose the model for each chat, for example through [OpenRouter](https://openrouter.ai) or a local one. |

**Private by design.** The agent, its memory and your files stay on your PC. The phone reaches it through your own
private network. Only what a model or a connected app needs is sent to that service.

## Screenshots

### Windows

<p align="center">
  <img src="docs/images/windows-chat.png" alt="Chat on Windows with an app the agent made" width="49%">
  <img src="docs/images/windows-settings.png" alt="Settings on Windows" width="49%">
</p>

### Android

<p align="center">
  <img src="docs/images/phone-chat.png" alt="Chat on the phone" width="24%">
  <img src="docs/images/phone-app.png" alt="A shopping list app made by the agent" width="24%">
  <img src="docs/images/phone-tasks.png" alt="Tasks on the phone" width="24%">
  <img src="docs/images/phone-connections.png" alt="Connected apps on the phone" width="24%">
</p>

<p align="center"><sub>All screenshots show sample data.</sub></p>

## Install

### Download (recommended)

Download the latest pre-release from [GitHub Releases](https://github.com/sami8051/My-Agent/releases):

- **Windows (10 or 11, 64-bit, WSL 2):** download `My-Agent-Setup.exe` and `My-Agent-Runtime-win32-x64.tar.gz` into the **same folder**, plus `SHA256SUMS`.
  - Verify checksums in PowerShell: `Get-FileHash My-Agent-Setup.exe, My-Agent-Runtime-win32-x64.tar.gz` and compare with `SHA256SUMS`.
  - Run `My-Agent-Setup.exe`. **Note:** the Windows installer is currently **unsigned**, so Windows SmartScreen may show "Windows protected your PC" — choose **More info**, then **Run anyway**.
  - Start **My Agent** from the desktop. The first launch prepares its local Linux workspace and can take a few minutes.
- **Android:** download `My-Agent-1.8.7.apk`, verify its SHA-256 against `SHA256SUMS`, copy it to your phone and install it (or run `adb install -r My-Agent-1.8.7.apk`).

---

### Build from source

If you prefer to build both apps yourself (commands are for PowerShell):

### 1. Get the code

```powershell
git clone --recurse-submodules https://github.com/sami8051/My-Agent.git
cd My-Agent
```

`nod/` is the unchanged [Nod](https://github.com/n8n-io/nod) source at version 0.11.4, as a submodule. If the folder
is empty, run `git submodule update --init`.

### 2. Build the Windows app

You need:

- Windows 10 or 11, 64 bit, with WSL 2
- [Node.js 24](https://nodejs.org) and [pnpm](https://pnpm.io)
- [Docker Desktop](https://www.docker.com/products/docker-desktop/), running, only for the build
- Git for Windows and Visual Studio Build Tools
- about 20 GB of free space

```powershell
cd windows-app
node build.mjs
```

The first build takes a while. It makes `windows-app\dist\My-Agent-Setup.exe` and, beside it,
`My-Agent-Runtime-win32-x64.tar.gz`. Keep the two files in the same folder.

### 3. Install the Windows app

1. Open `My-Agent-Setup.exe`. It is not signed, so Windows may say "Windows protected your PC": choose
   **More info**, then **Run anyway**.
2. Start **My Agent** from the desktop. The first start prepares its own Linux space and can take some minutes.
3. Open **Settings > Models** and connect a model.
4. Say hello.

The app starts with Windows and keeps running in the tray, so that your phone can always reach it.

### 4. Build the Android app

You need Node.js 24 and [Android Studio](https://developer.android.com/studio) with the Android SDK and NDK.

```powershell
cd mobile
npm install
npx expo prebuild --platform android
cd android
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
.\gradlew.bat assembleRelease
```

The app is `mobile\android\app\build\outputs\apk\release\app-release.apk`. Copy it to the phone and open it, or
install it by USB:

```powershell
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" install -r app\build\outputs\apk\release\app-release.apk
```

## Connect your phone

1. Install [Tailscale](https://tailscale.com) on the PC and on the phone and sign in with the same account. It makes
   a private network between your own devices.
2. In My Agent on the PC open **Phones** and choose **Add phone**.
3. In the app on the phone tap **Scan the code on your PC** and point the camera at the screen.

Each phone gets its own key, which you can remove on the same page.

## Connect Chrome

1. In My Agent open **Settings > Computer use** and choose to connect Chrome. It opens the folder with the extension.
2. In Chrome open `chrome://extensions`, switch on **Developer mode**, choose **Load unpacked** and select that folder.

After that it connects by itself whenever Chrome and My Agent are running. Local and private network addresses,
password fields and card fields are always blocked.

## n8n (optional)

```powershell
docker compose up -d
```

starts n8n at `http://localhost:5678`, reachable from this PC only. Create its owner account, then add it in My Agent
under **Connections**.

## How it works

```mermaid
flowchart LR
  phone["Android app<br/>mobile/"] -- "private network,<br/>key for each phone" --> gateway
  subgraph pc["Your Windows PC"]
    gateway["Gateway"] --> engine["Agent engine<br/>Nod + our patches"]
    gateway --> apps["My apps service<br/>miniapps/"]
    desktop["Windows app<br/>windows-app/"] --> engine
    engine --> apps
    engine --> work["Own browser and<br/>Linux workspace"]
    engine --> memory[("Memory and files")]
    engine --> n8n["n8n"]
    chrome["Chrome extension"] --- desktop
  end
  engine --> models["The models you choose"]
  engine --> services["The apps you connect"]
```

| Folder | What it is |
| --- | --- |
| [`windows-app/`](windows-app) | Builds the Windows app: clean copy of Nod, our patches, brand, phone gateway, updater, checks |
| [`windows-app/extension/`](windows-app/extension) | The Chrome extension |
| [`windows-app/skills/`](windows-app/skills) | The agent's skills for professional pictures and videos |
| [`mobile/`](mobile) | The Android app (Expo, React Native, TypeScript), with a mock server for development |
| [`miniapps/`](miniapps) | The service for apps, reminders, pictures and videos (Node.js, no dependencies) |
| [`installer/`](installer) | The older setup that runs everything in Docker |
| `nod/` | The Nod source as a submodule. It is never changed; all changes are patches in [`windows-app/rebrand/patches/`](windows-app/rebrand/patches) |

## Development

```powershell
cd miniapps; npm test                          # the service
cd mobile; npm test; npx tsc --noEmit          # the phone app
cd mobile; npm run mock                        # a mock server, so you can use the app without a PC agent
cd windows-app; node check.mjs                 # checks a finished Windows build
```

More detail: [Windows build](windows-app/README.md) · [Android app](mobile/README.md) · [My apps service](miniapps/README.md)

Keys and passwords belong in `.env` files, which Git ignores. Please never put one in an issue or a commit.

## Status

My Agent is in active development and made for one person on one PC. Things change quickly, and the main branch may be
ahead of what has been tested on real devices. Working now: chat, memory, tasks, connected apps, apps made by the agent,
reminders, phone access and speech to text on the phone. In progress: free models on your own graphics card and
video finishing.

## License

Copyright © 2026 sami8051. My Agent is source-available under the
[PolyForm Noncommercial License 1.0.0](LICENSE.md). In short, the license text decides:

- **You may** use, change and share it for personal and other noncommercial purposes.
- **You must name this project.** Whoever gets a copy or a changed version from you must also get the license and this
  line:

  ```text
  Required Notice: Copyright (c) 2026 sami8051. Based on My Agent (https://github.com/sami8051/My-Agent)
  ```

- **You may not** use it commercially without written permission. To ask, open an
  [issue](https://github.com/sami8051/My-Agent/issues).

Nod and the other parts listed in [NOTICE](NOTICE) keep their own licenses.

## Credits

My Agent is built on [Nod](https://github.com/n8n-io/nod) by n8n, under the Apache License 2.0. It is an independent
project and is not made, supported or endorsed by n8n. See [NOTICE](NOTICE) for this and other open-source parts.
