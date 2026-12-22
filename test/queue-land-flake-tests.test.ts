// B-441-T13, review of #2242: a known flake is one test the records list, never a whole check. When its shard fails, the
// jobs that only report other jobs' results fail with it (ci.yml `needs:`), and they do not stop the one re-run.
// Invented PRs, runs and logs in the shapes GitHub answers.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { failedTests, FlakeRerunner, readKnownFlakes, type KnownFlakes } from '../src/flaky-rerun.ts';
import { landGreenPrs } from '../src/queue-land.ts';

const HEAD = 'a'.repeat(40);
const TEST = 'F-900: the worker answers (en)';
const known: KnownFlakes = {
  repo: 'alpha',
  aggregates: { windows: 'Every shard passed', 'full-suite': 'Complete evidence' },
  flakes: [{ record: 'B-900', check: 'windows-3', test: TEST }],
};
const failed = (name: string, step: string, id: number) => ({
  id,
  name,
  conclusion: 'failure',
  steps: [
    { name: 'Set up job', conclusion: 'success' },
    { name: step, conclusion: 'failure' },
  ],
});
const shard = failed('windows-3', 'npm run test', 31);
const aggregates = [failed('windows', 'Every shard passed', 32), failed('full-suite', 'Complete evidence', 33)];
const at = '2026-12-20T15:06:06.6958941Z ';
const quiet = (...names: string[]) =>
  [
    ...names.map((n) => `✖ ${n} (test\\worker.test.ts:54)`),
    '  Error: no answer',
    `✖ tests 9, pass 8, fail ${names.length}, 100 ms`,
  ]
    .map((l) => at + l)
    .join('\r\n');
const prView = {
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'BLOCKED',
  headRefOid: HEAD,
  baseRefName: 'main',
  headRefName: 'branch-5',
  headRepositoryOwner: { login: 'voidbrain' },
  statusCheckRollup: ['windows-3', 'windows', 'full-suite'].map((name) => ({
    name,
    status: 'COMPLETED',
    conclusion: 'FAILURE',
  })),
};
const run = (id: number, run_attempt = 1) => ({
  id,
  run_attempt,
  head_sha: HEAD,
  event: 'pull_request',
  head_repository: { full_name: 'voidbrain/alpha' },
  pull_requests: [{ number: 5 }],
  status: 'completed',
  conclusion: 'failure',
});

