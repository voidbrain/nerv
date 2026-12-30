// @ts-check
// The River's queue heads say each queue's health from GET /api/queues/health: working, waiting since when, or stuck
// since when; a queue that starts nothing says why and what NERV does about it under its running batch. In Chrome
// (run `npm run build` first). Italian and English; axe at 1440 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { pinClock } from './fixtures/clock.mjs';
import { riverMock, stackAll } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();

const NO_FINDINGS = { violations: [], undecided: [] };
/** What each queue's bands say, with the words of their labels. */
const BANDS = `Object.fromEntries([...document.querySelectorAll('[data-testid="wg-river"] bx-batch-band')].map((b) => [
  b.dataset.batchId,
  [b.textContent, ...[...b.querySelectorAll('[aria-label]')].map((x) => x.getAttribute('aria-label'))].join(' | '),
]))`;

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      stuck: /Q-01[^]*stuck since (\w+ \d+ \w+ )?\d{2}:\d{2}/,
      working: /Q-02[^]*working/,
      wait: 'Alpha has 23 open PRs (limit 10)',
      action: 'starts the next step once the open PRs fall under the limit',
      next: /next F-010-T01 ~\d{2}:\d{2}/,
      about: /batch(es)?, about /,
      from: /h left from /,
      since: /h left since [^]*\d{2}:\d{2}/,
    },
  ],
  [
    'it',
    {
      stuck: /Q-01[^]*ferma dalle (\w+ \d+ \w+ )?\d{2}:\d{2}/,
      working: /Q-02[^]*al lavoro/,
      wait: 'Alpha ha 23 PR aperte (limite 10)',
      action: 'avvia il passo successivo quando le PR aperte scendono sotto il limite',
      next: /poi F-010-T01 ~\d{2}:\d{2}/,
      about: /, verso /,
      from: /h rimaste dal /,
      since: /h rimaste avviato [^]*\d{2}:\d{2}/,
    },
  ],
])) {
  test(`the River's queue heads say each queue's health (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-q-health-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-q-health-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, placement) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      placement,
      remainingHours: 2,
      dependsOn: [],
      category: 'code',
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        ...measuredSteps(),
        step('alpha:F-001-T01', 1),
        step('beta:F-010-T01', 2),
        step('alpha:F-001-T02', 3),
        step('beta:F-010-T02', 4),
        ...[1, 2, 3, 4, 5, 6].map((n) => step(`${n % 2 ? 'alpha' : 'beta'}:F-02${n}-T01`, 4 + n)),
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    store.forecastSettings().save({ queues: 2, hoursPerDay: 4, night: { hours: 3, model: 'local' } });
    store.queues().freeze(1, ['alpha:F-001-T01', 'alpha:F-001-T02']);
    store.queues().freeze(2, ['beta:F-010-T01', 'beta:F-010-T02']);
    const since = new Date(Date.now() - 25 * 60_000).toISOString();
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      queueHealth: () => health,
    });
    /** @type {{ queue: number, state: string, noEnd: string | null, [key: string]: unknown }[]} */
    let health = [
      {
        queue: 1,
        state: 'idle',
        batch: 1,
        wait: words.wait,
        causes: ['pr-limit'],
        since,
        action: words.action,
        // B-505-T02: NERV's hold lasts past its limit: nothing says when it ends.
        noEnd: 'stuck',
      },
      { queue: 2, state: 'working', batch: 1, wait: null, causes: [], since: null, action: null, noEnd: null },
    ];
    const token = 'h'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const button = (tid) => `document.querySelector('[data-testid="${tid}"] button')`;
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    const heads = `[...document.querySelectorAll('[data-testid="wg-river"] .bx-rv-head')].map((h) => h.textContent.replace(/\\s+/g, ' '))`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        // The page on this process's clock: a wait of 25 minutes is one of today.
        await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${button('wg-view-river')} && !!document.querySelector('[data-testid="wg-stage"]')`, 30000);
        await until(`document.documentElement.lang === '${language}'`, 10000);
        await evaluate(AXE_SOURCE);
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(`${button('wg-view-river')}.click()`);
        // The running batch of the queue that starts nothing says why and what NERV does about it.
        await until(
          `(${river}?.textContent ?? '').includes(${JSON.stringify(`${words.wait} · ${words.action}`)})`,
          15000,
        );
        const [a, b] = /** @type {string[]} */ (await evaluate(heads));
        assert.match(a, words.stuck, 'the stuck queue says since when');
        assert.match(b, words.working, 'the working queue says it works');
        // B-505-T02: the Stuck queue's batches show no time, not even the forecast's; the other queue's do.
        const clock = /\d{2}:\d{2}/;
        const said = async (when) => {
          const bands = /** @type {Record<string, string>} */ (await evaluate(BANDS));
          assert.ok(bands['q1-b1'] && bands['q1-b2'] && bands['q2-b1'], Object.keys(bands).join());
          assert.doesNotMatch(bands['q1-b1'], clock, `the Stuck queue's batch, ${when}`);
          assert.doesNotMatch(bands['q1-b2'], clock, `its next batch, ${when}`);
          assert.match(bands['q2-b1'], words.next, `the working queue, ${when}`);
          assert.equal(
            await evaluate(`document.querySelectorAll('[data-testid="wg-river"] .bx-rv-axisday').length`),
            0,
            'no day line for the only later batch, whose day is not known',
          );
          return bands;
        };
        await said('closed');
        for (const id of ['q1-b1', 'q2-b1'])
          await evaluate(
            `document.querySelector('bx-batch-band[data-batch-id="${id}"] .bx-bb-top > button:not(.bx-bb)').click()`,
          );
        await until(`${river}.textContent.includes('Invented step beta:F-010-T02')`, 5000);
        const open = await said('open');
        assert.match(open['q2-b1'], /F-010-T02[^|]*~[^|]*\d{2}:\d{2}/, "the working queue's cards say their finish");
        assert.match(open['q1-b1'], /Invented step alpha:F-001-T02/, "the Stuck queue's cards are open too");
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          NO_FINDINGS,
          'axe on the River',
        );
        assert.deepEqual(await evaluate(textContrast('nerv-river')), [], 'River text contrast');
        // B-505-T02: the batch panel and the step search say no day for it either; for the other queue they do.
        const find = async (id) => {
          await evaluate(
            `(() => { const i = document.querySelector('[data-testid="rv-search"]'); i.value = '${id}'; i.form.requestSubmit(); })()`,
          );
          await until(`document.querySelector('[data-testid="rv-found"]').textContent.includes('${id}')`, 5000);
          return {
            found: await evaluate(`document.querySelector('[data-testid="rv-found"]').textContent`),
            panel: await evaluate(
              `document.querySelector('[data-testid="rv-panel"]').textContent.replace(/\\s+/g, ' ')`,
            ),
          };
        };
        for (const id of ['F-001-T02', 'F-021-T01']) {
          const { found, panel } = await find(id);
          assert.doesNotMatch(found, words.about, `the search says no day for ${id}`);
          assert.doesNotMatch(panel, words.from, `the panel says no start for the batch of ${id}`);
        }
        const other = await find('F-010-T02');
        assert.match(other.found, words.about);
        assert.match(other.panel, words.since, 'the panel says when a batch began');
        // One agent more: a queue that drained above the count runs again in the what-if, so its next step has a time.
        const whatIf = async () => {
          await until(`!!document.querySelector('[data-testid="rv-what-if"]')`, 15000);
          await evaluate(`document.querySelector('[data-testid="rv-what-if"]').click()`);
        };
        store.forecastSettings().save({ queues: 1, hoursPerDay: 4, night: { hours: 3, model: 'local' } });
        health = [
          { queue: 1, state: 'working', batch: 1, wait: null, causes: [], since: null, action: null, noEnd: null },
          { queue: 2, state: 'working', batch: 1, wait: null, causes: [], since: null, action: null, noEnd: 'drain' },
        ];
        await page('Page.reload', {});
        await until(`document.readyState === 'complete' && !!${button('wg-view-river')}`, 30000);
        await evaluate(`${button('wg-view-river')}.click()`);
        await until(`!!${river} && !!document.querySelector('bx-batch-band[data-batch-id="q1-b1"]')`, 30000);
        await whatIf();
        await until(`!!document.querySelector('bx-batch-band[data-batch-id="q2-b1"]')`, 10000);
        assert.match((await evaluate(BANDS))['q2-b1'], words.next, 'the what-if runs the drained queue');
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

