// @ts-check
// F-090-T12 adds the job view: PR, checks, changes, and the actions as the owner's cards (Stop, Open PR, Approve),
// with no merge button; an approved Approve card runs gh pr review --approve. F-216-T11: Ask for
// changes is the owner's own press and starts at once, without a card.
// F-090-T10: the Coding jobs card end to end (on /coding since F-174-T11, moved from /full) in Chrome (run `npm run build` first): a running job's output
// streams from the service, redacted; it ends with the job; a reload shows it again; Italian, axe in Simple and Eva,
// dark and light, and at 320 px. Neutral invented data and an invented secret only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { settledOutcome, Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { readCodingJobChanges, readCodingJobFile } from '../src/coding-job-changes.ts';
import { findCodingJob, readCodingJobView } from '../src/coding-job-view.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { hold } from './fixtures/home.mjs';
import { openPr } from './fixtures/open-pr.ts';

const AXE = axeRun('nerv-coding-jobs-card');
const NO_FINDINGS = { violations: [], undecided: [] };
const SELECT = { lang: 0, theme: 1, mode: 2 };
const choose = (evaluate, index, value) =>
  evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );

test('the Coding jobs card streams a running job’s redacted output until it ends', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-coding-card-'));
  const web = join(root, 'web');
  cpSync(resolve('dist/web/browser'), web, { recursive: true });
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  const store = new Store(join(root, 'nerv.db'));
  /** @type {(t: string) => void} */
  let say = () => {};
  /** @type {() => void} */
  let finish = () => {};
  /** @type {{ folder: string, prompt: string }[]} */
  const runs = [];
  const finished = new Promise((r) => (finish = () => r(undefined)));
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async (folder, prompt, _s, onOutput) => {
      runs.push({ folder, prompt });
      say = (t) => onOutput?.(t);
      await finished;
      // B-565: a commit with an invented token; the job view and the PR's card say that a value is hidden.
      writeFileSync(join(folder, 'b.txt'), `shown ${runs.length}\nghp_inventedINVENTED0123456789ABCD\n`);
      execFileSync('git', ['-C', folder, 'add', '.']);
      execFileSync('git', [
        '-C',
        folder,
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'user.name=t',
        'commit',
        '-qm',
        'b',
      ]);
      return { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 };
    },
    notify: () => {},
    gh: (args) => {
      ghCalls.push(args);
      return openPr(args, firstJob(), jobHead());
    },
  });
  /** @type {string[][]} */
  const ghCalls = [];
  // Not its follow-up, whose ID is the first one's and a suffix.
  const firstJob = () =>
    /** @type {CodingJobs} */ (store.codingJobs)
      .list()
      .map((job) => job.jobId)
      .sort()[0];
  const jobHead = () =>
    execFileSync('git', ['-C', repo, 'rev-parse', `coding/${firstJob()}`], { encoding: 'utf8' }).trim();
  let prOpen = false;
  let prState = 'OPEN';
  /** @type {string[]} */
  let prCommits = [];
  const allow = [{ id: 'sample', localPath: repo, defaultBranch: 'main' }];
  // The job data through the real reader, with gh faked: no PR until the test opens one.
  Object.assign(store, {
    // F-167-T01: the header's language select saves NERV's language; this service keeps it in memory.
    setLanguage: async (language) => ({ language }),
    // The service's /api/actions path: one sortie per owner action, through the gate (cards for these tools).
    act: (action) => {
      asked.push(action.tool);
      const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
      return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
    },
    codingJobChanges: (id) => {
      const loc = findCodingJob(allow, id);
      return loc && readCodingJobChanges(loc);
    },
    codingJobFile: async (id, head, n) => {
      const loc = findCodingJob(allow, id);
      return loc && readCodingJobFile(loc, head, n);
    },
    codingJobView: (id) => {
      const loc = findCodingJob(allow, id);
      return (
        loc &&
        readCodingJobView(loc, () => {
          if (!prOpen) throw new Error('no pull requests found');
          return JSON.stringify({
            number: 7,
            state: prState,
            commits: prCommits.map((oid) => ({ oid })),
            url: 'https://github.invalid/o/r/pull/7',
            statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
            reviews: [],
            comments: [],
          });
        })
      );
    },
  });
  /** B-607: every action the page asked for. @type {string[]} */
  const asked = [];
  const pendingTools = () =>
    store.db
      .prepare('SELECT a.tool AS tool FROM approvals p JOIN actions a ON a.id = p.action_id WHERE p.decision IS NULL')
      .all()
      .map((r) => /** @type {{ tool: string }} */ (r).tool);
  const token = 'c'.repeat(32);
  const server = makeServer(store, token, { webRoot: web, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const { jobId } = store.codingJobs.start(
      { repoId: 'sample', agent: 'opencode', model: 'qwen3-coder:30b', prompt: 'p', stepId: 'F-153-T06' },
      sortie,
    );
    // B-436-T02: the job reaches its agent after its git calls, asynchronous child processes.
    const before = say;
    for (const end = Date.now() + 10_000; say === before && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 20));
    say('installing\nusing ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 to read\n');
    await browser(async ({ page, evaluate, until, errors }) => {
      const open = async () => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        await until(`!!document.querySelector('nerv-coding-jobs-card li[data-job="${jobId}"] .toggle')`, 30000);
      };
      await open();
      const row = `nerv-coding-jobs-card li[data-job="${jobId}"]`;
      /** F-216-T04: the panel's tabs: 1 Actions, 2 Changes, 3 PR, 4 Raw output. */
      const openTab = async (n) => {
        const tab = `${row} [role=tablist] [role=tab]:nth-child(${n})`;
        await until(`!!document.querySelector('${tab}')`, 5000);
        await evaluate(`document.querySelector('${tab}').click()`);
      };
      // F-216-T03: the panel names the project and the step, then who runs it; the newest job is open, and one whose
      // actions are not parsed opens on its raw output, with the reason.
      assert.match(await evaluate(`document.querySelector('${row} .title').textContent`), /Sample F-153-T06/);
      assert.match(
        await evaluate(`document.querySelector('${row} .meta').textContent`),
        /^opencode · qwen3-coder:30b · /,
      );
      await until(`!!document.querySelector('${row} [data-testid="cj-not-parsed"]')`, 10000);
      await until(
        `document.querySelector('${row} [data-testid="cj-output"]')?.textContent.includes('[redacted]')`,
        10000,
      );
      const shown = await evaluate(`document.querySelector('${row} [data-testid="cj-output"]').textContent`);
      assert.ok(!shown.includes('ghp_'), 'the secret never reaches the page');
      assert.equal(
        await evaluate(`document.querySelector('${row} .toggle button').getAttribute('aria-expanded')`),
        'true',
      );

      await evaluate(AXE_SOURCE);
      for (const theme of ['simple', 'eva'])
        for (const mode of ['dark', 'light']) {
          await choose(evaluate, SELECT.theme, theme);
          await choose(evaluate, SELECT.mode, mode);
          await new Promise((r) => setTimeout(r, 100));
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe ${theme} ${mode}`);
        }

      // F-090-T12: while it runs, Stop is the only action, and it is the owner's card.
      await until(`!!document.querySelector('${row} [data-testid="cj-stop"]')`, 5000);
      // B-607: Enter held down on Stop asks once.
      await evaluate(`document.querySelector('${row} [data-testid="cj-stop"] button').focus()`);
      await hold(page, 'Enter', 1500);
      await until(
        `document.querySelector('${row} [data-testid="cj-act-note"]')?.textContent.includes('approval card')`,
        10000,
      );
      assert.deepEqual(asked, ['coding.stop_job']);
      assert.deepEqual(pendingTools(), ['coding.stop_job']);
      const [stopCard] = store.ledger.pendingApprovals();
      store.decide(stopCard.id, 'reject', 'owner');

      say('12 passing\n');
      finish();
      await until(
        `document.querySelector('${row} [data-testid="cj-output"]')?.textContent.includes('12 passing')`,
        10000,
      );
      await until(
        `document.querySelector('${row} [data-testid="cj-live"]')?.textContent.includes('The job has ended')`,
        10000,
      );

      // A reload shows the output again, from what the service keeps.
      await page('Page.reload', { ignoreCache: true });
      await until(`document.querySelector('${row} .toggle button')?.getAttribute('aria-expanded') === 'true'`, 30000);
      await until(
        `document.querySelector('${row} [data-testid="cj-output"]')?.textContent.includes('installing')`,
        10000,
      );
      assert.match(await evaluate(`document.querySelector('${row} .state').textContent`), /^\s*Finished\s*$/);

      // Ended, no PR: Open PR (the coding.push_pr card) and Ask for changes; never a merge button.
      await openTab(2);
      await until(`!!document.querySelector('${row} [data-testid="cj-hidden"]')`, 10000);
      const hidden = await evaluate(`document.querySelector('${row} [data-testid="cj-hidden"]').textContent`);
      assert.match(hidden, /1 secret value hidden in these changes/);
      await openTab(3);
      await until(`!!document.querySelector('${row} [data-testid="cj-open-pr"]')`, 10000);
      assert.match(await evaluate(`document.querySelector('${row} [data-testid="cj-view"]').textContent`), /no PR yet/);
      assert.equal(
        await evaluate(
          `[...document.querySelectorAll('nerv-coding-jobs-card button')].some((b) => /merge/i.test(b.textContent))`,
        ),
        false,
      );
      // B-607: two quick clicks ask once.
      await evaluate(
        `{ const b = document.querySelector('${row} [data-testid="cj-open-pr"] button'); b.click(); b.click(); }`,
      );
      await until(
        `document.querySelector('${row} [data-testid="cj-act-note"]')?.textContent.includes('approval card')`,
        10000,
      );
      assert.equal(asked.filter((t) => t === 'coding.push_pr').length, 1);
      assert.ok(pendingTools().includes('coding.push_pr'));
      const cards = store.db.prepare("SELECT args FROM actions WHERE tool = 'coding.push_pr'").all();
      assert.match(JSON.stringify(cards), /1 secret value hidden in these changes/);
      await evaluate(
        `(() => { const t = document.querySelector('${row} [data-testid="cj-change-text"]'); t.value = 'rename the helper'; })()`,
      );
      await evaluate(`document.querySelector('${row} [data-testid="cj-ask-changes"] button').click()`);
      // F-216-T11 (owner, 2026-12-23): the press itself starts it, with no card. The note of Open PR stands there until then.
      const note = `document.querySelector('${row} [data-testid="cj-act-note"]')?.textContent.trim()`;
      await until(`${note} && !${note}.includes('approval card') && ${note} !== 'Starting…'`, 10000);
      assert.equal(await evaluate(note), 'Started.');
      assert.ok(!pendingTools().includes('coding.followup_job'), 'no card waits');
      const followUps = store.db
        .prepare(
          "SELECT s.source AS source, a.args AS args FROM actions a JOIN sorties s ON s.id = a.sortie_id WHERE a.tool = 'coding.followup_job'",
        )
        .all()
        .map((r) => ({ source: r.source, args: JSON.parse(String(r.args)) }));
      assert.deepEqual(followUps, [{ source: 'owner-press', args: { jobId, prompt: 'rename the helper' } }]);
      // The new run is a job of its own in the list, in the first one's folder; the rest of the test stays on the first.
      const next = `nerv-coding-jobs-card li[data-job^="${jobId}-c"]`;
      await until(`/Finished/.test(document.querySelector('${next} .state')?.textContent ?? '')`, 30000);
      assert.equal(runs.length, 2);
      assert.equal(runs[1].folder, runs[0].folder);
      assert.match(runs[1].prompt, /rename the helper/);
      assert.equal(await evaluate(`document.querySelectorAll('nerv-coding-jobs-card li[data-job]').length`), 2);
      assert.equal(
        await evaluate(`document.querySelector('${row} .toggle button').getAttribute('aria-expanded')`),
        'true',
        'the first job stays open',
      );

      // With its PR open: Approve, whose approved card approves that commit and nothing that merges.
      prOpen = true;
      await evaluate(`document.querySelector('${row} .toggle button').click()`);
      await until(`!document.querySelector('${row} [data-testid="cj-view"]')`, 5000);
      await evaluate(`document.querySelector('${row} .toggle button').click()`);
      await openTab(3);
      await until(`!!document.querySelector('${row} [data-testid="cj-approve"]')`, 10000);
      assert.match(await evaluate(`document.querySelector('${row} [data-testid="cj-view"]').textContent`), /#7/);
      await evaluate(`document.querySelector('${row} [data-testid="cj-approve"] button').click()`);
      await until(
        `document.querySelector('${row} [data-testid="cj-act-note"]')?.textContent.includes('approval card')`,
        10000,
      );
      const approveCard = store.db
        .prepare(
          "SELECT p.id AS id FROM approvals p JOIN actions a ON a.id = p.action_id WHERE a.tool = 'coding.approve_pr' AND p.decision IS NULL",
        )
        .get();
      const approved = store.decide(/** @type {{ id: string }} */ (approveCard).id, 'approve', 'owner');
      assert.equal((await settledOutcome(approved)).error, undefined);
      assert.deepEqual(
        ghCalls.filter((args) => args[1] !== 'view'),
        [
          [
            ...['api', '-X', 'POST', 'repos/voidbrain/sample/pulls/7/reviews'],
            ...['-f', `commit_id=${jobHead()}`, '-f', 'event=APPROVE'],
          ],
        ],
      );
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the job view open');

      // B-516-T08: its PR merged or closed: Open PR is there only when the branch has work that PR does not have.
      const again = async (state, commits) => {
        prState = state;
        prCommits = commits;
        await evaluate(`document.querySelector('${row} .toggle button').click()`);
        await until(`!document.querySelector('${row} [data-testid="cj-view"]')`, 5000);
        await evaluate(`document.querySelector('${row} .toggle button').click()`);
        await openTab(3);
        await until(
          `document.querySelector('${row} [data-testid="cj-pr"]')?.textContent.trim().endsWith('${state.toLowerCase()}')`,
          10000,
        );
        return evaluate(
          `['cj-open-pr', 'cj-approve'].filter((id) => document.querySelector('${row} [data-testid="' + id + '"]'))`,
        );
      };
      const head = execFileSync('git', ['-C', repo, 'rev-parse', `coding/${jobId}`], { encoding: 'utf8' }).trim();
      assert.deepEqual(await again('MERGED', [head]), []);
      assert.deepEqual(await again('MERGED', ['a'.repeat(40)]), ['cj-open-pr']);
      assert.deepEqual(await again('CLOSED', ['a'.repeat(40)]), ['cj-open-pr']);
      assert.deepEqual(await again('OPEN', ['a'.repeat(40)]), ['cj-approve']);

      await choose(evaluate, SELECT.lang, 'it');
      await until(`document.querySelector('${row} .toggle')?.textContent.includes('Nascondi')`, 5000);
      assert.match(await evaluate(`document.querySelector('${row} .state').textContent`), /^\s*Finito\s*$/);
      await openTab(4);
      await until(
        `document.querySelector('${row} [data-testid="cj-live"]')?.textContent.includes('Il lavoro è finito')`,
        10000,
      );

      await page('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: true });
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(await evaluate('document.documentElement.scrollWidth <= 320'), true, 'no sideways scroll at 320 px');
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe at 320 px');
      assert.deepEqual(errors, []);
    });
  } finally {
    await new Promise((done) => {
      server.close(done);
      server.closeAllConnections();
    });
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
