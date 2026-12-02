import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describe, forRole, validateModels } from '../src/model.ts';

/**
 * F-154-T01: each role (Misato, Consultant) takes its own route and model. A cloud model is one of the three current
 * Claude models; a local model is any local name. Casper stays local always: it sees the action's arguments, which may
 * be private. Old configs (consultant {model}, one models.cloud.model) keep loading and behaving as before.
 */
const CLOUD_NAMES = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'];
const local = { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:12b' };
const cloud = { provider: 'anthropic' as const, enabled: true };

test('F-154-T01: the consultant accepts a cloud route with its own cloud model', () => {
  for (const model of CLOUD_NAMES) {
    const m = validateModels({ cloud, roles: { consultant: { route: 'cloud', model } } });
    assert.deepEqual(m.roles?.consultant, { route: 'cloud', model });
  }
  // A local consultant keeps any local model name.
  const m = validateModels({ local, roles: { consultant: { route: 'local', model: 'qwen3-coder:30b' } } });
  assert.deepEqual(m.roles?.consultant, { route: 'local', model: 'qwen3-coder:30b' });
});

test('F-154-T01: Misato and the consultant each pick among the three cloud models by name', () => {
  for (const model of CLOUD_NAMES) {
    const m = validateModels({ cloud, roles: { misato: { route: 'cloud', model } } });
    assert.equal(m.roles?.misato?.model, model);
  }
  const m = validateModels({
    cloud,
    roles: {
      misato: { route: 'cloud', model: 'claude-sonnet-5-5' },
      consultant: { route: 'cloud', model: 'claude-haiku-5-5' },
    },
  });
  assert.equal(forRole(m, 'misato').cloud?.model, 'claude-sonnet-5-5');
  assert.equal(forRole(m, 'consultant').cloud?.model, 'claude-haiku-5-5');
});

test('F-154-T01: an unknown cloud model is refused for a cloud role', () => {
  for (const model of ['claude-opus-4-6', 'gemma4:12b', 'claude-sonnet-5']) {
    assert.throws(
      () => validateModels({ cloud, roles: { misato: { route: 'cloud', model } } }),
      /claude-haiku-5-5.*claude-sonnet-5-5.*claude-opus-5-5|cloud model/,
      model,
    );
    assert.throws(
      () => validateModels({ cloud, roles: { consultant: { route: 'cloud', model } } }),
      /claude-haiku-5-5.*claude-sonnet-5-5.*claude-opus-5-5|cloud model/,
      model,
    );
  }
  // A local role keeps any local name: the cloud list does not restrict it.
  assert.doesNotThrow(() => validateModels({ local, roles: { misato: { route: 'local', model: 'gemma4:26b' } } }));
});

test('F-154-T01: Casper refuses a cloud route with an error naming the rule', () => {
  assert.throws(
    () => validateModels({ cloud, roles: { casper: { route: 'cloud', model: 'claude-haiku-5-5' } } }),
    /Casper.*local.*arguments|arguments.*private/,
  );
  assert.throws(() => validateModels({ roles: { casper: { route: 'local' } } }), /Casper/);
  // Casper keeps its local model choice.
  const m = validateModels({ local, roles: { casper: { model: 'gemma4:e2b-it-q4_K_M' } } });
  assert.deepEqual(m.roles?.casper, { model: 'gemma4:e2b-it-q4_K_M' });
});

test('F-155-T03: Misato accepts an optional boolean fallback flag; absent means off, and anything else is refused', () => {
  const on = validateModels({ local, roles: { misato: { route: 'local', model: 'gemma4:12b', fallback: true } } });
  assert.deepEqual(on.roles?.misato, { route: 'local', model: 'gemma4:12b', fallback: true });
  const off = validateModels({ local, roles: { misato: { route: 'local', fallback: false } } });
  assert.deepEqual(off.roles?.misato, { route: 'local', fallback: false });
  // Absent means off: the old config shape keeps loading unchanged.
  const absent = validateModels({ local, roles: { misato: { route: 'local', model: 'gemma4:12b' } } });
  assert.equal(absent.roles?.misato?.fallback, undefined);
  for (const bad of ['yes', 1, 0, 'true', {}])
    assert.throws(
      () => validateModels({ local, roles: { misato: { route: 'local', fallback: bad } } }),
      /models\.roles\.misato/,
      String(bad),
    );
  // Any other unknown key on Misato stays refused.
  assert.throws(() => validateModels({ local, roles: { misato: { route: 'local', fallbacks: true } } }), /misato/i);
  // Casper never gets the flag: it stays local always.
  assert.throws(() => validateModels({ local, roles: { casper: { model: 'gemma4:12b', fallback: true } } }), /casper/i);
});

test('F-154-T01: old configs load and behave as before (consultant without a route stays local)', () => {
  const old = validateModels({
    local,
    cloud: { ...cloud, model: 'claude-opus-5-5' },
    roles: { misato: { route: 'cloud' }, consultant: { model: 'gemma4:12b' } },
  });
  assert.deepEqual(old.roles?.consultant, { route: 'local', model: 'gemma4:12b' });
  assert.equal(forRole(old, 'consultant').local?.model, 'gemma4:12b');
  assert.equal(forRole(old, 'misato').cloud?.model, 'claude-opus-5-5');
  assert.equal(describe(old, true).roles.consultant, 'local (gemma4:12b)');
  assert.equal(describe(old, true).roles.misato, 'cloud (claude-opus-5-5)');
});

test('F-154-T01: the models report names each role route and model, and the Casper rule', () => {
  const m = validateModels({
    local,
    cloud,
    roles: { consultant: { route: 'cloud', model: 'claude-haiku-5-5' } },
  });
  assert.equal(describe(m, true).roles.consultant, 'cloud (claude-haiku-5-5)');
  assert.match(describe(m, true).roles.casper, /local/);
  assert.match(describe({}, false).roles.casper, /owner decides/);
});
