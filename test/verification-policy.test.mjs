// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readFileSync,
  readdirSync,
  existsSync,
  globSync,
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plan } from '../tools/verification.mjs';
import { selectedTests } from '../tools/selected-tests.mjs';
import { shardArgs } from '../tools/test-shard.mjs';
const config = JSON.parse(readFileSync('.harness.json', 'utf8')),
  workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
const fresh = {
  now: Date.parse('2026-11-08T12:00:00Z'),
  baseline: { run: 1, commit: 'a'.repeat(40), completed: '2026-11-07T12:00:00Z' },
  merges: 1,
};
test('NERV policy selects doc, affected, risk, stale and explicit full scopes without running models', () => {
  const docs = plan(config.verification, { ...fresh, files: ['docs/BACKLOG.md'] });
  assert.equal(docs.full, false);
  assert.deepEqual(docs.groups, []);
  const brief = plan(config.verification, { ...fresh, files: ['src/brief.ts'] });
  assert.equal(brief.full, false);
  assert.deepEqual(brief.groups, ['brief']);
  assert.deepEqual(selectedTests(config, brief.groups, brief.files), [
    'test/brief-recovery.test.ts',
    'test/brief.test.ts',
    'test/telegram.test.ts',
    'test/user-text-ids.test.ts',
  ]);
  for (const files of [['src/worker-link.ts'], ['src/store.ts'], ['.github/workflows/ci.yml'], ['src/new-module.ts']])
    assert.equal(plan(config.verification, { ...fresh, files }).full, true, files.join(','));
  for (const data of [
    { merges: 10 },
    { baseline: null },
    { requested: true },
    { baseline: { ...fresh.baseline, completed: '2026-11-01T12:00:00Z' } },
  ])
    assert.equal(plan(config.verification, { ...fresh, ...data }).full, true);
});
test('changed tests join mapped dependencies; missing or empty selections fail rather than claim a check', () => {
  assert.ok(selectedTests(config, ['tests'], ['test/core.test.ts']).includes('test/core.test.ts'));
  assert.throws(() => selectedTests(config, ['unknown'], []), /Unknown/);
  assert.throws(() => selectedTests(config, ['tests'], ['test/deleted.test.ts']), /no runnable/);
  for (const group of config.verification.groups)
    for (const pattern of group.tests) {
      const files = globSync(pattern);
      assert.ok(files.length, group.id + ': ' + pattern);
      assert.ok(files.every(existsSync));
    }
});
test('CI has PR and push-to-main triggers, manual/periodic selection and a full marker gated on every required outcome', () => {
  assert.match(workflow, /on:\n {2}pull_request:/);
  assert.match(workflow, /^ {2}push:\n {4}branches: \[main\]/m);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /schedule:/);
  // Harness 14.7.0 (F-149-T02), requirement changed on purpose: only a PR's newer push cancels its older run.
  assert.match(workflow, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  const marker = workflow.slice(workflow.indexOf('  full-suite:'));
  // B-272-T03: native-macos runs after merge and nightly (native.yml), so the PR's full marker no longer waits on it.
  assert.match(marker, /needs: \[plan, validate, browser-extended, windows\]/);
  assert.match(marker, /if: always\(\) && needs.plan.outputs.full == 'true'/);
  for (const name of ['PLAN', 'VALIDATE', 'BROWSER_EXTENDED', 'WINDOWS'])
    assert.ok(marker.includes('test "$' + name + '" = success'), name + ' must succeed');
  assert.ok(workflow.includes("if: needs.plan.outputs.full != 'true' && needs.plan.outputs.unit == 'true'"));
  assert.match(workflow, /GH_TOKEN: \$\{\{ github.token \}\}/);
  assert.match(workflow, /actions: read/);
  assert.doesNotMatch(workflow, /pull_request_target|secrets\./);
});

