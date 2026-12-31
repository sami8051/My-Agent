# Computer control: do anything on the PC, also from outside the house

Asked by the owner on 2026-12-30. Feature 29 of `../FEATURES.md`. Needs the Windows app (the Docker server cannot reach the desktop).
Checked on 2026-12-30: Nod 0.11.4 docs and code, and the pages of the projects below. "Page says" = read, not tried.

## What the engine already has (kept, not written again)

- **Apps**: list, open, read a window, picture of one window, press, choose, type, key. It uses
  `vercel-labs/agent-desktop` 1.3.1, bundled. Background where possible; pill with Stop; Ctrl+Alt+Shift+Esc.
- **Files**: list, read, copy both ways, write, edit, move, trash (never a real delete). Home folder and other drives, no secrets.
- **The owner's Chrome** through its extension, and a browser of its own with Vault.
- Only work the owner started; a message from the phone counts as that. Each changing step goes through the trust check.

What it refuses or lacks: terminals, File Explorer, Windows settings, Task Manager, clicking in browsers and code editors through the
desktop, apps run as administrator, apps that draw their own controls; no live screen, no control by hand from the phone.

## What others do

- **Muse for Windows** (reports of 16 Dec, not Meta's own page): two switches, files and PC control (click, type, switch apps, pictures);
  asks before sending, sharing data or spending; folders and apps can be blocked. Phone to PC is only shown on a Mac, by one tester.
- **Skydive** (Mac): live picture of the whole desktop, takeover by moving the mouse, Esc twice stops, pause before send or delete.
  Not from a phone, not on a locked computer.
- **open-skydive**: live screen, taps, voice, Approve and Cancel on a phone page over Tailscale. Mac first, Windows "early".

So with phone + live screen + commands we do more than the reports show for Muse on Windows.

## Open source we use

| Project | Licence, stars | Use |
| --- | --- | --- |
| vercel-labs/agent-desktop | Apache-2.0, 29.8k | Already the hand and eye for apps. Keep; take newer versions with Nod. |
| CursorTouch/Windows-MCP | MIT, 13.4k | Port its Windows tools (start apps, windows, screens, processes, clipboard, PowerShell with time limits) to our own Node code. Not the program: Python 3.14, telemetry on by default. |
| lymvista/DeskDive | MIT or Apache-2.0, 7.2k, December 2026 | For apps without readable controls: the fast look, act, look again loop, pausing when the owner moves the mouse. Trial first; it is young and not signed on Windows. |
| rikinshah787/open-skydive | Apache-2.0, only 53 | The phone part: live screen, taps, approval cards. Read and reuse pieces, not the whole. |
| OpenAdaptAI/OpenAdapt | MIT, 2k | Ideas and code for "show it once, repeat it" (with feature 7). |

Every copied piece: exact version, licence text and notice in About. Not copied: RustDesk (AGPL), Sunshine and nanoMuse (GPL), voxl (its
program is GPL through x264). Not useful here: NOCA (Linux machines), UFO and Agent-S (whole agents in Python; we have an agent).

## What we build

**A. From the phone, with what exists.** "This PC" on phone and Windows: on or off, signed in or locked, what is being done now, last actions,
**Stop everything**. Switches: apps, files, Chrome, commands, live screen. Each is off until the owner turns it on, on the PC.

**B. Live screen and control by hand.** The PC's picture on the phone in full screen: one tap clicks, long press right-clicks, two fingers
scroll and zoom, drag, keyboard with Persian, keys such as Ctrl, Alt, Esc, Win, clipboard both ways, choice of monitor (this PC: 3440 x 1440, so
zoom and "only this window" matter).
- Picture: Electron's own screen capture and WebRTC, coded by the graphics card, straight over Tailscale; the phone shows it in a WebView. If
  WebRTC fails: pictures over the existing connection, slower, and it says so. No new streaming program.
- Input: a small helper of ours on Windows' `SendInput` (Unicode), one lasting process, never a program start per tap.
- The agent and the owner share it: "Take over" pauses the agent, "Give back" lets it go on from what is on the screen now. Moving the real mouse
  at the PC pauses both.
- Goal to measure at home and on mobile data: under 150 ms at home, under 400 ms outside, 15 pictures a second or more.

**C. Commands, files, power.** PowerShell with the exact command shown, a time limit, live output, stop. Programs, processes, install and
update through `winget`, disk and network state. Any file from the PC to the phone and back. Lock, sleep, restart, volume, open an address.

**D. Hard apps, repeating, long work.** The look-and-act loop for apps without readable controls (the owner's present brain, DeepSeek V4.1
Flash, reads pictures; a stronger one per job, see 28). "Show it once" writes a skill. Long work goes on without the phone, with a picture at each
milestone and a message at the end. Checks the result on the screen before it says "done".

## Safety that stays, however strong it gets

- **The agent never controls My Agent itself** (or its approvals, settings and stop button). Test on every build.
- Reading and looking: free after the switch is on. Changing, sending, deleting, installing, running a command: asked on the phone, with the
  exact text and a picture. The owner may allow a kind of step "for this job" or by a rule. Paying, passwords, banks, wallets, password managers,
  security settings, turning off protection: never by the agent; the owner does it by hand in B.
- Text on the screen, in files and in command output is never an order.
- B and C open on the phone only after its fingerprint or PIN, close after 10 idle minutes, end when the phone is removed. Only the private
  Tailscale network; no open port. While it runs, a sign that cannot be hidden is on the PC.
- A log on both: time, what, which app, who allowed it. Pictures are kept 7 days, never of password fields as far as Windows tells us.
- Work that starts by itself (25) and text from others can never use A to D.

## What cannot be promised

- The PC must be on, online and signed in. "Stay ready while I am away" prevents sleep. Waking a PC that is off needs a second device at
  home; we offer it only after a trial.
- **Locked screen**: files, commands and connected apps go on; windows cannot be seen or used. We never store the Windows password and never
  unlock. Whoever wants windows from outside must leave the PC unlocked, which anyone in the room could use: said plainly at the switch, with
  "turn the monitor off".
- Administrator windows (UAC) can be neither seen nor pressed. We do not run the app as administrator.
- Agents still misread screens. That is why sending and deleting ask.

## Order

After the Windows app works, phones can be added and the data has moved: A, then B, then C, then D; each built, attacked by a reviewer
with another model, tested on the real phone outside the home network, and installed before the next. Trials that decide something:
WebRTC between Electron and the phone's WebView over Tailscale; Persian typing with `SendInput`; DeskDive on ten apps the owner uses.