// B-505-T03, B-505-T04: with Q-01 Stuck and Q-02 above the count (its last job runs one step), what waits on Q-01 says
// no day and names it; a what-if says no "earlier" or "later" for Q-01; Q-02's steps are in no batch of Q-01. B-612: Q-02
// keeps its own lane, which says why it is still there, also on a phone.
for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      waits: 'no day: waits on Q-01',
      held: 'no day: in Q-02',
      over: 'finishes its job, over the number you set',
      later: 'later',
    },
  ],
  [
    'it',
    {
      waits: 'senza giorno: aspetta Q-01',
      held: 'senza giorno: in Q-02',
      over: 'finisce il suo job, oltre il numero che hai scelto',
      later: 'più avanti',
    },
  ],
])) {
  test(`what depends on a queue with no known end says no day (${language})`, { timeout: 180000 }, async () => {
    const health = (/** @type {number} */ queue, /** @type {string | null} */ noEnd) => ({
      queue,
      state: noEnd === 'stuck' ? 'idle' : 'working',
      batch: 1,
      wait: null,
      causes: [],
      since: null,
      action: null,
      noEnd,
    });
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      dependsOn: { 'alpha:F-001-T100': ['alpha:F-001-T05'] },
      setup: (store) => {
        store.forecastSettings().save({ ...store.forecastSettings().get(), queues: 1, runs: [] });
        Object.assign(store, { queueHealth: () => [health(1, 'stuck'), health(2, 'drain')] });
      },
    });
    try {
      await browser(async (b) => {
        const { page, evaluate, until, errors } = b;
        await fixture.open(b);
        const river = `document.querySelector('[data-testid="wg-river"] bx-river')`;
        // The pool as a list, a click away from its flow.
        const views = `${river}.querySelectorAll('.bx-rv-views button')`;
        await until(`${views}.length === 2`, 10000);
        await evaluate(`${views}[1].click()`);
        await until(`!!${river}.querySelector('.bx-rv-pool')`, 10000);
        const ticks = `[...${river}.querySelectorAll('bx-batch-band[data-batch-id^="q1-"] .bx-bb-tick')].map((x) => x.getAttribute('aria-label')).join()`;
        const planned = await evaluate(ticks);
        assert.match(planned, /F-001-T21/, 'Q-01 goes on with the next free steps');
        for (const n of [11, 14, 20]) assert.doesNotMatch(planned, new RegExp(`F-001-T${n}`), `Q-02's step ${n}`);
        // Every pool group open, as text.
        await evaluate(
          `[...${river}.querySelectorAll('.bx-rv-pool [aria-expanded="false"]')].forEach((x) => x.click())`,
        );
        const pool = async () =>
          await evaluate(`${river}.querySelector('.bx-rv-pool').textContent.replace(/\\s+/g, ' ')`);
        await until(
          `${river}.querySelector('.bx-rv-pool').textContent.includes(${JSON.stringify(words.waits)})`,
          10000,
        );
        const text = await pool();
        assert.ok(text.includes(words.later), text);
        assert.ok(!text.includes(words.held), text);
        const own = `${river}.querySelector('bx-batch-band[data-batch-id="q2-b1"]')`;
        const held = `[...${own}.querySelectorAll('.bx-bb-tick')].map((x) => x.getAttribute('aria-label')).join()`;
        assert.match(await evaluate(held), /F-001-T11[^]*F-001-T20/, "Q-02's steps stand on its own lane");
        const said = (/** @type {string} */ el) =>
          `${el}.textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(words.over)})`;
        assert.ok(await evaluate(said(river)), "Q-02's head says why it is still there");
        assert.ok(text.includes(`${words.waits} · area core`), `the area with those steps has no day: ${text}`);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          NO_FINDINGS,
        );
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        // A phone shows one queue at a time: Q-02 has its tab.
        const tab = `[...${river}.querySelectorAll('[role="tab"]')].find((e) => e.textContent.trim() === 'Q-02')`;
        await until(`!!${tab}`, 10000);
        await evaluate(`${tab}.click()`);
        await until(`!!${own} && ${said(own)}`, 10000);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          NO_FINDINGS,
          'axe at 390 px',
        );
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await until(`!!document.querySelector('[data-testid="rv-what-if"]')`, 10000);
        await evaluate(`document.querySelector('[data-testid="rv-what-if"]').click()`);
        await until(`!!${river}.querySelector('.bx-rv-change')`, 10000);
        assert.deepEqual(
          await evaluate(`[...${river}.querySelectorAll('bx-batch-band[data-batch-id^="q1-"]')].flatMap((x) =>
            [...x.parentElement.querySelectorAll('.bx-rv-change')].map((c) => c.textContent.trim()))`),
          [],
          'a what-if moves no batch of the Stuck queue',
        );
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      fixture.close();
    }
  });
}

