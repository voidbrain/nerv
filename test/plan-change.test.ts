import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyPlanChange,
  markPlanChanges,
  planCommand,
  seenPlan,
  settlePending,
  type PlannedStep,
} from '../src/plan-change.ts';

const base: PlannedStep[] = [
  { id: 'nerv:F-001-T01', title: 'First' },
  { id: 'nerv:F-001-T02', title: 'Second' },
  { id: 'nerv:F-001-T03', title: 'Third' },
];
const ids = (steps: PlannedStep[]) => steps.map((s) => s.id);

test('a moved step is seen before its merge, marked as not yet in Git', () => {
  const seen = seenPlan(base, [{ kind: 'move', id: 'nerv:F-001-T03', after: null }]);
  assert.deepEqual(ids(seen), ['nerv:F-001-T03', 'nerv:F-001-T01', 'nerv:F-001-T02']);
  assert.equal(seen[0]?.notInGit, true);
  assert.equal(seen[1]?.notInGit, undefined);
});

test('an added step goes after the one named, and a changed title shows at once', () => {
  const seen = seenPlan(base, [
    { kind: 'add', id: 'nerv:F-001-T04', title: 'Fourth', after: 'nerv:F-001-T01' },
    { kind: 'change', id: 'nerv:F-001-T03', title: 'Third, renamed' },
  ]);
  assert.deepEqual(ids(seen), ['nerv:F-001-T01', 'nerv:F-001-T04', 'nerv:F-001-T02', 'nerv:F-001-T03']);
  assert.equal(seen[3]?.title, 'Third, renamed');
  assert.equal(seen[3]?.notInGit, true);
  assert.equal(seen[1]?.notInGit, true);
});

test('a refused change leaves the plan as it was', () => {
  for (const change of [
    { kind: 'move', id: 'nerv:F-001-T09', after: null },
    { kind: 'move', id: 'nerv:F-001-T01', after: 'nerv:F-001-T09' },
    { kind: 'move', id: 'nerv:F-001-T01', after: 'nerv:F-001-T01' },
    { kind: 'add', id: 'nerv:F-001-T02', title: 'Again' },
    { kind: 'add', id: 'nerv:F-001-T04', title: '' },
    { kind: 'change', id: 'nerv:F-001-T09', title: 'None' },
  ] as const) {
    const result = applyPlanChange(base, change);
    assert.equal(result.ok, false);
    assert.deepEqual(result.steps, base);
  }
});

test('a pending change that cannot apply is left out of the view', () => {
  const seen = seenPlan(base, [{ kind: 'move', id: 'nerv:F-001-T09', after: null }]);
  assert.deepEqual(seen, base);
});

test('a change already in the plan from Git is settled, the others stay pending', () => {
  const merged: PlannedStep[] = [base[2]!, base[0]!, base[1]!];
  const left = settlePending(merged, [
    { kind: 'move', id: 'nerv:F-001-T03', after: null },
    { kind: 'change', id: 'nerv:F-001-T01', title: 'First, renamed' },
  ]);
  assert.deepEqual(left, [{ kind: 'change', id: 'nerv:F-001-T01', title: 'First, renamed' }]);
});

test('the live index nodes show a recorded move at once, marked not yet in Git, and settle when Git holds it', () => {
  const home = mkdtempSync(join(tmpdir(), 'plan-change-'));
  const nodes = base.map((s, i) => ({ ...s, placement: i + 1 }));
  assert.equal(markPlanChanges(nodes, home).length, 3);
  planCommand(['move', 'nerv:F-001-T03'], home);
  planCommand(['change', 'nerv:F-001-T01', 'First, renamed'], home);
  const seen = markPlanChanges(nodes, home);
  const byPlace = [...seen].sort((a, b) => a.placement - b.placement);
  assert.deepEqual(ids(byPlace), ['nerv:F-001-T03', 'nerv:F-001-T01', 'nerv:F-001-T02']);
  assert.equal(seen.find((n) => n.id === 'nerv:F-001-T01')?.title, 'First, renamed');
  assert.equal(seen.find((n) => n.id === 'nerv:F-001-T02')?.notInGit, undefined);
  const merged = [
    { id: 'nerv:F-001-T03', title: 'Third', placement: 1 },
    { id: 'nerv:F-001-T01', title: 'First, renamed', placement: 2 },
    { id: 'nerv:F-001-T02', title: 'Second', placement: 3 },
  ];
  assert.equal(
    markPlanChanges(merged, home).some((n) => 'notInGit' in n),
    false,
  );
});

test('show without a base lists only the recorded changes and does not fail', () => {
  const home = mkdtempSync(join(tmpdir(), 'plan-change-'));
  assert.equal(planCommand(['show'], home), '');
});

