// @ts-check
// B-318 (owner screenshot 2026-12-11): the Workshop's chat popover follows NERV's theme, mode and accent: its panel
// and text take the theme's tokens, the floating button and Send take the accent (not Bricks' default blue), the
// message box has a placeholder and the empty log says how to start. Italian and English; axe. In Chrome (run
// `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { tokenStyle } from '../src/dashboard-theme.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: { button: 'Talk to Misato', send: 'Send', start: /Ask Misato/, placeholder: /Ask Misato/ },
  it: { button: 'Parla con Misato', send: 'Invia', start: /Chiedi a Misato/, placeholder: /Chiedi a Misato/ },
};
const LOOKS = /** @type {const} */ ([
  { theme: 'simple', mode: 'dark', accent: 'orange' },
  { theme: 'simple', mode: 'light', accent: 'green' },
  { theme: 'eva', mode: 'dark', accent: 'violet' },
  { theme: 'eva', mode: 'light', accent: 'ochre' },
  { theme: 'simple', mode: 'dark', accent: 'mono' },
]);

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Workshop chat popover follows the theme and accent, with words in its fields (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-wctheme-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-wctheme-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({ version: 1, nodes: [], edges: [], repos: [] });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 't'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const floating = `[...document.querySelectorAll('nerv-workshop-chat button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === ${JSON.stringify(w.button)})`;
      const send = `[...document.querySelectorAll('nerv-workshop-chat button')].find((b) => b.textContent.trim() === ${JSON.stringify(w.send)})`;
      const panel = `document.querySelector('nerv-workshop-chat [role="dialog"]')`;
      // a colour as the browser writes it, so a hex token and a computed rgb() compare
      const norm = (c) =>
        `(() => { const d = document.createElement('i'); d.style.color = ${JSON.stringify(c)}; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v; })()`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!(${floating})`, 30000);
          for (const look of LOOKS) {
            await evaluate(`localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(JSON.stringify(look))})`);
            await page('Page.reload', {});
            await until(`!!(${floating})`, 30000);
            const t = tokenStyle(look);
            const name = `${look.theme} · ${look.mode} · ${look.accent}`;
            await until(`getComputedStyle(${floating}).backgroundColor === ${norm(t['--accent'])}`, 5000).catch(
              () => {},
            );
            assert.equal(
              await evaluate(`getComputedStyle(${floating}).backgroundColor`),
              await evaluate(norm(t['--accent'])),
              `${name}: the floating button takes the accent`,
            );
            await evaluate(`(${floating}).click()`);
            await until(`!!${panel}`, 5000);
            assert.equal(
              await evaluate(`getComputedStyle(${panel}).backgroundColor`),
              await evaluate(norm(t['--panel'])),
              `${name}: the panel takes the theme's panel colour`,
            );
            assert.equal(
              await evaluate(`getComputedStyle(${panel}).color`),
              await evaluate(norm(t['--text'])),
              `${name}: the panel's text takes the theme's text colour`,
            );
            assert.equal(
              await evaluate(`getComputedStyle(${send}).backgroundColor`),
              await evaluate(norm(t['--accent'])),
              `${name}: Send takes the accent`,
            );
            assert.match(
              await evaluate(
                `document.querySelector('nerv-workshop-chat textarea, nerv-workshop-chat input').placeholder`,
              ),
              w.placeholder,
              `${name}: the message box has a placeholder`,
            );
            assert.match(await evaluate(`${panel}.innerText`), w.start, `${name}: the empty log says how to start`);
            await evaluate(AXE_SOURCE);
            assert.deepEqual(await evaluate(axeRun('nerv-workshop-chat')), { violations: [], undecided: [] }, name);
          }
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}
