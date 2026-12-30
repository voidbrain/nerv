// F-258-T10: what a step really took, from the jobs and the pull requests, on invented jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hoursReading,
  quietTimes,
  ratios,
  stepActual,
  type Evidence,
  type StepFile,
  type StepRun,
} from '../src/step-actuals.ts';

const at = (time: string, day = 10) => Date.parse(`2030-03-${day}T${time}:00Z`);
const run = (from: string, to: string, more: Partial<StepRun> = {}): StepRun => ({
  step: 'F-001-T01',
  started: at(from),
  ended: at(to),
  completed: true,
  changed: true,
  verify: false,
  pr: null,
  ...more,
});
const step = (prs: StepFile['prs'] = [], id = 'F-001-T01'): StepFile => ({ id, prs });
const evidence = (merged: [number, number][], more: Partial<Evidence> = {}): Evidence => ({
  merged: new Map(merged),
  shared: new Set(),
  quiet: [],
  since: at('00:00', 1),
  ...more,
});

test('F-258-T10: a build and its merge give the working time and the time from start to merge, apart', () => {
  const actual = stepActual(step(), [run('10:00', '10:15', { pr: 7 })], evidence([[7, at('13:00')]]));
  assert.deepEqual(actual, { known: true, workingHours: 0.25, mergeHours: 3 });
});

test('F-258-T10: a job that only closes the step is not the time of its build', () => {
  const build = run('10:00', '10:30', { pr: 7 });
  const merged = evidence([
    [7, at('12:00')],
    [9, at('20:00')],
  ]);
  const closes = [run('18:00', '18:03', { verify: true, pr: 9 }), run('18:00', '18:03', { pr: 7 })];
  for (const close of closes) {
    assert.deepEqual(stepActual(step(), [build, close], merged), { known: true, workingHours: 0.5, mergeHours: 2 });
    assert.deepEqual(stepActual(step([{ pr: 7 }]), [close], merged), { known: false, why: 'no-build' });
  }
});

test('F-258-T10: a job that changed nothing or was stopped is no build; a stopped try counts as work before one', () => {
  const merged = evidence([[7, at('13:00')]]);
  const idle = run('08:00', '08:05', { changed: false });
  const stopped = run('09:00', '09:30', { completed: false });
  assert.deepEqual(stepActual(step([{ pr: 7 }]), [idle], merged), { known: false, why: 'no-build' });
  assert.deepEqual(stepActual(step([{ pr: 7 }]), [stopped], merged), { known: false, why: 'no-build' });
  const build = run('10:00', '10:30', { pr: 7 });
  assert.deepEqual(stepActual(step(), [idle, stopped, build], merged), {
    known: true,
    workingHours: 1,
    mergeHours: 3,
  });
});

test('F-258-T10: a job of several steps is not the time of one', () => {
  const shared = evidence([[7, at('13:00')]], { shared: new Set([7]) });
  assert.deepEqual(stepActual(step(), [run('10:00', '10:30', { pr: 7 })], shared), { known: false, why: 'several' });
});

test('F-258-T10: no job, no merge and a stop nobody recorded are not known, never 0', () => {
  const build = run('10:00', '10:30', { pr: 7 });
  assert.deepEqual(stepActual(step([{ pr: 7 }]), [], evidence([[7, at('13:00')]])), { known: false, why: 'outside' });
  const before = evidence([[7, at('13:00')]], { since: at('00:00', 11) });
  assert.deepEqual(stepActual(step([{ pr: 7 }]), [], before), { known: false, why: 'older' });
  assert.deepEqual(stepActual(step(), [build], evidence([])), { known: false, why: 'not-merged' });
  const quiet = evidence([[7, at('23:00')]], { quiet: [[at('12:00'), at('17:00')]] });
  assert.deepEqual(stepActual(step(), [build], quiet), { known: false, why: 'pause' });
});

test('F-258-T10: without its own number a job takes the first merge of the step after it, not a closing one', () => {
  const merged = evidence([
    [3, at('09:00')],
    [7, at('13:00')],
    [8, at('12:00')],
  ]);
  const prs = [{ pr: 3, note: 'planned' }, { pr: 8, note: 'closing sweep' }, { pr: 7 }];
  assert.deepEqual(stepActual(step(prs), [run('10:00', '10:30')], merged), {
    known: true,
    workingHours: 0.5,
    mergeHours: 3,
  });
});

