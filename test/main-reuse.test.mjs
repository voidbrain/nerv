// @ts-check
// F-264-T01: a push to main skips the selected work when its exact tree already passed the complete suite in its pull
// request or train run. The tool is the Harness's own (tools/passed-tree.mjs, project-harness:F-165-T01), here with
// NERV's real workflow and settings. Invented repository and runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { heavySteps, passedRun } from '../tools/passed-tree.mjs';
import { history } from '../tools/verification.mjs';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
const { verification } = JSON.parse(readFileSync('.harness.json', 'utf8'));
const SELECT = 'Select affected checks and verify full-run freshness';
/** One job's text. @param {string} name */
const job = (name) => {
  const from = workflow.indexOf(`\n  ${name}:\n`) + 1;
  const rest = workflow.slice(from);
  const end = rest.slice(1).search(/\n {2}[\w-]+:\n/);
  return end < 0 ? rest : rest.slice(0, end + 1);
};
/** The complete run's jobs. @param {string[]} [without] */
const fullRun = (without = []) =>
  ['plan', 'checks', 'tests-1', 'validate', 'browser-extended', 'windows-1', 'windows', 'full-suite']
    .filter((name) => !without.includes(name))
    .map((name) => ({
      name,
      status: 'completed',
      conclusion: 'success',
      completed_at: '2026-11-07T12:00:00Z',
      steps: name === 'plan' ? [{ name: SELECT, conclusion: 'success' }] : [],
    }));

test('the plan job asks the copy main had before the merge, on pushes only, and a reused tree selects nothing', () => {
  const plan = job('plan');
  assert.deepEqual(heavySteps(workflow), [SELECT]);
  const tree = plan.slice(plan.indexOf('- name: Did this tree already pass?'), plan.indexOf('- id: select'));
  assert.match(tree, /if: github\.event_name == 'push'\n/);
  assert.match(tree, /continue-on-error: true/);
  assert.match(tree, /git show HEAD\^1:tools\/passed-tree\.mjs/);
  for (const output of ['full', 'unit', 'frontend', 'service'])
    assert.ok(
      plan.includes(
        `${output}: \${{ steps.select.outcome == 'skipped' && 'false' || steps.select.outputs.${output} }}`,
      ),
      output,
    );
});

test(
  'with nothing selected the required gates pass and full-suite does not run',
  {
    skip: process.platform === 'win32',
  },
  () => {
    /** @param {string} name @param {Record<string, string>} env */
    const gate = (name, env) => {
      // The gate is the job's first script; what validate does after it (B-486-T03) runs only on a full plan.
      const script = (/run: \|\n((?: {10}.*\n)+)/.exec(job(name))?.[1] ?? '').replace(/^ {10}/gm, '');
      return spawnSync('bash', ['-e', '-c', script], { env: { PATH: process.env.PATH, ...env } }).status;
    };
    // The switches on GitHub are read on a pull request only; there they are never passed over (harness 18.3.0).
    const push = { SWITCHES: 'skipped', PULL_REQUEST: 'false' };
    const reused = { PLAN: 'success', CHECKS: 'success', SHARDS: 'skipped', NODE_WORK: 'false', ...push };
    assert.equal(gate('validate', reused), 0);
    assert.notEqual(gate('validate', { ...reused, CHECKS: 'failure' }), 0);
    assert.equal(gate('validate', { ...reused, SWITCHES: 'success', PULL_REQUEST: 'true' }), 0);
    for (const [SWITCHES, PULL_REQUEST] of [
      ['skipped', 'true'],
      ['skipped', ''],
      ['failure', 'false'],
      ['failure', 'true'],
      ['cancelled', 'true'],
      ['', 'false'],
    ])
      assert.notEqual(gate('validate', { ...reused, SWITCHES, PULL_REQUEST }), 0, `${SWITCHES} ${PULL_REQUEST}`);
    // The parts are read from the job itself, so a new one is never left out of this test.
    const names = [...job('browser-extended').matchAll(/^ {10}(PART_\d+): /gm)].map((m) => m[1] ?? '');
    assert.ok(names.length >= 5);
    /** @type {Record<string, string>} */
    const parts = { PLAN: 'success', ...Object.fromEntries(names.map((n) => [n, 'skipped'])) };
    assert.equal(gate('browser-extended', { ...parts, FRONTEND: 'false' }), 0);
    for (const n of names)
      assert.notEqual(gate('browser-extended', { ...parts, [n]: 'failure', FRONTEND: 'false' }), 0, n);
    assert.notEqual(gate('browser-extended', { ...parts, FRONTEND: '' }), 0, 'a plan without an answer never passes');
    assert.equal(gate('windows', { PLAN: 'success', SHARDS: 'success', DOCS_ONLY: 'false', UNIT: 'false' }), 0);
    assert.match(job('full-suite'), /if: always\(\) && needs\.plan\.outputs\.full == 'true'\n/);
  },
);

