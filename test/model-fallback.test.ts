import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOCAL_FAILURES, misatoCloudFallback, type LocalFailure } from '../src/model-fallback.ts';
import { complete, forRole, validateModels } from '../src/model.ts';
import { cloudStepInput } from '../src/cloud-privacy.ts';
import { cloudBudgetRefusal } from '../src/cloud-budget.ts';
import { misatoAsk, parsePlan, type Step } from '../src/misato.ts';
import type { Price } from '../src/model-usage.ts';
import { ProcessClient } from '../src/process-client.ts';
import { RuntimePlanning } from '../src/runtime-planning.ts';

/**
 * F-155-T03: the measurable local-failure rule and Misato's optional, off-by-default fallback to cloud.
 * A local answer fails only when one of the four kinds is measured (an invalid plan after one repair retry, a
 * tool call rejected by its schema, a timed-out call, a failed pack-defined check); never a judgement of quality.
 * The fallback uses the owner's cloud model, only when the data category is allowed and the monthly limit has
 * room; a local-only input never leaves the machine; Casper is never involved. Neutral invented data; fake HTTP
 * servers only, never a real model or cloud call.
 */

const openGates = {
  enabled: true,
  cloudModel: 'claude-opus-5-5',
  categoryAllowed: true,
  budgetRoom: true,
  localOnly: false,
};

test('F-155-T03 rule table: each measurable failure kind, and only those, falls back when every gate is open', () => {
  assert.deepEqual([...LOCAL_FAILURES].sort(), [
    'invalid-after-repair',
    'pack-check-failed',
    'schema-rejected',
    'timeout',
  ]);
  for (const failure of LOCAL_FAILURES) {
    const decision = misatoCloudFallback({ ...openGates, failure });
    assert.deepEqual(decision, { fallback: true, model: 'claude-opus-5-5' }, String(failure));
  }
});

test('F-155-T03 refusal: off by default — Misato falls back only when the owner turned it on', () => {
  for (const failure of LOCAL_FAILURES as readonly LocalFailure[]) {
    const d = misatoCloudFallback({ ...openGates, failure, enabled: false });
    assert.equal(d.fallback, false);
    if (!d.fallback) assert.match(d.reason, /off by default/i);
  }
});

test('F-155-T03 refusal: no measurable failure — a judgement of quality is never a fallback trigger', () => {
  const d = misatoCloudFallback({ ...openGates, failure: null });
  assert.equal(d.fallback, false);
  if (!d.fallback) {
    assert.match(d.reason, /nothing measurable/i);
    assert.match(d.reason, /quality/i);
  }
});

test('F-155-T03 refusal: local-only input never falls back, even with every other gate open', () => {
  const d = misatoCloudFallback({ ...openGates, failure: 'invalid-after-repair', localOnly: true });
  assert.equal(d.fallback, false);
  if (!d.fallback) assert.match(d.reason, /local-only/i);
});

test('F-155-T03 refusal: no owner cloud model set means nothing to fall back to', () => {
  for (const cloudModel of [undefined, ''])
    assert.match(
      (misatoCloudFallback({ ...openGates, failure: 'timeout', cloudModel }) as { reason: string }).reason,
      /no cloud model/i,
    );
});

test('F-155-T03 refusal: a denied data category and a full monthly limit each stop the fallback', () => {
  const denied = misatoCloudFallback({ ...openGates, failure: 'schema-rejected', categoryAllowed: false });
  assert.equal(denied.fallback, false);
  if (!denied.fallback) assert.match(denied.reason, /categor/i);
  const full = misatoCloudFallback({ ...openGates, failure: 'pack-check-failed', budgetRoom: false });
  assert.equal(full.fallback, false);
  if (!full.reason) throw new Error('unreachable');
  if (!full.fallback) assert.match(full.reason, /monthly limit/i);
});

test('F-155-T03 refusals are ordered: enabled, then a measured failure, then the local-only veto before the rest', () => {
  const everythingShut = {
    failure: 'timeout' as LocalFailure,
    cloudModel: undefined,
    categoryAllowed: false,
    budgetRoom: false,
    localOnly: true,
  };
  assert.match(
    (misatoCloudFallback({ ...everythingShut, enabled: false }) as { reason: string }).reason,
    /off by default/i,
  );
  assert.match(
    (misatoCloudFallback({ ...openGates, failure: null }) as { reason: string }).reason,
    /nothing measurable/i,
  );
  assert.match((misatoCloudFallback({ ...everythingShut, enabled: true }) as { reason: string }).reason, /local-only/i);
});

