// @ts-check
// F-174-T33: Compare on /coding in Chrome (run `npm run build` first), in English and Italian: a worktree against main
// as last fetched, the files that differ, one opened to its two texts, other versions found by typing, a commit by its
// number, and each state in words: reading, no difference, too large, not read, gone, busy, too slow, changed meanwhile, always changing;
// 1440 and 390 px, axe clean; its place below the jobs and a terminal, clear of the chat button, and its own button on
// the first screen. The comparison is the real one, on an invented repository. With COMPARE_SHOTS=<folder> it keeps a
// picture of each, to lay beside the owner's coding-selection-compare-1440.png.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readTerminalLayout, saveTerminalLayout, usedCommands, useCommand } from '../src/terminal-layout.ts';
import { Terminals } from '../src/terminals.ts';
import { compareApi } from '../src/version-compare-routes.ts';
import { CompareError } from '../src/version-compare.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const NO_FINDINGS = { violations: [], undecided: [] };
const MEASURED = {
  'bx-code-view': 'test/dashboard-theme.test.ts measures each code colour on each tint, in every theme',
  'li:has(bx-code-view) ~ li':
    'the list with every file closed is measured: the editor has a layer 16 million px high, cut off, that axe counts here',
};
const SHOTS = process.env.COMPARE_SHOTS;
const TOKEN = 'ghp_inventedINVENTED0123456789ABCD';
const WORDS = {
  en: {
    open: 'Compare',
    title: 'Compare · 𖣂 NERV',
    main: /^main \(fetched \d+ \w+ \d\d:\d\d\)$/,
    ways: ['what this branch added since it split off', 'everything that differs'],
    sum: '9 files differ · +20,004 −4',
    everything: '10 files differ · +20,004 −5',
    files: [
      'assets/logo.png new · binary · 3 B',
      'config/keys.txt +1 −1',
      'data/big.txt new · too large · 293 KB +20,000 −0',
      'docs/plan.md deleted +0 −1',
      'local.cfg changed or deleted, but Git was told not to look at it · 13 B',
      'src/reminders/due.ts +2 −2',
      'src/reminders/list.ts was src/list.ts +0 −0',
      'assets/model.dat new, not in Git yet · contents not compared · 9 B',
      'src/new.ts new, not in Git yet +1 −0',
    ],
    views: ['Side by side', 'Inline', 'Original', 'Modified'],
    secret: 'These two texts look the same: they differ only in a hidden secret value.',
    same: 'The text is the same.',
    large: 'Too large to show here (293 KB, over 256 KB).',
    binary: 'A binary file (3 B): there is no text to compare.',
    filter: 'Kept with Git LFS or another filter: its contents are not compared.',
    assumed: 'Changed or deleted on disk, but Git was told not to look at it in this worktree: it is not compared.',
    ignored: 'Ignored files are not shown.',
    none: 'No difference.',
    empty: 'No version with this name',
    wrong: 'A commit number has 7 to 64 digits, 0 to 9 and a to f.',
    comparing: 'Comparing…',
    gone: 'One of these versions is no longer there. Choose another one, or read the versions again.',
    busy: 'NERV is comparing other versions. Try again in a moment.',
    slow: 'The comparison took too long, so NERV stopped it. Choose two versions that are closer.',
    limits: [
      'The first 9 of 812 files are listed.',
      'Not read in the time or size NERV allows: 7 files. Their lines are not counted.',
    ],
    moved: 'These versions changed meanwhile: NERV compared them again.',
    restless: 'This folder keeps changing, so NERV stopped. Compare again when it is still.',
    failed: 'This file cannot be read now.',
    lost: 'src/new.ts is no longer among the files that differ.',
    sides: 'This project’s versions cannot be read now.',
    noProjects: 'No project to compare: NERV has no coding projects set up.',
  },
  it: {
    open: 'Confronta',
    title: 'Confronto · 𖣂 NERV',
    main: /^main \(scaricato \d+ \w+ \d\d:\d\d\)$/,
    ways: ['aggiunte di questo ramo dal distacco', 'tutto ciò che è diverso'],
    sum: '9 file diversi · +20.004 −4',
    everything: '10 file diversi · +20.004 −5',
    files: [
      'assets/logo.png nuovo · binario · 3 B',
      'config/keys.txt +1 −1',
      'data/big.txt nuovo · troppo grande · 293 KB +20.000 −0',
      'docs/plan.md cancellato +0 −1',
      'local.cfg cambiato o cancellato, ma Git ha l’ordine di non guardarlo · 13 B',
      'src/reminders/due.ts +2 −2',
      'src/reminders/list.ts prima src/list.ts +0 −0',
      'assets/model.dat nuovo, non ancora in Git · contenuto non confrontato · 9 B',
      'src/new.ts nuovo, non ancora in Git +1 −0',
    ],
    views: ['Affiancate', 'In linea', 'Originale', 'Modificato'],
    secret: 'I due testi sembrano uguali: è diverso solo un valore segreto nascosto.',
    same: 'Il testo è uguale.',
    large: 'Troppo grande da mostrare qui (293 KB, oltre 256 KB).',
    binary: 'Un file binario (3 B): non c’è testo da confrontare.',
    filter: 'Conservato con Git LFS o un altro filtro: il contenuto non è confrontato.',
    assumed:
      'Cambiato o cancellato sul disco, ma in questa cartella Git ha l’ordine di non guardarlo: non è confrontato.',
    ignored: 'I file ignorati non sono mostrati.',
    none: 'Nessuna differenza.',
    empty: 'Nessuna versione con questo nome',
    wrong: 'Il numero di un commit ha da 7 a 64 cifre, da 0 a 9 e da a ad f.',
    comparing: 'Confronto…',
    gone: 'Una di queste versioni non c’è più. Scegline un’altra o rileggi le versioni.',
    busy: 'NERV sta confrontando altre versioni. Riprova tra poco.',
    slow: 'Il confronto richiedeva troppo tempo e NERV l’ha fermato. Scegli due versioni più vicine.',
    limits: [
      'Sono elencati i primi 9 file di 812.',
      'Non letti nel tempo o nella dimensione che NERV concede: 7 file. Le loro righe non sono contate.',
    ],
    moved: 'Queste versioni sono cambiate nel frattempo: NERV le ha confrontate di nuovo.',
    restless: 'Questa cartella continua a cambiare, quindi NERV si è fermato. Confronta di nuovo quando è ferma.',
    failed: 'Questo file non si legge ora.',
    lost: 'src/new.ts non è più tra i file diversi.',
    sides: 'Le versioni di questo progetto non si leggono ora.',
    noProjects: 'Nessun progetto da confrontare: NERV non ha progetti di codice configurati.',
  },
};

