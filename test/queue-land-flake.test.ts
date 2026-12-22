// B-441-T13: a PR whose failed check is a known flake (listed in the records) is re-run once by NERV itself, never
// twice; one line in the queue log and the message. Invented PRs and runs.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { failedRunsFor } from '../src/github-actions.ts';
import { landGreenPrs, landGreenText } from '../src/queue-land.ts';

const sha = (n: number) => String(n).padStart(40, '0');
const failedPr = (number: number, check: string) => ({
  number,
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headRefOid: sha(number),
  baseRefName: 'main',
  headRefName: `branch-${number}`,
  reviewDecision: '',
  statusCheckRollup: [{ name: check, status: 'COMPLETED', conclusion: 'FAILURE' }],
  comments: [],
});
const idle = { rows: () => [], request: () => ({}) };
const flakes = [{ record: 'B-444', check: 'windows-2' }];

describe('B-441-T13 a known flaky check is re-run once', () => {
  it('re-runs a failed check listed as a known flake, says so, and does not name the PR as failing', async () => {
    const reran: number[] = [];
    const r = await landGreenPrs('alpha', {
      lander: idle,
      list: async () => [failedPr(1, 'windows-2'), failedPr(2, 'tests-1')],
      flakes,
      rerun: async (t: { pr: number }) => {
        reran.push(t.pr);
        return true;
      },
    } as never);
    assert.deepEqual(reran, [1], 'only the known flake, once');
    assert.deepEqual(
      r.failing.map((f) => f.pr),
      [2],
    );
    const line = landGreenText(1, 'alpha', 12, 10, r);
    assert.match(line, /re-ran #1 once \(known flake B-444\)/);
    assert.ok(!line.includes('\n'));
  });

  it('never a second time: a re-run that is refused (already re-run) leaves the PR failing', async () => {
    const r = await landGreenPrs('alpha', {
      lander: idle,
      list: async () => [failedPr(1, 'windows-2')],
      flakes,
      rerun: async () => false,
    } as never);
    assert.deepEqual(
      r.failing.map((f) => f.pr),
      [1],
    );
    assert.ok(!landGreenText(1, 'alpha', 12, 10, r).includes('re-ran'));
  });

  it('a PR with one known flake and one other failed check is not re-run', async () => {
    const pr = failedPr(1, 'windows-2');
    pr.statusCheckRollup.push({ name: 'tests-1', status: 'COMPLETED', conclusion: 'FAILURE' });
    let calls = 0;
    const r = await landGreenPrs('alpha', {
      lander: idle,
      list: async () => [pr],
      flakes,
      rerun: async () => {
        calls++;
        return true;
      },
    } as never);
    assert.equal(calls, 0);
    assert.deepEqual(
      r.failing.map((f) => f.pr),
      [1],
    );
  });

  it('only a run on its first attempt is re-run', () => {
    const target = { repo: 'alpha', pr: 5, head: sha(5) };
    const run = (id: number, run_attempt: number) => ({
      id,
      run_attempt,
      head_sha: sha(5),
      event: 'pull_request',
      head_repository: { full_name: 'voidbrain/alpha' },
      pull_requests: [{ number: 5 }],
      status: 'completed',
      conclusion: 'failure',
    });
    const runs = [run(10, 1), run(11, 2)];
    assert.deepEqual(failedRunsFor(runs, target, 'branch-5', true), [10]);
    assert.deepEqual(failedRunsFor(runs, target, 'branch-5'), [10, 11], 'the owner card still reruns any failed run');
  });
});
