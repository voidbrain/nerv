import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cloudAllows,
  cloudCategoriesReport,
  cloudRefusal,
  cloudStepInput,
  CLOUD_CATEGORIES,
} from '../src/cloud-privacy.ts';
import { casperAsk } from '../src/casper.ts';
import { misatoAsk, type StepInput } from '../src/misato.ts';
import { selectRoute, validateModels, type CloudRoute } from '../src/model.ts';
import { planModels } from '../src/model-setup.ts';
// F-156-T02: what may go to the cloud route, by category, with the owner's allow or deny. Invented data only.
const base: CloudRoute = { provider: 'anthropic', model: 'cloud-model', enabled: true, monthlyLimitEur: 5 };
const input: StepInput = {
  request: 'what is on my calendar?',
  history: [],
  tools: [],
  now: '2030-01-01T10:00:00.000Z',
  timeZone: 'Europe/Rome',
  context: [{ request: 'earlier invented question', reply: 'earlier invented answer' }],
  memory: [
    { id: 'f1', text: 'invented fact', shareable: true, tainted: false },
    { id: 's1', text: 'invented summary', shareable: true, tainted: false, kind: 'summary', when: '2030-01-01' },
  ],
};
test('the categories default to deny, except the owner question', () => {
  // F-216-T18 adds the `code` category, denied by default.
  assert.deepEqual(
    [...CLOUD_CATEGORIES],
    [
      'question',
      'conversation',
      'tool-results',
      'tool-results-tainted',
      'memory-facts',
      'memory-summaries',
      'grover',
      'reminders',
      'code',
    ],
  );
  assert.deepEqual(
    CLOUD_CATEGORIES.filter((c) => cloudAllows(base, c)),
    ['question'],
  );
  assert.equal(cloudAllows(undefined, 'memory-facts'), false);
  assert.equal(cloudAllows(undefined, 'code'), false);
  assert.equal(cloudAllows(base, 'code'), false);
  assert.equal(cloudAllows({ ...base, categories: { question: 'deny' } }, 'question'), false);
});
test('a denied category is removed from the cloud request; an allowed one is kept', () => {
  const denied = misatoAsk(cloudStepInput(input, base), 'cloud');
  assert.equal(denied.route, 'cloud');
  for (const text of ['invented fact', 'invented summary', 'earlier invented'])
    assert.doesNotMatch(denied.prompt, new RegExp(text));
  assert.match(denied.prompt, /what is on my calendar/);
  const allowed = misatoAsk(
    cloudStepInput(input, {
      ...base,
      categories: { conversation: 'allow', 'memory-facts': 'allow', 'memory-summaries': 'allow' },
    }),
    'cloud',
  );
  for (const text of ['invented fact', 'invented summary', 'earlier invented answer'])
    assert.match(allowed.prompt, new RegExp(text));
});
test('a tool result in a denied category refuses the call, since the plan needs it; tainted needs its own allow', () => {
  const withResult = (tool: string, tainted = false): StepInput => ({
    ...input,
    history: [
      { tool, args: {}, outcome: 'grant', result: { text: 'invented result' }, ...(tainted ? { tainted } : {}) },
    ],
  });
  assert.throws(() => cloudStepInput(withResult('notes.read'), base), /tool results/);
  const tools = { ...base, categories: { 'tool-results': 'allow' as const } };
  assert.match(misatoAsk(cloudStepInput(withResult('notes.read'), tools), 'cloud').prompt, /invented result/);
  assert.throws(() => cloudStepInput(withResult('notes.read', true), tools), /tainted/);
  assert.throws(() => cloudStepInput(withResult('grover.readings'), tools), /Grover/);
  const tainted = { ...base, categories: { 'tool-results-tainted': 'allow' as const } };
  assert.doesNotThrow(() => cloudStepInput(withResult('notes.read', true), tainted));
  const taintedFact = { ...input, memory: [{ id: 't1', text: 'tainted fact', shareable: true, tainted: true }] };
  assert.doesNotMatch(
    misatoAsk(cloudStepInput(taintedFact, { ...base, categories: { 'memory-facts': 'allow' } }), 'cloud').prompt,
    /tainted fact/,
    'a tainted fact needs the tainted category too',
  );
  assert.throws(() => cloudStepInput(input, { ...base, categories: { question: 'deny' } }), /question/);
});
test('Casper and the arguments it inspects never go to the cloud, whatever the setting', () => {
  const ask = casperAsk({
    request: 'invented',
    tool: 'notes.write',
    args: { text: 'invented private' },
    effect: 'write-local',
  });
  assert.equal(ask.privacy, 'local-only');
  assert.equal(ask.route, 'local');
  const all = Object.fromEntries(CLOUD_CATEGORIES.map((c) => [c, 'allow']));
  assert.throws(() => selectRoute(ask, { cloud: { ...base, categories: all as CloudRoute['categories'] } }, true));
});
test('allow and deny are saved per category; an unknown category or value is refused', () => {
  const on = planModels({ cloud: base }, { cloud: { enabled: true, categories: { grover: 'allow' } } });
  assert.deepEqual(on.cloud?.categories, { grover: 'allow' });
  const both = planModels(on, { cloud: { enabled: true, categories: { conversation: 'allow' } } });
  assert.deepEqual(both.cloud?.categories, { grover: 'allow', conversation: 'allow' }, 'a change keeps the others');
  assert.throws(
    () => validateModels({ cloud: { provider: 'anthropic', enabled: true, categories: { passwords: 'allow' } } }),
    /categories/,
  );
  assert.throws(
    () => validateModels({ cloud: { provider: 'anthropic', enabled: true, categories: { grover: 'yes' } } }),
    /categories/,
  );
  assert.match(cloudCategoriesReport(both.cloud), /grover: allow/);
  assert.match(cloudCategoriesReport(both.cloud), /memory-facts: deny/);
});
test('across config, filter and the brain: Misato and the digest on the cloud route are refused before any request', async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ProcessClient } = await import('../src/process-client.ts');
  const home = mkdtempSync(join(tmpdir(), 'nerv-privacy-'));
  const config = (categories: object) =>
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          cloud: { provider: 'anthropic', enabled: true, model: 'cloud-model', categories },
          roles: { misato: { route: 'cloud' } },
        },
      }),
    );
  config({});
  writeFileSync(join(home, 'anthropic-key'), 'sk-ant-' + 'x'.repeat(40) + '\n', { mode: 0o600 });
  const brain = new ProcessClient(new URL('../src/brain-process.ts', import.meta.url), [home], 'brain', 10000);
  const step = (history: unknown[]) =>
    brain.call('misato.step', { request: 'invented question', history, cloudSpend: {} }) as Promise<{
      value: { error?: string };
    }>;
  const result = [{ tool: 'notes.read', args: {}, outcome: 'grant', result: { text: 'invented' } }];
  try {
    assert.match((await step(result)).value.error!, /tool results may not be sent to the cloud/);
    const digest = (await brain.call('instrumentality.digest', { exchanges: [], cloudSpend: {} })) as {
      value: { error?: string };
    };
    assert.match(digest.value.error!, /conversations may not be sent/);
    config({ 'tool-results': 'allow' });
    await brain.call('models.reload');
    // Allowed now, so the next check is the budget: still refused before any request, as no limit is set.
    assert.match((await step(result)).value.error!, /no monthly limit/);
  } finally {
    await brain.close();
    rmSync(home, { recursive: true, force: true });
  }
});

