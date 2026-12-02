import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { cloudBudgetLine, cloudBudgetRefusal, monthStart } from '../src/cloud-budget.ts';
import { validateModels, type CloudRoute } from '../src/model.ts';
import { planModels } from '../src/model-setup.ts';
import { parsePrices, UsageStore, type UsageObservation } from '../src/model-usage.ts';
// F-156-T01: a monthly euro limit checked before each cloud call. Invented prices and spend only.
const prices = parsePrices([
  {
    route: 'cloud',
    model: 'cloud-model',
    currency: 'USD',
    source: 'https://provider.example/prices',
    asOf: '2026-11-07',
    input: 2,
    output: 10,
    cacheRead: 0,
    cacheWrite: 0,
  },
]);
const cloud: CloudRoute = {
  provider: 'anthropic',
  model: 'cloud-model',
  enabled: true,
  monthlyLimitEur: 5,
  eurPerUsd: 0.9,
};
test('under the limit passes, at the limit refuses, unknown price or spend refuses, no limit refuses', () => {
  assert.equal(cloudBudgetRefusal(cloud, { USD: 1 }, prices), undefined, 'about 0.90 euros of 5: allowed');
  assert.match(cloudBudgetRefusal(cloud, { USD: 5 / 0.9 }, prices)!, /monthly limit of €5/);
  assert.match(cloudBudgetRefusal(cloud, { EUR: 6 }, prices)!, /monthly limit/);
  assert.match(cloudBudgetRefusal(cloud, { USD: 0 }, [])!, /no price snapshot/, 'unknown price: never guessed');
  assert.match(
    cloudBudgetRefusal({ ...cloud, eurPerUsd: undefined }, { USD: 0 }, prices)!,
    /no price snapshot|rate/,
    'a USD price without the owner rate cannot be turned into euros',
  );
  assert.match(cloudBudgetRefusal(cloud, null, prices)!, /cannot be estimated/, 'unknown spend refuses');
  assert.match(cloudBudgetRefusal(cloud, undefined, prices)!, /cannot be estimated/, 'spend not passed refuses');
  assert.match(cloudBudgetRefusal(cloud, { GBP: 1 }, prices)!, /cannot be estimated/);
  assert.match(cloudBudgetRefusal({ ...cloud, monthlyLimitEur: undefined }, {}, prices)!, /no monthly limit/);
});
test('the month starts on the first day at 00:00 UTC, so a new month resets the spend', () => {
  assert.equal(monthStart(new Date('2026-11-30T23:59:00Z')), '2026-11-01T00:00:00.000Z');
  assert.equal(monthStart(new Date('2026-12-01T00:00:01Z')), '2026-12-01T00:00:00.000Z');
  const db = new DatabaseSync(':memory:');
  const usage = new UsageStore(db);
  const call = (started: string, o: Partial<UsageObservation>) => {
    const id = usage.begin('model.complete');
    db.prepare('UPDATE model_usage SET started=? WHERE id=?').run(started, id);
    usage.finish(
      id,
      {
        route: 'cloud',
        requestedModel: 'cloud-model',
        returnedModel: 'cloud-model',
        inputTokens: 1_000_000,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        durationMs: 1,
        outcome: 'success',
        ...o,
      },
      prices,
    );
  };
  call('2026-11-15T10:00:00.000Z', {});
  call('2026-12-01T10:00:00.000Z', {});
  call('2026-12-01T11:00:00.000Z', { route: 'local' });
  call('2026-12-01T12:00:00.000Z', { outcome: 'error', inputTokens: null }); // no usage report: not billed
  assert.deepEqual(usage.cloudSpend('2026-12-01T00:00:00.000Z'), { USD: 2 }, 'November is not counted in December');
  assert.deepEqual(usage.cloudSpend('2026-11-01T00:00:00.000Z'), { USD: 4 });
  call('2026-12-02T10:00:00.000Z', { returnedModel: 'unpriced' });
  assert.equal(
    usage.cloudSpend('2026-12-01T00:00:00.000Z'),
    null,
    'a finished cloud call without a cost makes the spend unknown',
  );
});
test('the limit, the rate and turning the cloud on: limit unset is refused at enable time; invalid values refused', () => {
  assert.throws(() => planModels({}, { cloud: { enabled: true } }), /monthly limit/);
  const on = planModels({}, { cloud: { enabled: true, monthlyLimitEur: 5, eurPerUsd: 0.9 } });
  assert.deepEqual(on.cloud, {
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    enabled: true,
    monthlyLimitEur: 5,
    eurPerUsd: 0.9,
  });
  const changed = planModels(on, { cloud: { enabled: true, monthlyLimitEur: 8 } });
  assert.equal(changed.cloud?.eurPerUsd, 0.9, 'a change keeps the other cloud settings');
  assert.equal(changed.cloud?.monthlyLimitEur, 8);
  for (const bad of [0, -1, 'five', 100001, Number.NaN])
    assert.throws(
      () => validateModels({ cloud: { provider: 'anthropic', enabled: false, monthlyLimitEur: bad } }),
      /monthlyLimitEur/,
    );
  for (const bad of [0, -1, '0.9', 101])
    assert.throws(
      () => validateModels({ cloud: { provider: 'anthropic', enabled: false, eurPerUsd: bad } }),
      /eurPerUsd/,
    );
  assert.doesNotThrow(
    () => validateModels({ cloud: { provider: 'anthropic', enabled: true } }),
    'an existing config without a limit still loads; its cloud calls are refused',
  );
});
test('the models report shows the spend as an estimate, the rate, and an alert at 80 percent', () => {
  assert.match(cloudBudgetLine(cloud, { USD: 1 }), /about €0\.90 of €5 .*estimate.*0\.9/);
  assert.doesNotMatch(cloudBudgetLine(cloud, { USD: 1 }), /80%/);
  assert.match(cloudBudgetLine(cloud, { EUR: 4 }), /80%/);
  assert.match(cloudBudgetLine({ ...cloud, monthlyLimitEur: undefined }, {}), /no monthly limit/);
  assert.match(cloudBudgetLine(cloud, null), /cannot be estimated/);
});