// ---------- the runtime wiring: the failure sites and the one re-ask per step ----------

function fallbackHome(opts: { fallback?: boolean; categories?: Record<string, 'allow' | 'deny'> }): string {
  const home = mkdtempSync(join(tmpdir(), 'nerv-misato-fallback-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      models: {
        local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:12b' },
        cloud: {
          provider: 'anthropic',
          enabled: true,
          model: 'claude-opus-5-5',
          monthlyLimitEur: 100,
          ...(opts.categories ? { categories: opts.categories } : {}),
        },
        roles: {
          misato: {
            route: 'local',
            model: 'gemma4:12b',
            ...(opts.fallback === undefined ? {} : { fallback: opts.fallback }),
          },
        },
      },
    }),
  );
  writeFileSync(
    join(home, 'model-prices.json'),
    JSON.stringify([
      {
        route: 'cloud',
        model: 'claude-opus-5-5',
        currency: 'EUR',
        input: 10,
        output: 30,
        cacheRead: 1,
        cacheWrite: 125,
        source: 'https://prices.example.test/claude',
        asOf: '2030-01-01',
      },
    ]),
  );
  return home;
}

function planningHost(
  home: string,
  responses: Record<string, unknown>[],
  spend: Record<string, number> | null = { EUR: 1 },
  gateThrows = false,
) {
  const calls: Record<string, unknown>[] = [];
  let turn = 0;
  const host = {
    home,
    reminderPage: async () => ({ items: [] }),
    baseNames: async () => [],
    pilots: () => [],
    externalTools: async () => ({ docs: [], byName: new Map(), suspended: [] }),
    getRemoteConsultant: () => undefined,
    proposePilot: async () => ({}),
    remoteOffers: async () => [],
    remotePilots: async () => [],
    revokedBases: async () => [],
    resolveOperator: async () => undefined,
    spear: async () => ({}),
    chatOnce: async () => ({ sortieId: 'S-FB', steps: [], waiting: [] }),
    modelCall: async (_method: string, params: Record<string, unknown>) => {
      calls.push(params);
      return responses[turn++] ?? { error: 'No more answers.' };
    },
    gate: async () => {
      if (gateThrows) throw new Error('the ledger refused the action shape');
      return { outcome: 'grant' as const, actionId: 'a-1', result: { ok: true } };
    },
    record: async (_sid: string, steps: Step[], step: Step) => {
      steps.push(step);
    },
    note: async () => {},
    nervous: {
      call: async (method: string) => (method === 'usage.cloudSpend' ? spend : method === 'memory.recall' ? [] : {}),
    },
    toolsProcess: () => ({ call: async () => ({}) }),
  };
  return {
    host: host as unknown as ConstructorParameters<typeof RuntimePlanning>[0],
    calls,
    fallbackCalls: () => calls.filter((c) => c.fallbackRoute === 'cloud').length,
  };
}

