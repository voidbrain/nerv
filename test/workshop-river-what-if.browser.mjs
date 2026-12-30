// @ts-check
// F-181-T21 (river v2, docs/design/river-v2.md, second pass, row 14): What if: +1 agent now in the Run block redraws
// the river in place with a change label on what moved and one summary line with Apply and Discard, and a toggle to
// the A/B split; Apply changes Queues in parallel (the Timeline's one setting), Discard leaves it unchanged. Italian
// and English; axe clean. In Chrome (run `npm run build` first). Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';
import { measuredSteps } from './fixtures/measured-steps.mjs';

const CLOCK = pinClock();

const WORDS = {
  en: {
    button: 'What if: +1 agent now',
    summary: /^What if: \+1 agent now · \d+ batch(es)? move/,
    earlier: /^steps \d+ h earlier$/,
    added: 'new',
    was: /F-001-T31[^,]*was ~\w+ \d+ \w+/,
    wasDay: /Owner session[^,]* was ~\w+ \d+ \w+/,
    split: 'Side by side',
    plan: 'Plan',
    whatIf: 'What if',
    apply: 'Apply',
    discard: 'Discard',
  },
  it: {
    button: 'E se: +1 agente adesso',
    summary: /^E se: \+1 agente adesso · \d+ lott[oi] si spost/,
    earlier: /^passi \d+ h prima$/,
    added: 'nuovo',
    was: /F-001-T31[^,]*era ~\w+ \d+ \w+/,
    wasDay: /Sessione tua[^,]* era ~\w+ \d+ \w+/,
    split: 'Affiancati',
    plan: 'Piano',
    whatIf: 'E se',
    apply: 'Applica',
    discard: 'Scarta',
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
  agentHours: 2,
  remainingHours: 2,
  dependsOn: [],
  source: { file: `docs/work/tasks/${stepId}.json`, url: null },
  ...over,
});

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `What if: +1 agent now previews in the river, then Apply or Discard (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-what-if-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-what-if-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      // Thirty agent steps of 2 h for one queue: a second queue takes some, so later batches start earlier.
      const nodes = Array.from({ length: 30 }, (_, i) => {
        const id = `F-001-T${String(i + 1).padStart(2, '0')}`;
        return step(id, { title: `Invented step ${i + 1}`, placement: i + 1 });
      });
      // The owner's check after a step of this week: its session comes sooner with a second queue.
      nodes.push(
        step('F-001-T31', {
          title: 'Invented owner check',
          placement: 31,
          ownerKind: 'check',
          ownerHours: 0.25,
          agentHours: 0,
          remainingHours: 0.25,
          state: 'locked',
          dependsOn: ['alpha:F-001-T12'],
        }),
      );
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [...measuredSteps(), ...nodes], // F-258-T13: a day needs five measured steps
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
      const river = '[data-testid="wg-river"] bx-river';
      const button = q('[data-testid="rv-run"] [data-testid="rv-what-if"]');
      const line = q(`${river} .bx-rv-whatif`);
      const action = (a) => q(`${river} .bx-rv-whatif [data-whatif-action="${a}"]`);
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
          await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
          await until(`!!${q('[data-testid="wg-view-river"] button')}`, 10000);
          await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
          await until(`!!${button}`, 10000);
          // The page starts in English until its settings are read.
          await until(`document.documentElement.lang === '${language}'`, 10000);
          assert.equal(await evaluate(`${button}.textContent.trim()`), w.button);
          assert.ok(await evaluate(`!${line}`), 'no what-if line before the button');

          // The preview in place: a summary line, a new queue's batch dashed, a change label on what moved.
          const planned = `document.querySelector('[data-testid="rv-plan-planned"]').textContent`;
          assert.ok(!(await evaluate(`${w.was}.test(${planned})`)), 'the plan as it is says no change');
          await evaluate(`${button}.click()`);
          await until(`!!${line}`, 5000);
          assert.match(await evaluate(`${q(`${river} .bx-rv-whatif-summary`)}.textContent.trim()`), w.summary);
          assert.equal(await evaluate(`${action('apply')}.textContent.trim()`), w.apply);
          assert.equal(await evaluate(`${action('discard')}.textContent.trim()`), w.discard);
          assert.equal(await evaluate(`${action('split')}.textContent.trim()`), w.split);
          assert.ok(await evaluate(`!!${q(`${river} bx-batch-band[data-whatif]`)}`), "the new queue's batch is dashed");
          const labels = `[...document.querySelectorAll('${river} .bx-rv-change')].map((b) => b.textContent.trim())`;
          assert.ok((await evaluate(labels)).includes(w.added), 'the new batch says new');
          assert.ok(
            (await evaluate(labels)).some((t) => w.earlier.test(t)),
            'a later batch says it starts earlier',
          );
          assert.equal((await saved()).queues ?? 1, 1, 'a preview saves nothing');
          // Owner 2026-12-11: the calendar says it too: the session is on its new day, its step with the old one.
          await until(`${w.was}.test(${planned})`, 5000);
          assert.match(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="rv-plan"] bx-calendar button')].map((b) => b.getAttribute('aria-label') ?? '').join()`,
            ),
            w.wasDay,
            "the calendar's own session names the old day",
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('[data-testid="rv-plan"]')), { violations: [], undecided: [] });
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"] bx-river', { 'bx-river': 'textContrast(nerv-river)' })),
            {
              violations: [],
              undecided: [],
            },
          );

          // The A/B split: the plan on the left, the what-if on the right.
          await evaluate(`${action('split')}.click()`);
          await until(`!!${q(`${river} .bx-rv-side[data-side="plan"]`)}`, 5000);
          assert.equal(
            await evaluate(`${q(`${river} .bx-rv-side[data-side="plan"]`)}.getAttribute('aria-label')`),
            w.plan,
          );
          assert.equal(
            await evaluate(`${q(`${river} .bx-rv-side[data-side="whatif"]`)}.getAttribute('aria-label')`),
            w.whatIf,
          );
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"] bx-river', { 'bx-river': 'textContrast(nerv-river)' })),
            {
              violations: [],
              undecided: [],
            },
          );

          // Discard: the river and the setting are as they were.
          await evaluate(`${action('discard')}.click()`);
          await until(`!${line}`, 5000);
          assert.ok(await evaluate(`!${q(`${river} .bx-rv-change`)}`), 'no change label left');
          assert.ok(!(await evaluate(`${w.was}.test(${planned})`)), 'none in the calendar either');
          assert.equal((await saved()).queues ?? 1, 1, 'Discard leaves Queues in parallel unchanged');
          assert.equal(await evaluate(`${q('[data-testid="rv-queues"]')}.dataset.queues`), '1');

          // Apply: Queues in parallel, the Timeline's one setting, takes the what-if.
          await evaluate(`${button}.click()`);
          await until(`!!${line}`, 5000);
          await evaluate(`${action('apply')}.click()`);
          await until(`!${line}`, 5000);
          let s = await saved();
          for (let i = 0; i < 50 && s.queues !== 2; i++) s = await new Promise((r) => setTimeout(r, 100)).then(saved);
          assert.equal(s.queues, 2, 'Apply sets two queues in parallel');
          await until(`${q('[data-testid="rv-queues"]')}.dataset.queues === '2'`, 5000);
          assert.ok(await evaluate(`!${q(`${river} .bx-rv-change`)}`), 'no change label after Apply');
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