test('B-139: a docs-only PR skips the Windows job at job level; any other path or event runs it', () => {
  const job = (name) =>
    workflow.slice(
      workflow.indexOf('\n  ' + name + ':\n'),
      workflow.indexOf('runs-on:', workflow.indexOf('\n  ' + name + ':\n')),
    );
  // A job-level if leaves a required check "skipped" (passing); workflow-level paths would leave it pending.
  assert.doesNotMatch(workflow.slice(0, workflow.indexOf('jobs:')), /paths(-ignore)?:/);
  // B-444-T01: the Windows shards carry the skip; the windows gate passes when they were skipped this way.
  assert.match(
    job('windows-shard'),
    /if: needs.plan.outputs.docs_only != 'true' \|\| needs.plan.outputs.unit == 'true'/,
  );
  // B-272-T03: the macOS job is no longer a PR job (test/ci-pins.test.mjs).
  assert.match(workflow, /docs_only: \$\{\{ steps.changes.outputs.docs_only \}\}/);
  const step = workflow.slice(workflow.indexOf('- id: changes'));
  assert.match(step, /if \[ "\$EVENT" = pull_request \]/, 'only a pull request can be docs-only');
  const pattern = /grep -vE '([^']+)'/.exec(step);
  assert.ok(pattern, 'the docs-only step filters with grep -vE');
  const docsOnly = new RegExp(pattern[1]);
  for (const file of [
    'docs/work/records/B-139.md',
    'docs/work/tasks/B-139-T01.json',
    'docs/BACKLOG.md',
    'README.md',
    'LICENSE',
  ])
    assert.ok(docsOnly.test(file), file + ' is docs-only');
  for (const file of [
    'native/README.md',
    'web/src/app/x.md',
    'src/store.ts',
    'test/a.test.ts',
    '.github/workflows/ci.yml',
    'package.json',
    'docs',
  ])
    assert.ok(!docsOnly.test(file), file + ' runs the Windows job');
});

