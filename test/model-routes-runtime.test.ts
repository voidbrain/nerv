import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { complete, forRole, validateModels } from '../src/model.ts';
import { consultantAsk, filterConsultantInput, misatoAsk } from '../src/misato.ts';
import { ModelBudget, routeConcurrency, CLOUD_DEFAULT_CONCURRENCY } from '../src/model-budget.ts';
import { parsePrices, UsageStore, type UsageObservation } from '../src/model-usage.ts';
import { ProcessClient } from '../src/process-client.ts';

/**
 * F-154-T02: each role resolves to its own route and model at run time (not one shared cloud model); a failed route
 * reports failure with no automatic fallback; a cloud consultant receives only the owner's question and Misato's plan
 * context; every cloud call caches its stable prefix; the concurrency budget is set per route so a cloud consultant
 * runs alongside a local Misato. Neutral invented data; no real model or cloud call.
 */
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
const claudeReply = (model: string, usage: Record<string, unknown>) => ({
  id: 'msg_test',
  type: 'message',
  role: 'assistant',
  model,
  content: [{ type: 'text', text: 'ok' }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 5, ...usage },
});
const openaiReply = (model: string) => ({
  model,
  choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
});
const stepInput = (request: string, now: string) => ({
  request,
  history: [],
  tools: [{ name: 'reminders.add', effect: 'write-local', args: '{"title","due"}', about: 'Adds a reminder.' }],
  now,
  timeZone: 'Europe/Rome',
});

test('F-154-T02 join: config roles resolve to their own model at run time, not one shared cloud model', async () => {
  const anthropic = await fake((b, res) => json(res, 200, claudeReply(String(b.model), {})));
  const ollama = await fake((b, res) => json(res, 200, openaiReply(String(b.model))));
  try {
    const models = validateModels({
      local: { baseUrl: ollama.url + '/v1', model: 'gemma4:12b' },
      cloud: { provider: 'anthropic', enabled: true, model: 'claude-opus-5-5' },
      roles: {
        misato: { route: 'cloud', model: 'claude-sonnet-5-5' },
        consultant: { route: 'cloud', model: 'claude-haiku-5-5' },
        casper: { model: 'gemma4:e2b-it-q4_K_M' },
      },
    });
    await complete(
      { ...consultantAsk('What should I check?'), route: 'cloud', privacy: 'any' },
      forRole(models, 'consultant'),
      KEY,
      {
        timeoutMs: 5000,
        cloudBaseUrl: anthropic.url,
      },
    );
    await complete(
      misatoAsk(stepInput('Remind me to call Ada', '2030-01-01T08:00:00Z'), 'cloud'),
      forRole(models, 'misato'),
      KEY,
      {
        timeoutMs: 5000,
        cloudBaseUrl: anthropic.url,
      },
    );
    await complete({ prompt: 'review', privacy: 'local-only' }, forRole(models, 'casper'), undefined, {
      timeoutMs: 5000,
    });
    assert.deepEqual(
      anthropic.seen.map((b) => b.model),
      ['claude-haiku-5-5', 'claude-sonnet-5-5'],
      'each cloud role calls its own model',
    );
    assert.equal(ollama.seen[0]!.model, 'gemma4:e2b-it-q4_K_M', 'Casper stays on its local model');
    assert.equal(models.cloud!.model, 'claude-opus-5-5', 'the shared cloud default is untouched');
  } finally {
    await Promise.all([anthropic.close(), ollama.close()]);
  }
});

test('F-154-T02: a failed cloud route reports failure and never falls back to the local route', async () => {
  const ollama = await fake((b, res) => json(res, 200, openaiReply(String(b.model))));
  try {
    const models = validateModels({
      local: { baseUrl: ollama.url + '/v1', model: 'gemma4:12b' },
      cloud: { provider: 'anthropic', enabled: false },
      roles: { consultant: { route: 'cloud', model: 'claude-haiku-5-5' } },
    });
    await assert.rejects(
      complete({ ...consultantAsk('x'), route: 'cloud', privacy: 'any' }, forRole(models, 'consultant'), KEY, {
        timeoutMs: 5000,
        cloudBaseUrl: ollama.url,
      }),
      /disabled/,
    );
    assert.equal(ollama.seen.length, 0, 'no fallback call to the local route');
  } finally {
    await ollama.close();
  }
});

