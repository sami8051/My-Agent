// Runs the saved-greeting update against the throwaway Postgres database named
// by DATABASE_URL. Started by saved-greeting.test.mjs; prints one JSON line.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const nodDir = process.argv[2];
const { initializeDatabase, pool } = await import(
  pathToFileURL(join(nodDir, 'src', 'server', 'db.ts')).href
);
const { createOnboardingSuggestions } = await import(
  pathToFileURL(join(nodDir, 'src', 'server', 'onboarding-suggestions.ts')).href
);
const { events } = await import(
  pathToFileURL(join(nodDir, 'src', 'server', 'events.ts')).href
);

await initializeDatabase();

const owner = `greeting-test-${randomUUID()}`;
const options = {
  ownerId: owner,
  observe: (run) => run(),
  curator: { configured: false },
  answers: async () => [],
  timeZone: async () => null,
  telegram: async () => false,
  connectable: async () => [],
  mailCheck: async () => false,
  discovery: {
    accounts: async () => [],
    search: async () => [],
    read: async () => ({}),
    current: async () => false,
  },
};
const suggestions = () => createOnboardingSuggestions(options);

// First start on an empty database: creates the onboarding_suggestions table.
await suggestions().initialize();

const threadId = randomUUID();
await pool.query('INSERT INTO threads(id,owner_id) VALUES($1,$2)', [threadId, owner]);

const oldGreeting =
  'Hi! I’m Nod. **Tell me what you’d like off your plate**, or start with one of the ideas below. I’ll check with you before I send, buy or delete anything you didn’t ask for.';
const oldNamedGreeting =
  'Hi Sam! I’m Nod. **Tell me what you’d like off your plate**, or start with one of the ideas below. I’ll check with you before I send, buy or delete anything you didn’t ask for.';
const currentGreeting =
  'Hi! I’m My Agent. **Tell me what you’d like off your plate**, or start with one of the ideas below. I’ll check with you before I send, buy or delete anything you didn’t ask for.';

const rows = [
  { key: 'noName', role: 'assistant', text: oldGreeting },
  { key: 'named', role: 'assistant', text: oldNamedGreeting },
  { key: 'owner', role: 'user', text: oldGreeting },
  { key: 'mentions', role: 'assistant', text: 'You can ask Nod about that. Nod is the old name.' },
  { key: 'otherGreeting', role: 'assistant', text: 'Hi! I’m Nod. **Tell me something else**' },
  {
    key: 'embedded',
    role: 'assistant',
    text: 'Note: Hi! I’m Nod. **Tell me what you’d like off your plate**',
  },
  { key: 'alreadyNew', role: 'assistant', text: currentGreeting },
];
const keys = {};
for (const [index, row] of rows.entries()) {
  const id = randomUUID();
  keys[row.key] = id;
  const createdAt = `2026-12-01T10:00:${String(index + 1).padStart(2, '0')}.000Z`;
  await pool.query(
    'INSERT INTO messages(id,owner_id,role,text,thread_id,created_at) VALUES($1,$2,$3,$4,$5,$6)',
    [id, owner, row.role, row.text, threadId, createdAt],
  );
}
// The owner already got the first suggestions, so start does not queue new work.
await pool.query(
  'INSERT INTO onboarding_suggestions(owner_id,greeted_at,posted_at) VALUES($1,now(),now())',
  [owner],
);

const snapshot = async () =>
  (
    await pool.query(
      'SELECT to_jsonb(m) AS row FROM messages m WHERE m.owner_id=$1 ORDER BY m.created_at,m.id',
      [owner],
    )
  ).rows.map((entry) => entry.row);

const before = await snapshot();
let refreshesFirst = 0;
const countFirst = (event) => {
  if (event && event.type === 'refresh') refreshesFirst += 1;
};
events.on('event', countFirst);
await suggestions().initialize();
events.off('event', countFirst);
const afterFirst = await snapshot();

let refreshesSecond = 0;
const countSecond = (event) => {
  if (event && event.type === 'refresh') refreshesSecond += 1;
};
events.on('event', countSecond);
await suggestions().initialize();
events.off('event', countSecond);
const afterSecond = await snapshot();

console.log(JSON.stringify({ keys, before, afterFirst, afterSecond, refreshesFirst, refreshesSecond }));
await pool.end();
