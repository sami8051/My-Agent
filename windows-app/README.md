# My Agent for Windows: build

This folder builds the My Agent Windows app from Nod's desktop app, version `nod-v0.11.4`.
It makes a clean copy of Nod, changes the name, look and behaviour for My Agent, builds the
installer, and checks the result. It never changes `../nod`.

## What you need

- Node 24 and pnpm.
- Docker with Linux containers.
- Git and `tar` (Git for Windows has both).
- Visual Studio Build Tools (the build copies the Visual C++ runtime for PostgreSQL).
- Internet access for pnpm packages, Docker images, PostgreSQL files and the WSL runtime parts.

You do not need Go or NSIS on the PC. Go runs in the official `golang:1.26.8-bookworm` image.
`makensis` runs in a small Debian image with the `nsis` package, built from
`rebrand/docker/nsis.Dockerfile` and tagged `myagent-build-nsis`.

## Build

```sh
node build.mjs
```

This runs every step in order and stops on the first error. The result is:

- `dist/My-Agent-Setup.exe` (the installer)
- `dist/My-Agent-Runtime-win32-x64.tar.gz` (the WSL runtime archive)
- `dist/SHA256SUMS`

The working copy is in `work/`. You can delete `work/` and `dist/` at any time; the next
build makes them again. Each step writes a small state file and is skipped when its inputs
did not change.

### Run one step

```sh
node build.mjs prepare
node build.mjs install
node build.mjs web
node build.mjs runtime
node build.mjs package
node build.mjs check
node build.mjs dist
```

You can name more than one step, for example `node build.mjs package` runs all earlier
steps that are not up to date, then packages the app. Steps:

| Step | What it does |
| ---- | ------------ |
| `prepare` | `git archive nod-v0.11.4` from `../nod` into `work/nod`, copies brand images and CSS, runs `rebrand/text-change.mjs`, applies `rebrand/patches/*.patch`, installs the root dependencies so the TypeScript parser can run. |
| `install` | Installs the desktop dependencies. |
| `web` | Runs Nod's `pnpm run build` (typecheck, web app, desktop setup interface). |
| `runtime` | Runs `desktop/scripts/prepare-windows-runtime.mjs` to build the WSL runtime as Nod's script does (workload images, `postgres:17-alpine`, rootfs image, guest archive). |
| `package` | Runs `desktop/scripts/build-windows.mjs` with the Docker Go and NSIS settings; makes the app folder, `My Agent.exe`, the runtime archive and `My-Agent-Setup.exe`. |
| `check` | Runs `node check.mjs`. |
| `dist` | Copies the installer, runtime archive and checksums to `dist/`. |

## What is in `rebrand/`

- `text-change.mjs`: changes `Nod` to `My Agent` in text people and the model read, using the
  TypeScript parser (string literals, template text, JSX text). Identifiers, paths, headers,
  database values and URLs stay as they are.
- `exceptions.txt`: reviewed exceptions for the check. Format: file glob, text pattern, reason,
  separated by tabs. Every line has a reason.
