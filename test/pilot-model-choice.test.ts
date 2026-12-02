import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  choosePilotModels,
  proposalTable,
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
  const table = proposalTable(choices);
  assert.match(table[0], /^reminders\s+reminders\s+local gemma4:12b\s+100 %\s+2026-11-29/);
  assert.match(table[1], /^printer\s+tool-use\s+no choice/);
  assert.match(table.join('\n'), /nothing is applied without the owner's yes/);
});
