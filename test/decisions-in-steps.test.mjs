// @ts-check
// F-256-T86: check:work refuses a closed step whose approved decision stands only in its text.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { gitCommandEnv } from '../src/coding-job.ts';
import { sweepProposal } from '../src/queue-sweep.ts';
import { closeTask } from '../src/sweep-pr.ts';
import { stepDecisions } from '../tools/check-step-decisions.mjs';

const step = (id, acceptance, status = 'closed') => ({ id, status, category: 'code', acceptance });

test('F-256-T86: a closed step with a dated decision and no official page is named with its sentence', () => {
  const found = stepDecisions([
    step('F-900-T01', ['Owner 2030-01-02: "always list orders by date"', 'A test passes']),
    step('F-900-T02', [
      'Owner 2030-01-02: "always list orders by date"',
      'Stands in docs/decisions/standing-decisions.md',
    ]),
    step('F-900-T03', ['Owner 2030-01-02: "always list orders by date" (shown in the Summary, 2030-01-03)']),
    step('F-900-T04', ['Owner 2030-01-02: "always list orders by date"'], 'planned'),
    step('F-900-T05', ['A test passes']),
    step('F-900-T06', ['Owner 2030-01-02: "always list orders by date"', 'Records it in docs/work/notes/F-900/x.md']),
  ]);
  assert.equal(found.length, 2);
  const only = (/** @type {string} */ line) =>
    stepDecisions([step('F-900-T07', ['Owner 2030-01-02: "always list orders by date"', line])]).length;
  for (const line of [
    'docs/previews/list.png',
    'docs/order.json',
    'docs/archive/backlog-2030.md',
    'standing-decisions',
  ])
    assert.equal(only(`See ${line}`), 1, `${line} is no official page`);
  assert.equal(only('See docs/guides/orders.md'), 0);
  assert.match(found[0], /^F-900-T01: Owner 2030-01-02: "always list orders by date"/);
  assert.match(found[1], /^F-900-T06: /);
});

test('F-256-T86: check:work refuses the closing; the list of those closed before is held against main and only gets shorter', () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-step-decisions-'));
  const git = (/** @type {string[]} */ ...args) => {
    const r = spawnSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@example.invalid', ...args], {
      cwd: root,
      encoding: 'utf8',
      env: gitCommandEnv(process.env),
    });
    assert.equal(r.status, 0, r.stderr);
  };
  try {
    mkdirSync(join(root, 'docs/work/tasks'), { recursive: true });
    const write = (/** @type {string} */ path, /** @type {object} */ value) =>
      writeFileSync(join(root, path), JSON.stringify(value));
    const known = (/** @type {string[]} */ ...steps) => write('docs/decisions-in-steps.json', { steps });
    const close = (/** @type {string} */ id) =>
      write(`docs/work/tasks/${id}.json`, step(id, ['Owner 2030-01-02: "always list orders by date"']));
    const onMain = () => {
      git('add', '-A');
      git('commit', '-qm', 'x', '--allow-empty');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    };
    const run = () =>
      spawnSync(process.execPath, [resolve('tools/check-step-decisions.mjs')], { cwd: root, encoding: 'utf8' });
    close('F-900-T01');
    known();
    const refused = run();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /F-900-T01: Owner 2030-01-02: "always list orders by date"/);

    known('F-900-T01');
    const unread = run();
    assert.equal(unread.status, 1, 'without main nobody knows what was listed before');
    assert.match(unread.stderr, /main cannot be read: \S/);

    git('init', '-q');
    git('commit', '-qm', 'before the list', '--allow-empty');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    assert.equal(run().status, 0, 'the list itself is new');
    onMain();
    assert.equal(run().status, 0, 'closed before the check');

    close('F-900-T02');
    known('F-900-T01', 'F-900-T02');
    const added = run();
    assert.equal(added.status, 1, 'a step closed now is not put on the list');
    assert.match(added.stderr, /only gets shorter: main does not list F-900-T02/);

    rmSync(join(root, 'docs/work/tasks/F-900-T02.json'));
    assert.equal(run().status, 1, 'one that holds none any more leaves the list');
    known('F-900-T01');
    assert.equal(run().status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('F-256-T86: the join: NERV does not close by itself a step that the check would refuse', () => {
  const steps = [{ step: 'alpha:F-900-T01', state: 'done', pr: 7, note: null, updated: '', brief: null }];
  const run = { databaseId: 1, workflowName: 'CI', status: 'completed', conclusion: 'success', attempt: 1 };
  const verdict = (/** @type {string} */ line) => {
    const evidence = {
      task: { category: 'code', acceptance: [line] },
      pr: { state: 'MERGED', mergeCommit: 'a'.repeat(40) },
      runs: [{ ...run, event: 'push', headBranch: 'main' }],
    };
    const batch = /** @type {any} */ ({ queue: 1, batch: 1, steps });
    return sweepProposal(batch, new Map([['alpha:F-900-T01', evidence]]))[0];
  };
  assert.equal(verdict('A test passes')?.verdict, 'close');
  const kept = verdict('Owner 2030-01-02: "always list orders by date"');
  assert.equal(kept?.verdict, 'keep');
  assert.match(kept.reason, /decision/);
  // Its own pull request reads the step again.
  const lines = ['Owner 2030-01-02: "always list orders by date"', '2030-01-03, built. Nothing is left to check.'];
  const raw = JSON.stringify({ ...step('F-900-T01', lines, 'implemented'), prs: [{ pr: 7 }] }, null, 2) + '\n';
  assert.match(JSON.stringify(closeTask(raw, 'F-900-T01', 7, new Set(), '2030-01-04')), /decision of the owner/);
});
