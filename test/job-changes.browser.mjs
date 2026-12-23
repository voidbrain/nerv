// @ts-check
// F-216-T04: the job panel's Changes and PR tabs on /coding in Chrome (run `npm run build` first), in English and
// Italian: the changed files with their counts, one opened to its code in four views, a new, a deleted, a binary and a
// too large one, a hidden value; the code editor is asked for only when a file opens; 1440 and 390 px, axe clean.
// Invented files in a real repository; only gh is faked. With JOB_CHANGES_SHOTS=<folder> it keeps a picture of each, to
// lay beside docs/design/F-216/job-panel-v4-changes-1440.png, -v3-changes-390.png and -v2-tabs.png.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { ChangeExplanations, explainChange } from '../src/change-explain.ts';
import { readCodingJobChanges, readCodingJobFile } from '../src/coding-job-changes.ts';
import { findCodingJob, readCodingJobView } from '../src/coding-job-view.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const NO_FINDINGS = { violations: [], undecided: [] };
// The code editor lays its texts over their tints, and the reader's documents stand below it: axe cannot measure them.
const MEASURED = {
  'bx-code-view': 'test/dashboard-theme.test.ts measures each code colour on each tint, in every theme',
  '.doc': 'textContrast, below',
  'nerv-job-changes > .name': 'textContrast, below',
};
const SHOTS = process.env.JOB_CHANGES_SHOTS;
const TOKEN = 'ghp_inventedINVENTED0123456789ABCD';
const WORDS = {
  en: {
    tabs: ['Actions', 'Changes', 'PR', 'Raw output'],
    sum: '7 changed files · +20 −51 · 2 secret values hidden in these changes',
    files: [
      'docs/reminders.md +1 −1',
      'docs/reminders.png binary · 14 KB → 16 KB',
      'package-lock.json too large · 293 KB',
      'src/reminders/due-day.ts new +11 −0',
      'src/reminders/old-order.ts deleted +0 −46',
      'src/reminders/service.ts hides secret values in 2 lines +1 −1',
      'src/reminders/sort.ts +7 −3',
    ],
    views: ['Side by side', 'Inline', 'Original', 'Modified'],
    binary: 'A binary file (14 KB): there is no text to compare. See it in the PR',
    large: 'Too large to show here (293 KB, over 256 KB). See it in the PR',
    hidden: 'Secret values are hidden here: a line can have changed even if it looks the same.',
    folder: 'Files in the worktree',
    unread: 'This file cannot be read now. See it in the PR',
    pr: '#9001 · open',
    checks: ['test: passed', 'browser: failed', 'package: running'],
    approve: 'Approve the PR',
    explain: ['Explain all changes', 'Explain'],
    writing: 'The local model is writing…',
    by: "Written by a local model (invented-7b), from this change and the step's goal. It can be wrong: the code below is what counts.",
    left: 'Not read, because too large or without text: docs/reminders.png, package-lock.json.',
    turn: 'Waiting: the local model is answering another question…',
    stop: 'Stop',
    stopped: 'Stopped.',
    silent: 'The local model did not answer.',
    unstopped: 'Stop did not work: the model may still be writing. Press Stop again.',
    lost: 'NERV did not answer. The model may still be writing: press Try again to look.',
    again: 'Try again',
  },
  it: {
    tabs: ['Azioni', 'Modifiche', 'PR', 'Output grezzo'],
    sum: '7 file cambiati · +20 −51 · 2 valori segreti nascosti in queste differenze',
    files: [
      'docs/reminders.md +1 −1',
      'docs/reminders.png binario · 14 KB → 16 KB',
      'package-lock.json troppo grande · 293 KB',
      'src/reminders/due-day.ts nuovo +11 −0',
      'src/reminders/old-order.ts cancellato +0 −46',
      'src/reminders/service.ts nasconde valori segreti in 2 righe +1 −1',
      'src/reminders/sort.ts +7 −3',
    ],
    views: ['Affiancate', 'In linea', 'Originale', 'Modificato'],
    binary: 'Un file binario (14 KB): non c’è testo da confrontare. Guardalo nella PR',
    large: 'Troppo grande da mostrare qui (293 KB, oltre 256 KB). Guardalo nella PR',
    hidden: 'Qui ci sono valori segreti nascosti: una riga può essere cambiata anche se qui sembra uguale.',
    folder: 'File nella cartella del lavoro',
    unread: 'Questo file non si legge ora. Guardalo nella PR',
    pr: '#9001 · aperta',
    checks: ['test: superato', 'browser: non riuscito', 'package: in corso'],
    approve: 'Approva la PR',
    explain: ['Spiega tutte le modifiche', 'Spiega'],
    writing: 'Il modello locale sta scrivendo…',
    by: 'Scritto da un modello locale (invented-7b), da questa modifica e dallo scopo del passo. Può sbagliare: conta il codice qui sotto.',
    left: 'Non letti, perché troppo grandi o senza testo: docs/reminders.png, package-lock.json.',
    turn: 'In attesa: il modello locale risponde a un’altra domanda…',
    stop: 'Ferma',
    stopped: 'Fermato.',
    silent: 'Il modello locale non ha risposto.',
    unstopped: 'Ferma non ha funzionato: il modello forse sta ancora scrivendo. Premi di nuovo Ferma.',
    lost: 'NERV non ha risposto. Il modello forse sta ancora scrivendo: premi Riprova per guardare.',
    again: 'Riprova',
  },
};
const lines = (n, word) => Array.from({ length: n }, (_, i) => `${word} ${i + 1};\n`).join('');
const BEFORE = {
  'docs/work/tasks/F-900-T02.json': JSON.stringify({ title: 'Sort the reminders by due day' }),
  'docs/reminders.md': '# Reminders\n\nReminders keep the order they were made in.\n',
  'docs/reminders.png': Buffer.alloc(14 * 1024),
  'package-lock.json': 'a'.repeat(300_000),
  'src/reminders/list.ts': 'export interface Reminder {\n  dueDay?: string;\n}\n',
  'src/reminders/old-order.ts': lines(46, 'const old'),
  'src/reminders/service.ts': `export const url = 'https://reminders.invalid';\nconst key = '${TOKEN}';\n`,
  'src/reminders/sort.ts': `import type { Reminder } from './list.ts';

/** The reminders in the order they were made. */
export const sorted = (all: Reminder[]) => all;

export function next(all: Reminder[]): Reminder | undefined {
  return sorted(all)[0];
}
`,
};
const AFTER = {
  'docs/reminders.md': '# Reminders\n\nReminders are listed by due day, the soonest first.\n',
  'docs/reminders.png': Buffer.alloc(16 * 1024),
  'package-lock.json': 'b'.repeat(300_000),
  'src/reminders/due-day.ts': lines(11, 'export const day'),
  'src/reminders/service.ts': `export const url = 'https://reminders.invalid';\nconst key = '${TOKEN}EFGH';\n`,
  'src/reminders/sort.ts': `import { byDueDay } from './due-day.ts';
import type { Reminder } from './list.ts';

/** The reminders by due day, the soonest first; those with no day come last, in the order they were made, always. */
export const sorted = (all: Reminder[]) =>
  [...all].sort(byDueDay);

export function next(all: Reminder[]): Reminder | undefined {
  const [first] = sorted(all);
  // A reminder with no day is never the next one.
  return first?.dueDay ? first : undefined;
}
`,
};
const at = (/** @type {string} */ path) => WORDS.en.files.findIndex((f) => f.startsWith(path));
const write = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
};
const commit = (folder) => {
  execFileSync('git', ['-C', folder, 'add', '-A']);
  const who = ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t'];
  execFileSync('git', ['-C', folder, ...who, 'commit', '-qm', 'a']);
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the job panel shows what a job changed and its PR (${language})`, { timeout: 240000 }, async () => {
    const W = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-job-changes-web-'));
    const web = join(root, 'web');
    cpSync(resolve('dist/web/browser'), web, { recursive: true });
    const repo = join(root, 'nerv');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    write(repo, BEFORE);
    commit(repo);
    const store = new Store(join(root, 'nerv.db'), undefined, { home: root });
    const allow = [{ id: 'nerv', localPath: repo, defaultBranch: 'main' }];
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => allow,
      runnerFor: () => async (folder) => {
        write(folder, AFTER);
        rmSync(join(folder, 'src/reminders/old-order.ts'));
        commit(folder);
        return { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 };
      },
      notify: () => {},
    });
    store.codingJobs = jobs;
    const pr = JSON.stringify({
      number: 9001,
      state: 'OPEN',
      url: 'https://github.invalid/o/r/pull/9001',
      statusCheckRollup: [
        { name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
        { name: 'browser', status: 'COMPLETED', conclusion: 'FAILURE' },
        { name: 'package', status: 'IN_PROGRESS', conclusion: '' },
      ],
      reviews: [{ author: { login: 'reviewer' }, state: 'COMMENTED', body: 'Is a reminder with no day kept?' }],
      comments: [],
    });
    const graph = { repos: [{ id: 'nerv', emoji: '𖣂', label: 'NERV' }] };
    const find = (id) => findCodingJob(allow, id);
    // F-216-T13: the model's questions: each begins, answers or fails when the test lets it.
    /** @type {(import('../src/process-client.ts').ModelCall & { prompt: string, answer: (reply: { text: string, model: string }) => void, fail: () => void })[]} */
    const calls = [];
    const kept = new ChangeExplanations();
    const ask = ({ prompt }, call) =>
      new Promise((answer, fail) => calls.push({ ...call, prompt, answer, fail: () => fail(new Error('invented')) }));
    // What the pictures show; a tag in an answer stays text (the answer for all changes).
    const SAID =
      'The list now shows the reminder that is due soonest at the top. Before, reminders stood in the order they were added.\n\nWhy: the step asks for the soonest first, so nothing due today is missed.';
    const TAG = ' <b>Not bold</b>';
    // The service as the test needs it for a moment: a file that cannot be read, an answer that takes its time.
    /** @type {{ refuse?: boolean, explain?: string, list?: Promise<void>, file?: Promise<void> }} */
    const gate = {};
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', graph }),
      codingJobView: async (id) => {
        const job = find(id);
        return job && readCodingJobView(job, () => pr);
      },
      codingJobChanges: async (id) => {
        const job = find(id);
        await gate.list;
        return job && readCodingJobChanges(job);
      },
      explainCodingJob: async (id, input) => {
        const job = find(id);
        const { do: act } = /** @type {{ do?: string }} */ (input);
        if (gate.explain && gate.explain === act) throw new Error('invented');
        return job && explainChange({ job, goal: async () => 'Sort the reminders by due day', ask }, input, kept);
      },
      codingJobFile: async (id, head, n) => {
        const job = find(id);
        if (gate.refuse) throw new Error('invented');
        await gate.file;
        return job && readCodingJobFile(job, head, n);
      },
    });
    const token = 'q'.repeat(32);
    const server = makeServer(store, token, { webRoot: web, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
      const { jobId } = jobs.start(
        { repoId: 'nerv', agent: 'claude', model: 'opus', prompt: 'p', stepId: 'F-900-T02' },
        sortie,
      );
      await jobs.settled(jobId);
      const li = `li[data-job="${jobId}"]`;
      const tidy = `.replace(/\\s+/g, ' ').trim()`;
      const text = (sel) => `(document.querySelector(${JSON.stringify(sel)})?.innerText ?? '')${tidy}`;
      const texts = (sel) =>
        `[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.innerText${tidy}).filter(Boolean)`;
      const file = (n) => `${li} [data-testid="jc-files"] > li:nth-child(${n + 1})`;
      const tab = `${li} .body > bx-tabs > .bx-tabs-tablist > [role=tab]`;
      // The code as it stands in the editor, its spaces plain.
      const code = (n) =>
        `[...document.querySelectorAll(${JSON.stringify(file(n) + ' .view-line')})].map((e) => e.textContent.replace(/\\u00a0/g, ' ')).join('\\n')`;
      await browser(async ({ page, evaluate, until, errors, network }) => {
        await page('Network.enable');
        for (const width of [1440, 390]) {
          const wide = width === 1440;
          const views = wide ? W.views : W.views.slice(1);
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: wide ? 900 : 844,
            deviceScaleFactor: 2,
            mobile: !wide,
          });
          const press = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
          const shot = async (name) => {
            if (!SHOTS) return;
            mkdirSync(SHOTS, { recursive: true });
            await new Promise((done) => setTimeout(done, 1000));
            const { cssContentSize: size } = await page('Page.getLayoutMetrics');
            const taken = await page('Page.captureScreenshot', {
              format: 'png',
              captureBeyondViewport: true,
              clip: { x: 0, y: 0, width, height: size.height, scale: 1 },
            });
            writeFileSync(join(SHOTS, `built-${name}-${width}-${language}.png`), Buffer.from(taken.data, 'base64'));
          };
          const fits = async (what) => {
            assert.ok(
              await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
              `no sideways scroll at ${width} px: ${what}`,
            );
            // The editor draws its lines again as their colours come: axe would measure lines that are gone by then.
            await evaluate(`(async () => {
              const drawn = () => [...document.querySelectorAll('.view-lines')].map((e) => e.innerHTML).join();
              for (let was = null, now = drawn(); was !== now; was = now, now = drawn())
                await new Promise((done) => setTimeout(done, 500));
            })()`);
            await evaluate(AXE_SOURCE);
            assert.deepEqual(
              await evaluate(axeRun('nerv-coding-jobs-card', MEASURED)),
              NO_FINDINGS,
              `axe ${width} px: ${what}`,
            );
            assert.deepEqual(await evaluate(textContrast('nerv-job-changes > .name, nerv-job-changes .doc')), []);
          };
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
          await until(`document.querySelectorAll(${JSON.stringify(tab)}).length === 4`, 60000);
          assert.deepEqual(await evaluate(texts(tab)), W.tabs);
          assert.equal(await evaluate(text(`${li} .what`)), 'Sort the reminders by due day');
          assert.equal(
            await evaluate(
              `new Set([...document.querySelectorAll(${JSON.stringify(tab)})].map((b) => b.offsetTop)).size`,
            ),
            1,
            'the tabs stand on one line',
          );

          // Changes: every file with its counts, or why it has none; nothing of the code editor is asked for yet.
          await press(`${tab}:nth-child(2)`);
          await until(`${texts(`${li} .file`)}.length === 7`, 15000);
          // How many values are hidden comes with the job's view.
          await until(`${text(`${li} [data-testid="cj-hidden"]`)} !== ''`, 10000);
          assert.equal(await evaluate(text(`${li} [data-testid="jc-sum"]`)), W.sum);
          assert.deepEqual(await evaluate(texts(`${li} .file`)), W.files);
          await until(`${text(`${li} nerv-job-changes .doc`)}.includes('the soonest first')`, 10000);
          assert.ok((await evaluate(text(`${li} nerv-job-changes`))).includes(W.folder));
          assert.ok((await evaluate(text(`${li} bx-file-tree`))).includes('src'));
          await fits('the list');
          // The editor's scripts are the only ones over 1 MB; its stylesheet and its icon font go by their names.
          const editor = async () => {
            const urls = network.map((r) => r.url).filter((u) => u.startsWith(origin));
            const big = await Promise.all(
              [...new Set(urls.filter((u) => u.endsWith('.js')))].map(async (u) => {
                const size = (await (await fetch(u)).arrayBuffer()).byteLength;
                return size > 1_000_000;
              }),
            );
            return big.filter(Boolean).length + urls.filter((u) => /monaco|\.ttf/.test(u)).length;
          };
          if (wide) assert.equal(await editor(), 0, 'nothing of the editor before a file opens');
          // The service worker fetches the workspace ahead of time, without the editor.
          if (wide) {
            await evaluate(`navigator.serviceWorker.ready.then(() => true)`);
            const kept = `(async () => {
              const urls = [];
              for (const name of await caches.keys()) urls.push(...(await (await caches.open(name)).keys()).map((r) => r.url));
              return urls;
            })()`;
            await until(
              `${kept}.then((urls) => urls.some((u) => u.endsWith('/main.js') || /main-\\w+\\.js$/.test(u)))`,
              30000,
            );
            await new Promise((done) => setTimeout(done, 3000));
            const urls = await evaluate(kept);
            const sizes = await Promise.all(urls.map(async (u) => (await (await fetch(u)).arrayBuffer()).byteLength));
            assert.ok(Math.max(...sizes) < 1_000_000, 'no large file ahead of time');
            assert.ok(!urls.some((u) => u.includes('monaco')), 'nor the stylesheet of the editor');
          }

          // A changed file: its two texts beside each other in a wide panel, in one column on the phone.
          const sort = at('src/reminders/sort.ts');
          await press(`${file(sort)} .file`);
          await until(`${code(sort)}.includes('byDueDay')`, 30000);
          if (wide) assert.ok((await editor()) > 0, 'the editor comes with the first file');
          assert.equal(await evaluate(`${text(file(sort) + ' .bx-code-view-error')}`), '');
          assert.deepEqual(await evaluate(texts(`${file(sort)} [role=tab]`)), views);
          assert.equal(await evaluate(text(`${file(sort)} [role=tab][aria-selected=true]`)), views[0]);
          assert.equal(
            await evaluate(
              `!!document.querySelector(${JSON.stringify(file(sort) + ' .monaco-diff-editor.side-by-side')})`,
            ),
            wide,
          );
          await until(`${code(sort)}.includes('return sorted(all)[0]')`, 10000);
          // The + and − beside changed lines are letters of the editor's own font; without it they are squares.
          await until(`[...document.fonts].some((f) => f.family.includes('codicon') && f.status === 'loaded')`, 10000);
          await fits('a file open');

          // F-216-T13: Explain, on a press only: the file's answer above its code, all changes' above the list.
          assert.equal(calls.length, 0, 'no model before a press');
          // Each width asks anew.
          kept.answers.clear();
          kept.runs.clear();
          const told = (sel) => text(`${sel} > [data-testid="jc-explained"]`);
          const one = `${file(sort)} .bar bx-button button`;
          assert.equal(await evaluate(text(one)), W.explain[1]);
          await press(one);
          const box = (sel) => `${sel} > [data-testid="jc-explained"]`;
          const works = (sel, words = W.writing, note = '') =>
            `new RegExp(${JSON.stringify(`^${words} \\d+ s ${note}${W.stop}$`)}).test(${told(sel)})`;
          await until(works(file(sort)), 10000);
          assert.equal(await evaluate(`document.querySelector(${JSON.stringify(one)}).disabled`), true);
          // It waits for its turn, then the seconds go on; the page can be used, and the panel closed and opened again.
          await until(works(file(sort), W.turn), 10000);
          calls[0].began();
          await until(`${works(file(sort))} && / ([2-9]|\\d\\d) s /.test(${told(file(sort))})`, 15000);
          await fits('the model at work');
          await shot('explain-wait');
          await press(`${li} bx-button.toggle button`);
          await until(`!document.querySelector('${li} nerv-job-changes')`, 10000);
          await press(`${li} bx-button.toggle button`);
          await until(`!!document.querySelector(${JSON.stringify(`${tab}:nth-child(2)`)})`, 10000);
          await press(`${tab}:nth-child(2)`);
          await until(`!!document.querySelector(${JSON.stringify(`${file(sort)} button`)})`, 10000);
          await press(`${file(sort)} button`);
          await until(works(file(sort)), 10000);
          assert.equal(calls.length, 1, 'the same question');
          // A Stop that did not work says so, and the model is still at work; so does a service that is gone.
          gate.explain = 'stop';
          await press(`${box(file(sort))} button`);
          await until(works(file(sort), W.writing, W.unstopped + ' '), 10000);
          gate.explain = 'watch';
          await until(`${told(file(sort))} === ${JSON.stringify(`${W.lost} ${W.again}`)}`, 10000);
          gate.explain = undefined;
          await press(`${box(file(sort))} button`);
          await until(works(file(sort)), 10000);
          assert.equal(calls.length, 1, 'still the same question');
          // Stop: the model stops, and the button that said so asks again.
          await press(`${box(file(sort))} button`);
          await until(`${told(file(sort))} === ${JSON.stringify(`${W.stopped} ${W.again}`)}`, 10000);
          assert.equal(calls[0].signal.aborted, true);
          await press(`${box(file(sort))} button`);
          await until(works(file(sort)), 10000);
          while (calls.length < 2) await new Promise((done) => setTimeout(done, 50));
          assert.ok(calls[1].prompt.includes('sort.ts') && !calls[1].prompt.includes('old-order.ts'));
          calls[1].fail();
          await until(`${told(file(sort))} === ${JSON.stringify(`${W.silent} ${W.again}`)}`, 10000);
          await press(`${box(file(sort))} button`);
          while (calls.length < 3) await new Promise((done) => setTimeout(done, 50));
          calls[2].answer({ text: SAID, model: 'invented-7b' });
          const said = SAID.replace(/\s+/g, ' ');
          await until(`${told(file(sort))} === ${JSON.stringify(`${said} ${W.by}`)}`, 10000);
          await until(`${code(sort)}.includes('byDueDay')`, 10000);
          assert.ok(
            await evaluate(
              `getComputedStyle(document.querySelector(${JSON.stringify(`${box(file(sort))} .text`)})).color === getComputedStyle(document.querySelector('${li} .title')).color`,
            ),
            'the answer is as bright as the text of the page',
          );
          await fits('a file explained');
          await shot('changes');
          const all = `${li} [data-testid="jc-explain-all"] button`;
          assert.equal(await evaluate(text(all)), W.explain[0]);
          await press(all);
          await until(works(`${li} nerv-job-changes`), 10000);
          while (calls.length < 4) await new Promise((done) => setTimeout(done, 50));
          assert.ok(calls[3].prompt.includes('sort.ts') && calls[3].prompt.includes('old-order.ts'));
          calls[3].answer({ text: SAID + TAG, model: 'invented-7b' });
          await until(
            `${told(`${li} nerv-job-changes`)} === ${JSON.stringify(`${said}${TAG} ${W.left} ${W.by}`)}`,
            10000,
          );
          await fits('all explained');
          calls.length = 0;

          // One text alone; the choice holds for the next file that has it.
          await press(`${file(sort)} [role=tab]:nth-child(${views.length - 1})`);
          await until(`${code(sort)}.includes('all;') && !${code(sort)}.includes('byDueDay')`, 10000);
          await press(`${file(sort)} [role=tab]:nth-child(${views.length})`);
          await until(`${code(sort)}.includes('byDueDay') && !${code(sort)}.includes('=> all;')`, 10000);
          await fits('one text');
          const added = at('src/reminders/due-day.ts');
          await press(`${file(added)} .file`);
          await until(`${code(added)}.includes('export const day 11;')`, 10000);
          assert.deepEqual(
            await evaluate(texts(`${file(added)} [role=tab]`)),
            views.filter((v) => v !== W.views[2]),
          );
          assert.equal(await evaluate(text(`${file(added)} [role=tab][aria-selected=true]`)), W.views[3]);
          assert.equal(await evaluate(`document.querySelectorAll('bx-code-view').length`), 1, 'one file at a time');
          const deleted = at('src/reminders/old-order.ts');
          await press(`${file(deleted)} .file`);
          await until(`${code(deleted)}.includes('const old 2;')`, 10000);
          assert.deepEqual(
            await evaluate(texts(`${file(deleted)} [role=tab]`)),
            views.filter((v) => v !== W.views[3]),
          );

          // Files with no text to show say why; a file with a hidden value says that too, and never shows it.
          const png = at('docs/reminders.png');
          await press(`${file(png)} .file`);
          await until(`${text(file(png) + ' .note')} === ${JSON.stringify(W.binary)}`, 10000);
          const lock = at('package-lock.json');
          await press(`${file(lock)} .file`);
          await until(`${text(file(lock) + ' .note')} === ${JSON.stringify(W.large)}`, 10000);
          const service = at('src/reminders/service.ts');
          await press(`${file(service)} .file`);
          await until(`${code(service)}.includes('[redacted]')`, 10000);
          assert.equal(await evaluate(text(`${file(service)} .note`)), W.hidden);
          assert.ok(!(await evaluate('document.documentElement.outerHTML')).includes('ghp_'));

          // The list is read again while a file is on its way, as when the job ends: the file still opens.
          const letGo = {};
          for (const what of /** @type {const} */ (['list', 'file']))
            gate[what] = new Promise((done) => (letGo[what] = () => done(undefined)));
          gate.refuse = true;
          await press(`${file(added)} .file`);
          await until(`${text(file(added) + ' .note')} === ${JSON.stringify(W.unread)}`, 10000);
          gate.refuse = false;
          await press(`${file(sort)} .file`);
          letGo.list();
          await new Promise((done) => setTimeout(done, 500));
          letGo.file();
          await until(`${code(sort)}.includes('byDueDay')`, 10000);

          // The PR: its state, checks and comments in words, then the owner's actions.
          await press(`${tab}:nth-child(3)`);
          await until(`${text(`${li} [data-testid="cj-pr"]`)} === ${JSON.stringify(W.pr)}`, 10000);
          assert.deepEqual(await evaluate(texts(`${li} .checks li`)), W.checks);
          assert.match(await evaluate(text(`${li} .comment`)), /^reviewer · COMMENTED: Is a reminder/);
          assert.equal(await evaluate(text(`${li} [data-testid="cj-approve"]`)), W.approve);
          assert.equal(await evaluate(`!!document.querySelector('${li} [data-testid="cj-ask-changes"]')`), true);
          await fits('the PR');
          await shot('pr');
          // The next width starts with the diff again.
          await evaluate(`localStorage.removeItem('nerv.code.view')`);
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
