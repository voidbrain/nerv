// @ts-check
// F-162-T02: Settings Language panel end to end in Chrome (run `npm run build` first).
// Joins LanguagePanel -> GET/PUT /api/settings/language -> Runtime -> config.json -> GET /api/status.
// Verifies switching from English to Italian persists to config.json, updates UI and document.documentElement.lang,
// survives a fresh page sign-in, passes axe in Simple/EVA x Dark/Light, and fits 320 px phone width.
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

const AXE = axeRun('nerv-language-panel');
const NO_FINDINGS = { violations: [], undecided: [] };
const SELECT = { lang: 0, theme: 1, mode: 2 };

async function choose(evaluate, index, value) {
  await evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );
  await new Promise((done) => setTimeout(done, 100));
}

test(
  'F-162-T02 join: Settings Language panel persists to config.json, switches UI live, survives reload, passes axe and mobile width',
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
        await until(`!!document.querySelector('nerv-language-panel input[value="it"]')`, 30000);
        await choose(evaluate, SELECT.theme, 'simple');

        assert.equal(await evaluate(`document.querySelector('nerv-language-panel h2').textContent.trim()`), 'Language');
        assert.equal(await evaluate(`document.querySelector('nerv-language-panel input[value="en"]').checked`), true);

        // Switch to Italian through Settings -> persists to config.json and switches dashboard live.
        await evaluate(`document.querySelector('nerv-language-panel input[value="it"]').click()`);
        await until(
          `document.querySelector('nerv-language-panel [role="status"]')?.textContent.trim() === 'Salvata.'`,
          10000,
        );
        assert.equal(readConfig(home).language, 'it');
        assert.equal(await evaluate(`document.documentElement.lang`), 'it');
        assert.equal(await evaluate(`document.querySelector('nerv-language-panel h2').textContent.trim()`), 'Lingua');

        // Fresh page sign-in adopts the persisted Italian language from GET /api/status.
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + '/full#code=' + (await mintCode()) });
        await until(`document.querySelector('nerv-language-panel h2')?.textContent.trim() === 'Lingua'`, 30000);
        assert.equal(await evaluate(`document.querySelector('nerv-language-panel input[value="it"]').checked`), true);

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
