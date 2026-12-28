import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cloudBudgetLine, cloudBudgetRefusal, monthStart } from '../src/cloud-budget.ts';
import { validateModels, type CloudRoute } from '../src/model.ts';
import { planModels } from '../src/model-setup.ts';
import { parsePrices, readPrices, UsageStore, type UsageObservation } from '../src/model-usage.ts';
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
  // F-216-T18 review: a sent cloud call that was stopped/timed out is recorded as an estimate and counts toward spend.
  call('2026-12-01T13:00:00.000Z', {
    outcome: 'error',
    returnedModel: null,
    inputTokens: 500_000,
    outputTokens: 4096,
    estimated: true,
  });
  const afterEstimate = usage.cloudSpend('2026-12-01T00:00:00.000Z');
  assert.ok(afterEstimate && Math.abs((afterEstimate.USD ?? 0) - (2 + 1 + (4096 * 10) / 1_000_000)) < 1e-12);
  call('2026-12-02T10:00:00.000Z', { returnedModel: 'unpriced' });
  assert.equal(
    usage.cloudSpend('2026-12-01T00:00:00.000Z'),
    null,
    'a finished cloud call without a cost makes the spend unknown',
  );
  // An estimated cloud call without a matching price snapshot also makes spend unknown (fails closed).
  const db2 = new DatabaseSync(':memory:');
  const usage2 = new UsageStore(db2);
  const unpricedId = usage2.begin('model.complete');
  db2.prepare('UPDATE model_usage SET started=? WHERE id=?').run('2026-12-01T14:00:00.000Z', unpricedId);
  usage2.finish(
    unpricedId,
    {
      route: 'cloud',
      requestedModel: 'unpriced-model',
      returnedModel: null,
      inputTokens: 100,
      outputTokens: 4096,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      durationMs: 50,
      outcome: 'error',
      estimated: true,
    },
    prices,
  );
  assert.equal(usage2.cloudSpend('2026-12-01T00:00:00.000Z'), null);
});
test('the limit, the rate and turning the cloud on: limit unset is refused at enable time; invalid values refused', () => {
  assert.throws(() => planModels({}, { cloud: { enabled: true } }), /monthly limit/);
  const on = planModels({}, { cloud: { enabled: true, monthlyLimitEur: 5, eurPerUsd: 0.9 } });
  assert.deepEqual(on.cloud, {
    provider: 'anthropic',
    model: 'claude-opus-5-6', // F-259-T02 (owner, 2026-12-22): the default Opus is 5.6
    enabled: true,
    monthlyLimitEur: 5,
    eurPerUsd: 0.9,
  });
  // F-259-T04: without the owner's price snapshot for the new default, a call is refused by name, never guessed.
  assert.match(cloudBudgetRefusal(on.cloud!, {}, []) ?? '', /no price snapshot in euros for claude-opus-5-6/);
  const priced = { ...prices[0]!, route: 'cloud' as const, model: 'claude-opus-5-6', currency: 'USD' };
  assert.equal(cloudBudgetRefusal(on.cloud!, {}, [priced]), undefined);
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
test('B-532-T01: an answer from an unpriced fallback model names the missing price, and adding it prices the month again', () => {
  const db = new DatabaseSync(':memory:');
  const usage = new UsageStore(db);
  const since = '2026-12-01T00:00:00.000Z';
  const id = usage.begin('model.complete');
  db.prepare('UPDATE model_usage SET started=? WHERE id=?').run('2026-12-03T10:00:00.000Z', id);
  usage.finish(
    id,
    {
      route: 'cloud',
      requestedModel: 'cloud-model',
      returnedModel: 'fallback-model',
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      durationMs: 1,
      outcome: 'success',
    },
    prices,
  );
  assert.equal(usage.cloudSpend(since, prices), null, 'still no price: the spend is never guessed');
  assert.deepEqual(usage.unpricedCloudModels(since, prices), ['fallback-model']);
  assert.match(cloudBudgetLine(cloud, null, ['fallback-model']), /no price for fallback-model in model-prices\.json/);
  const added = parsePrices([...prices, { ...prices[0]!, model: 'fallback-model', input: 3 }]);
  assert.deepEqual(usage.cloudSpend(since, added), { USD: 3 }, "the month's call is priced again");
  assert.deepEqual(usage.unpricedCloudModels(since, added), []);
  const home = mkdtempSync(join(tmpdir(), 'nerv-prices-'));
  try {
    assert.deepEqual(readPrices(home), [], 'no file, no price');
    writeFileSync(join(home, 'model-prices.json'), JSON.stringify(added));
    assert.deepEqual(readPrices(home), added);
    writeFileSync(join(home, 'model-prices.json'), '{');
    assert.deepEqual(readPrices(home), [], 'an unreadable file prices nothing');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
test('across runtime, usage records and the brain: a cloud call is refused before any request when no limit is set or the month is spent', async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { Runtime } = await import('../src/runtime.ts');
  const home = mkdtempSync(join(tmpdir(), 'nerv-budget-'));
  const config = (extra: object) =>
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ models: { cloud: { provider: 'anthropic', enabled: true, model: 'cloud-model', ...extra } } }),
    );
  config({});
  writeFileSync(join(home, 'anthropic-key'), 'sk-ant-' + 'x'.repeat(40) + '\n', { mode: 0o600 });
  writeFileSync(join(home, 'model-prices.json'), JSON.stringify(prices));
  const database = join(home, 'nerv.sqlite');
  const runtime = new Runtime(database, undefined, home);
  try {
    await runtime.ready();
    const ask = () => runtime.ask({ prompt: 'invented question', privacy: 'any', route: 'cloud' });
    await assert.rejects(ask(), /no monthly limit/);
    // Spend already at the limit this month: 1M input tokens at $2 = $2, at 2.5 € per $ = 5 €.
    const db = new DatabaseSync(database);
    const usage = new UsageStore(db);
    usage.finish(
      usage.begin('model.complete'),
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
      },
      prices,
    );
    db.close();
    config({ monthlyLimitEur: 5, eurPerUsd: 2.5 });
    await runtime.reloadModels();
    await assert.rejects(ask(), /reached the monthly limit of €5/);
    const refused = (await runtime.modelUsage()).items[0]!;
    assert.equal(refused.state, 'not-called', 'the refused call never reached the provider');
  } finally {
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});
