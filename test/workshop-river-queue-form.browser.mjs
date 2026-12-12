// @ts-check
// F-185-T10: + Queue on the river: a 🧱 Bricks dialog form adds a queue with its runner, model (a pick list, the
// runner's last one or its default, never free text), when it starts and its length. A queue that starts now joins the
// queues in parallel; one set for later shows as a dashed head with its start. Kept in the shared forecast settings;
// the line says it is a plan. Italian and English; axe clean. In Chrome (run `npm run build` first). Invented data.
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
  en: {
    add: '+ Queue',
    heading: 'Add a queue',
    plan: /It is a plan/,
    starts: /starts/,
    dflt: 'default',
    noStart: /^Pick when it starts/,
  },
  it: {
    add: '+ Coda',
    heading: 'Aggiungi una coda',
    plan: /È un piano/,
    starts: /parte/,
    dflt: 'predefinito',
    noStart: /^Scegli quando parte/,
  },
};

const step = (stepId, over) => ({
  id: `alpha:${stepId}`,
  repo: 'alpha',
  stepId,
  parent: 'F-001',
  kind: 'step',
  status: 'planned',
  state: 'available',
  areas: ['core'],
  area: 'core',
  agentHours: 1,
  remainingHours: 1,
  dependsOn: [],
  source: { file: `docs/work/tasks/${stepId}.json`, url: null },
  ...over,
});

/** A local YYYY-MM-DD `days` from today. */
const dayFrom = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`+ Queue adds a queue with its runner, model, start and length (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-queue-form-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-queue-form-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('F-001-T01', { title: 'Invented agent step', placement: 1 }),
        step('F-001-T05', { title: 'Invented second agent step', placement: 5 }),
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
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
    const dialog = `${q('[data-testid="wg-river"] bx-dialog')}`;
    const pick = (id, value) =>
      `(() => { const s = ${q(`[data-testid="wg-river"] [data-testid="${id}"] select`)}; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`;
    const type = (id, value) =>
      `(() => { const s = ${q(`[data-testid="wg-river"] [data-testid="${id}"] input`)}; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('input', { bubbles: true })); })()`;
    const options = (id) =>
      `[...${q(`[data-testid="wg-river"] [data-testid="${id}"] select`)}.options].map((o) => o.textContent.trim())`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
        await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
        await until(`!!${q('[data-testid="wg-view-river"] button')}`, 10000);
        await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
        const open = q('[data-testid="wg-river"] [data-testid="qf-open"] button');
        await until(`!!${open}`, 10000);
        assert.equal(await evaluate(`${open}.textContent.trim()`), w.add);

        // The form: the four runners, the model a pick list (Claude's by name, the others their default).
        await evaluate(`${open}.click()`);
        await until(`!!${dialog}.querySelector('dialog[open]')`, 5000);
        assert.match(await evaluate(`${dialog}.textContent`), new RegExp(w.heading));
        assert.deepEqual(await evaluate(options('qf-runner')), ['claude', 'antigravity', 'codex', 'opencode-local']);
        assert.ok((await evaluate(options('qf-model'))).includes('claude-opus-5-5'));
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="wg-river"] bx-dialog')), {
          violations: [],
          undecided: [],
        });

        // Now, Claude on Opus, ten steps: it joins the queues in parallel.
        await evaluate(pick('qf-model', 'claude-opus-5-5'));
        await evaluate(pick('qf-length', 'steps'));
        await until(`!!${q('[data-testid="wg-river"] [data-testid="qf-steps"] input')}`, 5000);
        await evaluate(type('qf-steps', '10'));
        await evaluate(`${q('[data-testid="wg-river"] [data-testid="qf-save"] button')}.click()`);
        await until(`!${dialog}.querySelector('dialog[open]')`, 5000);
        await until(
          `/${w.plan.source}/.test(${q('[data-testid="wg-river"] [data-testid="qf-note"]')}.textContent)`,
          5000,
        );
        let s = await saved();
        assert.deepEqual(s.runs, [{ runner: 'claude', model: 'claude-opus-5-5', start: 'now', until: { steps: 10 } }]);
        assert.equal(s.queues, 2, 'one queue more than the default one');
        await until(`${q('[data-testid="rv-queues"]')}.value === '2'`, 5000);

        // Antigravity tomorrow at 01:00: its model offers only the default; a dashed head says when it starts.
        await evaluate(`${open}.click()`);
        await until(`!!${dialog}.querySelector('dialog[open]')`, 5000);
        await evaluate(pick('qf-runner', 'antigravity'));
        assert.deepEqual(await evaluate(options('qf-model')), [w.dflt]);
        await evaluate(pick('qf-when', 'at'));
        await until(`!!${q('[data-testid="wg-river"] [data-testid="qf-day"] input')}`, 5000);
        // No day: the form refuses in the page's language.
        await evaluate(type('qf-day', ''));
        await evaluate(`${q('[data-testid="wg-river"] [data-testid="qf-save"] button')}.click()`);
        await until(`!!${q('[data-testid="wg-river"] [data-testid="qf-error"]')}.textContent.trim()`, 5000);
        assert.match(
          await evaluate(`${q('[data-testid="wg-river"] [data-testid="qf-error"]')}.textContent.trim()`),
          w.noStart,
        );
        await evaluate(type('qf-day', dayFrom(1)));
        await evaluate(type('qf-time', '01:00'));
        await evaluate(`${q('[data-testid="wg-river"] [data-testid="qf-save"] button')}.click()`);
        await until(`!${dialog}.querySelector('dialog[open]')`, 5000);
        s = await saved();
        assert.equal(s.runs.length, 2);
        assert.equal(s.runs[1].runner, 'antigravity');
        assert.equal(s.runs[1].start, new Date(`${dayFrom(1)}T01:00`).getTime());
        assert.equal(s.queues, 2, 'a later queue does not run yet');
        const later = q('[data-testid="wg-river"] bx-river .bx-rv-head[data-later]');
        await until(`!!${later}`, 5000);
        assert.match(await evaluate(`${later}.textContent`), w.starts);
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
