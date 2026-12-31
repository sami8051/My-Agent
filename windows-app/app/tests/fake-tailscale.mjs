// Fake tailscale program for tests. State and call log live in a JSON file
// named by FAKE_TS_CONFIG. It never touches the real Tailscale.
import fs from 'node:fs';

const configFile = process.env.FAKE_TS_CONFIG;
if (!configFile) {
  process.stderr.write('FAKE_TS_CONFIG is missing\n');
  process.exit(2);
}
const args = process.argv.slice(2);

function read() {
  return JSON.parse(fs.readFileSync(configFile, 'utf8'));
}
function write(config) {
  fs.writeFileSync(configFile, JSON.stringify(config));
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const config = read();
config.calls = Array.isArray(config.calls) ? config.calls : [];
config.calls.push(args);
write(config);

if (config.holdPipes) {
  const { spawn } = await import('node:child_process');
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1500);'], {
    stdio: 'inherit',
    windowsHide: true,
  });
  holder.unref();
}

if (config.delayMs > 0) await sleep(config.delayMs);

if (args[0] === 'status' && args[1] === '--json') {
  if (config.statusExit) {
    process.stderr.write(config.statusStderr ?? 'status failed\n');
    process.exit(config.statusExit);
  }
  process.stdout.write(JSON.stringify(config.status ?? {}));
  process.exit(0);
}

if (args[0] === 'serve' && args[1] === 'status' && args[2] === '--json') {
  if (config.serveStatusExit) {
    if (config.serveStatusStderr) process.stderr.write(String(config.serveStatusStderr));
    process.exit(config.serveStatusExit);
  }
  if (Object.prototype.hasOwnProperty.call(config, 'serveStatusRawOnce')) {
    const raw = config.serveStatusRawOnce;
    delete config.serveStatusRawOnce;
    write(config);
    process.stdout.write(String(raw));
    process.exit(0);
  }
  if (Object.prototype.hasOwnProperty.call(config, 'serveStatusRaw')) {
    process.stdout.write(String(config.serveStatusRaw));
    process.exit(0);
  }
  process.stdout.write(JSON.stringify(config.serve ?? {}));
  process.exit(0);
}

if (args[0] === 'serve') {
  const current = read();
  const host = current.status && current.status.Self && typeof current.status.Self.DNSName === 'string'
    ? current.status.Self.DNSName.replace(/\.$/, '').toLowerCase()
    : '';
  const hostKey = `${host}:443`;
  current.serve = current.serve && typeof current.serve === 'object' ? current.serve : {};
  if (!current.serve.Web || typeof current.serve.Web !== 'object') current.serve.Web = {};

  const setPathAt = args.indexOf('--set-path');
  if (args.includes('off')) {
    if (setPathAt !== -1 && args[setPathAt + 1]) {
      const pathName = args[setPathAt + 1];
      const entry = current.serve.Web[hostKey];
      if (entry && entry.Handlers && entry.Handlers[pathName] !== undefined) {
        delete entry.Handlers[pathName];
      }
    }
    write(current);
    process.exit(0);
  }

  if (args.includes('--bg')) {
    if (current.httpsNotEnabled) {
      process.stderr.write(`${current.httpsLink ?? 'HTTPS is not enabled'}\n`);
      process.exit(1);
    }
    if (setPathAt !== -1) {
      const pathName = args[setPathAt + 1];
      const target = args[setPathAt + 2];
      if (!current.serve.Web[hostKey]) current.serve.Web[hostKey] = { Handlers: {} };
      if (!current.serve.Web[hostKey].Handlers) current.serve.Web[hostKey].Handlers = {};
      current.serve.Web[hostKey].Handlers[pathName] = { Proxy: target };
      write(current);
      process.exit(0);
    }
    const portText = args[2];
    if (!/^\d+$/.test(portText ?? '')) {
      process.stderr.write('bad serve target\n');
      process.exit(2);
    }
    if (!current.serve.Web[hostKey]) current.serve.Web[hostKey] = { Handlers: {} };
    if (!current.serve.Web[hostKey].Handlers) current.serve.Web[hostKey].Handlers = {};
    current.serve.Web[hostKey].Handlers['/'] = { Proxy: `http://127.0.0.1:${portText}` };
    write(current);
    process.exit(0);
  }
}

process.stderr.write(`fake tailscale: unknown command ${args.join(' ')}\n`);
process.exit(2);