test('B-139: the changed-paths diffs list both sides of a rename, so moving code into docs/ is not docs-only', () => {
  const codeql = readFileSync('.github/workflows/codeql.yml', 'utf8');
  assert.match(workflow, /files=\$\(git diff --no-renames --name-only "\$BASE\.\.\.\$HEAD"\)/);
  assert.match(codeql, /git diff --no-renames --name-only "\$range"/);
  const dir = mkdtempSync(join(tmpdir(), 'b139-'));
  try {
    const git = (...args) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
        cwd: dir,
        encoding: 'utf8',
      });
    git('init', '-q');
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src/a.ts'), 'export const a = 1;\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    mkdirSync(join(dir, 'docs'));
    git('mv', 'src/a.ts', 'docs/a.ts');
    git('commit', '-qm', 'move');
    assert.deepEqual(git('diff', '--name-only', 'HEAD~1...HEAD').trim().split('\n'), ['docs/a.ts'], 'without the flag');
    assert.deepEqual(git('diff', '--no-renames', '--name-only', 'HEAD~1...HEAD').trim().split('\n').sort(), [
      'docs/a.ts',
      'src/a.ts',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('shared event persistence/privacy requires full verification and route recovery selects its integration case', () => {
  assert.equal(
    plan(config.verification, { ...fresh, files: ['src/events.ts'] }).full,
    true,
    'event schema and legacy grant redaction are shared persistence/privacy contracts',
  );
  const route = plan(config.verification, { ...fresh, files: ['src/route-health.ts'] });
  assert.ok(
    selectedTests(config, route.groups, route.files).includes('test/dummy-plug.test.ts'),
    'route outage/recovery must include its direct brain/runtime integration regression',
  );
});

test('Windows glob separators normalize to repository paths before validating selected regressions', () => {
  const paths = selectedTests(config, ['brief'], [], {
    expand: (pattern) => [pattern.replaceAll('/', '\\')],
    exists: () => true,
  });
  assert.deepEqual(paths, [
    'test/brief-recovery.test.ts',
    'test/brief.test.ts',
    'test/telegram.test.ts',
    'test/user-text-ids.test.ts',
  ]);
});

test('retired-reference metadata selects documentation checks without hiding unknown executables or source risks', () => {
  const metadata = plan(config.verification, {
    ...fresh,
    files: [
      'docs/archive/design-inputs/retired-prototypes/README.md',
      'docs/archive/design-inputs/retired-prototypes/manifest.json',
    ],
  });
  assert.equal(metadata.full, false);
  assert.deepEqual(metadata.groups, []);
  assert.equal(plan(config.verification, { ...fresh, files: ['remove/new-runner.mjs'] }).full, true);
  assert.equal(plan(config.verification, { ...fresh, files: ['src/worker-link.ts'] }).full, true);
});

// B-156: the weekly scheduled full run (cron in ci.yml) used to share the per-ref group with pushes to main.
test('B-156: a scheduled run has its own concurrency group, so a push to main does not cancel it', () => {
  const group = /concurrency:\n\s+group: (.+)\n/.exec(workflow)?.[1] ?? '';
  // GitHub expressions' && and || behave as in JavaScript; == is compared here as ===.
  const resolve = (event, run_id) =>
    group.replace(/\$\{\{ (.+?) \}\}/g, (_, expression) =>
      new Function('github', `return ${expression.replace(/==/g, '===')}`)({
        workflow: 'CI',
        event_name: event,
        run_id,
        ref: event === 'pull_request' ? 'refs/pull/7/merge' : 'refs/heads/main',
      }),
    );
  // Harness 14.7.0 (F-149-T02), requirement changed on purpose: every push to main and every scheduled run has a group
  // of its own (its run id), so neither cancels nor queues behind another; a PR's pushes share one group.
  assert.notEqual(resolve('schedule', 1), resolve('push', 2));
  assert.notEqual(resolve('push', 1), resolve('push', 2));
  assert.equal(resolve('pull_request', 1), resolve('pull_request', 2));
  assert.match(workflow, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
});

// B-240 (found 2026-12-06): three web/src PRs merged green with backlog IDs in shown strings, because the selected
// tests for a web/src or src change left out the guard. Every group that maps web/ or src/ paths selects it.
test('B-240: a scoped run for any web/src or src group runs the no-backlog-ID guard', () => {
  const shipping = config.verification.groups.filter((g) => g.paths.some((p) => /^(web|src)\//.test(p)));
  assert.ok(shipping.some((g) => g.id === 'frontend'));
  for (const g of shipping)
    assert.ok(
      selectedTests(config, [g.id], []).includes('test/user-text-ids.test.ts'),
      `${g.id} selects test/user-text-ids.test.ts`,
    );
  const web = plan(config.verification, { ...fresh, files: ['web/src/work-graph.ts'] });
  assert.equal(web.full, false);
  assert.ok(selectedTests(config, web.groups, web.files).includes('test/user-text-ids.test.ts'));
});

// B-580: no group named test/startup-tables.test.ts, so a scoped change to a module whose tables the Store opens skipped it.
test('B-580: a change to what the nervous process opens at start selects the start-up tables test', () => {
  for (const file of ['src/nervous-process.ts', 'src/store.ts', 'src/model-usage.ts']) {
    const chosen = plan(config.verification, { ...fresh, files: [file] });
    assert.ok(chosen.groups.includes('startup'), `${file} names the startup group`);
    assert.ok(selectedTests(config, chosen.groups, chosen.files).includes('test/startup-tables.test.ts'), file);
  }
  // In no group on purpose: an unmapped source asks for the full suite, a mapped one only for its group's tests.
  for (const file of ['src/lanes.ts', 'src/store-sorties.ts'])
    assert.equal(plan(config.verification, { ...fresh, files: [file] }).full, true, file);
});

// B-416: validate ran the whole suite with coverage and every other check in one job, and a slow runner pushed it past
// its 20-minute limit. The suite now has its own job; the required check validate waits on both halves.
test('B-416: the suite with coverage runs in its own job and the required validate check passes only when both halves did', () => {
  const job = (name) => {
    const start = workflow.indexOf('\n  ' + name + ':\n');
    assert.ok(start >= 0, name + ' job');
    const next = workflow.slice(start + 1).search(/\n {2}[a-z-]+:\n/);
    return workflow.slice(start, next < 0 ? undefined : start + 2 + next);
  };
  const checks = job('checks'),
    validate = job('validate');
  // B-486-T01, B-486-T03, requirement changed on purpose: the suite runs in the tests-shard jobs; validate merges their
  // coverage itself.
  // B-486-T01: four shards; what each one runs is checked in the B-444-T14 test below.
  assert.match(
    job('tests-shard'),
    /run: node tools\/test-shard\.mjs \$\{\{ matrix\.shard \}\} 4 test:coverage(?: --alone=\S+)*\n/,
  );
  assert.match(job('tests-shard'), /timeout-minutes: 20/);
  assert.match(validate, /coverage-table\.mjs --check/);
  assert.doesNotMatch(checks, /test:coverage|selected-tests|coverage-table/);
  assert.match(checks, /run: npm run test:browser/);
  // Harness 18.3.0, requirement changed on purpose: check:switches has a job of its own, on pull requests only, and
  // validate waits for it too, so a switch that is off still stops the merge.
  assert.match(validate, /needs: \[plan, checks, switches, tests-shard\]/);
  assert.doesNotMatch(checks, /check:switches/);
  assert.match(job('switches'), /if: github\.event_name == 'pull_request'\n/);
  assert.match(job('switches'), /run: npm run check:switches/);
  assert.doesNotMatch(job('switches'), /continue-on-error/);
  assert.match(validate, /if: always\(\)/);
  const script = /run: \|\n((?: {10}.*\n)+)/.exec(validate);
  assert.ok(script, 'validate checks the results in a script');
  const passes = (env) => {
    try {
      execFileSync('bash', ['-e', '-c', script[1]], { env: { ...process.env, ...env }, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  const ok = {
    PLAN: 'success',
    CHECKS: 'success',
    SWITCHES: 'success',
    PULL_REQUEST: 'true',
    SHARDS: 'success',
    NODE_WORK: 'true',
  };
  assert.equal(passes(ok), true);
  assert.equal(passes({ ...ok, SHARDS: 'skipped', NODE_WORK: 'false' }), true, 'no Node work: the suite is skipped');
  assert.equal(passes({ ...ok, SWITCHES: 'skipped', PULL_REQUEST: 'false' }), true, 'a push runs no switches job');
  for (const bad of [
    { SWITCHES: 'failure' },
    { SWITCHES: 'skipped' },
    { SWITCHES: 'failure', PULL_REQUEST: 'false' },
    { SHARDS: 'skipped' },
    { SHARDS: 'failure' },
    { SHARDS: 'cancelled' },
    { SHARDS: '' },
    { CHECKS: 'failure' },
    { CHECKS: 'skipped' },
    { PLAN: 'failure' },
  ])
    assert.equal(passes({ ...ok, ...bad }), false, JSON.stringify(bad));
});

// B-444-T14, requirement changed on purpose: test/gauntlet-ledger.test.mjs had a Linux shard of its own, because B-165's
// child Gauntlet run took minutes and starved next to process-spawning files (over its 280 s bound in CI run
// 50635926019). That run takes under a minute now, so the file shares a shard. What mattered stays: with the commands CI
// really runs, the two Gauntlet files never share a shard (B-165 runs the second one again in a child), and every test
// file runs exactly once.
for (const [name, script, total] of /** @type {const} */ ([
  ['tests-shard', 'test:coverage', 4],
  ['windows-shard', 'test:windows-ci', 4],
]))
  test(`B-444-T14: ${name} runs every test file once and keeps the two Gauntlet files on different shards`, () => {
    const start = workflow.indexOf(`\n  ${name}:\n`);
    assert.ok(start >= 0, name + ' job');
    const job = workflow.slice(start + 1, start + 1 + workflow.slice(start + 1).search(/\n {2}[a-z0-9-]+:\n/));
    const command = /run: node tools\/test-shard\.mjs \$\{\{ matrix\.shard \}\} (\d+)(.*)\n/.exec(job);
    const matrix = /shard: \$\{\{ fromJSON\(.* && '(\[[\d, ]+\])' /.exec(job);
    assert.ok(command && matrix, 'the job deals its files with tools/test-shard.mjs over its matrix');
    const words = command[2].split(' ').filter(Boolean);
    const alone = words.filter((word) => word.startsWith('--alone=')).map((word) => word.slice('--alone='.length));
    assert.equal(words.find((word) => !word.startsWith('--')) ?? 'test:windows-ci', script);
    const shards = JSON.parse(matrix[1]);
    assert.deepEqual(
      shards,
      Array.from({ length: total }, (_, i) => i + 1),
      'the same number of jobs',
    );
    assert.equal(Number(command[1]), total, 'the matrix runs every shard');
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
    const dealt = shards.map((/** @type {number} */ shard) =>
      shardArgs(scripts[script], shard, total, alone).filter((arg) => /^test\/[^/]+\.test\.(ts|mjs)$/.test(arg)),
    );
    const all = readdirSync('test').filter((file) => /\.test\.(ts|mjs)$/.test(file));
    assert.deepEqual(dealt.flat().sort(), all.map((file) => 'test/' + file).sort(), 'every file runs exactly once');
    const shardOf = (/** @type {string} */ file) =>
      dealt.findIndex((/** @type {string[]} */ files) => files.includes(file));
    assert.notEqual(shardOf('test/gauntlet-ledger.test.mjs'), shardOf('test/gauntlet.test.mjs'));
  });

// B-486-T01: test:coverage on one Linux runner reached the 20-minute limit (every test passed, wall 1160 s). It runs as
// parallel shards; validate passes only when every shard did, and merges their coverage (B-486-T03: no job in between).
test('B-486-T01: the Linux suite runs in parallel shards and validate merges their coverage and passes only when every shard did', () => {
  const job = (name) => {
    const start = workflow.indexOf('\n  ' + name + ':\n');
    assert.ok(start >= 0, name + ' job');
    const next = workflow.slice(start + 1).search(/\n {2}[a-z0-9-]+:\n/);
    return workflow.slice(start, next < 0 ? undefined : start + 2 + next);
  };
  const shard = job('tests-shard'),
    validate = job('validate');
  assert.match(shard, /needs: plan\n/);
  assert.match(shard, /name: tests-\$\{\{ matrix\.shard \}\}/);
  assert.match(
    shard,
    /shard: \$\{\{ fromJSON\(needs\.plan\.outputs\.full == 'true' && '\[1, 2, 3, 4\]' \|\| '\[1\]'\) \}\}/,
  );
  assert.match(shard, /name: coverage-lcov-\$\{\{ matrix\.shard \}\}\n {10}path: coverage\/lcov\.info/);
  assert.match(shard, /run: node tools\/selected-tests\.mjs/);
  assert.doesNotMatch(shard, /coverage-table/);
  assert.match(validate, /pattern: coverage-lcov-\*/);
  assert.match(validate, /node tools\/lcov-merge\.mjs coverage\/lcov\.info .* && node tools\/lcov-summary\.mjs/);
  assert.doesNotMatch(validate, /run: .*(?:npm |test-shard\.mjs)/, 'the merging job runs no tests');
  // Every step after the gate runs only on a full plan, and a failed gate stops them all.
  const steps = validate.split(/\n {6}- /).slice(1);
  assert.match(steps[0] ?? '', /SHARDS: \$\{\{ needs\.tests-shard\.result \}\}/, 'the gate comes first');
  assert.ok(steps.length > 1);
  for (const step of steps.slice(1)) assert.match(step, /if: needs\.plan\.outputs\.full == 'true'/, step);
  assert.doesNotMatch(validate, /continue-on-error/);
});

test('B-403-T03, B-369-T09: each browser group runs in one of four parallel jobs and the browser-extended check passes only when all did', () => {
  const job = (name) => {
    const start = workflow.indexOf('\n  ' + name + ':\n');
    assert.ok(start >= 0, name + ' job');
    const next = workflow.slice(start + 1).search(/\n {2}[a-z0-9-]+:\n/);
    return workflow.slice(start, next < 0 ? undefined : start + 2 + next);
  };
  const dealt = ['a b d x ab ac ah', 'c k l u y ad', 'f g h i r z ae', 'e j o v aa af ag', 'm n p q s t w'].map(
      (part) => part.split(' ').map((group) => 'browser-workshop-' + group),
    ),
    parts = dealt.map((_, i) => job('browser-extended-' + (i + 1))),
    gate = job('browser-extended');
  for (const [i, part] of parts.entries()) {
    const runs = [...part.matchAll(/ --only=(\S+)\n/g)].map((m) => m[1]);
    assert.deepEqual(runs.sort(), [...(dealt[i] ?? [])].sort(), 'part ' + (i + 1));
    assert.match(part, /needs: plan\n/, 'they run in parallel, not one after the other');
    assert.match(part, /timeout-minutes: 20/);
    assert.match(part, new RegExp('name: evaluation-evidence-browser-extended-' + (i + 1) + '\\n'));
  }
  const suite = JSON.parse(readFileSync('evals/suite.json', 'utf8'));
  assert.deepEqual(
    dealt.flat().sort(),
    suite.groups
      .map((/** @type {{ id: string }} */ group) => group.id)
      .filter((/** @type {string} */ id) => id.startsWith('browser-workshop-'))
      .sort(),
    'every group of the suite is dealt once',
  );
  assert.match(
    gate,
    /needs: \[plan, browser-extended-1, browser-extended-2, browser-extended-3, browser-extended-4, browser-extended-5\]/,
  );
  assert.match(gate, /if: always\(\)/);
  assert.doesNotMatch(gate, /evaluate\.mjs|npm /, 'the gate only checks results');
  const script = /run: \|\n((?: {10}.*\n)+)/.exec(gate);
  assert.ok(script, 'browser-extended checks the results in a script');
  const passes = (env) => {
    try {
      execFileSync('bash', ['-e', '-c', script[1]], { env: { ...process.env, ...env }, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  const ok = {
    PLAN: 'success',
    PART_1: 'success',
    PART_2: 'success',
    PART_3: 'success',
    PART_4: 'success',
    PART_5: 'success',
    FRONTEND: 'true',
  };
  assert.equal(passes(ok), true);
  assert.equal(
    passes({
      ...ok,
      PART_1: 'skipped',
      PART_2: 'skipped',
      PART_3: 'skipped',
      PART_4: 'skipped',
      PART_5: 'skipped',
      FRONTEND: 'false',
    }),
    true,
    'no frontend work: all five are skipped',
  );
  for (const bad of [
    { PART_1: 'failure' },
    { PART_2: 'failure' },
    { PART_3: 'failure' },
    { PART_4: 'failure' },
    { PART_5: 'failure' },
    { PART_1: 'cancelled' },
    { PART_2: 'cancelled' },
    { PART_3: 'cancelled' },
    { PART_4: 'cancelled' },
    { PART_5: 'cancelled' },
    { PART_2: 'skipped' },
    { PART_3: 'skipped' },
    { PART_4: 'skipped' },
    { PART_5: 'skipped' },
    { PLAN: 'failure' },
  ])
    assert.equal(passes({ ...ok, ...bad }), false, JSON.stringify(bad));
});

test('B-444-T01: the Windows suite runs in parallel shards and the windows job passes only when every shard did', () => {
  const start = workflow.indexOf('\n  windows:\n');
  assert.ok(start >= 0, 'windows gate job');
  const next = workflow.slice(start + 1).search(/\n {2}[a-z0-9-]+:\n/);
  const gate = workflow.slice(start, next < 0 ? undefined : start + 2 + next);
  assert.match(gate, /needs: \[plan, windows-shard\]/);
  assert.match(gate, /if: always\(\)/);
  assert.doesNotMatch(gate, /npm |node /, 'the gate only checks results');
  const script = /run: \|\n((?: {10}.*\n)+)/.exec(gate);
  assert.ok(script, 'windows checks the result in a script');
  const passes = (env) => {
    try {
      execFileSync('bash', ['-e', '-c', script[1]], { env: { ...process.env, ...env }, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  const ok = { PLAN: 'success', SHARDS: 'success', DOCS_ONLY: 'false', UNIT: 'true' };
  assert.equal(passes(ok), true);
  assert.equal(passes({ ...ok, SHARDS: 'skipped', DOCS_ONLY: 'true', UNIT: 'false' }), true, 'docs-only PR');
  for (const bad of [
    { SHARDS: 'failure' },
    { SHARDS: 'cancelled' },
    { SHARDS: 'skipped' },
    { SHARDS: 'skipped', DOCS_ONLY: 'true', UNIT: 'true' },
    { PLAN: 'failure' },
  ])
    assert.equal(passes({ ...ok, ...bad }), false, JSON.stringify(bad));
});
