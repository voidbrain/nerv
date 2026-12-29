import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { complete } from '../src/model.ts';
import {
  isEstimatedCloudError,
  parsePrices,
  UsageStore,
  usageCost,
  type UsageObservation,
} from '../src/model-usage.ts';
import { Runtime } from '../src/runtime.ts';
import { STARTUP_MS } from '../src/process-client.ts';
import { makeServer } from '../src/server.ts';
import { authorize, validateParams } from '../src/rpc.ts';
const observation: UsageObservation = {
  route: 'local',
  requestedModel: 'requested',
  returnedModel: 'actual',
  inputTokens: 100,
  outputTokens: 20,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  durationMs: 15,
  outcome: 'success',
};
const rates = parsePrices([
  {
    route: 'local',
    model: 'actual',
    currency: 'USD',
    source: 'https://provider.example/prices',
    asOf: '2026-11-07',
    input: 2,
    output: 10,
    cacheRead: 1,
    cacheWrite: 3,
  },
]);
test('provider usage distinguishes actual model, missing counts, zero, errors and malformed counters', async () => {
  for (const usage of [
    { prompt_tokens: 100, completion_tokens: 20 },
    { prompt_tokens: 0, completion_tokens: 0 },
    { prompt_tokens: -1, completion_tokens: 1.5 },
    undefined,
  ]) {
    let got: UsageObservation | undefined;
    await complete(
      { prompt: 'private sentinel', privacy: 'local-only' },
      { local: { baseUrl: 'http://127.0.0.1/v1', model: 'requested' } },
      undefined,
      {
        timeoutMs: 1000,
        observe: (o) => {
          got = o;
        },
        fetch: async () =>
          new Response(JSON.stringify({ model: 'actual', usage, choices: [{ message: { content: 'ok' } }] })),
      },
    );
    assert.equal(got?.returnedModel, 'actual');
    assert.equal(got?.requestedModel, 'requested');
    assert.equal(
      got?.inputTokens,
      usage?.prompt_tokens !== undefined && usage.prompt_tokens >= 0 ? usage.prompt_tokens : null,
    );
    assert.equal(
      got?.outputTokens,
      usage?.completion_tokens !== undefined && Number.isInteger(usage.completion_tokens)
        ? usage.completion_tokens
        : null,
    );
    assert.ok(!JSON.stringify(got).includes('sentinel'));
  }
  let failed: UsageObservation | undefined;
  await assert.rejects(
    complete(
      { prompt: 'x', privacy: 'local-only' },
      { local: { baseUrl: 'http://127.0.0.1', model: 'requested' } },
      undefined,
      {
        timeoutMs: 1,
        observe: (o) => {
          failed = o;
        },
        fetch: async () => {
          throw new DOMException('secret error', 'TimeoutError');
        },
      },
    ),
    /timed out/,
  );
  assert.equal(failed?.outcome, 'error');
  assert.equal(failed?.inputTokens, null);
  assert.equal(failed?.returnedModel, null);
});
test('price snapshots use returned model and exact route; unknown is never zero; local cached tokens are not billed twice', () => {
  assert.equal(usageCost(observation, rates).status, 'estimated');
  assert.deepEqual(usageCost(observation, rates), { status: 'estimated', amount: 0.0004, price: rates[0] });
  assert.deepEqual(usageCost({ ...observation, cacheReadTokens: 50 }, rates), {
    status: 'estimated',
    amount: 0.00035,
    price: rates[0],
  });
  for (const o of [
    null,
    { ...observation, inputTokens: null },
    { ...observation, outcome: 'error' as const },
    { ...observation, returnedModel: 'requested' },
    { ...observation, route: 'cloud' as const },
  ])
    assert.deepEqual(usageCost(o, rates), { status: 'unavailable' });
  for (const v of [
    [{ ...rates[0], asOf: '2026-99-99' }],
    [{ ...rates[0], asOf: '2026-02-30' }],
    [{ ...rates[0], input: -1 }],
    [{ ...rates[0], source: 'https://user:secret@provider.example/' }],
    [{ ...rates[0], source: 'https://provider.example/?token=x' }],
    [rates[0], rates[0]],
  ])
    assert.throws(() => parsePrices(v));
});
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
    ...observation,
    route: 'cloud',
    returnedModel: 'claude-haiku-5-5',
    inputTokens: input,
    outputTokens: 1_000_000,
    cacheReadTokens: read,
    cacheWriteTokens: write,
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
  assert.ok(Math.abs(amount(obs(60_000, 30_000, 10_001), old!) - 0.50755125) < 1e-9);
  assert.throws(() => parsePrices([{ ...base, long: { ...long, input: -1 } }]));
  assert.throws(() => parsePrices([{ ...base, long: { input: 1 } }]));
});
test('durable pending calls survive reopen and paginated reads preserve unknowns', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-usage-'));
  let db = new DatabaseSync(join(home, 'usage.sqlite'));
  try {
    let store = new UsageStore(db);
    const pending = store.begin('misato.step');
    const done = store.begin('casper.verdict');
    store.finish(done, observation, rates);
    db.close();
    db = new DatabaseSync(join(home, 'usage.sqlite'));
    store = new UsageStore(db);
    const first = store.page(undefined, 1);
    assert.equal(first.items[0]?.id, done);
    assert.ok(first.next);
    const second = store.page(first.next, 1);
    assert.equal(second.items[0]?.id, pending);
    assert.equal(second.items[0]?.observation, null);
    assert.equal(second.items[0]?.cost.status, 'unavailable');
    assert.equal(second.next, null);
    assert.throws(() => store.page(0, 21));
    assert.throws(() => store.begin('private text'));
  } finally {
    db.close();
    rmSync(home, { recursive: true, force: true });
  }
});
test('usage RPC is coordinator-only and validates provider counters before persistence', () => {
  for (const m of ['usage.begin', 'usage.finish', 'usage.page'])
    assert.throws(() => authorize('interface', 'coordinator', m));
  assert.doesNotThrow(() => authorize('coordinator', 'nervous', 'usage.finish'));
  assert.throws(() =>
    validateParams('usage.finish', {
      id: 'a'.repeat(36),
      observation: { ...observation, inputTokens: -1 },
      prices: [],
    }),
  );
  assert.throws(() =>
    validateParams('usage.finish', {
      id: 'a'.repeat(36),
      observation: { ...observation, prompt: 'secret' },
      prices: [],
    }),
  );
});
test(
  'real provider → brain → coordinator → SQLite → authenticated HTTP reconciles known usage and crash unknowns',
  // B-328: the nervous child's start-up (up to STARTUP_MS on a loaded Windows runner), then this test's own work.
  { timeout: STARTUP_MS + 15_000 },
  async () => {
    const provider = createServer(async (req, res) => {
      for await (const _ of req) {
        /* drain the request body */
      }
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          model: 'actual',
          usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 0 } },
          choices: [{ message: { content: '{"reply":"Hello"}' }, finish_reason: 'stop' }],
        }),
      );
    });
    await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
    const address = provider.address();
    assert.ok(address && typeof address === 'object');
    const home = mkdtempSync(join(tmpdir(), 'nerv-usage-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: `http://127.0.0.1:${address.port}/v1`, model: 'requested' },
          roles: { consultant: { model: 'requested' } },
        },
      }),
    );
    writeFileSync(join(home, 'model-prices.json'), JSON.stringify(rates));
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    const token = 'neutral-token-'.repeat(3);
    const api = makeServer(runtime, token);
    try {
      await runtime.ready();
      await runtime.ask({ prompt: 'PRIVATE-PROMPT-SENTINEL', privacy: 'local-only' });
      await runtime.chat('Say hello');
      await runtime.peerVerdict({ request: 'Read the item', tool: 'reminders.list', args: {}, effect: 'read' });
      await runtime.consolidate();
      const records = (await runtime.modelUsage()).items;
      assert.ok(records.some((r) => r.operation === 'misato.step' && r.observation?.returnedModel === 'actual'));
      for (const operation of ['misato.step', 'casper.verdict', 'consultant.advise', 'instrumentality.digest'])
        assert.ok(
          records.some((r) => r.operation === operation && r.observation?.inputTokens === 100),
          operation,
        );
      // F-158-T01: the decision made in the brain process arrives in the nervous process's record.
      assert.equal(
        records.find((r) => r.operation === 'casper.verdict')?.decision?.hops[0]?.reason,
        'casper-always-local',
      );
      assert.equal(records.find((r) => r.operation === 'misato.step')?.decision?.role, 'misato');
      const ask = records.find((r) => r.operation === 'model.complete');
      assert.equal(ask?.observation?.inputTokens, 100);
      assert.equal(ask?.cost.status, 'estimated');
      assert.ok(!JSON.stringify(records).includes('PRIVATE-PROMPT-SENTINEL'));
      await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
      const a = api.address();
      assert.ok(a && typeof a === 'object');
      const url = `http://127.0.0.1:${a.port}/api/model-usage`;
      assert.equal((await fetch(url)).status, 401);
      const headers = { authorization: `Bearer ${token}` };
      const page = await fetch(url + '?limit=1', { headers });
      assert.equal(page.status, 200);
      assert.equal((await page.json()).items.length, 1);
      assert.equal((await fetch(url + '?limit=21', { headers })).status, 400);
      runtime.brain.child.kill('SIGKILL');
      await new Promise<void>((r) => runtime.brain.child.once('exit', () => r()));
      await assert.rejects(runtime.ask({ prompt: 'x', privacy: 'local-only' }));
      assert.equal((await runtime.modelUsage()).items[0]?.observation, null);
    } finally {
      await new Promise<void>((r) => api.close(() => r()));
      await runtime.close();
      await new Promise<void>((r) => provider.close(() => r()));
      rmSync(home, { recursive: true, force: true });
    }
  },
);
test(
  'cloud accounting preserves fallback attribution, cache buckets and refusal usage; HTTP errors are not retried',
  { timeout: 10000 },
  async () => {
    let mode = 'ok',
      requests = 0;
    const provider = createServer(async (req, res) => {
      requests++;
      for await (const _ of req) {
        /* drain the request body */
      }
      res.setHeader('content-type', 'application/json');
      if (mode === 'fail') {
        res.statusCode = 500;
        res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'provider secret' } }));
        return;
      }
      res.end(
        JSON.stringify({
          id: 'msg_neutral',
          type: 'message',
          role: 'assistant',
          model: 'actual-cloud',
          content: [{ type: 'text', text: 'hello' }],
          stop_reason: mode === 'refusal' ? 'refusal' : 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 10 },
        }),
      );
    });
    await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
    const addr = provider.address();
    assert.ok(addr && typeof addr === 'object');
    const observations: UsageObservation[] = [];
    const ask = () =>
      complete(
        { prompt: 'private', privacy: 'any', route: 'cloud' },
        { cloud: { provider: 'anthropic', enabled: true, model: 'requested-cloud' } },
        'neutral-test-key',
        { timeoutMs: 1000, cloudBaseUrl: `http://127.0.0.1:${addr.port}`, observe: (o) => observations.push(o) },
      );
    try {
      await ask();
      assert.equal(observations[0]?.requestedModel, 'requested-cloud');
      assert.equal(observations[0]?.returnedModel, 'actual-cloud');
      assert.equal(observations[0]?.cacheReadTokens, 50);
      assert.equal(observations[0]?.cacheWriteTokens, 10);
      mode = 'refusal';
      await assert.rejects(ask(), /declined/);
      assert.equal(observations[1]?.outcome, 'refused');
      assert.equal(observations[1]?.inputTokens, 100);
      mode = 'fail';
      await assert.rejects(ask(), /HTTP 500/);
      assert.equal(requests, 3);
      assert.equal(observations[2]?.inputTokens, null);
      assert.equal(observations[2]?.outcome, 'error');
      assert.equal(observations[2]?.estimated, undefined);
    } finally {
      await new Promise<void>((r) => provider.close(() => r()));
    }
  },
);

