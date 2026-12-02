import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { complete, effortFor, forRole, validateModels } from '../src/model.ts';
import { planModels, MODEL_PARAMETER_DEFAULTS } from '../src/model-setup.ts';
import { misatoAsk } from '../src/misato.ts';

/**
 * F-154-T05: each role route carries only the parameters its engine accepts. Cloud Claude models take an effort level
 * (defaults Haiku/Opus medium, Sonnet high) and refuse temperature and top_p; local Ollama models take thinking, reply
 * cap, context size and temperature, unset meaning the engine default. Defaults come from the Gauntlet nights
 * (F-126-T06 26b, F-126-T07 12b). Neutral invented data; no real model or cloud call.
 */
const KEY = 'sk-test-' + 'k'.repeat(32);
const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};
async function fake(handler: (path: string, body: Record<string, unknown>, res: ServerResponse) => void) {
  const seen: { path: string; body: Record<string, unknown> }[] = [];
  const s = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        seen.push({ path: req.url ?? '', body });
        handler(req.url ?? '', body, res);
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
const cloud = { provider: 'anthropic' as const, enabled: true };
const local = { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:12b' };

test('F-154-T05: cloud effort levels validate, with evidence-based defaults per model', () => {
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) {
    const m = validateModels({ cloud, roles: { misato: { route: 'cloud', model: 'claude-sonnet-5-5', effort } } });
    assert.equal(m.roles?.misato?.effort, effort);
  }
  assert.throws(
    () => validateModels({ cloud, roles: { misato: { route: 'cloud', model: 'claude-sonnet-5-5', effort: 'huge' } } }),
    /effort/,
  );
  assert.equal(effortFor('claude-haiku-5-5'), 'medium');
  assert.equal(effortFor('claude-opus-5-5'), 'medium');
  assert.equal(effortFor('claude-sonnet-5-5'), 'high');
  assert.equal(effortFor('claude-sonnet-5-5', 'low'), 'low', 'the owner override wins');
});

test('F-154-T05: a cloud route refuses temperature and top_p (current Claude models do not accept them)', () => {
  for (const bad of [
    { temperature: 0.5 },
    { topP: 0.9 },
    { top_p: 0.9 },
    { think: true },
    { numPredict: 100 },
    { numCtx: 8192 },
  ]) {
    assert.throws(
      () => validateModels({ cloud, roles: { misato: { route: 'cloud', model: 'claude-sonnet-5-5', ...bad } } }),
      /temperature|top_p|cloud|effort/i,
      JSON.stringify(bad),
    );
    assert.throws(
      () => validateModels({ cloud, roles: { consultant: { route: 'cloud', model: 'claude-haiku-5-5', ...bad } } }),
      /temperature|top_p|cloud|effort/i,
      JSON.stringify(bad),
    );
  }
});

test('F-154-T05: local Ollama parameters validate; unset means the engine default', () => {
  const m = validateModels({
    local,
    roles: {
      misato: { route: 'local', model: 'gemma4:26b', think: false, numPredict: 4096, numCtx: 8192, temperature: 0.2 },
    },
  });
  assert.deepEqual(m.roles?.misato, {
    route: 'local',
    model: 'gemma4:26b',
    think: false,
    numPredict: 4096,
    numCtx: 8192,
    temperature: 0.2,
  });
  // Unset parameters stay unset (engine default).
  const bare = validateModels({ local, roles: { misato: { route: 'local', model: 'gemma4:26b' } } });
  assert.deepEqual(bare.roles?.misato, { route: 'local', model: 'gemma4:26b' });
  for (const bad of [
    { think: 'yes' },
    { numPredict: 0 },
    { numPredict: 999999 },
    { numCtx: 1 },
    { temperature: 3 },
    { effort: 'high' },
  ]) {
    assert.throws(
      () => validateModels({ local, roles: { misato: { route: 'local', model: 'm', ...bad } } }),
      /Invalid/,
      JSON.stringify(bad),
    );
  }
});

test('F-154-T05 join: a parameterized local role calls Ollama with think and options; a cloud role sends its effort', async () => {
  const ollama = await fake((path, b, res) => {
    if (path === '/api/chat') {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(JSON.stringify({ model: b.model, message: { role: 'assistant', content: 'ok' }, done: false }) + '\n');
      res.end(
        JSON.stringify({
          model: b.model,
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: 'stop',
          eval_count: 2,
          prompt_eval_count: 5,
        }) + '\n',
      );
      return;
    }
    json(res, 200, { model: b.model, choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  });
  const anthropic = await fake((_p, b, res) =>
    json(res, 200, {
      id: 'm',
      type: 'message',
      role: 'assistant',
      model: b.model,
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 3, output_tokens: 2 },
    }),
  );
  try {
    const models = validateModels({
      local: { baseUrl: ollama.url + '/v1', model: 'gemma4:12b' },
      cloud: { ...cloud, model: 'claude-opus-5-5' },
      roles: {
        misato: { route: 'local', model: 'gemma4:26b', think: false, numPredict: 4096, numCtx: 8192, temperature: 0.2 },
        consultant: { route: 'cloud', model: 'claude-sonnet-5-5', effort: 'high' },
      },
    });
    const reply = await complete({ prompt: 'x', privacy: 'local-only' }, forRole(models, 'misato'), undefined, {
      timeoutMs: 5000,
    });
    assert.equal(reply.text, 'ok');
    const chat = ollama.seen.find((s) => s.path === '/api/chat')!;
    assert.equal(chat.body.think, false);
    assert.deepEqual(chat.body.options, { num_ctx: 8192, num_predict: 4096, temperature: 0.2 });
    assert.equal(chat.body.model, 'gemma4:26b');
    await complete(
      {
        ...misatoAsk(
          { request: 'x', history: [], tools: [], now: '2030-01-01T08:00:00Z', timeZone: 'Europe/Rome' },
          'cloud',
        ),
        route: 'cloud',
        privacy: 'any',
      },
      forRole(models, 'consultant'),
      KEY,
      { timeoutMs: 5000, cloudBaseUrl: anthropic.url },
    );
    assert.deepEqual(anthropic.seen[0]!.body.output_config, { effort: 'high' });
  } finally {
    await Promise.all([ollama.close(), anthropic.close()]);
  }
});

test('F-154-T05: a local role without parameters keeps the OpenAI-compatible endpoint (engine default)', async () => {
  const ollama = await fake((path, b, res) =>
    json(res, 200, { model: b.model, choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
  );
  try {
    const models = validateModels({
      local: { baseUrl: ollama.url + '/v1', model: 'gemma4:12b' },
      roles: { misato: { route: 'local', model: 'gemma4:12b' } },
    });
    await complete({ prompt: 'x', privacy: 'local-only' }, forRole(models, 'misato'), undefined, { timeoutMs: 5000 });
    assert.equal(ollama.seen[0]!.path, '/v1/chat/completions');
    assert.equal(ollama.seen[0]!.body.think, undefined);
    assert.equal(ollama.seen[0]!.body.options, undefined);
  } finally {
    await ollama.close();
  }
});

test('F-154-T05: choosing a known local model fills its evidence-based defaults; explicit choices win', () => {
  assert.ok(MODEL_PARAMETER_DEFAULTS['gemma4:26b']);
  assert.ok(MODEL_PARAMETER_DEFAULTS['gemma4:12b']);
  const installed = ['gemma4:26b', 'gemma4:12b', 'qwen3-coder:30b'];
  const picked = planModels({ local }, { misato: { route: 'local', model: 'gemma4:26b' } }, installed);
  assert.equal(picked.roles?.misato?.think, false, 'F-126-T06: 26b without thinking');
  assert.equal(picked.roles?.misato?.numPredict, 4096);
  assert.equal(picked.roles?.misato?.numCtx, 8192);
  const explicit = planModels({ local }, { misato: { route: 'local', model: 'gemma4:26b', think: true } }, installed);
  assert.equal(explicit.roles?.misato?.think, true, 'the owner override wins over the default');
  const unknown = planModels({ local }, { misato: { route: 'local', model: 'qwen3-coder:30b' } }, installed);
  assert.equal(unknown.roles?.misato?.think, undefined, 'an unknown model keeps the engine default');
  const consultant = planModels({ local }, { consultant: { route: 'local', model: 'gemma4:12b' } }, installed);
  assert.equal(consultant.roles?.consultant?.numPredict, 2048, 'F-126-T07: 12b at its example profile');
});
