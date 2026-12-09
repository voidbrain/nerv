// @ts-check
// F-164-T79 (owner 2026-12-05 on the Your turn tab: "will show if scheduled?"): a Waiting step whose calendar wait is
// ahead reads "from 15 Dec" / "dal 15 dic" beside what else it waits on. In Chrome (run `npm run build` first);
// Italian and English; axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { formatDate } from '../src/dates.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };
const AHEAD = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);

for (const [language, words] of /** @type {const} */ ([
  ['en', { from: 'from', after: 'after' }],
  ['it', { from: 'dal', after: 'dopo' }],
])) {
  test(`Your turn: a date wait reads "from <day>" (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-turn-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-turn-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, extra = {}) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 2,
      dependsOn: [],
      source: {
        file: `docs/work/tasks/${id.split(':')[1]}.json`,
        url: `https://github.com/example/${id.split(':')[0]}/blob/abc1234/docs/work/tasks/${id.split(':')[1]}.json`,
      },
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T01', { ownerKind: 'decision', ownerHours: 1, title: 'Choose the paint colour' }),
        step('beta:F-010-T01', { title: 'Agent work first' }),
        step('beta:F-010-T02', {
          ownerKind: 'procedure',
          ownerHours: 1,
          state: 'locked',
          notBefore: AHEAD,
          dependsOn: ['beta:F-010-T01'],
          title: 'Try the new lamp',
        }),
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      // B-245: the graph answers late, as it can in CI; the page must wait for the counts, not read them once.
      liveIndexGraph: async () => {
        await new Promise((done) => setTimeout(done, 1000));
        return { state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph };
      },
      liveIndexAreas: () => ({
        state: 'ready',
        problems: [],
        areas: [
          {
            rank: 1,
            ref: 'alpha:core',
            repo: 'alpha',
            id: 'core',
            title: 'Garden core',
            known: true,
            done: 0,
            open: 2,
            hoursLeft: 4,
          },
        ],
      }),
      liveIndexRecord: (ref) => ({
        state: 'ready',
        html: `<p>Record ${ref}</p>`,
        truncated: false,
        ownerLink: ref === 'beta:F-010-T01' ? 'docs/acceptance/hall-lights.md' : null,
      }),
      workshopDoc: (repo, file) => ({ state: 'ready', html: `<h1>Procedure ${repo} ${file}</h1>` }),
    });
    const token = 'q'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        const todoTab = `document.querySelector('[data-testid="li-tab-todo"]')`;
        await until(`!!${todoTab}`, 30000);
        await evaluate(`${todoTab}.click()`);
        await until(`!!document.querySelector('[data-testid="wg-turn-waiting"]')`, 10000);
        await evaluate(`document.querySelector('[data-testid="wg-turn-waiting"] summary').click()`);
        const day = formatDate(AHEAD, language).short;
        await until(
          `document.querySelector('[data-testid="wg-turn-waiting"]').textContent.includes(${JSON.stringify(words.from + ' ' + day)})`,
          10000,
        );
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-turn-waiting"]').textContent.replace(/\\s+/g, ' ')`),
          new RegExp(`Try the new lamp.*${words.from} ${day} · ${words.after} Beta F-010-T01`),
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on Your turn');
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
}
