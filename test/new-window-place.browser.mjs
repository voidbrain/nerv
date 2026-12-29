// @ts-check
// F-174-T100: on the Coding page a new window leaves the open ones as they are, in Chrome (run `npm run build` first).
// English and Italian. Invented folders only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';

const TOKEN = 'k'.repeat(32);
for (const language of /** @type {const} */ (['en', 'it']))
  test(`F-174-T100: a new window changes no open one (${language})`, { timeout: 90000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-place-web-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-place-home-')));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    const terminals = new Terminals({
      env: { SHELL: '/bin/sh', HOME: home, PATH: '/usr/bin:/bin' },
      folders: () => [{ id: 'home', label: '~', path: home }],
      record: { open: async () => 'sortie', close: async () => {} },
      guard: (command) => command,
      hasProgram: () => true,
      startHost: () => ({ send: () => {}, stop: async () => {} }),
    });
    const server = makeServer(store, TOKEN, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      terminals,
      files: () => ({ home, projects: [], denied: [] }),
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + TOKEN } })
        ).json();
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="tm-files"]')`, 30000);
        const boxes = () =>
          evaluate(`[...document.querySelectorAll('nerv-files-window')].map((e) => {
            const w = e;
            const r = w.getBoundingClientRect();
            return [r.left, r.top, r.width, r.height].map(Math.round);
          })`);
        let before = /** @type {number[][]} */ ([]);
        for (let n = 1; n <= 4; n++) {
          await evaluate(`document.querySelector('[data-testid="tm-files"]').click()`);
          await until(`document.querySelectorAll('nerv-files-window').length === ${n}`, 10000);
          // The newest one is on top: the middle of it is its own.
          assert.ok(
            await evaluate(`(() => {
              const mark = document.activeElement?.closest('nerv-files-window') ?? [...document.querySelectorAll('nerv-files-window')].at(-1);
              const r = mark.getBoundingClientRect();
              return mark.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
            })()`),
            `window ${n} is behind another`,
          );
          await new Promise((done) => setTimeout(done, 300));
          const now = await boxes();
          for (const box of before)
            assert.ok(
              now.some((/** @type {number[]} */ b) => b.every((v, i) => Math.abs(v - (box[i] ?? 0)) <= 1)),
              `window ${n} moved or resized ${JSON.stringify(box)}: ${JSON.stringify(now)}`,
            );
          before = now;
        }
        assert.deepEqual(errors, []);
      });
    } finally {
      await terminals.stop?.();
      server.close();
      store.close?.();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
