// @ts-check
// F-174-T39: selected code goes to an agent's window from a file, a comparison and a job's changes, in Chrome (run
// `npm run build` first), in English and Italian. The terminal host is a stand-in, so no agent runs; the files, versions
// and changes are real ones of invented projects. `SHOTS=<folder>` keeps pictures, to lay beside the owner's
// coding-selection-1440.png and coding-selection-compare-1440.png.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { filesApart } from '../src/files.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { TERMINAL_AGENTS } from '../src/terminal-agents.ts';
import { Terminals } from '../src/terminals.ts';
import { compareApi } from '../src/version-compare-routes.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { at, onJobChanges } from './fixtures/job-changes.mjs';
import { ownerSession } from './fixtures/owner-session.ts';

const WORDS = {
  en: {
    send: 'Send to…',
    asks: 'asks you something: answer there first',
    lines: '3 lines. Claude Code and Codex send it to their cloud. Only known kinds of secrets are hidden.',
    done: 'Pasted in Claude Code · relay, not sent.',
    pasted: 'Pasted from the selection, not sent. Add your question and press Enter.',
  },
  it: {
    send: 'Manda a…',
    asks: 'ti chiede qualcosa: rispondi prima lì',
    lines: '3 righe. Claude Code e Codex lo mandano al loro cloud. Si nascondono solo i tipi di segreti conosciuti.',
    done: 'Incollato in Claude Code · relay, non inviato.',
    pasted: 'Incollato dalla selezione, non inviato. Aggiungi la tua domanda e premi Invio.',
  },
};
const posix = { timeout: 240000, skip: process.platform === 'win32' };
const DUE = Array.from({ length: 14 }, (_, i) => `export const day${i + 1} = ${i + 1};`).join('\n') + '\n';

/** Claude Code and Codex, which asks something, and a plain shell, on a stand-in host. */
function agents(/** @type {string} */ relay) {
  /** What NERV wrote to each terminal, by its id; a paste ends its lines with CR, as Enter does. @type {Map<string, string>} */
  const typed = new Map();
  /** The agents whose command NERV typed. @type {string[]} */
  const started = [];
  const terminals = new Terminals({
    env: { SHELL: '/bin/sh', HOME: relay, PATH: '/usr/bin:/bin' },
    folders: () => [{ id: 'relay', label: 'relay', path: relay, repo: relay }],
    find: (asked, what) =>
      /** @type {Promise<string>} */ (
        filesApart(what, { home: relay, projects: [{ id: 'relay', label: 'relay', path: relay }], denied: [] }, asked)
      ),
    record: { open: async () => 'sortie', close: async () => {} },
    selection: async () => {},
    guard: (command) => command,
    codex: (_worktree, _repo, command = []) => command,
    hasProgram: () => true,
    commands: { used: async () => TERMINAL_AGENTS.map((a) => a.line), use: async () => {} },
    startHost: (hear) => ({
      send: (m) => {
        if (m.type === 'input' && started.includes(m.id)) typed.set(m.id, (typed.get(m.id) ?? '') + String(m.data));
        else if (m.type === 'input') {
          started.push(m.id);
          const agent = String(m.data).includes('codex') ? 'codex' : 'claude';
          hear({ type: 'front', id: m.id, name: agent });
          if (agent === 'codex')
            hear({ type: 'data', id: m.id, data: Buffer.from('\x1b]9;Codex wants to edit due.ts\x07') });
        } else if (m.type === 'open')
          queueMicrotask(() => {
            hear({ type: 'opened', id: m.id });
            hear({ type: 'data', id: m.id, data: Buffer.from('\x1b[?2004hready> ') });
          });
      },
      stop: async () => hear({ type: 'gone' }),
    }),
  });
  /** Opens the three windows and gives Claude Code's id. */
  const open = async (/** @type {string} */ origin, /** @type {string} */ token) => {
    const session = await ownerSession(origin, token);
    const ids = [];
    for (const agent of ['claude', 'codex', undefined]) {
      const answer = await fetch(origin + '/api/terminals', {
        method: 'POST',
        headers: { 'authorization': `Bearer ${session}`, 'content-type': 'application/json' },
        body: JSON.stringify({ folder: 'relay', ...(agent && { agent }) }),
      });
      ids.push((await answer.json()).id);
    }
    while (started.length < 2) await new Promise((done) => setTimeout(done, 20));
    return /** @type {string} */ (ids[0]);
  };
  return { terminals, typed, open };
}

