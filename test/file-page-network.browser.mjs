// @ts-check
// B-647-T06: an HTML page that NERV shows opens no connection, when it opens and when it is pressed. Counted where they
// arrive, at the socket: a browser can open one without asking for anything. The same page goes out as it stands from
// another server, with the same policy, to prove that this browser acts on such pages at all; the headless shell does
// not, and then nothing is proven here. It needs a whole Chrome and no build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FILE_PAGE_POLICY } from '../src/file-page.ts';
import { cleaned } from '../src/page-clean.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';
import { wholeChrome } from '../tools/test-chrome.mjs';
import { browser } from './fixtures/browser.mjs';

/**
 * Elements of a drawing or a formula whose text a browser that looks ahead takes for the end of them, so that it finds a
 * hint where the page has none: in a comment, or in an attribute.
 */
const AHEAD = ['svg style', 'svg title', 'svg textarea', 'svg xmp', 'svg noembed', 'math style'];
const HINTS = [
  ...['prerender', 'preconnect', 'preconnect-cors', 'preconnect-in-a-frame', 'press'],
  ...AHEAD.flatMap((x) => [`comment in ${x}`, `attribute in ${x}`]),
];
/**
 * Text that goes out as it stands, inside an element of a drawing or a formula: each is a page of its own. Between the
 * two stands an element in which a drawing or a formula holds HTML.
 */
const NESTED = ['svg', 'math'].flatMap((around) =>
  ['title', 'style', 'textarea', 'xmp', 'noembed', 'noframes'].flatMap((outer) =>
    ['style', 'xmp', 'noembed', 'noframes'].map((inner) => [around, outer, inner]),
  ),
);
/** What the cleaning must leave as it looks: `<` in a text and in a picture of the style, and a drawing. */
const NORMAL = `<!doctype html><style><!--
h1::before{content:"a < b "}
div{width:80px;height:40px;background:url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="green"/></svg>')}
--></style><h1>Look</h1><div></div><pre>

 two lines down</pre><svg width="90" height="90"><style>circle{fill:red}</style><circle cx="40" cy="40" r="30"/><title>a &lt; b</title></svg>`;
/** @typedef {string} Hint */