test(
  'F-216-T18 review: a sent cloud call that is stopped or times out records an estimated observation and spend',
  { timeout: 10000 },
  async () => {
    let seen = 0;
    const arrived: (() => void)[] = [];
    const hanging = createServer((req, _res) => {
      seen++;
      req.resume();
      arrived.splice(0).forEach((fn) => fn());
    });
    await new Promise<void>((r) => hanging.listen(0, '127.0.0.1', r));
    const addr = hanging.address();
    assert.ok(addr && typeof addr === 'object');
    const cloudRates = parsePrices([
      {
        route: 'cloud',
        model: 'requested-cloud',
        currency: 'USD',
        source: 'https://provider.example/prices',
        asOf: '2026-12-01',
        input: 3,
        output: 15,
        cacheRead: 0,
        cacheWrite: 0,
      },
    ]);
    const system = 'Explain this change.';
    const prompt = 'x'.repeat(401);
    const expectedIn = Math.ceil(Buffer.byteLength(system + prompt, 'utf8') / 4);
    try {
      // Stopped after sending: estimated input (rounded up) + max output tokens (4096), marked estimated.
      const stop = new AbortController();
      const gotRequest = new Promise<void>((r) => arrived.push(r));
      let stoppedObs: UsageObservation | undefined;
      const pending = complete(
        { system, prompt, privacy: 'any', route: 'cloud' },
        { cloud: { provider: 'anthropic', enabled: true, model: 'requested-cloud' } },
        'neutral-test-key',
        {
          timeoutMs: 10_000,
          signal: stop.signal,
          cloudBaseUrl: `http://127.0.0.1:${addr.port}`,
          observe: (o) => {
            stoppedObs = o;
          },
        },
      );
      await gotRequest;
      stop.abort();
      await assert.rejects(pending, /stopped/i);
      assert.equal(seen, 1);
      assert.equal(stoppedObs?.outcome, 'error');
      assert.equal(stoppedObs?.estimated, true);
      assert.equal(stoppedObs?.returnedModel, null);
      assert.equal(stoppedObs?.inputTokens, expectedIn);
      assert.equal(stoppedObs?.outputTokens, 4096);
      assert.equal(stoppedObs?.cacheReadTokens, 0);
      assert.equal(stoppedObs?.cacheWriteTokens, 0);
      const stoppedCost = usageCost(stoppedObs ?? null, cloudRates);
      assert.equal(stoppedCost.status, 'estimated');
      if (stoppedCost.status === 'estimated') {
        const expectedAmount = (expectedIn * 3 + 4096 * 15) / 1_000_000;
        assert.ok(Math.abs(stoppedCost.amount - expectedAmount) < 1e-12);
      }

      // Already aborted before sending: nothing sent, not estimated.
      const already = new AbortController();
      already.abort();
      let preAbortedObs: UsageObservation | undefined;
      await assert.rejects(
        complete(
          { system, prompt, privacy: 'any', route: 'cloud' },
          { cloud: { provider: 'anthropic', enabled: true, model: 'requested-cloud' } },
          'neutral-test-key',
          {
            timeoutMs: 10_000,
            signal: already.signal,
            cloudBaseUrl: `http://127.0.0.1:${addr.port}`,
            observe: (o) => {
              preAbortedObs = o;
            },
          },
        ),
        /stopped/i,
      );
      assert.equal(seen, 1);
      assert.equal(preAbortedObs?.estimated, undefined);
      assert.equal(preAbortedObs?.inputTokens, null);

      // Timed out after sending: estimated and marked.
      let timedOutObs: UsageObservation | undefined;
      await assert.rejects(
        complete(
          { system, prompt, privacy: 'any', route: 'cloud' },
          { cloud: { provider: 'anthropic', enabled: true, model: 'requested-cloud' } },
          'neutral-test-key',
          {
            timeoutMs: 60,
            cloudBaseUrl: `http://127.0.0.1:${addr.port}`,
            observe: (o) => {
              timedOutObs = o;
            },
          },
        ),
        /timed out/i,
      );
      assert.equal(timedOutObs?.outcome, 'error');
      assert.equal(timedOutObs?.estimated, true);
      assert.equal(timedOutObs?.inputTokens, expectedIn);
      assert.equal(timedOutObs?.outputTokens, 4096);
      assert.equal(usageCost(timedOutObs ?? null, cloudRates).status, 'estimated');

      // RPC schema accepts estimated: true and rejects estimated: false.
      assert.doesNotThrow(() =>
        validateParams('usage.finish', {
          id: 'a'.repeat(36),
          observation: stoppedObs,
          prices: cloudRates,
        }),
      );
      assert.throws(() =>
        validateParams('usage.finish', {
          id: 'a'.repeat(36),
          observation: { ...stoppedObs, estimated: false },
          prices: [],
        }),
      );
    } finally {
      hanging.closeAllConnections();
      await new Promise<void>((r) => hanging.close(() => r()));
    }
  },
);

