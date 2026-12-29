// @ts-check
// F-130-T10: Kaji's watermelons on /full join the real service (makeServer over an in-memory store whose skills()
// answers GET /api/skills) and the production build (run `npm run build` first): the four stage tabs with their counts,
// a version's status and evaluation under its tab, Eva and plain words, the empty state the owner kept, axe clean, no
// sideways scroll at 390 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const SKILLS = [
  {
    id: 'notes-tidy',
    title: 'Tidy notes',
    domain: 'notes',
    stage: 'ripe',
    activeVersion: '1.1.0',
    versions: [
      { version: '1.0.0', status: 'retired', stage: 'dropped', stagedAt: '2026-12-01T10:00:00Z' },
      {
        version: '1.1.0',
        status: 'active',
        stage: 'ripe',
        stagedAt: '2026-12-02T10:00:00Z',
        evaluation: {
          totalCases: 10,
          baselinePassed: 6,
          withSkillPassed: 9,
          holdoutCases: 4,
          holdoutPassed: 3,
          regressions: 0,
        },
      },
    ],
  },
  {
    id: 'mail-sort',
    title: 'Sort mail',
    domain: 'mail',
    stage: 'seed',
    versions: [{ version: '0.1.0', status: 'staged', stage: 'seed', stagedAt: '2026-12-03T10:00:00Z' }],
  },
];

test('F-130-T10 join: the skills section reads the service and keeps the stage tabs', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-skills-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-skills-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:', undefined, { home });
  let skills = SKILLS;
  /** @type {any} */ (store).skills = () => skills;
  const token = 's'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const panel = `document.querySelector('nerv-skills-panel')`;
  const tabs = `[...${panel}.querySelectorAll('[role="tab"]')].map((t) => t.textContent.replace(/\\s+/g, ' ').trim())`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/full#code=' + login.code });
      await until(`${panel}?.querySelectorAll('[role="tab"]').length === 4`, 30000);
      // Simple is the default theme: the plain words.
      assert.deepEqual(await evaluate(tabs), ['Create 1', 'Try 0', 'Use 1', 'Dropped 1']);
      assert.equal(await evaluate(`${panel}.querySelector('h2').textContent.trim()`), 'Skills');
      assert.ok(
        await evaluate(`!!${panel}.querySelector('[data-key="mail-sort@0.1.0"]')`),
        'the Create tab shows the seed',
      );

      await evaluate(`[...${panel}.querySelectorAll('[role="tab"]')][2].click()`);
      await until(`!!${panel}.querySelector('[data-key="notes-tidy@1.1.0"]')`, 5000);
      const row = await evaluate(
        `${panel}.querySelector('[data-key="notes-tidy@1.1.0"]').innerText.replace(/\\s+/g, ' ').trim()`,
      );
      assert.match(row, /notes-tidy · 1\.1\.0 active Tidy notes with the skill 9\/10 · without 6\/10 · held out 3\/4$/);

      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun('nerv-skills-panel')), { violations: [], undecided: [] }, 'axe');

      // Eva: Kaji's watermelons and the Eva stage words.
      await evaluate(`(() => {
        const select = [...document.querySelectorAll('nerv-page-header label')].find((l) => l.textContent.includes('Theme')).querySelector('select');
        select.value = 'eva';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await until(`${panel}.querySelector('h2').textContent.includes("Kaji's watermelons")`, 5000);
      assert.deepEqual(await evaluate(tabs), ['Seed 1', 'Sprout 0', 'Ripe 1', 'Dropped 1']);

      // No skills: the empty state the owner kept (F-145), after the next read.
      skills = [];
      await page('Page.reload', {});
      await until(`!!document.querySelector('nerv-skills-panel [data-testid="sk-empty"]')`, 30000);
      assert.equal(
        await evaluate(`document.querySelector('nerv-skills-panel [data-testid="sk-empty"]').textContent.trim()`),
        'No skills yet. Create one with nerv skills stage <package.json>',
      );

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
