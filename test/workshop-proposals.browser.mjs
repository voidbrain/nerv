// @ts-check
// F-164-T11: the task panel lists a step's open proposals (record_lookup, coordinator:F-042-T01) with Inspect more,
// which only reads: it expands the detail and opens the document in the panel. In Chrome (run `npm run build` first).
// English and Italian, light and dark, axe clean, phone width. Neutral invented data. With NERV_SHOTS set to a folder,
// it saves a screenshot per language and mode there (for the PR).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-live-index-card', {});
const NO_FINDINGS = { violations: [], undecided: [] };
const PROPOSALS = [
  {
    id: 'C1',
    title: 'Invented proposal with a detail',
    detailHtml: '<p>An invented <strong>detail</strong>.</p>',
    doc: 'docs/reviews/invented.md#proposals',
    file: 'docs/work/records/F-001.md',
  },
  { id: 'C2', title: 'Invented proposal alone', detailHtml: null, doc: null, file: 'docs/work/records/F-001.md' },
];

for (const [language, words] of /** @type {const} */ ([
  ['en', { heading: 'Proposals', inspect: 'Inspect more', open: 'Open document' }],
  ['it', { heading: 'Proposte', inspect: 'Esamina meglio', open: 'Apri il documento' }],
])) {
  test(
    `the task panel lists the step's open proposals with Inspect more (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-proposals-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-proposals-home-'));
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
          },
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
      });
      const docs = [];
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexRecord: (ref) => ({
          state: 'ready',
          html: `<p>Record ${ref}</p>`,
          truncated: false,
          ownerLink: null,
          nextAction: null,
          acceptance: [],
        }),
        liveIndexProposals: (ref) => ({ state: 'ready', proposals: ref.includes('-T') ? PROPOSALS : [] }),
        workshopDoc: (repo, file) => {
          docs.push(`${repo}:${file}`);
          return { state: 'ready', html: '<h1>Invented review</h1>', truncated: false };
        },
      });
      const token = 'p'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector('${sel}')`;
      const text = (sel) => `${q(sel)}?.textContent.replace(/\\s+/g, ' ').trim()`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('.wg-node[data-node-id="alpha:F-001-T01"]')}`, 30000);
          await evaluate(`${q('.wg-node[data-node-id="alpha:F-001-T01"]')}.click()`);
          await until(`document.querySelectorAll('[data-testid="wg-proposal"]').length === 2`, 10000);
          assert.equal(await evaluate(text('[data-testid="wg-proposals"] h4')), words.heading);
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="wg-proposal-title"]')].map((t) => t.textContent.replace(/\\s+/g, ' ').trim())`,
            ),
            ['C1 · Invented proposal with a detail', 'C2 · Invented proposal alone'],
            'each open proposal by its id and title',
          );
          assert.equal(
            await evaluate(`document.querySelectorAll('[data-testid="wg-proposal-inspect"]').length`),
            1,
            'Inspect more only where there is more to read',
          );
          assert.equal(await evaluate(text('[data-testid="wg-proposal-inspect"] summary')), words.inspect);
          assert.equal(
            await evaluate(`${q('[data-testid="wg-proposal-inspect"] details')}.open`),
            false,
            'closed at first',
          );
          assert.equal(
            await evaluate(`document.querySelectorAll('[data-testid="wg-proposals"] button:not(summary *)').length`),
            1,
            'read only: no buttons but Open document (Accept and Decline are F-220-T01)',
          );

          await evaluate(`${q('[data-testid="wg-proposal-inspect"] summary')}.click()`);
          await until(`${q('[data-testid="wg-proposal-inspect"] details')}.open`, 5000);
          assert.match(
            String(await evaluate(`${q('[data-testid="wg-proposal-detail"]')}.innerHTML`)),
            /<strong>detail<\/strong>/,
          );
          assert.equal(await evaluate(text('[data-testid="wg-proposal-doc"]')), words.open);

          for (const mode of ['dark', 'light']) {
            await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });
            await evaluate(AXE_SOURCE);
            assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe with the proposals open (${mode})`);
          }
          // After axe: the scroll puts the panel's title under its sticky bar.
          for (const mode of process.env.NERV_SHOTS ? ['dark', 'light'] : []) {
            await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });
            await evaluate(`${q('[data-testid="wg-proposals"]')}.scrollIntoView({ block: 'center' })`);
            const shot = await page('Page.captureScreenshot', { format: 'png' });
            writeFileSync(
              join(String(process.env.NERV_SHOTS), `proposals-${language}-${mode}.png`),
              shot.data,
              'base64',
            );
          }

          await evaluate(`${q('[data-testid="wg-proposal-doc"]')}.click()`);
          await until(`${text('[data-testid="wg-doc-body"]')} === 'Invented review'`, 10000);
          assert.deepEqual(docs, ['alpha:docs/reviews/invented.md'], 'the document opens in the panel');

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
    },
  );
}
