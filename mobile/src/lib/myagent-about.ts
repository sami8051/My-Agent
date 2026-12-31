// Settings, About: versions of n8n and Nod, last update check, Update now and
// the restart question (TASK-19W 5; PC routes from TASK-2P C).

export const ABOUT_RESTART_QUESTION = 'My Agent will restart. Now or tonight?';
export const ABOUT_OLDER_SERVER_MESSAGE = 'This PC does not show update details yet. Update My Agent on your PC.';
export const ABOUT_READ_ERROR = 'Could not read the update details from your PC.';
export const ABOUT_UPDATE_STARTED = 'An update was started on your PC.';

export interface MyAgentProgress {
  at: string | null;
  step: string;
  line: string;
  done: boolean;
  question: string;
  lines: string[];
}

export interface MyAgentAbout {
  myAgent: string;
  nod: string;
  n8n: string;
  newestN8n: string;
  lastLook: string | null;
  lastResult: string;
  progress: MyAgentProgress | null;
  updateRunning: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseProgress(value: unknown): MyAgentProgress | null {
  if (!isRecord(value)) return null;
  const lines = Array.isArray(value.lines)
    ? value.lines.filter((entry): entry is string => typeof entry === 'string').slice(-12)
    : [];
  return {
    at: typeof value.at === 'string' ? value.at : null,
    step: text(value.step),
    line: text(value.line),
    done: value.done === true,
    question: text(value.question),
    lines,
  };
}

/** Read the answer of GET /api/myagent/about. Null when it is not an object. */
export function parseMyAgentAbout(raw: unknown): MyAgentAbout | null {
  if (!isRecord(raw)) return null;
  const progress = parseProgress(raw.progress);
  return {
    myAgent: text(raw.myAgent),
    nod: text(raw.nod),
    n8n: text(raw.n8n),
    newestN8n: text(raw.newestN8n),
    lastLook: typeof raw.lastLook === 'string' && raw.lastLook.trim() ? raw.lastLook.trim() : null,
    lastResult: text(raw.lastResult),
    progress,
    updateRunning: raw.updateRunning === true,
  };
}

/** "2.50.23, newest 3.7.9" when a newer version was found, else the installed one. */
export function n8nVersionLine(about: MyAgentAbout | null): string {
  if (!about || !about.n8n) return 'Not known';
  if (about.newestN8n && about.newestN8n !== about.n8n) return `${about.n8n}, newest ${about.newestN8n}`;
  return about.n8n;
}

export function nodVersionLine(about: MyAgentAbout | null): string {
  if (!about || !about.nod) return 'Not known';
  return about.nod;
}

export function myAgentVersionLine(about: MyAgentAbout | null): string {
  if (!about || !about.myAgent) return 'Not known';
  return about.myAgent;
}

/** The three lines shown while an update runs ("Checking…", "Updating n8n…", "Building Nod 0.12.0…"). */
export function aboutProgressLines(about: MyAgentAbout | null): string[] {
  if (!about || !about.updateRunning) return [];
  const lines = about.progress?.lines?.filter((line) => line.trim() !== '') ?? [];
  if (lines.length > 0) return lines;
  const line = about.progress?.line?.trim();
  return line ? [line] : ['Checking…'];
}

/** The restart question of a My Agent update started by hand, when it is ready. */
export function aboutRestartQuestion(about: MyAgentAbout | null): string {
  if (!about || !about.updateRunning && !about.progress) return '';
  const question = about.progress?.question?.trim() ?? '';
  if (!question) return '';
  return question;
}

/** True when the last update result says that an update failed. */
export function aboutUpdateFailed(about: MyAgentAbout | null): boolean {
  if (!about || !about.lastResult) return false;
  return /\b(failed|did not|stays)\b/i.test(about.lastResult);
}

/** Last update check line for the About section. */
export function aboutLastCheckLine(about: MyAgentAbout | null): string {
  if (!about || !about.lastLook) return 'No update check yet';
  const time = Date.parse(about.lastLook);
  if (!Number.isFinite(time)) return about.lastLook;
  return new Date(time).toLocaleString();
}

/** The new versions and one plain sentence at the end of an update. */
export function aboutFinishLine(about: MyAgentAbout | null): string {
  if (!about) return '';
  const versions = `n8n ${n8nVersionLine(about)}, Nod ${nodVersionLine(about)}.`;
  const sentence = about.lastResult.trim();
  return sentence ? `${versions} ${sentence}` : versions;
}

/** The label of the Update now row while it is busy or ready. */
export function aboutUpdateButtonLabel(about: MyAgentAbout | null, watching = false): string {
  if (about?.updateRunning || watching) {
    const last = aboutProgressLines(about).at(-1);
    return last && last !== 'Checking…' ? last : 'Checking…';
  }
  return 'Update now';
}

export function aboutUpdateDisabled(about: MyAgentAbout | null, watching = false): boolean {
  return Boolean(about?.updateRunning || watching);
}
