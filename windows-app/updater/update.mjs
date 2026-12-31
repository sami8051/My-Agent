// TASK-2Q: pre-update backup status helper for the My Agent updater.
// Plain ASCII only. Reads only the backup config and metadata; never a
// password. The updater records this line before an update is installed.
import fs from 'node:fs';
import path from 'node:path';

export const CONFIG_FILE = 'backup-config.json';
export const STATE_FILE = 'backup-state.json';

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Read the backup status that the updater records before an update.
 * @param {{ appData?: string, testProfile?: boolean }} [options]
 * @returns {{ configured: boolean, ok: boolean, folder: string, file: string, lastVerifiedAt: string, line: string }}
 */
export function preUpdateBackupStatus({ appData = '', testProfile = false } = {}) {
  const empty = {
    configured: false,
    ok: false,
    folder: '',
    file: '',
    lastVerifiedAt: '',
    line: '',
  };
  if (typeof appData !== 'string' || appData.trim() === '') return empty;
  const profile = testProfile ? 'My Agent Setup Test' : 'MyAgent';
  const config = readJson(path.join(appData, profile, CONFIG_FILE));
  if (!config || typeof config.folder !== 'string' || config.folder.trim() === '') return empty;
  const folder = config.folder.trim();
  const state = readJson(path.join(folder, STATE_FILE));
  if (!state || typeof state.lastFile !== 'string' || state.lastFile === '') {
    return {
      configured: true,
      ok: false,
      folder,
      file: '',
      lastVerifiedAt: '',
      line: 'Backup folder is set; no verified backup yet.',
    };
  }
  const lastVerifiedAt =
    typeof state.lastVerifiedAt === 'string' ? state.lastVerifiedAt : '';
  const file = path.basename(state.lastFile);
  const exists = fs.existsSync(path.join(folder, file));
  return {
    configured: true,
    ok: exists,
    folder,
    file,
    lastVerifiedAt,
    line: exists
      ? `Last verified backup: ${file}.`
      : 'The last backup file was not found.',
  };
}

/**
 * Write the pre-update status beside the update result and return it.
 * Never writes a password or any file content.
 */
export function recordPreUpdateBackup({
  appData = '',
  testProfile = false,
  now = new Date().toISOString(),
} = {}) {
  const status = preUpdateBackupStatus({ appData, testProfile });
  if (!status.configured) return status;
  const profile = testProfile ? 'My Agent Setup Test' : 'MyAgent';
  try {
    const folder = path.join(appData, profile);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
      path.join(folder, 'backup-before-update.json'),
      `${JSON.stringify({ at: now, ...status })}\n`,
      'utf8',
    );
  } catch {
    // Recording the status must never stop an update.
  }
  return status;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const args = process.argv.slice(2);
  const value = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] || '' : '';
  };
  const status = preUpdateBackupStatus({
    appData: value('--app-data'),
    testProfile: args.includes('--test-profile'),
  });
  process.stdout.write(`${JSON.stringify(status)}\n`);
}

export default { preUpdateBackupStatus, recordPreUpdateBackup };
