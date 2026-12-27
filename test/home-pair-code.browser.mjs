// @ts-check
// F-130-T45: the page a scanned pairing QR opens, end to end in Chrome (run `npm run build` first): it shows the code,
// the time left and how to install the app, in both languages; the address keeps no code, no request carries it and the
// page never pairs. A code that runs out while it is shown goes, and a second scan in the open tab is read too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const TEXT = `(document.querySelector('nerv-pair-code')?.textContent ?? '')`;
const WORDS = {
  en: { left: 'Still valid for 10 min', install: 'Add to Home Screen', expired: 'This code has run out' },
  it: { left: 'Valido ancora per 10 min', install: 'Aggiungi alla schermata Home', expired: 'Questo codice è scaduto' },
};

for (const [language, W] of Object.entries(WORDS))
  test(`F-130-T45: a scanned pairing QR opens the new page (${language})`, { timeout: 120000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-pair-code-'));
    writeFileSync(join(home, 'config.json'), JSON.stringify({ language }));
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    await runtime.ready();
    const options = { webRoot: resolve('dist/web/browser'), language, timeZone: 'Europe/Rome' };
    const server = makeServer(runtime, 'p'.repeat(32), options);
    /** @type {string[]} */
    const seen = [];
    server.prependListener('request', (req) => seen.push(`${req.url} ${req.headers.referer ?? ''}`));
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const link = (code, ms) => `/#pair=${code}&until=${Date.now() + ms}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await page('Page.addScriptToEvaluateOnNewDocument', {
          source: `localStorage.setItem('nerv.language', '${language}')`,
        });
        await page('Page.navigate', { url: origin + link('ABCD-EFGH', 10 * 60_000) });
        await until(`${TEXT}.includes('ABCD-EFGH')`, 30000);
        const shown = await evaluate(`${TEXT}.replace(/\\s+/g, ' ')`);
        for (const words of [W.left, W.install]) assert.ok(shown.includes(words), shown);
        assert.equal(await evaluate('location.href'), origin + '/', 'Add to Home Screen saves the clean address');
        assert.equal(await evaluate(`localStorage.getItem('nerv.device')`), null, 'no device credential');
        assert.ok(!seen.some((r) => r.includes('ABCD-EFGH')), 'no request carries the code');
        assert.ok(!seen.some((r) => r.startsWith('/api/device/pair')), 'the page never pairs');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-pair-code')), { violations: [], undecided: [] });
        assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'nothing overflows at 390 px');

        // A second scan while the tab is open only changes the fragment; its code runs out while it is shown.
        await evaluate(`void (location.hash = '${link('JKLM-NPQR', 4000).slice(1)}')`);
        await until(`${TEXT}.includes('JKLM-NPQR') && !${TEXT}.includes('ABCD-EFGH')`, 5000);
        assert.equal(await evaluate('location.hash'), '');
        await until(`${TEXT}.includes(${JSON.stringify(W.expired)}) && !${TEXT}.includes('JKLM-NPQR')`, 15000);
        assert.deepEqual(errors, [], 'no browser runtime exceptions');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      await runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