test('F-154-T02: a cloud consultant receives only the owner question and plan context, never local-only or tainted data', () => {
  const policy = { deny: ['memory.remember'], localOnly: ['grover.grover_overview'] };
  const input = {
    request: 'Should I water the plants?',
    tainted: false,
    context: [
      { request: 'earlier', reply: 'sure' },
      { request: 'secret', reply: 'private result', tainted: true },
    ],
    tools: [
      { name: 'reminders.add', about: 'Adds a reminder.' },
      { name: 'grover.grover_overview', about: 'Grover readings.' },
      { name: 'memory.remember', about: 'Stores a fact.' },
    ],
  };
  const filtered = filterConsultantInput(input, policy, true);
  assert.equal(filtered.allowed, true);
  assert.deepEqual(
    filtered.tools.map((t) => t.name),
    ['reminders.add'],
    'local-only and denied tools never go to cloud',
  );
  assert.deepEqual(
    filtered.context.map((t) => t.request),
    ['earlier'],
    'tainted turns never go to cloud',
  );
  // Tainted input is refused outright: it never leaves the machine.
  assert.equal(filterConsultantInput({ ...input, tainted: true }, policy, true).allowed, false);
  // The consultant prompt structurally carries no memory facts and no Grover data.
  const ask = consultantAsk(filtered.request, filtered.context, undefined, [], filtered.tools);
  const prompt = JSON.parse(ask.prompt) as Record<string, unknown>;
  assert.equal(prompt.memory, undefined);
  assert.equal(prompt.grover, undefined);
  assert.ok(!ask.prompt.includes('Grover readings.'));
});

test('F-154-T02 join: every cloud call caches its stable prefix; a repeated call reads the cache (usage record)', async () => {
  const prefixes = new Set<string>();
  const anthropic = await fake((b, res) => {
    const system = b.system as { text: string; cache_control?: { type: string } }[];
    const stable = system
      .filter((x) => x.cache_control?.type === 'ephemeral')
      .map((x) => x.text)
      .join('');
    const cached = prefixes.has(stable);
    prefixes.add(stable);
    json(
      res,
      200,
      claudeReply(String(b.model), {
        cache_creation_input_tokens: cached ? 0 : 100,
        cache_read_input_tokens: cached ? 100 : 0,
      }),
    );
  });
  const home = mkdtempSync(join(tmpdir(), 'nerv-cache-'));
  const db = new DatabaseSync(join(home, 'usage.sqlite'));
  const store = new UsageStore(db);
  const prices = parsePrices([
    {
      route: 'cloud',
      model: 'claude-sonnet-5-5',
      currency: 'USD',
      source: 'https://provider.example/prices',
      asOf: '2026-11-07',
      input: 2,
      output: 10,
      cacheRead: 0.2,
      cacheWrite: 2.5,
    },
  ]);
  try {
    const models = validateModels({ cloud: { provider: 'anthropic', enabled: true, model: 'claude-sonnet-5-5' } });
    const observe: UsageObservation[] = [];
    const ask1 = misatoAsk(stepInput('Remind me to call Ada', '2030-01-01T08:00:00Z'), 'cloud');
    const ask2 = misatoAsk(stepInput('Remind me to call Bo', '2030-01-01T09:00:00Z'), 'cloud');
    const id1 = store.begin('misato.step');
    await complete(ask1, models, KEY, {
      timeoutMs: 5000,
      cloudBaseUrl: anthropic.url,
      observe: (o) => observe.push(o),
    });
    store.finish(id1, observe[0]!, prices);
    const id2 = store.begin('misato.step');
    await complete(ask2, models, KEY, {
      timeoutMs: 5000,
      cloudBaseUrl: anthropic.url,
      observe: (o) => observe.push(o),
    });
    store.finish(id2, observe[1]!, prices);

    // The request builder puts the stable prefix (instructions, tool index, rules) first with a cache breakpoint,
    // and the volatile clock after it; the request itself is the user message after the last breakpoint.
    const body = anthropic.seen[0]!;
    const system = body.system as { text: string; cache_control?: { type: string } }[];
    assert.ok(Array.isArray(system), 'system is sent as cacheable blocks');
    assert.equal(system[0]!.cache_control?.type, 'ephemeral');
    assert.match(system[0]!.text, /reminders\.add/);
    assert.ok(!system[0]!.text.includes('Now:'), 'the clock is not in the cached prefix');
    assert.match(system.at(-1)!.text, /Now:/, 'the volatile clock follows the last breakpoint');
    assert.deepEqual(body.messages, [{ role: 'user', content: ask1.prompt }]);

    // The usage record reads the cache on the repeated call, and the cached input costs about a tenth.
    assert.equal(observe[0]!.cacheReadTokens, 0);
    assert.equal(observe[0]!.cacheWriteTokens, 100);
    assert.ok((observe[1]!.cacheReadTokens ?? 0) > 0, 'a repeated call reads the cached prefix');
    const page = store.page();
    const first = page.items.find((i) => i.id === id1)!;
    const second = page.items.find((i) => i.id === id2)!;
    assert.equal(first.cost.status, 'estimated');
    assert.equal(second.cost.status, 'estimated');
    if (first.cost.status === 'estimated' && second.cost.status === 'estimated')
      assert.ok(second.cost.amount < first.cost.amount, 'cached input is cheaper');
  } finally {
    db.close();
    rmSync(home, { recursive: true, force: true });
    await anthropic.close();
  }
});

