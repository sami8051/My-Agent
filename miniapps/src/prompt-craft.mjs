// How the assistant turns a short wish into a professional prompt. Part of the picture_make and video_make descriptions.
// The engine passes on only the first 4,000 characters of a description, so this is the short form;
// the long form is the engine skill "pictures-and-videos".

const COMMON = `Never pass the owner's short wish on as it is: write the prompt yourself like an art director.
- First ONE original idea with a small story that belongs to this person and occasion: think of three, take the least expected that fits. No stock look (new year: not navy and gold with wreath, stars and fireworks in the middle).
- Craft: real materials one can almost touch, front, middle and back, light from one side, things cut off by the edge, not simply centred, one strong colour on a calm ground, few things.
- Clear English sentences, most important first, visible things instead of praise ("8K", "masterpiece"). Every wish of the owner; no added people, brands or messages.
- Visible text in quotation marks, exact, in the owner's language and script, with place, size, colour and lettering that suits the idea; Persian: "right to left, joined letters". No other text. Calm space around it.
- With a given picture: say what stays the same and what changes. A finished prompt of the owner is used unchanged.`;

export const PICTURE_PROMPT_CRAFT = `If the skill picture-studio is in your list, read it before the first one in a chat and work by it.
${COMMON}
About 80 to 200 words: kind and purpose; subject; arrangement; place; composition; light; 3 to 5 named colours; materials; lens for a photo; mood; exact text. Card 4:5, story 9:16, film 16:9.
Cards, invitations, posters and illustrations are made with this tool, never drawn with code, HTML or SVG, unless the owner wants an editable or print file. Not connected to OpenRouter: call it all the same, the owner gets a card to connect; no drawn substitute.
Look at the result: misspelt text, hands, missing wishes. Say plainly what is wrong and offer one correction.`;

export const VIDEO_PROMPT_CRAFT = `If the skill video-studio is in your list, read it before the first one in a chat and work by it.
${COMMON}
About 120 to 250 words: length, style; one place, one main action that fits the length; subject details that stay the same; timeline in seconds, one clear event every 2 to 3 seconds, calm ending; one camera movement; light, colours; small movements; sound and speech in quotation marks if the model makes sound. No cuts unless wanted. With a first frame, describe only the movement.`;
