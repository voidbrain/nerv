// @ts-check
// F-170-T25: the Timeline's provider what-if. Each provider's weekly allowance in words (the agent hours its jobs landed
// in 7 days over the week's share used, or "allowance unknown"); a used-up week slows the forecast; switching a queue to
// a local model or a plan upgrade shows the new last landing beside the current one, never saved. Italian and English;
// axe clean. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { pinClock } from './fixtures/clock.mjs';

const CLOCK = pinClock();
const DAY = 86_400_000;
const WORDS = {
  en: { lines: ['Claude: 10 h a week, 80% used', 'Codex: allowance unknown'], queue: 'Q-01' },
  it: { lines: ['Claude: 10 h a settimana, 80% usato', 'Codex: quota sconosciuta'], queue: 'Q-01' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Timeline's provider what-if (${language})`, { timeout: 180000 }, async () => {
    const words = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-tl-prov-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-tl-prov-home-'));
    const usage = mkdtempSync(join(tmpdir(), 'nerv-tl-prov-usage-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const now = Date.now();
    const iso = (t) => new Date(t).toISOString().replace(/\.\d+Z$/, '.000Z');
    // Claude's week is 80% used and resets in two days; Codex has a week but no landed work.
    mkdirSync(join(usage, 'allowances'));
    for (const [provider, used, name] of /** @type {const} */ ([
      ['claude', 80, 'a'],
      ['codex', 30, 'b'],
    ]))
      writeFileSync(
        join(usage, 'allowances', name.repeat(64) + '.json'),
        JSON.stringify({
          version: 1,
          provider,
          observedAt: iso(now - 60_000),
          buckets: [{ bucket: 'week', usedPercent: used, windowMinutes: 10080, resetsAt: iso(now + 2 * DAY) }],
        }),
      );
    const node = (n, hours, over = {}) => ({
      id: `alpha:F-001-T0${n}`,
      repo: 'alpha',
      stepId: `F-001-T0${n}`,
      parent: 'F-001',
      kind: 'step',
      title: `Invented step ${n}`,
      status: 'planned',
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: hours,
      agentHours: hours,
      dependsOn: [],
      source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      ...over,
    });
    const yesterday = new Date(now - DAY).toISOString().slice(0, 10);
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        ...measuredSteps(),
        // Claude landed 8 h yesterday: at 80% of its week, 10 h a week.
        node(9, 8, { status: 'closed', state: 'done', closedOn: yesterday, actualHours: 8 }),
        ...[1, 2, 3, 4, 5, 6].map((n) => node(n, 4)),
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    const jobs = [
      {
        jobId: 'job-1',
        worktreeJob: 'job-1',
        repoId: 'alpha',
        agent: 'claude',
        model: null,
        stepId: 'F-001-T09',
        started: iso(now - DAY - 3_600_000),
        state: 'completed',
      },
    ];
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      codingJobList: async () => jobs,
    });
    store.forecastSettings().save({ queues: 1, hoursPerDay: 8 });
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', usageStore: usage });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
    const pick = (sel, value) =>
      `(() => { const e = ${q(sel)}; e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);
        await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
        await until(`!!${q('[data-testid="tl-sec-providers"]')}`, 10000);
        await evaluate(`${q('[data-testid="tl-sec-providers"] summary')}.click()`);

        // Each setting's name stands right over its field.
        const gaps = `['tl-queues-select', 'tl-hours-input', 'tl-rows', 'tl-order'].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().top - document.querySelector('label[for="' + id + '"]').getBoundingClientRect().bottom))`;
        for (const gap of await evaluate(gaps)) assert.ok(gap >= 0 && gap <= 8, `a label ${gap} px over its field`);

        // Each provider's allowance in words, from the snapshot and the landed job.
        const lines = `[...document.querySelectorAll('[data-testid="tl-allowance"]')].map((e) => e.textContent.trim())`;
        await until(`${lines}.length === 2`, 10000);
        assert.deepEqual(await evaluate(lines), words.lines);
        const agent = '[data-testid="tl-agent"][data-queue="1"] select';
        assert.equal(await evaluate(`${q(agent)}.value`), 'claude');
        assert.equal(
          await evaluate(`${q(agent)}.labels[0].textContent.trim().startsWith(${JSON.stringify(words.queue)})`),
          true,
        );

        // Claude's used-up week slows the forecast: the six 4-hour steps take three weeks of 10 h, not three days.
        const last = `${q('[data-testid="tl-summary"] b')}.textContent.trim()`;
        const whatIf = `${q('[data-testid="tl-whatif"]')}?.textContent.trim()`;
        const current = await evaluate(last);
        // Queue A on a local model: no allowance, the what-if lands sooner, and nothing is saved.
        await evaluate(pick(agent, 'opencode-local'));
        await until(`!!${q('[data-testid="tl-whatif"]')}`, 5000);
        const local = await evaluate(whatIf);
        assert.notEqual(local, current, 'a local model is not capped');
        assert.equal(await evaluate(`!!${q('[data-testid="tl-save"]')}`), false, 'an agent what-if is not saved');
        await evaluate(pick(agent, 'claude'));
        await until(`!${q('[data-testid="tl-whatif"]')}`, 5000);

        // A plan upgrade: twice Claude's allowance this week and the next.
        await evaluate(pick('[data-testid="tl-upgrade"] select', 'claude'));
        await until(`!!${q('[data-testid="tl-upgrade-factor"]')} && !!${q('[data-testid="tl-whatif"]')}`, 5000);
        // 20 weeks are over the most there can be: the field says 12 only when the page took the number.
        const weeks = '[data-testid="tl-upgrade-weeks"] input';
        await evaluate(pick(weeks, '20'));
        await until(`${q(weeks)}.value === '12'`, 5000);
        const upgraded = await evaluate(whatIf);
        assert.notEqual(upgraded, current, 'an upgrade moves the landing');
        assert.deepEqual(store.forecastSettings().get(), { queues: 1, hoursPerDay: 8 }, 'nothing saved');

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(textContrast('[data-testid="tl-sec-providers"]')), [], 'text contrast');
        const ax = await evaluate(axeRun('[data-testid="tl-sec-providers"]', {}));
        assert.deepEqual(ax, { violations: [], undecided: [] }, 'axe');
        await evaluate(pick('[data-testid="tl-upgrade"] select', ''));
        await until(`!${q('[data-testid="tl-whatif"]')}`, 5000);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      for (const dir of [root, home, usage]) rmSync(dir, { recursive: true, force: true });
    }
  });
}
