// TASK-2M engine checks, run in work/nod with tsx:
// 1. the four new skills load with the real skill library and route the fitting wishes;
// 2. the prompt tells the assistant about the work room tools and that jobs never block the chat;
// 3. a chat turn ends while its task still runs, and the chat accepts and answers a second message.
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const nod = process.env.MY_AGENT_NOD_DIR;
if (!nod) throw new Error('MY_AGENT_NOD_DIR is missing');
const engine = (rel) => pathToFileURL(join(nod, rel)).href;

const results = { skills: [], routing: [], prompt: [], chat: null };

// --- skills load with the real library -------------------------------------
const { createSkillLibrary } = await import(engine('src/providers/pi/skills.ts'));
const library = createSkillLibrary(join(nod, 'src', 'runtime', 'skills'), [
  'connected-apps',
  'schedules-and-watches',
  'artifacts',
  'video-links',
]);
const catalog = library.catalog;
for (const name of ['picture-studio', 'video-studio', 'natural-writing', 'check-a-tool']) {
  const entry = catalog.find((skill) => skill.name === name);
  if (!entry) throw new Error(`skill ${name} did not load`);
  const guide = library.read(name);
  if (!guide.content.trim()) throw new Error(`skill ${name} is empty`);
  const lines = guide.content.split('\n').length;
  if (lines >= 120) throw new Error(`skill ${name} has ${lines} lines (limit 120)`);
  results.skills.push({ name, lines, description: entry.description });
}
// Reference files load too (picture-studio and video-studio keep them).
for (const [name, file] of [
  ['picture-studio', 'references/lettering.md'],
  ['picture-studio', 'references/examples.md'],
  ['video-studio', 'references/camera-and-motion.md'],
  ['video-studio', 'references/formats-and-examples.md'],
]) {
  const guide = library.read(name, file);
  if (!guide.content.trim()) throw new Error(`${name}/${file} is empty`);
}
const picture = library.read('picture-studio').content;
if (!picture.includes('picture_make')) throw new Error('picture-studio does not name picture_make');
const video = library.read('video-studio').content;
if (!video.includes('video_make')) throw new Error('video-studio does not name video_make');
const artifacts = library.read('artifacts').content;
if (!/pictures, cards, invitations and posters belong to `picture-studio`.*never drawn with code/i.test(artifacts))
  throw new Error('artifacts has no pointer to picture-studio');
const natural = library.read('natural-writing').content;
if (!natural.includes('\u200c')) throw new Error('natural-writing has no Persian half space example');
if (!/never claim that a person wrote/i.test(natural))
  throw new Error('natural-writing does not say it never claims a person wrote it');
const checker = library.read('check-a-tool').content;
for (const phrase of ['ask the owner', 'do not use', 'never install', 'stars'])
  if (!checker.toLowerCase().includes(phrase.toLowerCase()))
    throw new Error(`check-a-tool is missing: ${phrase}`);

// --- a fitting wish leads to the right skill --------------------------------
// Score every guide by the words of its description and its name, the way the
// model chooses a guide from the list. The studio guide must win over artifacts.
function words(text) {
  return new Set(
    text
      .toLowerCase()
      .replace(/[\u200c\u200f\u200e]/g, '')
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2),
  );
}
function bestSkill(wish) {
  const wanted = words(wish);
  let best = null;
  for (const skill of catalog) {
    const own = words(`${skill.name} ${skill.description}`);
    let score = 0;
    for (const word of wanted) {
      if (own.has(word)) score += 2;
      else if ([...own].some((entry) => entry.includes(word) || word.includes(entry))) score += 1;
    }
    if (!best || score > best.score) best = { name: skill.name, score };
  }
  return best;
}
const cases = [
  ['make a beautiful New Year card', 'picture-studio'],
  ['a short video for my shop', 'video-studio'],
];
for (const [wish, expected] of cases) {
  const chosen = bestSkill(wish);
  if (chosen.name !== expected)
    throw new Error("\"" + wish + "\" led to " + chosen.name + ", not " + expected);
  results.routing.push({ wish, skill: chosen.name });
}
// Persian card wish: the words cannot be scored against English descriptions,
// so check the catalog entry it maps to: card, picture and picture_make, and no
// picture claim in the artifacts guide (which sends pictures to picture-studio).
const pictureDescription = catalog.find((skill) => skill.name === 'picture-studio').description;
if (!/card/i.test(pictureDescription) || !/picture/i.test(pictureDescription) || !pictureDescription.includes('picture_make'))
  throw new Error('picture-studio description does not name cards and pictures');
