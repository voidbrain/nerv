// @ts-check
// F-216-T04, F-216-T13: one ended coding job on /coding in Chrome (run `npm run build` first), for the tests of its
// Changes and PR tabs: invented files in a real repository; only gh and the model are faked. With
// JOB_CHANGES_SHOTS=<folder> `shot` keeps a picture.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Store } from '../../src/store.ts';
import { makeServer } from '../../src/server.ts';
import { CodingJobs } from '../../src/coding-job-runner.ts';
import { ChangeExplanations, explainChange } from '../../src/change-explain.ts';
import { readCodingJobChanges, readCodingJobFile } from '../../src/coding-job-changes.ts';
import { findCodingJob, readCodingJobView } from '../../src/coding-job-view.ts';
import { browser } from './browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './axe.mjs';

const NO_FINDINGS = { violations: [], undecided: [] };
// The code editor lays its texts over their tints, and the reader's documents stand below it: axe cannot measure them.
const MEASURED = {
  'bx-code-view': 'test/dashboard-theme.test.ts measures each code colour on each tint, in every theme',
  '.doc': 'textContrast, below',
  'nerv-job-changes > .name': 'textContrast, below',
  // The editor's own layer is millions of pixels wide and cut off by its box; axe takes it to lie over the names below.
  'nerv-changed-file .file': 'textContrast, below',
};
const SHOTS = process.env.JOB_CHANGES_SHOTS;
const TOKEN = 'ghp_inventedINVENTED0123456789ABCD';
export const WORDS = {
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
    prButtons: ['Update from main', 'Rerun failed check'],
    prStopped: 'Stopped: check browser failed',
    prWaiting: 'Waiting for your approval',
    explain: ['Explain all changes', 'Explain'],
    explainCloud: ['Explain all with cloud', 'Explain with cloud'],
    writing: 'The local model is writing…',
    writingCloud: 'The cloud model is writing…',
    by: "Written by a local model (invented-7b), from this change and the step's goal. It can be wrong: the code below is what counts.",
    byCloud:
      "Written by a cloud model (claude-sonnet-5-5), from this change and the step's goal · Cost: €0.0123. It can be wrong: the code below is what counts.",
    byCloudKept:
      "Written by a cloud model (claude-sonnet-5-5), from this change and the step's goal · Kept answer: no cost (no new request). It can be wrong: the code below is what counts.",
    limitCloud: 'Cloud monthly limit reached or price unknown: no request was sent.',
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
    prButtons: ['Aggiorna da main', 'Rilancia il controllo fallito'],
    prStopped: 'Fermata: controllo browser fallito',
    prWaiting: 'In attesa della tua approvazione',
    explain: ['Spiega tutte le modifiche', 'Spiega'],
    explainCloud: ['Spiega tutte con il cloud', 'Spiega con il cloud'],
    writing: 'Il modello locale sta scrivendo…',
    writingCloud: 'Il modello cloud sta scrivendo…',
    by: 'Scritto da un modello locale (invented-7b), da questa modifica e dallo scopo del passo. Può sbagliare: conta il codice qui sotto.',
    byCloud:
      'Scritto da un modello cloud (claude-sonnet-5-5), da questa modifica e dallo scopo del passo · Costo: €0,0123. Può sbagliare: conta il codice qui sotto.',
    byCloudKept:
      'Scritto da un modello cloud (claude-sonnet-5-5), da questa modifica e dallo scopo del passo · Risposta conservata: nessun costo (nessuna nuova richiesta). Può sbagliare: conta il codice qui sotto.',
    limitCloud: 'Limite mensile del cloud raggiunto o prezzo sconosciuto: nessuna richiesta inviata.',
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
export const PR_HEAD = 'c'.repeat(40);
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
export const at = (/** @type {string} */ path) => WORDS.en.files.findIndex((f) => f.startsWith(path));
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

/**
 * Runs `check` on the open page at 1440 and at 390 px, with what it needs to press, read and measure.
 * @param {'en' | 'it'} language
 * @param {(page: any) => Promise<void>} check
 * @param {{ cloudAllowed?: boolean, terminals?: import('../../src/terminals.ts').Terminals }} [options]
 */
export async function onJobChanges(language, check, options = {}) {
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
  // F-216-T13 / F-216-T18: the model's questions: each begins, answers or fails when the test lets it.
  /** @type {(import('../../src/rpc.ts').ModelCall & { prompt: string, route: 'local' | 'cloud', category?: string, answer: (reply: import('../../src/change-explain.ts').Explanation) => void, fail: (err?: Error) => void })[]} */
  const calls = [];
  const kept = new ChangeExplanations();
  const ask = (asked, call) =>
    new Promise((answer, fail) =>
      calls.push({
        ...call,
        prompt: asked.prompt,
        route: asked.route ?? 'local',
        category: asked.category,
        answer,
        fail: (err = new Error('invented')) => fail(err),
      }),
    );
  // The service as the test needs it for a moment: a file that cannot be read, an answer that takes its time.
  /** @type {{ refuse?: boolean, explain?: string, list?: Promise<void>, file?: Promise<void>, cloudAllowed?: boolean }} */
  const gate = { cloudAllowed: !!options.cloudAllowed };
  Object.assign(store, {
    modelSetup: async () => ({
      models: {
        cloud: {
          provider: 'anthropic',
          model: 'claude-sonnet-5-5',
          enabled: !!gate.cloudAllowed,
          ...(gate.cloudAllowed ? { monthlyLimitEur: 5, categories: { code: 'allow' } } : {}),
        },
      },
      cloudKey: !!gate.cloudAllowed,
      ollama: { reachable: true, url: 'http://127.0.0.1:11434', models: [] },
    }),
    // F-191-T08: the PR's buttons ask for its state; each action is the owner's card.
    githubPr: async (repo, number) => ({
      state: 'ready',
      pr: {
        repo,
        pr: number,
        state: 'open',
        draft: false,
        fork: false,
        mergeable: 'mergeable',
        mergeState: 'blocked',
        head: PR_HEAD,
        base: 'main',
        headBranch: 'coding/invented',
        headOwner: 'owner',
        checks: 'failed',
        failed: ['browser'],
        status: 'failed',
      },
    }),
    act: (action) => {
      const id = store.ledger.openSortie('owner', action.request, 'trusted');
      return store.runAction(id, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
    },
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
      return (
        job &&
        explainChange(
          { job, goal: async () => 'Sort the reminders by due day', cloudAllowed: () => !!gate.cloudAllowed, ask },
          input,
          kept,
        )
      );
    },
    codingJobFile: async (id, head, n) => {
      const job = find(id);
      if (gate.refuse) throw new Error('invented');
      await gate.file;
      return job && readCodingJobFile(job, head, n);
    },
  });
  const token = 'q'.repeat(32);
  const server = makeServer(store, token, {
    webRoot: web,
    language,
    timeZone: 'Europe/Rome',
    terminals: options.terminals,
  });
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
          assert.deepEqual(await evaluate(textContrast('nerv-job-changes > .name, nerv-job-changes .doc, nerv-changed-file .file')), []);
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
        await check({
          W,
          wide,
          views,
          origin,
          li,
          tab,
          file,
          text,
          texts,
          code,
          press,
          shot,
          fits,
          evaluate,
          until,
          page,
          token,
          network,
          calls,
          kept,
          gate,
          store,
        });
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
}
