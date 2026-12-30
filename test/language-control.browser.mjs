// @ts-check
// F-167-T01 (owner 2026-12-02: one language control in the header): the header's language select is NERV's saved
// language, end to end in Chrome (run `npm run build` first): LanguageControl -> PUT /api/settings/language -> Runtime
// -> config.json -> GET /api/status. Switching to Italian saves it and switches the page at once; a fresh sign-in and the
// Workshop follow it; the Settings panel is gone; axe in Simple/EVA x Dark/Light, and 320 px phone width.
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
const SELECT = { lang: 0, theme: 1, mode: 2 };

async function choose(evaluate, index, value) {
  await evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );
  await new Promise((done) => setTimeout(done, 100));
}

test(
  'F-167-T01 join: the header language control saves to config.json, switches the page at once, and the page follows it',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-f162-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-f162-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ language: 'en' }));

    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    await runtime.ready();
    const token = 'g'.repeat(32);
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
        await page('Page.navigate', { url: origin + '/full#code=' + (await mintCode()) });
        await until(`!!document.querySelector('nerv-language-control select')`, 30000);
        await choose(evaluate, SELECT.theme, 'simple');
        // One control: the Settings panel is gone, and the header's language select is the saved one.
        assert.equal(await evaluate(`document.querySelectorAll('nerv-language-panel').length`), 0);
        assert.equal(
          await evaluate(
            `document.querySelectorAll('nerv-dashboard select')[${SELECT.lang}].closest('nerv-language-control') !== null`,
          ),
          true,
        );
        assert.equal(await evaluate(`document.querySelector('nerv-language-control select').value`), 'en');

        // Switch to Italian from the header -> persists to config.json and switches the page at once.
        await choose(evaluate, SELECT.lang, 'it');
        await until(`document.documentElement.lang === 'it'`, 10000);
        await until(
          `document.querySelector('nerv-language-control [role="status"]')?.textContent.trim() === 'Salvata.'`,
          10000,
        );
        assert.equal(readConfig(home).language, 'it');

        // A fresh sign-in follows the saved language.
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + '/full#code=' + (await mintCode()) });
        await until(
          `document.documentElement.lang === 'it' && document.querySelector('nerv-language-control select')?.value === 'it'`,
          30000,
        );

        // B-601: a page opened again speaks the saved language from its first words, before NERV's status answers.
        // `held`: that answer waits; `seen`: every language the page had while it did.
        const { identifier } = await page('Page.addScriptToEvaluateOnNewDocument', {
          source: `(() => {
            const real = window.fetch;
            const held = new Promise((done) => (window.answerDoctor = done));
            window.fetch = async (input, init) => {
              if (String(input?.url ?? input).includes('/api/doctor')) await held;
              return real(input, init);
            };
            window.seen = [];
            const look = () => {
              const value = document.querySelector('nerv-language-control select')?.value;
              if (value && window.seen.at(-1) !== value) window.seen.push(value);
              requestAnimationFrame(look);
            };
            look();
          })()`,
        });
        await page('Page.navigate', { url: origin + '/workshop' });
        await until(`window.seen?.length > 0`, 30000);
        await new Promise((done) => setTimeout(done, 300));
        assert.deepEqual(await evaluate(`[window.seen, document.documentElement.lang]`), [['it'], 'it']);
        // NERV's own language stays the last word: changed elsewhere, the page follows it once the status answers.
        const api = {
          method: 'PUT',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        };
        const save = (/** @type {string} */ language) =>
          fetch(origin + '/api/settings/language', { ...api, body: JSON.stringify({ language }) });
        assert.equal((await save('en')).status, 200);
        await evaluate(`window.answerDoctor()`);
        await until(`document.documentElement.lang === 'en'`, 10000);
        // The page's language changes at once, the select with the next drawing.
        await until(`window.seen.at(-1) === 'en'`, 5000);
        assert.deepEqual(await evaluate(`window.seen`), ['it', 'en']);
        assert.equal((await save('it')).status, 200);
        // B-633: so does the first page on a device that keeps no language, signed out or in, while the status waits.
        for (const path of ['/full', '/workshop', '/']) {
          await evaluate(`localStorage.removeItem('nerv.language')`);
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + path });
          await until(`window.seen?.length > 0`, 30000);
          await new Promise((done) => setTimeout(done, 300));
          assert.deepEqual(await evaluate(`[window.seen, document.documentElement.lang]`), [['it'], 'it'], path);
        }
        const signedIn = await evaluate(`JSON.stringify({ ...sessionStorage })`);
        await evaluate(
          `(localStorage.removeItem('nerv.language'), localStorage.removeItem('nerv.browser'), sessionStorage.clear())`,
        );
        await page('Page.navigate', { url: origin + '/full' });
        await until(`!!document.querySelector('nerv-sign-in h2')`, 30000);
        assert.equal(await evaluate(`document.querySelector('nerv-sign-in h2').textContent.trim()`), 'Accedi');
        await evaluate(`Object.assign(sessionStorage, ${signedIn})`);
        await page('Page.removeScriptToEvaluateOnNewDocument', { identifier });

        // The Workshop page has the same control.
        await page('Page.navigate', { url: origin + '/workshop' });
        await until(`document.querySelector('nerv-language-control select')?.value === 'it'`, 30000);
        await page('Page.navigate', { url: origin + '/full' });
        await until(`!!document.querySelector('nerv-language-control select')`, 30000);

        // Axe across Simple/EVA x Dark/Light + 320 px phone width.
        await evaluate(AXE_SOURCE);
        for (const theme of ['simple', 'eva']) {
          for (const mode of ['dark', 'light']) {
            await choose(evaluate, SELECT.theme, theme);
            await choose(evaluate, SELECT.mode, mode);
            assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe ${theme} · ${mode}`);
          }
        }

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