// B-520: on the live-shaped fixture (two running batches, a queue on each of two runners, one set for later).
for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `B-520: a what-if's change labels say the times the River draws, and each queue keeps its runner (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const mock = await riverMock({ language, clock: CLOCK });
      const river = '[data-testid="wg-river"] bx-river';
      // Each band: its drawn time in hours (none while it runs), its first step (a tick) and its change label; each queue head's words.
      const read = `({
        bands: [...document.querySelectorAll('${river} bx-batch-band')].map((b) => ({
          id: b.dataset.batchId,
          at: b.querySelector('.bx-bb-time')?.textContent.match(/(\\d\\d):(\\d\\d)/).slice(1).reduce((h, m) => Number(h) + m / 60) ?? null,
          step: b.querySelector('.bx-bb-tick').getAttribute('aria-label').match(/F-001-T\\d+/)[0],
          label: b.parentElement.querySelector('.bx-rv-change')?.textContent.trim() ?? null,
        })),
        heads: [...document.querySelectorAll('${river} .bx-rv-head')].map((h) =>
          h.textContent.replace('⋯', '').replace(/\\s+/g, ' ').trim()),
      })`;
      try {
        await browser(async (b) => {
          const { page, evaluate, until, errors } = b;
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await mock.open(b);
          // The batches come before the queues' state: both batches run, and the plan holds still, before it is read.
          await until(`document.querySelectorAll('${river} bx-batch-band[data-status="running"]').length === 2`, 10000);
          let plan = await evaluate(read);
          for (let i = 0, same = 0; i < 40 && same < 3; i++) {
            await new Promise((r) => setTimeout(r, 200));
            const next = await evaluate(read);
            same = JSON.stringify(next) === JSON.stringify(plan) ? same + 1 : 0;
            plan = next;
          }
          assert.deepEqual(plan.heads.slice(0, 2), ['Q-01 claude', 'Q-02 antigravity']);

          await evaluate(`document.querySelector('[data-testid="rv-run"] [data-testid="rv-what-if"]').click()`);
          await until(`!!document.querySelector('${river} .bx-rv-whatif')`, 5000);
          const whatIf = await evaluate(read);
          assert.deepEqual(whatIf.heads.slice(0, 3), ['Q-01 claude', 'Q-02 antigravity', `Q-03 ${w.added}`]);
          const label = Object.fromEntries(whatIf.bands.map((x) => [x.id, x.label]));
          assert.equal(label['q1-b1'], null, 'a running batch keeps its start');
          assert.equal(label['q2-b1'], null, 'a running batch keeps its start');
          let moved = 0;
          for (const band of whatIf.bands) {
            // The plan's batch that held the same steps.
            const was = plan.bands.find((x) => x.step === band.step);
            if (!was || band.label === w.added) continue;
            const hours = Math.round(was.at - band.at + 24) % 24;
            if (hours === 0) assert.equal(band.label, null, `${band.id} did not move`);
            else {
              moved++;
              assert.match(band.label ?? '', w.earlier, `${band.id} moved`);
              assert.equal(
                Number(band.label.match(/\d+/)[0]),
                hours,
                `${band.id} says the hours between its drawn times`,
              );
            }
          }
          assert.ok(moved > 0, 'some batches start earlier');
          // Each label reads whole, on the desktop and on a phone.
          const cut = `[...document.querySelectorAll('${river} .bx-rv-change')].filter((c) => c.offsetParent).flatMap((c) => {
            const r = c.getBoundingClientRect();
            const text = c.textContent.trim();
            return c.scrollWidth > c.clientWidth + 1 || r.right > innerWidth + 1 || r.left < -1 ? [text] : [];
          })`;
          assert.deepEqual(await evaluate(cut), [], 'no label is cut at 1440 px');
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun(river, { 'bx-river': 'textContrast(nerv-river)' })), {
            violations: [],
            undecided: [],
          });
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await new Promise((r) => setTimeout(r, 500));
          assert.ok(
            await evaluate(`[...document.querySelectorAll('${river} .bx-rv-change')].some((c) => c.offsetParent)`),
            'the labels show on a phone',
          );
          assert.deepEqual(await evaluate(cut), [], 'no label is cut at 390 px');
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        mock.close();
      }
    },
  );
}
