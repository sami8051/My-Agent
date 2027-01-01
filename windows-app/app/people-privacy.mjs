// TASK-2V: People & Never share rules.
// Pure helpers (no Electron imports) for My Agent on Windows:
// - validatePersonInput: strict whitelist for a person and their sharing level.
// - validateNeverShareInput: strict whitelist for a Never share phrase.
// - checkOutgoingMessage: Never share comes first, then the person's sharing level.
// - upsertPerson / deletePerson / addNeverShare / removeNeverShare / normalizePeopleStore.
// - loadPeoplePrivacy / savePeoplePrivacy: atomic JSON file persistence.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const SHARE_LEVELS = ['nothing', 'basics', 'free_times', 'everything'];
export const DEFAULT_SHARE_LEVEL = 'nothing';
export const MAX_PEOPLE = 500;
export const MAX_NEVER_SHARE = 200;

export const SHARE_LEVEL_LABELS = {
  nothing: 'Nothing',
  basics: 'Basics',
  free_times: 'Free times',
  everything: 'Everything',
};

const PERSON_KEYS = ['id', 'name', 'identifiers', 'level', 'notes'];
const NEVER_SHARE_KEYS = ['label', 'phrase'];
const MAX_NAME_LENGTH = 120;
const MAX_IDENTIFIER_LENGTH = 120;
const MAX_IDENTIFIERS = 10;
const MAX_NOTES_LENGTH = 1000;
const MAX_LABEL_LENGTH = 120;
const MIN_PHRASE_LENGTH = 2;
const MAX_PHRASE_LENGTH = 200;

