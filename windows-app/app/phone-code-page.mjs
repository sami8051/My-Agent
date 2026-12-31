// The connection code window page: a small HTML text with a hash-only CSP.
// The code picture is hidden until "Show code" is pressed; the main process
// covers it again on focus loss and after 60 seconds.
import { createHash } from 'node:crypto';

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sha256Base64(text) {
  return createHash('sha256').update(text, 'utf8').digest('base64');
}

const PAGE_SCRIPT = `(function(){
  var shown = false;
  var qr = document.getElementById('code');
  var cover = document.getElementById('cover');
  var showBtn = document.getElementById('show');
  var closeBtn = document.getElementById('close');
  function render() {
    document.body.classList.toggle('shown', shown);
    if (qr) qr.setAttribute('aria-hidden', shown ? 'false' : 'true');
    if (cover) cover.hidden = shown;
    if (showBtn) showBtn.textContent = shown ? 'Hide code' : 'Show code';
  }
  window.__cover = function() { shown = false; render(); };
  window.__show = function() { shown = true; render(); };
  if (showBtn) showBtn.addEventListener('click', function() {
    if (shown) { window.__cover(); return; }
    if (window.myAgentCode && typeof window.myAgentCode.show === 'function') {
      window.myAgentCode.show().then(function(ok) { if (ok) window.__show(); }).catch(function() {});
    }
  });
  if (closeBtn) closeBtn.addEventListener('click', function() {
    if (window.myAgentCode && typeof window.myAgentCode.close === 'function') window.myAgentCode.close();
  });
  render();
})();`;

/**
 * HTML text for the code window. The QR SVG is inline; the key text is not.
 * @param {{ svg: string, phoneName: string, expiresAt: string }} input
 */
export function buildPhoneCodePage({ svg, phoneName, expiresAt }) {
  if (typeof svg !== 'string' || !svg.trim().startsWith('<svg')) throw new Error('There is no code to draw.');
  const hash = `sha256-${sha256Base64(PAGE_SCRIPT)}`;
  const csp = `default-src 'none'; script-src '${hash}'; style-src 'unsafe-inline'; img-src data:; media-src data:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`;
  const name = escapeHtml(phoneName || 'Phone');
  const until = escapeHtml(new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Add phone</title>
<style>
  :root { color-scheme: light dark; --bg:#f7f6f1; --surface:#fdfcf8; --ink:#252821; --muted:#585c52; --line:#dedfd5; --accent:#29362b; --on-accent:#ffffff; }
  @media (prefers-color-scheme: dark) { :root { --bg:#161713; --surface:#1e1f1a; --ink:#f4f3ee; --muted:#b8bcae; --line:#383b33; --accent:#a6c184; --on-accent:#1a1c17; } }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font-family: 'Inter', 'Segoe UI', system-ui, sans-serif; }
  body { padding: 28px 28px 24px; display: flex; flex-direction: column; gap: 18px; min-height: 100vh; }
  h1 { font-size: 22px; font-weight: 600; margin: 0; }
  p { margin: 0; font-size: 14px; line-height: 1.5; color: var(--muted); }
  .steps { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; font-size: 14px; }
  .steps li { display: flex; gap: 8px; align-items: baseline; }
  .steps .tick { color: var(--accent); font-weight: 600; }
  .code-card { position: relative; display: grid; place-items: center; background: var(--surface); border: 1px solid var(--line); border-radius: 16px; padding: 20px; min-height: 300px; }
  #code { width: 260px; height: 260px; }
  #code svg { width: 100%; height: 100%; display: block; }
  body:not(.shown) #code { display: none; }
  #cover { position: absolute; inset: 0; display: grid; place-items: center; align-content: center; gap: 8px; text-align: center; padding: 24px; border-radius: 16px; background: var(--surface); }
  #cover[hidden] { display: none; }
  #cover strong { font-size: 16px; }
  .actions { display: flex; gap: 10px; justify-content: flex-end; margin-top: auto; }
  button { font: inherit; font-size: 14px; font-weight: 500; border-radius: 8px; padding: 10px 16px; min-height: 40px; cursor: pointer; border: 1px solid var(--line); background: var(--surface); color: var(--ink); }
  #show { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
</style>
</head>
<body>
  <h1>Add ${name}</h1>
  <p>Scan this code with My Agent on the phone. The code works until ${until}, and only once.</p>
  <ul class="steps">
    <li><span class="tick" aria-hidden="true">&#10003;</span><span>Tailscale is on for this PC.</span></li>
    <li><span class="tick" aria-hidden="true">&#10003;</span><span>My Agent is open on the phone.</span></li>
    <li><span class="tick" aria-hidden="true">&#10003;</span><span>Show the code and scan it.</span></li>
  </ul>
  <div class="code-card">
    <div id="code" aria-hidden="true">${svg}</div>
    <div id="cover">
      <strong>The code is hidden.</strong>
      <p>Press Show code to see it. It hides again when the window loses the focus or after 60 seconds.</p>
    </div>
  </div>
  <div class="actions">
    <button id="close" type="button">Close</button>
    <button id="show" type="button">Show code</button>
  </div>
  <script>${PAGE_SCRIPT}</script>
</body>
</html>`;
}

export default buildPhoneCodePage;