// B-612, "no hidden queues": with one queue left of five, Q-02 is stopped and holds steps, Q-03's work is done and its PR
// open, Q-04 is paused, and Q-05's batch is closed with its PR open. Each keeps its lane and says why; the queue set for
// later comes after them under one name, and Q-02's head names the agent its batch ran with, not the later one's.
// Changed with F-181-T62: a badge says Stopped or Paused in the head, the reason on the line under it.
for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      stopped: 'Q-02 Stopped antigravity ⋯ holds 10 steps, over the number you set',
      landing: 'Q-03 landing 1 PR, over the number you set',
      paused: 'Q-04 Paused ⋯ holds 2 steps, over the number you set',
      closed: 'Q-05 landing 1 PR, over the number you set',
      menu: ['Stack', 'Resume (starts with a higher number)', 'Stop', 'Remove', 'Ask Misato'],
      stoppedMenu: ['Stack', 'Resume (starts with a higher number)', 'Remove', 'Ask Misato'],
    },
  ],
  [
    'it',
    {
      stopped: 'Q-02 Fermata antigravity ⋯ tiene 10 passi, oltre il numero che hai scelto',
      landing: 'Q-03 1 PR sta atterrando, oltre il numero che hai scelto',
      paused: 'Q-04 In pausa ⋯ tiene 2 passi, oltre il numero che hai scelto',
      closed: 'Q-05 1 PR sta atterrando, oltre il numero che hai scelto',
      menu: ['Impila', 'Riprendi (parte con un numero più alto)', 'Ferma', 'Rimuovi', 'Chiedi a Misato'],
      stoppedMenu: ['Impila', 'Riprendi (parte con un numero più alto)', 'Rimuovi', 'Chiedi a Misato'],
    },
  ],
])) {
  test(
    `a queue above the number stays while it holds or lands something (${language})`,
    { timeout: 180000 },
    async () => {
      const id = (/** @type {number} */ n) => `alpha:F-001-T${n}`;
      const pr = (/** @type {number} */ number) => ({
        repo: 'alpha',
        number,
        status: 'pending',
        checks: { passed: 1, total: 3 },
        failed: [],
        mergedAt: null,
        train: null,
      });
      const fixture = await riverMock({
        language,
        clock: CLOCK,
        batches: [[id(31), id(32)], [id(41), id(42)], [id(51)]],
        implemented: [31, 32, 51],
        prs: [pr(300), pr(500)],
        setup: (store) => {
          const queues = store.queues();
          queues.start(2, id(11), 'antigravity');
          queues.end(2);
          queues.setControl(2, 'stopped');
          for (const step of [31, 32]) queues.progress(3, id(step), { state: 'done', pr: 300 });
          queues.setControl(4, 'paused');
          queues.progress(5, id(51), { state: 'done', pr: 500 });
          queues.sweep(5, 'done', 'invented');
          const s = store.forecastSettings().get();
          store
            .forecastSettings()
            .save({ ...s, queues: 1, runs: (s.runs ?? []).filter((r, i) => i === 0 || r.start !== 'now') });
        },
      });
      try {
        await browser(async (b) => {
          const { page, evaluate, until, errors } = b;
          await fixture.open(b);
          const river = `document.querySelector('[data-testid="wg-river"]')`;
          const clean = (/** @type {string} */ el) => `(${el}).textContent.replace(/[\\s\\u00a0]+/g, ' ').trim()`;
          const heads = `[...${river}.querySelectorAll('.bx-rv-head')].map((e) => ${clean('e')})`;
          await until(`${heads}.some((h) => h.includes(${JSON.stringify(words.landing.slice(5))}))`, 15000);
          const said = /** @type {string[]} */ (await evaluate(heads));
          for (const [i, w] of [words.stopped, words.landing, words.paused, words.closed].entries())
            assert.ok(said[i + 1]?.startsWith(w.slice(0, 4)) && said[i + 1]?.includes(w.slice(5)), `${w}: ${said}`);
          // Nothing starts there, so the bands of the stopped and the paused one name no next step and no time.
          const bands = /** @type {Record<string, string>} */ (await evaluate(BANDS));
          for (const band of ['q2-b1', 'q4-b1']) {
            assert.ok(bands[band], Object.keys(bands).join());
            assert.doesNotMatch(bands[band], /\d{2}:\d{2}/, `${band} starts nothing`);
          }
          // The later queue is Q-06 on its head and in the plan's Run block.
          assert.equal(said.length, 6);
          assert.match(said[5] ?? '', /^Q-06/);
          const run = await evaluate(clean(`${river}.querySelector('nerv-run-block')`));
          assert.match(run, /Q-06/);
          assert.doesNotMatch(run, /Q-0[2-5]/);
          // The closed batch's own band stands on its lane.
          await until(`!!${river}.querySelector('bx-batch-band[data-batch-id="q5-p1"]')`, 10000);

          const items = `[...document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]')].map((i) => i.textContent.trim())`;
          const more = (/** @type {number} */ i) => `${river}.querySelectorAll('.bx-rv-head .bx-rv-more')[${i}]`;
          await evaluate(`${more(3)}.click()`);
          await until(`${items}.length > 0`, 5000);
          assert.deepEqual(await evaluate(items), words.menu);
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Escape',
            code: 'Escape',
            windowsVirtualKeyCode: 27,
          });
          await until(`${items}.length === 0`, 5000);
          await evaluate(`${more(1)}.click()`);
          await until(`${items}.length > 0`, 5000);
          assert.deepEqual(await evaluate(items), words.stoppedMenu);
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Escape',
            code: 'Escape',
            windowsVirtualKeyCode: 27,
          });
          await until(`${items}.length === 0`, 5000);
          await evaluate(AXE_SOURCE);
          const axe = axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' });
          assert.deepEqual(await evaluate(axe), NO_FINDINGS);

          // On a phone a queue with no batch drawn is said in the line above the River.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          const line = `${river}.querySelector('[data-testid="rv-phone-states"]')`;
          await until(`!!${line} && ${clean(line)} === ${JSON.stringify(words.closed.replace(' ', ': '))}`, 10000);
          assert.deepEqual(await evaluate(axe), NO_FINDINGS, 'axe at 390 px');
          // B-612-T02: Remove takes what a queue above the number still holds off the River, its lane with it.
          await page('Emulation.clearDeviceMetricsOverride');
          await until(`${heads}.some((h) => h.startsWith('Q-02'))`, 5000);
          await evaluate(`${more(1)}.click()`);
          await until(`${items}.length > 0`, 5000);
          await evaluate(
            `[...document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]')].find((i) => i.textContent.trim() === ${JSON.stringify(words.menu[3])}).click()`,
          );
          await until(
            `!${heads}.some((h) => h.startsWith('Q-02')) && ${heads}.some((h) => h.startsWith('Q-04'))`,
            5000,
          );
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        fixture.close();
      }
    },
  );
}

