import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrices, usageCost, type UsageObservation } from '../src/model-usage.ts';

test('a price snapshot holds long-prompt rates; cache tokens count toward the 100,000 and old snapshots still work', () => {
  const base = {
    route: 'cloud' as const,
    model: 'claude-haiku-5-5',
    currency: 'USD',
    source: 'https://provider.example/prices',
    asOf: '2026-12-29',
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    cacheWrite: 0.125,
  };
  const long = { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 };
  const [old] = parsePrices([base]);
  const [priced] = parsePrices([{ ...base, long }]);
  const obs = (input: number, read: number, write: number): UsageObservation => ({
    route: 'cloud',
    requestedModel: 'claude-haiku-5-5',
    returnedModel: 'claude-haiku-5-5',
    inputTokens: input,
    outputTokens: 1_000_000,
    cacheReadTokens: read,
    cacheWriteTokens: write,
    durationMs: 15,
    outcome: 'success',
  });
  const amount = (o: UsageObservation, p: typeof priced) => {
    const c = usageCost(o, [p!]);
    assert.equal(c.status, 'estimated');
    return c.status === 'estimated' ? c.amount : NaN;
  };
  // 100,000 in all: the standard rates; one more token, counting cache reads and writes: the long ones.
  assert.ok(Math.abs(amount(obs(60_000, 30_000, 10_000), priced!) - 0.50755) < 1e-9);
  assert.ok(Math.abs(amount(obs(60_000, 30_000, 10_001), priced!) - 2.537750625) < 1e-9);
  // An old snapshot has no long rates: it keeps its one rate above 100,000 too.
  assert.ok(Math.abs(amount(obs(60_000, 30_000, 10_001), old!) - 0.507550125) < 1e-9);
  assert.throws(() => parsePrices([{ ...base, long: { ...long, input: -1 } }]));
  assert.throws(() => parsePrices([{ ...base, long: { input: 1 } }]));
  assert.throws(() => parsePrices([{ ...base, long: { ...long, other: 1 } }]));
});
