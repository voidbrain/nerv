// @ts-check
// F-174-T43: two agents' windows on the Coding page in Chrome (run `npm run build` first), with a stand-in terminal host
// and the real helper: Connect, the visible connection with its count and End, and an agent's wish. Invented text only.
// `SHOTS=<folder>` keeps pictures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { ownerSession } from './fixtures/owner-session.ts';

const WORDS = {
  en: {
    link: /^Connected with (Codex|Claude Code) · relay, by you at \d\d:\d\d$/,
    none: '0 of 10 messages',
    two: '2 of 10 messages',
    stop: 'They stopped at 10 messages.',
    wish: 'asks to be connected',
  },
  it: {
    link: /^Collegato con (Codex|Claude Code) · relay, da te alle \d\d:\d\d$/,
    none: '0 di 10 messaggi',
    two: '2 di 10 messaggi',
    stop: 'Si sono fermati a 10 messaggi.',
    wish: 'chiede di essere collegato',
  },
};

for (const language of /** @type {const} */ (['en', 'it']))
  test(
    `the owner connects two agents and ends it (${language})`,
    { timeout: 120000, skip: process.platform === 'win32' },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-talk-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-talk-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const store = new Store(':memory:', undefined, { home });
      /** @type {Record<string, string>[]} */
      const envs = [];
      const terminals = new Terminals({
        env: { SHELL: '/bin/sh', HOME: home, PATH: '/usr/bin:/bin' },
        folders: () => [{ id: 'relay', label: 'relay', path: home, repo: home }],
        record: { open: async () => 'sortie', close: async () => {} },
        talk: async () => {},
        guard: (command) => command,
        codex: (_worktree, _repo, command = []) => command,
        hasProgram: () => true,
        commands: { used: async () => [], use: async () => {} },
        startHost: (hear) => ({
          send: (m) => {
            if (m.type !== 'open') return;
            envs.push(m.env);
            queueMicrotask(() => {
              hear({ type: 'opened', id: m.id });
              hear({ type: 'data', id: m.id, data: Buffer.from('\x1b[?2004h\x1b]0;Reading the relay\x07ready> ') });
            });
          },
          stop: async () => hear({ type: 'gone' }),
        }),
      });
      /** The helper as the agent of window `i` runs it. */
      const say = (/** @type {number} */ i, /** @type {string[]} */ ...args) =>
        new Promise((done) =>
          execFile(envs[i]?.NERV_TALK ?? '', args, { env: envs[i] }, (_e, out, err) => done(out + err)),
        );
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', terminals });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const session = await ownerSession(origin, token);
      for (const agent of ['claude', 'codex'])
        await fetch(origin + '/api/terminals', {
          method: 'POST',
          headers: { 'authorization': `Bearer ${session}`, 'content-type': 'application/json' },
          body: JSON.stringify({ folder: 'relay', agent }),
        });
      const words = WORDS[language];
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
          const all = (/** @type {string} */ id) =>
            `[...document.querySelectorAll('nerv-agents-talk [data-testid="${id}"]')]`;
          const press = (/** @type {string} */ id, i = 0) =>
            evaluate(`(${all(id)}[${i}].querySelector('button') ?? ${all(id)}[${i}]).click()`);
          const texts = (/** @type {string} */ id) => evaluate(`${all(id)}.map((x) => x.textContent.trim())`);
          const shot = async (/** @type {string} */ name) => {
            if (!process.env.SHOTS) return;
            const { data } = await page('Page.captureScreenshot', { format: 'png' });
            writeFileSync(join(process.env.SHOTS, `${name}-${language}.png`), Buffer.from(data, 'base64'));
          };
          await until(`${all('at-open')}.length === 2`, 30000);
          await evaluate(`document.querySelector('nerv-terminals-panel [data-preset="side"] button').click()`);
          await evaluate(AXE_SOURCE);
          const checked = async (/** @type {string} */ what) => {
            assert.deepEqual(
              await evaluate(axeRun('nerv-agents-talk .strip', { '.strip': 'measured below' })),
              { violations: [], undecided: [] },
              what,
            );
            assert.deepEqual(await evaluate(textContrast('nerv-agents-talk .strip')), [], what);
          };

          // Asked first, with what it means; nothing is connected yet.
          // By keyboard: what took the place of the button has the focus.
          const inTalk = `document.activeElement.closest('nerv-agents-talk [data-testid]')?.dataset.testid`;
          await evaluate(`${all('at-open')}[0].querySelector('button').focus()`);
          await press('at-open');
          await until(`${inTalk} === 'at-with'`, 10000);
          await checked('the question');
          await shot('agents-talk-question');
          assert.match(String(await say(0, 'list')), /not connected/);
          await press('at-connect');
          await until(`${all('at-link')}.length === 2`, 10000);
          await until(`${inTalk} === 'at-end'`, 10000);
          for (const text of /** @type {string[]} */ (
            await evaluate(`${all('at-link')}.map((x) => x.querySelector('.who').textContent.trim())`)
          ))
            assert.match(text, words.link);
          assert.deepEqual(await texts('at-count'), [words.none, words.none]);
          assert.equal(await evaluate(`${all('at-open')}.length`), 0);
          await shot('agents-talk-connected');

          // Both windows count on by themselves, and both offer more at the limit.
          const turn = async () => {
            const asked = say(0, 'ask', '--for', '30', 'Which port?');
            await say(1, 'wait', '30');
            await say(1, 'answer', '4100');
            assert.match(String(await asked), /4100/);
          };
          await turn();
          await until(
            `${all('at-count')}.filter((x) => x.textContent.trim() === ${JSON.stringify(words.two)}).length === 2`,
            10000,
          );
          await checked('the connection');
          for (let i = 0; i < 4; i++) await turn();
          await until(`${all('at-more')}.length === 2`, 10000);
          assert.deepEqual(await texts('at-count'), [words.stop, words.stop]);
          await checked('the limit');
          await shot('agents-talk-limit');
          await press('at-more', 1);
          await until(`${all('at-more')}.length === 0`, 10000);

          await press('at-end');
          await until(`${all('at-link')}.length === 0 && ${all('at-open')}.length === 2`, 10000);

          // A wish shows in its own window, takes no focus, and goes with "Not now".
          await evaluate(`document.querySelector('nerv-terminals-panel [data-testid="tm-more"] button').focus()`);
          const focus = `document.activeElement.closest('[data-testid]')?.dataset.testid`;
          const before = await evaluate(focus);
          await say(1, 'connect');
          await until(`${all('at-wish')}.length === 1`, 10000);
          assert.ok((await texts('at-wish'))[0].includes(words.wish));
          assert.equal(await evaluate(focus), before);
          await checked('the wish');
          await shot('agents-talk-wish');
          await press('at-no');
          await until(`${all('at-wish')}.length === 0`, 10000);
          assert.match(String(await say(1, 'connect')), /not now/);

          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await until(`document.querySelectorAll('nerv-terminals-panel [role="tab"]').length === 2`, 10000);
          await press('at-open');
          await until(`${all('at-connect')}.length === 1`, 10000);
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px',
          );
          await shot('agents-talk-phone');
          assert.deepEqual(errors, []);
        });
      } finally {
        await terminals.stop();
        server.closeAllConnections();
        await new Promise((done) => server.close(done));
        store.close();
        for (const x of [root, home]) rmSync(x, { recursive: true, force: true });
      }
    },
  );
