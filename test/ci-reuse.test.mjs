// @ts-check
// F-264-T01: a push to main skips the heavy jobs only when the same tree passed, with every job main would run, in the
// run of its pull request or train. Pure decision first (tools/passed-tree.mjs), then the workflow wiring. Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decideReuse, requiredJobs } from '../tools/passed-tree.mjs';

const TREE = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const FULL = { full: true, unit: true, frontend: true };

/** @param {string[]} names @param {string} [conclusion] */
const jobs = (names, conclusion = 'success') => names.map((name) => ({ name, conclusion }));
const completeRun = () => jobs([...requiredJobs(FULL), 'full-suite']);
const candidate = (/** @type {object} */ over = {}) => ({
  sha: 'c'.repeat(40),
  tree: TREE,
  jobs: completeRun(),
  ...over,
});

test('the required jobs follow what main would run', () => {
  const full = requiredJobs(FULL);
  for (const name of ['plan', 'checks', 'validate', 'tests-4', 'windows-3', 'browser-extended-2']) {
    assert.ok(full.includes(name), name);
  }
  const quick = requiredJobs({ full: false, unit: false, frontend: false });
  assert.deepEqual(
    quick.filter((n) => /^(tests|browser)/.test(n)),
    [],
  );
  assert.ok(quick.includes('checks') && quick.includes('windows-1'));
});

test('the same tree with every job green is reused', () => {
  assert.equal(decideReuse({ tree: TREE, plan: FULL, candidates: [candidate()] }).reuse, true);
});

test('no answer, another tree, a failed, skipped or missing job, or a partial run runs everything', () => {
  assert.equal(decideReuse({ tree: TREE, plan: FULL, candidates: [] }).reuse, false, 'no run found');
  assert.equal(decideReuse({ tree: TREE, plan: FULL, candidates: [candidate({ tree: OTHER })] }).reuse, false, 'tree');
  const names = [...requiredJobs(FULL), 'full-suite'];
  for (const victim of ['checks', 'tests-3', 'windows-2']) {
    const broken = jobs(names).map((j) => (j.name === victim ? { ...j, conclusion: 'failure' } : j));
    assert.equal(
      decideReuse({ tree: TREE, plan: FULL, candidates: [candidate({ jobs: broken })] }).reuse,
      false,
      victim,
    );
  }
  const skipped = jobs(names).map((j) => (j.name === 'browser-extended-1' ? { ...j, conclusion: 'skipped' } : j));
  assert.equal(decideReuse({ tree: TREE, plan: FULL, candidates: [candidate({ jobs: skipped })] }).reuse, false);
  const missing = jobs(names).filter((j) => j.name !== 'windows-1');
  assert.equal(decideReuse({ tree: TREE, plan: FULL, candidates: [candidate({ jobs: missing })] }).reuse, false);
});

test('a pull request run that was not the complete suite never counts, even when its jobs are green', () => {
  const quick = jobs(requiredJobs({ full: false, unit: true, frontend: false }));
  assert.equal(decideReuse({ tree: TREE, plan: FULL, candidates: [candidate({ jobs: quick })] }).reuse, false);
  const noSuite = jobs(requiredJobs(FULL)).filter((j) => j.name !== 'full-suite');
  assert.equal(
    decideReuse({
      tree: TREE,
      plan: { full: false, unit: false, frontend: false },
      candidates: [candidate({ jobs: noSuite })],
    }).reuse,
    false,
  );
});

test('ci.yml wires the decision: the plan job answers on a push, the heavy jobs wait for it, validate stays required', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(ci, /node tools\/passed-tree\.mjs --github-output/, 'the plan job runs the tool');
  assert.match(ci, /^ {6}reused: \$\{\{ steps\.reuse\.outputs\.reused \}\}$/m, 'plan exposes reused');
  assert.match(ci, /if: github\.event_name == 'push'/, 'only a push asks');
  const job = (/** @type {string} */ name) =>
    ci.split(new RegExp(`^ {2}${name}:$`, 'm'))[1]?.split(/^ {2}\S/m)[0] ?? '';
  for (const name of ['checks', 'tests-shard', 'tests', 'browser-extended-1', 'browser-extended-2', 'windows-shard']) {
    assert.match(job(name), /needs\.plan\.outputs\.reused != 'true'/, `${name} skips on a reused tree`);
  }
  assert.match(job('validate'), /REUSED: \$\{\{ needs\.plan\.outputs\.reused \}\}/, 'validate reads it');
  assert.match(
    job('validate'),
    /^ {4}if: always\(\)$/m,
    'validate always reports, so the required check stays required',
  );
  assert.match(job('validate'), /test "\$PLAN" = success/, 'and still demands the plan');
});