// F-156-T05 (owner 2026-12-02, option 2): reminders are their own category, and an action's arguments follow the
// category of the action, as its result does. Invented data only.
test('a reminder action and its arguments follow the reminders category; other actions follow theirs', () => {
  const remind = {
    ...input,
    history: [{ tool: 'reminders.add', args: { title: 'invented visit friday 14:00' }, outcome: 'approval' as const }],
  };
  assert.throws(() => cloudStepInput(remind, base), /reminders may not be sent to the cloud/);
  assert.doesNotThrow(() => cloudStepInput(remind, { ...base, categories: { reminders: 'allow' } }));
  // Allowing tool results does not let a reminder's text through: the reminders category decides.
  assert.throws(() => cloudStepInput(remind, { ...base, categories: { 'tool-results': 'allow' } }), /reminders/);
  const grover = {
    ...input,
    history: [{ tool: 'grover.set_dose', args: { pot: 'invented-pot' }, outcome: 'approval' as const }],
  };
  assert.throws(() => cloudStepInput(grover, { ...base, categories: { 'tool-results': 'allow' } }), /Grover data/);
  const other = {
    ...input,
    history: [{ tool: 'notes.add', args: { text: 'invented note' }, outcome: 'approval' as const }],
  };
  assert.throws(() => cloudStepInput(other, base), /tool results may not be sent/);
  assert.doesNotThrow(() => cloudStepInput(other, { ...base, categories: { 'tool-results': 'allow' } }));
});

