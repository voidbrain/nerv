// @ts-check
// F-130-T29: the pilots and the tools on /full join the real service (makeServer over an in-memory store whose roster,
// thinking and tool listing answer GET /api/pilots, /api/thinking and /api/tools) and the production build (run
// `npm run build` first): stage tabs with counts, THINKING on the pilot that thinks, the thinking line with a counted
// time, granted and suspended tools with Grant again, NERV's own tools folded, axe clean, 390 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

test('F-130-T29 join: pilots, who is thinking and the tools read the service', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-pilots-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-pilots-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = /** @type {any} */ (new Store(':memory:', undefined, { home }));
  store.pilotRoster = () => [
    { id: 'ada', name: 'Ada', domain: 'notes', keywords: [], model: 'small:1b', stage: 'production', pinned: true },
    { id: 'bo', name: 'Bo', domain: 'mail', keywords: [], model: 'small:1b', stage: 'test' },
  ];
  store.genericPilot = () => ({
    id: 'generic',
    name: 'Generic pilot',
    domain: '',
    keywords: [],
    model: 'mid:7b',
    stage: 'production',
  });
  let thinking = [
    {
      id: 't1',
      pilot: 'Ada',
      role: 'consultant',
      model: 'small:1b',
      sortieId: 'abcd1234',
      startedAt: new Date(Date.now() - 5000).toISOString(),
    },
  ];
  store.thinking = async () => thinking;
  let regranted = 0;
  store.externalTools = async () => ({
    docs: [{ name: 'notes.read', source: 'notes', effect: 'read', version: '1234567890abcdef' }],
    byName: new Map([['notes.read', { eva: '01' }]]),
    suspended: regranted ? [] : [{ name: 'mail.send', why: 'Its definition changed since it was granted.' }],
  });
  store.regrantTools = async () => {
    regranted += 1;
    return { regranted: ['mail.send'] };
  };
  const token = 'p'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const pilots = `document.querySelector('nerv-pilots-panel')`;
  const tools = `document.querySelector('nerv-tools-panel')`;
  const tabs = `[...${pilots}.querySelectorAll('[role="tab"]')].map((t) => t.textContent.replace(/\\s+/g, ' ').trim())`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/full#code=' + login.code });
      await until(`${pilots}?.querySelectorAll('[role="tab"]').length === 4`, 30000);
      assert.deepEqual(await evaluate(tabs), ['Proto 0', 'Test 1', 'Prod 1', 'Retired 0']);
      assert.match(await evaluate(`${pilots}.querySelector('[data-pilot="generic"]').innerText`), /mid:7b/);

      // Who is thinking: the line, a time the browser counts, and THINKING on Ada's card.
      const line = await evaluate(`${pilots}.querySelector('[data-testid="pi-thinking"]').innerText.trim()`);
      assert.match(line, /^Ada · Pilot Ada \(small:1b\) · S-ABCD · thinking \d+ s$/);
      const first = Number(/(\d+) s$/.exec(line)?.[1]);
      await until(
        `Number(/(\\d+) s$/.exec(${pilots}.querySelector('[data-testid="pi-thinking"]').innerText.trim())?.[1]) > ${first}`,
        5000,
      );
      await evaluate(`[...${pilots}.querySelectorAll('[role="tab"]')][2].click()`);
      // B-309: axe right after a tab changes measures the selected tab's settled colours, not a frame of its
      // background transition (white on #4279d8 or #6d97e1 failed the contrast rule in some runs).
      await evaluate(AXE_SOURCE);
      assert.deepEqual(
        await evaluate(axeRun('nerv-pilots-panel')),
        { violations: [], undecided: [] },
        'axe on a tab change',
      );
      await until(`!!${pilots}.querySelector('[data-pilot="ada"]')`, 5000);
      assert.match(
        await evaluate(`${pilots}.querySelector('[data-pilot="ada"]').innerText`),
        /THINKING[\s\S]*PROD[\s\S]*notes · small:1b · pinned/,
      );
      // F-109-T04: every card shows the one neutral silhouette, loaded, at the same size, before the call name (bx-avatar loads it lazily: in view).
      await evaluate(`${pilots}.scrollIntoView()`);
      await until(
        `[...${pilots}.querySelectorAll('.pilot')].filter((c) => c.offsetParent).every((c) => { const i = c.querySelector('bx-avatar img'); return i && i.complete && i.naturalWidth > 0; })`,
        5000,
      );
      const avatars = await evaluate(
        `JSON.stringify([...${pilots}.querySelectorAll('.pilot')].filter((c) => c.offsetParent).map((c) => { const i = c.querySelector('bx-avatar img'); const r = i.getBoundingClientRect(); return [new URL(i.src).pathname, r.width, r.height, i.alt]; }))`,
      );
      assert.deepEqual(JSON.parse(avatars), [
        ['/pilots/silhouette.svg', 30, 30, ''],
        ['/pilots/silhouette.svg', 30, 30, ''],
      ]);

      // Tools: granted, suspended with Grant again, NERV's own folded.
      await until(`!!${tools}.querySelector('[data-tool="notes.read"]')`, 10000);
      assert.match(
        await evaluate(`${tools}.querySelector('[data-tool="notes.read"]').innerText`),
        /granted · notes · EVA-01/,
      );
      assert.match(
        await evaluate(`${tools}.querySelector('[data-testid="to-own"]').innerText`),
        /NERV's own tools \(\d+\)/,
      );

      await evaluate(AXE_SOURCE);
      for (const sel of ['nerv-pilots-panel', 'nerv-tools-panel'])
        assert.deepEqual(await evaluate(axeRun(sel)), { violations: [], undecided: [] }, `axe ${sel}`);

      await evaluate(`${tools}.querySelector('[data-testid="to-regrant"] button').click()`);
      await until(`!${tools}.querySelector('[data-tool="mail.send"]')`, 5000);
      assert.equal(regranted, 1, 'Grant again posts to the service once');

      // Nobody thinking: the line goes after the next read.
      thinking = [];
      await page('Page.reload', {});
      await until(`${pilots}?.querySelectorAll('[role="tab"]').length === 4`, 30000);
      assert.equal(await evaluate(`${pilots}.querySelector('[data-testid="pi-thinking"]').innerText.trim()`), '');

      await page('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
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
});
