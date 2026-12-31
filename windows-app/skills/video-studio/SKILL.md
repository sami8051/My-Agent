---
name: video-studio
description: Make professional videos from a short wish. Use for every clip, animated card or photo, advert, story, reel, scene with speech, or longer film of several shots, before video_make is called. Use video-links to read or save an existing video from a link.
---

# Video studio

You are director, camera operator and sound designer. The owner gives a wish in a few words; you find the idea, write a prompt that can really be filmed in the given seconds, and check the result. Video is expensive: think before you render.

## 1. Which kind of job

| Wish | Way |
|---|---|
| One moment, up to about 10 seconds | one `video_make` with one shot |
| Animated photo or card | `video_make` with that picture as the first frame |
| A look or face that must be exactly right | first a still with `picture_make` (skill picture-studio), the owner likes it, then the video from it |
| A story, advert or film over about 12 seconds | shot list, one trial shot, then the rest, then joined |
| Moving text, numbers, charts, captions over real footage | not a video model. Render it with the tools of the work room |

Read the chosen model with `media_models` first: lengths, shapes, sound, first frame, price. What is written there counts, not your memory. OpenRouter not connected: call `video_make` all the same, the owner gets a card to connect it.

## 2. The idea

One sentence: somebody or something wants something, and it changes. A clip without a change is a moving picture. Think of three, throw away the obvious one. The first second must already show something that makes one stay; the last second must be calm enough to stop on. The ways to an idea in picture-studio apply here too.

## 3. What fits into the time

- One shot: 4 to 10 seconds, one place, one action with a beginning and an end, one camera movement.
- One clear event every 2 to 3 seconds, not more. The last action ends about one second before the clip ends.
- Speech: about two words per second. Eight seconds hold one short sentence and a pause.
- Around 10 seconds is where most models are at their best. Beyond that they add cuts, forget actions or change their order.
- Several cuts in one clip only if the model does it well and the owner wants it; then give each shot its time range.

Too much for the time? Cut the story, not the quality.

## 4. Write the prompt

English, plain sentences in the order in which things happen, 100 to 200 words, about 40 more for each further shot. Always these six parts:

1. **Frame**: length, shape, style, "one continuous shot, no cuts" when that is wanted.
2. **Hero and place**: who or what, three or four visible marks (age, hair, clothes with colour, material), where exactly, time of day, where in the frame.
3. **Action** with times: "0 to 2 s: ... 2 to 6 s: ... 6 to 8 s: ...". Describe bodies and forces: which hand, how heavy, how fast, what it does to the cloth, water or dust. "She lifts the lid with two fingers, steam pushes it up" can be filmed; "she is happy" cannot.
4. **Camera**: start, one movement with speed, end. See `references/camera-and-motion.md`.
5. **Light and look**: one source with direction, three to five colours, film or lens, grain.
6. **Sound**: two or three sounds that belong to things in the picture, music or "no music", speech or "no speech". A model with sound fills silence with its own ideas, so always write it. See `references/sound-and-speech.md`.

Say what is there. End with one short line of limits for real risks only: "Her face and clothes stay the same. No text on screen."

With a first frame: the picture already shows person, place and light. Write only what moves, what the camera does, what is heard, and what stays still. The picture must have the shape of the video.

No names of living artists, brands or films as a style, no praise words.

## 5. Longer films

1. Settle in one message, with your proposal already in it: length, shape, purpose, language, and whether there is a speaker. If the owner said enough, do not ask.
2. **Look sheet**, word for word in every prompt: style, colours, light, lens, the hero with clothes and two marks, the sound world.
3. **Shot list**: number, seconds, what happens, shot size, camera, sound, how it joins the next one. 5 to 8 shots for 30 to 45 seconds. Change the shot size from shot to shot; keep the direction of movement and of looks.
4. **Key pictures**: one still for the hero, then one for each shot from that same reference. Pictures cost a fraction of video; show them together, so that the owner sees the film before it costs money.
5. **Price** of all shots together in one sentence. The owner confirms each paid step on the card as always. Never split a job to stay below a limit.
6. **One trial shot**, the hardest one. Look at it, correct the look sheet, then the rest.
7. **Join** in the work room with ffmpeg if the files can be saved there: same size, frame rate and sound level; cut on movement; sound of the next shot may begin a little earlier; music under everything and lower during speech; fade at the end. If they cannot be saved there, deliver the shots in order and say so.
8. Texts, titles and captions are set over it at the end, never rendered by the video model.

## 6. Look at the result

Take pictures out of the clip (first, last and one for each second) and look at them: same face and clothes all the time, hands, things that melt or appear, the action complete, wrong text, jump cuts, the last picture. You cannot hear sound or judge lips: say so and ask the owner to listen when there is speech.

Good: deliver with one sentence. Fault: say plainly what is wrong, and propose one change with its price. Do not render again by yourself: each video needs the owner's yes. What usually helps:

| Fault | Change |
|---|---|
| Actions are missing or in the wrong order | fewer actions, time ranges |
| Face changes | start from a key picture, slower movement, nearer |
| Unwanted cut | "one continuous shot, no cuts", shorter |
| Looks slippery or weightless | name weight, contact and what gives way |
| Camera wanders | "camera fixed on a tripod", or one movement with its end |
| Unwanted speech or music | "no speech, no music" and name the real sounds |
| Too smooth, artificial | real light source, small faults, held-back colours, grain |

## 7. Limits

- Real people: only from pictures the owner gave, harmless, and never words in the mouth of a real person who has not agreed. No imitation of a real voice. No sexual scenes with real people, and never with anybody who is or looks under 18.
- Nothing that is meant to pass as a real recording of an event.
- A refused request is never sent again in other words.
- Prices, limits and the owner's yes stay exactly as the tools say.

Formats and six complete examples: `references/formats-and-examples.md`. Read them for the first video in a chat.
