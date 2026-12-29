// @ts-check
// F-174-T07: the agents strip on the header of every page opens one panel: a row per queue and night run with its
// runner and model, step, state, time on the step, the agent's last words and its provider's use, with the buttons of
// F-221-T03; a stuck queue shows its fix and marks the strip; agents outside the queues are listed without buttons. In
// Chrome (run `npm run build` first): English and Italian, keyboard, 1440 and 390 px, axe clean in dark, light and
// Eva. A queue in each state, neutral invented data, no real agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { queueButtons, shot } from './fixtures/queue-buttons.mjs';

const FIX = 'free some space on the disk';
const WORDS = {
  en: {
    states: ['working', 'waiting', 'paused', 'stuck since', 'idle', 'state not known', 'state not known'],
    time: 'for 1h 12m',
    use: 'Claude: 5-hour session 40% used, week 27% used',
    noUse: 'Codex: use not known',
    unread: 'agent not known',
    stuck: '1 queue stuck',
    none: 'Agents',
    outside: 'not in a queue',
    paused: 'paused',
  },
  it: {
    states: ['al lavoro', 'in attesa', 'in pausa', 'ferma dalle', 'senza lavoro', 'stato non noto', 'stato non noto'],
    time: 'da 1h 12m',
    use: 'Claude: sessione di 5 ore 40% usato, settimana 27% usato',
    noUse: 'Codex: uso non noto',
    unread: 'agente non noto',
    stuck: '1 coda ferma',
    none: 'Agenti',
    outside: 'fuori dalle code',
    paused: 'in pausa',
  },
};
const CLEAN = { violations: [], undecided: [] };
const LOOKS = [
  { theme: 'simple', mode: 'dark', accent: 'orange' },
  { theme: 'simple', mode: 'light', accent: 'orange' },
  { theme: 'eva', mode: 'dark', accent: 'orange' },
];

