// @ts-check
// F-174-T05: an agent's window on the Coding page, in Chrome (run `npm run build` first) with a stand-in terminal host:
// working or waiting for you, the title the agent sets, and its provider's use; none of it on a plain shell. Invented
// text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    working: 'working',
    waiting: 'waiting for you',
    quiet: 'quiet',
    long: 'quiet for 2 min',
    limit: 'limit reached, resets ',
    open: 'open',
    closed: 'closed',
  },
  it: {
    working: 'al lavoro',
    waiting: 'aspetta te',
    quiet: 'in silenzio',
    long: 'in silenzio da 2 min',
    limit: 'limite raggiunto, si azzera ',
    open: 'aperto',
    closed: 'chiuso',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`an agent's window says its state, its line and its use (${language})`, { timeout: 120000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-status-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-status-home-'));
    const usage = mkdtempSync(join(tmpdir(), 'nerv-status-usage-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    mkdirSync(join(usage, 'allowances'));
    const at = (/** @type {number} */ minutes) => new Date(Date.now() + minutes * 60000).toISOString();
    const window = (
      /** @type {string} */ bucket,
      /** @type {number} */ usedPercent,
      /** @type {number} */ minutes,
    ) => ({
      bucket,
      usedPercent,
      windowMinutes: minutes,
      resetsAt: at(minutes / 2),
    });
    const report = (/** @type {number} */ session) =>
      writeFileSync(
        join(usage, 'allowances', 'a'.repeat(64) + '.json'),
        JSON.stringify({
          version: 1,
          provider: 'claude',
          observedAt: at(-5),
          buckets: [window('seven_day', 27, 10080), window('five_hour', session, 300)],
        }),
      );
    report(42);
    const before = process.env.NERV_WORK_USAGE_STORE;
    process.env.NERV_WORK_USAGE_STORE = usage;
    const store = new Store(':memory:', undefined, { home });
    /** @type {string[]} */
    const ids = [];
    /** @type {(e: import('../src/terminals.ts').HostEvent) => void} */
    let say = () => {};
    // The base's clock starts two minutes back, so a silence is as old as that at once.
    let ago = 130_000;
    const terminals = new Terminals({
      clock: () => Date.now() - ago,
      env: { SHELL: '/bin/zsh', HOME: home, PATH: '/usr/bin:/bin' },
      folders: () => [{ id: 'home', label: '~', path: home }],
      record: { open: async () => 'sortie', close: async () => {} },
      guard: (command) => command,
      hasProgram: () => true,
      commands: { used: async () => [], use: async () => {} },
      startHost: (hear) => {
        say = hear;
        return {
          send: (m) => {
            if (m.type === 'open') {
              ids.push(m.id);
              queueMicrotask(() => {
                hear({ type: 'opened', id: m.id });
                hear({ type: 'data', id: m.id, data: Buffer.from('\x1b[?2004hready> ') });
              });
            } else if (m.type === 'input') hear({ type: 'data', id: m.id, data: Buffer.from(m.data) });
          },
          stop: async () => hear({ type: 'gone' }),
        };
      },
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', terminals });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words = WORDS[language];
    /** @type {NodeJS.Timeout | undefined} */
    let spinner;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        const button = (/** @type {string} */ s) => `document.querySelector('nerv-terminals-panel ${s} button')`;
        await until(`${button('[data-agent="claude"]')} && !${button('[data-agent="claude"]')}.disabled`, 30000);
        await evaluate(`${button('[data-testid="tm-open"]')}.click()`);
        const badges = `[...document.querySelectorAll('[data-testid="tm-badge"]')].map((b) => b.textContent.trim()).join()`;
        await until(`${badges} === ${JSON.stringify(words.open)}`, 20000);
        assert.equal(await evaluate(`document.querySelectorAll('.says').length`), 0, 'a plain shell says none of it');

        await evaluate(`${button('[data-agent="claude"]')}.click()`);
        await until(`document.querySelectorAll('.bx-wl-window').length === 2`, 20000);
        await until(`${badges} === ${JSON.stringify([words.open, words.long].join())}`, 20000);
        // An agent at work: its spinner writes all the time, and the title names the task.
        const work = 'Sort the reminders by due day, with their tests, and say in the README how the order is made';
        let turn = 0;
        spinner = setInterval(() => {
          const glyph = '\u2802\u2810'[turn++ % 2];
          say({ type: 'data', id: ids[1], data: Buffer.from(`\x1b]0;${glyph} ${work}\x07\r${glyph} Thinking`) });
        }, 200);
        await until(`${badges} === ${JSON.stringify([words.open, words.working].join())}`, 20000);
        const line = `(document.querySelector('[data-testid="tm-line"]')?.textContent ?? '').trim()`;
        await until(`${line} === ${JSON.stringify(work)}`, 10000);
        const meter = `document.querySelector('[data-testid="tm-usage"]')`;
        const use = `(document.querySelector('.says .use')?.textContent ?? '').trim()`;
        await until(`${use} === '5 h: 42%'`, 10000); // The shortest window that holds.
        assert.deepEqual(
          await evaluate(`['aria-label', 'aria-valuetext', 'aria-valuenow'].map((a) => ${meter}.getAttribute(a))`),
          ['5 h', '5 h: 42%', '42'],
        );
        const asked = `performance.getEntriesByType('resource').filter((e) => e.name.endsWith('/api/usage')).length`;
        assert.ok(
          await evaluate(`${asked} <= 1 + Math.floor(performance.now() / 60000)`),
          'only the header asks for the use',
        );
        clearInterval(spinner);
        // Silence says nothing about why.
        await until(`${badges} === ${JSON.stringify([words.open, words.long].join())}`, 20000);
        assert.equal(await evaluate(line), work, 'the line stays');
        ago = 0;
        say({ type: 'data', id: ids[1], data: Buffer.from('.') });
        await until(`${badges} === ${JSON.stringify([words.open, words.working].join())}`, 20000);
        await until(`${badges} === ${JSON.stringify([words.open, words.quiet].join())}`, 20000);
        say({ type: 'data', id: ids[1], data: Buffer.from('\r\nMay I run the tests?\x07') });
        await until(`${badges} === ${JSON.stringify([words.open, words.waiting].join())}`, 20000);
        assert.equal(await evaluate(line), work);

        await evaluate(AXE_SOURCE);
        const measured = { '.says': 'measured below', '.bx-wl-title': 'measured below' };
        const badge = { '.bx-wl-state': 'measured below', '[data-testid="tm-badge"]': 'measured below' };
        for (const part of ['.says', '[data-testid="tm-badge"]'])
          assert.deepEqual(
            await evaluate(axeRun(`.bx-wl-window:last-of-type ${part}`, { ...measured, ...badge })),
            { violations: [], undecided: [] },
            `axe ${part}`,
          );
        assert.deepEqual(await evaluate(textContrast('nerv-terminals-panel :is(.says, .bx-wl-bar, bx-badge)')), []);
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const tabs = `document.querySelectorAll('nerv-terminals-panel [role="tab"]')`;
        await until(`${tabs}.length === 2`, 10000);
        await evaluate(`${tabs}[1].click()`);
        await until(`[...document.querySelectorAll('.says')].some((x) => x.checkVisibility())`, 10000);
        assert.ok(
          await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
          'no sideways scroll at 390 px',
        );
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });
        report(100);
        await page('Page.reload');
        await until(`${use}.startsWith(${JSON.stringify(words.limit)})`, 30000);
        await until(`document.querySelector('.says').checkVisibility()`, 10000);
        assert.deepEqual(await evaluate(textContrast('nerv-terminals-panel .says')), [], 'the limit is readable');
        // The agent ends and the shell is back: a plain terminal again.
        say({ type: 'front', id: ids[1], name: 'claude' });
        say({ type: 'front', id: ids[1], name: 'zsh' });
        await until(`${badges} === ${JSON.stringify([words.open, words.open].join())}`, 10000);
        assert.equal(await evaluate(`document.querySelectorAll('.says').length`), 0, 'its line and use are gone');
        say({ type: 'exit', id: ids[1], code: 0 });
        await until(`${badges} === ${JSON.stringify([words.open, words.closed].join())}`, 10000);
        assert.equal(await evaluate(`document.querySelectorAll('.says').length`), 0, 'gone with the terminal');
        assert.deepEqual(errors, []);
      });
    } finally {
      clearInterval(spinner);
      if (before === undefined) delete process.env.NERV_WORK_USAGE_STORE;
      else process.env.NERV_WORK_USAGE_STORE = before;
      await terminals.stop();
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      for (const d of [root, home, usage]) rmSync(d, { recursive: true, force: true });
    }
  });
}
