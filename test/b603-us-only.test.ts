// B-603-T02: a US-only workspace bills 1.1 times every token rate, and only the answer's usage.inference_geo says so.
// The API here is a stand-in on 127.0.0.1 and the key is invented: nothing is paid and nothing leaves this machine.
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { ApiCreditProxy, costOf } from '../src/api-credit-proxy.ts';

const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKE0000';
const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

const event = (e: Record<string, unknown> & { type: string }) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;

type Answer = (res: ServerResponse, body: Record<string, unknown>) => void;

async function setup(answer: Answer, count?: number) {
  const paid: Record<string, unknown>[] = [];
  const counted: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      if (req.url!.startsWith('/v1/messages/count_tokens')) {
        counted.push(body);
        res.writeHead(count === undefined ? 400 : 200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(count === undefined ? { type: 'error' } : { input_tokens: count }));
      }
      paid.push(body);
      answer(res, body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const proxy = new ApiCreditProxy({
    key: () => FAKE_KEY,
    upstream: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  });
  closers.push(() => {
    proxy.close();
    server.closeAllConnections();
    server.close();
  });
  return { proxy, paid, counted };
}

const ask = (to: { baseUrl: string; token: string }, body: Record<string, unknown> = {}) =>
  fetch(`${to.baseUrl}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': to.token },
    body: JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: 500, messages: [], ...body }),
  });

describe('B-603-T02: US-only inference_geo pricing and reservation', () => {
  // 1000 x $2 + 2000 x $0.10 + 100 x $2.50 + 100 x $4 + 500 x $10 = $7850 / 1M = $0.00785 ($0.008635 at 1.1x).
  const START_USAGE = {
    input_tokens: 1000,
    cache_read_input_tokens: 2000,
    cache_creation_input_tokens: 200,
    cache_creation: { ephemeral_1h_input_tokens: 100 },
  };
  const TOKENS = 3700;
  const NORMAL_USD = 0.00785;
  const US_USD = 0.008635;

  const withGeo = (geo: string | null | undefined) => (geo === undefined ? {} : { inference_geo: geo });

  function streamAnswer(geo?: string | null): Answer {
    return (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const usage = { ...START_USAGE, output_tokens: 1, ...withGeo(geo) };
      const start = { type: 'message_start', message: { usage } };
      const delta = { type: 'message_delta', usage: { output_tokens: 500 } };
      res.end(event(start) + event(delta) + event({ type: 'message_stop' }));
    };
  }

  function jsonAnswer(geo?: string | null): Answer {
    return (res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      const usage = { ...START_USAGE, output_tokens: 500, ...withGeo(geo) };
      res.end(JSON.stringify({ type: 'message', usage }));
    };
  }

  it('counts 1.1x for "us" or an unknown region and normal for "global" or none, in SSE and JSON', async () => {
    const cases: [string | null | undefined, number][] = [
      ['us', US_USD],
      ['global', NORMAL_USD],
      [undefined, NORMAL_USD],
      [null, NORMAL_USD],
      ['eu', US_USD],
    ];
    for (const [kind, make] of [
      ['sse', streamAnswer],
      ['json', jsonAnswer],
    ] as const) {
      for (const [geo, costUsd] of cases) {
        const { proxy, paid } = await setup(make(geo));
        const grant = await proxy.grant(1);
        const res = await ask(grant);
        assert.equal(res.status, 200, `${kind} ${String(geo)}`);
        await res.text();
        await grant.idle();
        assert.equal(paid.length, 1, `${kind} ${String(geo)}`);
        assert.deepEqual(grant.usage(), { tokens: TOKENS, costUsd }, `${kind} ${String(geo)}`);
      }
    }
  });

  it('counts 1.1 times on Haiku above 100,000 input tokens with "us"', async () => {
    // Long-prompt Haiku: 120K x $0.50 + 20K x $0.05 + 8K x $0.625 + 4K x $2.50 = $0.076 ($0.0836 at 1.1x).
    const haiku = 'claude-haiku-5-5';
    const u = {
      input_tokens: 120_000,
      cache_read_input_tokens: 20_000,
      cache_creation_input_tokens: 8_000,
      output_tokens: 4_000,
    };
    assert.deepEqual(costOf(haiku, { ...u, inference_geo: 'us' }), { tokens: 152_000, costUsd: 0.0836 });
    assert.deepEqual(costOf(haiku, { ...u, inference_geo: 'global' }), { tokens: 152_000, costUsd: 0.076 });
    assert.deepEqual(costOf(haiku, u), { tokens: 152_000, costUsd: 0.076 });

    for (const [geo, costUsd] of [
      ['us', 0.0836],
      ['global', 0.076],
      [undefined, 0.076],
    ] as const) {
      const { proxy, paid } = await setup((res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const usage = { ...u, output_tokens: 1, ...withGeo(geo) };
        const start = { type: 'message_start', message: { usage } };
        const delta = { type: 'message_delta', usage: { output_tokens: u.output_tokens } };
        res.end(event(start) + event(delta) + event({ type: 'message_stop' }));
      });
      const grant = await proxy.grant(1);
      const res = await ask(grant, { model: haiku, max_tokens: 4_000 });
      assert.equal(res.status, 200);
      await res.text();
      await grant.idle();
      assert.equal(paid.length, 1);
      assert.deepEqual(grant.usage(), { tokens: 152_000, costUsd });
    }
  });

  it('does not send a request that fits at the normal price but not at 1.1 times', async () => {
    // 104,000 Sonnet answer tokens + prompt slack cost ~$1.05 at 1x (fits in $1.10), but ~$1.15 at 1.1x.
    const { proxy, paid } = await setup(streamAnswer('us'));
    const tight = await proxy.grant(1.1);
    const res = await ask(tight, { max_tokens: 104_000 });
    assert.equal(res.status, 400);
    assert.match(await res.text(), /may cost up to \$1\.15.*\$1\.10 is left of the job's API-credit cap of \$1\.10/);
    assert.equal(paid.length, 0);
    assert.equal(tight.usage().tokens, 0);
    assert.equal(tight.usage().costUsd, 0);

    // The same applies when the free token count is used: 360K counted tokens (~$0.95 at 1x, ~$1.05 at 1.1x) > $1.00.
    const counted = await setup(streamAnswer('us'), 360_000);
    const countedGrant = await counted.proxy.grant(1);
    const messages = [{ role: 'user', content: 'w '.repeat(300_000) }];
    const big = await ask(countedGrant, { max_tokens: 100, messages });
    assert.equal(big.status, 400);
    assert.equal(counted.counted.length, 1);
    assert.equal(counted.paid.length, 0);

    // With room for 1.1 times ($1.15), the 104,000-token request is sent.
    const enough = await proxy.grant(1.15);
    const ok = await ask(enough, { max_tokens: 104_000 });
    assert.equal(ok.status, 200);
    await ok.text();
    await enough.idle();
    assert.equal(paid.length, 1);
    assert.deepEqual(enough.usage(), { tokens: TOKENS, costUsd: US_USD });
  });

  it('keeps all of the 1.1 times reservation when an answer is cut short', async () => {
    for (const [geo, partialUsd] of [
      ['us', 0.000231],
      ['global', 0.00021],
      [undefined, 0.00021],
    ] as const) {
      const { proxy, paid } = await setup((res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const usage = { input_tokens: 100, output_tokens: 1, ...withGeo(geo) };
        res.write(event({ type: 'message_start', message: { usage } }));
        setTimeout(() => res.destroy(), 20);
      });
      // Budget $1.30: 1x reservation (~$1.05) would leave ~$0.25, enough for 18,000 tokens (~$0.20 at 1.1x);
      // 1.1x reservation (~$1.15) leaves ~$0.15, so the second request is refused.
      const grant = await proxy.grant(1.3);
      await ask(grant, { max_tokens: 104_000 })
        .then((r) => r.text())
        .catch(() => undefined);
      await grant.idle();
      assert.equal(paid.length, 1);
      assert.deepEqual(grant.usage(), { tokens: 101, costUsd: partialUsd, cut: true });

      const second = await ask(grant, { max_tokens: 18_000 });
      assert.equal(second.status, 400);
      assert.match(await second.text(), /\$0\.15 is left of the job's API-credit cap of \$1\.30 \(\$1\.15 spent/);
      assert.equal(paid.length, 1);
    }
  });

  it('still refuses inference_geo in a request', async () => {
    const { proxy, paid } = await setup(jsonAnswer('us'));
    const grant = await proxy.grant(10);
    for (const geo of ['us', 'global']) {
      const res = await ask(grant, { inference_geo: geo });
      assert.equal(res.status, 400);
      assert.match(await res.text(), /cannot be priced/);
    }
    assert.equal(paid.length, 0);
  });
});