/** @param {import('node:net').Server | import('node:http').Server} server */
const listen = async (server) => {
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  return `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
};

/** A place for each hint to reach, and how many connections came to it. */
async function places() {
  const count = /** @type {Record<Hint, number>} */ ({});
  const at = /** @type {Record<Hint, string>} */ ({});
  /** @type {import('node:net').Server[]} */
  const servers = [];
  for (const hint of HINTS) {
    count[hint] = 0;
    const server = createServer((socket) => {
      count[hint]++;
      socket.on('error', () => {});
      socket.on('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok'));
    });
    at[hint] = await listen(server);
    servers.push(server);
  }
  // What the policy does hold: no browser is known to reach these, so they prove nothing about this one.
  let held = 0;
  const quiet = createServer((socket) => void (held++, socket.destroy()));
  const far = await listen(quiet);
  servers.push(quiet);
  const html = `<!doctype html><style>@import "${far}/a.css";@font-face{font-family:x;src:url(${far}/x.woff)}h1{font-family:x;background:url(${far}/b.png)}</style>
<img src="${far}/c.png"><video poster="${far}/d.png" src="${far}/e.mp4" autoplay></video><svg><image href="${far}/f.png"/></svg>
${['style', 'xmp', 'noembed', 'noframes'].map((x) => `<${x}><link rel=preconnect href=${far}></${x}><svg><foreignObject><${x}><link rel=preconnect href=${far}></${x}></foreignObject></svg>`).join('\n')}
<title>Map</title><h1>Map</h1>
<link rel="prerender" href="${at.prerender}/"><link rel="preconnect" href="${at.preconnect}">
<link rel="preconnect" href="${at['preconnect-cors']}" crossorigin>
<iframe srcdoc="&lt;link rel=preconnect href=${at['preconnect-in-a-frame']}&gt;"></iframe>
${AHEAD.map((x) => {
  const [around, name] = x.split(' ');
  const hint = (/** @type {string} */ to) => `</${name}><link rel=preconnect href=${to}>`;
  return `<${around}><${name}><!--${hint(at[`comment in ${x}`])}--></${name}></${around}>
<${around}><${name}><g title="${hint(at[`attribute in ${x}`])}"></g></${name}></${around}>`;
}).join('\n')}
<a href="${at.press}/" style="position:fixed;inset:0">Go</a>`;
  return { count, held: () => held, html, close: () => servers.forEach((s) => s.close()) };
}

test('an HTML page that NERV shows opens no connection, also when it is pressed', { timeout: 120_000 }, async (t) => {
  const chrome = wholeChrome();
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-page-net-')));
  const root = join(home, 'web');
  mkdirSync(root);
  mkdirSync(join(home, 'code'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Host</title>');
  const store = new Store(':memory:', undefined, { home });
  const terminals = new Terminals({
    folders: () => [],
    record: { open: async () => '', close: async () => {} },
    startHost: () => ({ send: () => {}, stop: async () => {} }),
    guard: (command) => command,
  });
  const token = 't'.repeat(32);
  const files = () => ({ home, projects: [], denied: [] });
  const server = makeServer(store, token, { webRoot: root, terminals, files });
  const nerv = await listen(server);
  const [there, control] = [await places(), await places()];
  writeFileSync(join(home, 'code/map.html'), there.html);
  /** How many connections each nested form opened, as it stands and cleaned. */
  const nested = { raw: NESTED.map(() => 0), clean: NESTED.map(() => 0) };
  /** @type {import('node:net').Server[]} */
  const doors = [];
  /** @type {Record<string, string>} */
  const pages = { '/page': control.html, '/normal': NORMAL, '/normal-clean': cleaned(NORMAL) ?? 'refused' };
  for (const kind of /** @type {const} */ (['raw', 'clean']))
    for (const [i, [around, outer, inner]] of NESTED.entries()) {
      const door = createServer((socket) => void (nested[kind][i]++, socket.destroy()));
      doors.push(door);
      const holds = around === 'svg' ? 'desc' : 'mi';
      const page = `<${around}><${outer}><${holds}><${inner}></${outer}><link rel=preconnect href="${await listen(door)}"></${inner}></${holds}></${outer}></${around}>`;
      pages[`/${kind}/${i}`] = kind === 'raw' ? page : (cleaned(page) ?? 'refused');
    }
  // As NERV sent it once: the policy, and the file as it stands.
  const plain = createHttp((req, res) => {
    const page = pages[req.url ?? ''];
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      ...(page !== undefined && { 'Content-Security-Policy': FILE_PAGE_POLICY, 'Referrer-Policy': 'no-referrer' }),
    });
    res.end(page ?? '<!doctype html><title>Host</title>');
  });
  const other = await listen(plain);
  const call = async (/** @type {string} */ path, /** @type {string} */ bearer, /** @type {unknown} */ value) =>
    (
      await fetch(`${nerv}/api/${path}`, {
        method: 'POST',
        body: JSON.stringify(value),
        headers: { ...(bearer && { authorization: `Bearer ${bearer}` }), 'content-type': 'application/json' },
      })
    ).json();
  try {
    if (!chrome) return void unproven(t, 'there is no whole Chrome');
    const { code } = await call('session/codes', token, {});
    const session = (await call('session/exchange', '', { code })).token;
    const { ticket } = await call('files/page', session, { place: 'home', path: 'code/map.html' });
    /** @type {string[]} */
    let looks = [];
    await browser(
      async ({ page, evaluate, until }) => {
        const show = async (/** @type {string} */ origin, /** @type {string} */ path) => {
          await page('Page.navigate', { url: `${origin}/` });
          await until(`document.readyState === 'complete'`);
          await evaluate(`new Promise((done) => {
            const frame = document.createElement('iframe');
            frame.setAttribute('sandbox', '');
            frame.style = 'position:fixed;inset:0;width:100%;height:100%;border:0';
            frame.onload = () => done(true);
            frame.src = ${JSON.stringify(path)};
            document.body.append(frame);
          })`);
          await new Promise((done) => setTimeout(done, 3000));
          for (const type of ['mousePressed', 'mouseReleased'])
            await page('Input.dispatchMouseEvent', { type, x: 400, y: 400, button: 'left', clickCount: 1 });
          await new Promise((done) => setTimeout(done, 2000));
        };
        const frames = async (/** @type {string[]} */ paths) => {
          await page('Page.navigate', { url: `${other}/` });
          await until(`document.readyState === 'complete'`);
          await evaluate(`Promise.all(${JSON.stringify(paths)}.map((path) => new Promise((done) => {
            const frame = document.createElement('iframe');
            frame.setAttribute('sandbox', '');
            frame.onload = () => done(true);
            frame.src = path;
            document.body.append(frame);
          }))).then(() => true)`);
          await new Promise((done) => setTimeout(done, 1500));
          return (await page('Page.captureScreenshot', { format: 'png' })).data;
        };
        for (const kind of ['raw', 'clean']) await frames(NESTED.map((_, i) => `/${kind}/${i}`));
        looks = [await frames(['/normal']), await frames(['/normal-clean']), await frames(['/none'])];
        await show(other, '/page');
        await show(nerv, `/api/files/page?ticket=${ticket}`);
      },
      { chrome },
    );
    t.diagnostic(`as it stands: ${JSON.stringify(control.count)}`);
    t.diagnostic(`from NERV: ${JSON.stringify(there.count)}`);
    assert.deepEqual(there.count, Object.fromEntries(HINTS.map((hint) => [hint, 0])));
    assert.equal(there.held(), 0, 'styles, pictures and films');
    const opened = (/** @type {number[]} */ counts) => NESTED.filter((_, i) => counts[i]).map((x) => x.join(' '));
    t.diagnostic(`nested, as they stand: ${opened(nested.raw).length} of ${NESTED.length}`);
    assert.deepEqual(opened(nested.clean), [], 'nested forms');
    assert.ok(looks[0] === looks[1] && looks[0] !== looks[2], 'a normal page looks the same');
    // Not every nested form deceives this browser; with none that does, the others say nothing.
    if (!opened(nested.raw).length) unproven(t, 'this browser does not act on any nested form');
    const idle = HINTS.filter((hint) => !control.count[hint]);
    if (idle.length) unproven(t, `this browser does not act on: ${idle.join(', ')}`);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(() => done(undefined)));
    plain.closeAllConnections();
    plain.close();
    there.close();
    control.close();
    doors.forEach((s) => s.close());
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

/**
 * No connection came, and none would have come from a page that asks for them: that is no pass. In CI, where a whole
 * Chrome is, it fails.
 * @param {import('node:test').TestContext} t
 * @param {string} why
 */
function unproven(t, why) {
  if (process.env.CI) assert.fail(`not proven here: ${why}`);
  t.skip(`not proven here: ${why}`);
}