// F-216-T18: code is its own cloud privacy category, denied unless the owner allows it. Invented data only.
test('code is denied by default and even when every other kind is allowed; report names changes, goal and hidden secrets', () => {
  const withoutCode = Object.fromEntries(CLOUD_CATEGORIES.filter((c) => c !== 'code').map((c) => [c, 'allow']));
  const cloudWithoutCode: CloudRoute = { ...base, categories: withoutCode as CloudRoute['categories'] };
  assert.equal(cloudAllows(cloudWithoutCode, 'code'), false);
  assert.match(cloudRefusal(cloudWithoutCode, 'code') ?? '', /code may not be sent to the cloud/);
  assert.equal(cloudRefusal({ ...base, categories: { code: 'allow' } }, 'code'), undefined);
  const report = cloudCategoriesReport(base);
  assert.match(report, /code: deny \(a job's changes and its step's goal go to the cloud provider, secrets hidden\)/);
  const saved = planModels({ cloud: base }, { cloud: { enabled: true, categories: { code: 'allow' } } });
  assert.equal(saved.cloud?.categories?.code, 'allow');
  assert.match(cloudCategoriesReport(saved.cloud), /code: allow \(/);
  const deniedAgain = planModels(saved, { cloud: { enabled: true, categories: { code: 'deny' } } });
  assert.equal(deniedAgain.cloud?.categories?.code, 'deny');
});

test('across config and the brain: model.complete with category code is refused before any request unless allowed', async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ProcessClient } = await import('../src/process-client.ts');
  const home = mkdtempSync(join(tmpdir(), 'nerv-privacy-code-'));
  const config = (categories: object) =>
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: { cloud: { provider: 'anthropic', enabled: true, model: 'cloud-model', categories } },
      }),
    );
  const withoutCode = Object.fromEntries(CLOUD_CATEGORIES.filter((c) => c !== 'code').map((c) => [c, 'allow']));
  config(withoutCode);
  writeFileSync(join(home, 'anthropic-key'), 'sk-ant-' + 'x'.repeat(40) + '\n', { mode: 0o600 });
  const brain = new ProcessClient(new URL('../src/brain-process.ts', import.meta.url), [home], 'brain', 10000);
  const askCode = () =>
    brain.call('model.complete', {
      prompt: 'invented diff',
      privacy: 'any',
      route: 'cloud',
      category: 'code',
      cloudSpend: {},
    }) as Promise<{ failure?: string }>;
  try {
    assert.match((await askCode()).failure!, /code may not be sent to the cloud/);
    config({ code: 'allow' });
    await brain.call('models.reload');
    // Allowed now, so the budget check runs next: still refused before any network request as no limit is set.
    assert.match((await askCode()).failure!, /no monthly limit/);
    // F-216-T18 review: model.complete without a category still defaults to question (allowed by default, denied if question is denied).
    const askDefault = () =>
      brain.call('model.complete', {
        prompt: 'invented question',
        privacy: 'any',
        route: 'cloud',
        cloudSpend: {},
      }) as Promise<{ failure?: string }>;
    assert.match((await askDefault()).failure!, /no monthly limit/);
    config({ question: 'deny', code: 'allow' });
    await brain.call('models.reload');
    assert.match((await askDefault()).failure!, /the owner's question may not be sent to the cloud/);
  } finally {
    await brain.close();
    rmSync(home, { recursive: true, force: true });
  }
});