test('F-155-T03 runtime: a second consecutive invalid local plan re-asks this step on the cloud route exactly once', async () => {
  const home = fallbackHome({ fallback: true });
  try {
    const h = planningHost(home, [{ invalid: true }, { invalid: true }, { plan: { reply: 'From the cloud model.' } }]);
    const out = await new RuntimePlanning(h.host).loop('S-FB', 'Remind me to call Ada', [], [], { consult: false });
    assert.equal(out.reply, 'From the cloud model.');
    assert.equal(h.calls.length, 3);
    assert.ok(!('fallbackRoute' in h.calls[0]!), 'the first local try is plain');
    assert.ok(!('fallbackRoute' in h.calls[1]!), 'the repair retry is still local');
    assert.equal(h.calls[2].fallbackRoute, 'cloud', 'the re-ask after the failed repair goes to the cloud route');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-155-T03 runtime: one fallback attempt per step — a cloud answer that also fails ends as today', async () => {
  const home = fallbackHome({ fallback: true });
  try {
    const h = planningHost(home, [
      { invalid: true },
      { invalid: true },
      { invalid: true }, // the cloud re-ask fails too
      { invalid: true },
      { invalid: true },
      { invalid: true },
    ]);
    const out = await new RuntimePlanning(h.host).loop('S-FB', 'Remind me to call Ada', [], [], { consult: false });
    assert.match(out.error ?? '', /Step limit/i);
    assert.equal(h.calls.length, 6);
    assert.equal(h.fallbackCalls(), 1, 'never a second cloud re-ask for the same step chain');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-155-T03 runtime: a call that gave up (timed out, or the brain unavailable) is the timeout failure', async () => {
  for (const error of ['Local route (S²) timed out.', 'Brain unavailable.']) {
    const home = fallbackHome({ fallback: true });
    try {
      const h = planningHost(home, [{ error }, { plan: { reply: 'Cloud answered.' } }]);
      const out = await new RuntimePlanning(h.host).loop('S-FB', 'Remind me to call Ada', [], [], { consult: false });
      assert.equal(out.reply, 'Cloud answered.', error);
      assert.equal(h.calls.length, 2, error);
      assert.equal(h.calls[1].fallbackRoute, 'cloud', error);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
});

test('F-155-T03 runtime: a required tool call rejected by its schema is the schema-rejected failure', async () => {
  // The refused action is a reminders.add, so the owner must allow the reminders category for the cloud re-ask to carry it.
  const home = fallbackHome({ fallback: true, categories: { reminders: 'allow' } });
  try {
    const h = planningHost(
      home,
      [
        { plan: { action: { tool: 'reminders.add', args: { title: 'Buy milk', due: '2030-06-01T09:00:00Z' } } } },
        { plan: { reply: 'Cloud planned it instead.' } },
      ],
      { EUR: 1 },
      true, // the gate refuses every action shape, as a schema rejection
    );
    const out = await new RuntimePlanning(h.host).loop('S-FB', 'Buy milk tomorrow', [], [], { consult: false });
    assert.equal(out.reply, 'Cloud planned it instead.');
    assert.equal(h.calls.length, 2);
    assert.equal(h.calls[1].fallbackRoute, 'cloud');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-155-T03 runtime: a failed pack-defined check on the request type is the pack-check-failed failure', async () => {
  // Same as the schema case: the refused reminders.add args are reminders-category data the owner allows here.
  const home = fallbackHome({ fallback: true, categories: { reminders: 'allow' } });
  try {
    const h = planningHost(home, [
      { plan: { action: { tool: 'reminders.add', args: { title: 'Take a nap', due: '2030-06-01T09:00:00Z' } } } },
      { plan: { reply: 'Cloud gave a grounded title.' } },
    ]);
    const out = await new RuntimePlanning(h.host).loop('S-FB', 'Remind me to call Ada', [], [], { consult: false });
    assert.equal(out.reply, 'Cloud gave a grounded title.');
    assert.equal(h.calls.length, 2);
    assert.equal(h.calls[1].fallbackRoute, 'cloud');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-155-T03 runtime refusals: no cloud re-ask when fallback is off, the input is local-only, the category is denied or the limit has no room', async () => {
  const cases: {
    name: string;
    home: () => string;
    steps?: Step[];
    spend?: Record<string, number> | null;
  }[] = [
    { name: 'off by default', home: () => fallbackHome({ fallback: false }) },
    {
      name: 'local-only input',
      home: () => fallbackHome({ fallback: true }),
      steps: [{ tool: 'notes.read', args: {}, outcome: 'grant', result: { text: 'private' }, tainted: true }],
    },
    { name: 'category denied', home: () => fallbackHome({ fallback: true, categories: { question: 'deny' } }) },
    { name: 'monthly limit full', home: () => fallbackHome({ fallback: true }), spend: { EUR: 100 } },
  ];
  for (const c of cases) {
    const home = c.home();
    try {
      const h = planningHost(home, [{ invalid: true }, { invalid: true }], c.spend ?? { EUR: 1 });
      await new RuntimePlanning(h.host).loop('S-FB', 'Remind me to call Ada', c.steps ?? [], [], { consult: false });
      assert.equal(h.fallbackCalls(), 0, c.name);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
});

// ---------- the join across router, budget and privacy (fake HTTP only) ----------

const KEY = 'sk-test-' + 'k'.repeat(32);
const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};
async function fake(handler: (body: Record<string, unknown>, res: ServerResponse) => void) {
  const seen: Record<string, unknown>[] = [];
  const s = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        seen.push(body);
        handler(body, res);
      });
  });
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  return {
    url: `http://127.0.0.1:${(s.address() as { port: number }).port}`,
    seen,
    close: () =>
      new Promise<void>((d) => {
        s.closeAllConnections();
        s.close(() => d());
      }),
  };
}
const claudeReply = (model: string, text: string) => ({
  id: 'msg_test',
  type: 'message',
  role: 'assistant',
  model,
  content: [{ type: 'text', text }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 5 },
});
const prices: readonly Price[] = [
  {
    route: 'cloud',
    model: 'claude-opus-5-5',
    currency: 'EUR',
    input: 10,
    output: 30,
    cacheRead: 1,
    cacheWrite: 125,
    source: 'https://prices.example.test/claude',
    asOf: '2030-01-01',
  },
];
const fallbackModels = (ollamaUrl: string) =>
  validateModels({
    local: { baseUrl: ollamaUrl + '/v1', model: 'gemma4:12b' },
    cloud: { provider: 'anthropic', enabled: true, model: 'claude-opus-5-5', monthlyLimitEur: 100 },
    roles: { misato: { route: 'local', model: 'gemma4:12b', fallback: true } },
  });
const stepInput = {
  request: 'Remind me to call Ada',
  history: [],
  tools: [{ name: 'reminders.add', effect: 'write-local', args: '{"title","due"}', about: 'Adds a reminder.' }],
  now: '2030-01-01T08:00:00Z',
  timeZone: 'Europe/Rome',
};

test('F-155-T03 join: the fallback ask runs on the owner cloud model through the router, budget and privacy checks', async () => {
  const ollama = await fake((b, res) => json(res, 200, { model: String(b.model), choices: [] }));
  const anthropic = await fake((b, res) => json(res, 200, claudeReply(String(b.model), '{"reply":"Chiamerò Ada."}')));
  try {
    const models = fallbackModels(ollama.url);
    // budget: the month has room before the fallback call, and none once the limit is reached.
    assert.equal(cloudBudgetRefusal(models.cloud!, { EUR: 1 }, prices), undefined);
    assert.match(cloudBudgetRefusal(models.cloud!, { EUR: 100 }, prices) ?? '', /monthly limit/i);
    // privacy: the question category is allowed, so the filtered cloud input stands.
    const cloudIn = cloudStepInput(stepInput, models.cloud);
    // router: the cloud ask runs on the owner cloud model, not Misato's local one.
    const ask = misatoAsk(cloudIn, 'cloud');
    const reply = await complete(ask, forRole(models, 'misato'), KEY, { timeoutMs: 5000, cloudBaseUrl: anthropic.url });
    assert.equal(anthropic.seen.length, 1);
    assert.equal(anthropic.seen[0]!.model, 'claude-opus-5-5', 'the fallback uses the owner cloud model');
    assert.equal(ollama.seen.length, 0, 'the fallback ask never re-enters the local route');
    assert.equal(reply.route, 'cloud');
    assert.deepEqual(parsePlan(reply.text), { reply: 'Chiamerò Ada.' });
  } finally {
    await Promise.all([ollama.close(), anthropic.close()]);
  }
});

test('F-155-T03 join (brain): a fallback ask keeps the F-156 checks and never returns to the local route', async () => {
  const ollama = await fake((b, res) => json(res, 200, { model: String(b.model), choices: [] }));
  const home = fallbackHome({ fallback: true });
  writeFileSync(join(home, 'anthropic-key'), KEY);
  chmodSync(join(home, 'anthropic-key'), 0o600);
  const brain = new ProcessClient(new URL('../src/brain-process.ts', import.meta.url), [home], 'brain', 8000);
  try {
    // The monthly limit has no room: the brain refuses the fallback cloud ask before any call.
    const overLimit = (await brain.call('misato.step', {
      request: 'Remind me to call Ada',
      history: [],
      fallbackRoute: 'cloud',
      cloudSpend: { EUR: 100 },
    })) as { value?: { error?: string }; failure?: string };
    const overLimitError = overLimit.value?.error ?? overLimit.failure ?? '';
    assert.match(overLimitError, /monthly limit/i);
    assert.equal(ollama.seen.length, 0, 'a refused fallback never falls back to the local route');
    // The owner denies the question category: the cloud ask is refused by the privacy check.
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: ollama.url + '/v1', model: 'gemma4:12b' },
          cloud: {
            provider: 'anthropic',
            enabled: true,
            model: 'claude-opus-5-5',
            monthlyLimitEur: 100,
            categories: { question: 'deny' },
          },
          roles: { misato: { route: 'local', model: 'gemma4:12b', fallback: true } },
        },
      }),
    );
    await brain.call('models.reload', {});
    const denied = (await brain.call('misato.step', {
      request: 'Remind me to call Ada',
      history: [],
      fallbackRoute: 'cloud',
      cloudSpend: { EUR: 1 },
    })) as { value?: { error?: string }; failure?: string };
    assert.match(denied.value?.error ?? denied.failure ?? '', /question may not be sent/i);
    assert.equal(ollama.seen.length, 0, 'the category denial never returns to the local route either');
  } finally {
    await brain.close();
    rmSync(home, { recursive: true, force: true });
    await ollama.close();
  }
});