function github(over: { runs?: unknown[]; jobs?: unknown[]; log?: string; refuseFrom?: number } = {}) {
  const posts: string[] = [];
  const gh = async (args: string[]) => {
    const path = args.find((a) => a.startsWith('repos/')) ?? '';
    if (args[0] === 'pr') return JSON.stringify(prView);
    if (path.endsWith('/rerun-failed-jobs')) {
      posts.push(path);
      if (posts.length >= (over.refuseFrom ?? Infinity)) throw new Error('HTTP 502');
      return '';
    }
    if (path.includes('/actions/runs?')) return JSON.stringify({ workflow_runs: over.runs ?? [run(10)] });
    if (path.includes('/jobs?')) {
      const jobs = over.jobs ?? [shard, ...aggregates];
      return JSON.stringify({ total_count: jobs.length, jobs });
    }
    if (path.endsWith('/logs')) return over.log ?? quiet(TEST);
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  return { posts, gh };
}
const target = { repo: 'alpha', pr: 5, head: HEAD };

describe('B-441-T13 the failing test decides, not the check', () => {
  it('re-runs once a shard that failed on a listed test, with the aggregate jobs that failed with it', async () => {
    const g = github();
    const rerunner = new FlakeRerunner(known, g.gh);
    const r = await landGreenPrs('alpha', {
      lander: { rows: () => [], request: () => ({}) },
      list: async () => [{ number: 5, comments: [], ...prView }],
      flakes: known.flakes,
      aggregates: Object.keys(known.aggregates),
      rerun: (t) => rerunner.rerun(t),
    });
    assert.deepEqual(r.reran, [{ pr: 5, record: 'B-900' }]);
    assert.deepEqual(r.failing, []);
    assert.deepEqual(g.posts, ['repos/voidbrain/alpha/actions/runs/10/rerun-failed-jobs']);
  });

  it('leaves the same shard failing on a test no record lists, alone or beside a listed one', async () => {
    for (const log of [quiet('F-901: a real failure'), quiet(TEST, 'F-901: a real failure'), 'npm error', '']) {
      const g = github({ log });
      assert.equal(await new FlakeRerunner(known, g.gh).rerun(target), null);
      assert.deepEqual(g.posts, []);
    }
  });

  it('leaves a shard whose log was cut: the names found are fewer than the failures it counts', async () => {
    const line = `✖ ${TEST} (test\\worker.test.ts:54)`;
    const cut = [
      [line, '✖ tests 9, pass 7, fail 2, 100 ms'],
      [line, '✖ tests 9, pass 7, fail 1, cancelled 1, 100 ms'],
      [
        `not ok 1 - ${TEST}`,
        '  ---',
        "  failureType: 'testCodeFailure'",
        '  ...',
        '# tests 9',
        '# fail 2',
        '# cancelled 0',
      ],
      [line],
    ];
    for (const lines of cut) {
      const g = github({ log: lines.map((l) => at + l).join('\n') });
      assert.equal(await new FlakeRerunner(known, g.gh).rerun(target), null, lines.join(' | '));
      assert.deepEqual(g.posts, []);
    }
  });

  it('says a re-run it started even when the request for a second run fails', async () => {
    const g = github({ runs: [run(10), run(11)], refuseFrom: 2 });
    assert.equal(await new FlakeRerunner(known, g.gh).rerun(target), 'B-900');
    assert.equal(g.posts.length, 2);
  });

  it('leaves a run where another job failed, or an aggregate failed on a step of its own', async () => {
    for (const other of [failed('checks', 'Backlog', 34), failed('windows', 'Coverage dropped', 32)]) {
      const g = github({ jobs: [shard, other] });
      assert.equal(await new FlakeRerunner(known, g.gh).rerun(target), null);
      assert.deepEqual(g.posts, []);
    }
  });

  it('never posts twice: not after a refused re-run that left the run on attempt 1, nor in two passes at once', async () => {
    const refused = github({ refuseFrom: 1 });
    const first = new FlakeRerunner(known, refused.gh);
    await assert.rejects(first.rerun(target), /502/);
    assert.equal(await first.rerun(target), null);
    assert.equal(refused.posts.length, 1);

    const both = github();
    const second = new FlakeRerunner(known, both.gh);
    const said = await Promise.all([second.rerun(target), second.rerun(target)]);
    assert.deepEqual(said.filter(Boolean), ['B-900']);
    assert.equal(both.posts.length, 1);
  });

  it('never re-runs a head that has a failed run past its first attempt', async () => {
    const g = github({ runs: [run(10), run(11, 2)] });
    assert.equal(await new FlakeRerunner(known, g.gh).rerun(target), null);
    assert.deepEqual(g.posts, []);
  });

  it('re-runs nothing in a repository the list is not for', async () => {
    const g = github();
    assert.equal(await new FlakeRerunner({ ...known, repo: 'beta' }, g.gh).rerun(target), null);
    assert.deepEqual(g.posts, []);
  });
});

describe('B-441-T13 the failing tests of a job log', () => {
  it('reads the quiet reporter and TAP, without the suites that failed because of a test in them', () => {
    assert.deepEqual(failedTests(quiet(TEST, 'B-1: b')), [TEST, 'B-1: b']);
    const tap = [
      'ok 1 - fine',
      '    not ok 1 - inner \\# one',
      '      ---',
      "      failureType: 'testCodeFailure'",
      '      ...',
      'not ok 2 - suite',
      '  ---',
      "  failureType: 'subtestsFailed'",
      '  ...',
      '# fail 1',
      '# cancelled 0',
    ];
    assert.deepEqual(failedTests(tap.map((l) => at + l).join('\n')), ['inner # one']);
  });
});

describe('B-441-T13 docs/work/known-flakes.json', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const list = readKnownFlakes(`${root}docs/work/known-flakes.json`);
  const ci = readFileSync(`${root}.github/workflows/ci.yml`, 'utf8');

  it('names records that are still open and tests that exist', () => {
    assert.ok(list.flakes.length);
    const files = JSON.parse(readFileSync(`${root}docs/work/known-flakes.json`, 'utf8')).flakes as {
      record: string;
      file: string;
      test: string;
    }[];
    for (const f of files) {
      assert.ok(existsSync(`${root}docs/work/records/${f.record}.json`), f.record);
      const steps = readdirSync(`${root}docs/work/tasks`)
        .filter((name) => name.startsWith(`${f.record}-T`))
        .map((name) => JSON.parse(readFileSync(`${root}docs/work/tasks/${name}`, 'utf8')).status as string);
      assert.ok(
        steps.some((status) => status !== 'closed' && status !== 'verified'),
        `${f.record} is closed: take "${f.test}" out of docs/work/known-flakes.json`,
      );
      const source = readFileSync(`${root}${f.file}`, 'utf8').replaceAll('${language}', 'en');
      assert.ok(source.includes(f.test.replace(/\(it\)$/, '(en)')), `${f.file}: ${f.test}`);
    }
  });

  it('names aggregate jobs and their steps as ci.yml does', () => {
    for (const [job, step] of Object.entries(list.aggregates)) {
      const at = ci.indexOf(`\n  ${job}:\n`);
      assert.ok(at > 0, job);
      const next = ci.slice(at + 1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
      assert.ok(ci.slice(at, next < 0 ? undefined : at + 1 + next).includes(`- name: ${step}\n`), `${job}: ${step}`);
    }
  });

  it('a missing list re-runs nothing', () => {
    assert.deepEqual(readKnownFlakes(`${root}docs/work/no-such-list.json`), { repo: '', aggregates: {}, flakes: [] });
  });
});