test(
  'F-216-T18 review: lost cloud connections after sending are estimated; refused and HTTP 500 stay uncounted',
  { timeout: 10000 },
  async () => {
    let mode: 'cut-after-request' | 'cut-after-headers' | 'http-500' = 'cut-after-request';
    const provider = createServer(async (req, res) => {
      for await (const _ of req) {
        /* drain the request body */
      }
      if (mode === 'cut-after-request') {
        req.socket.destroy();
        return;
      }
      if (mode === 'cut-after-headers') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.flushHeaders();
        setTimeout(() => res.destroy(), 10);
        return;
      }
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'provider failure' } }));
    });
    await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
    const addr = provider.address();
    assert.ok(addr && typeof addr === 'object');

    // Reserve and immediately close a local port so nothing is listening on it.
    const unused = createServer();
    await new Promise<void>((r) => unused.listen(0, '127.0.0.1', r));
    const unusedAddr = unused.address();
    assert.ok(unusedAddr && typeof unusedAddr === 'object');
    const closedPort = unusedAddr.port;
    await new Promise<void>((r) => unused.close(() => r()));

    const cloudRates = parsePrices([
      {
        route: 'cloud',
        model: 'requested-cloud',
        currency: 'USD',
        source: 'https://provider.example/prices',
        asOf: '2026-12-01',
        input: 3,
        output: 15,
        cacheRead: 0,
        cacheWrite: 0,
      },
    ]);
    const system = 'Explain this change.';
    const prompt = 'x'.repeat(401);
    const expectedIn = Math.ceil(Buffer.byteLength(system + prompt, 'utf8') / 4);
    const run = async (port: number): Promise<UsageObservation | undefined> => {
      let observed: UsageObservation | undefined;
      await assert.rejects(
        complete(
          { system, prompt, privacy: 'any', route: 'cloud' },
          { cloud: { provider: 'anthropic', enabled: true, model: 'requested-cloud' } },
          'neutral-test-key',
          {
            timeoutMs: 5_000,
            cloudBaseUrl: `http://127.0.0.1:${port}`,
            observe: (o) => {
              observed = o;
            },
          },
        ),
      );
      return observed;
    };

    try {
      mode = 'cut-after-request';
      const cutAfterRequest = await run(addr.port);
      assert.equal(cutAfterRequest?.outcome, 'error');
      assert.equal(cutAfterRequest?.estimated, true);
      assert.equal(cutAfterRequest?.returnedModel, null);
      assert.equal(cutAfterRequest?.inputTokens, expectedIn);
      assert.equal(cutAfterRequest?.outputTokens, 4096);
      assert.equal(cutAfterRequest?.cacheReadTokens, 0);
      assert.equal(cutAfterRequest?.cacheWriteTokens, 0);
      assert.equal(usageCost(cutAfterRequest ?? null, cloudRates).status, 'estimated');

      mode = 'cut-after-headers';
      const cutAfterHeaders = await run(addr.port);
      assert.equal(cutAfterHeaders?.outcome, 'error');
      assert.equal(cutAfterHeaders?.estimated, true);
      assert.equal(cutAfterHeaders?.returnedModel, null);
      assert.equal(cutAfterHeaders?.inputTokens, expectedIn);
      assert.equal(cutAfterHeaders?.outputTokens, 4096);
      assert.equal(usageCost(cutAfterHeaders ?? null, cloudRates).status, 'estimated');

      const refused = await run(closedPort);
      assert.equal(refused?.outcome, 'error');
      assert.equal(refused?.estimated, undefined);
      assert.equal(refused?.inputTokens, null);
      assert.equal(refused?.outputTokens, null);
      assert.equal(usageCost(refused ?? null, cloudRates).status, 'unavailable');

      mode = 'http-500';
      const http500 = await run(addr.port);
      assert.equal(http500?.outcome, 'error');
      assert.equal(http500?.estimated, undefined);
      assert.equal(http500?.inputTokens, null);
      assert.equal(http500?.outputTokens, null);
      assert.equal(usageCost(http500 ?? null, cloudRates).status, 'unavailable');
    } finally {
      provider.closeAllConnections();
      await new Promise<void>((r) => provider.close(() => r()));
    }

    // Direct cause-chain checks for connect-phase codes, unknown phase, and HTTP errors.
    const withCode = (code: string, syscall?: string) => Object.assign(new Error(code), { code, syscall });
    const wrapConnection = (inner: unknown) =>
      new Error('Connection error.', { cause: new TypeError('fetch failed', { cause: inner }) });
    for (const code of [
      'ECONNREFUSED',
      'ENOTFOUND',
      'EAI_AGAIN',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'UND_ERR_CONNECT_TIMEOUT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
      'CERT_HAS_EXPIRED',
      'ERR_TLS_CERT_ALTNAME_INVALID',
      'ERR_SSL_WRONG_VERSION_NUMBER',
    ])
      assert.equal(isEstimatedCloudError(wrapConnection(withCode(code)), false, true), false, code);
    assert.equal(isEstimatedCloudError(wrapConnection(withCode('ETIMEDOUT', 'connect')), false, true), false);
    assert.equal(
      isEstimatedCloudError(
        wrapConnection(new AggregateError([withCode('ECONNREFUSED'), withCode('ENETUNREACH')], 'failed')),
        false,
        true,
      ),
      false,
    );
    const beforeTls = 'Client network socket disconnected before secure TLS connection was established';
    assert.equal(
      isEstimatedCloudError(wrapConnection(Object.assign(new Error(beforeTls), { code: 'ECONNRESET' })), false, true),
      false,
    );
    assert.equal(isEstimatedCloudError(new SyntaxError('Unexpected end of JSON input'), false, false), true);
    assert.equal(isEstimatedCloudError(new Error('Connection error.'), false, true), true);
    assert.equal(isEstimatedCloudError(wrapConnection(withCode('ECONNRESET')), false, true), true);
    assert.equal(isEstimatedCloudError(wrapConnection(withCode('UND_ERR_SOCKET')), false, true), true);
    assert.equal(isEstimatedCloudError(wrapConnection(withCode('ETIMEDOUT', 'read')), false, true), true);
    assert.equal(
      isEstimatedCloudError(new TypeError('terminated', { cause: withCode('UND_ERR_SOCKET') }), false, false),
      true,
    );
    assert.equal(isEstimatedCloudError(Object.assign(new Error('500'), { status: 500 }), false, false), false);
    assert.equal(isEstimatedCloudError(Object.assign(new Error('529'), { status: 529 }), false, false), false);
  },
);