test('only a complete run of the exact tree is reused', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'main-reuse-'));
  try {
    const repo = join(dir, 'repo'),
      bin = join(dir, 'bin');
    /** @param {string[]} args */
    const git = (...args) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
        cwd: repo,
        encoding: 'utf8',
      }).trim();
    mkdirSync(join(repo, '.github/workflows'), { recursive: true });
    mkdirSync(bin);
    git('init', '-q', '-b', 'main');
    copyFileSync('.github/workflows/ci.yml', join(repo, '.github/workflows/ci.yml'));
    copyFileSync('.harness.json', join(repo, '.harness.json'));
    writeFileSync(join(repo, 'a.txt'), '1\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'train/1');
    writeFileSync(join(repo, 'a.txt'), '2\n');
    git('commit', '-qam', 'change');
    const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'merge', 'train/1');
    const run = {
      id: 7,
      event: 'pull_request',
      status: 'completed',
      conclusion: 'success',
      head_sha: head,
      path: '.github/workflows/ci.yml',
      head_repository: { full_name: 'example/nerv' },
    };
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncase "$2" in *jobs*) cat "${bin}/jobs";; *) cat "${bin}/runs";; esac\n`);
    chmodSync(join(bin, 'gh'), 0o755);
    /** @param {object[]} jobs @param {object} [over] */
    const ask = (jobs, over = {}) => {
      writeFileSync(join(bin, 'runs'), JSON.stringify({ workflow_runs: [{ ...run, ...over }] }));
      writeFileSync(join(bin, 'jobs'), JSON.stringify({ total_count: jobs.length, jobs }));
      return passedRun(
        {
          ...process.env,
          PATH: bin + delimiter + process.env.PATH,
          GITHUB_EVENT_NAME: 'push',
          GITHUB_REF: 'refs/heads/main',
          GITHUB_REPOSITORY: 'example/nerv',
          GITHUB_WORKFLOW_REF: 'example/nerv/.github/workflows/ci.yml@refs/heads/main',
        },
        repo,
      ).run;
    };
    assert.equal(ask(fullRun()), 7, 'the complete run of this tree');
    assert.equal(ask(fullRun(['full-suite'])), undefined, 'a partial run');
    const skipped = fullRun().map((j) => (j.name === 'full-suite' ? { ...j, conclusion: 'skipped' } : j));
    assert.equal(ask(skipped), undefined, 'a records-only or selected run');
    assert.equal(ask(fullRun(), { head_repository: { full_name: 'someone/nerv' } }), undefined, 'a fork');
    // the same head lands on a main that moved on and back: the tree is the head's, but its run tested another merge
    git('reset', '-q', '--hard', 'HEAD^1');
    writeFileSync(join(repo, 'b.txt'), 'other\n');
    git('add', '.');
    git('commit', '-qm', 'main moved');
    git('rm', '-q', 'b.txt');
    git('commit', '-qm', 'and back');
    git('merge', '-q', '--no-ff', '-m', 'merge', 'train/1');
    assert.equal(git('rev-parse', 'HEAD^{tree}'), git('rev-parse', `${head}^{tree}`));
    assert.equal(ask(fullRun()), undefined, 'a main the run may have tested with another change');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a reused main run is no new full run: the limit still counts from the run that tested the tree', async () => {
  const head = 'a'.repeat(40),
    merge = 'b'.repeat(40);
  const base = { status: 'completed', conclusion: 'success' };
  const runs = [
    { ...base, id: 9, event: 'push', head_sha: merge, head_branch: 'main' },
    { ...base, id: 7, event: 'pull_request', head_sha: head, pull_requests: [{ number: 5 }] },
  ];
  /** @type {Record<string, unknown>} */
  const answers = {
    'actions/runs/9/jobs?per_page=100': {
      jobs: fullRun().map((j) =>
        j.name === 'full-suite' ? { ...j, conclusion: 'skipped', completed_at: '2026-11-08T12:00:00Z' } : j,
      ),
    },
    'actions/runs/7/jobs?per_page=100': { jobs: fullRun() },
    'pulls/5': {
      merged_at: '2026-11-07T13:00:00Z',
      base: { ref: 'main' },
      head: { sha: head },
      merge_commit_sha: merge,
    },
  };
  const found = await history(verification, {
    api: async (/** @type {string} */ path) => answers[path] ?? { workflow_runs: runs },
    ancestor: () => true,
    countMerges: () => 0,
    base: 'main',
    now: Date.parse('2026-11-08T13:00:00Z'),
  });
  assert.equal(found.baseline?.run, 7);
  assert.equal(found.baseline?.completed, '2026-11-07T12:00:00Z');
});
