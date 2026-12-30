// F-258-T10: every doubt keeps the weekly new hours back, and a rise is held against what the step was planned with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedPart, hoursDoubt, type WeeklyProject } from '../src/hours-doubts.ts';
import { isRise, propose, type NewHours } from '../src/new-hours.ts';

const line = (old: number | null, now: number, planned?: number): NewHours => ({
  id: 'B-001-T01',
  kind: 'bug',
  size: 'small',
  old,
  new: now,
  samples: 9,
  from: 'project',
  ...(planned === undefined ? {} : { planned }),
});
const project = (more: Partial<WeeklyProject> = {}): WeeklyProject => ({
  counted: true,
  lines: [line(0.1, 0.05, 1)],
  few: 0,
  before: 1,
  after: 0.95,
  ...more,
});
const ALL = { samples: 9, index: true };

test('F-258-T10: no doubt, and each doubt by its name', () => {
  assert.equal(hoursDoubt(project(), ALL), null);
  assert.equal(hoursDoubt(project({ lines: [] }), ALL), null);
  assert.equal(hoursDoubt(project(), { ...ALL, index: false }), 'index');
  assert.equal(hoursDoubt(project(), { ...ALL, samples: 4 }), 'samples');
  assert.equal(hoursDoubt(project({ counted: false }), ALL), 'first', 'the first write is a person’s');
  // F-258-T11: a rise is no doubt; it is left out and told to the owner, so the cuts beside it land.
  assert.equal(hoursDoubt(project({ lines: [line(0.1, 1.05, 1)], before: 100 }), ALL), null);
  assert.equal(hoursDoubt(project({ lines: [line(1, 0.7)] }), ALL), 'much');
  assert.equal(hoursDoubt(project({ lines: [line(1, 0.75)] }), ALL), null, 'a quarter is still in order');
  assert.equal(hoursDoubt(project({ lines: [line(null, 0.05)], before: 0 }), ALL), 'much');
});

test('F-258-T10: up and down in a week do not cancel each other', () => {
  assert.equal(changedPart(project({ lines: [line(2, 1), line(1, 2, 3)], before: 4 })), 0.5);
});

test('F-258-T10: more than last week is no rise while it stays under the planned hours', () => {
  assert.equal(isRise(line(0.05, 0.1, 2)), false);
  assert.equal(isRise(line(0.05, 2.05, 2)), true);
  assert.equal(isRise(line(1, 2)), true);
  const { lines } = propose(
    'relay',
    [{ id: 'B-001-T01', kind: 'bug', first: 2, size: 'medium', hours: 0.05, planned: 3 }],
    Array.from({ length: 5 }, () => ({ project: 'relay', kind: 'bug', estimate: 2, workingHours: 0.2 })),
    () => 'medium',
  );
  assert.deepEqual([lines[0]!.old, lines[0]!.new, lines[0]!.planned], [0.05, 0.2, 3]);
});
