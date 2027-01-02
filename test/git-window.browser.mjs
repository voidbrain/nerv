// @ts-check
// F-174-T16: the Git window on the Coding page, in Chrome (run `npm run build` first), with real git on an invented
// project and a bare repository beside it as its origin: the changed files, a commit and a push by keyboard, a pull, a
// refused one in words with a terminal, a branch, a worktree, and the window back after a reload. English and Italian,
// axe clean, no sideways scroll at 390 px.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { recordGitEnd, recordGitStart } from '../src/git-ledger.ts';
import { Terminals } from '../src/terminals.ts';
import { browser, pickByTyping } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { gitProject, run } from './fixtures/git-project.ts';

const WORDS = {
  en: {
    main: 'relay · main checkout · read-only',
    primary: 'The main checkout stays as it is. To change something, make a worktree.',
    fresh: 'Not at the origin yet. Commits beyond main: 0',
    counts: (/** @type {number} */ push, /** @type {number} */ pull) => `Commits to push: ${push}, to pull: ${pull}`,
    commit: 'Commit 2 files',
    committed: 'Committed.',
    pushed: 'Pushed.',
    pulled: 'Up to date with the origin.',
    overwrites: 'Files you changed are in the way. Commit them first.',
    branch: 'Branch created.',
    worktree: 'Worktree created.',
    keys: 'may hold a key',
  },
  it: {
    main: 'relay · checkout principale · sola lettura',
    primary: 'Il checkout principale resta com’è. Per modificare qualcosa crea un worktree.',
    fresh: 'Non ancora su origin. Commit oltre main: 0',
    counts: (/** @type {number} */ push, /** @type {number} */ pull) =>
      `Commit da inviare: ${push}, da ricevere: ${pull}`,
    commit: 'Commit di 2 file',
    committed: 'Commit fatto.',
    pushed: 'Push fatto.',
    pulled: 'Allineato con origin.',
    overwrites: 'Ci sono di mezzo file che hai modificato. Prima fanne il commit.',
    branch: 'Branch creato.',
    worktree: 'Worktree creato.',
    keys: 'può contenere una chiave',
  },
};
const PICTURES = process.env.NERV_PICTURES;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Git window (${language})`, { timeout: 120000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-git-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const usual = process.env.HOME;
    const p = gitProject();
    p.put(join(p.lane, 'a.txt'), 'two\n');
    p.put(join(p.lane, 'src/a rather long name of a file that has to wrap on a phone.txt'), 'x\n');
    p.put(join(p.lane, '.env.local'), 'x\n');
    const store = new Store(':memory:', undefined, { home: p.home });
    /** @type {string[]} */
    const opened = [];
    const terminals = new Terminals({
      folders: () =>
        p
          .folders()
          .map(({ id, label, path, kind }) => ({ id, label, path, ...(kind === 'primary' && { readOnly: true }) })),
      record: {
        open: async ({ folder }) => {
          opened.push(folder);
          return 'sortie';
        },
        close: async () => {},
      },
      layouts: (() => {
        /** @type {import('../src/terminal-view.ts').SavedWindow[]} */
        let kept = [];
        return {
          read: async () => kept,
          save: async (/** @type {string} */ _device, /** @type {typeof kept} */ windows) => void (kept = windows),
        };
      })(),
      guard: (command) => command,
      installed: () => true,
      startHost: (hear) => ({
        send: (m) => {
          if (m.type === 'open') queueMicrotask(() => hear({ type: 'opened', id: m.id }));
          else if (m.type === 'close') queueMicrotask(() => hear({ type: 'exit', id: m.id, code: 0 }));
        },
        stop: async () => hear({ type: 'gone' }),
      }),
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      terminals,
      git: {
        folders: p.folders,
        record: {
          start: async (use) => recordGitStart(store.ledger, use),
          end: async (use) => recordGitEnd(store.ledger, use),
        },
      },
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words = WORDS[language];
    try {
      // Chrome starts with the usual home: in an empty one it wakes its updater.
      if (usual) process.env.HOME = usual;
      await browser(async (on) => {
        const { page, evaluate, until, errors } = on;
        process.env.HOME = p.home;
        const picture = async (/** @type {string} */ name) => {
          if (!PICTURES) return;
          const { data: png } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(PICTURES, `${name}-${language}.png`), Buffer.from(png, 'base64'));
        };
        const size = (/** @type {number} */ width, /** @type {number} */ height) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await size(1440, 1000);
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        const at = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
        const text = (/** @type {string} */ id) => `(${at(id)}?.textContent.replace(/\\s+/g, ' ').trim() ?? '')`;
        const says = (/** @type {string} */ id, /** @type {string} */ what) =>
          until(`${text(id)} === ${JSON.stringify(what)}`, 15000);
        const press = async (/** @type {string} */ id) => {
          await until(`!!${at(id)}?.querySelector('button:not(:disabled)')`, 15000);
          await evaluate(`${at(id)}.querySelector('button').click()`);
        };
        const key = async (
          /** @type {string} */ name,
          /** @type {number} */ code,
          /** @type {string} */ typed = '',
        ) => {
          const pressed = { key: typed === ' ' ? ' ' : name, code: name, windowsVirtualKeyCode: code };
          await page('Input.dispatchKeyEvent', { type: 'keyDown', ...pressed, ...(typed && { text: typed }) });
          await page('Input.dispatchKeyEvent', { type: 'keyUp', ...pressed });
        };
        const titles = `[...document.querySelectorAll('.bx-wl-title .bx-wl-name')].map((x) => x.textContent.trim())`;
        const files = `[...(${at('git-list')}?.querySelectorAll('.name') ?? [])].map((x) => x.textContent.trim())`;

        await until(`!!${at('tm-git')}`, 30000);
        await pickByTyping(on, 'tm-folder', 'checkout', words.main);
        await press('tm-git');
        // The page takes NERV's language from the feed a moment after it draws.
        await says('git-why', words.primary);
        assert.equal(await evaluate(`${at('git-pull')}.querySelector('button').disabled`), true);
        assert.equal(await evaluate(`!!${at('git-commit')}`), false);
        await pickByTyping(on, 'git-place', 'lane', 'relay · lane');
        await says('git-counts', words.fresh);
        assert.deepEqual(await evaluate(titles), ['Git · relay · lane']);
        const long = 'src/a rather long name of a file that has to wrap on a phone.txt';
        assert.deepEqual(await evaluate(files), ['a.txt', '.env.local', long]);
        assert.match(await evaluate(text('git-list')), new RegExp(words.keys));

        // By keyboard: two files ticked, the message, Commit.
        const focused = `document.activeElement?.closest('li')?.querySelector('.name')?.textContent.trim() ?? document.activeElement?.closest('[data-testid]')?.dataset.testid ?? ''`;
        const tabTo = async (/** @type {string} */ what) => {
          for (let i = 0; i < 40; i++) {
            if ((await evaluate(focused)) === what) return;
            await key('Tab', 9);
          }
          assert.fail(`Tab does not reach ${what}`);
        };
        await evaluate(`${at('git-place')}.querySelector('input').focus()`);
        await tabTo('a.txt');
        await key('Space', 32, ' ');
        await tabTo(long);
        await key('Space', 32, ' ');
        await says('git-commit', words.commit);
        await tabTo('git-message');
        await page('Input.insertText', { text: 'Two invented files' });
        await picture('git-changes');

        await evaluate(AXE_SOURCE);
        const measured = {
          '.bx-wl-title': 'measured below',
          // It lies under the active window's transparent frame, so axe cannot decide its contrast.
          'nerv-git-window': 'measured below',
        };
        const texts =
          'nerv-terminals-panel :is(.bx-wl-title, nerv-git-window :is(.meta, .name, strong, h3, pre, p, select, input, bx-badge, label, button:not(:disabled)))';
        const clean = async () => {
          assert.deepEqual(await evaluate(axeRun('nerv-terminals-panel', measured)), { violations: [], undecided: [] });
          assert.deepEqual(await evaluate(textContrast(texts)), []);
        };
        await clean();

        await tabTo('git-commit');
        await key('Enter', 13, '\r');
        await says('git-said', words.committed);
        assert.equal(run(p.lane, 'log', '-1', '--format=%s'), 'Two invented files');
        assert.deepEqual(await evaluate(files), ['.env.local']);
        assert.equal(await evaluate(`${at('git-message')}.querySelector('input').value`), '');
        await press('git-push');
        await says('git-said', words.pushed);
        await says('git-counts', words.counts(0, 0));
        assert.equal(run(p.origin, 'rev-parse', 'work'), run(p.lane, 'rev-parse', 'HEAD'));

        p.elsewhere('work', 'c.txt', 'x\n');
        await press('git-fetch');
        await says('git-counts', words.counts(0, 1));
        await press('git-pull');
        await says('git-said', words.pulled);
        assert.equal(readFileSync(join(p.lane, 'c.txt'), 'utf8'), 'x\n');

        // Refused: the words, what git said, and a terminal in that folder.
        p.elsewhere('work', 'a.txt', 'theirs\n');
        p.put(join(p.lane, 'a.txt'), 'mine\n');
        await press('git-pull');
        await until(`${text('git-trouble')}.startsWith(${JSON.stringify(words.overwrites)})`, 15000);
        assert.match(await evaluate(text('git-detail')), /a\.txt/);
        await says('git-counts', words.counts(0, 1));
        await clean();
        await picture('git-refused');
        // The new terminal's emulator loads on its own and then takes the typing. Its start is held until the owner is
        // in the name field, which every run then is, not only a slow one.
        await evaluate(`{ const Real = window.WebSocket; window.held = [];
          window.WebSocket = class extends Real { set onmessage(f) { super.onmessage = (e) => {
            if (window.held && String(e.data).includes('"live"')) window.held.push(() => f(e)); else f(e); }; } }; }`);
        await press('git-terminal');
        await until(`${titles}.length === 2`, 15000);
        await until(`document.querySelectorAll('[data-testid="tm-screen"] textarea').length === 1`, 15000);
        assert.deepEqual(opened, [p.lane]);

        await press('git-new-branch');
        await until(`!!${at('git-name')}`, 5000);
        await evaluate(`${at('git-name')}.querySelector('input').focus()`);
        await until('window.held.length === 1', 15000);
        await evaluate(`{ const go = window.held; window.held = null; go.forEach((f) => f()); }`);
        // The emulator takes the output before `live` and then the focus: two frames later it has.
        await evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
        await page('Input.insertText', { text: 'fix/one' });
        await key('Enter', 13, '\r');
        await says('git-said', words.branch);
        await says('git-branch', 'fix/one');
        assert.deepEqual(await evaluate(files), ['a.txt', '.env.local']);
        await press('git-new-worktree');
        await until(`!!${at('git-name')}`, 5000);
        await evaluate(`${at('git-name')}.querySelector('input').focus()`);
        await page('Input.insertText', { text: 'fix/two' });
        await press('git-create');
        await says('git-branch', 'fix/two');
        await says('git-said', words.worktree);
        assert.ok((await evaluate(titles)).includes('Git · relay · fix-two'));

        await new Promise((done) => setTimeout(done, 1300));
        await page('Page.reload');
        await says('git-branch', 'fix/two');
        await pickByTyping(on, 'git-place', 'lane', 'relay · lane');
        await says('git-branch', 'fix/one');
        await size(390, 844);
        // The Git window has two tabs of its own: this waits for the phone's row of windows.
        const windowTab = `[...document.querySelectorAll('nerv-terminals-panel [role="tab"]')].find((x) => x.textContent.includes('Git'))`;
        await until(`!!${windowTab}`, 10000);
        await evaluate(`${windowTab}.click()`);
        await says('git-branch', 'fix/one');
        assert.ok(await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
        assert.ok(
          await evaluate(
            `(() => { const w = document.querySelector('nerv-git-window'); return w.scrollWidth <= w.clientWidth; })()`,
          ),
        );
        await evaluate(AXE_SOURCE);
        await clean();
        await evaluate(`document.querySelector('nerv-git-window').scrollIntoView({ block: 'start' })`);
        await picture('git-narrow');
        await size(1440, 1000);
        const close = `[...document.querySelectorAll('[data-testid="tm-close"] button')].find((b) => b.getAttribute('aria-label')?.includes('Git'))`;
        await until(`!!${close}`, 10000);
        await evaluate(`${close}.click()`);
        await until(`!${at('git-place')}`, 10000);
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
      p.remove();
    }
  });
}