/** What the owner does with the bar of the code view at `view`. */
function bar(/** @type {any} */ { page, evaluate, until }, /** @type {'en' | 'it'} */ lang) {
  const W = WORDS[lang];
  /** Where the owner selected last: other code keeps its own bar. */
  let view = '';
  const all = (/** @type {string} */ id) =>
    `[...document.querySelectorAll(${JSON.stringify(`${view} nerv-selection-send [data-testid="${id}"]`)})]`;
  const text = (/** @type {string} */ id) => evaluate(`${all(id)}.map((x) => x.textContent.trim()).join()`);
  const key = async (/** @type {string} */ name, /** @type {number} */ code, text = '') => {
    for (const type of ['keyDown', 'keyUp'])
      await page('Input.dispatchKeyEvent', {
        type,
        key: name,
        code: name,
        windowsVirtualKeyCode: code,
        ...(text && type === 'keyDown' && { text }),
      });
  };
  return {
    all,
    text,
    key,
    /** Drags over the line numbers `from` to `to` in the code view `at`; `side`: one of its two editors. */
    async select(
      /** @type {string} */ at,
      /** @type {string} */ side,
      /** @type {number} */ from,
      /** @type {number} */ to,
      touch = false,
    ) {
      view = at;
      const editor = `${at} ${side}`;
      const number = (/** @type {number} */ n) =>
        `[...document.querySelectorAll(${JSON.stringify(editor + ' .margin .line-numbers')})].find((x) => x.textContent.trim() === '${n}')`;
      await until(`!!${number(from)} && !!${number(to)}`, 20000);
      await evaluate(`${number(from)}.scrollIntoView({ block: 'center' })`);
      await new Promise((done) => setTimeout(done, 300));
      const spot = (/** @type {number} */ n) =>
        evaluate(
          `(() => { const r = ${number(n)}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
        );
      if (touch) {
        for (const n of [from, to]) {
          await page('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await spot(n)] });
          await page('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await new Promise((done) => setTimeout(done, 400));
        }
      } else {
        const [a, b] = [await spot(from), await spot(to)];
        const mouse = (/** @type {string} */ type, /** @type {object} */ where) =>
          page('Input.dispatchMouseEvent', { type, ...where, button: 'left', buttons: 1, clickCount: 1 });
        await mouse('mousePressed', a);
        await mouse('mouseMoved', b);
        await mouse('mouseReleased', b);
      }
      await until(`${all('se-open')}.length === 1`, 10000);
      assert.equal(await text('se-open'), W.send);
    },
    /** Opens the list and checks it. */
    async list(/** @type {string} */ what) {
      await evaluate(`${all('se-open')}[0].querySelector('button').click()`);
      await until(`${all('se-window')}.length > 0`, 10000);
      assert.deepEqual(
        await evaluate(`${all('se-window')}.map((x) => [x.textContent.trim(), x.querySelector('button').disabled])`),
        [
          ['Claude Code · relay', false],
          ['Codex · relay', true],
        ],
        'no plain shell, and not the one that asks',
      );
      assert.equal(await text('se-shut'), W.asks);
      assert.equal(await text('se-where'), W.lines);
      assert.ok(
        await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
        `no sideways scroll: ${what}`,
      );
      await evaluate(AXE_SOURCE);
      assert.deepEqual(
        await evaluate(axeRun('nerv-selection-send', { 'nerv-selection-send': 'measured below' })),
        { violations: [], undecided: [] },
        what,
      );
      assert.deepEqual(await evaluate(textContrast('nerv-selection-send')), [], what);
    },
    async paste() {
      await evaluate(`${all('se-window')}[0].querySelector('button').click()`);
      await until(`${all('se-note')}.some((x) => x.textContent.trim() === ${JSON.stringify(W.done)})`, 10000);
    },
  };
}

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`selected lines of a file and of a comparison go to an agent's window (${language})`, posix, async () => {
    const W = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-selection-'));
    const web = join(root, 'web');
    cpSync(resolve('dist/web/browser'), web, { recursive: true });
    const relay = join(root, 'relay');
    const git = (/** @type {string[]} */ ...args) =>
      execFileSync('git', ['-C', relay, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args]);
    mkdirSync(relay);
    git('init', '-q', '-b', 'main');
    writeFileSync(join(relay, 'due.ts'), DUE);
    git('add', '-A');
    git('commit', '-qm', 'start');
    git('switch', '-qc', 'fix');
    writeFileSync(join(relay, 'due.ts'), DUE.replace('day3 = 3', 'day3 = 33'));
    git('commit', '-qam', 'fix');
    const store = new Store(':memory:', undefined, { home: root });
    const compare = compareApi(
      () => [{ id: 'relay', localPath: relay, defaultBranch: 'main' }],
      async () => async () => undefined,
    );
    Object.assign(store, { compare: () => compare });
    const { terminals, typed, open } = agents(relay);
    const token = 'k'.repeat(32);
    const place = { id: 'relay', label: 'relay', path: relay, repo: relay };
    const server = makeServer(store, token, {
      webRoot: web,
      language,
      timeZone: 'Europe/Rome',
      terminals,
      files: () => ({ home: root, projects: [place], denied: [] }),
      fileSaves: { record: async () => 'saved' },
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      const claude = await open(origin, token);
      await browser(async (/** @type {any} */ tab) => {
        const { page, evaluate, until, errors } = tab;
        const b = bar(tab, language);
        const shot = async (/** @type {string} */ name) => {
          if (!process.env.SHOTS) return;
          await new Promise((done) => setTimeout(done, 800));
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(process.env.SHOTS, `${name}-${language}.png`), Buffer.from(data, 'base64'));
        };
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        await until(`document.querySelectorAll('nerv-terminal-window').length > 0`, 30000);
        await evaluate(`document.querySelector('[data-testid="tm-files"] button').click()`);
        const row = (/** @type {string} */ name) =>
          `[...document.querySelectorAll('[data-testid="fw-tree"] [role="treeitem"]')].find((r) => r.querySelector('.bx-sr-only').textContent === '${name}')`;
        await until(`!!${row('relay')}`, 15000);
        if (!(await evaluate(`!!${row('due.ts')}`))) await evaluate(`${row('relay')}.click()`);
        await until(`!!${row('due.ts')}`, 10000);
        await evaluate(`${row('due.ts')}.click()`);

        await until(`!!document.querySelector('[data-testid="fv-code"] .view-line')`, 20000);
        await shot('selection-file');
        await b.select('[data-testid="fv-code"]', '', 3, 5);
        assert.equal(await b.text('se-window'), '', 'closed until asked');
        await b.list('a file');
        await shot('selection-list');
        // Escape closes the list, and keeps the lines and the bar.
        await evaluate(`${b.all('se-window')}[0].querySelector('button').focus()`);
        await b.key('Escape', 27);
        await until(`${b.all('se-window')}.length === 0`, 5000);
        assert.equal(await evaluate(`document.activeElement.closest('[data-testid]').dataset.testid`), 'se-open');
        assert.equal(typed.size, 0, 'nothing yet');
        // By keyboard: Enter opens the list, Tab goes to the window, Enter pastes.
        await b.key('Enter', 13, '\r');
        await until(`${b.all('se-window')}.length === 2`, 10000);
        await b.key('Tab', 9);
        assert.equal(await evaluate(`document.activeElement.closest('[data-testid]').dataset.testid`), 'se-window');
        await b.key('Enter', 13, '\r');
        const pasted = `[...document.querySelectorAll('[data-testid="tm-pasted"]')].map((x) => x.textContent.trim()).filter(Boolean)`;
        await until(`${pasted}.length === 1`, 10000);
        assert.deepEqual(await evaluate(pasted), [W.pasted]);
        assert.equal(
          typed.get(claude)?.replaceAll('\r', '\n'),
          '\x1b[200~due.ts, lines 3 to 5\nfolder relay, as on disk\n' +
            'export const day3 = 33;\nexport const day4 = 4;\nexport const day5 = 5;\n\x1b[201~',
        );
        assert.deepEqual([...typed.keys()], [claude]);
        const prompt = `document.activeElement.closest('[data-terminal]')?.dataset.terminal`;
        await until(`${prompt} === ${JSON.stringify(claude)}`, 10000);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(textContrast('[data-testid="tm-pasted"]')), []);
        await shot('selection-pasted');
        // The owner's Enter ends the note.
        await b.key('Enter', 13, '\r');
        await until(`${pasted}.length === 0`, 10000);
        typed.clear();

        // A comparison: the left side is the text before.
        await evaluate(`document.querySelector('[data-testid="vc-open"] button').click()`);
        await until(`!!document.querySelector('nerv-compare-view .editor.original .view-line')`, 30000);
        await b.select('nerv-compare-view', '.editor.original', 2, 4);
        await b.list('a comparison');
        await shot('selection-compare');
        await b.paste();
        assert.match(
          typed.get(claude)?.replaceAll('\r', '\n') ?? '',
          /^\x1b\[200~due\.ts, lines 2 to 4\nleft side: .*commit [0-9a-f]{7}\ncompared with: .+\nexport const day2 = 2;\nexport const day3 = 3;\nexport const day4 = 4;\n\x1b\[201~$/,
        );
        assert.deepEqual(errors, []);
      });
    } finally {
      await terminals.stop();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`selected lines of a job's changes go to an agent's window, also on a phone (${language})`, posix, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-selection-job-'));
    const { terminals, typed, open } = agents(root);
    /** @type {string | undefined} */
    let claude;
    try {
      await onJobChanges(
        language,
        async ({ page, evaluate, until, press, file, tab, li, origin, token, wide }) => {
          claude ??= await open(origin, token);
          const b = bar({ page, evaluate, until }, language);
          await press(`${tab}:nth-child(2)`);
          await until(`document.querySelectorAll(${JSON.stringify(`${li} .file`)}).length === 7`, 15000);
          const sort = file(at('src/reminders/sort.ts'));
          await press(`${sort} .file`);
          await until(`!!document.querySelector(${JSON.stringify(`${sort} .editor.modified .view-line`)})`, 30000);
          await b.select(sort, '.editor.modified', 5, 7, !wide);
          await b.list(wide ? 'changes' : 'changes on a phone');
          if (process.env.SHOTS) {
            const { data } = await page('Page.captureScreenshot', { format: 'png' });
            writeFileSync(
              join(process.env.SHOTS, `selection-job-${wide ? 1440 : 390}-${language}.png`),
              data,
              'base64',
            );
          }
          await b.paste();
          assert.match(
            typed.get(claude)?.replaceAll('\r', '\n') ?? '',
            /^\x1b\[200~src\/reminders\/sort\.ts, lines 5 to 7\nright side: coding job \S+, commit [0-9a-f]{7}\ncompared with: before the job, commit [0-9a-f]{7}\nexport const sorted/,
          );
          typed.clear();
        },
        { terminals },
      );
    } finally {
      await terminals.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
