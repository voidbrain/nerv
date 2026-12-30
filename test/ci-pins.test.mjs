// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

test('NERV CI, native macOS, CodeQL and maintenance share the reviewed action release/commit pins', () => {
  const pins = JSON.parse(readFileSync('.harness.json', 'utf8')).ciActionPins;
  const seen = new Set();
  for (const file of [
    '.github/workflows/ci.yml',
    '.github/workflows/native.yml',
    '.github/workflows/codeql.yml',
    '.github/workflows/maintenance.yml',
  ]) {
    const source = readFileSync(file, 'utf8');
    const uses = [...source.matchAll(/^\s+(?:- )?uses: ([^\n]+)$/gm)];
    assert.ok(uses.length > 0, file);
    for (const [, value] of uses) {
      const match = /^([^@ ]+)@([a-f0-9]{40}) # (v[\d.]+)$/.exec(value);
      assert.ok(match, file + ': use a full reviewed SHA with its release comment');
      // A sub-action (github/codeql-action/init) is pinned through its repository (github/codeql-action).
      const [, path, sha, release] = match;
      const action = path.split('/').slice(0, 2).join('/');
      assert.deepEqual({ sha, release }, pins[action], file + ': ' + action);
      seen.add(action);
    }
  }
  assert.deepEqual([...seen].sort(), Object.keys(pins).sort(), 'the manifest contains only actions the workflows use');
});

// B-272: on 2026-12-08 and 2026-12-09 GitHub cancelled about one queued macos-15 job in three after 15 minutes without a
// runner, so ready PRs waited for hours. The macOS job runs on macos-26 instead (macos-14 is
// retired: GitHub cancels its jobs as "not supported"); NervMenuBar needs Swift 5.9 and macOS 14 or later. Since
// B-272-T03 the job lives in native.yml.
test('the native macOS job runs on the macos-26 runner pool (B-272)', () => {
  const job =
    readFileSync('.github/workflows/native.yml', 'utf8')
      .split(/^ {2}native-macos:$/m)[1]
      ?.split(/^ {2}\S/m)[0] ?? '';
  assert.match(job, /^ {4}runs-on: macos-26$/m);
});

// B-272-T03 (owner, 2026-12-11, option B): GitHub kept failing to give native-macos a macOS runner on pull requests,
// which turned PRs red and stalled merge trains. The job runs after each merge to main, nightly and on request, in its
// own workflow, never on a pull request or in the merge queue.
test('native-macos does not run on pull requests: it is not in ci.yml and native.yml has no PR trigger (B-272)', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.doesNotMatch(ci, /^ {2}native-macos:$/m, 'ci.yml has no native-macos job');
  assert.doesNotMatch(ci, /native-macos/, 'no ci.yml job needs or checks native-macos');
  assert.ok(existsSync('.github/workflows/native.yml'), 'native.yml exists');
  const native = readFileSync('.github/workflows/native.yml', 'utf8');
  const on = native.slice(native.indexOf('\non:\n') + 1).split(/\n(?=\S)/)[0];
  assert.ok(on.startsWith('on:'), 'native.yml has an on: block');
  assert.doesNotMatch(on, /pull_request|merge_group/, 'no pull request or merge queue trigger');
  assert.match(on, /^ {2}push:\n {4}branches: \[main\]$/m, 'after each merge to main');
  assert.match(on, /^ {2}schedule:\n {4}- cron: '[^']+'$/m, 'nightly');
  assert.match(on, /^ {2}workflow_dispatch:$/m, 'on request');
  assert.match(native, /^ {2}native-macos:$/m, 'the job keeps its name');
  assert.match(
    native,
    /^concurrency:\n {2}group: .+\n {2}cancel-in-progress: false$/m,
    'a newer push replaces a waiting run, never one in progress',
  );
});

test('the macOS run builds the page before its Node tests: nerv serve does not start without it (F-174-T77)', () => {
  const native = readFileSync('.github/workflows/native.yml', 'utf8');
  const build = native.indexOf('- run: npm run build\n');
  assert.ok(build > 0 && build < native.indexOf('tools/macos-node-tests.mjs'), 'npm run build comes first');
});

// B-272-T04: a red native-macos run on main must be seen without someone looking. The harness tools (ci-status,
// check:freshness; 🦺 Harness F-146) read the workflows named in mainWorkflows; NERV names native.yml there.
test('CI status and freshness watch native.yml on main (B-272-T04)', () => {
  const settings = JSON.parse(readFileSync('.harness.json', 'utf8'));
  assert.ok(Array.isArray(settings.mainWorkflows), '.harness.json has a mainWorkflows list');
  assert.ok(settings.mainWorkflows.includes('native.yml'), 'mainWorkflows names native.yml');
  assert.ok(existsSync('.github/workflows/native.yml'), 'the named workflow exists');
});

// F-239-T03: a job PR runs the quick set (the planner selects affected checks by changed files); the lander's train
// (merge_group) forces the full suite through NERV_FULL_CHECKS, which tools/plan-verification.mjs turns into --full.
test('the plan job forces full checks on merge_group and never on a plain pull request (F-239-T03)', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  const line = /^ {10}NERV_FULL_CHECKS: (.+)$/m.exec(ci)?.[1] ?? '';
  assert.match(line, /github\.event_name == 'merge_group'/, 'the train requests the full suite');
  assert.match(line, /workflow_dispatch' && inputs\.full/, 'a manual run keeps its full input');
  assert.doesNotMatch(line, /pull_request/, 'a pull request never requests the full suite');
  const planner = readFileSync('tools/plan-verification.mjs', 'utf8');
  assert.match(planner, /NERV_FULL_CHECKS==='true'.*args\.push\('--full'\)/, 'the env var becomes --full');
});

// B-509-T01: the lander's trains run as pull_request on train/* branches, so the event name alone left the full suite off.
test('a pull request from a train/* branch forces full checks; a job branch does not (B-509-T01)', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  const line = /^ {10}NERV_FULL_CHECKS: (.+)$/m.exec(ci)?.[1] ?? '';
  assert.match(line, /startsWith\(github\.head_ref, 'train\/'\)/, 'a train branch requests the full suite');
  assert.doesNotMatch(line, /startsWith\(github\.head_ref, '(?!train\/)/, 'no other branch prefix forces it');
});

// B-486-T03: validate waited for a runner after the tests job, which only gathered the shards. validate does that work
// itself, so a green pull request waits for one runner fewer.
test('validate gathers the test shards itself and no tests job is left (B-486-T03)', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  const jobOf = (name) => ci.split(new RegExp(`^ {2}${name}:$`, 'm'))[1]?.split(/^ {2}\S/m)[0] ?? '';
  assert.doesNotMatch(ci, /^ {2}tests:$/m, 'no tests job');
  const validate = jobOf('validate');
  assert.match(
    validate,
    /^ {4}needs: \[plan, checks, switches, tests-shard\]$/m,
    'validate needs the plan, checks, the switches and the shards',
  );
  assert.match(validate, /^ {4}if: always\(\)$/m, 'validate runs after a failed or cancelled shard');
  assert.match(validate, /needs\.tests-shard\.result/, 'a shard result decides validate');
  assert.match(validate, /pattern: coverage-lcov-\*/, 'validate downloads every shard LCOV');
  assert.match(validate, /tools\/lcov-merge\.mjs/, 'one LCOV');
  assert.match(validate, /tools\/coverage-table\.mjs --check --github/, 'the coverage table against main');
  assert.doesNotMatch(ci, /needs\.tests\./, 'nothing reads a tests job');
});