test('F-258-T10: two builds count once where they overlap, and the time between them not at all', () => {
  const merged = evidence([
    [7, at('12:00')],
    [8, at('12:30')],
    [9, at('11:00', 14)],
  ]);
  const builds = [
    run('10:00', '10:30', { pr: 7 }),
    run('11:00', '11:30', { pr: 8 }),
    { ...run('10:00', '10:30', { pr: 9 }), started: at('10:00', 14), ended: at('10:30', 14) },
  ];
  assert.deepEqual(stepActual(step(), builds, merged), { known: true, workingHours: 1.5, mergeHours: 3.5 });
});

test('F-258-T10: work on the step that landed later without a job is said, not left out', () => {
  const merged = evidence([
    [7, at('12:00')],
    [8, at('20:00')],
  ]);
  const build = [run('10:00', '10:30', { pr: 7 })];
  const later = (note: string) => stepActual(step([{ pr: 7 }, { pr: 8, note }]), build, merged);
  assert.deepEqual(later('written again by hand'), { known: false, why: 'part-outside' });
  assert.equal(later('recorded').known, true);
  assert.equal(later('closed after a check on main').known, true);
});

test('F-258-T10: a quiet time is three hours in which nothing ran and nothing merged', () => {
  assert.deepEqual(quietTimes([at('17:00'), at('10:00'), at('12:00'), at('18:00')]), [[at('12:00'), at('17:00')]]);
});

test('F-258-T10: the middle ratio is by kind and size with its samples; too few give none', () => {
  const sample = (id: string, estimate: number, mergeHours: number) => ({
    kind: id.startsWith('B') ? 'bug' : 'feature',
    estimate,
    mergeHours,
    workingHours: 0.5,
  });
  const small = [1, 2, 3, 4, 5].map((n) => sample(`B-00${n}-T01`, 1, n));
  assert.deepEqual(
    ratios([...small, sample('F-001-T01', 4, 2)], (h) => (h <= 1 ? 'small' : 'medium')),
    [
      { kind: 'bug', size: 'small', samples: 5, merge: 3, working: 0.5 },
      { kind: 'feature', size: 'medium', samples: 1, merge: null, working: null },
    ],
  );
});

const lines = (id: string, reviewed: string, more: string[] = [], status = 'closed', category = 'code') =>
  [`  "status": "${status}",`, `  "category": "${category}",`, `    "reviewed": "${reviewed}",`, ...more]
    .map((l) => `main:docs/work/tasks/${id}.json:${l}`)
    .join('\n');
const measured = '    "actualAgentHours": 2,';
const said = '    "basis": "Built. No actual: the work was done outside the queues.",';
const now = new Date('2030-03-20T12:00:00Z');
const five = (more: string[][]) => more.map((m, i) => lines(`F-001-T0${i + 1}`, '2030-03-18', m)).join('\n');

test('F-258-T10: a project whose steps close without real hours is a finding until they have them or say why not', () => {
  const reading = hoursReading(five([[], [], [], [measured], [said]]), now);
  assert.ok('found' in reading);
  assert.match(reading.found[0]!.what, /^3 of the 5 steps closed in the last 14 days/);
  assert.deepEqual(hoursReading(five([[], [], [measured], [measured], [said]]), now), { found: [] });
  // The project's own file says why for the steps closed up to its day.
  assert.deepEqual(hoursReading(five([[], [], [], [], []]), now, '2030-03-18'), { found: [] });
  assert.ok('found' in hoursReading(five([[], [], [], [], []]), now, '2030-03-17'));
});

test('F-258-T10: few steps, old ones, open ones and the owner’s do not make the finding', () => {
  const none = { found: [] };
  assert.deepEqual(hoursReading(five([[], [], [], []]), now), none);
  const five5 = [1, 2, 3, 4, 5].map((n) => `F-002-T0${n}`);
  for (const other of [
    five5.map((id) => lines(id, '2030-02-01')),
    five5.map((id) => lines(id, '2030-03-18', [], 'planned')),
    five5.map((id) => lines(id, '2030-03-18', [], 'closed', 'owner-check')),
  ])
    assert.deepEqual(hoursReading(other.join('\n'), now), none);
  assert.ok('unread' in hoursReading('', now), 'a project that shows no step is not read');
});
