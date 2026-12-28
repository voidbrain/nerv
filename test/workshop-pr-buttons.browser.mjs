// @ts-check
// F-191-T08 (docs/design/F-191-T02.md, build part 4): the PR buttons in the task panel, in Chrome (run `npm run build`
// first). A green PR offers Land, Add to train and Update from main; Land makes the owner's card and says "Waiting for
// your approval" in a polite live region; a conflicting PR offers Send to an agent instead of Land and Update, which
// proposes a coding job (the owner's card); a PR in a train names the PRs it lands with. Italian and English; axe at
// 1440 and 390 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-live-index-card', {
  '.wg-node-box.waiting': 'striped card (its open PR), measured in workshop-verify.browser.mjs',
});
const NO_FINDINGS = { violations: [], undecided: [] };
const HEAD = 'c'.repeat(40);

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      land: 'Land',
      train: 'Add to train',
      update: 'Update from main',
      agent: 'Send to an agent',
      waiting: 'Waiting for your approval',
      inTrain: 'In the train with #15',
      conflict: 'Conflict',
    },
  ],
  [
    'it',
    {
      land: 'Integra',
      train: 'Aggiungi al treno',
      update: 'Aggiorna da main',
      agent: 'Manda a un agente',
      waiting: 'In attesa della tua approvazione',
      inTrain: 'Nel treno con #15',
      conflict: 'Conflitto',
    },
  ],
])) {
  test(`the task panel's PR buttons (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-pr-buttons-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-pr-buttons-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: 'alpha:F-001-T01',
          repo: 'alpha',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Invented step alpha:F-001-T01',
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 2,
          dependsOn: [],
          prs: [
            { number: 12, state: 'open', ci: 'success' },
            { number: 13, state: 'open', ci: 'success' },
            { number: 14, state: 'open', ci: 'pending' },
          ],
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
    });
    const prState = (pr, extra = {}) => ({
      repo: 'alpha',
      pr,
      state: 'open',
      draft: false,
      fork: false,
      mergeable: 'mergeable',
      mergeState: 'clean',
      head: HEAD,
      base: 'main',
      headBranch: `feature/${pr}`,
      headOwner: 'owner',
      checks: 'passed',
      failed: [],
      status: 'green',
      ...extra,
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      githubPr: async (_repo, pr) => ({
        state: 'ready',
        pr:
          pr === 13 ? prState(13, { mergeable: 'conflicting', mergeState: 'dirty', status: 'conflict' }) : prState(pr),
      }),
      landingZone: async () => ({
        state: 'ready',
        trains: [
          {
            repo: 'alpha',
            number: 30,
            members: [14, 15],
            checks: 'running',
            failed: [],
            landed: false,
            mergedAt: null,
            startedAt: null,
            prs: [],
          },
        ],
      }),
      // The service's /api/actions path: one sortie per owner action, through the gate (owner cards for these tools).
      act: (action) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const row = (pr) => `[data-testid="pr-buttons"][data-pr="${pr}"]`;
    const labels = (pr) =>
      `[...document.querySelectorAll('${row(pr)} button')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim())`;
    const said = (pr) => `(document.querySelector('${row(pr)} [data-testid="pr-said"]')?.textContent ?? '').trim()`;
    const pending = (tool) =>
      store.db
        .prepare(
          'SELECT a.tool AS tool, a.args AS args FROM approvals p JOIN actions a ON a.id = p.action_id WHERE p.decision IS NULL AND a.tool = ?',
        )
        .all(tool);
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"]')`, 30000);
        // The page takes NERV's language from a read of its own, which can end after the cards are drawn.
        await until(`document.documentElement.lang === '${language}'`, 10000);
        await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"]').click()`);
        await until(`${labels(12)}.length === 3`, 10000);
        // A green PR: Land, Add to train, Update from main; its live region is polite.
        assert.deepEqual(await evaluate(labels(12)), [words.land, words.train, words.update]);
        assert.equal(
          await evaluate(`document.querySelector('${row(12)} [data-testid="pr-said"]').getAttribute('aria-live')`),
          'polite',
        );
        // A conflict: Send to an agent instead of Land and Update, and says so.
        await until(`${labels(13)}.length === 1`, 10000);
        assert.deepEqual(await evaluate(labels(13)), [words.agent]);
        assert.match(String(await evaluate(said(13))), new RegExp(words.conflict));
        // In a train: the PRs it lands with.
        await until(`${said(14)}.includes(${JSON.stringify(words.inTrain)})`, 10000);

        // Land makes the owner's card, bound to the PR's head.
        await evaluate(`document.querySelector('${row(12)} [data-testid="pr-land"]').click()`);
        await until(`${said(12)}.includes(${JSON.stringify(words.waiting)})`, 10000);
        const land = pending('github.land_pr');
        assert.equal(land.length, 1);
        assert.deepEqual(JSON.parse(String(land[0].args)), { repo: 'alpha', pr: 12, head: HEAD });
        // Send to an agent proposes a coding job on the PR's repository, the owner's card.
        await evaluate(`document.querySelector('${row(13)} [data-testid="pr-agent"]').click()`);
        await until(`${said(13)}.includes(${JSON.stringify(words.waiting)})`, 10000);
        const job = pending('coding.start_job');
        assert.equal(job.length, 1);
        const args = JSON.parse(String(job[0].args));
        assert.equal(args.repoId, 'alpha');
        assert.match(args.prompt, /alpha#13/);
        assert.equal(args.pr, 13);

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the PR buttons');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= 391`, 10000);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the phone');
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
