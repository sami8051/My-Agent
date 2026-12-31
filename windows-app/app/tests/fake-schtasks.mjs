// Fake Task Scheduler for the About tests: records every call and answers as
// the environment says. No real scheduled task is touched or started.
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_SCHTASKS_LOG)
  appendFileSync(process.env.FAKE_SCHTASKS_LOG, `${JSON.stringify(args)}\n`);
if (process.env.FAKE_SCHTASKS_MISSING === '1') {
  process.stderr.write('ERROR: The system cannot find the file specified.\n');
  process.exit(1);
}
if (args[0] === '/Query') {
  process.stdout.write('TaskName: \\My Agent nightly update\n');
  process.exit(0);
}
if (args[0] === '/Run') {
  process.stdout.write('SUCCESS: Attempted to run the scheduled task "My Agent nightly update".\n');
  process.exit(0);
}
process.stderr.write(`fake schtasks: unexpected ${args.join(' ')}\n`);
process.exit(1);
