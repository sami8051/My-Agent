// Tests for the connection code window page: a small HTML text with a
// hash-only CSP, the key text never in the page, and escaped phone names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildPhoneCodePage } from '../phone-code-page.mjs';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';

function cspOf(html) {
  const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
  assert.ok(meta, 'the page has a CSP meta tag');
  return meta[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&');
}

test('the code page uses a hash-only CSP for its own script', () => {
  const html = buildPhoneCodePage({
    svg: SVG,
    phoneName: 'Alice',
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  });
  const csp = cspOf(html);
  assert.ok(csp.startsWith("default-src 'none'; script-src 'sha256-"));
  const scriptSrc = csp.split('script-src ')[1].split(';')[0];
  assert.equal(scriptSrc.includes('unsafe-inline'), false);
  assert.equal(scriptSrc.includes('unsafe-eval'), false);
  assert.ok(csp.includes("connect-src 'none'"));
  assert.ok(csp.includes("frame-src 'none'"));
  assert.ok(csp.includes("form-action 'none'"));
  assert.ok(csp.includes("base-uri 'none'"));
  const script = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(script, 'the page script is inline');
  const hash = `sha256-${createHash('sha256').update(script[1], 'utf8').digest('base64')}`;
  assert.ok(csp.includes(`'${hash}'`), 'the CSP lists the exact script hash');
  assert.equal(html.includes('<script src'), false);
  assert.ok(html.includes('src="http') === false, 'no outside resources');
  assert.ok(html.includes('x-dns-prefetch-control'));
});

test('the code is covered at first, and the SVG is inline without the key text', () => {
  const html = buildPhoneCodePage({
    svg: SVG,
    phoneName: 'Alice <b>&"\'',
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  });
  assert.ok(html.includes('<div id="cover">'));
  assert.ok(html.includes('The code is hidden.'));
  assert.ok(html.includes('<button id="show" type="button">Show code</button>'));
  assert.ok(html.includes('<button id="close" type="button">Close</button>'));
  assert.ok(html.includes('body:not(.shown) #code { display: none; }'));
  assert.ok(html.includes(SVG));
  assert.ok(html.includes('Add Alice &lt;b&gt;&amp;&quot;&#39;'), 'the phone name is escaped');
  assert.equal(html.includes('Alice <b>'), false);
  assert.ok(html.includes('window.__cover = function()'));
  assert.ok(html.includes('window.__show = function()'));
  assert.ok(html.includes('prefers-reduced-motion'));
  assert.throws(() => buildPhoneCodePage({ svg: '', phoneName: 'A', expiresAt: new Date().toISOString() }), /no code/);
  assert.throws(() => buildPhoneCodePage({ svg: 'not svg', phoneName: 'A', expiresAt: new Date().toISOString() }), /no code/);
});
