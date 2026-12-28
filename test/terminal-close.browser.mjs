// @ts-check
// B-641: Close on a terminal window works while other NERV pages of the same browser show jobs live, and a Close that
// waits or is refused says so in its own window; in Chrome (run `npm run build` first) with a stand-in terminal host.
// Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';

const WORDS = {
  en: {
    waits: 'NERV has not answered yet. The terminal closes when it does.',
    failed: 'It was not closed. Try again in a moment.',
    offline: 'It was not closed. NERV does not answer.',
    elsewhere:
      'Other NERV pages in this browser already show jobs live. This one goes on when you close or hide one of them.',
  },
  it: {
    waits: 'NERV non ha ancora risposto. Il terminale si chiude quando risponde.',
    failed: 'Non è stato chiuso. Try again in a moment.',
    offline: 'Non è stato chiuso. NERV non risponde.',
    elsewhere:
      'Altre pagine di NERV in questo browser mostrano già dei lavori dal vivo. Questo riprende quando ne chiudi o ne nascondi una.',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`B-641: a terminal closes while other pages show jobs (${language})`, { timeout: 120000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-close-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-close-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    const jobs = [1, 2, 3].map((n) => ({
      jobId: `t0${n}`,
      worktreeJob: `t0${n}`,
      repoId: 'relay',
      agent: 'claude',
      model: null,
      stepId: `F-900-T0${n}`,
      started: '2026-12-23T08:00:00.000Z',
      state: 'running',
    }));
    Object.assign(store, {
      codingJobList: async () => jobs,
      codingJobOutput: async (/** @type {string} */ _, /** @type {number} */ offset) => ({
        text: '',
        offset,
        done: false,
        truncated: false,
      }),
      codingJobActions: async () => ({ actions: [], cursor: 0, more: false }),
    });
    const terminals = new Terminals({
      folders: () => [{ id: 'home', label: '~', path: home }],
      record: { open: async () => 'sortie', close: async () => {} },
      guard: (command) => command,
      env: { SHELL: '/bin/sh', PATH: '/usr/bin:/bin' },
      startHost: (hear) => ({
        send: (m) => {
          if (m.type === 'endAll') return;
          const { id } = m;
          queueMicrotask(() => {
            if (m.type === 'open') {
              hear({ type: 'opened', id });
              hear({ type: 'data', id, data: Buffer.from('ready> ') });
            } else if (m.type === 'close') hear({ type: 'exit', id, code: 0 });
          });
        },
        stop: async () => hear({ type: 'gone' }),
      }),
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', terminals });
    // Stands for a request that takes long, as Misato's answer does.
    const [serve] = server.listeners('request');
    server.removeAllListeners('request');
    let long = 0;
    server.on('request', (req, res) => (req.url === '/api/long' ? void long++ : serve?.call(server, req, res)));
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words = WORDS[language];
    const address = async () => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      return `${origin}/coding#code=${login.code}`;
    };
    try {
      await browser(async ({ page, evaluate, until, errors, call }) => {
        // Chrome hides a tab when another opens, and a hidden page gives its streams back; as in two windows, none is.
        await page('Emulation.setFocusEmulationEnabled', { enabled: true });
        await page('Page.navigate', { url: await address() });
        await until(`!!document.querySelector('[data-testid="tm-open"]')`, 30000);
        const closes = `document.querySelectorAll('[data-testid="tm-close"] button')`;
        for (const n of [1, 2, 3]) {
          await evaluate(`document.querySelector('[data-testid="tm-open"] button').click()`);
          await until(`${closes}.length === ${n}`, 15000);
        }
        // Two more pages: with the first they would hold twelve streams, and the browser gives six.
        const targets = [];
        for (const _ of [1, 2]) {
          const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
          targets.push(targetId);
          const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
          await call('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
          await call('Page.navigate', { url: await address() }, sessionId);
          const says = async () =>
            (
              await call(
                'Runtime.evaluate',
                {
                  expression: `document.querySelector('[data-testid="cj-elsewhere"]')?.textContent.trim() ?? ''`,
                  returnByValue: true,
                },
                sessionId,
              )
            ).result.value;
          for (let i = 0; i < 300 && !(await says()); i++) await new Promise((done) => setTimeout(done, 100));
          assert.equal(await evaluate('document.hidden'), false, 'the first page is still shown');
          assert.equal(await says(), words.elsewhere, 'a page without a stream says why');
        }
        // The old dashboard shares the places too, and one long answer still leaves a request for the press.
        const old = (await address()).replace('/coding#', '/dashboard/#');
        const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
        targets.push(targetId);
        const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
        await call('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
        await call('Page.navigate', { url: old }, sessionId);
        const inOld = async (/** @type {string} */ expression) =>
          (await call('Runtime.evaluate', { expression, returnByValue: true }, sessionId)).result.value;
        for (
          let i = 0;
          i < 300 && !(await inOld(`document.querySelector('#chat-in')?.placeholder.startsWith('Ask Misato')`));
          i++
        )
          await new Promise((done) => setTimeout(done, 100));
        await new Promise((done) => setTimeout(done, 1000));
        await inOld(`void fetch('/api/long')`);
        await evaluate(`${closes}[2].click()`);
        await until(`${closes}.length === 2`, 5000);
        assert.equal(long, 1, 'the long request reached NERV');

        // The next answers to a close, in turn: late, a refusal, none.
        await evaluate(`{
          const real = window.fetch;
          window.turns = [
            async () => { await new Promise((done) => (window.go = done)); return Response.json({ error: 'Try again in a moment.' }, { status: 503 }); },
            async () => { throw new TypeError('Failed to fetch'); },
          ];
          window.fetch = (at, init) => (init?.method === 'DELETE' && window.turns.length ? window.turns.shift()() : real(at, init));
        }`);
        const said = `[...document.querySelectorAll('[data-testid="tm-close-said"]')].map((e) => e.textContent.trim())`;
        await evaluate(`${closes}[1].click()`);
        await until(`JSON.stringify(${said}) === ${JSON.stringify(JSON.stringify(['', words.waits]))}`, 8000);
        await evaluate(`window.go()`);
        await until(`${said}[1] === ${JSON.stringify(words.failed)}`, 5000);
        await evaluate(`${closes}[1].click()`);
        await until(`${said}[1] === ${JSON.stringify(words.offline)}`, 5000);
        await evaluate(`${closes}[1].click()`);
        await until(`${closes}.length === 1`, 5000);
        for (const targetId of targets) await call('Target.closeTarget', { targetId });
        assert.deepEqual(errors, []);
      });
    } finally {
      await terminals.stop();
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
