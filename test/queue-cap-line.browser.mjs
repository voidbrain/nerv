// @ts-check
// F-213-T07: the cap and spend line of a capped claude-sdk queue (F-213-T06), in the built app: + Queue adds a
// claude-sdk queue with a total dollar cap, and the Run block's queue line shows the cap and the spend against it,
// Italian and English; axe clean in every theme (Simple and EVA, dark and light). In Chrome (run `npm run build`
// first). Invented data; the spend is a stand-in for what the queue's claude-sdk runs have spent.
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

const WORDS = {
  en: { add: '+ Queue', line: /^Q-02 · claude-sdk .*cap \$5\.00 · spent \$3\.50/, unread: /cap \$5\.00$/ },
  it: { add: '+ Coda', line: /^Q-02 · claude-sdk .*tetto \$5\.00 · spesi \$3\.50/, unread: /tetto \$5\.00$/ },
};

const THEMES = [
  { theme: 'simple', mode: 'dark' },
  { theme: 'simple', mode: 'light' },
  { theme: 'eva', mode: 'dark' },
  { theme: 'eva', mode: 'light' },
];

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a capped claude-sdk queue shows its cap and spend, axe in every theme (${language})`,
    { timeout: 240000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-queue-cap-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-queue-cap-home-'));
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
            title: 'Invented agent step',
            status: 'planned',
            state: 'available',
            areas: ['core'],
            area: 'core',
            agentHours: 1,
            remainingHours: 1,
            dependsOn: [],
            placement: 1,
            source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
          },
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      let hold = true;
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        queueControls: () => {
          if (hold) throw new Error('The controls are not read yet (invented).');
          return [];
        },
        queueControl: () => undefined,
        queueSpend: () => [{ queue: 2, usd: 3.5 }],
        // The home of this test has no settings file to read them from.
        creditLimits: () => ({ jobUsd: 1, dayUsd: 5 }),
      });
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const saved = async () =>
        await (
          await fetch(origin + '/api/live-index/forecast-settings', { headers: { authorization: 'Bearer ' + token } })
        ).json();
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const dialog = q('.rv-tools nerv-queue-form bx-dialog');
      const pick = (id, value) =>
        `(() => { const s = ${q(`.rv-tools [data-testid="${id}"] select`)}; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`;
      const type = (id, value) =>
        `(() => { const s = ${q(`.rv-tools [data-testid="${id}"] input`)}; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('input', { bubbles: true })); })()`;
      const run = '[data-testid="rv-run"]';
      const rows = `[...document.querySelectorAll('${run} [data-testid="rv-run-row"] summary')]`;
      const agents = `[...document.querySelectorAll('${run} [data-testid="rv-run-agent"]')]`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          /** Opens the workshop river, signed in, with the Run block's queue row open. */
          const openRiver = async () => {
            const login = await (
              await fetch(origin + '/api/session/codes', {
                method: 'POST',
                headers: { authorization: 'Bearer ' + token },
              })
            ).json();
            await page('Page.navigate', { url: 'about:blank' });
            await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
            await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
            await until(`document.documentElement.lang === '${language}'`, 10000);
            await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
            await until(`!!${q('[data-testid="wg-view-river"] button')}`, 10000);
            await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
            await until(`!!${q('.rv-tools [data-testid="qf-open"] button')}`, 10000);
          };
          await openRiver();

          // + Queue: a claude-sdk queue with a $5 cap (the field is there for claude-sdk only).
          const open = q('.rv-tools [data-testid="qf-open"] button');
          assert.equal(await evaluate(`${open}.textContent.trim()`), w.add);
          await evaluate(`${open}.click()`);
          await until(`!!${dialog}.querySelector('dialog[open]')`, 5000);
          assert.ok(await evaluate(`!${q('.rv-tools [data-testid="qf-cap"]')}`), 'no cap field for another runner');
          await evaluate(pick('qf-runner', 'claude-sdk'));
          await until(`!!${q('.rv-tools [data-testid="qf-cap"] input')}`, 5000);
          await evaluate(pick('qf-length', 'steps'));
          await until(`!!${q('.rv-tools [data-testid="qf-steps"] input')}`, 5000);
          await evaluate(type('qf-steps', '10'));
          await evaluate(type('qf-cap', '5'));
          await evaluate(`${q('.rv-tools [data-testid="qf-save"] button')}.click()`);
          await until(`!${dialog}?.querySelector('dialog[open]')`, 5000);
          let s = await saved();
          for (let i = 0; i < 50 && !s.runs; i++) s = await new Promise((r) => setTimeout(r, 100)).then(saved);
          assert.equal(s.runs.length, 1);
          assert.equal(s.runs[0].runner, 'claude-sdk');
          assert.equal(s.runs[0].capUsd, 5);
          assert.equal(s.runs[0].queue, 2);

          // The spend comes in its own answer: without it the line has the cap alone, never an invented $0.00.
          const line = `${agents}[1].textContent.trim()`;
          await openRiver();
          await until(`${rows}.length === 1`, 10000);
          await evaluate(`${rows}[0].click()`);
          await until(`${agents}.length === 2`, 5000);
          assert.match(await evaluate(line), w.unread, 'the spend is not read');
          hold = false;

          // The Run block's queue line: the cap and the spend against it, in the page's language, in every theme.
          for (const theme of THEMES) {
            await evaluate(
              `localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(JSON.stringify({ ...theme, accent: 'orange' }))})`,
            );
            await openRiver();
            await until(`${rows}.length === 1`, 10000);
            await evaluate(`${rows}[0].click()`);
            await until(`${agents}.length === 2`, 5000);
            await until(`${line}.includes('$3.50')`, 10000).catch(() => undefined);
            assert.match(await evaluate(line), w.line, `${theme.theme} ${theme.mode}`);
            await evaluate(AXE_SOURCE);
            assert.deepEqual(
              await evaluate(axeRun(run)),
              { violations: [], undecided: [] },
              `axe: ${theme.theme} ${theme.mode}`,
            );
          }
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
