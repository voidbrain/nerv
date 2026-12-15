// @ts-check
// B-405-T01 (owner 2026-12-14: "new dashboard eva style orange is different from old. bigger text, rounded
// corners... must have exact old eva style; new simple style is good"): under EVA · orange, dark and light, the same
// kinds of part on the old dashboard (/dashboard/) and the new one (/full) have the same corners, type and spacing.
// Each pair is an old part and the new part that took its place; Simple is not compared, it keeps its own look. In
// Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';

const BOX = ['border-radius', 'font-size', 'font-family', 'line-height', 'padding', 'border'];

/** [part, old selector, new selector, properties]: the first visible match on each page. */
const PAIRS = /** @type {const} */ ([
  ['page text', 'body', 'nerv-dashboard', ['font-size', 'font-family', 'line-height', 'padding']],
  ['panel', '.panel:has(> .hdr)', 'nerv-panel', ['border-radius', 'border']],
  ['panel header bar', '.panel > .hdr', 'nerv-panel > .panel-head', ['padding', 'background-color', 'border-bottom']],
  [
    'panel title',
    '.panel > .hdr',
    'nerv-panel > .panel-head h2',
    ['font-size', 'font-family', 'font-weight', 'letter-spacing', 'text-transform', 'color'],
  ],
  ['panel body inset', '.panel > .pad', 'nerv-panel', ['padding-left', 'padding-right', 'padding-bottom']],
  [
    'small button (sortie filter)',
    '.btn.sm[data-f="active"]',
    'nerv-sorties-panel .so-btn:not([aria-pressed="true"])',
    BOX,
  ],
  ['button (new conversation)', '#chat-new', 'nerv-comms-panel button.fresh', BOX],
  ['primary button (send)', 'button.btn.primary[type="submit"]', 'nerv-comms-panel bx-button button', BOX],
  ['search field', '#sortie-q', 'nerv-sorties-panel .so-search', BOX],
  [
    'header bar',
    'header.panel.top',
    'nerv-dashboard > .dash-head',
    ['border-radius', 'font-size', 'font-family', 'padding'],
  ],
]);

/** @param {string} sel @param {readonly string[]} props */
const styles = (sel, props) => `(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.getClientRects().length);
  if (!el) return null;
  const cs = getComputedStyle(el);
  return Object.fromEntries(${JSON.stringify(props)}.map((p) => [p, cs.getPropertyValue(p)]));
})()`;

test('under EVA · orange the new dashboard matches the old one, dark and light', { timeout: 300000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-eva-look-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-eva-look-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:', undefined, { home });
  store.ledger.openSortie('owner', 'Neutral sortie', 'trusted');
  const token = 'e'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const code = async () =>
        (
          await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json()
        ).code;
      /** @type {string[]} */
      const found = [];
      for (const mode of ['dark', 'light']) {
        const look = JSON.stringify({ theme: 'eva', mode, accent: 'orange' });
        await page('Page.navigate', { url: origin + '/dashboard/#code=' + (await code()) });
        await until(`!!document.getElementById('clock-date')?.textContent`, 30000);
        await evaluate(
          `localStorage.setItem('nerv.dashboard.prefs', ${JSON.stringify(look)}); localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(look)})`,
        );
        await page('Page.navigate', { url: origin + '/dashboard/' });
        await until(
          `document.body.classList.contains('mode-${mode}') && !!document.querySelector('.panel > .hdr')`,
          30000,
        );
        const old = [];
        for (const [, sel, , props] of PAIRS) old.push(await evaluate(styles(sel, props)));
        await page('Page.navigate', { url: origin + '/full#code=' + (await code()) });
        await until(
          `!!document.querySelector('nerv-sorties-panel .so-search') && !!document.querySelector('nerv-comms-panel bx-button button')`,
          30000,
        );
        for (const [i, [part, , sel, props]] of PAIRS.entries()) {
          const now = await evaluate(styles(sel, props));
          if (!old[i] || !now) {
            found.push(`${mode} · ${part}: ${old[i] ? 'no new part' : 'no old part'}`);
            continue;
          }
          for (const p of props)
            if (old[i][p] !== now[p]) found.push(`${mode} · ${part} · ${p}: old ${old[i][p]}, new ${now[p]}`);
        }
      }
      assert.deepEqual(found, [], found.join('\n'));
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
});