test('the command records a move and shows it; a refused one records nothing', () => {
  const home = mkdtempSync(join(tmpdir(), 'plan-change-'));
  const baseFile = join(home, 'base.json');
  writeFileSync(baseFile, JSON.stringify(base));
  planCommand(['move', 'nerv:F-001-T03', '--base', baseFile], home);
  assert.throws(() => planCommand(['move', 'nerv:F-001-T09', '--base', baseFile], home), /plan is as it was/);
  const shown = planCommand(['show', '--base', baseFile], home).split('\n');
  assert.equal(shown.length, 3);
  assert.match(shown[0]!, /^\* nerv:F-001-T03/);
  assert.match(shown[1]!, /^ {2}nerv:F-001-T01/);
});

test('an added step that merged without a place does not move the places of the others', () => {
  const home = mkdtempSync(join(tmpdir(), 'plan-change-'));
  planCommand(['add', 'nerv:F-001-T04', 'Fourth'], home);
  const nodes = [
    ...base.map((s, i) => ({ ...s, placement: i + 1 })),
    { id: 'nerv:F-001-T04', title: 'Fourth', placement: null },
  ];
  assert.deepEqual(
    markPlanChanges(nodes, home).map((n) => n.placement),
    [1, 2, 3, null],
  );
});

test('a file of changes that cannot be read leaves the graph as Git has it', () => {
  const home = mkdtempSync(join(tmpdir(), 'plan-change-'));
  const nodes = base.map((s, i) => ({ ...s, placement: i + 1 }));
  for (const text of ['{ half', '[null, {"kind":"change","id":"nerv:F-001-T01"}]']) {
    writeFileSync(join(home, 'plan-changes.json'), text);
    assert.deepEqual(markPlanChanges(nodes, home), nodes);
  }
});

test('a change Git holds is forgotten once the whole graph shows it, so a later order of Git stands', () => {
  const home = mkdtempSync(join(tmpdir(), 'plan-change-'));
  const nodes = base.map((s, i) => ({ ...s, placement: i + 1 }));
  const merged = [nodes[2]!, nodes[0]!, nodes[1]!].map((n, i) => ({ ...n, placement: i + 1 }));
  planCommand(['move', 'nerv:F-001-T03'], home);
  markPlanChanges(merged, home);
  assert.equal(markPlanChanges(nodes, home)[2]!.notInGit, true, 'a part of the graph forgets nothing');
  markPlanChanges(merged, home, true);
  assert.deepEqual(markPlanChanges(nodes, home, true), nodes);
});

test('a chain of pending moves settles whole once Git holds it', () => {
  const at = (...order: number[]) => order.map((i) => base[i]!);
  const first = (id: string) => ({ kind: 'move', id, after: null }) as const;
  assert.deepEqual(settlePending(at(1, 0, 2), [first('nerv:F-001-T01'), first('nerv:F-001-T02')]), []);
  const added: PlannedStep = { id: 'nerv:F-001-T04', title: 'Fourth' };
  const moveThenAdd = [
    { kind: 'move', id: 'nerv:F-001-T03', after: 'nerv:F-001-T01' },
    { kind: 'add', id: added.id, title: added.title, after: 'nerv:F-001-T01' },
  ] as const;
  assert.deepEqual(settlePending([base[0]!, added, base[2]!, base[1]!], moveThenAdd), []);
  // The anchor of the first move moves away afterwards.
  const chain = [{ kind: 'move', id: 'nerv:F-001-T01', after: 'nerv:F-001-T02' }, first('nerv:F-001-T02')] as const;
  assert.deepEqual(settlePending(at(1, 2, 0), chain), []);
});

test('a chain Git holds only in part still shows as intended', () => {
  const at = (...order: number[]) => order.map((i) => base[i]!);
  const moves = [
    { kind: 'move', id: 'nerv:F-001-T01', after: null },
    { kind: 'move', id: 'nerv:F-001-T02', after: null },
  ] as const;
  for (const git of [at(2, 1, 0), at(0, 2, 1), at(1, 2, 0), at(1, 0, 2)])
    assert.deepEqual(ids(seenPlan(git, settlePending(git, moves))), ids(at(1, 0, 2)));
});

test('without a base an empty title or a wrong --after is refused, and show names what cannot apply', () => {
  const home = mkdtempSync(join(tmpdir(), 'plan-change-'));
  for (const args of [
    ['add', 'nerv:F-001-T04'],
    ['change', 'nerv:F-001-T01', '  '],
    ['move', 'nerv:F-001-T01', '--after'],
    ['move', 'nerv:F-001-T01', '--after', 'second'],
    ['move', 'nerv:F-001-T01', '--after', 'nerv:F-001-T01'],
  ])
    assert.throws(() => planCommand(args, home), /plan is as it was/, args.join(' '));
  assert.equal(planCommand(['show'], home), '');
  planCommand(['move', 'nerv:F-001-T09'], home);
  assert.match(planCommand(['show'], home), /^! move nerv:F-001-T09 not applied/);
});

test('a change is recorded only while no other process writes the file', () => {
  const home = mkdtempSync(join(tmpdir(), 'plan-change-'));
  writeFileSync(join(home, 'config.json.lock'), String(process.pid));
  assert.throws(() => planCommand(['move', 'nerv:F-001-T03'], home), /another NERV process/);
});
