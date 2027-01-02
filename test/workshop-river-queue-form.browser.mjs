// @ts-check
// F-185-T10: + Queue on the river: a 🧱 Bricks dialog form adds a queue with its runner, model (a pick list, the
// runner's last one or its default, never free text), when it starts and its length. A queue that starts now joins the
// queues in parallel; one set for later shows as a dashed head with its start. Kept in the shared forecast settings;
// the line says it is a plan. Italian and English; axe clean. In Chrome (run `npm run build` first). Invented data.
// F-185-T26: the form takes the steps the queue runs first, in their order; the Run block names them on that queue.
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
    retires: 'claude-opus-5-5 (retires 2030-06-15)',
    planned: /^2 queues$/,
    two: 'Run 2 agents',
    later: /^Start 1 agent at /,
    agent: /^Q-02 · claude · claude-opus-5-5/,
    noStart: /^Pick when it starts/,
    first: /· first F-001-T02, alpha:F-001-T03$/,
    badFirst: /^Steps first are step IDs/,
  },
  it: {
    add: '+ Coda',
    heading: 'Aggiungi una coda',
    plan: /È un piano/,
    starts: /parte/,
    dflt: 'predefinito',
    retires: 'claude-opus-5-5 (si ritira il 2030-06-15)',
    planned: /^2 code$/,
    two: 'Esegui 2 agenti',
    later: /^Avvia 1 agente alle /,
    agent: /^Q-02 · claude · claude-opus-5-5/,
    noStart: /^Scegli quando parte/,
    first: /· prima F-001-T02, alpha:F-001-T03$/,
    badFirst: /^I passi da fare prima sono ID di passi/,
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
    // F-259-T03: the form offers the models the service read from the Models API, an invented one too.
    const listed = (id, over = {}) => ({
      ...{ id, name: id, line: 'opus', lifecycle: 'active', retiresAt: null, createdAt: '2030-01-01T00:00:00Z' },
      ...{ effort: null, maxInputTokens: null, maxTokens: null },
      ...over,
    });
    const retires = { lifecycle: 'deprecated', retiresAt: '2030-06-15T00:00:00Z' };
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      modelLists: () => ({
        claude: { at: '2030-01-08T09:00:00Z', models: [listed('claude-opus-9'), listed('claude-opus-5-5', retires)] },
      }),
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
    // F-181-T17: the form sits in the Run block, after the Assign to… dialog of the toolbar.
    const dialog = `${q('.rv-tools nerv-queue-form bx-dialog')}`;
    const pick = (id, value) =>
      `(() => { const s = ${q(`.rv-tools [data-testid="${id}"] select`)}; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`;
    const type = (id, value) =>
      `(() => { const s = ${q(`.rv-tools [data-testid="${id}"] input`)}; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('input', { bubbles: true })); })()`;
    const options = (id) =>
      `[...${q(`.rv-tools [data-testid="${id}"] select`)}.options].map((o) => o.textContent.trim())`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        // F-185-T78: the form has one field more; the window holds the whole of it, so axe can read every line.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1300,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
        await until(`document.documentElement.lang === '${language}'`, 10000);
        await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
        await until(`!!${q('[data-testid="wg-view-river"] button')}`, 10000);
        await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
        const open = q('.rv-tools [data-testid="qf-open"] button');
        await until(`!!${open}`, 10000);
        assert.equal(await evaluate(`${open}.textContent.trim()`), w.add);

        // The form: the four runners, the model a pick list (Claude's by name, the others their default).
        await evaluate(`${open}.click()`);
        await until(`!!${dialog}.querySelector('dialog[open]')`, 5000);
        assert.match(await evaluate(`${dialog}.textContent`), new RegExp(w.heading));
        assert.deepEqual(await evaluate(options('qf-runner')), [
          'claude',
          'claude-sdk',
          'antigravity',
          'codex',
          'opencode-local',
        ]);
        assert.deepEqual(await evaluate(options('qf-model')), [w.dflt, 'claude-opus-9', w.retires]);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('.rv-tools nerv-queue-form bx-dialog')), {
          violations: [],
          undecided: [],
        });

        // Now, Claude on Opus, ten steps: it joins the queues in parallel.
        await evaluate(pick('qf-model', 'claude-opus-5-5'));
        await evaluate(pick('qf-length', 'steps'));
        await until(`!!${q('.rv-tools [data-testid="qf-steps"] input')}`, 5000);
        await evaluate(type('qf-steps', '10'));
        // B-607: two quick clicks on Add add one queue.
        await evaluate(`{ const b = ${q('.rv-tools [data-testid="qf-save"] button')}; b.click(); b.click(); }`);
        await until(`!${dialog}?.querySelector('dialog[open]')`, 5000);
        await until(`/${w.plan.source}/.test(${q('.rv-tools [data-testid="qf-note"]')}.textContent)`, 5000);
        // The settings are saved after the form closes: wait for them.
        let s = await saved();
        for (let i = 0; i < 50 && !s.runs; i++) s = await new Promise((r) => setTimeout(r, 100)).then(saved);
        // B-479 (changed on purpose): a run that starts now names its queue.
        assert.deepEqual(s.runs, [
          { runner: 'claude', model: 'claude-opus-5-5', start: 'now', until: { steps: 10 }, queue: 2 },
        ]);
        assert.equal(s.queues, 2, 'one queue more than the default one');
        await until(`${q('[data-testid="rv-queues"]')}.dataset.queues === '2'`, 5000);
        // F-181-T17: the Run block on top of the right column holds Queues in parallel, one row per run, "Planned" in
        // one word with the sentence behind its info button; the river toolbar no longer has the select.
        const run = '[data-testid="rv-run"]';
        assert.ok(
          await evaluate(`!!${q(`${run} [data-testid="rv-queues"]`)}`),
          'Queues in parallel is in the Run block',
        );
        assert.ok(await evaluate(`!${q('[data-testid="rv-tools"] [data-testid="rv-queues"]')}`), 'not in the toolbar');
        assert.ok(await evaluate(`!${q('[data-testid="wg-river"] .rv-planned')}`), 'no Planned line above the river');
        // F-181-T33 (the mock): one muted line in place of F-181-T17's Planned word and info button. F-185-T21 (deliberate change): the queues follow the setting now, so the line counts them and says no plan.
        assert.match(await evaluate(`${q(`${run} [data-testid="rv-run-plan"]`)}.textContent.trim()`), w.planned);
        const rows = `[...document.querySelectorAll('${run} [data-testid="rv-run-row"] summary')]`;
        assert.deepEqual(await evaluate(`${rows}.map((s) => s.textContent.trim())`), [w.two]);
        await evaluate(`${rows}[0].click()`);
        const agents = `[...document.querySelectorAll('${run} [data-testid="rv-run-agent"]')]`;
        await until(`${agents}.length === 2`, 5000);
        assert.match(await evaluate(`${agents}[1].textContent.trim()`), w.agent);

        // Antigravity tomorrow at 01:00: a dashed head says when it starts.
        await evaluate(`${open}.click()`);
        await until(`!!${dialog}.querySelector('dialog[open]')`, 5000);
        await evaluate(pick('qf-runner', 'antigravity'));
        // Owner 2026-12-13 (F-185-T24): Antigravity offers its three Gemini tiers after its default.
        assert.deepEqual(await evaluate(options('qf-model')), [
          w.dflt,
          'gemini-4-hydrogen-medium',
          'gemini-4-neon-medium',
          'gemini-4-carbon-high',
        ]);
        await evaluate(pick('qf-when', 'at'));
        await until(`!!${q('.rv-tools [data-testid="qf-day"] input')}`, 5000);
        // No day: the form refuses in the page's language.
        await evaluate(type('qf-day', ''));
        await evaluate(`${q('.rv-tools [data-testid="qf-save"] button')}.click()`);
        await until(`!!${q('.rv-tools [data-testid="qf-error"]')}.textContent.trim()`, 5000);
        assert.match(await evaluate(`${q('.rv-tools [data-testid="qf-error"]')}.textContent.trim()`), w.noStart);
        await evaluate(type('qf-day', dayFrom(1)));
        await evaluate(type('qf-time', '01:00'));
        // F-185-T26: the steps it runs first; a word that is no step ID is refused in the page's language.
        await evaluate(type('qf-first', 'F-001-T02 soon'));
        await evaluate(`${q('.rv-tools [data-testid="qf-save"] button')}.click()`);
        await until(`${w.badFirst}.test(${q('.rv-tools [data-testid="qf-error"]')}.textContent.trim())`, 5000);
        await evaluate(type('qf-first', 'F-001-T02, alpha:F-001-T03'));
        await evaluate(`${q('.rv-tools [data-testid="qf-save"] button')}.click()`);
        await until(`!${dialog}?.querySelector('dialog[open]')`, 5000);
        // The second save also lands after the form closes: wait for both runs.
        s = await saved();
        for (let i = 0; i < 50 && s.runs?.length !== 2; i++) {
          s = await new Promise((r) => setTimeout(r, 100)).then(saved);
        }
        assert.equal(s.runs.length, 2);
        assert.equal(s.runs[1].runner, 'antigravity');
        assert.equal(s.runs[1].start, new Date(`${dayFrom(1)}T01:00`).getTime());
        assert.equal(s.queues, 2, 'a later queue does not run yet');
        assert.deepEqual(s.runs[1].steps, ['F-001-T02', 'alpha:F-001-T03']);
        const later = q('[data-testid="wg-river"] bx-river .bx-rv-head[data-later]');
        await until(`!!${later}`, 5000);
        assert.match(await evaluate(`${later}.textContent`), w.starts);
        // F-181-T17: the later queue is its own row in the Run block, one line, its full text as the title.
        await until(`${rows}.length === 2`, 5000);
        assert.match(await evaluate(`${rows}[1].textContent.trim()`), w.later);
        await evaluate(`${rows}[1].click()`);
        await until(`${agents}.length === 3`, 5000);
        assert.match(await evaluate(`${agents}[2].textContent.trim()`), w.first);
        assert.deepEqual(await evaluate(axeRun(run)), { violations: [], undecided: [] });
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