// B-612, third review of #2645: Side by side, the plan as it is goes by the saved number: a stopped or paused queue just
// above it names no next step and no time there either, on its band, its cards, a phone, in the pool, the search and the
// panel, and nothing is compared with a start it never had.
const SPLIT = /** @type {const} */ ({
  en: { waits: 'no day: waits on ', about: /batch(es)?, about /, over: 'over the number you set', next: / next/ },
  it: {
    waits: 'senza giorno: aspetta ',
    about: /, verso /,
    over: 'oltre il numero che hai scelto',
    next: / poi| il prossimo/,
  },
});
for (const language of /** @type {const} */ (['en', 'it']))
  for (const { name, number, controls, step } of /** @type {const} */ ([
    { name: 'two above it', number: 2, controls: { 3: 'stopped', 4: 'paused' }, step: 31 },
    { name: 'a paused one whose job runs', number: 1, controls: { 2: 'paused' }, step: 11 },
  ]))
    test(
      `Side by side promises no start above the saved number: ${name} (${language})`,
      { timeout: 180000 },
      async () => {
        const words = SPLIT[language];
        const queues = Object.keys(controls).map(Number);
        const id = (/** @type {number} */ n) => `alpha:F-001-T${n}`;
        const fixture = await riverMock({
          language,
          clock: CLOCK,
          later: false,
          batches:
            number === 2
              ? [
                  [id(31), id(32)],
                  [id(41), id(42)],
                ]
              : [],
          dependsOn: { 'alpha:F-001-T100': [id(step)] },
          setup: (store) => {
            for (const [queue, control] of Object.entries(controls)) store.queues().setControl(Number(queue), control);
            const s = store.forecastSettings().get();
            store.forecastSettings().save({ ...s, queues: number, runs: (s.runs ?? []).slice(0, number) });
          },
        });
        try {
          await browser(async (b) => {
            const { page, evaluate, until, errors } = b;
            await page('Emulation.setDeviceMetricsOverride', {
              width: 1440,
              height: 1000,
              deviceScaleFactor: 1,
              mobile: false,
            });
            await fixture.open(b);
            await stackAll(b);
            const view = `document.querySelector('[data-testid="wg-river"]')`;
            await evaluate(`${view}.querySelector('[data-testid="rv-what-if"]').click()`);
            const split = `${view}.querySelector('[data-whatif-action="split"]')`;
            await until(`!!${split}`, 10000);
            await evaluate(`${split}.click()`);
            const plan = `${view}.querySelector('.bx-rv-side[data-side="plan"]')`;
            const band = (/** @type {number} */ q) =>
              `${plan}.querySelector('bx-batch-band[data-batch-id="q${q}-b1"]')`;
            const text = (/** @type {number} */ q) =>
              `[${band(q)}.textContent, ...[...${band(q)}.querySelectorAll('[aria-label], [title]')].map((x) => (x.getAttribute('aria-label') ?? '') + ' ' + (x.getAttribute('title') ?? ''))].join(' | ').replace(/\\s+/g, ' ')`;
            for (const q of queues) {
              await until(`!!${band(q)}`, 10000);
              const said = /** @type {string} */ (await evaluate(text(q)));
              assert.doesNotMatch(said, /~|\d{2}:\d{2}/, `Q-0${q} on the plan's side: ${said}`);
              assert.doesNotMatch(said, words.next, `Q-0${q} on the plan's side`);
            }
            // A queue within the number still says its times there.
            assert.match(await evaluate(text(1)), /~\d{2}:\d{2}/);
            assert.ok(
              (await evaluate(`${plan}.textContent.replace(/[\\s\\u00a0]+/g, ' ')`)).includes(
                `${words.waits}Q-0${queues[0]}`,
              ),
              'what waits on it has no day',
            );
            // No change label on its band, on either side.
            assert.deepEqual(
              await evaluate(`[...${view}.querySelectorAll(${JSON.stringify(queues.map((q) => `bx-batch-band[data-batch-id="q${q}-b1"]`).join())})]
              .flatMap((x) => [...x.parentElement.querySelectorAll('.bx-rv-change')].map((c) => c.textContent.trim()))`),
              [],
            );
            // The search and the panel read the plan as it is.
            await evaluate(
              `(() => { const i = document.querySelector('[data-testid="rv-search"]'); i.value = 'F-001-T${step}'; i.form.requestSubmit(); })()`,
            );
            const found = `document.querySelector('[data-testid="rv-found"]').textContent`;
            await until(`${found}.includes('F-001-T${step}')`, 5000);
            assert.doesNotMatch(await evaluate(found), words.about);
            const panel = `document.querySelector('[data-testid="rv-panel"]').textContent.replace(/\\s+/g, ' ')`;
            await until(`${panel}.includes('Q-0${queues[0]}')`, 5000);
            assert.doesNotMatch(await evaluate(panel), words.next);
            await evaluate(AXE_SOURCE);
            const axe = axeRun('[data-testid="wg-river"] bx-river', { 'bx-river': 'textContrast(nerv-river)' });
            assert.deepEqual(await evaluate(axe), NO_FINDINGS);

            await page('Emulation.setDeviceMetricsOverride', {
              width: 390,
              height: 844,
              deviceScaleFactor: 1,
              mobile: true,
            });
            for (const q of queues) {
              const tab = `[...${plan}.querySelectorAll('[role="tab"]')].find((e) => e.textContent.trim() === 'Q-0${q}')`;
              await until(`!!${tab}`, 10000);
              await evaluate(`${tab}.click()`);
              await until(`!!${band(q)} && ${text(q)}.includes(${JSON.stringify(words.over)})`, 10000);
              assert.doesNotMatch(await evaluate(text(q)), /~|\d{2}:\d{2}/, `Q-0${q} on a phone`);
            }
            assert.deepEqual(errors, [], 'no page errors');
          });
        } finally {
          fixture.close();
        }
      },
    );

