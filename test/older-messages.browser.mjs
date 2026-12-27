// @ts-check
// F-250-T03 (owner 2026-12-27: "why in misato chat … i cannot see more than 1h?"): Home's chat, the floating chat and
// Comms start with the last messages whatever their age, and Older messages reads back the earlier ones, from every
// conversation, with their day and from where; one line says where Misato's memory begins. The real Runtime and
// service, the production build (`npm run build` first), both looks, light and dark, wide and 390 px. Neutral invented
// data. NERV_SHOTS=<dir> also writes pictures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

const SHOTS = process.env.NERV_SHOTS ?? '';
const HERE = 'dashboard:here';
const WORDS = {
  en: {
    begins: 'From here on Misato remembers',
    none: 'Misato no longer sees the messages above',
    other: 'another chat',
  },
  it: { begins: 'Da qui in poi Misato ricorda', none: 'Misato non vede più i messaggi', other: "un'altra chat" },
};
const LOOKS = /** @type {const} */ ([
  ['en', 'simple', 'light', 1440],
  ['it', 'simple', 'dark', 390],
  ['it', 'eva', 'dark', 1440],
  ['en', 'eva', 'light', 390],
]);

for (const [language, theme, mode, width] of LOOKS)
  test(
    `F-250-T03 join: older messages are read back (${language}, ${theme}, ${mode}, ${width})`,
    { timeout: 240000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-older-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-older-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const file = join(home, 'nerv.sqlite');
      const store = new Store(file);
      const say = (/** @type {string} */ conversation, /** @type {string} */ words, /** @type {number} */ minutes) => {
        const at = new Date(Date.now() - minutes * 60_000);
        const id = store.ledger.openSortie('misato', words, 'trusted', at);
        store.ledger.note(id, 'misato.request', { text: words, conversation }, at);
        store.ledger.reply(id, `Reply to ${words}.`, at);
        store.ledger.close(id, 'done');
      };
      // Fifty exchanges, the last ones three days old, by three channels in turn; then two here, one of them just now.
      for (let i = 0; i < 48; i++)
        say(['telegram:4242', 'cli', 'dashboard:other'][i % 3] ?? '', `Neutral ask ${i}`, 60 * 24 * 3 + 480 - i * 10);
      say(HERE, 'Neutral ask 48', 60 * 24 * 2);
      say(HERE, 'Neutral ask 49', 1);
      store.close();
      writeFileSync(join(home, 'config.json'), JSON.stringify({ language }));
      const runtime = new Runtime(file, undefined, home);
      const token = 'm'.repeat(32);
      const server = makeServer(runtime, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await runtime.ready();
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 500,
          });
          const enter = async (/** @type {string} */ path, /** @type {string} */ conversation) => {
            const login = await (
              await fetch(origin + '/api/session/codes', {
                method: 'POST',
                headers: { authorization: 'Bearer ' + token },
              })
            ).json();
            await page('Page.navigate', { url: origin });
            await evaluate(
              `localStorage.setItem('nerv.language', '${language}'); localStorage.setItem('nerv.workspace.theme', '${JSON.stringify({ theme, mode, accent: 'orange' })}'); sessionStorage.setItem('nerv.dashboard.conversation', '${conversation}')`,
            );
            await page('Page.navigate', { url: 'about:blank' });
            await page('Page.navigate', { url: `${origin}${path}#code=${login.code}` });
          };
          for (const [name, path, host, older] of /** @type {const} */ ([
            ['home', '/', 'nerv-home-chat', '.older button'],
            ['comms', '/full', 'nerv-comms-panel', '[data-testid="cm-older"]'],
            ['float', '/workshop', 'nerv-workshop-chat', '[data-testid="wc-older"] button'],
          ])) {
            const chat = `document.querySelector('${host}')`;
            const said = `[...${chat}.querySelectorAll('bx-message')].map((m) => m.textContent.replace(/\\s+/g, ' ').trim())`;
            const has = (/** @type {string} */ words) => `${said}.some((l) => l.includes(${JSON.stringify(words)}))`;
            const at = (/** @type {string} */ words) =>
              `${said}.findIndex((l) => l.includes(${JSON.stringify(words)}))`;
            const open = async () => {
              await until(`!!${chat}`, 30000);
              if (name === 'float' && !(await evaluate(`!!${chat}.querySelector('bx-chat')`)))
                await evaluate(`${chat}.querySelector('.bx-chat-fab').click()`);
            };
            await enter(path, HERE);
            await open();
            // The last messages are there after a reload, whatever their age, with their day and from where.
            await until(has('Neutral ask 40'), 20000);
            await until(has(w.begins), 10000);
            assert.ok(!(await evaluate(has('Neutral ask 5.'))), `${name}: the first page is bounded`);
            assert.ok(
              (await evaluate(at(w.begins))) > (await evaluate(at('Neutral ask 48'))),
              `${name}: she forgot this`,
            );
            assert.ok(
              (await evaluate(at(w.begins))) < (await evaluate(at('Neutral ask 49'))),
              `${name}: she sees this`,
            );
            assert.equal(await evaluate('document.documentElement.lang'), language);
            const line = await evaluate(`${said}.find((l) => l.includes('Neutral ask 47'))`);
            assert.ok(line.includes(w.other), line);
            const day = new Date(Date.now() - 60 * 24 * 3 * 60_000).getDate();
            assert.match(line, new RegExp(`\\b(${day}|${day - 1 || '\\d+'}) \\p{L}{3}`, 'u'), line);
            assert.ok((await evaluate(`${said}.find((l) => l.includes('Neutral ask 45'))`)).includes('Telegram'));

            // Older messages: the earlier page, in order, each line once, and the log shows it.
            await evaluate(`${chat}.querySelector('${older}').focus({ preventScroll: true })`);
            // On a busy computer too: the log's own move to its end must not come after this one.
            await page('Emulation.setCPUThrottlingRate', { rate: 20 });
            await evaluate(`${chat}.querySelector('${older}').click()`);
            await until(has('Neutral ask 12'), 10000);
            await until(
              `(() => { const log = ${chat}.querySelector('bx-message-log').getBoundingClientRect(); const m = [...${chat}.querySelectorAll('bx-message')].filter((e) => { const b = e.getBoundingClientRect(); return b.bottom > log.top + 1 && b.top < log.bottom - 1; }); return m.length > 0 && m.every((e) => Number(/ask (\\d+)/.exec(e.textContent)?.[1] ?? 99) < 32); })()`,
              5000,
            );
            await page('Emulation.setCPUThrottlingRate', { rate: 1 });
            if (SHOTS) {
              await evaluate(`${chat}.scrollIntoView({ block: 'center' })`);
              await new Promise((done) => setTimeout(done, 300));
              writeFileSync(
                join(SHOTS, `older-${name}-${language}-${theme}-${mode}-${width}.png`),
                Buffer.from((await page('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
              );
            }
            await evaluate(AXE_SOURCE);
            assert.deepEqual((await evaluate(axeRun(host))).violations, [], name);
            assert.ok(
              await evaluate('document.documentElement.scrollWidth <= innerWidth'),
              `${name}: no sideways scroll`,
            );

            // At the beginning the button goes, and the focus it had goes to the log.
            await evaluate(`${chat}.querySelector('${older}').click()`);
            await until(has('Neutral ask 0'), 10000);
            await until(`!${chat}.querySelector('${older}')`, 5000);
            await until(`document.activeElement?.matches('bx-message-log')`, 5000);
            const order = (await evaluate(said)).flatMap((/** @type {string} */ l) =>
              l.includes('Reply to') ? [] : (/ask (\d+)/.exec(l)?.slice(1).map(Number) ?? []),
            );
            assert.deepEqual(
              order,
              Array.from({ length: 50 }, (_, i) => i),
              `${name}: all of them, once, in order`,
            );

            // In a new conversation she sees none of it, and the page says so.
            await enter(path, 'dashboard:new');
            await open();
            await until(has(w.none), 20000);
            await until(`${at(w.none)} === ${said}.length - 1`, 10000);
            assert.ok(await evaluate(has('Neutral ask 49')), `${name}: not an empty chat`);

            // Signed out and in again while a page is on its way: the chat reads its messages anew, by itself.
            if (name !== 'comms' || language !== 'en' || theme !== 'simple') continue;
            const held = await page('Page.addScriptToEvaluateOnNewDocument', {
              source: `(() => { const real = fetch; let first = true; window.fetch = (input, init) => { const url = String(input); if (url.includes('chat/history') && first) { first = false; window.held = true; return new Promise((done) => { window.release = () => done(new Response('{"events":[],"next":null}')); }); } return window.out && url.includes('/api/') ? Promise.resolve(new Response('{}', { status: 401 })) : real(input, init); }; })()`,
            });
            await enter(path, HERE);
            await until('window.held === true', 20000);
            await evaluate('window.out = true');
            await until(`!!document.querySelector('nerv-sign-in')`, 40000);
            await evaluate('window.out = false');
            await evaluate(
              `(() => { const f = document.querySelector('nerv-sign-in form'); f.querySelector('input').value = '${token}'; f.requestSubmit(); })()`,
            );
            await until(`!!${chat}`, 20000);
            await until(has('Neutral ask 49'), 10000);
            await evaluate('window.release()');
            await page('Page.removeScriptToEvaluateOnNewDocument', { identifier: held.identifier });
          }
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        await runtime.close();
        for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
      }
    },
  );
