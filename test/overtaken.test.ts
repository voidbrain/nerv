import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findOvertaken, pairFingerprint, pairKey, type OvertakenStep } from '../src/overtaken.ts';

// F-256-T45: invented steps only.
const step = (id: string, title: string, goal: string, extra: Partial<OvertakenStep> = {}): OvertakenStep => ({
  id,
  title,
  goal,
  acceptance: [],
  status: 'planned',
  ...extra,
});

const OLD = step(
  'F-001-T01',
  'Export the invoice ledger as a spreadsheet file',
  'Accountants download every invoice ledger row as one spreadsheet file',
  { acceptance: ['The ledger export writes a spreadsheet with every invoice row'] },
);
const NEWER = step(
  'F-002-T01',
  'Download the invoice ledger as a spreadsheet export',
  'Accountants get every invoice ledger row in a spreadsheet export',
  { acceptance: ['The spreadsheet export holds every invoice ledger row'] },
);
const SOUNDS_ALIKE = step(
  'F-003-T01',
  'Export the telemetry samples',
  'Operators read the telemetry samples of each sensor',
  { acceptance: ['A sensor page lists its samples'] },
);
const OTHERS = [
  step('F-004-T01', 'Rotate the signing certificate', 'The certificate rotates before it expires'),
  step('F-005-T01', 'Colour the calendar header', 'The calendar header uses the accent colour'),
  step('F-006-T01', 'Retry a failed webhook delivery', 'A failed webhook is retried with a growing delay'),
];

test('an overtaken step is found when a newer one arrives', () => {
  const found = findOvertaken({ steps: [OLD, NEWER, ...OTHERS], changed: ['F-002-T01'] });
  const hit = found.find((c) => c.kind === 'near');
  assert.ok(hit);
  assert.deepEqual([hit.step, hit.other].sort(), ['F-001-T01', 'F-002-T01']);
});

test('a step that only sounds alike is not a candidate', () => {
  const found = findOvertaken({ steps: [OLD, SOUNDS_ALIKE, ...OTHERS], changed: ['F-003-T01'] });
  assert.deepEqual(found, []);
});

test('a step of another project is compared too', () => {
  const far = { ...NEWER, id: 'billing:F-002-T01' };
  const found = findOvertaken({ steps: [OLD, far, ...OTHERS], changed: ['billing:F-002-T01'] });
  assert.ok(found.some((c) => c.kind === 'near' && (c.step === 'F-001-T01' || c.other === 'F-001-T01')));
});

test('a step closed since the last round makes its open neighbours candidates', () => {
  const closed = { ...NEWER, status: 'closed' };
  const found = findOvertaken({ steps: [OLD, closed, ...OTHERS], changed: ['F-002-T01'] });
  assert.ok(found.some((c) => c.kind === 'near' && c.step === 'F-001-T01' && c.other === 'F-002-T01'));
});

test('an open step whose files and pull requests exist may be built', () => {
  const planned = step('F-007-T01', 'Add a retry queue', 'Retries survive a restart', {
    resources: ['src/retry-queue.ts'],
    acceptance: ['Done in #77'],
  });
  const files = findOvertaken({ steps: [planned, ...OTHERS], changed: [], files: ['src/retry-queue.ts'] });
  assert.deepEqual(
    files.map((c) => c.kind),
    ['built'],
  );
  const merged = findOvertaken({ steps: [planned, ...OTHERS], changed: [], mergedPrs: [77] });
  assert.deepEqual(
    merged.map((c) => c.kind),
    ['built'],
  );
  assert.deepEqual(findOvertaken({ steps: [planned, ...OTHERS], changed: [] }), []);
});

test('a pin with nothing open is a dead pin', () => {
  const closed = { ...OLD, status: 'verified' };
  const found = findOvertaken({
    steps: [closed, ...OTHERS],
    changed: [],
    pins: ['F-001-T01', 'F-004-T01', 'F-404-T01'],
  });
  assert.deepEqual(
    found.map((c) => [c.kind, c.step]),
    [
      ['dead-pin', 'F-001-T01'],
      ['dead-pin', 'F-404-T01'],
    ],
  );
});

test('a pair already judged is not read again until one of the two changes', () => {
  const steps = [OLD, NEWER, ...OTHERS];
  const first = findOvertaken({ steps, changed: ['F-002-T01'] }).find((c) => c.kind === 'near')!;
  assert.equal(first.key, pairKey(OLD, NEWER));
  const judged = { [first.key]: pairFingerprint(OLD, NEWER) };
  assert.deepEqual(findOvertaken({ steps, changed: ['F-002-T01'], judged }), []);
  const reworded = { ...NEWER, goal: `${NEWER.goal}, and also as a plain text file` };
  const again = findOvertaken({ steps: [OLD, reworded, ...OTHERS], changed: ['F-002-T01'], judged });
  assert.ok(again.some((c) => c.kind === 'near'));
});

const RULE = {
  id: 'standing 7',
  text: 'Invoice ledger exports are written by the bookkeeper role each night as one spreadsheet file',
};

test('a new decision is paired with the older open step nearest to it', () => {
  const found = findOvertaken({
    steps: [OLD, ...OTHERS],
    changed: [],
    decisions: [RULE],
    changedDecisions: ['standing 7'],
  });
  const hit = found.find((c) => c.kind === 'decision');
  assert.ok(hit);
  assert.equal(hit.step, 'F-001-T01');
  assert.equal(hit.other, 'standing 7');
  assert.ok(!found.some((c) => c.step === 'standing 7'));
});

test('a new step is paired with the older decision nearest to it', () => {
  const found = findOvertaken({ steps: [NEWER, ...OTHERS], changed: ['F-002-T01'], decisions: [RULE] });
  const hit = found.find((c) => c.kind === 'decision');
  assert.ok(hit);
  assert.deepEqual([hit.step, hit.other], ['F-002-T01', 'standing 7']);
  const unchanged = findOvertaken({ steps: [NEWER, ...OTHERS], changed: [], decisions: [RULE] });
  assert.deepEqual(unchanged, []);
});

test('decisions change nothing of what is found between steps, and do not push one another out', () => {
  const input = { steps: [OLD, NEWER, ...OTHERS], changed: ['F-002-T01'] };
  const near = (c: { kind: string }) => c.kind === 'near';
  const before = findOvertaken(input).filter(near);
  assert.equal(before.length, 1);
  const decisions = [1, 2, 3, 4].map((n) => ({
    id: `standing ${n}`,
    text: `${NEWER.title}. ${NEWER.goal}, rule ${n}`,
  }));
  const found = findOvertaken({ ...input, decisions });
  assert.deepEqual(found.filter(near), before);
  // Of the four, the three nearest to the changed step, each of them a decision.
  const ruled = found.filter((c) => c.kind === 'decision');
  assert.equal(ruled.length, 3);
  assert.ok(ruled.every((c) => c.step === 'F-002-T01' && c.other?.startsWith('standing ')));
  const judged = Object.fromEntries(found.map((c) => [c.key, c.fingerprint]));
  const again = findOvertaken({ ...input, decisions, judged }).filter((c) => judged[c.key]);
  assert.deepEqual(again, []);
});

test('a pin whose step is built and waits for its check is not a dead pin', () => {
  const built = { ...OLD, status: 'implemented' };
  assert.deepEqual(findOvertaken({ steps: [built, ...OTHERS], changed: [], pins: ['F-001-T01'] }), []);
});
