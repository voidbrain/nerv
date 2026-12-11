// F-185-T13: the closing sweep's proposal from evidence (pure table tests) and `nerv queue N sweep` with a fake gh on
// PATH. Invented steps, PRs and commits only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { QueueBatch } from '../src/queue-store.ts';
import {
  checkWordsIn,
  SWEEP_CHECK_WORDS,
  sweepProposal,
  type StepEvidence,
  type SweepRun,
} from '../src/queue-sweep.ts';

const run = (extra: Partial<SweepRun> = {}): SweepRun => ({
  databaseId: 7,
  workflowName: 'CI',
  status: 'completed',
  conclusion: 'success',
  attempt: 1,
  event: 'push',
  headBranch: 'main',
  ...extra,
});
const merged = { state: 'MERGED', mergeCommit: 'abcdef1234567' };
const task = { category: 'code', acceptance: ['A unit test committed failing first'] };
const batch = (steps: { step: string; state?: 'open' | 'done' | 'skipped'; pr?: number | null }[]): QueueBatch => ({
  queue: 1,
  batch: 3,
  frozen: '2026-12-11T10:00:00.000Z',
  steps: steps.map((s) => ({
    step: s.step,
    state: s.state ?? 'done',
    pr: s.pr === undefined ? 5 : s.pr,
    note: null,
    updated: null,
  })),
});
const one = (ev: StepEvidence, pr: number | null = 5) =>
  sweepProposal(batch([{ step: 'alpha:F-001-T01', pr }]), new Map([['alpha:F-001-T01', ev]]));