// B-441-T06: the health is the line under the queue's head (🧱 Bricks status), the runner alone on the first line. What
// waits on the owner says so ("needs you since"), with its own mark; a PR limit says stuck. The reason and what NERV does
// are one press away. On a phone the same line stands under the tabs, and the tab carries the mark.
for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    { owner: 'needs you since', stuck: 'stuck since', wait: 'waits for a decision', action: 'waits for your step' },
  ],
  [
    'it',
    { owner: 'aspetta te dal', stuck: 'ferma dalle', wait: 'aspetta una decisione', action: 'aspetta il tuo passo' },
  ],
])) {
  test(
    `a queue that waits on the owner says needs you, a limit says stuck (${language})`,
    { timeout: 180000 },
    async () => {
      const minutes = (/** @type {number} */ n) => new Date(Date.now() - n * 60_000).toISOString();
      const health = (/** @type {number} */ queue, /** @type {string} */ cause, /** @type {string} */ since) => ({
        queue,
        state: 'idle',
        batch: 1,
        wait: words.wait,
        causes: [cause],
        since,
        action: words.action,
        noEnd: null,
      });
      // Q-01 since two days ago: the day alone; Q-02 since 25 minutes ago.
      const fixture = await riverMock({
        language,
        clock: CLOCK,
        setup: (store) =>
          Object.assign(store, {
            queueHealth: () => [health(1, 'owner', minutes(2 * 24 * 60)), health(2, 'pr-limit', minutes(25))],
          }),
      });
      const river = `document.querySelector('[data-testid="wg-river"] bx-river')`;
      const flat = (/** @type {string} */ el) => `(${el}?.textContent ?? '').replace(/\\s+/g, ' ').trim()`;
      const axe = axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' });
      try {
        await browser(async (b) => {
          const { page, evaluate, until, errors } = b;
          await fixture.open(b);
          await evaluate(AXE_SOURCE);
          const line = (/** @type {number} */ i) => `${river}.querySelectorAll('.bx-rv-status')[${i}]`;
          await until(`${river}?.querySelectorAll('.bx-rv-head .bx-rv-status').length === 2`, 15000);
          const said = async (/** @type {number} */ i) => [
            await evaluate(`${line(i)}.dataset.tone`),
            await evaluate(flat(line(i))),
          ];
          const [ownerTone, owner] = await said(0);
          assert.equal(ownerTone, 'owner');
          assert.match(owner, new RegExp(`^${words.owner} \\d+ \\p{L}+$`, 'u'));
          const [stuckTone, stuck] = await said(1);
          assert.equal(stuckTone, 'stuck');
          assert.match(stuck, new RegExp(`^${words.stuck} \\d\\d:\\d\\d$`));
          assert.deepEqual(
            await evaluate(
              `[...${river}.querySelectorAll('.bx-rv-head')].slice(0, 2).map((h) => h.querySelector('.bx-rv-head-meta').textContent.trim())`,
            ),
            ['claude', 'antigravity'],
            'the runner alone beside the name',
          );
          assert.deepEqual(
            await evaluate(
              `[...${river}.querySelectorAll('.bx-rv-status > span')].filter((s) => s.scrollWidth > s.clientWidth + 1).map((s) => s.textContent)`,
            ),
            [],
            'no status is cut',
          );
          await evaluate(`${line(0)}.click()`);
          const pop = `[...${river}.querySelectorAll('.bx-rv-status-pop')].find((p) => p.checkVisibility())`;
          await until(`${flat(pop)}.includes(${JSON.stringify(`${words.wait} · ${words.action}`)})`, 5000);
          assert.deepEqual(await evaluate(axe), NO_FINDINGS);
          await evaluate(`${line(0)}.click()`);
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await until(`!${river}.querySelector('.bx-rv-cols .bx-rv-head') && !!${line(0)}`, 10000);
          assert.deepEqual(await said(0), ['owner', owner], 'the same line on a phone');
          const tab = `[...${river}.querySelectorAll('[role="tab"]')].find((t) => /Q-01/.test(t.textContent))`;
          assert.ok(await evaluate(`!!${tab}.querySelector('bx-icon, svg')`), 'the tab carries the mark');
          assert.deepEqual(await evaluate(axe), NO_FINDINGS, 'axe at 390 px');
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        fixture.close();
      }
    },
  );
}
