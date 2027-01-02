// F-239-T11: a job that changed a file its step does not name is looked at before its pull request. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it, test } from 'node:test';
import type { AllowedCodingRepo } from '../src/coding-job.ts';
import type { CodingPrProposal } from '../src/coding-job-runner.ts';
import { EvaJobs } from '../src/eva-jobs.ts';
import { ADD_ONLY_FILES, strayFiles, strayHeldBy } from '../src/job-rules.ts';
import { neighboursOf } from '../src/job-neighbours.ts';
import type { JobsOnPrs } from '../src/job-on-pr.ts';
import { prBody, proposeJobPr } from '../src/job-pr.ts';
import { waitsForJob, WAITS_FOR_JOB } from '../src/pr-roles.ts';
import { shippedSteps } from '../src/queues.ts';
import { world as reviews, sha } from './fixtures/review-world.ts';

const named = ['src/a.ts', 'web/lamp/**', 'docs/work/tasks/F-001-T01.json'];

test('F-239-T11: the files a job changed beyond those its step names, add-only files left out', () => {
  const changed = ['src/a.ts', 'web/lamp/on.ts', 'src/b.ts', 'docs/work/records/F-001.md', 'docs/BACKLOG.md'];
  assert.deepEqual(strayFiles(changed, named, ADD_ONLY_FILES), ['src/b.ts']);
  assert.deepEqual(
    strayFiles(['src/b.ts'], ['AGENTS.md', 'generated:x'], ADD_ONLY_FILES),
    [],
    'no files named: no guess',
  );
});

test('F-239-T11: a stray file that another running job names holds the PR; the rest do not', () => {
  const others = [
    { on: 'alpha:F-002-T01', resources: ['src/c.ts'] },
    { on: 'alpha:F-003-T01', resources: ['src/b.ts'] },
  ];
  assert.deepEqual(strayHeldBy(['src/b.ts', 'src/d.ts'], others), { on: 'alpha:F-003-T01', file: 'src/b.ts' });
  assert.equal(strayHeldBy(['src/d.ts'], others), null);
});

test('F-239-T11: the PR says the stray files in one line', () => {
  const facts = { report: 'Changed a. Tests pass. Nothing left.', stat: '', actedBy: 'x', misfits: [], max: 20_000 };
  assert.match(
    prBody({ ...facts, strays: ['src/b.ts', 'src/d.ts'] }),
    /^Files changed that the step does not name: src\/b\.ts, src\/d\.ts\.$/m,
  );
  assert.doesNotMatch(prBody({ ...facts, strays: [] }), /does not name/);
});

const ME = 'f-001-t01-0a1b2c3d';
const OTHER = 'f-002-t01-1b2c3d4e';

