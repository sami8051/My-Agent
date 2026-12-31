# SYNC: phone and Windows app in step (TASK-2P)

What the owner sets or does on one side is on the other within 5 seconds while
both are open, and at once when a side is opened. The server keeps the only
copy; no side keeps its own copy as the truth.

The server calls: `/api/shared-settings` (GET/PATCH, fixed names, checked
values, `revision`) for small settings with no other home; `/api/media/*`,
`/api/layout`, `/api/reminders`, `/api/todos` for the rest. Live changes come
from `/api/changes?since=<revision>`. A change made with an older `revision`
is refused (HTTP 409); that side reads the newer value again and says so in
one line.

## Every setting and state

| Setting or state | Where stored | Seen on phone | Seen on Windows | In step | What is missing / reason |
| --- | --- | --- | --- | --- | --- |
| Message drafts | Server `/api/shared-settings` name `messageDrafts` (moved from phone SecureStore `myagent.drafts`) | yes | yes | yes | |
| Last opened chat | Server `/api/shared-settings` name `lastOpenedChat` (moved from phone SecureStore `myagent.lastChat`) | yes | yes | yes | |
| Spoken-reply choice | Server `/api/shared-settings` name `spokenReply` (moved from the phone) | yes | yes | yes | |
| Ticks of the morning brief | Server `/api/shared-settings` name `morningBriefTicks` (moved from phone SecureStore `myagent.brief.ticks.v2`) | yes | yes | yes | |
| Order of the library (pinned and opened entries) | Server `/api/shared-settings` name `libraryPrefs` (moved from phone file `library-prefs.json`) | yes | yes | yes | |
| Notification settings (reminders, messages) | Server `/api/shared-settings` name `notificationSettings` (moved from phone SecureStore `myagent.notifications.settings`) | yes | yes | yes | |
| Voice language | Server `/api/shared-settings` name `voiceLanguage` (moved from phone SecureStore `myagent.speech.language`) | yes | yes | no | Windows has no voice input; it reads the value through `/api/shared-settings` so the two sides stay in step, and the phone changes it |
| Picture model, video model, daily and monthly limits | Server media service `/api/media/settings` (no second copy on Windows) | yes | yes | yes | |
| OpenRouter key | File `openrouter.key` beside the service data file on the PC; state through `/api/media/key`, never sent to a page | yes | yes | yes | |
| My apps places and order | Server `/api/layout` and the server's app list | yes | yes | yes | |
| Reminders and To do with "keep reminding" | Server `/api/reminders` and `/api/todos` | yes | no | no | Windows shows My apps cards but has no To do and reminders screen yet (B2 open) |
| Jobs in progress with stop and try again | Server media service `/api/media/jobs` | yes | no | no | Windows has no jobs screen with Stop and Try again yet (B2 open) |
| Remembered approvals of app buttons | Phone SecureStore `myagent.myApps.rememberedButtons` | yes | no | no | Phone-only approval memory; Windows asks before each app button run |
| Picture viewer and video player | Phone screens `image.tsx` and `video.tsx` | yes | no | no | Windows chat shows attachments but has no full picture viewer or video player yet (B2 open) |
| Morning brief (schedule and card) | Server schedules; the card is drawn by the phone | yes | no | no | Morning brief comes only on the phone (`morning-brief` schedule is made there); Windows has no brief card yet (B2 open) |
| Light or dark theme | Per device (`nod.prefs` on Windows, phone theme storage) | yes | yes | no | Stays per device on purpose: each device keeps its own look |
| Microphone and speaker | Per device (phone hardware; Windows system device) | yes | yes | no | Stays per device on purpose |
| Notification permission | Per device (phone system permission; Windows system notifications) | yes | yes | no | Stays per device on purpose |
| Screen lock | Per device (phone lock screen) | yes | yes | no | Stays per device on purpose |
| Sign-in keys (server address, access key) | Phone SecureStore `myagent.session`; Windows keepers under `phones.json` and the My apps key file | yes | yes | no | Stays per device on purpose: a paired phone has its own sign-in key; the Windows app never sends its key to a page |
| PC-only permissions (computer use, Chrome, files) | Windows local settings only | no | yes | no | Stays per device on purpose: these are PC-only permissions |

## Rule for this file

Every row has `yes` in **In step**, or a plain reason in **What is missing / reason**.
A test in `app/tests/task-2p-sync.test.mjs` walks this table and fails when a row
has neither.
