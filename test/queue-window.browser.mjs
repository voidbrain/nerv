// @ts-check
// F-268-T08: the queues held at 90% of a subscription's window are one line in the River, with one Go on anyway per
// queue; a press moves only that queue, until the window renews, and can be taken back; a press the service refuses is
// said. In Chrome (run `npm run build` first), 1440 and 390 px, Italian and English. Invented data. With
// NERV_SHOTS=<folder> it keeps a picture of each state, to look at.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

for (const [language, words, month] of /** @type {const} */ ([
  [
    'en',
    {
      held: /93% of Claude’s 5-hour limit is used \(read at \d\d:\d\d\)\. Q-01 and Q-02 go on at \d\d:\d\d( on \d+ \w+( \d{4})?)?\./,
      heldOne: /93% of Claude’s 5-hour limit is used \(read at \d\d:\d\d\)\. Q-02 goes on at /,
      press: ['Q-01: go on anyway', 'Q-02: go on anyway'],
      on: 'Q-01 goes on past 90% of Claude’s 5-hour limit until ',
      back: 'Q-01: stop at 90% again',
      cost: 'Past 100% this can cost money, if paid extra use is on in your Claude account: NERV cannot see that.',
      refused: 'Q-02: nothing holds it at 90% now, so nothing changed.',
    },
  ],
  [
    'it',
    {
      held: /È usato il 93% del limite di 5 ore di Claude \(letto alle \d\d:\d\d\)\. Q-01 e Q-02 ripartono alle \d\d:\d\d( del \d+ \w+( \d{4})?)?\./,
      heldOne: /È usato il 93% del limite di 5 ore di Claude \(letto alle \d\d:\d\d\)\. Q-02 riparte alle /,
      press: ['Q-01: vai avanti lo stesso', 'Q-02: vai avanti lo stesso'],
      on: 'Q-01 va avanti oltre il 90% del limite di 5 ore di Claude fino alle ',
      back: 'Q-01: fermati di nuovo al 90%',
      cost: 'Oltre il 100% può costare denaro, se nel tuo account Claude è attivo l’uso extra a pagamento: NERV non può vederlo.',
      refused: 'Q-02: ora niente la ferma al 90%, quindi non è cambiato niente.',
    },
  ],
  // B-439-T10: a Codex account whose only window is 30 days.
  [
    'en',
    {
      held: /93% of Codex’s 30-day limit is used \(read at \d\d:\d\d\)\. Q-01 and Q-02 go on at \d\d:\d\d on \d+ \w+( \d{4})?\./,
      heldOne: /93% of Codex’s 30-day limit is used \(read at \d\d:\d\d\)\. Q-02 goes on at /,
      press: ['Q-01: go on anyway', 'Q-02: go on anyway'],
      on: 'Q-01 goes on past 90% of Codex’s 30-day limit until ',
      back: 'Q-01: stop at 90% again',
      cost: 'Past 100% this can cost money, if paid extra use is on in your Codex account: NERV cannot see that.',
      refused: 'Q-02: nothing holds it at 90% now, so nothing changed.',
    },
    true,
  ],
])) {
  const provider = month ? 'codex' : 'claude';
  test(
    `the River names the queues held at 90%, and Go on anyway moves one of them (${language}${month ? ', 30 days' : ''})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-queue-window-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-queue-window-home-'));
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
            title: 'Invented step',
            state: 'available',
            areas: ['core'],
            area: 'core',
            placement: 1,
            remainingHours: 2,
            dependsOn: [],
            category: 'code',
          },
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      store.forecastSettings().save({ queues: 2 });
      const usage = join(home, 'usage');
      mkdirSync(join(usage, 'allowances'), { recursive: true });
      const kept = process.env.NERV_WORK_USAGE_STORE;
      process.env.NERV_WORK_USAGE_STORE = usage;
      const read = new Date().toISOString();
      const ends = new Date(Date.now() + (month ? 360 : 3) * 3_600_000).toISOString();
      const use = (/** @type {number} */ usedPercent) =>
        writeFileSync(
          join(usage, 'allowances', 'a'.repeat(64) + '.json'),
          JSON.stringify({
            version: 1,
            provider,
            observedAt: read,
            buckets: [
              month
                ? { bucket: 'default:primary', usedPercent, windowMinutes: 43_200, resetsAt: ends }
                : { bucket: 'five_hour', usedPercent, windowMinutes: 300, resetsAt: ends },
            ],
          }),
        );
      use(93);
      // The 30 days are long: the button itself says until which day the queue goes on.
      // The River writes days in the browser's own time zone, which is this test's too.
      const local = (/** @type {Intl.DateTimeFormatOptions} */ parts, at = new Date()) =>
        new Intl.DateTimeFormat('en-GB', parts).format(at);
      // In December the day is in the next year, and says so.
      const year = local({ year: 'numeric' }, new Date(ends)) !== local({ year: 'numeric' });
      const day = local({ day: 'numeric', month: 'short', ...(year && { year: 'numeric' }) }, new Date(ends));
      const presses = words.press.map((name) => (month ? `${name} until ${day}` : name));
      const goes = (/** @type {number} */ q) =>
        store.queues().grants.goesOn(q, provider, { percent: 93, until: ends, read }, new Date());
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        queueControls: () => [],
        queueHealth: () =>
          [1, 2].map((queue) => ({
            queue,
            state: 'waiting',
            batch: null,
            wait: null,
            causes: goes(queue) ? [] : ['window'],
            noEnd: null,
            since: null,
            action: null,
            ...(goes(queue)
              ? { goesOn: [{ provider, until: ends, ...(month ? { month } : {}) }] }
              : { window: { provider, percent: 93, until: ends, read, ...(month ? { month } : {}) } }),
          })),
      });
      const token = 'n'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
      const text = (/** @type {string} */ id) => `(${q(id)}?.textContent ?? '').replace(/\\s+/g, ' ')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('wg-view-river')}?.querySelector('button')`, 30000);
          await evaluate(`${q('wg-view-river')}.querySelector('button').click()`);
          await evaluate(AXE_SOURCE);
          const buttons = `[...document.querySelectorAll('[data-testid="rv-window"] button')].map((b) => b.textContent.trim())`;
          const press = (/** @type {string} */ name) =>
            evaluate(
              `[...document.querySelectorAll('[data-testid="rv-window"] button')].find((b) => b.textContent.trim() === ${JSON.stringify(name)}).click()`,
            );
          const drawn = async (/** @type {string} */ state) => {
            // Going on can also run past 100%: what that may cost is read before the press, and while a queue goes on.
            assert.equal((await evaluate(text('rv-window'))).split(words.cost).length, 2, `the cost, once, ${state}`);
            for (const width of [1440, 390]) {
              await page('Emulation.setDeviceMetricsOverride', {
                width,
                height: 900,
                deviceScaleFactor: 1,
                mobile: width < 600,
              });
              assert.deepEqual(
                await evaluate(axeRun('[data-testid="rv-window"]')),
                { violations: [], undecided: [] },
                `axe, ${state}, at ${width}`,
              );
              assert.ok(
                await evaluate(
                  `[...document.querySelectorAll('[data-testid="rv-window"], [data-testid="rv-window"] button')].every((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })`,
                ),
                `inside the screen, ${state}, at ${width}`,
              );
              const gap = await evaluate(`(() => {
              const [a, b] = [...document.querySelectorAll('[data-testid="rv-window"] button')].map((e) => e.getBoundingClientRect());
              return Math.max(b.left - a.right, b.top - a.bottom);
            })()`);
              assert.ok(gap >= 8, `a gap between the buttons, ${state}, at ${width}: ${gap}`);
              if (process.env.NERV_SHOTS) {
                const { data } = await page('Page.captureScreenshot', { format: 'png' });
                writeFileSync(
                  join(process.env.NERV_SHOTS, `window-${state}-${language}${month ? '-month' : ''}-${width}.png`),
                  Buffer.from(data, 'base64'),
                );
              }
            }
          };
          await until(`${words.held}.test(${text('rv-window')})`, 15000);
          assert.deepEqual(await evaluate(buttons), presses);
          await drawn('held');
          await press(presses[0]);
          await until(`${text('rv-window')}.includes(${JSON.stringify(words.on)})`, 15000);
          assert.match(await evaluate(text('rv-window')), words.heldOne, 'the other queue still waits');
          assert.equal(await evaluate(`document.querySelectorAll('[data-testid="rv-window"]').length`), 1);
          assert.deepEqual([goes(1), goes(2)], [true, false]);
          assert.deepEqual(await evaluate(buttons), [presses[1], words.back]);
          await drawn('goes-on');
          await press(words.back);
          await until(`${words.held}.test(${text('rv-window')})`, 15000);
          assert.deepEqual([goes(1), goes(2)], [false, false]);
          // The window renewed since the page read it: the press changes nothing, and the page says why.
          use(10);
          await press(presses[1]);
          await until(`${text('rv-window-refused')}.includes(${JSON.stringify(words.refused)})`, 10000);
          assert.deepEqual([goes(1), goes(2)], [false, false]);
          assert.deepEqual(store.ledger.pendingApprovals(), []);
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        if (kept === undefined) delete process.env.NERV_WORK_USAGE_STORE;
        else process.env.NERV_WORK_USAGE_STORE = kept;
        rmSync(root, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}
