import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoleSet, modelsReport, planModels, type Detected } from '../src/model-setup.ts';
import { buildModelCatalogue } from '../src/model-catalogue.ts';
import { parsePrices } from '../src/model-usage.ts';
import { effortFor, validateModels } from '../src/model.ts';
import { runnerModels } from '../src/queue-runs.ts';

/**
 * F-154-T03: `nerv models set <role> local MODEL | cloud haiku|sonnet|opus` and the picker list the same choices;
 * the report shows route and model per role. Neutral invented data; no real model or cloud call.
 */
const ollama: Detected = { reachable: true, url: 'http://127.0.0.1:11434', models: [] };

test('F-154-T03: a role takes local MODEL or cloud haiku|sonnet|opus; short names map to the current Claude models', () => {
  assert.deepEqual(parseRoleSet('misato', ['local', 'gemma4:12b']), {
    misato: { route: 'local', model: 'gemma4:12b' },
  });
  assert.deepEqual(parseRoleSet('misato', ['cloud', 'haiku']), {
    misato: { route: 'cloud', model: 'claude-haiku-5-5' },
  });
  assert.deepEqual(parseRoleSet('misato', ['cloud', 'sonnet']), {
    misato: { route: 'cloud', model: 'claude-sonnet-5-5' },
  });
  assert.deepEqual(parseRoleSet('misato', ['cloud', 'opus']), { misato: { route: 'cloud', model: 'claude-opus-5-6' } });
  assert.deepEqual(parseRoleSet('misato', ['cloud', 'claude-haiku-5-5']), {
    misato: { route: 'cloud', model: 'claude-haiku-5-5' },
  });
  assert.deepEqual(parseRoleSet('misato', ['cloud']), { misato: { route: 'cloud' } });
  // Old wording still works: a bare model name is local.
  assert.deepEqual(parseRoleSet('misato', ['gemma4:12b']), { misato: { route: 'local', model: 'gemma4:12b' } });
  assert.deepEqual(parseRoleSet('consultant', ['local', 'gemma4:12b']), {
    consultant: { route: 'local', model: 'gemma4:12b' },
  });
  assert.deepEqual(parseRoleSet('consultant', ['cloud', 'sonnet']), {
    consultant: { route: 'cloud', model: 'claude-sonnet-5-5' },
  });
  assert.deepEqual(parseRoleSet('consultant', ['gemma4:12b']), { consultant: { route: 'local', model: 'gemma4:12b' } });
  assert.deepEqual(parseRoleSet('consultant', ['off']), { consultant: null });
  assert.deepEqual(parseRoleSet('casper', ['gemma4:12b']), { casper: { model: 'gemma4:12b' } });
  assert.deepEqual(parseRoleSet('casper', ['local', 'gemma4:12b']), { casper: { model: 'gemma4:12b' } });
});

test('F-154-T03: bad choices are refused with the rule named; Casper never takes a cloud route', () => {
  assert.throws(() => parseRoleSet('casper', ['cloud', 'haiku']), /Casper/);
  assert.throws(() => parseRoleSet('consultant', ['cloud']), /model/);
  assert.throws(() => parseRoleSet('misato', ['local']), /model/);
  assert.throws(() => parseRoleSet('misato', []), /Usage/);
  assert.throws(() => parseRoleSet('misato', ['cloud', 'haiku', 'extra']), /Usage/);
  assert.throws(() => parseRoleSet('consultant', ['off', 'extra']), /Usage/);
  // An unknown cloud model passes parsing and is refused by validation, naming the three choices.
  const change = parseRoleSet('misato', ['cloud', 'claude-opus-4-6']);
  assert.throws(
    () => planModels({ cloud: { provider: 'anthropic', model: 'claude-opus-5-5', enabled: true } }, change),
    /claude-haiku-5-5.*claude-sonnet-5-5.*claude-opus-5-5/,
  );
});

test('F-154-T03: the report shows route and model per role, including a cloud consultant', () => {
  const models = validateModels({
    local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:12b' },
    cloud: { provider: 'anthropic', model: 'claude-opus-5-5', enabled: true },
    roles: {
      misato: { route: 'cloud', model: 'claude-sonnet-5-5' },
      consultant: { route: 'cloud', model: 'claude-haiku-5-5' },
    },
  });
  const report = modelsReport(models, true, ollama);
  assert.match(report, /Misato \(planner\): cloud · claude-sonnet-5-5/);
  assert.match(report, /Consultant \(advice before Misato plans\): cloud · claude-haiku-5-5/);
  const local = modelsReport(
    validateModels({
      local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:12b' },
      roles: { consultant: { model: 'gemma4:12b' } },
    }),
    false,
    ollama,
  );
  assert.match(local, /Consultant \(advice before Misato plans\): local · gemma4:12b/);
});

