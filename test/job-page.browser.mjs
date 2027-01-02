// @ts-check
// F-216-T10: one coding job at /coding/jobs/<id> in Chrome (run `npm run build` first), in English and Italian: what it
// came to on top and the job panel below; a finished job with its merged PR, a failed one on API credit, one that runs
// and then ends, one from before NERV kept a history, and an unknown id; 1440 and 390 px, axe clean. Invented jobs
// only. With JOB_PAGE_SHOTS=<folder> it keeps a picture of each, to lay beside docs/design/F-216/job-page-1440.png,
// job-page-failed-1440.png and job-page-390.png.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { explainActionFailure } from '../src/action-failure.ts';
import { CodingAgentError } from '../src/coding-agent-error.ts';
import { readCodingJobChanges, readCodingJobFile } from '../src/coding-job-changes.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { codingJobWorktree, findCodingJob } from '../src/coding-job-view.ts';
import { resolveFailureLinks } from '../src/failure-links.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

/** What the failed job was started with. */
const TASK_WORDS = 'Show the week number beside each Monday in the calendar. The print view stays as it is.';
const NO_FINDINGS = { violations: [], undecided: [] };
const SHOTS = process.env.JOB_PAGE_SHOTS;
const DONE = 'Reminders are listed by due day, the soonest first; those with no day come last. A test covers both.';
const WHY = 'The build stops on a type error, and two tests fail';
const PR = 'https://github.com/example/nerv/pull/9001';
const WORDS = {
  en: {
    finished: 'Finished',
    failed: 'Failed',
    running: 'Running',
    pr: 'PR #9001, merged',
    prFact: /^PR #9001 merged \d+ \w+ \d\d:\d\d$/,
    facts: ['Tests 212 passed none failed', 'Files changed 5 +37 −5'],
    cost: ['Cost Subscription 96k tokens · Claude', 'Cost 96k tokens Claude subscription'],
    by: 'Started by You by hand',
    why: `${WHY}. Nothing was pushed.`,
    handPr: 'PR #9002, open',
    handFact: 'PR #9002 open',
    failedFacts: ['PR none nothing pushed', 'Tests 2 failed 12 passed', 'Files changed 3 +61 −5'],
    failedCost: 'Cost $0.84 412k tokens · API credit',
    queue: 'Started by Queue 2 batch 3',
    older: 'Older job: tests, files changed, tokens and cost were not kept.',
    notKept: 'Tests not kept',
    gone: 'NERV no longer keeps what this job did step by step.',
    unknown: 'NERV does not know this job.',
    back: '← Coding jobs',
    offers: [
      'Try again',
      'Starts the same job once more, from the newest main, in a new folder. This one stays in the list.',
      'Ask for changes',
      "You write what to change. The same agent goes on in this job's folder and branch, with the work done so far.",
    ],
    sending: 'Starting…',
    busy: 'Not started. Another coding job already works in this project. Wait until it ends or stop it, then start this one again.',
  },
  it: {
    finished: 'Finito',
    failed: 'Fallito',
    running: 'In corso',
    pr: 'PR #9001, unita',
    prFact: /^PR #9001 unita \d+ \w+ \d\d:\d\d$/,
    facts: ['Test 212 superati nessuno fallito', 'File modificati 5 +37 −5'],
    cost: ['Costo Abbonamento 96k token · Claude', 'Costo 96k token abbonamento Claude'],
    by: 'Avviato da Te a mano',
    why: `${WHY}. Non è stato inviato nulla.`,
    handPr: 'PR #9002, aperta',
    handFact: 'PR #9002 aperta',
    failedFacts: ['PR nessuna niente inviato', 'Test 2 falliti 12 superati', 'File modificati 3 +61 −5'],
    failedCost: 'Costo $0.84 412k token · credito API',
    queue: 'Avviato da Coda 2 lotto 3',
    older: 'Lavoro vecchio: test, file modificati, token e costo non sono stati salvati.',
    notKept: 'Test non salvato',
    gone: 'NERV non conserva più i singoli passi di questo lavoro.',
    unknown: 'NERV non conosce questo lavoro.',
    back: '← Lavori di codice',
    offers: [
      'Riprova',
      'Avvia di nuovo lo stesso lavoro, dal main più recente, in una cartella nuova. Questo resta nella lista.',
      'Chiedi modifiche',
      'Scrivi che cosa cambiare. Lo stesso agente continua nella cartella e nel ramo di questo lavoro, con quello che ha già fatto.',
    ],
    sending: 'Avvio…',
    busy: 'Non avviato. Un altro lavoro di codice è già in corso in questo progetto. Aspetta che finisca o fermalo, poi avvia di nuovo questo.',
  },
};

