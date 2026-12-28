// @ts-check
// F-174-T08: the History of the Git window, in Chrome (run `npm run build` first), with real git on an invented project:
// the commits of every branch in lanes, a job and a PR on their branch, a commit's files and text by click and by
// keyboard, this folder's branch alone, a refresh, and the phone. English and Italian, axe clean, no sideways scroll.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { recordGitEnd, recordGitStart } from '../src/git-ledger.ts';
import { Terminals } from '../src/terminals.ts';
import { browser, pickByTyping } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { gitProject, run } from './fixtures/git-project.ts';
import { compareApi } from '../src/version-compare-routes.ts';
import { CompareError } from '../src/version-compare.ts';

const WORDS = {
  en: {
    changes: 'Changes',
    history: 'History',
    running: 'job running',
    busy: 'NERV is reading other commits. Try again in a moment.',
    pick: 'Choose a commit to see what it changed.',
  },
  it: {
    changes: 'Modifiche',
    history: 'Cronologia',
    running: 'job in corso',
    busy: 'NERV sta leggendo altri commit. Riprova tra un momento.',
    pick: 'Scegli un commit per vedere che cosa ha cambiato.',
  },
};
const PICTURES = process.env.NERV_PICTURES;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Git graph (${language})`, { timeout: 120000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-history-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const usual = process.env.HOME;
    const p = gitProject();
    // main goes on and takes in a side, `work` has a commit of its own and origin/main stays at the start.
    let minute = 0;
    const commit = (/** @type {string} */ cwd, /** @type {string} */ subject, /** @type {string[]} */ ...args) => {
      const at = `2031-01-02T10:0${minute++}:00Z`;
      Object.assign(process.env, { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at });
      run(cwd, ...(args.length ? args : ['commit', '-q']), '-m', subject);
    };
    p.put(join(p.primary, 'main.txt'), 'main\n');
    run(p.primary, 'add', '-A');
    commit(p.primary, 'Main goes on');
    run(p.lane, 'reset', '-q', '--hard', 'main');
    p.put(join(p.lane, 'work.txt'), 'work\n');
    run(p.lane, 'add', '-A');
    commit(p.lane, 'Work of the lane');
    run(p.primary, 'switch', '-qc', 'coding/x-1');
    p.put(join(p.primary, 'side.txt'), 'side\n');
    run(p.primary, 'add', '-A');
    commit(p.primary, 'On the side');
    run(p.primary, 'switch', '-q', 'main');
    commit(p.primary, 'The side comes in', 'merge', '-q', '--no-ff', 'coding/x-1');
    delete process.env.GIT_AUTHOR_DATE;
    delete process.env.GIT_COMMITTER_DATE;
    const store = new Store(':memory:', undefined, { home: p.home });
    const relay = { id: 'relay', localPath: p.primary, defaultBranch: 'main' };
    const real = compareApi(
      () => [relay],
      async () => async () => {},
    );
    /** @type {0 | 503} */
    let refused = 0;
    Object.assign(store, {
      compare: () => ({
        ...real,
        history: async (
          /** @type {string} */ repo,
          /** @type {import('../src/git-history.ts').HistoryRequest} */ request,
        ) => {
          if (refused) throw new CompareError(refused, 'invented');
          return real.history(repo, request);
        },
      }),
      codingJobList: async () => [
        {
          jobId: 'x-1',
          worktreeJob: 'x-1',
          repoId: 'relay',
          agent: 'codex',
          model: null,
          stepId: null,
          started: '2031-01-02T10:00:00Z',
          state: 'running',
        },
      ],
      landingZone: async () => ({
        state: 'ready',
        trains: [],
        prs: [],
        branches: [{ repo: 'relay', number: 7, branch: 'work' }],
      }),
    });
    const terminals = new Terminals({
      folders: () =>
        p
          .folders()
          .map(({ id, label, path, kind }) => ({ id, label, path, ...(kind === 'primary' && { readOnly: true }) })),
      record: {
        open: async () => 'sortie',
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
        await size(1280, 1000);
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
        const pick = async (/** @type {string} */ id, /** @type {string} */ value) =>
          evaluate(
            `(() => { const s = ${at(id)}.querySelector('select'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
          );
        const rows = `[...document.querySelectorAll('nerv-git-history [role="option"]')]`;
        const row = (/** @type {string} */ subject) =>
          `${rows}.find((r) => r.querySelector('.bx-gg-subject').textContent === ${JSON.stringify(subject)})`;
        const chips = (/** @type {string} */ subject) =>
          evaluate(`[...${row(subject)}.querySelectorAll('.bx-gg-chip')].map((x) => x.lastChild.textContent.trim())`);
        const names = `[...document.querySelectorAll('nerv-git-history [data-testid="vc-files"] li')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim())`;
        const tab = async (/** @type {string} */ label) => {
          const found = `[...document.querySelectorAll('nerv-git-window [role="tab"]')].find((x) => x.textContent.trim() === ${JSON.stringify(label)})`;
          await until(`!!${found}`, 15000);
          await evaluate(`${found}.click()`);
        };

        await until(`!!${at('tm-git')}`, 30000);
        await press('tm-git');
        await pickByTyping(on, 'git-place', 'lane', 'relay · lane');
        await tab(words.history);
        await until(`${rows}.length === 5`, 15000);
        assert.deepEqual(await evaluate(`${rows}.map((r) => r.querySelector('.bx-gg-subject').textContent)`), [
          'The side comes in',
          'On the side',
          'Work of the lane',
          'Main goes on',
          'first',
        ]);
        await until(`${row('Work of the lane')}.textContent.includes('PR #7')`, 15000);
        assert.deepEqual(await chips('Work of the lane'), ['work · PR #7']);
        assert.deepEqual(await chips('On the side'), [`coding/x-1 · ${words.running}`]);
        assert.deepEqual(await chips('The side comes in'), ['main']);
        assert.deepEqual(await chips('first'), ['origin/main']);
        await says('gh-pick', words.pick);

        // A click opens the commit's files against the one before it, and the first one's text.
        await evaluate(`${row('Work of the lane')}.click()`);
        await until(`${names}.length === 1`, 15000);
        assert.match((await evaluate(names))[0], /work\.txt/);
        assert.equal(await evaluate(text('gh-commit')), 'Work of the lane');
        assert.equal(await evaluate(`!!document.querySelector('nerv-git-history [data-testid="vc-from"]')`), false);

        // By keyboard: the graph takes the arrows, Enter opens. The first commit has nothing before it.
        await evaluate(`document.querySelector('nerv-git-history [role="listbox"]').focus()`);
        await key('End', 35);
        await key('Enter', 13, '\r');
        await says('gh-commit', 'first');
        await until(`${names}.length === 2`, 15000);
        await key('Home', 36);
        await key('Enter', 13, '\r');
        await says('gh-commit', 'The side comes in');
        await until(`${names}.length === 1 && ${names}[0].includes('side.txt')`, 15000);
        await evaluate(`document.querySelector('nerv-git-history [data-testid="vc-files"] button').click()`);
        await until(
          `[...document.querySelectorAll('nerv-git-history nerv-file-view .view-line')].some((x) => x.textContent.includes('side'))`,
          20000,
        );
        await picture('git-history');

        const measured = { '.bx-wl-title': 'measured below', 'nerv-git-window': 'measured below' };
        const texts =
          'nerv-git-window :is(.bx-gg-subject, .bx-gg-chip, .bx-gg-hash, .bx-gg-meta, .meta, h3, .sum span, button:not(:disabled))';
        const clean = async () => {
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-terminals-panel', measured)), { violations: [], undecided: [] });
          assert.deepEqual(await evaluate(textContrast(texts)), []);
        };
        await clean();

        // The branch of this folder beside main, each merge as one commit.
        await pick('gh-show', 'own');
        await until(`${rows}.length === 4`, 15000);
        assert.equal(await evaluate(`!!${row('On the side')}`), false);

        // A new commit shows after a refresh, and the changes are still there in the other view.
        p.put(join(p.lane, 'later.txt'), 'x\n');
        run(p.lane, 'add', '-A');
        run(p.lane, 'commit', '-qm', 'A later one');
        refused = 503;
        await press('git-refresh');
        await says('gh-said', words.busy);
        refused = 0;
        await press('gh-again');
        await until(`!!${row('A later one')}`, 15000);
        assert.equal(await evaluate(text('gh-said')), '');
        await tab(words.changes);
        await says('git-branch', 'work');
        assert.equal(await evaluate(`!!document.querySelector('nerv-git-history')`), false);

        await size(390, 844);
        // The Git window has two tabs of its own: this waits for the phone's row of windows.
        const windowTab = `[...document.querySelectorAll('nerv-terminals-panel [role="tab"]')].find((x) => x.textContent.includes('Git'))`;
        await until(`!!${windowTab}`, 10000);
        await evaluate(`${windowTab}.click()`);
        await tab(words.history);
        await until(`!!${row('A later one')}`, 15000);
        // On a phone it starts with this folder's branch, which needs few lanes.
        assert.equal(await evaluate(`!!${row('On the side')}`), false);
        await evaluate(`${row('Work of the lane')}.click()`);
        await until(`${names}.length === 1`, 15000);
        assert.ok(await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
        assert.ok(
          await evaluate(
            `(() => { const w = document.querySelector('nerv-git-window'); return w.scrollWidth <= w.clientWidth; })()`,
          ),
        );
        await clean();
        await evaluate(`document.querySelector('nerv-git-window').scrollIntoView({ block: 'start' })`);
        await picture('git-history-narrow');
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
