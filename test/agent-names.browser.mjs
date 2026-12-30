// @ts-check
// F-174-T64: when a shared-service name of an agent is gone from its stand-in program, the Coding page shows the note
// beside that agent's button in English and Italian and names the missing name, while the other agents have no note
// and still open. Chrome (run `npm run build` first) with stand-in files and a stand-in terminal host; axe clean, no
// sideways scroll at 390 px. Invented text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { KNOWN_NAMES } from '../src/terminal-guard.ts';
import { Terminals } from '../src/terminals.ts';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

const WORDS = {
  en: 'the guard of the shared services needs a new look, because this version no longer has:',
  it: 'la protezione dei servizi condivisi va riverificata, perché questa versione non ha più:',
};
const NO_FINDINGS = { violations: [], undecided: [] };
const TOKEN = 'k'.repeat(32);

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`missing shared-service name note beside an agent button (${language})`, { timeout: 120000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-agent-names-'));
    const bin = join(home, 'bin');
    mkdirSync(bin);
    const missing = KNOWN_NAMES.codex[0];
    assert.ok(missing);
    for (const [id, names] of Object.entries(KNOWN_NAMES)) {
      const file = join(bin, id);
      writeFileSync(file, (id === 'codex' ? names.slice(1) : names).join(' '));
      chmodSync(file, 0o755);
    }
    const store = new Store(':memory:', undefined, { home });
    /** @type {string[]} */
    const opened = [];
    const terminals = new Terminals({
      folders: () => [{ id: 'relay/fix-1', label: 'relay · fix-1', path: home, repo: '/invented/relay' }],
      codex: (_tree, _repo, command = []) => command,
      record: { open: async () => 'sortie', close: async () => {} },
      guard: (command) => command,
      hasProgram: () => true,
      installed: () => true,
      commands: { used: async () => [], use: async () => {} },
      env: { SHELL: '/bin/sh', HOME: home, PATH: bin },
      startHost: (hear) => ({
        send: (m) => {
          if (m.type === 'open') {
            opened.push(m.id);
            queueMicrotask(() => {
              hear({ type: 'opened', id: m.id });
              hear({ type: 'data', id: m.id, data: Buffer.from('ready> ') });
            });
          } else if (m.type === 'input') {
            queueMicrotask(() => hear({ type: 'data', id: m.id, data: Buffer.from(m.data) }));
          } else if (m.type === 'close') {
            queueMicrotask(() => hear({ type: 'exit', id: m.id, code: 0 }));
          }
        },
        stop: async () => hear({ type: 'gone' }),
      }),
    });
    const server = makeServer(store, TOKEN, {
      webRoot: resolve('dist/web/browser'),
      language,
      timeZone: 'Europe/Rome',
      terminals,
      sessionFile: join(home, 'sessions.json'),
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    const origin = `http://127.0.0.1:${port}`;
    const expectedNote = `${WORDS[language]} ${missing}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const headers = { authorization: 'Bearer ' + TOKEN };
        const login = await (await fetch(origin + '/api/session/codes', { method: 'POST', headers })).json();
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });

        const agentBtn = (/** @type {string} */ id) =>
          `document.querySelector('nerv-terminals-panel [data-agent="${id}"]')`;
        const goneNote = (/** @type {string} */ id) =>
          `document.querySelector('nerv-terminals-panel [data-gone="${id}"]')`;
        await until(`!!${agentBtn('codex')} && !!${goneNote('codex')}`, 30000);

        // The note stands right beside Codex's button, has status role, and names the missing shared-service name.
        assert.equal(await evaluate(`${goneNote('codex')}.checkVisibility()`), true, 'note is visible');
        assert.equal(await evaluate(`${goneNote('codex')}.getAttribute('role')`), 'status');
        assert.equal(
          await evaluate(`${agentBtn('codex')}.nextElementSibling === ${goneNote('codex')}`),
          true,
          'note stands right beside the agent button',
        );
        assert.equal(await evaluate(`${goneNote('codex')}.textContent.trim()`), expectedNote);

        // None of the other agents carry a gone-name note.
        const goneIds = `[...document.querySelectorAll('[data-gone]')].map((e) => e.getAttribute('data-gone'))`;
        assert.deepEqual(await evaluate(goneIds), ['codex']);
        for (const other of ['claude', 'qwen', 'agy', 'opencode']) {
          assert.equal(await evaluate(`!!${agentBtn(other)}`), true, `${other} button`);
          assert.equal(await evaluate(`${agentBtn(other)}.querySelector('button').disabled`), false, other);
          assert.equal(await evaluate(`!!${goneNote(other)}`), false, `${other} has no note`);
        }

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-terminals-panel')), NO_FINDINGS, 'axe with note');

        // At 390 px the launch buttons open behind "+" with the note visible and no sideways scroll.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await until(`!!document.querySelector('[data-testid="tm-plus"]')?.checkVisibility()`, 10000);
        await evaluate(`document.querySelector('[data-testid="tm-plus"] button').click()`);
        await until(`${goneNote('codex')}.checkVisibility()`, 5000);
        assert.equal(
          await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
          true,
          'no sideways scroll at 390 px',
        );
        assert.deepEqual(await evaluate(axeRun('nerv-terminals-panel')), NO_FINDINGS, 'axe at 390 px');

        // Back at desktop width, the other agents still open terminals normally.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await until(`${agentBtn('claude')}.checkVisibility()`, 10000);
        const windows = `[...document.querySelectorAll('.bx-wl-window')]`;
        const screens = `[...document.querySelectorAll('[data-testid="tm-screen"] .xterm-rows')]`;
        for (const [index, { id, title }] of [
          { id: 'claude', title: 'Claude Code · relay · fix-1' },
          { id: 'agy', title: 'agy · relay · fix-1' },
        ].entries()) {
          await until(`!${agentBtn(id)}.querySelector('button').disabled`, 10000);
          await evaluate(`${agentBtn(id)}.querySelector('button').click()`);
          await until(`${windows}.length === ${index + 1}`, 20000);
          await until(`${screens}.filter((el) => el.textContent.includes('ready>')).length === ${index + 1}`, 20000);
          assert.equal(await evaluate(`${windows}[${index}].getAttribute('aria-label')`), title);
        }
        assert.equal(opened.length, 2, 'both other agents opened via the stand-in host');
        assert.equal(await evaluate(`${goneNote('codex')}.textContent.trim()`), expectedNote);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await terminals.stop();
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
}