let n = 0;
/** One call and its answer, as claude streams them. */
const call = (name, input, output = 'ok', isError = false) => {
  const id = `call-${++n}`;
  return [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: id, content: output, is_error: isError }] },
    },
  ];
};
const edit = (file_path) => call('Edit', { file_path, old_string: 'a', new_string: 'b' });
const FINISHED = [
  ...Array.from({ length: 12 }, (_, i) => call('Read', { file_path: `src/part-${i}.ts` }, 'x')).flat(),
  ...edit('src/reminders/sort.ts'),
  ...call('Bash', { command: 'npm test' }, 'ℹ pass 212\nℹ fail 0'),
  ...call('Bash', { command: 'git commit -m "Sort the reminders by due day"' }),
];
const FAILED = [
  ...edit('src/calendar.ts'),
  ...call('Bash', { command: 'npm test' }, 'ℹ pass 12\nℹ fail 2\n✖ failing tests:\n✖ week 1 (1ms)\n  expected 1', true),
  ...call('Bash', { command: 'npm run build' }, 'dates.ts:48:11 - error TS2322\nFound 1 error.', true),
];

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a coding job has a page of its own, its result on top (${language})`, { timeout: 240000 }, async () => {
    const W = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-job-page-'));
    const web = join(root, 'web');
    cpSync(resolve('dist/web/browser'), web, { recursive: true });
    const git = (cwd, ...args) =>
      execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args]);
    const repos = [
      { id: 'nerv', step: 'F-900-T02', title: 'Sort the reminders by due day' },
      { id: 'bricks', step: 'F-901-T04', title: 'Week numbers in the calendar' },
    ].map(({ id, step, title }) => {
      const localPath = join(root, id);
      mkdirSync(join(localPath, 'docs/work/tasks'), { recursive: true });
      writeFileSync(join(localPath, `docs/work/tasks/${step}.json`), JSON.stringify({ title }));
      writeFileSync(join(localPath, 'f0.txt'), 'old\n'.repeat(5));
      git(localPath, 'init', '-q', '-b', 'main');
      git(localPath, 'add', '.');
      git(localPath, 'commit', '-qm', 'a');
      return { id, localPath, defaultBranch: 'main' };
    });
    const store = new Store(join(root, 'nerv.db'), undefined, { home: root });
    let finish = () => {};
    /** What GitHub says of a job, by its id. */
    const views = new Map();
    const finished = new Promise((done) => (finish = () => done(undefined)));
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => repos,
      runnerFor: (agent) => async (worktree, prompt, _s, _onOutput, onMessage) => {
        if (agent === 'claude-sdk') {
          for (const m of FAILED) onMessage?.(m);
          // It leaves its work uncommitted; NERV commits that for it and counts it.
          writeFileSync(join(worktree, 'calendar.ts'), 'new\n'.repeat(38));
          writeFileSync(join(worktree, 'dates.ts'), 'new\n'.repeat(13));
          writeFileSync(join(worktree, 'f0.txt'), 'new\n'.repeat(10));
          throw new CodingAgentError(WHY, { tokens: 412_300, costUsd: 0.84 });
        }
        if (prompt.includes('invented-wait')) {
          onMessage?.(edit('a.ts')[0]);
          await finished;
          return { testPassed: true, testSummary: 'All good.', tokens: 1000, costUsd: 0 };
        }
        for (let i = 0; i < 5; i++) writeFileSync(join(worktree, `f${i}.txt`), 'new\n'.repeat(i ? 8 : 5));
        git(worktree, 'add', '.');
        git(worktree, 'commit', '-qm', 'work');
        for (const m of FINISHED) onMessage?.(m);
        return { testPassed: true, testSummary: DONE, tokens: 96_000, costUsd: 0 };
      },
      notify: () => {},
    });
    store.codingJobs = jobs;
    const graph = {
      repos: [
        { id: 'nerv', emoji: '𖣂', label: 'NERV' },
        { id: 'bricks', emoji: '🧱', label: 'Bricks' },
      ],
    };
    Object.assign(store, { liveIndexGraph: () => ({ state: 'ready', graph }), codingJobView: (id) => views.get(id) });
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: web, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
      const claude = { repoId: 'nerv', agent: 'claude', model: 'opus', prompt: 'p', stepId: 'F-900-T02' };
      const done = jobs.start(/** @type {any} */ (claude), sortie).jobId;
      await jobs.settled(done);
      store.watchPr(PR);
      store.jobPrOpened(`coding/${done}`, PR);
      store.prThreads.record('example/nerv#9001', {
        state: 'MERGED',
        mergeable: '',
        reviewDecision: '',
        statusCheckRollup: [],
      });
      const sdk = { repoId: 'bricks', agent: 'claude-sdk', model: 'claude-sonnet-5-5', prompt: TASK_WORDS };
      const failed = jobs.start(
        /** @type {any} */ ({ ...sdk, stepId: 'F-901-T04', onBehalfOf: 'queue 2' }),
        sortie,
      ).jobId;
      await jobs.settled(failed)?.catch(() => {});
      store.db
        .prepare(
          "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, round, started) VALUES(2, 3, 'bricks:F-901-T04', ?, 'claude-sdk', 'm', 'failed', 0, 't')",
        )
        .run(failed);
      store.db.exec(
        "INSERT INTO coding_runs(run_id, job_id, repo_id, agent, started, ended, state, result, older) VALUES('job-01d01d00', 'job-01d01d00', 'nerv', 'claude', '2026-12-01T10:00:00.000Z', '2026-12-01T10:05:00.000Z', 'completed', 'finished', 1)",
      );
      const text = (sel) =>
        `(document.querySelector(${JSON.stringify(sel)})?.innerText ?? '').replace(/\\s+/g, ' ').trim()`;
      const facts = `[...document.querySelectorAll('nerv-job-page .facts > *')].map((f) => f.innerText.replace(/\\s+/g, ' ').trim())`;
      const came = '[data-testid="jg-came"]';
      const offers = `[...document.querySelectorAll('[data-testid="jg-offers"] > *')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())`;
      /** What the owner pressed; its answer comes when the test says so. */
      const sent = /** @type {any[]} */ ([]);
      let answer = (/** @type {object} */ _reply) => {};
      Object.assign(store, {
        pressJob: (/** @type {any} */ { press, from, ...ask }) => {
          sent.push([press, from, ask]);
          return new Promise((resolve) => (answer = resolve));
        },
      });
      await browser(async ({ page, evaluate, until, errors }) => {
        for (const width of [1440, 390]) {
          const wide = width === 1440;
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: wide ? 900 : 844,
            deviceScaleFactor: 2,
            mobile: !wide,
          });
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          let code = `#code=${login.code}`;
          const open = async (id) => {
            await page('Page.navigate', { url: 'about:blank' });
            await page('Page.navigate', { url: `${origin}/coding/jobs/${id}${code}` });
            code = '';
          };
          const check = async (name) => {
            assert.ok(
              await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
              `no sideways scroll at ${width} px: ${name}`,
            );
            // The tiles are NERV's, and no word in them is broken.
            assert.deepEqual(
              await evaluate(`(() => {
                const panel = getComputedStyle(document.querySelector('nerv-job-page .nerv-panel > .bx-card')).backgroundColor;
                const broken = (e) => [...e.firstChild.data.matchAll(/\\S+/g)].some((m) => {
                  const r = document.createRange();
                  r.setStart(e.firstChild, m.index);
                  r.setEnd(e.firstChild, m.index + m[0].length);
                  return r.getClientRects().length > 1;
                });
                return [...document.querySelectorAll('nerv-job-page bx-stat')]
                  .filter((s) => getComputedStyle(s).backgroundColor !== panel || broken(s.querySelector('.bx-stat-value')))
                  .map((s) => s.innerText);
              })()`),
              [],
              `the tiles at ${width} px: ${name}`,
            );
            await evaluate(AXE_SOURCE);
            assert.deepEqual(await evaluate(axeRun('nerv-job-page')), NO_FINDINGS, `axe at ${width} px: ${name}`);
            if (!SHOTS) return;
            mkdirSync(SHOTS, { recursive: true });
            const { cssContentSize: size } = await page('Page.getLayoutMetrics');
            const shot = await page('Page.captureScreenshot', {
              format: 'png',
              captureBeyondViewport: true,
              clip: { x: 0, y: 0, width, height: size.height, scale: 1 },
            });
            writeFileSync(join(SHOTS, `built-${name}-${width}-${language}.png`), Buffer.from(shot.data, 'base64'));
          };

          await open(done);
          await until(`${text('nerv-job-panel .title')} === '𖣂 NERV F-900-T02'`, 60000);
          await until(`document.querySelectorAll('nerv-job-page bx-timeline-item').length >= 4`, 20000);
          assert.equal(await evaluate(text('nerv-job-panel .state')), W.finished);
          assert.equal(await evaluate(text('nerv-job-panel .what')), 'Sort the reminders by due day');
          assert.equal(await evaluate(text('[data-testid="jg-pr"]')), W.pr);
          assert.equal(await evaluate(`document.querySelector('[data-testid="jg-pr"]').href`), PR);
          assert.equal(await evaluate(text(`${came} .detail`)), DONE);
          assert.equal(await evaluate(text('nerv-job-page .back')), W.back);
          const seen = await evaluate(facts);
          assert.match(seen[0], W.prFact);
          assert.deepEqual(seen.slice(1, 3), W.facts);
          assert.deepEqual(seen.slice(4), [W.cost[wide ? 0 : 1], W.by]);
          assert.equal(await evaluate(`!!document.querySelector('nerv-job-panel .toggle')`), false, 'nothing to fold');
          assert.ok(
            await evaluate(
              `document.querySelector('${came}').getBoundingClientRect().top < document.querySelector('nerv-job-page bx-tabs').getBoundingClientRect().top`,
            ),
            'the result stands above the panel',
          );
          // Its PR is merged: nothing to try again, nothing to change.
          assert.deepEqual(await evaluate(offers), []);
          await check('job-page');

          await open(failed);
          await until(`${text('nerv-job-panel .state')} === ${JSON.stringify(W.failed)}`, 30000);
          await until(`document.querySelectorAll('nerv-job-page bx-timeline-item').length >= 3`, 20000);
          assert.equal(await evaluate(text(`${came} .detail`)), W.why);
          const bad = await evaluate(facts);
          assert.deepEqual(bad.slice(0, 3), W.failedFacts);
          assert.deepEqual(bad.slice(4), [W.failedCost, W.queue]);
          assert.deepEqual(await evaluate(offers), W.offers);
          // Whoever wrote the job's words: the owner reads all of them beside the press that starts it.
          assert.equal(await evaluate(text('[data-testid="jg-retry-text"]')), TASK_WORDS);
          await check('job-page-failed');
          await evaluate(`document.querySelector('[data-testid="jg-ask"] button').click()`);
          await until(`document.activeElement?.matches('[data-testid="cj-change-text"]')`, 5000);
          await check('job-page-ask');
          if (wide) {
            // Each starts at once on the owner's press (no card), says so while it is sent, and says a refusal in words.
            const note = text('[data-testid="cj-act-note"]');
            const goes = async (/** @type {string} */ button, /** @type {object} */ what) => {
              await evaluate(`document.querySelector('[data-testid="${button}"] button').click()`);
              await until(`${note} === ${JSON.stringify(W.sending)}`, 10000);
              assert.equal(await evaluate(`document.querySelector('[data-testid="${button}"] button').disabled`), true);
              assert.deepEqual(sent.at(-1).slice(1), ['dashboard', what]);
              answer({ sortieId: 's', failure: explainActionFailure('coding:bricks is held by EVA job x (running);') });
              await until(`${note} === ${JSON.stringify(W.busy)}`, 10000);
              assert.equal(
                await evaluate(`document.querySelector('[data-testid="${button}"] button').disabled`),
                false,
              );
            };
            await evaluate(`document.querySelector('[data-testid="cj-change-text"]').value = 'Only the types.'`);
            await goes('cj-ask-changes', { changes: { jobId: failed, prompt: 'Only the types.' } });
            await goes('jg-retry', { again: failed });
            assert.equal(new Set(sent.map(([press]) => press)).size, sent.length, 'each press has its own ID');
            await evaluate(`document.querySelector('[data-testid="jg-retry"] button').click()`);
            await until(`${note} === ${JSON.stringify(W.sending)}`, 10000);
            answer({ sortieId: 's', started: done });
            await until(`location.pathname === '/coding/jobs/${done}'`, 10000);
            await open(failed);
            await until(`${text('nerv-job-panel .state')} === ${JSON.stringify(W.failed)}`, 30000);
          }
          // Where the work is stands in the PR tab, not in the result.
          await evaluate(`document.querySelectorAll('nerv-job-page [role=tab]')[2].click()`);
          await until(`${text('[data-testid="cj-leftover"]')}.includes('branch coding/${failed}')`, 10000);

          // Someone opened its PR by hand: the page reads that at GitHub, and does not say that nothing was pushed.
          views.set(failed, {
            jobId: failed,
            branch: `coding/${failed}`,
            baseBranch: 'main',
            worktreePath: '/w',
            head: 'a'.repeat(40),
            pr: { number: 9002, state: 'OPEN', url: 'https://github.com/example/bricks/pull/9002' },
            checks: [],
            comments: [],
            hidden: 0,
            changedFiles: [],
            files: [],
            docs: [],
          });
          await open(failed);
          await until(`${text('[data-testid="jg-pr"]')} === ${JSON.stringify(W.handPr)}`, 30000);
          assert.equal((await evaluate(facts))[0], W.handFact);
          assert.equal(await evaluate(text(`${came} .detail`)), `${WHY}.`);
          views.clear();

          // A link inside the app from one job's page to another's shows the other.
          const within = (id) =>
            evaluate(`history.pushState(null, '', '/coding/jobs/${id}'), dispatchEvent(new PopStateEvent('popstate'))`);
          await within(done);
          await until(`${text(`${came} .detail`)} === ${JSON.stringify(DONE)}`, 20000);
          // The project's icon is read after the job.
          await until(`${text('nerv-job-panel .title')} === '𖣂 NERV F-900-T02'`, 10000);

          await open('job-01d01d00');
          await until(`${text(came)}.includes(${JSON.stringify(W.older)})`, 30000);
          assert.equal((await evaluate(facts))[1], W.notKept);
          await until(`${text('nerv-job-page [role=tabpanel]')} === ${JSON.stringify(W.gone)}`, 10000);
          await check('job-page-old');

          await open('job-ffffffff');
          await until(`${text('nerv-job-page [role=status]')} === ${JSON.stringify(W.unknown)}`, 30000);
          await check('job-page-unknown');

          if (wide) {
            // The lists lead to the page, and the page back to every job; a job that runs has no result until it ends, then it comes by itself.
            const { jobId } = jobs.start(/** @type {any} */ ({ ...claude, prompt: 'invented-wait' }), sortie);
            await evaluate(`document.querySelector('nerv-job-page .back a').click()`);
            await until(`!!document.querySelector('nerv-jobs-list')`, 20000);
            await evaluate(`document.querySelector('nerv-jobs-list .head a').click()`);
            const link = `li[data-job="${jobId}"] .title a`;
            await until(`!!document.querySelector('${link}')`, 20000);
            await evaluate(`document.querySelector('${link}').click()`);
            await until(`${text('nerv-job-page nerv-job-panel .state')} === ${JSON.stringify(W.running)}`, 20000);
            assert.equal(await evaluate('location.pathname'), `/coding/jobs/${jobId}`);
            assert.equal(await evaluate(`!!document.querySelector('${came}')`), false);
            finish();
            await until(`${text(`${came} .detail`)} === 'All good.'`, 20000);
          }
        }
        assert.deepEqual(errors, []);
      });
    } finally {
      finish();
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

// F-216-T15: failure places become keyboard-reachable links in summary, actions and raw output, in English and Italian.
const LINK_WORDS = {
  en: {
    changesTab: 'Changes',
    modified: 'Modified',
    datesLabel: 'Open src/dates.ts, line 48, column 11, in Changes',
    datesTailLabel: 'Open src/dates.ts, line 85, column 3, in Changes',
    fileLabel: 'Open src/unchanged.ts, line 5, column 2, in the file viewer',
    githubLabel: 'Open src/unchanged.ts, line 5, column 2, on GitHub',
  },
  it: {
    changesTab: 'Modifiche',
    modified: 'Modificato',
    datesLabel: 'Apri src/dates.ts, riga 48, colonna 11, in Modifiche',
    datesTailLabel: 'Apri src/dates.ts, riga 85, colonna 3, in Modifiche',
    fileLabel: 'Apri src/unchanged.ts, riga 5, colonna 2, nel visualizzatore file',
    githubLabel: 'Apri src/unchanged.ts, riga 5, colonna 2, su GitHub',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`failure places link to the job code (${language})`, { timeout: 240000 }, async () => {
    const LW = LINK_WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-failure-links-browser-'));
    const web = join(root, 'web');
    cpSync(resolve('dist/web/browser'), web, { recursive: true });
    const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) =>
      execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
        encoding: 'utf8',
      }).trim();
    const linesOf = (/** @type {number} */ count, /** @type {Record<number, string>} */ special = {}) =>
      Array.from({ length: count }, (_, i) => special[i + 1] ?? `export const line${i + 1} = ${i + 1};`).join('\n') +
      '\n';
    const dates = (/** @type {number} */ a, /** @type {number} */ b) =>
      linesOf(100, { 48: `export const week = ${a};`, 85: `export const weekTail = ${b};` });
    const unchanged = linesOf(100, { 5: 'export const unchangedValue = 42;', 75: 'export const tail = 75;' });
    const repoPath = join(root, 'bricks');
    mkdirSync(join(repoPath, 'src/a'), { recursive: true });
    mkdirSync(join(repoPath, 'src/b'), { recursive: true });
    writeFileSync(join(repoPath, 'src/dates.ts'), dates(0, 0));
    writeFileSync(join(repoPath, 'src/calendar.spec.ts'), 'export const check = 0;\n');
    writeFileSync(join(repoPath, 'src/unchanged.ts'), unchanged);
    writeFileSync(join(repoPath, 'src/a/dup.ts'), 'export const a = 1;\n');
    writeFileSync(join(repoPath, 'src/b/dup.ts'), 'export const b = 2;\n');
    git(repoPath, 'init', '-q', '-b', 'main');
    git(repoPath, 'add', '.');
    git(repoPath, 'commit', '-qm', 'base');
    const repos = [{ id: 'bricks', localPath: repoPath, defaultBranch: 'main' }];

    const summary =
      'Type error (dates.ts:48:11, dates.ts:85:3), failing test (calendar.spec.ts:21:5), ambiguous (dup.ts:4:1), bad (../outside.ts:1:1, https://example.invalid/dates.ts:9:1)';
    const buildOut = '\x1b[96msrc/dates.ts\x1b[0m:\x1b[93m48\x1b[0m:\x1b[93m11\x1b[0m - error TS2322: Bad type.';
    const testOut = '  ❯ src/unchanged.ts:5:2\n  ❯ link.ts:1:1';
    const rawOut = `${buildOut}\n${testOut}\nsrc/unchanged.ts:75:4\ndup.ts:4:1\n`;

    const store = new Store(join(root, 'nerv.db'), undefined, { home: root });
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => repos,
      runnerFor: () => async (worktree, _p, _s, onOutput, onMessage) => {
        onOutput?.(rawOut);
        for (const m of [
          ...call('Bash', { command: 'npm run build' }, buildOut, true),
          ...call('Bash', { command: 'npm test' }, testOut, true),
        ])
          onMessage?.(m);
        writeFileSync(join(worktree, 'src/dates.ts'), dates(48, 85));
        writeFileSync(join(worktree, 'src/calendar.spec.ts'), 'export const check = 21;\n');
        symlinkSync('src/dates.ts', join(worktree, 'link.ts'));
        throw new CodingAgentError(summary, { tokens: 12_000, costUsd: 0.12 });
      },
      notify: () => {},
    });
    store.codingJobs = jobs;
    let viewerOn = true;
    const locate = (/** @type {string} */ id) => findCodingJob(repos, id);
    Object.assign(store, {
      codingJobChanges: (/** @type {string} */ id) => {
        const loc = locate(id);
        return loc && readCodingJobChanges(loc);
      },
      codingJobFile: (/** @type {string} */ id, /** @type {string} */ head, /** @type {number} */ fileIndex) => {
        const loc = locate(id);
        return loc && readCodingJobFile(loc, head, fileIndex);
      },
      codingJobPlaces: (
        /** @type {string} */ id,
        /** @type {readonly string[]} */ paths,
        /** @type {{ filesReady: boolean; filePlaces?: readonly string[] }} */ opts,
      ) => {
        const loc = locate(id);
        if (!loc) return Promise.resolve(undefined);
        return resolveFailureLinks(
          {
            repoId: 'bricks',
            repoPath,
            worktreeJob: loc.jobId,
            worktreePath: loc.worktreePath,
            worktreeExists: true,
            branch: loc.branch,
            baseBranch: 'main',
            filesReady: viewerOn && opts.filesReady,
            ...(opts.filePlaces ? { filePlaces: opts.filePlaces } : {}),
          },
          paths,
        );
      },
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const failed = jobs.start(
      /** @type {any} */ ({ repoId: 'bricks', agent: 'claude-sdk', model: 'claude-sonnet-5-5', prompt: 'Fix week.' }),
      sortie,
    ).jobId;
    await jobs.settled(failed)?.catch(() => {});
    // Named only now: a job fetches from its remote when it starts, and this address is invented.
    git(repoPath, 'remote', 'add', 'origin', 'https://github.com/example/bricks.git');
    const head = git(repoPath, 'rev-parse', `refs/heads/coding/${failed}`);
    const worktreePath = codingJobWorktree(repoPath, failed);

    const token = 'q'.repeat(32);
    const server = makeServer(store, token, {
      webRoot: web,
      language,
      timeZone: 'Europe/Rome',
      files: () => ({
        home: root,
        projects: [{ id: `bricks/job-${failed}`, label: `bricks · ${failed}`, path: worktreePath }],
        denied: [],
      }),
      terminals: /** @type {any} */ ({
        off: () => null,
        ready: () => Promise.resolve(),
        list: () => ({ terminals: [], folders: [], agents: [], hosts: [], max: 4 }),
      }),
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const key = async (/** @type {string} */ k, /** @type {number} */ code, text = '') => {
          const base = { key: k, code: k, windowsVirtualKeyCode: code };
          await page('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(text && { text }) });
          await page('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
        };
        const lineShown = (/** @type {string} */ host, /** @type {number} */ line) => `(() => {
          const v = document.querySelector(${JSON.stringify(host)}), b = (v?.querySelector('.monaco-editor') ?? v)?.getBoundingClientRect();
          const r = b?.height > 0 && [...v.querySelectorAll('.margin .line-numbers')].find((e) => e.textContent.trim() === '${line}')?.getBoundingClientRect();
          return !!r && r.height > 0 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1;
        })()`;
        const cameLinks = '[data-testid="jg-came"] [data-testid="place-link"]';
        const outLinks = '[data-testid="cj-output"] [data-testid="place-link"]';
        const viewerCode = '[data-testid="fp-viewer"] [data-testid="fv-code"]';
        const changesCode = 'nerv-job-changes bx-code-view';
        const readLinks = (/** @type {string} */ sel) =>
          evaluate(
            `[...document.querySelectorAll(${JSON.stringify(sel)})].map((a) => ({ text: a.textContent, kind: a.dataset.kind, label: a.getAttribute('aria-label') }))`,
          );
        const headers = { authorization: 'Bearer ' + token };
        const login = await (await fetch(origin + '/api/session/codes', { method: 'POST', headers })).json();
        await page('Page.navigate', { url: `${origin}/coding/jobs/${failed}#code=${login.code}` });
        await until(`document.querySelectorAll('${cameLinks}').length === 3`, 30000);

        // 1. Red summary on top: diff files are links with accessible names; ambiguous/bad paths stay plain text.
        assert.deepEqual(await readLinks(cameLinks), [
          { text: 'dates.ts:48:11', kind: 'changes', label: `dates.ts:48:11: ${LW.datesLabel}` },
          { text: 'dates.ts:85:3', kind: 'changes', label: `dates.ts:85:3: ${LW.datesTailLabel}` },
          {
            text: 'calendar.spec.ts:21:5',
            kind: 'changes',
            label:
              language === 'it'
                ? 'calendar.spec.ts:21:5: Apri src/calendar.spec.ts, riga 21, colonna 5, in Modifiche'
                : 'calendar.spec.ts:21:5: Open src/calendar.spec.ts, line 21, column 5, in Changes',
          },
        ]);

        // 2. Actions tab: problem rows open automatically; verify links (changes + read-only viewer), symlink plain.
        await until(`document.querySelectorAll('bx-timeline [data-testid="place-link"]').length === 2`, 10000);
        assert.deepEqual(await readLinks('bx-timeline [data-testid="place-link"]'), [
          { text: 'src/dates.ts:48:11', kind: 'changes', label: `src/dates.ts:48:11: ${LW.datesLabel}` },
          { text: 'src/unchanged.ts:5:2', kind: 'file', label: `src/unchanged.ts:5:2: ${LW.fileLabel}` },
        ]);

        // Axe check on the job page with failure links rendered in summary and actions.
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-job-page')), NO_FINDINGS, `axe clean with links (${language})`);

        // 3. Raw output tab: verify links and open the non-diff file at its line in the read-only viewer (F-174-T13).
        await evaluate(`document.querySelectorAll('nerv-job-page [role=tab]')[3].click()`);
        // Three of the commands' output, three of the summary that NERV writes at its end.
        await until(`document.querySelectorAll('${outLinks}').length === 6`, 10000);
        const viewFile = async (/** @type {[number, number, number, string]} */ [i, at, off, word]) => {
          await evaluate(`document.querySelectorAll('${outLinks}[data-kind="file"]')[${i}].click()`);
          await until(lineShown(viewerCode, at), 30000);
          assert.ok((await evaluate(`document.querySelector('${viewerCode}')?.innerText ?? ''`)).includes(word));
          assert.equal(await evaluate(lineShown(viewerCode, off)), false);
          await key('Escape', 27);
          await until(`!document.querySelector('[data-testid="fp-viewer"]')`, 10000);
        };
        await viewFile([1, 75, 1, 'tail']);
        await viewFile([0, 5, 75, 'unchangedValue']);

        // 4. Keyboard Enter on dates.ts:48:11 opens Changes on Modified at line 48; another click goes to line 85;
        //    reopening the file from the Changes list passes null and starts at line 1.
        await evaluate(`document.querySelector('${cameLinks}').focus()`);
        await key('Enter', 13, '\r');
        const selTab = (/** @type {string} */ host) =>
          `document.querySelector('${host} [role=tab][aria-selected=true]')?.textContent?.trim()`;
        await until(`${selTab('nerv-job-page')} === ${JSON.stringify(LW.changesTab)}`, 10000);
        await until(lineShown(changesCode, 48), 30000);
        assert.ok((await evaluate(`document.querySelector('${changesCode}')?.innerText ?? ''`)).includes('week'));
        assert.equal(await evaluate(lineShown(changesCode, 1)), false);
        assert.equal(await evaluate(selTab('nerv-file-view')), LW.modified);
        await evaluate(`document.querySelectorAll('${cameLinks}')[1].click()`);
        await until(lineShown(changesCode, 85), 10000);
        assert.ok((await evaluate(`document.querySelector('${changesCode}')?.innerText ?? ''`)).includes('weekTail'));
        assert.equal(await evaluate(lineShown(changesCode, 48)), false);
        assert.equal(await evaluate(selTab('nerv-file-view')), LW.modified);
        await evaluate(`document.querySelector('nerv-job-changes button.file.on').click()`);
        await until(`!document.querySelector('${changesCode}')`, 10000);
        await evaluate(
          `[...document.querySelectorAll('nerv-job-changes button.file')].find((b) => b.querySelector('.path')?.textContent?.trim() === 'src/dates.ts').click()`,
        );
        await until(`!!document.querySelector('${changesCode} .view-line')`, 10000);
        await evaluate(`[...document.querySelectorAll('nerv-file-view [role=tab]')].at(-1).click()`);
        await until(lineShown(changesCode, 1), 10000);
        assert.equal(await evaluate(lineShown(changesCode, 85)), false);

        // 5. With viewer off and commit pushed: non-diff file links to GitHub at the job's commit.
        viewerOn = false;
        git(repoPath, 'update-ref', `refs/remotes/origin/coding/${failed}`, head);
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: `${origin}/coding/jobs/${failed}` });
        await until(`document.querySelectorAll('${cameLinks}').length === 3`, 20000);
        await evaluate(`document.querySelectorAll('nerv-job-page [role=tab]')[3].click()`);
        await until(`!!document.querySelector('[data-testid="cj-output"] [data-kind="github"]')`, 10000);
        const ghLink = await evaluate(`(() => {
          const a = document.querySelector('[data-testid="cj-output"] [data-kind="github"]');
          return { href: a.href, target: a.target, label: a.getAttribute('aria-label') };
        })()`);
        assert.deepEqual(ghLink, {
          href: `https://github.com/example/bricks/blob/${head}/src/unchanged.ts#L5`,
          target: '_blank',
          label: `src/unchanged.ts:5:2: ${LW.githubLabel}`,
        });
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