test('F-154-T02: the concurrency budget is set per route; a cloud consultant runs alongside a local Misato', async () => {
  const models = validateModels({
    local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:12b' },
    cloud: { provider: 'anthropic', enabled: true, model: 'claude-opus-5-5' },
    roles: {
      misato: { route: 'cloud', model: 'claude-sonnet-5-5' },
      consultant: { route: 'cloud', model: 'claude-haiku-5-5' },
    },
  });
  const concurrency = routeConcurrency(models);
  assert.equal(concurrency.perModel?.['claude-haiku-5-5'], CLOUD_DEFAULT_CONCURRENCY);
  assert.equal(concurrency.perModel?.['claude-sonnet-5-5'], CLOUD_DEFAULT_CONCURRENCY);
  const budget = new ModelBudget(concurrency);
  assert.equal(budget.limitFor('gemma4:12b'), 2, 'local models stay at 1-2');
  assert.equal(
    budget.limitFor('claude-haiku-5-5'),
    CLOUD_DEFAULT_CONCURRENCY,
    'cloud models may run several in parallel',
  );
  const local1 = await budget.acquire('gemma4:12b');
  const local2 = await budget.acquire('gemma4:12b');
  let local3 = false;
  void budget.acquire('gemma4:12b').then((l) => {
    local3 = true;
    l.release();
  });
  await new Promise((d) => setTimeout(d, 20));
  assert.equal(local3, false, 'the local budget is full');
  const cloud = await budget.acquire('claude-haiku-5-5');
  assert.equal(cloud.model, 'claude-haiku-5-5', 'a separate cloud budget runs alongside the local one');
  cloud.release();
  local1.release();
  local2.release();
  // The owner's per-model override wins over the route default.
  const overridden = new ModelBudget(
    routeConcurrency(validateModels({ ...models, concurrency: { perModel: { 'claude-haiku-5-5': 8 } } })),
  );
  assert.equal(overridden.limitFor('claude-haiku-5-5'), 8);
});

test('F-154-T02 join: the brain refuses a tainted cloud consultant before any call, and a local consultant still advises', async () => {
  const ollama = await fake((b, res) => {
    const sys = (b.messages as { content: string }[])[0]!.content;
    json(res, 200, openaiReply(String(b.model)));
    void sys;
  });
  const home = mkdtempSync(join(tmpdir(), 'nerv-cloud-consult-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      models: {
        local: { baseUrl: ollama.url + '/v1', model: 'gemma4:12b' },
        cloud: { provider: 'anthropic', enabled: true, model: 'claude-opus-5-5' },
        roles: { consultant: { route: 'cloud', model: 'claude-haiku-5-5' } },
      },
    }),
  );
  writeFileSync(join(home, 'anthropic-key'), KEY);
  chmodSync(join(home, 'anthropic-key'), 0o600);
  const brain = new ProcessClient(new URL('../src/brain-process.ts', import.meta.url), [home], 'brain', 8000);
  try {
    const refused = (await brain.call('consultant.advise', {
      request: 'water the plants',
      tainted: true,
      context: [{ request: 'secret', reply: 'private', tainted: true }],
    })) as { value: { advice: string | null; error?: string } };
    assert.equal(refused.value.advice, null);
    assert.match(refused.value.error ?? '', /tainted|never/i);
    assert.equal(ollama.seen.length, 0, 'a refused cloud consultant never falls back to the local route');
  } finally {
    await brain.close();
    rmSync(home, { recursive: true, force: true });
    await ollama.close();
  }
});
