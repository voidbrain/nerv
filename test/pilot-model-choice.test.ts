import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  choosePilotModels,
  pilotChoiceStaleness,
  proposalTable,
  type AppliedChoice,
  type ChoiceCandidate,
  type LedgerRow,
  type Price,
} from '../src/pilot-model-choice.ts';

/**
 * F-155-T01: a pure selector picks, per pilot, the cheapest route and model (local before cloud, smaller before
 * larger, then by the owner's price snapshots) whose Gauntlet ledger result passes that pilot's pack at the owner's
 * threshold, and says why. A stale or missing ledger entry is not a pass; none passing leads to no choice and a
 * stated reason — never a silent jump to cloud.
 */
const now = '2026-12-02T12:00:00.000Z';
const fresh = '2026-11-29T00:34:34.942Z';
const stale = '2026-10-01T00:00:00.000Z';
const price = (model: string, input: number, output: number): Price => ({
  route: 'cloud',
  model,
  currency: 'USD',
  source: 'https://example.test/pricing',
  asOf: '2026-11-30',
  input,
  output,
  cacheRead: 0,
  cacheWrite: 0,
});
const local = (model: string, digest: string, paramsMillions: number): ChoiceCandidate => ({
  model,
  route: 'local',
  digest,
  paramsMillions,
});
const cloud = (model: string, digest: string, p: Price): ChoiceCandidate => ({
  model,
  route: 'cloud',
  digest,
  price: p,
});
const runs = (modelDigest: string, passed: number, failed = 0, finished = fresh): LedgerRow[] => [
  ...Array.from({ length: passed }, () => ({ pack: 'reminders', status: 'passed', finished, modelDigest })),
  ...Array.from({ length: failed }, () => ({ pack: 'reminders', status: 'failed', finished, modelDigest })),
];

test('F-155-T01: the cheapest passing candidate wins — local free before priced clouds', () => {
  const choices = choosePilotModels({
    pilots: [{ pilotId: 'reminders', pack: 'reminders' }],
    candidates: [
      cloud('claude-opus-5-5', 'd-opus', price('claude-opus-5-5', 5, 25)),
      local('gemma4:26b', 'd-26b', 26),
      local('gemma4:12b', 'd-12b', 12),
    ],
    entries: [...runs('d-12b', 4), ...runs('d-26b', 4), ...runs('d-opus', 4)],
    threshold: 0.9,
    maxAgeDays: 30,
    now,
  });
  assert.equal(choices.length, 1);
  assert.equal(choices[0].model, 'gemma4:12b');
  assert.equal(choices[0].route, 'local');
  assert.equal(choices[0].passRate, 1);
  assert.match(choices[0].reason, /cheapest passing/);
});

test('F-155-T01: smaller local models come first, then clouds by the price snapshot, never by the name', () => {
  const choices = choosePilotModels({
    pilots: [{ pilotId: 'reminders', pack: 'reminders' }],
    candidates: [
      cloud('claude-opus-5-5', 'd-opus', price('claude-opus-5-5', 5, 25)),
      cloud('claude-haiku-5-5', 'd-haiku', price('claude-haiku-5-5', 0.1, 0.5)),
      local('gemma4:26b', 'd-26b', 26),
    ],
    entries: [...runs('d-26b', 3, 1), ...runs('d-haiku', 4), ...runs('d-opus', 4)],
    threshold: 0.9,
    maxAgeDays: 30,
    now,
  });
  assert.equal(choices[0].model, 'claude-haiku-5-5');
  assert.equal(choices[0].route, 'cloud');
});

test('F-155-T01: none passing means no choice and a stated reason — never a silent cloud', () => {
  const choices = choosePilotModels({
    pilots: [{ pilotId: 'reminders', pack: 'reminders' }],
    candidates: [
      local('gemma4:12b', 'd-12b', 12),
      cloud('claude-sonnet-5-5', 'd-sonnet', price('claude-sonnet-5-5', 3, 15)),
    ],
    entries: runs('d-12b', 2, 2),
    threshold: 0.9,
    maxAgeDays: 30,
    now,
  });
  assert.equal(choices[0].model, null);
  assert.match(choices[0].reason, /no candidate passes/);
  assert.match(choices[0].reason, /claude-sonnet-5-5.*no ledger run/);
});

test('F-155-T01: a stale or missing ledger entry is not a pass', () => {
  const choices = choosePilotModels({
    pilots: [{ pilotId: 'reminders', pack: 'reminders' }],
    candidates: [local('gemma4:12b', 'd-12b', 12)],
    entries: runs('d-12b', 4, 0, stale),
    threshold: 0.9,
    maxAgeDays: 30,
    now,
  });
  assert.equal(choices[0].model, null);
  assert.match(choices[0].reason, /stale/);
});

