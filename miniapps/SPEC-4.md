# Pictures and videos, with a model of the owner's choice

The owner, 2026-12-30: "Add making pictures, with Muse Image 2 as default, and videos too, with the models of OpenRouter, so that I can choose
any of them and change it later." The engine makes neither today.

## Models

Read live from OpenRouter, no key needed: `GET /api/v1/images/models` (67 on that day) and `GET /api/v1/videos/models` (37).
- Pictures: `meta/muse-image-2`. 0.01 USD a picture, up to 4K, 1 to 10 at once, 25 shapes, edits with up to 10 pictures.
- Videos: `meta/muse-video-2`. 0.08 USD a second, 720p, 4 to 30 seconds, with sound; makes, edits and extends.
Settings, "Pictures and videos": one picker for each, with search, price in plain words ("about 0.01 USD a picture", "10 seconds: about 0.80
USD"), what it can do, and "New". The form offers only shapes, sizes and lengths the chosen model has. If a chosen model disappears, say so and
offer the default; never switch silently to a dearer one. "Another model, only this time" is possible in the form and in chat.

## Key and money

- An own OpenRouter key, typed by the owner in the app's settings (the live voice of FEATURES 4 uses the same). It stays in the service: never in
  an answer, a log, the backup in plain text, or the phone's storage. "Check", "Replace", "Remove". Advice: give it a limit at OpenRouter.
- A picture is made without a question inside the daily limit (1 USD, adjustable). A video always asks first, with its price. Monthly limit 10 USD.
- Real cost from `usage.cost` is booked for each job and shown. A failed job says if it cost something. A request that may have been accepted is
  never sent twice by itself.

## Service (`miniapps`)

- `POST /api/v1/images` answers at once with `data[].b64_json`; edits through `input_references`. `POST /api/v1/videos` answers with a job: ask every 15
  seconds, at most 30 minutes, then fetch `unsigned_urls[0]` with the key, only from `https://openrouter.ai/api/v1/videos/`, no redirects followed.
  Jobs are in SQLite and go on after a restart. Files are kept with us, since the addresses there expire.
- Checks: type from the bytes, at most 30 MB a picture and 300 MB a video; 5 GB in all, the owner is told before anything is removed.
- Tools: `picture_make` (prompt, shape, size, count 1 to 4, pictures to start from), `video_make` (prompt, seconds, shape, first picture),
  `media_status`, `media_models`. The guide: write a full description from the owner's words, keep names and written text exactly, ask one
  question only if the wish is really unclear, never start a video without the owner's yes to the price, never retry a refused request in other
  words to get around the refusal.
- Pictures to start from are only those the owner attached or tapped, never one found in a mail or a page.

## Phone and PC

- Beside the paper clip: "Make a picture", "Make a video": text, shape, count or seconds, model, price, "Make". While it runs: a card with time
  passed and "Stop"; a video may take minutes, the app can be closed, a notification comes when it is ready.
- The result is a card in the chat and opens in the viewer; new there: "Change this picture" and "Make it move". Videos play in the viewer
  (`expo-video`): play, position, sound, full screen, save, share. Library: "Images" and "Videos", with prompt, model and cost in Details.
- **Every video plays inside the app, not only ours** (asked by the owner on 2026-12-30): sent or received in chat, in a card, in the Library: MP4, WebM,
  MOV, MKV as far as the phone can. In the chat a still picture with length and a play sign; a tap opens the viewer: play and pause, bar to move in,
  10 seconds back and forward by double tap, sound, speed, full screen and turning, small window (picture in picture) and going on where it stopped.
  It streams from the owner's server with the access key in the header, never in the address; that needs answers in parts (HTTP Range): check that the
  engine gives them, otherwise load into the cache first and show the progress. A file the phone cannot play: the reason and "Open in another app".
  Never starts by itself, and stops when the owner leaves it.
- One line in Settings: what is sent, and that it goes to OpenRouter and the maker of the model.

## How a file gets into the chat (checked in the engine's code, 0.11.4, 2026-12-30)

- Out: an MCP tool may answer with `image`, `audio` or `resource` (`blob`) content. The engine keeps each as a workspace file (up to 90 MB), shows
  up to four pictures of at most 5 MB to the brain, and the assistant delivers them with `share_file`. No change in the engine. The engine
  answers HTTP Range for its files, so videos can be streamed.
- In: the engine hands chat files only to Composio tools. So the phone and the Windows app send a picture the owner picked to our service first
  and name its id in the message; pictures we made have an id already.
- Muse Video 2 has no "first frame" (`supported_frame_images` is empty) but takes pictures as a reference. Then the app says "It follows your
  picture" and not "It starts with your picture".

## Counts as good

Default models and one other of each kind work with the owner's key: new picture, edit, four at once, 8 second video, video from a picture; PC
restarted during a video; key wrong, no money left, refused prompt, no network, each with a clear sentence. The test costs about 2 USD and the
owner is asked before.