- `reviewed-addresses.txt`: n8n addresses that may stay in the built app, each with a reason.
- `patches/`: one `git apply` patch per subject. The first line of each patch says why:
  1. `01-identity.patch`: app name, id, folders, link scheme, registry keys, login entry, WSL
     distribution, installer texts, update file names.
  2. `02-privacy.patch`: no calls home (analytics, traces and feedback off), updates off,
     feedback and update screens removed, n8n connection-service text kept and named.
  3. `03-look-and-licences.patch`: brand CSS imports, HTML pages, extension name, brand mark
     instead of animated characters, licence page and `Open-source licences` in About.
  4. `04-desktop-text-cleanup.patch`: remaining desktop dialog text, no analytics ID dialog,
     no update download link.
  5. `05-remove-screens.patch`: remove the privacy, join and report screens from the bundle and
     label the workflow file without n8n.
  6. `06-docker-image-size.patch`: find a workload image's size by name (Docker 29 reports a
     different image id).
    7. `07-nsis-container-flags.patch`: use `-D` defines with Linux `makensis` and name the Go and NSIS build containers `myagent-build-*`.
  8. `08-first-run-brand-and-terms.patch`: first-run logo and wording, About licences, connection-service disclosure, and packing the brand pictures for the setup window.
  9. `09-wsl-hang-and-quit.patch`: WSL answer check and import growth watch, unresponsive message with Try again and Restart later, bounded quit with remembered cleanup, setup step timings, setup button wording and dark title bar.
  10. `10-installer-one-file-and-picture-timeout.patch`: installer version information and single Start-menu shortcut, one-file runtime with size fallback, browser check timeout and container cleanup name.
  11. `11-tests-my-agent.patch`: tests follow the My Agent link scheme, include the desktop licences fixture and cover WSL hangs and bounded quit.
  12. `12-wsl-distribution-and-identity.patch`: the Windows helper accepts the `myag-` WSL distribution name and the 12-hex computer identity stays the hash part everywhere, with a test that uses the built helper.
  13. `13-own-app-safety.patch`: computer use blocks My Agent itself, its app id and test builds with or without a path; Chrome bridge, overlay and helper use My Agent names, and the tests cover them.
  14. `14-setup-logo-resources.patch`: allow the packed setup logo and favicon in `setupResource`, with a test.
  15. `15-browser-container-and-one-file-diagnostic.patch`: name the browser check container `myagent-build-browser-*`, allow that build name in the browser container guard, and log why a one-file installer attempt fails.

- `docker/nsis.Dockerfile`: the NSIS build image.

## What is in `brand/`

All images come from the phone app assets (`../mobile/assets`, `../mobile/src/theme/tokens.ts`)
by `brand/make-brand.py`:

- `my-agent.ico` (16 to 256, 9 sizes), PNG sizes 16 to 1024, `favicon.png`,
  `apple-touch-icon.png`, `logo.png`, `desktop-icon.png`, `mark.png`, `trayTemplate.png`,
  `trayTemplate@2x.png`.
- `brand.css` (light and dark palette, type, mark without bounce) and `brand-setup.css`
  (smaller palette for the desktop setup window).

## Check

```sh
node check.mjs
```

It fails on:

- `Nod` or `n8n` in visible text of the built web files, the packaged main process, the Chrome
  extension and the installer script, except lines matched in `rebrand/exceptions.txt`.
- an n8n address that is not matched in `rebrand/reviewed-addresses.txt`.
- a missing licence file (`LICENSE`, `NOTICE`, the third-party licence files and Electron's
  `LICENSES.chromium.html`), or a `LICENSE`/`NOTICE` file without the "Changed for My Agent" line.
- a setup page file that is not packed or not allowed by `setupResource`, or a packed setup
  file that `setupResource` does not allow.
- a computer-use rule that does not block My Agent itself, its app id or a test build.

## Move to a new Nod version

1. Change `NOD_TAG` and `NOD_VERSION` at the top of `build.mjs`.
2. Run `node build.mjs prepare`. If a patch does not apply, open the new source in `work/nod`,
   make the same change there, and refresh that patch (for example with `git diff --no-index`
   against a clean copy, or `git apply -R` in a scratch copy).
3. Check `rebrand/exceptions.txt` and `rebrand/reviewed-addresses.txt` if names moved.
4. Run `node build.mjs` and fix errors until it passes.
5. To run Nod's own desktop tests that apply:

```sh
cd work/nod
node --test desktop/test/notifications.test.mjs desktop/test/runtime-assets.test.mjs desktop/test/chrome-extension.test.mjs desktop/test/settings.test.mjs desktop/test/windows-wsl-hang.test.mjs desktop/test/windows-identity.test.mjs
```

`desktop/test/settings.test.mjs` reads `desktop/main/main.mjs` text; update its expectations if
Nod renamed a message or link that My Agent changed.

## Tests and checks for the owner

The build does not start or install the app. To inspect the installer file list without
installing, use `7z l dist/My-Agent-Setup.exe` or open it in a file archive tool. To check the
exe properties: right-click `work/nod/dist/windows/My-Agent-Setup.exe` after a build, or
`work/nod/dist/windows/My Agent-win32-x64/My Agent.exe` (Product name, Company and icon are
"My Agent").