test('F-155-T01: a cloud model without a price snapshot is refused by name, not guessed', () => {
  const choices = choosePilotModels({
    pilots: [{ pilotId: 'reminders', pack: 'reminders' }],
    candidates: [local('tiny:1b', 'd-tiny', 1), cloud('claude-sonnet-5-5', 'd-sonnet', undefined as unknown as Price)],
    entries: [...runs('d-tiny', 1, 1), ...runs('d-sonnet', 4)],
    threshold: 0.9,
    maxAgeDays: 30,
    now,
  });
  assert.equal(choices[0].model, null);
  assert.match(choices[0].reason, /no price snapshot/);
});

test('F-155-T01: evidence points at the newest fresh run that carried the choice', () => {
  const choices = choosePilotModels({
    pilots: [{ pilotId: 'reminders', pack: 'reminders' }],
    candidates: [local('gemma4:12b', 'd-12b', 12)],
    entries: [
      { pack: 'reminders', status: 'passed', finished: '2026-11-20T00:00:00.000Z', modelDigest: 'd-12b' },
      { pack: 'reminders', status: 'passed', finished: '2026-11-29T00:34:34.942Z', modelDigest: 'd-12b' },
    ],
    threshold: 0.9,
    maxAgeDays: 30,
    now,
  });
  assert.equal(choices[0].finished, '2026-11-29T00:34:34.942Z');
});

test('F-155-T01: each pilot is chosen separately over its own pack', () => {
  const choices = choosePilotModels({
    pilots: [
      { pilotId: 'reminders', pack: 'reminders' },
      { pilotId: 'printer', pack: 'tool-use' },
    ],
    candidates: [local('gemma4:12b', 'd-12b', 12), local('qwen3-coder:30b', 'd-30b', 30)],
    entries: [
      ...runs('d-12b', 4),
      { pack: 'tool-use', status: 'passed', finished: fresh, modelDigest: 'd-30b' },
      { pack: 'tool-use', status: 'failed', finished: fresh, modelDigest: 'd-12b' },
    ],
    threshold: 0.9,
    maxAgeDays: 30,
    now,
  });
  assert.equal(choices.find((c) => c.pilotId === 'reminders')?.model, 'gemma4:12b');
  assert.equal(choices.find((c) => c.pilotId === 'printer')?.model, 'qwen3-coder:30b');
});