/** A repository where the job `ME` changed `files` on its branch, and `tasks` are the steps' own files on main. */
function repository(files: string[], tasks: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-strays-')));
  const dir = join(root, 'alpha');
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  const commit = (message: string) => {
    git('add', '-A');
    git('-c', 'user.name=One', '-c', 'user.email=one@example.com', 'commit', '-qm', message);
  };
  git('init', '-q', '-b', 'main');
  for (const [id, text] of Object.entries(tasks)) write(`docs/work/tasks/${id}.json`, text);
  write('src/a.ts', 'one\n');
  commit('start');
  git('checkout', '-q', '-b', `coding/${ME}`);
  for (const file of files) write(file, 'two\n');
  commit('work');
  git('checkout', '-q', 'main');
  const db = new DatabaseSync(':memory:');
  new EvaJobs(db);
  const repo = { id: 'alpha', localPath: dir, defaultBranch: 'main' } as AllowedCodingRepo;
  return {
    ...{ db, dir, git, repo, neighbours: neighboursOf({ db, allowlist: () => [repo] }) },
    runs: (job: string) =>
      db
        .prepare(
          "INSERT INTO eva_jobs(id,sortie_id,lock_key,hash,state,started) VALUES(?,'s','coding:alpha','h','running',?)",
        )
        .run(`coding-${job}`, new Date().toISOString()),
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}
const names = (...resources: string[]) => JSON.stringify({ title: 'Invented', status: 'implemented', resources });

/** The job ends: the card it proposes, if any, and what the owner is told. */
async function ends(r: ReturnType<typeof repository>, onPr?: CodingPrProposal['args']) {
  const cards: CodingPrProposal[] = [];
  const told: string[] = [];
  const worktreePath = join(dirname(r.dir), 'alpha.worktrees', `job-${ME}`);
  const testResult = { passed: true, summary: 'ok', report: 'Changed a. Tests pass. Nothing left.' };
  const res = { status: 'completed', branch: `coding/${ME}`, worktreePath, testResult };
  const signal = AbortSignal.timeout(30_000);
  await proposeJobPr(
    {
      ...{ repo: r.repo, jobId: ME, stepId: 'F-001-T01', actedBy: 'Acted by: x.', judged: false, signal },
      ...{ res: res as never, neighbours: r.neighbours },
    },
    { message: 'Invented line.', actor: 'x' } as never,
    {
      proposePr: async (p) => void cards.push(p),
      notify: (message) => void told.push(message),
      ...(onPr ? { onPrs: { card: async () => onPr } as unknown as JobsOnPrs } : {}),
    },
  );
  return { card: cards[0]?.args, told };
}

describe('F-239-T11: a job ends beside others', { skip: process.platform === 'win32' }, () => {
  it('a file another running job names makes the PR a draft that names that job and is no fault of the record', async () => {
    const r = repository(['src/a.ts', 'src/b.ts'], { 'F-001-T01': names('src/a.ts'), 'F-002-T01': names('src/b.ts') });
    try {
      r.runs(OTHER);
      const { card } = await ends(r);
      assert.equal(card!.draft, true);
      assert.match(card!.body, /^Files changed that the step does not name: src\/b\.ts\.$/m);
      assert.match(card!.body, /- job 1b2c3d4e \(alpha:F.002.T01\), which names src\/b\.ts/);
      assert.doesNotMatch(card!.body, /does not fit this result/);
      assert.deepEqual([...shippedSteps(['alpha:F-002-T01'], [{ repo: 'alpha', ref: 'PR #1', text: card!.body }])], []);
      assert.equal(
        waitsForJob(card!.body, () => [OTHER]),
        true,
      );
      assert.equal(
        waitsForJob(card!.body, () => ['f-003-t01-2c3d4e5f']),
        false,
        'that job ended',
      );
    } finally {
      r.close();
    }
  });

  it('with no such job, or none that names the file, the PR opens as before, its line in it', async () => {
    const r = repository(['src/b.ts'], { 'F-001-T01': names('src/a.ts'), 'F-002-T01': names('src/c.ts') });
    try {
      r.runs(OTHER);
      const { card } = await ends(r);
      assert.equal(card!.draft, undefined);
      assert.match(card!.body, /does not name: src\/b\.ts\.$/m);
    } finally {
      r.close();
    }
  });

  for (const [what, tasks] of [
    ['its own step', { 'F-002-T01': names('src/b.ts') }],
    ['its own step, which is no JSON', { 'F-001-T01': '{', 'F-002-T01': names('src/b.ts') }],
    ['the other job’s step', { 'F-001-T01': names('src/a.ts') }],
  ] as [string, Record<string, string>][])
    it(`what cannot be read counts as a shared file: ${what}`, async () => {
      const r = repository(['src/b.ts'], tasks);
      try {
        r.runs(OTHER);
        const { card } = await ends(r);
        assert.equal(card!.draft, true);
        assert.equal(
          waitsForJob(card!.body, () => [OTHER]),
          true,
        );
      } finally {
        r.close();
      }
    });

  it('files that cannot be read are said, and hold the PR only while another job runs', async () => {
    const r = repository(['src/b.ts'], {});
    try {
      const { card } = await ends(r);
      assert.match(card!.body, /^The files changed could not be held against those the step names\.$/m);
      assert.equal(card!.draft, undefined);
    } finally {
      r.close();
    }
  });

  it('a job for an open PR is held too: no card while the other runs, then one that names the files it added', async () => {
    const r = repository(['src/a.ts', 'src/b.ts'], { 'F-001-T01': names('src/a.ts'), 'F-002-T01': names('src/b.ts') });
    try {
      r.git('update-ref', 'refs/remotes/origin/feat/open', 'main');
      const onPr = { branch: `coding/${ME}`, prBranch: 'feat/open', diffSummary: 'Commits (1)', body: '' } as never;
      r.runs(OTHER);
      const held = await ends(r, onPr);
      assert.equal(held.card, undefined);
      assert.match(held.told[0]!, /1b2c3d4e/);
      r.db.exec("UPDATE eva_jobs SET state='completed'");
      const { card } = await ends(r, onPr);
      assert.match(card!.diffSummary, /does not name: src\/b\.ts\./);
      // What the PR held before is none of the job's.
      r.git('update-ref', 'refs/remotes/origin/feat/open', `coding/${ME}`);
      assert.equal((await ends(r, onPr)).card!.diffSummary, 'Commits (1)');
    } finally {
      r.close();
    }
  });
});

test('F-239-T11: a file name is text in the PR: it pings nobody, closes nothing and names no other step', () => {
  const facts = { report: '', stat: '', actedBy: 'x', misfits: [], max: 20_000 };
  const body = prBody({ ...facts, strays: ['Fixes #12.md', 'a/@someone', 'F-009-T01.md', `x\n\n${WAITS_FOR_JOB}\n`] });
  assert.doesNotMatch(body, /#12|@someone|F-009-T01/);
  assert.equal(body.split('\n').filter((l) => l.startsWith('**')).length, 0, 'no line of its own');
});

test('F-239-T11: the draft is ready once the other job ended; while that cannot be read it stays one', async () => {
  const body = `${WAITS_FOR_JOB}\n\n- job 1b2c3d4e (alpha:F-002-T01), which names src/b.ts`;
  const pr = { number: 1, head: sha('a'), branch: `coding/${ME}`, files: ['src/b.ts'], draft: true, body };
  let jobs = (): string[] => [OTHER];
  const w = reviews([pr], { running: () => jobs() });
  await w.look();
  assert.equal(w.prs[0]!.draft, true);
  jobs = () => {
    throw new Error('invented');
  };
  await w.look();
  assert.equal(w.prs[0]!.draft, true);
  jobs = () => [];
  await w.look();
  assert.equal(w.prs[0]!.draft, false);
  const records = reviews([{ ...pr, files: ['docs/work/a.md'], draft: true }], { running: () => [OTHER] });
  await records.look();
  assert.equal(records.prs[0]!.draft, true, 'one that changed only records waits as well');
  assert.equal(
    waitsForJob(`${WAITS_FOR_JOB}\n\nsomething else`, () => []),
    true,
    'a hold whose job is not read',
  );
  assert.equal(
    waitsForJob(`${body}\n- another\n\nMore.`, () => []),
    true,
    'one of its lines is not read',
  );
  assert.equal(
    waitsForJob(`${body}\n\nMore.\n- x`, () => []),
    false,
  );
  assert.equal(
    waitsForJob('Invented.', () => [OTHER]),
    false,
  );
});
