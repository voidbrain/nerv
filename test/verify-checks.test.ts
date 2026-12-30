import assert from 'node:assert/strict';
import test from 'node:test';
import { flakeReason, wiringReason } from '../src/verify-checks.ts';
import type { SweepRun } from '../src/queue-sweep.ts';

const run = (attempt: number, conclusion = 'success'): SweepRun => ({
  databaseId: attempt,
  workflowName: 'CI',
  status: 'completed',
  conclusion,
  attempt,
  event: 'push',
  headBranch: 'main',
});

test('a step whose CI was rerun, or with an open flake record, is not clean', () => {
  assert.match(flakeReason([run(1), run(2)], []) ?? '', /rerun/);
  assert.match(flakeReason([run(1)], ['B-12']) ?? '', /B-12/);
});

test('a step with one attempt and no flake record is clean; unreadable runs are not taken for clean', () => {
  assert.equal(flakeReason([run(1)], []), null);
  assert.match(flakeReason('gh failed', []) ?? '', /gh failed/);
});

test('a new export that no other non-test source file uses is not wired', () => {
  const sources = new Map([
    ['src/a.ts', 'export function usedOne() {}\nexport function lonely() {}'],
    ['src/b.ts', "import { usedOne } from './a.ts';\nusedOne();"],
  ]);
  const reason = wiringReason(
    [
      { file: 'src/a.ts', name: 'usedOne' },
      { file: 'src/a.ts', name: 'lonely' },
    ],
    sources,
  );
  assert.match(reason ?? '', /lonely/);
  assert.doesNotMatch(reason ?? '', /usedOne/);
});

test('exports that all have a caller, or none added, are wired', () => {
  const sources = new Map([
    ['src/a.ts', 'export function f() {}'],
    ['src/b.ts', 'f();'],
  ]);
  assert.equal(wiringReason([{ file: 'src/a.ts', name: 'f' }], sources), null);
  assert.equal(wiringReason([], sources), null);
});
