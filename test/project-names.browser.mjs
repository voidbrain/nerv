// @ts-check
// F-168-T01 (owner 2026-12-02, "capitalize projects names. NERV all caps."): every Workshop view names a project by its
// display name, the index's label for it (an unknown id as given), never the repository id: the card's unreadable
// projects, the task panel's Project row, the areas, the runway and the Order tab. In Chrome (run `npm run build` first).
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

test('Workshop views name projects by their display names', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-names-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-names-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const step = (id) => ({
    id,
    repo: id.split(':')[0],
    stepId: id.split(':')[1],
    parent: `${id.split(':')[0]}:${id.split(':')[1].slice(0, 5)}`,
    kind: 'step',
    title: `Invented ${id.split(':')[1]}`,
    state: 'available',
    areas: ['core'],
    area: 'core',
    remainingHours: 1,
    dependsOn: [],
  });
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [step('nerv:F-001-T01'), step('fpvbuddy:F-002-T01'), step('zeta:F-003-T01')],
    edges: [],
    repos: [
      { id: 'nerv', emoji: null, label: 'NERV' },
      { id: 'fpvbuddy', emoji: null, label: 'FPVBuddy' },
    ],
    unknown: [{ repo: 'fpvbuddy', message: 'invented unreadable' }],
  });
  const area = (ref) => ({
    rank: 1,
    ref,
    repo: ref.split(':')[0],
    id: 'core',
    title: 'Invented core',
    known: true,
    done: 0,
    open: 1,
    hoursLeft: 1,
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [area('nerv:core')] }),
    liveIndexRunway: () => ({
      state: 'ready',
      runway: [{ repo: 'fpvbuddy', agentHours: 1, atLeast: false, unestimated: [], blocks: [], unblockOwnerHours: 0 }],
      nothingToDo: [],
      unknown: [],
    }),
    liveIndexOrder: () => ({
      state: 'ready',
      base: 'a'.repeat(40),
      refs: ['nerv:F-001', 'fpvbuddy:F-002', 'zeta:F-003'].map((ref) => ({ ref, note: '' })),
    }),
    liveIndexRecord: (ref) => ({ state: 'ready', html: `<p>Record ${ref}</p>`, truncated: false, ownerLink: null }),
  });
  const token = 'h'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const texts = (sel) =>
    `[...document.querySelectorAll('${sel}')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim())`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!document.querySelector('.wg-node[data-node-id="nerv:F-001-T01"]')`, 30000);
      // The card's unreadable projects.
      assert.match(await evaluate(`document.querySelector('[data-testid="wg-unknown"]').textContent`), /FPVBuddy/);
      // The areas and the runway.
      await until(`${texts('nerv-areas-panel .repo')}.includes('NERV')`, 10000);
      assert.ok(!(await evaluate(texts('nerv-areas-panel .repo'))).includes('nerv'));
      await evaluate(
        `document.querySelectorAll('nerv-runway-panel summary, nerv-runway-panel bx-disclosure button').forEach((s) => s.click())`,
      );
      await until(`${texts('nerv-runway-panel .repo')}.includes('FPVBuddy')`, 10000);
      // The task panel's Project row; an unknown id as given.
      await evaluate(`document.querySelector('.wg-node[data-node-id="nerv:F-001-T01"]').click()`);
      await until(`document.querySelector('[data-testid="wg-project"]')?.textContent.trim() === 'NERV'`, 10000);
      await evaluate(`document.querySelector('.wg-node[data-node-id="zeta:F-003-T01"]').click()`);
      await until(`document.querySelector('[data-testid="wg-project"]')?.textContent.trim() === 'zeta'`, 10000);
      await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);
      // The Order tab.
      await evaluate(`document.querySelector('[data-testid="li-tab-order"]').click()`);
      await until(`document.querySelectorAll('bx-sortable-list .bx-sortable-list-label').length === 3`, 10000);
      assert.deepEqual(await evaluate(texts('bx-sortable-list .bx-sortable-list-label')), [
        'NERV:F-001',
        'FPVBuddy:F-002',
        'zeta:F-003',
      ]);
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