const write = (folder, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
};
const list = Array.from({ length: 12 }, (_, i) => `export const part${i} = ${i};\n`).join('');

/** main was fetched, `f-900-t05` split off before its last commit and has changes that are not committed. */
function project(root) {
  const repo = join(root, 'nerv');
  const git = (folder, ...args) =>
    execFileSync('git', ['-C', folder, ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();
  const save = (folder, words) => {
    git(folder, 'add', '-A');
    git(folder, 'commit', '-qm', words);
  };
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [key, value] of Object.entries({
    'user.name': 'Test',
    'user.email': 'test@example.invalid',
    'commit.gpgSign': 'false',
    'core.autocrlf': 'false',
    'maintenance.auto': 'false',
  }))
    git(repo, 'config', key, value);
  write(repo, {
    'src/reminders/due.ts':
      'export function dueDay(r: Reminder) {\n  const day = r.due.slice(0, 10);\n  return day;\n}\n',
    'src/list.ts': list,
    'docs/plan.md': 'The plan\n',
    'config/keys.txt': `key ${TOKEN}\n`,
    'local.cfg': 'one\n',
  });
  save(repo, 'start');
  const start = git(repo, 'rev-parse', 'HEAD');
  const lane = join(root, 'nerv.worktrees', 'f-900-t05');
  git(repo, 'worktree', 'add', '-q', '-b', 'f-900-t05', lane);
  write(repo, { 'later.txt': 'main goes on\n' });
  save(repo, 'main goes on');
  const origin = join(root, 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', repo, origin]);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'fetch', '-q', 'origin');
  write(lane, {
    'src/reminders/due.ts':
      'export function dueDay(r: Reminder, zone: string) {\n  const day = dayIn(r.due, zone);\n  return day;\n}\n',
    'config/keys.txt': `key ${TOKEN.replace('ABCD', 'WXYZ')}\n`,
    'data/big.txt': 'a line of data\n'.repeat(20_000),
    'assets/logo.png': Buffer.from([0, 1, 2]),
    'src/reminders/list.ts': list,
  });
  for (const gone of ['src/list.ts', 'docs/plan.md']) rmSync(join(lane, gone));
  save(lane, 'The due day follows the zone');
  write(lane, {
    'assets/model.dat': 'weights!\n',
    'src/new.ts': 'export const fresh = 1;\n',
    'local.cfg': 'two and more\n',
  });
  mkdirSync(join(repo, '.git', 'info'), { recursive: true });
  writeFileSync(join(repo, '.git', 'info', 'attributes'), '*.dat filter=lfs\n');
  git(lane, 'update-index', '--assume-unchanged', 'local.cfg');
  return { lane, start, allowed: { id: 'nerv', localPath: repo, defaultBranch: 'main' } };
}

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`two versions of a project are compared on the Coding page (${language})`, { timeout: 360000 }, async () => {
    const W = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-compare-web-'));
    const web = join(root, 'web');
    cpSync(resolve('dist/web/browser'), web, { recursive: true });
    const { lane, start, allowed } = project(root);
    const store = new Store(join(root, 'nerv.db'), undefined, { home: root });
    let entries = 0;
    const real = compareApi(
      () => [allowed, { ...allowed, id: 'bricks' }],
      async () => {
        entries++;
        return async () => undefined;
      },
    );
    // What the service does for a moment instead: refuse, wait, or give another answer.
    /** @type {{ projects?: string[], sides?: boolean, status?: 404 | 503 | 504, wait?: Promise<void>, over?: object, writing?: boolean, file?: 404, texts?: object }} */
    const gate = {};
    let asked = 0;
    // The real answers, each worked out once until the test changes the worktree: git takes seconds for the same again.
    let changes = 0;
    const known = new Map();
    const once = async (get, ...request) => {
      const key = JSON.stringify([changes, ...request]);
      if (!known.has(key)) known.set(key, await get());
      return known.get(key);
    };
    const change = (files) => {
      write(lane, files);
      changes++;
    };
    const remove = (path) => {
      rmSync(join(lane, path));
      changes++;
    };
    /** @type {import('../src/version-compare-routes.ts').CompareApi} */
    const api = {
      ...real,
      projects: () => gate.projects ?? real.projects(),
      sides: async (repo) => {
        if (gate.sides) throw new CompareError(409, 'invented');
        return once(() => real.sides(repo), 'sides', repo);
      },
      versions: async (repo, request, after) => {
        asked++;
        const { status, over, wait } = gate;
        await wait;
        if (status) throw new CompareError(status, 'invented');
        const comparison = {
          ...(await once(() => real.versions(repo, request, after), 'versions', repo, request)),
          ...over,
        };
        // A job that writes all the time.
        if (gate.writing) change({ 'src/new.ts': `export const fresh = ${asked + 1000};\n` });
        return comparison;
      },
      file: async (repo, request) => {
        if (gate.file) throw new CompareError(gate.file, 'invented');
        return { ...(await once(() => real.file(repo, request), 'file', repo, request)), ...gate.texts };
      },
    };
    Object.assign(store, {
      compare: () => api,
      codingJobList: async () => [],
      liveIndexGraph: () => ({ state: 'ready', graph: { repos: [{ id: 'nerv', emoji: '𖣂', label: 'NERV' }] } }),
    });
    // A stand-in for the terminals, so the page has both its columns; no shell runs.
    const terminals = new Terminals({
      folders: () => [{ id: 'home', label: '~', path: root }],
      codex: (_tree, _repo, command = []) => command,
      commands: { used: async () => usedCommands(store.db), use: async (line) => useCommand(store.db, line) },
      hasProgram: () => true,
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: {
        read: async (device) => readTerminalLayout(store.db, device),
        save: async (device, windows) => saveTerminalLayout(store.db, device, windows),
      },
      mains: { mains: async () => new Map(), moved: async () => [] },
      guard: (command) => command,
      installed: () => true,
      startHost: (hear) => ({
        send: (m) =>
          queueMicrotask(() => {
            if (m.type === 'endAll') return;
            const { type, id } = m;
            if (type === 'open') {
              hear({ type: 'opened', id });
              hear({ type: 'data', id, data: Buffer.from('ready> ') });
            } else if (type === 'close') hear({ type: 'exit', id, code: 0 });
          }),
        stop: async () => hear({ type: 'gone' }),
      }),
    });
    const token = 'v'.repeat(32);
    const server = makeServer(store, token, { webRoot: web, language, timeZone: 'Europe/Rome', terminals });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const tidy = `.replace(/\\s+/g, ' ').trim()`;
    const at = (id) => `nerv-compare-view [data-testid="${id}"]`;
    const text = (sel) => `(document.querySelector(${JSON.stringify(sel)})?.innerText ?? '')${tidy}`;
    const texts = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.innerText${tidy})`;
    const value = (sel) => `document.querySelector(${JSON.stringify(sel + ' input')})?.value ?? ''`;
    const code = `[...document.querySelectorAll('nerv-compare-view .view-line')].map((e) => e.textContent.replace(/\\u00a0/g, ' ')).join('\\n')`;
    const rows = `${at('vc-files')} .file`;
    const place = (path) => W.files.findIndex((f) => f.startsWith(path));
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        let width = 1440;
        /** @param {number} to */
        const size = async (to) => {
          width = to;
          const wide = to === 1440;
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: wide ? 900 : 844,
            deviceScaleFactor: 2,
            mobile: !wide,
          });
        };
        const press = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
        // F-130-T22: on a wide screen the page's own part scrolls under the bar.
        const scroller = `(document.querySelector('nerv-dashboard.fits > main') ?? document.scrollingElement)`;
        /** The window's title has the focus and stands at the top of what scrolls. */
        const titled = `document.activeElement.id === 'vc-title' && ((top) => top >= 0 && top < 40)(document.activeElement.getBoundingClientRect().top - Math.max(0, ${scroller}.getBoundingClientRect().top))`;
        const shot = async (name) => {
          if (!SHOTS) return;
          mkdirSync(SHOTS, { recursive: true });
          await new Promise((done) => setTimeout(done, 1200));
          const { cssContentSize: size } = await page('Page.getLayoutMetrics');
          const taken = await page('Page.captureScreenshot', {
            format: 'png',
            captureBeyondViewport: true,
            clip: { x: 0, y: 0, width, height: size.height, scale: 1 },
          });
          writeFileSync(
            join(SHOTS, `built-compare-${name}-${width}-${language}.png`),
            Buffer.from(taken.data, 'base64'),
          );
        };
        const signIn = async () => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
          await until(`${text('[data-testid="vc-open"]')} === ${JSON.stringify(W.open)}`, 30000);
        };
        for (const to of [1440, 390]) {
          const wide = to === 1440;
          await size(to);
          const file = (path) => press(`${at('vc-files')} > li:nth-child(${place(path) + 1}) .file`);
          /** Waits until the text is there; a wrong one is shown as it is. */
          const says = async (what, words) => {
            await until(`${what}.startsWith(${JSON.stringify(words)})`, 15000).catch(async (e) => {
              assert.equal(await evaluate(what), words, e.message.slice(0, 200));
            });
          };
          const sum = (words) => says(text(at('vc-sum')), words);
          const noted = (words) => says(text(at('vc-note')), words);
          const key = async (name) => {
            for (const type of ['keyDown', 'keyUp'])
              await page('Input.dispatchKeyEvent', {
                type,
                ...(name === 'Enter' && { text: '\r' }),
                key: name,
                code: name,
                windowsVirtualKeyCode: { Enter: 13, Tab: 9, ArrowDown: 40 }[name],
              });
          };
          /** Types into a version's field as the owner does, and takes the first that is found. */
          const type = async (side, words, found = true) => {
            await evaluate(
              `(() => { const i = document.querySelector(${JSON.stringify(at(side) + ' input')}); i.focus(); i.select(); })()`,
            );
            await page('Input.insertText', { text: words });
            // Enter takes the marked option of the list as drawn, which follows the typing a frame later.
            if (found)
              await until(
                `(document.getElementById(document.querySelector(${JSON.stringify(at(side) + ' input')}).getAttribute('aria-activedescendant'))?.innerText ?? '').toLowerCase().includes(${JSON.stringify(words.toLowerCase())})`,
                5000,
              );
          };
          const fits = async (what) => {
            assert.ok(
              await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
              `no sideways scroll at ${width} px: ${what}`,
            );
            await evaluate(`(async () => {
                const drawn = () => [...document.querySelectorAll('.view-lines')].map((e) => e.innerHTML).join();
                for (let was = null, now = drawn(); was !== now; was = now, now = drawn()) await new Promise((done) => setTimeout(done, 500));
              })()`);
            // At the page's end nothing lies under the chat button, which floats over the rows elsewhere.
            await evaluate(`${scroller}.scrollTo(0, ${scroller}.scrollHeight)`);
            await evaluate(AXE_SOURCE);
            assert.deepEqual(
              await evaluate(axeRun('nerv-compare-panel', MEASURED)),
              NO_FINDINGS,
              `axe ${width} px: ${what}`,
            );
          };
          await signIn();
          assert.equal(await evaluate(`!!document.querySelector('nerv-compare-view')`), false, 'closed until asked');

          // It opens with the worktree against main as last fetched, what the branch added.
          await press('[data-testid="vc-open"] button');
          await sum(W.sum);
          await until(titled, 5000);
          await until(`${text('#vc-title')} === ${JSON.stringify(W.title)}`, 10000);
          assert.match(await evaluate(value(at('vc-from'))), W.main);
          assert.equal(await evaluate(value(at('vc-to'))), 'f-900-t05');
          assert.deepEqual(await evaluate(texts(rows)), W.files);
          assert.deepEqual(await evaluate(texts(`${at('vc-way')} option`)), W.ways);
          assert.ok((await evaluate(text(at('vc-sum')))).endsWith(W.ignored), W.ignored);
          // A name is never broken to make room for the words beside it.
          assert.ok(
            await evaluate(
              `[...document.querySelectorAll('nerv-compare-view .path')].every((e) => e.getClientRects().length === 1 && e.offsetHeight < 26)`,
            ),
            'names in one line',
          );

          // Beside the list the first file with a text is open; on the phone the list comes first and a file opens under its row.
          if (wide)
            await until(`${text('nerv-compare-view nerv-file-view .note')} === ${JSON.stringify(W.secret)}`, 15000);
          else {
            assert.equal(await evaluate(`document.querySelectorAll('${rows}[aria-expanded=true]').length`), 0);
            await fits('the list');
            await shot('list');
          }
          await file('src/reminders/due.ts');
          await until(`${code}.includes('dayIn')`, 30000);
          const tabs = 'nerv-compare-view nerv-file-view [role=tab]';
          assert.deepEqual(await evaluate(texts(tabs)), wide ? W.views : W.views.slice(1));
          assert.equal(await evaluate(`!!document.querySelector('${at('vc-shown')}')`), wide);
          await fits('a file open');
          await shot('file');
          // At the end of the page the chat button leaves the last row free.
          assert.equal(
            await evaluate(`(() => {
              ${scroller}.scrollTo(0, ${scroller}.scrollHeight);
              const last = [...document.querySelectorAll('${rows}')].at(-1);
              const { right, top, height } = last.getBoundingClientRect();
              return last.contains(document.elementFromPoint(right - 12, top + height / 2));
            })()`),
            true,
            `the last row is free at ${width} px`,
          );
          await press(`${tabs}:nth-child(${wide ? 3 : 2})`);
          await until(`${code}.includes('slice') && !${code}.includes('dayIn')`, 10000);
          await evaluate(`localStorage.removeItem('nerv.code.view')`);
          // The rest once in each language, and Italian on the phone, where its long words matter: it takes a while.
          if (wide === (language === 'it')) continue;

          // What has no text to compare says why; a hidden secret is said and never shown.
          for (const [path, words] of [
            ['assets/logo.png', W.binary],
            ['assets/model.dat', W.filter],
            ['data/big.txt', W.large],
            ['local.cfg', W.assumed],
          ]) {
            await file(path);
            await noted(words);
          }
          // Quick clicks through the list end at the last file, with no refusal of the owner's own reads.
          for (const path of ['src/new.ts', 'docs/plan.md', 'src/reminders/due.ts', 'data/big.txt', 'local.cfg'])
            await file(path);
          await noted(W.assumed);
          await file('config/keys.txt');
          await until(`${text('nerv-compare-view nerv-file-view .note')} === ${JSON.stringify(W.secret)}`, 10000);
          await file('src/reminders/list.ts');
          await until(`${text('nerv-compare-view nerv-file-view .note')} === ${JSON.stringify(W.same)}`, 10000);
          assert.ok(!(await evaluate('document.documentElement.outerHTML')).includes('ghp_'));

          // Everything that differs also has what main did since.
          await evaluate(
            `(() => { const s = document.querySelector('${at('vc-way')} select'); s.value = 'everything'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
          );
          await sum(W.everything);
          assert.ok((await evaluate(texts(rows))).some((f) => f.startsWith('later.txt')));

          // Swap turns new into deleted.
          await press(`${at('vc-swap')} button`);
          await until(`${value(at('vc-from'))} === 'f-900-t05'`, 10000);
          await until(
            `${texts(rows)}.some((f) => f === 'docs/plan.md ${language === 'en' ? 'new' : 'nuovo'} +1 −0')`,
            15000,
          );
          await press(`${at('vc-swap')} button`);
          await sum(W.everything);

          // A version is found by typing, with the keyboard alone.
          await type('vc-to', 'nothing like it', false);
          await until(`${text(at('vc-to'))}.includes(${JSON.stringify(W.empty)})`, 5000);
          await type('vc-to', 'origin/main');
          await key('Enter');
          await sum(W.none);
          await fits('no difference');
          await shot('none');

          // A commit, by its number.
          await type('vc-from', 'commit');
          await key('Enter');
          await until(`!!document.querySelector('#vc-commit')`, 5000);
          await evaluate(`document.querySelector('#vc-commit').focus()`);
          await page('Input.insertText', { text: 'HEAD~1' });
          await key('Enter');
          await until(`${text('nerv-compare-view form')}.includes(${JSON.stringify(W.wrong)})`, 5000);
          await fits('a wrong commit number');
          await evaluate(`document.querySelector('#vc-commit').select()`);
          await page('Input.insertText', { text: start.slice(0, 10) });
          await key('Enter');
          await until(`${value(at('vc-from'))} === 'commit ${start.slice(0, 10)}'`, 10000);
          await until(`${texts(rows)}.length === 1`, 15000);

          // While it compares it says so; choices made meanwhile end in one comparison more, not one each.
          let letGo = () => {};
          gate.wait = new Promise((done) => (letGo = () => done(undefined)));
          asked = 0;
          await press(`${at('vc-swap')} button`);
          await until(`${text(at('vc-sum'))} === ${JSON.stringify(W.comparing)}`, 5000);
          for (let i = 0; i < 4; i++) await press(`${at('vc-swap')} button`);
          await fits('comparing');
          await shot('comparing');
          delete gate.wait;
          letGo();
          await until(`${texts(rows)}.length === 1`, 15000);
          assert.ok(asked <= 2, `${asked} comparisons`);

          // What the service refuses, in words, with a way on.
          for (const [status, words] of /** @type {const} */ ([
            [503, W.busy],
            [504, W.slow],
            [404, W.gone],
          ])) {
            gate.status = status;
            await press(`${at('vc-swap')} button`);
            await sum(words);
          }
          await fits('a version that is gone');
          await shot('gone');
          delete gate.status;
          gate.sides = true;
          await press(`${at('vc-reload')} button`);
          await sum(W.sides);
          delete gate.sides;
          await press(`${at('vc-again')} button`);
          await until(`${texts(rows)}.length === 1`, 15000);

          // Limits that were reached, each with its number; and a worktree that changes while its list is shown.
          gate.over = { total: 812, unread: 7 };
          await press('[data-testid="vc-open"] button');
          await until(`!document.querySelector('nerv-compare-view')`, 5000);
          await press('[data-testid="vc-open"] button');
          await until(`${texts(rows)}.length === 9`, 15000);
          for (const words of W.limits) assert.ok((await evaluate(text(at('vc-sum')))).includes(words), words);
          await fits('limits');
          await shot('limits');
          delete gate.over;
          change({ 'src/new.ts': `export const fresh = ${width};\n` });
          // The pressed file opens, not the first; its row keeps the focus. The second comparison is not an entry of its own.
          const opened = `document.querySelector('${rows}.on .path')?.textContent`;
          const focused = `document.activeElement.querySelector?.('.path')?.textContent`;
          const due = `(${code}).includes('dayIn')`;
          const row = (path) => `document.querySelectorAll('${rows}')[${place(path)}]`;
          await evaluate(`${row('src/reminders/due.ts')}.focus()`);
          [asked, entries] = [0, 0];
          await key('Enter');
          await until(`${text(at('vc-sum'))}.includes(${JSON.stringify(W.moved)}) && ${due}`, 30000);
          assert.deepEqual([await evaluate(opened), await evaluate(focused)], Array(2).fill('src/reminders/due.ts'));
          assert.deepEqual([asked, entries], [1, 0], 'one comparison more, and no entry');

          // A folder that never stops changing: one try by itself, then words and a button, which tries once more.
          gate.writing = true;
          change({ 'src/new.ts': `export const fresh = ${width + 1};\n` });
          asked = 0;
          // Pressed as the owner does: with the mouse, on the phone with a finger.
          const { x, y } = await evaluate(
            `(${row('config/keys.txt')}.scrollIntoView({ block: 'center' }), (({ left, top, width, height }) => ({ x: left + width / 3, y: top + height / 2 }))(${row('config/keys.txt')}.getBoundingClientRect()))`,
          );
          if (wide)
            for (const type of ['mousePressed', 'mouseReleased'])
              await page('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
          else
            for (const [type, touchPoints] of [
              ['touchStart', [{ x, y }]],
              ['touchEnd', []],
            ])
              await page('Input.dispatchTouchEvent', { type, touchPoints });
          await noted(W.restless);
          assert.deepEqual([await evaluate(opened), await evaluate(focused)], Array(2).fill('config/keys.txt'));
          if (!wide)
            assert.equal(
              await evaluate(
                `document.querySelector('${at('vc-note')}').closest('li').querySelector('.path').textContent`,
              ),
              'config/keys.txt',
              'the words stand under the pressed row',
            );
          await new Promise((done) => setTimeout(done, 1500));
          assert.equal(asked, 1, 'it stopped');
          await fits('a folder that keeps changing');
          await shot('restless');
          await press(`${at('vc-then')} button`);
          await until(`${focused} === 'config/keys.txt'`, 5000);
          await noted(W.restless);
          assert.equal(asked, 2, 'one more');
          delete gate.writing;
          await press(`${at('vc-then')} button`);
          await until(`${text('nerv-compare-view nerv-file-view .note')} === ${JSON.stringify(W.secret)}`, 15000);
          assert.equal(await evaluate(opened), 'config/keys.txt');
          assert.ok(asked <= 3, `${asked} comparisons`);

          // The pressed file no longer differs: that is said, and no other opens in its place.
          remove('src/new.ts');
          await file('src/new.ts');
          await until(`${text(at('vc-sum'))}.includes(${JSON.stringify(W.lost)})`, 15000);
          assert.equal(await evaluate(opened), undefined);
          change({ 'src/new.ts': 'export const fresh = 1;\n' });

          // A file of a version that is gone: the versions can be read again from there.
          gate.file = 404;
          await file('config/keys.txt');
          await noted(W.failed);
          delete gate.file;
          await press(`${at('vc-then')} button`);
          await until(`${texts(rows)}.length === 9`, 15000);

          // Once, as neither width nor language matters.
          if (wide) {
            // 20,000 changed lines: the editor compares them in its worker, so the page does not stand still for those
            // seconds.
            {
              const many = (word) => ({
                text: Array.from({ length: 20000 }, (_, i) => word + i * 7).join('\n'),
                hidden: false,
              });
              gate.texts = { before: many('n'), after: many('o') };
              await evaluate(
                `(() => { let was = performance.now(); window.longest = 0; window.beat = setInterval(() => { const now = performance.now(); window.longest = Math.max(window.longest, now - was); was = now; }, 20); })()`,
              );
              await file('config/keys.txt');
              await until(`!!document.querySelector('nerv-compare-view .line-insert')`, 30000);
              const longest = await evaluate(`(clearInterval(window.beat), Math.round(window.longest))`);
              assert.ok(longest < 3500, `the page stood still for ${longest} ms`);
              delete gate.texts;
            }

            // A mark that turns the text round is written out in a name. Windows and git differ on such names on disk.
            if (process.platform !== 'win32') {
              const turned = 'src/invoice\u202etxt.exe';
              const afresh = async () => {
                for (let i = 0; i < 2; i++) await press(`${at('vc-swap')} button`);
              };
              change({ [turned]: 'x\n' });
              await afresh();
              await until(`${texts(rows)}.some((f) => f.startsWith('src/invoice[U+202E]txt.exe'))`, 15000);
              remove(turned);
              await afresh();
              await until(`${texts(rows)}.length === 9`, 15000);
            }

            // Enter held on Close closes, and the key's repeats do not open it again; the button gets the focus after.
            await evaluate(`document.querySelector('${at('vc-close')} button').focus()`);
            const enter = (type, autoRepeat = false) =>
              page('Input.dispatchKeyEvent', {
                type,
                autoRepeat,
                ...(type === 'keyDown' && { text: '\r' }),
                key: 'Enter',
                code: 'Enter',
                windowsVirtualKeyCode: 13,
              });
            await enter('keyDown');
            for (let i = 0; i < 12; i++) {
              await new Promise((done) => setTimeout(done, 40));
              await enter('keyDown', true);
              assert.equal(
                await evaluate(`!!document.querySelector('nerv-compare-view')`),
                false,
                `closed, repeat ${i}`,
              );
            }
            await enter('keyUp');
            await until(`!!document.activeElement.closest('[data-testid="vc-open"]')`, 5000);
            await press('[data-testid="vc-open"] button');
            await until(`${texts(rows)}.length === 9`, 15000);
          }

          // Close gives the focus back to the button; a base with no project says so.
          await press(`${at('vc-close')} button`);
          await until(
            `!document.querySelector('nerv-compare-view') && !!document.activeElement.closest('[data-testid="vc-open"]')`,
            5000,
          );
          gate.projects = [];
          await press('[data-testid="vc-open"] button');
          await sum(W.noProjects);
          await fits('no project');
          delete gate.projects;
        }
        // With a terminal open, last because it stays open: the button is on the first screen, in the row of the launch
        // buttons but apart from them, on the phone beside the "+"; the window stands below both columns, as wide as both.
        const box = (sel) =>
          evaluate(
            `(({ left, right, top, bottom }) => ({ left, right, top, bottom }))(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect())`,
          );
        const button = '[data-testid="vc-open"] button';
        for (const to of [1440, 390]) {
          const wide = to === 1440;
          await size(to);
          await signIn();
          if (wide) {
            await until(`!!document.querySelector('[data-testid="tm-open"] button:not(:disabled)')`, 15000);
            await press('[data-testid="tm-open"] button');
          }
          await until(
            `!!document.querySelector('[data-testid="tm-screen"] .xterm-rows')?.textContent.includes('ready>')`,
            30000,
          );
          await evaluate(`(document.activeElement.blur(), ${scroller}.scrollTo(0, 0))`);
          const place = await box(button);
          assert.ok(place.top >= 0 && place.bottom <= (wide ? 900 : 844) - 60, `on the first screen at ${width} px`);
          const beside = await box(`[data-testid="${wide ? 'tm-open' : 'tm-plus'}"] button`);
          assert.ok(Math.abs(beside.top - place.top) < 8, `in the row of the launch buttons at ${width} px`);
          const gap = place.left - beside.right;
          assert.ok(wide ? gap > 24 : gap > 0 && gap <= 16, `${gap} px from the button beside it at ${width} px`);
          await shot('button');
          // A little down the page, as an owner who scrolled; a picture may move the page, so after it.
          const from = await evaluate(
            `(document.querySelector('.coding').style.minHeight = '1800px', ${scroller}.scrollTo(0, 60), ${scroller}.scrollTop)`,
          );
          assert.ok(from > 0, 'scrolled');
          await press(button);
          await until(`${texts(rows)}.length === 9`, 30000).catch(async () => {
            assert.fail(`no list at ${width} px: ${await evaluate(text(at('vc-sum')))}`);
          });
          await until(titled, 5000);
          const [columns, panel] = [await box('.coding'), await box('nerv-compare-panel')];
          assert.ok(panel.top >= columns.bottom, `below the columns at ${width} px`);
          assert.deepEqual([panel.left, panel.right], [columns.left, columns.right], `as wide as both at ${width} px`);
          const aside = `document.getElementById('tm-windows').inert`;
          assert.equal(await evaluate(aside), wide, `the terminals' windows do not cover it at ${width} px`);
          await shot('terminal');
          await press(`${at('vc-close')} button`);
          await until(
            `!!document.activeElement.closest('[data-testid="vc-open"]') && !document.querySelector('nerv-compare-view')`,
            5000,
          );
          assert.equal(await evaluate(`${scroller}.scrollTop`), from, `back where the page was at ${width} px`);
          assert.equal(await evaluate(aside), false, `the windows are back at ${width} px`);
          // The button closes its window too.
          await press(button);
          await until(titled, 5000);
          await press(button);
          await until(`!document.querySelector('nerv-compare-view')`, 5000);
        }
        assert.deepEqual(errors, []);
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