for (const language of /** @type {const} */ (['en', 'it']))
  test(`the header's agents strip opens every queue and agent (${language})`, { timeout: 150000 }, async () => {
    const w = WORDS[language];
    const ago = (minutes) => new Date(Date.now() - minutes * 60_000 - 5_000).toISOString();
    const usageStore = mkdtempSync(join(tmpdir(), 'nerv-apanel-usage-'));
    mkdirSync(join(usageStore, 'allowances'));
    const bucket = (name, usedPercent, windowMinutes) => ({
      bucket: name,
      usedPercent,
      windowMinutes,
      resetsAt: ago(-120),
    });
    writeFileSync(
      join(usageStore, 'allowances', 'a'.repeat(64) + '.json'),
      JSON.stringify({
        version: 1,
        source: 'test',
        eventId: 'e1',
        provider: 'claude',
        observedAt: ago(5),
        buckets: [bucket('five_hour', 40, 300), bucket('seven_day', 27, 10080)],
      }),
    );
    const job = (jobId, over = {}) => ({
      jobId,
      worktreeJob: jobId,
      repoId: 'alpha',
      agent: 'claude',
      model: 'opus',
      stepId: 'F-001-T01',
      started: ago(72),
      state: 'running',
      ...over,
    });
    let jobs = [job('job-1'), job('own-1', { agent: 'codex', model: null, stepId: 'F-001-T06', started: ago(3) })];
    const base = { batch: 1, wait: null, causes: [], since: null, action: null, noEnd: null };
    const health = [
      { ...base, queue: 1, state: 'working', job: { step: 'alpha:F-001-T01', jobId: 'job-1', runner: 'claude' } },
      { ...base, queue: 2, state: 'waiting', wait: 'waits for alpha:F-001-T09', causes: ['prerequisite'] },
      { ...base, queue: 3, state: 'waiting' },
      { ...base, queue: 4, state: 'idle', since: ago(40), wait: 'the disk is full', causes: ['disk'], action: FIX },
      { ...base, queue: 5, state: 'waiting', batch: null },
    ];
    const line = 'The tests pass, I open the pull request.';
    const server = await queueButtons({
      language,
      queues: 6,
      health,
      usageStore,
      more: {
        codingJobList: async () => jobs,
        codingJobActions: () => ({
          actions: [{ seq: 1, kind: 'message', title: line, start: ago(1), foldKey: 'message' }],
          cursor: 1,
          earlier: 0,
          more: false,
        }),
      },
    });
    server.store.queues().setControl(3, 'paused');
    const strip = `document.querySelector('nerv-page-header [data-testid="running-agents"] button, .eva-live [data-testid="running-agents"] button')`;
    const panel = `document.querySelector('[data-testid="agents-panel"] dialog')`;
    const row = (q) => `document.querySelector('[data-testid="agents-panel"] [data-queue-row="${q}"]')`;
    const text = (e) => `(${e}?.textContent ?? '').replace(/\\s+/g, ' ')`;
    const says = (e, words) => `${text(e)}.includes(${JSON.stringify(words)})`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const key = async (name, code) => {
          for (const type of ['keyDown', 'keyUp'])
            await page('Input.dispatchKeyEvent', {
              type,
              key: name,
              code: name,
              windowsVirtualKeyCode: code,
              ...(type === 'keyDown' && name === 'Enter' ? { text: '\r' } : {}),
            });
        };
        await page('Page.navigate', { url: await server.address('/coding') });
        await until(`${says(strip, w.stuck)}`, 30000);
        assert.ok(await evaluate(says(strip, 'F-001-T01')), 'the strip still names the running agents');

        await evaluate(`${strip}.focus()`);
        await key('Enter', 13);
        await until(`!!${panel}?.open && ${says(row(1), line)}`);
        await until(`document.activeElement?.tagName === 'H2'`);
        const queues = [1, 2, 3, 4, 5, 6, 8];
        for (const [i, q] of queues.entries())
          assert.ok(await evaluate(says(row(q), w.states[i])), `Q-0${q}: ${w.states[i]}`);
        for (const words of ['claude · opus', 'Alpha F-001-T01', w.time, line, w.use])
          assert.ok(await evaluate(says(row(1), words)), `Q-01 says ${words}: ${await evaluate(text(row(1)))}`);
        assert.ok(await evaluate(says(row(2), 'waits for alpha:F-001-T09')));
        assert.ok(await evaluate(says(row(4), `the disk is full · ${FIX}`)), 'why it is stuck and what helps');
        assert.ok(await evaluate(says(row(6), w.unread)), 'no health: its agent is not known');
        // An agent of no queue: listed, with no button; its provider has no reading.
        const other = `document.querySelector('[data-testid="agents-panel"] [data-agent="own-1"]')`;
        for (const words of ['Alpha F-001-T06', 'codex', w.outside, w.noUse])
          assert.ok(await evaluate(says(other, words)), words);
        assert.equal(await evaluate(`${other}.querySelectorAll('button').length`), 0);

        // The same buttons and the same state as on the Timeline.
        const hold = `${row(2)}.querySelector('[data-queue-button="hold"] button')`;
        await evaluate(`${hold}.focus()`);
        await key('Enter', 13);
        await until(
          says(row(2), w.paused) + ` && !!${row(2)}.querySelector('[data-queue-button="hold"] button:not(:disabled)')`,
        );
        for (let i = 0; i < 50 && !server.calls.length; i++) await new Promise((done) => setTimeout(done, 100));
        assert.deepEqual(server.calls, [[2, 'pause']]);

        // Escape closes it and the strip has the focus again; the link leads to the coding jobs.
        await key('Escape', 27);
        await until(`!${panel}?.open`);
        await until(`document.activeElement === ${strip}`);

        for (const [width, height] of [
          [1440, 1000],
          [390, 844],
        ])
          for (const look of LOOKS) {
            const at = `${look.theme} ${look.mode} ${width}`;
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height,
              deviceScaleFactor: 1,
              mobile: width < 500,
            });
            await evaluate(`localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(JSON.stringify(look))})`);
            await page('Page.navigate', { url: 'about:blank' });
            await page('Page.navigate', { url: await server.address(width < 500 ? '/workshop' : '/full') });
            await until(says(strip, w.stuck), 30000);
            await shot(page, `t07-strip-${language}-${look.theme}-${look.mode}-${width}`);
            await evaluate(AXE_SOURCE);
            assert.deepEqual(
              await evaluate(
                axeRun('[data-testid="running-agents"]', { '.dot': 'a decoration: the words beside it say it' }),
              ),
              CLEAN,
              `axe on the strip, ${at}`,
            );
            assert.deepEqual(
              await evaluate(textContrast('[data-testid="running-agents"] .stuck')),
              [],
              `the strip, ${at}`,
            );
            assert.ok(
              await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
              `no sideways scroll, ${at}`,
            );
            await evaluate(`${strip}.click()`);
            await until(`!!${panel}?.open && ${says(row(1), line)}`);
            assert.deepEqual(
              await evaluate(
                axeRun('[data-testid="agents-panel"]', { '.bx-list-row-detail': 'measured by textContrast below' }),
              ),
              CLEAN,
              `axe on the panel, ${at}`,
            );
            assert.deepEqual(await evaluate(textContrast('[data-testid="agents-panel"] .bx-list-row-detail')), [], at);
            await shot(page, `t07-${language}-${look.theme}-${look.mode}-${width}`);
          }

        // No agent runs: the strip stays as the way to the queues.
        jobs = [];
        health.splice(0, health.length, { ...base, queue: 1, state: 'waiting' });
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: await server.address('/coding') });
        await until(`${text(strip)}.trim() === ${JSON.stringify(w.none)}`, 30000);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await server.close();
      rmSync(usageStore, { recursive: true, force: true });
    }
  });