test('F-154-T03 join: the catalogue lists the cloud models with their price snapshots for the picker', async () => {
  const prices = parsePrices([
    {
      model: 'claude-haiku-5-5',
      route: 'cloud',
      currency: 'USD',
      input: 0.1,
      output: 0.5,
      cacheRead: 0.01,
      cacheWrite: 0.125,
      asOf: '2026-11-27',
      source: 'https://example.com/prices',
    },
    {
      model: 'claude-sonnet-5-5',
      route: 'cloud',
      currency: 'USD',
      input: 2,
      output: 10,
      cacheRead: 0.2,
      cacheWrite: 2.5,
      asOf: '2026-11-27',
      source: 'https://example.com/prices',
    },
    {
      model: 'claude-opus-5-5',
      route: 'cloud',
      currency: 'USD',
      input: 4,
      output: 20,
      cacheRead: 0.4,
      cacheWrite: 5,
      asOf: '2026-11-27',
      source: 'https://example.com/prices',
    },
  ]);
  const fetchFn = (async (url: string | URL | Request) => {
    if (String(url).endsWith('/api/tags'))
      return new Response(JSON.stringify({ models: [{ name: 'gemma4:12b' }] }), {
        headers: { 'content-type': 'application/json' },
      });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const cat = await buildModelCatalogue(
    {
      local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:12b' },
      cloud: { provider: 'anthropic', model: 'claude-opus-5-5', enabled: true },
    },
    true,
    { fetch: fetchFn, prices, ledgerPath: '/nonexistent-ledger.json' },
  );
  const cloudModels = cat.models.filter((m) => m.route === 'cloud');
  // F-259-T01: the requirement changed on purpose: Opus 5.6 joined the cloud models.
  assert.deepEqual(cloudModels.map((m) => m.name).sort(), [
    'claude-haiku-5-5',
    'claude-opus-5-5',
    'claude-opus-5-6',
    'claude-sonnet-5-5',
  ]);
  const haiku = cloudModels.find((m) => m.name === 'claude-haiku-5-5')!;
  assert.deepEqual(haiku.price, { input: 0.1, output: 0.5, currency: 'USD' });
  const localModel = cat.models.find((m) => m.route === 'local')!;
  assert.equal(localModel.price, undefined, 'a local model has no price snapshot');
});

test('F-259: claude-opus-5-6 is offered next to claude-opus-5-5 and is the default Opus (owner decision F-259-T02)', async () => {
  const cloud = { provider: 'anthropic' as const, model: 'claude-opus-5-5', enabled: true };
  // A role takes either Opus by its full name; the short name opus means Opus 5.6.
  const change = parseRoleSet('misato', ['cloud', 'claude-opus-5-6']);
  assert.deepEqual(change, { misato: { route: 'cloud', model: 'claude-opus-5-6' } });
  assert.equal(planModels({ cloud }, change).roles?.misato?.model, 'claude-opus-5-6');
  assert.equal(
    planModels({ cloud }, parseRoleSet('misato', ['cloud', 'opus'])).roles?.misato?.model,
    'claude-opus-5-6',
  );
  assert.equal(
    planModels({ cloud }, parseRoleSet('misato', ['cloud', 'claude-opus-5-5'])).roles?.misato?.model,
    'claude-opus-5-5',
  );
  // With no model named, every cloud default is Opus 5.6; a config that names Opus 5.5 keeps it.
  assert.equal(validateModels({ cloud: { provider: 'anthropic', enabled: false } }).cloud?.model, 'claude-opus-5-6');
  assert.equal(planModels({}, { cloud: { enabled: false } }).cloud?.model, 'claude-opus-5-6');
  assert.match(modelsReport({}, false, { reachable: false, url: '', models: [] }), /Cloud route .*claude-opus-5-6/);
  assert.equal(validateModels({ cloud }).cloud?.model, 'claude-opus-5-5');
  assert.equal(planModels({ cloud }, { cloud: { enabled: true, monthlyLimitEur: 5 } }).cloud?.model, 'claude-opus-5-5');
  // Its documented default effort is medium, like Opus 5.5's.
  assert.equal(effortFor('claude-opus-5-6'), 'medium');
  // The claude queue runner lists both Opus models.
  assert.ok(runnerModels('claude').includes('claude-opus-5-5'));
  assert.ok(runnerModels('claude').includes('claude-opus-5-6'));
  // The picker lists both, with no price until the owner adds a snapshot.
  const cat = await buildModelCatalogue({ cloud }, true, {
    fetch: (async () => new Response('{}', { status: 404 })) as typeof fetch,
    prices: [],
    ledgerPath: '/nonexistent-ledger.json',
  });
  const names = cat.models.filter((m) => m.route === 'cloud').map((m) => m.name);
  assert.ok(names.includes('claude-opus-5-5') && names.includes('claude-opus-5-6'), names.join(', '));
  assert.equal(cat.models.find((m) => m.name === 'claude-opus-5-6')?.price, undefined);
  assert.equal(cat.cloud.model, 'claude-opus-5-5');
  const fresh = await buildModelCatalogue({}, false, {
    fetch: (async () => new Response('{}', { status: 404 })) as typeof fetch,
    prices: [],
    ledgerPath: '/nonexistent-ledger.json',
  });
  assert.equal(fresh.cloud.model, 'claude-opus-5-6');
});
