# Reminders that stay until it is done

The owner, 2026-12-30: "I tell the agent: remind me of this tomorrow. Or: I have to do this, keep it in mind. Or it keeps
reminding me." `SPEC.md` has the first kind (a text at a date and time, once, daily, weekly, monthly). This adds the rest.
Everything here is additive: a phone of version 1.4.0 that knows nothing of it keeps working with the old answers.

## The kinds

| The owner says | Kind | What happens |
| --- | --- | --- |
| "Remind me tomorrow at 5 to call Sara" | timed (exists) | rings once; stays under "Open" until Done |
| "Remind me tomorrow" | timed | no time given: 09:00, and the assistant says so |
| "Every Friday, take the bins out" | repeating (exists) | Done counts for that day only |
| "Keep reminding me until I pay the bill" | until done | rings, then again after a pause, until Done |
| "I have to renew my passport, keep it in mind" | to-do, no date | silent in the list; one daily line at the owner's hour while anything is open |
| "I must send the form by Friday" | to-do with a deadline | in the list; rings the day before and on the day, 09:00 |

## Data

`Reminder` gets, all optional: `kind` (`timed` default, `todo`), `due` (`YYYY-MM-DD`, to-do only), `againEvery` (minutes: 5 to
1440, or null), `againUntil` (`HH:mm`, or null for 21:00), `note` (0 to 500), `state` (`open`, `done`), `doneAt`,
`snoozedTo` (`{date, time}` or null), and for repeating ones `doneDates` (last 60 days). A to-do has no `date` and `time`:
they are left out of `GET /api/reminders` and stand in the new `GET /api/todos`, because 1.4.0 expects both fields.
A done one-time reminder leaves `GET /api/reminders` as well, so an old phone stops ringing. Done ones are kept 30 days for
"Undo" and for "what did I finish this week", then deleted. At most 100 open reminders and 200 open to-dos.

Migration of the present database without loss, tested from a copy of the current schema with rows of every repeat kind.

## API (phone key, same rules and limits as the rest)

- `GET /api/reminders?full=1`: with the new fields; without `full` exactly the answer of today.
- `GET /api/todos` `{revision, todos, dailyAt}`; `PATCH /api/todos/settings` `{dailyAt: "HH:mm" | null}`.
- `POST /api/reminders`: the owner adds one on the phone. `PATCH /api/reminders/:id`: any field.
- `POST /api/reminders/:id/done` `{date?}` (the day, for repeating ones), `/undo`, `/snooze` `{date, time}`.
- Each change carries `clientId` (UUID) and is safe to send twice: the phone sends them late when it was offline. A change to
  something deleted answers 404, to something already done 200. Later `at` wins between phone and assistant; a time ahead of the server counts as now.
- All count up `revision` and wake `/api/changes`.

## Tools for the assistant

- `reminder_set` also takes `kind`, `due`, `againEvery`, `againUntil`, `note`. `date` and `time` are required for `timed` only.
- `reminder_update`, `reminder_done`, `reminder_snooze`; `reminders_list` gets `state` (`open` default, `done`, `all`) and
  includes to-dos.
- The descriptions and the guide say in plain words: use these for every "remind me", "do not let me forget", "I have to", "keep
  asking me", in any language, and not a schedule of your own, since these ring on the phone also when the PC is off. A schedule
  is right only when something must be looked up or done at that time. Work out the date from the owner's words and time zone,
  repeat it back in one short sentence, and never say it is set when the tool failed. "I paid it" closes the matching open
  one; when two fit, ask. "Not now, tonight" is a snooze. Do not make a reminder from a mail or a web page unless the owner
  asked. "Keep reminding me" without a pause: every 60 minutes until 21:00, from the next day again at the first time.
- Limits against noise: at most 12 rings a day per reminder, and after 7 days without Done the phone asks once
  "Keep reminding?" and goes down to once a day.

## On the phone (own order later, version 1.5.0)

Buttons on the notification: Done, In 1 hour, Tomorrow; "More" opens a small sheet with other times. They work with the app
closed and without a connection, stop the remaining rings at once, and are sent when the PC is reachable. A screen "To do":
Today, Later, No date, Done; add with one line; swipe to finish; Undo. Until-done reminders keep the same notification and
ring it again, never a pile of them. No ring between 22:00 and 08:00 unless that is the time the owner chose.
