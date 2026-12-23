// @ts-check
// F-167-T03: Home (/) has the header's language control, end to end in Chrome (run `npm run build` first):
// signed in, a choice saves through PUT /api/settings/language to config.json and the page follows it; signed out it
// switches the page only. Axe clean; 320 px phone width. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readConfig } from '../src/config.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-language-control');
const NO_FINDINGS = { violations: [], undecided: [] };
const SELECT = `document.querySelector('nerv-home nerv-language-control select')`;
const pick = (value) =>
  `(() => { const s = ${SELECT}; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`;

test(
  'F-167-T03 join: Home saves the language when signed in, and only switches it signed out',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-simple-lang-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-simple-lang-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ language: 'en' }));
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    await runtime.ready();
    const token = 'h'.repeat(32);
    const server = makeServer(runtime, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const mintCode = async () =>
      (
        await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json()
      ).code;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        // Signed out: the page switches, nothing is saved.
        await page('Page.navigate', { url: origin + '/' });
        await until(`!!${SELECT}`, 30000);
        await evaluate(pick('it'));
        await until(`document.documentElement.lang === 'it'`, 10000);
        assert.equal(readConfig(home).language, 'en');
        await evaluate(pick('en'));
        await until(`document.documentElement.lang === 'en'`, 10000);

        // Signed in: the choice is saved, and a fresh visit follows it. The page's first status, asked before the choice,
        // answers after it: the page stays in the chosen language.
        await page('Page.navigate', { url: 'about:blank' });
        const { identifier } = await page('Page.addScriptToEvaluateOnNewDocument', {
          source: `{ const send = window.fetch; let first = true; window.fetch = async (...a) => { const r = await send(...a); if (first && String(a[0]).endsWith('/api/doctor')) { first = false; await new Promise((done) => (window.__answer = done)); } return r; }; }`,
        });
        await page('Page.navigate', { url: origin + '/#code=' + (await mintCode()) });
        await until(`!!${SELECT} && !!document.querySelector('nerv-home nerv-home-chat')`, 30000);
        await until(`!!window.__answer`, 10000);
        await evaluate(pick('it'));
        await until(
          `document.querySelector('nerv-home nerv-language-control [role="status"]')?.textContent.trim() === 'Salvata.'`,
          10000,
        );
        assert.equal(readConfig(home).language, 'it');
        await evaluate(`window.__answer()`);
        await until(`document.querySelector('nerv-home .feed')?.textContent.trim() !== ''`, 10000);
        await new Promise((done) => setTimeout(done, 500));
        assert.equal(await evaluate(`document.documentElement.lang`), 'it', 'an old answer does not undo the choice');
        await page('Page.removeScriptToEvaluateOnNewDocument', { identifier });
        // B-601: with no language kept on the device, or one the page does not know, the visit reads NERV's.
        for (const kept of [`removeItem('nerv.language')`, `setItem('nerv.language', 'xx')`]) {
          await evaluate(`localStorage.${kept}`);
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/#code=' + (await mintCode()) });
          await until(`document.documentElement.lang === 'it' && ${SELECT}?.value === 'it'`, 30000);
          assert.equal(await evaluate(`localStorage.getItem('nerv.language')`), 'it', kept);
        }

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on Home');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 320,
          height: 800,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 200));
        assert.equal(
          await evaluate('document.documentElement.scrollWidth <= 320'),
          true,
          'no horizontal scroll at 320 px',
        );
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe at phone width');
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);