let idCounter = 0;

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function newId(prefix) {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

/**
 * Fold text for case-insensitive matching that is also safe for Persian and
 * Arabic script variants: unify yeh, kaf and heh, drop tatweel and harakat,
 * drop zero-width joiners and collapse spaces.
 */
export function foldText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u064A\u0649]/g, '\u06CC')
    .replace(/\u0643/g, '\u06A9')
    .replace(/\u0629/g, '\u0647')
    .replace(/\u0640/g, '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Validate a person input with a strict key whitelist.
 * A missing level always defaults to Nothing.
 */
export function validatePersonInput(input) {
  if (!isPlain(input)) return { ok: false, message: 'The person details are not valid.' };
  for (const key of Object.keys(input)) {
    if (!PERSON_KEYS.includes(key)) {
      return { ok: false, message: `The person field “${key}” is not allowed.` };
    }
  }

  let id = '';
  if (input.id !== undefined) {
    if (typeof input.id !== 'string') return { ok: false, message: 'The person id is not valid.' };
    id = input.id.trim();
    if (!id || id.length > 120) return { ok: false, message: 'The person id is not valid.' };
  }

  if (typeof input.name !== 'string') return { ok: false, message: 'A person needs a name.' };
  const name = input.name.trim();
  if (!name) return { ok: false, message: 'A person needs a name.' };
  if (name.length > MAX_NAME_LENGTH) {
    return { ok: false, message: `The name can have up to ${MAX_NAME_LENGTH} characters.` };
  }

  const identifiers = [];
  if (input.identifiers !== undefined) {
    if (!Array.isArray(input.identifiers)) {
      return { ok: false, message: 'The identifiers must be a list.' };
    }
    if (input.identifiers.length > MAX_IDENTIFIERS) {
      return {
        ok: false,
        message: `A person can have up to ${MAX_IDENTIFIERS} identifiers.`,
      };
    }
    const seen = new Set();
    for (const raw of input.identifiers) {
      if (typeof raw !== 'string') {
        return { ok: false, message: 'Each identifier must be text.' };
      }
      const value = raw.trim();
      if (!value) return { ok: false, message: 'An identifier cannot be empty.' };
      if (value.length > MAX_IDENTIFIER_LENGTH) {
        return {
          ok: false,
          message: `Each identifier can have up to ${MAX_IDENTIFIER_LENGTH} characters.`,
        };
      }
      const folded = foldText(value);
      if (seen.has(folded)) continue;
      seen.add(folded);
      identifiers.push(value);
    }
  }

  let level = DEFAULT_SHARE_LEVEL;
  if (input.level !== undefined) {
    if (typeof input.level !== 'string' || !SHARE_LEVELS.includes(input.level)) {
      return { ok: false, message: 'The sharing level is not available.' };
    }
    level = input.level;
  }

  let notes = '';
  if (input.notes !== undefined) {
    if (typeof input.notes !== 'string') {
      return { ok: false, message: 'The notes must be text.' };
    }
    notes = input.notes.trim();
    if (notes.length > MAX_NOTES_LENGTH) {
      return { ok: false, message: `The notes can have up to ${MAX_NOTES_LENGTH} characters.` };
    }
  }

  return { ok: true, person: { id, name, identifiers, level, notes } };
}

/**
 * Validate a Never share input with a strict key whitelist.
 * A missing label defaults to the phrase.
 */
export function validateNeverShareInput(input) {
  if (!isPlain(input)) return { ok: false, message: 'The Never share entry is not valid.' };
  for (const key of Object.keys(input)) {
    if (!NEVER_SHARE_KEYS.includes(key)) {
      return { ok: false, message: `The Never share field “${key}” is not allowed.` };
    }
  }

  if (typeof input.phrase !== 'string') {
    return { ok: false, message: 'A Never share entry needs a phrase.' };
  }
  const phrase = input.phrase.trim();
  if (phrase.length < MIN_PHRASE_LENGTH) {
    return {
      ok: false,
      message: `The phrase must have at least ${MIN_PHRASE_LENGTH} characters.`,
    };
  }
  if (phrase.length > MAX_PHRASE_LENGTH) {
    return {
      ok: false,
      message: `The phrase can have up to ${MAX_PHRASE_LENGTH} characters.`,
    };
  }

  let label = phrase.length <= MAX_LABEL_LENGTH ? phrase : phrase.slice(0, MAX_LABEL_LENGTH).trim();
  if (input.label !== undefined) {
    if (typeof input.label !== 'string') {
      return { ok: false, message: 'The label must be text.' };
    }
    const trimmed = input.label.trim();
    if (trimmed.length > MAX_LABEL_LENGTH) {
      return { ok: false, message: `The label can have up to ${MAX_LABEL_LENGTH} characters.` };
    }
    if (trimmed) label = trimmed;
  }

  return { ok: true, entry: { label, phrase } };
}

/** Merge any stored or partial value with safe defaults. Never throws. */
export function normalizePeopleStore(raw) {
  const source = isPlain(raw) ? raw : {};
  const people = [];
  const seenPersonIds = new Set();
  if (Array.isArray(source.people)) {
    for (const item of source.people) {
      if (people.length >= MAX_PEOPLE) break;
      if (!isPlain(item)) continue;
      const checked = validatePersonInput(item);
      if (!checked.ok) continue;
      const person = checked.person;
      let id = person.id;
      if (!id || seenPersonIds.has(id)) id = newId('person');
      while (seenPersonIds.has(id)) id = newId('person');
      seenPersonIds.add(id);
      people.push({ ...person, id });
    }
  }

  const neverShare = [];
  const seenNeverIds = new Set();
  const seenPhrases = new Set();
  if (Array.isArray(source.neverShare)) {
    for (const item of source.neverShare) {
      if (neverShare.length >= MAX_NEVER_SHARE) break;
      if (!isPlain(item)) continue;
      const checked = validateNeverShareInput({
        phrase: item.phrase,
        ...(item.label !== undefined ? { label: item.label } : {}),
      });
      if (!checked.ok) continue;
      const entry = checked.entry;
      const folded = foldText(entry.phrase);
      if (!folded || seenPhrases.has(folded)) continue;
      seenPhrases.add(folded);
      const rawId = typeof item.id === 'string' ? item.id.trim() : '';
      let id = rawId && rawId.length <= 120 ? rawId : '';
      if (!id || seenNeverIds.has(id)) id = newId('never');
      while (seenNeverIds.has(id)) id = newId('never');
      seenNeverIds.add(id);
      neverShare.push({ id, label: entry.label, phrase: entry.phrase });
    }
  }

  return { people, neverShare };
}

/** Add a new person or update an existing one by id. */
export function upsertPerson(store, input) {
  const checked = validatePersonInput(input);
  if (!checked.ok) return { ok: false, message: checked.message };
  const next = normalizePeopleStore(store);
  const person = checked.person;
  const index = person.id ? next.people.findIndex((item) => item.id === person.id) : -1;
  if (index >= 0) {
    const updated = { ...person, id: next.people[index].id };
    next.people[index] = updated;
    return { ok: true, store: next, person: updated };
  }
  if (next.people.length >= MAX_PEOPLE) {
    return { ok: false, message: `You can keep up to ${MAX_PEOPLE} people.` };
  }
  let id = person.id;
  if (!id || next.people.some((item) => item.id === id)) id = newId('person');
  while (next.people.some((item) => item.id === id)) id = newId('person');
  const created = { ...person, id };
  next.people.push(created);
  return { ok: true, store: next, person: created };
}

/** Remove a person by id. */
export function deletePerson(store, id) {
  const next = normalizePeopleStore(store);
  const key = typeof id === 'string' ? id.trim() : '';
  const index = key ? next.people.findIndex((item) => item.id === key) : -1;
  if (index < 0) return { ok: false, message: 'That person was not found.' };
  next.people.splice(index, 1);
  return { ok: true, store: next };
}

/** Add a phrase to the global Never share list. */
export function addNeverShare(store, input) {
  const checked = validateNeverShareInput(input);
  if (!checked.ok) return { ok: false, message: checked.message };
  const next = normalizePeopleStore(store);
  const folded = foldText(checked.entry.phrase);
  if (next.neverShare.some((item) => foldText(item.phrase) === folded)) {
    return { ok: false, message: 'That phrase is already on the Never share list.' };
  }
  if (next.neverShare.length >= MAX_NEVER_SHARE) {
    return {
      ok: false,
      message: `The Never share list can hold up to ${MAX_NEVER_SHARE} phrases.`,
    };
  }
  let id = newId('never');
  while (next.neverShare.some((item) => item.id === id)) id = newId('never');
  const entry = { id, label: checked.entry.label, phrase: checked.entry.phrase };
  next.neverShare.push(entry);
  return { ok: true, store: next, entry };
}

/** Remove a phrase from the Never share list by id. */
export function removeNeverShare(store, id) {
  const next = normalizePeopleStore(store);
  const key = typeof id === 'string' ? id.trim() : '';
  const index = key ? next.neverShare.findIndex((item) => item.id === key) : -1;
  if (index < 0) return { ok: false, message: 'That phrase was not found on the Never share list.' };
  next.neverShare.splice(index, 1);
  return { ok: true, store: next };
}

/**
 * Check one outgoing message against the rules.
 * Step 1: Never share always comes first, even when the person is set to Everything.
 * Step 2: Match the recipient to a person; an unknown person defaults to Nothing.
 */
export function checkOutgoingMessage(input) {
  const source = isPlain(input) ? input : {};
  const store = normalizePeopleStore(source.store);
  const text = typeof source.text === 'string' ? source.text : '';
  const foldedText = foldText(text);
  const recipient = typeof source.recipient === 'string' ? source.recipient.trim() : '';
  const foldedRecipient = foldText(recipient);

  const person = recipient
    ? (store.people.find(
        (item) =>
          foldText(item.name) === foldedRecipient ||
          item.identifiers.some((identifier) => foldText(identifier) === foldedRecipient),
      ) ?? null)
    : null;
  const level = person ? person.level : DEFAULT_SHARE_LEVEL;

  const matchedNeverShare = [];
  if (foldedText) {
    for (const entry of store.neverShare) {
      const foldedPhrase = foldText(entry.phrase);
      if (foldedPhrase && foldedText.includes(foldedPhrase)) matchedNeverShare.push(entry.phrase);
    }
  }
  if (matchedNeverShare.length > 0) {
    return {
      allowed: false,
      reason: 'never_share',
      matchedNeverShare,
      level,
      person,
      message: 'Blocked: this message matches your Never share list.',
    };
  }

  if (!person) {
    return {
      allowed: false,
      reason: 'unknown_person',
      level: DEFAULT_SHARE_LEVEL,
      person: null,
      message: 'No sharing rule is set for this person yet (defaults to Nothing).',
    };
  }

  if (level === 'nothing') {
    return {
      allowed: false,
      reason: 'level_nothing',
      level,
      person,
      message: 'Blocked: sharing for this person is set to Nothing.',
    };
  }

  return {
    allowed: true,
    reason: 'ok',
    level,
    person,
    notes: person.notes,
    message: `Allowed: this person's sharing level is ${SHARE_LEVEL_LABELS[level]}.`,
  };
}

/** Read the people and Never share rules. A missing or corrupt file gives an empty store. */
export async function loadPeoplePrivacy(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return normalizePeopleStore(null);
  try {
    const text = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(text);
    if (!isPlain(parsed)) return normalizePeopleStore(null);
    return normalizePeopleStore(parsed);
  } catch {
    return normalizePeopleStore(null);
  }
}

/** Save the rules atomically: write a temp file in the same folder, then rename. */
export async function savePeoplePrivacy(filePath, store) {
  const normalized = normalizePeopleStore(store);
  await mkdir(dirname(filePath), { recursive: true });
  const tempFile = `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2)}.tmp`;
  try {
    await writeFile(tempFile, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
    await rename(tempFile, filePath);
  } catch (error) {
    await rm(tempFile, { force: true }).catch(() => {});
    throw error;
  }
  return normalized;
}