describe('F-185-T13 sweepProposal', () => {
  it('closes a done step whose PR merged and whose CI on main passed on the first attempt', () => {
    const [i] = one({ task, pr: merged, runs: [run(), run({ databaseId: 8, workflowName: 'CodeQL' })] });
    assert.equal(i!.verdict, 'close');
    assert.deepEqual(i!.runs, [7, 8]);
    assert.match(i!.reason, /merged as abcdef123/);
  });

  const kept: [string, StepEvidence, RegExp, (number | null)?][] = [
    ['a later attempt', { task, pr: merged, runs: [run({ attempt: 2 })] }, /rerun, possible flake/],
    ['a failed run', { task, pr: merged, runs: [run({ conclusion: 'failure' })] }, /CI on main failed \(CI\)/],
    [
      'a run still going',
      { task, pr: merged, runs: [run({ status: 'in_progress', conclusion: null })] },
      /still running/,
    ],
    [
      'no run on main',
      { task, pr: merged, runs: [run({ headBranch: 'queue-a/batch-1', event: 'pull_request' })] },
      /no CI run on abcdef123/,
    ],
    [
      'an owner-check category',
      { task: { ...task, category: 'owner-check' }, pr: merged, runs: [run()] },
      /category owner-check/,
    ],
    [
      'a night-run category',
      { task: { ...task, category: 'night-run' }, pr: merged, runs: [run()] },
      /category night-run/,
    ],
    [
      'a visual acceptance line',
      { task: { acceptance: ['A visual check at 320 px'] }, pr: merged, runs: [run()] },
      /"visual check"/,
    ],
    ['an unmerged PR', { task, pr: { state: 'OPEN', mergeCommit: null }, runs: null }, /#5 is open, not merged/],
    [
      'an unreadable PR',
      { task, pr: 'gh failed: HTTP 502', runs: null },
      /evidence unreadable \(gh failed: HTTP 502\)/,
    ],
    [
      'an unreadable task file',
      { task: 'gh failed: Not Found', pr: merged, runs: [run()] },
      /evidence unreadable \(gh failed: Not Found\)/,
    ],
    ['no PR named', { task, pr: null, runs: null }, /no PR named/, null],
  ];
  for (const [name, ev, reason, pr] of kept)
    it(`keeps it implemented with the reason: ${name}`, () => {
      const [i] = one(ev, pr === undefined ? 5 : pr);
      assert.equal(i!.verdict, 'keep');
      assert.match(i!.reason, reason);
    });

  it('names every check word, and only those', () => {
    for (const w of SWEEP_CHECK_WORDS) assert.equal(checkWordsIn(`Then a ${w.toUpperCase()} by hand`), w);
    assert.equal(checkWordsIn('The live index serves the batch; a unit test'), null);
  });

  it('closes an answered owner question with the answer as evidence, and the steps that answer settles', () => {
    const items = sweepProposal(
      batch([
        { step: 'alpha:F-002-T01', state: 'skipped', pr: null },
        { step: 'alpha:F-002-T03', state: 'open' },
      ]),
      new Map([
        [
          'alpha:F-002-T01',
          {
            task: {
              category: 'owner-check',
              acceptance: [
                '🧑 Owner question, in plain words: keep the demo?',
                'Owner 2026-12-09 in chat ("drop it"): F-002-T02 is not done',
              ],
            },
            pr: null,
            runs: null,
          },
        ],
      ]),
    );
    assert.deepEqual(
      items.map((i) => [i.step, i.verdict]),
      [
        ['alpha:F-002-T01', 'close'],
        ['alpha:F-002-T02', 'close'],
      ],
    );
    assert.match(items[0]!.reason, /owner question answered: Owner 2026-12-09/);
    assert.match(items[1]!.reason, /settled by alpha:F-002-T01/);
  });

  it('an unanswered owner question is no evidence', () => {
    const [i] = one({ task: { acceptance: ['🧑 Owner question: keep it?'] }, pr: null, runs: null }, null);
    assert.equal(i!.verdict, 'keep');
  });
});

describe('F-185-T13 nerv queue N sweep, with a fake gh on PATH', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  // The fake gh is a sh script, which Windows cannot run (as test/coding-job.test.ts); the proposal itself is covered
  // on Windows by the table tests and readSweepEvidence with an injected runner above.
  it('prints the proposal, and --json', { skip: process.platform === 'win32' }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-sweep-cli-'));
    const bin = mkdtempSync(join(tmpdir(), 'nerv-sweep-bin-'));
    roots.push(home, bin);
    // The fake gh answers by its arguments: the task files on main, PR 21 merged, PR 22 open, the runs on the merge.
    writeFileSync(
      join(bin, 'gh'),
      [
        '#!/bin/sh',
        'case "$*" in',
        `  *contents/docs/work/tasks/F-001-T01.json*) echo '{"category":"code","acceptance":["A unit test"]}' ;;`,
        `  *contents/docs/work/tasks/F-001-T02.json*) echo '{"category":"code","acceptance":["A unit test"]}' ;;`,
        `  "pr view 21 "*) echo '{"state":"MERGED","mergeCommit":{"oid":"1234567890abc"}}' ;;`,
        `  "pr view 22 "*) echo '{"state":"OPEN","mergeCommit":null}' ;;`,
        `  "run list "*) echo '[{"databaseId":99,"workflowName":"CI","status":"completed","conclusion":"success","attempt":1,"event":"push","headBranch":"main"}]' ;;`,
        `  "pr list "*) echo '[]' ;;`,
        '  *) echo "unexpected: $*" >&2; exit 1 ;;',
        'esac',
      ].join('\n'),
    );
    chmodSync(join(bin, 'gh'), 0o755);
    const cli = (...a: string[]) =>
      new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
        execFile(
          process.execPath,
          ['src/cli.ts', ...a],
          { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9', PATH: bin + delimiter + process.env.PATH } },
          (err, stdout, stderr) => done({ status: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
        ),
      );
    for (const a of [
      ['freeze', 'alpha:F-001-T01', 'alpha:F-001-T02'],
      ['done', 'alpha:F-001-T01', '--pr', '21'],
      ['done', 'alpha:F-001-T02', '--pr', '22'],
    ])
      assert.equal((await cli('queue', '1', ...a)).status, 0);
    const text = await cli('queue', '1', 'sweep');
    assert.equal(text.status, 0, text.stderr);
    assert.match(
      text.stdout,
      /close alpha:F-001-T01 · #21 · PR #21 merged as 123456789; CI on main passed on the first attempt · runs 99/,
    );
    assert.match(text.stdout, /keep implemented alpha:F-001-T02 · #22 · PR #22 is open, not merged/);
    const json = JSON.parse((await cli('queue', '1', 'sweep', '--json')).stdout) as { step: string; verdict: string }[];
    assert.deepEqual(
      json.map((i) => [i.step, i.verdict]),
      [
        ['alpha:F-001-T01', 'close'],
        ['alpha:F-001-T02', 'keep'],
      ],
    );
  });
});