test('F-155-T02: the proposal table names pilot, pack, choice, pass rate and run date — and applies nothing', () => {
  const choices = choosePilotModels({
    pilots: [
      { pilotId: 'reminders', pack: 'reminders' },
      { pilotId: 'printer', pack: 'tool-use' },
    ],
    candidates: [local('gemma4:12b', 'gemma4:12b', 12)],
    entries: [
      ...runs('gemma4:12b', 4),
      { pack: 'tool-use', status: 'failed', finished: fresh, modelDigest: 'gemma4:12b' },
    ],
    threshold: 0.9,
    maxAgeDays: 30,
    now,
  });
  // B-333-T01: the table is cells now; the CLI aligns them.
  const table = proposalTable(choices).map((row) => row.join('\t'));
  assert.match(table[0], /^reminders\s+reminders\s+local gemma4:12b\s+100 %\s+2026-11-29/);
  assert.match(table[1], /^printer\s+tool-use\s+—\s+—\s+—\s+no choice/);
  assert.match(table.join('\n'), /nothing is applied without the owner's yes/);
});

test('F-155-T13: a run with fewer cases than its pack is incomplete and never chosen', () => {
  const choices = choosePilotModels({
    pilots: [{ pilotId: 'reminders', pack: 'reminders' }],
    candidates: [local('gemma4:12b', 'd-12b', 12), local('gemma4:26b', 'd-26b', 26)],
    entries: [...runs('d-12b', 1), ...runs('d-26b', 8)],
    packCases: { reminders: 8 },
    threshold: 0.9,
    maxAgeDays: 30,
    now,
  });
  assert.equal(choices[0].model, 'gemma4:26b');
  const only = choosePilotModels({
    pilots: [{ pilotId: 'reminders', pack: 'reminders' }],
    candidates: [local('gemma4:12b', 'd-12b', 12)],
    entries: runs('d-12b', 1),
    packCases: { reminders: 8 },
    threshold: 0.9,
    maxAgeDays: 30,
    now,
  });
  assert.equal(only[0].model, null);
  assert.match(only[0].reason, /gemma4:12b: incomplete run, 1 of 8 cases/);
});

// F-155-T04: the re-run rule. A changed model run, a changed pack version or a changed candidate list marks the
// old choice stale and says what changed, so the owner is asked to re-confirm it (applying stays the owner's yes).
const applied: AppliedChoice = {
  pilotId: 'reminders',
  pack: 'reminders',
  model: 'gemma4:12b',
  digest: 'd-12b',
  packVersion: '1.3.0',
  newestRun: fresh,
  candidates: ['gemma4:12b', 'claude-haiku-5-5'],
};
const unchangedEntries = (): LedgerRow[] => [
  ...runs('d-12b', 4),
  { pack: 'tool-use', status: 'passed', finished: fresh, modelDigest: 'd-12b' },
];
const unchangedCandidates = (): ChoiceCandidate[] => [
  local('gemma4:12b', 'd-12b', 12),
  cloud('claude-haiku-5-5', 'd-haiku', price('claude-haiku-5-5', 0.1, 0.5)),
];

test('F-155-T04: unchanged runs, pack version and candidates leave the choice standing', () => {
  const s = pilotChoiceStaleness(applied, { entries: unchangedEntries(), candidates: unchangedCandidates() });
  assert.equal(s.stale, false);
  assert.deepEqual(s.changes, []);
  assert.match(s.note, /unchanged/);
});

test('F-155-T04: a newer ledger run for the chosen model marks the choice stale and says what and why', () => {
  const entries = [
    ...unchangedEntries(),
    { pack: 'reminders', status: 'failed', finished: '2026-12-01T08:00:00.000Z', modelDigest: 'd-12b' },
  ];
  const s = pilotChoiceStaleness(applied, { entries, candidates: unchangedCandidates() });
  assert.equal(s.stale, true);
  assert.equal(s.changes.length, 1);
  assert.match(s.changes[0], /gemma4:12b has 1 newer ledger run on reminders since the choice/);
  assert.match(s.changes[0], /0\/1 passed/);
  assert.match(s.changes[0], /2026-12-01/);
  assert.match(s.note, /re-confirm/);
});

test('F-155-T04: a changed pack version marks the choice stale — the old runs graded the older cases', () => {
  const entries = [
    ...unchangedEntries(),
    {
      pack: 'reminders',
      status: 'passed',
      finished: '2026-12-01T08:00:00.000Z',
      modelDigest: 'd-12b',
      packVersion: '1.4.0',
    },
  ];
  const s = pilotChoiceStaleness(applied, { entries, candidates: unchangedCandidates() });
  assert.equal(s.stale, true);
  assert.ok(s.changes.some((c) => /reminders runs on 1\.4\.0 \(the choice was graded on 1\.3\.0\)/.test(c)));
});

test('F-155-T04: a new local model counts as a candidate-list change', () => {
  const candidates = [...unchangedCandidates(), local('gemma4:26b', 'd-26b', 26)];
  const s = pilotChoiceStaleness(applied, { entries: unchangedEntries(), candidates });
  assert.equal(s.stale, true);
  assert.ok(s.changes.some((c) => /new local model gemma4:26b/.test(c)));
});

test('F-155-T04: a new cloud price entry counts as a candidate-list change', () => {
  const candidates = [
    ...unchangedCandidates(),
    cloud('claude-sonnet-5-5', 'd-sonnet', price('claude-sonnet-5-5', 3, 15)),
  ];
  const s = pilotChoiceStaleness(applied, { entries: unchangedEntries(), candidates });
  assert.equal(s.stale, true);
  assert.ok(s.changes.some((c) => /new cloud model claude-sonnet-5-5 with a price snapshot/.test(c)));
});

test('F-155-T04: a chosen model that is no longer a candidate is stale by itself', () => {
  const s = pilotChoiceStaleness(applied, {
    entries: unchangedEntries(),
    candidates: [cloud('claude-haiku-5-5', 'd-haiku', price('claude-haiku-5-5', 0.1, 0.5))],
  });
  assert.equal(s.stale, true);
  assert.ok(s.changes.some((c) => /gemma4:12b is no longer among the candidates/.test(c)));
});

test('F-155-T04: a choice without the matching ledger evidence is stale — the runs backing it are gone', () => {
  const s = pilotChoiceStaleness(applied, {
    entries: [{ pack: 'tool-use', status: 'passed', finished: fresh, modelDigest: 'd-12b' }],
    candidates: unchangedCandidates(),
  });
  assert.equal(s.stale, true);
  assert.ok(s.changes.some((c) => /no ledger run for gemma4:12b on reminders any more/.test(c)));
});
