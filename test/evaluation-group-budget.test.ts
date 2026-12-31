import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('evaluation report guard fails when a group durationMs passes 50% of groupTimeoutMs', () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-eval-budget-'));
  try {
    const checkReport = (name: string, groupTimeoutMs: number, results: { id: string; durationMs: number }[]) => {
      const file = join(dir, name);
      writeFileSync(
        file,
        JSON.stringify({
          schemaVersion: 1,
          limits: { suiteTimeoutMs: 900_000, groupTimeoutMs, maxRepeat: 10, groupConcurrency: 1 },
          results: results.map((r) => ({ ...r, iteration: 1, status: 'passed' })),
        }),
      );
      return spawnSync(process.execPath, ['tools/evaluate.mjs', '--check', `--out=${file}`], {
        encoding: 'utf8',
      });
    };

    const over = checkReport('over.json', 300_000, [{ id: 'browser-workshop-b', durationMs: 276_000 }]);
    assert.notEqual(over.status, 0, 'group at 276 s of 300 s must fail the 50% budget check');
    assert.match(over.stderr, /browser-workshop-b.*50%|browser-workshop-b.*150000/i);

    const edgeOver = checkReport('edge-over.json', 300_000, [{ id: 'browser-workshop-a', durationMs: 150_001 }]);
    assert.notEqual(edgeOver.status, 0, '1 ms over 50% of groupTimeoutMs must fail');

    const within = checkReport('within.json', 300_000, [
      { id: 'browser', durationMs: 112_000 },
      { id: 'browser-workshop-a', durationMs: 150_000 },
      { id: 'browser-workshop-b', durationMs: 118_000 },
    ]);
    assert.equal(within.status, 0, within.stderr);

    // Over 80% of the limit (120 s of 150 s) passes, and is said, so a full group is split before it fails a PR.
    const near = checkReport('near.json', 300_000, [
      { id: 'browser-workshop-a', durationMs: 120_000 },
      { id: 'browser-workshop-b', durationMs: 120_001 },
    ]);
    assert.equal(near.status, 0, near.stderr);
    assert.match(near.stderr, /^::warning::Group browser-workshop-b took 120 s, over 80% of its 150 s limit$/m);
    assert.doesNotMatch(near.stderr, /browser-workshop-a/);

    // B-658-T02: one slow machine of GitHub (163 s for a group that takes 133) warns; past 200 s of its 300 a group fails.
    const slow = checkReport('slow.json', 300_000, [{ id: 'browser-workshop-a', durationMs: 163_345 }]);
    assert.equal(slow.status, 0, slow.stderr);
    assert.match(slow.stderr, /^::warning::Group browser-workshop-a took 163 s: over 120 s is full, over 200 s fails$/m);
    assert.equal(checkReport('last.json', 300_000, [{ id: 'browser-workshop-a', durationMs: 200_000 }]).status, 0);
    const grown = checkReport('grown.json', 300_000, [{ id: 'browser-workshop-a', durationMs: 200_001 }]);
    assert.notEqual(grown.status, 0);
    assert.match(grown.stderr, /browser-workshop-a exceeded two thirds of its time budget \(200001ms > 200000ms\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('browser suite groups keep every file once and split so each group runs in CI under half its 300 s budget', () => {
  const suite = JSON.parse(readFileSync('evals/suite.json', 'utf8')) as {
    groups: { id: string; files: string[] }[];
  };
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  const browserGroups = suite.groups.filter((g) => g.id.startsWith('browser'));
  assert.ok(browserGroups.length >= 4, 'browser groups are split past the original three');

  const files = browserGroups.flatMap((g) => g.files);
  assert.equal(new Set(files).size, files.length, 'every browser test file appears at most once across browser groups');

  for (const group of browserGroups) {
    assert.ok(
      group.files.length <= 36,
      `${group.id} has ${group.files.length} files (keep <= 36 so CI stays well under 150 s)`,
    );
    if (group.id === 'browser') {
      assert.match(ci, /npm run test:browser/);
    } else {
      assert.ok(
        ci.includes(`node tools/evaluate.mjs --only=${group.id}`),
        `a browser-extended part of ci.yml must run ${group.id}`,
      );
    }
  }
});

test('evaluation report guard refuses a report without a positive groupTimeoutMs, without results, or with a run group lacking a numeric duration', () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-eval-budget-'));
  try {
    for (const [name, report] of [
      [
        'no-limit.json',
        { schemaVersion: 1, limits: {}, results: [{ id: 'browser', status: 'passed', durationMs: 1 }] },
      ],
      [
        'zero-limit.json',
        {
          schemaVersion: 1,
          limits: { groupTimeoutMs: 0 },
          results: [{ id: 'browser', status: 'passed', durationMs: 1 }],
        },
      ],
      ['no-results.json', { schemaVersion: 1, limits: { groupTimeoutMs: 300_000 } }],
      ['empty-results.json', { schemaVersion: 1, limits: { groupTimeoutMs: 300_000 }, results: [] }],
      [
        'string-duration.json',
        {
          schemaVersion: 1,
          limits: { groupTimeoutMs: 300_000 },
          results: [{ id: 'browser', status: 'passed', durationMs: '999999' }],
        },
      ],
      [
        'run-without-duration.json',
        { schemaVersion: 1, limits: { groupTimeoutMs: 300_000 }, results: [{ id: 'browser', status: 'passed' }] },
      ],
    ] as const) {
      const file = join(dir, name);
      writeFileSync(file, JSON.stringify(report));
      const result = spawnSync(process.execPath, ['tools/evaluate.mjs', '--check', `--out=${file}`], {
        encoding: 'utf8',
      });
      assert.notEqual(result.status, 0, name);
      assert.match(result.stderr, /Invalid evaluation report budget limits/, name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
