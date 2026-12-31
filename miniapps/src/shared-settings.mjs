// Shared small settings that have no other home (TASK-2P B4).
// One fixed list of names and checks for every value. Both the phone and the
// Windows app read and change these through /api/shared-settings. The server
// keeps the only copy; an old phone that never calls this route still works.

import { AppError } from './checks.mjs';

export const SHARED_SETTING_NAMES = [
  'messageDrafts',
  'lastOpenedChat',
  'spokenReply',
  'morningBriefTicks',
  'libraryPrefs',
  'notificationSettings',
  'voiceLanguage',
];

const MAX_KEYS = 200;
const MAX_TEXT = 20000;
const MAX_ID = 160;

function plain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function textOrEmpty(value, name, max) {
  if (typeof value !== 'string') throw new AppError(400, `${name} must be text.`);
  if (value.length > max) throw new AppError(400, `${name} must be at most ${max} characters.`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    throw new AppError(400, `${name} has a character that cannot be used.`);
  }
  return value;
}

function idText(value, name) {
  const text = textOrEmpty(value, name, MAX_ID);
  if (text === '') throw new AppError(400, `${name} must not be empty.`);
  return text;
}

function checkDrafts(value) {
  if (!plain(value)) throw new AppError(400, 'messageDrafts must be an object of chat drafts.');
  const keys = Object.keys(value);
  if (keys.length > MAX_KEYS) throw new AppError(400, `messageDrafts must have at most ${MAX_KEYS} chats.`);
  const out = {};
  for (const key of keys) {
    if (key === '' || key.length > 200) throw new AppError(400, 'A chat key in messageDrafts must be 1 to 200 characters.');
    const record = value[key];
    if (!plain(record)) throw new AppError(400, 'Each messageDrafts value must be an object with text and replyToId.');
    const unknown = Object.keys(record).filter((name) => name !== 'text' && name !== 'replyToId');
    if (unknown.length) throw new AppError(400, `Unknown field "${unknown[0]}" in a draft.`);
    const text = textOrEmpty(record.text, 'A draft text', MAX_TEXT);
    let replyToId = null;
    if (record.replyToId !== undefined && record.replyToId !== null) {
      replyToId = textOrEmpty(record.replyToId, 'A draft replyToId', MAX_ID);
    }
    if (text === '' && replyToId === null) continue;
    out[key] = { text, replyToId };
  }
  return out;
}

function checkTicks(value) {
  if (!plain(value)) throw new AppError(400, 'morningBriefTicks must be an object of true or false values.');
  const keys = Object.keys(value);
  if (keys.length > MAX_KEYS * 5) throw new AppError(400, 'morningBriefTicks has too many points.');
  const out = {};
  for (const key of keys) {
    if (key === '' || key.length > 200) throw new AppError(400, 'A tick key must be 1 to 200 characters.');
    if (typeof value[key] !== 'boolean') throw new AppError(400, 'Each morningBriefTicks value must be true or false.');
    if (value[key]) out[key] = true;
  }
  return out;
}

function checkLibrary(value) {
  if (!plain(value)) throw new AppError(400, 'libraryPrefs must be an object with pinned and opened lists.');
  const unknown = Object.keys(value).filter((name) => name !== 'pinned' && name !== 'opened');
  if (unknown.length) throw new AppError(400, `Unknown field "${unknown[0]}" in libraryPrefs.`);
  const clean = (list, name) => {
    if (list === undefined) return [];
    if (!Array.isArray(list)) throw new AppError(400, `${name} must be a list of entry ids.`);
    if (list.length > MAX_KEYS) throw new AppError(400, `${name} must have at most ${MAX_KEYS} entries.`);
    const seen = [];
    for (const item of list) {
      const id = idText(item, `An entry in ${name}`);
      if (!seen.includes(id)) seen.push(id);
    }
    return seen;
  };
  return { pinned: clean(value.pinned, 'pinned'), opened: clean(value.opened, 'opened') };
}

function checkNotifications(value) {
  if (!plain(value)) throw new AppError(400, 'notificationSettings must be an object with reminders and messages.');
  const unknown = Object.keys(value).filter((name) => name !== 'reminders' && name !== 'messages');
  if (unknown.length) throw new AppError(400, `Unknown field "${unknown[0]}" in notificationSettings.`);
  const out = {};
  for (const name of ['reminders', 'messages']) {
    if (value[name] === undefined) continue;
    if (typeof value[name] !== 'boolean') throw new AppError(400, `notificationSettings.${name} must be true or false.`);
    out[name] = value[name];
  }
  return out;
}

function oneOf(value, name, allowed) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new AppError(400, `${name} must be one of: ${allowed.join(', ')}.`);
  }
  return value;
}

/** Check one named shared setting. Throws AppError(400) on a bad name or value. */
export function checkSharedSetting(name, value) {
  switch (name) {
    case 'messageDrafts':
      return checkDrafts(value);
    case 'lastOpenedChat':
      return idText(value, 'lastOpenedChat');
    case 'spokenReply':
      return oneOf(value, 'spokenReply', ['off', 'on', 'auto']);
    case 'morningBriefTicks':
      return checkTicks(value);
    case 'libraryPrefs':
      return checkLibrary(value);
    case 'notificationSettings':
      return checkNotifications(value);
    case 'voiceLanguage':
      return oneOf(value, 'voiceLanguage', ['auto', 'fa', 'en']);
    default:
      throw new AppError(400, `Unknown setting "${String(name).slice(0, 60)}". Allowed settings: ${SHARED_SETTING_NAMES.join(', ')}.`);
  }
}

/** The default values of every shared setting, before anyone changed one. */
export function defaultSharedSettings() {
  return {
    messageDrafts: {},
    lastOpenedChat: '',
    spokenReply: 'auto',
    morningBriefTicks: {},
    libraryPrefs: { pinned: [], opened: [] },
    notificationSettings: { reminders: true, messages: true },
    voiceLanguage: 'auto',
  };
}