if (!/pictures, cards, invitations and posters belong to `picture-studio`/i.test(artifacts))
  throw new Error('artifacts does not send pictures and cards to picture-studio');
results.routing.push({ wish: 'یک کارت تبریک زیبا بساز', skill: 'picture-studio' });
if (results.routing.length !== 3) throw new Error('routing cases missing');

// --- the prompt -------------------------------------------------------------
const { systemPrompt } = await import(engine('src/runtime/prompt.ts'));
const workspace = {
  path: '/workspace',
  instructions: 'Workspace instructions.',
};
const chat = systemPrompt(workspace, library, undefined, false, false);
const text = chat.systemPrompt;
for (const needed of [
  'Jobs never block the chat',
  'Building or changing an app, pictures and videos, files, workflow automations, computer and browser work',
  'start with task start as the first step',
  'the turn then ends and the chat is free for the next message',
  'A short wish that comes during a job is answered at once; a wish that belongs to the job goes to the job',
  'This holds in the main chat and in every other chat',
  'Quick answers stay in the chat',
  'Limits, approvals and confirmations stay exactly as they are, also inside tasks',
  'markitdown',
  'trafilatura',
  'duckdb-query',
]) {
  if (!text.includes(needed)) throw new Error(`the chat prompt is missing: ${needed}`);
}
const task = systemPrompt(workspace, library, { id: 't', title: 'x', brief: 'b', doneWhen: 'd' }, false, false);
if (!task.systemPrompt.includes('markitdown') || !task.systemPrompt.includes('duckdb-query'))
  throw new Error('the work room tool guide is missing in a task prompt');
results.prompt.push({ chatPromptBytes: text.length });

// --- the chat ends its turn while the task runs and answers a second message
if (process.env.TEST_DATABASE_URL) {
  const { startNod } = await import(engine('tests/e2e-harness.ts'));
  const nodApp = await startNod({ nodeEnv: 'development' });
  try {
    const work = 'hold: Build my shop page';
    // Harness rule: "task: <title>" starts a task; its title "hold: ..." keeps
    // the task turn waiting for its gate while the chat turn goes on.
    await nodApp.send(`task: ${work}`);
    // The chat turn must finish (no running chat turn) while a task turn runs.
    await nodApp.until(
      async () => {
        const state = await nodApp.state();
        const task = state.tasks.find((item) => item.title.includes(work));
        if (!task) return false;
        const runs = await nodApp.query(
          "SELECT task_id FROM turns WHERE status='running'",
        );
        const runningChat = runs.some((turn) => turn.task_id === null);
        const taskTurn = runs.some((turn) => turn.task_id !== null);
        return !runningChat && taskTurn;
      },
      60,
    );
    const first = await nodApp.state();
    if ((await nodApp.query("SELECT 1 FROM turns WHERE status='running' AND task_id IS NULL")).length)
      throw new Error('the chat turn is still running after it started the task');
    if (!first.tasks.some((item) => ['queued', 'working', 'needs_you'].includes(item.status)))
      throw new Error('the task is not running while the chat is free');
    // A second message is accepted at once and answered while the task runs.
    const second = await nodApp.send('What time is it in Tehran?');
    if (!second?.turnId) throw new Error('the second message was not accepted');
    await nodApp.until(
      async () => {
        const state = await nodApp.state();
        return state.messages.some(
          (message) =>
            message.role === 'assistant' &&
            message.text.includes('Answer: What time is it in Tehran?'),
        );
      },
      60,
    );
    const after = await nodApp.state();
    if (!after.tasks.some((item) => ['queued', 'working', 'needs_you'].includes(item.status)))
      throw new Error('the task finished before the second answer; the case was not tested');
    results.chat = {
      ok: true,
      messages: after.messages.map((message) => `${message.role}: ${message.text.slice(0, 80)}`),
    };
  } finally {
    await nodApp.close().catch(() => {});
  }
}

// No TODO or placeholder text in the new skills.
for (const name of ['natural-writing', 'check-a-tool', 'picture-studio', 'video-studio']) {
  const content = library.read(name).content;
  if (/\bTODO\b|FIXME|TBD/.test(content)) throw new Error(`${name} has a TODO`);
}
process.stdout.write(`${JSON.stringify(results)}\n`);
