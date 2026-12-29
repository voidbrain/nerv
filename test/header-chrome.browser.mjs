// @ts-check
// F-130-T12: the header chrome on /full joins the real service (makeServer over an in-memory store, its doctor's build)
// and the production build (run `npm run build` first): the clock with its day and time zone, the build number with its
// commit, the CRT toggle only in Eva with the overlay on and still under reduced motion, axe clean, no sideways scroll
// at 390 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { buildInfo } from '../src/build.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

test(
  'F-130-T12 join: the header shows the clock and the build, and Eva offers the CRT overlay',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-chrome-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-chrome-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const build = buildInfo();
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/full#code=' + login.code });
        const clock = `document.querySelector('[data-testid="dash-clock"]')`;
        await until(`!!document.querySelector('[data-testid="dash-build"] button')`, 30000);
        assert.match(await evaluate(`${clock}.querySelector('b').textContent.trim()`), /^\d\d:\d\d:\d\d$/);
        assert.match(
          await evaluate(`${clock}.querySelector(':scope > span').textContent.trim()`),
          / · [A-Za-z_]+\/[A-Za-z_]+$|· UTC$/,
        );
        const button = `document.querySelector('[data-testid="dash-build"] button')`;
        assert.equal(await evaluate(`${button}.textContent.trim()`), 'v' + build.version);
        assert.equal(
          await evaluate(`${button}.getAttribute('aria-label')`),
          build.shortCommit
            ? `v${build.version}, Commit ${build.shortCommit} · click to copy`
            : `v${build.version}, Not a git checkout: no commit to copy`,
        );

        // Simple (the default) has no CRT; Eva offers it, off until pressed.
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="dash-crt"]')`), false);
        const choose = (label, value) => `(() => {
        const select = [...document.querySelectorAll('nerv-page-header label')].find((l) => l.textContent.includes('${label}')).querySelector('select');
        select.value = '${value}';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`;
        await evaluate(choose('Theme', 'eva'));
        await until(`!!document.querySelector('[data-testid="dash-crt"]')`, 5000);
        const crt = `document.querySelector('[data-testid="dash-crt"]')`;
        assert.equal(await evaluate(`${crt}.getAttribute('aria-pressed')`), 'false');
        assert.equal(await evaluate(`document.querySelector('nerv-crt-overlay').classList.contains('on')`), false);
        await evaluate(`${crt}.click()`);
        await until(`document.querySelector('nerv-crt-overlay').classList.contains('on')`, 5000);
        assert.equal(await evaluate(`${crt}.getAttribute('aria-pressed')`), 'true');
        assert.equal(await evaluate(`localStorage.getItem('nerv.workspace.crt')`), 'on');
        const overlay = `getComputedStyle(document.querySelector('nerv-crt-overlay'))`;
        assert.equal(await evaluate(`${overlay}.pointerEvents`), 'none', 'never takes a pointer');
        assert.equal(await evaluate(`document.querySelector('nerv-crt-overlay').getAttribute('aria-hidden')`), 'true');
        assert.equal(await evaluate(`document.querySelectorAll('nerv-crt-overlay .band').length`), 2);

        // Reduced motion: the bands and noise are not shown and the flicker stops; the scanlines stay.
        await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        await until(`getComputedStyle(document.querySelector('nerv-crt-overlay .band')).display === 'none'`, 5000);
        assert.equal(await evaluate(`${overlay}.animationName`), 'none');

        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('nerv-page-header')),
          { violations: [], undecided: [] },
          'axe on the header',
        );

        // Back to Simple: the overlay goes, the choice is kept for Eva.
        await evaluate(choose('Theme', 'simple'));
        await until(`!document.querySelector('nerv-crt-overlay').classList.contains('on')`, 5000);
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="dash-crt"]')`), false);

        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 300));
        assert.ok(
          await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
          'no sideways scroll at 390 px',
        );
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
    }
  },
);
