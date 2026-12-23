// B-603: a paid request is sent only when the most it can cost still fits in the job's budget and in the day's. The API
// here is a stand-in on 127.0.0.1 and the key is invented: nothing is paid and nothing leaves this machine.
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it } from 'node:test';
import { ApiCreditProxy } from '../src/api-credit-proxy.ts';
import { ApiCreditSpend, createClaudeSdkRunner, type SdkQuery } from '../src/claude-sdk-runner.ts';

const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKE0000';
const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

/** 104,000 answer tokens on Sonnet: $1.04, as in the review that found this. */
const ANSWER = 104_000;
const COST = 1.04;
const event = (e: { type: string }) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
const START = event({ type: 'message_start', message: { usage: { input_tokens: 0, output_tokens: 1 } } } as never);
const end = (tokens: number) =>
  event({ type: 'message_delta', usage: { output_tokens: tokens } } as never) + event({ type: 'message_stop' });

type Answer = (res: ServerResponse, body: Record<string, unknown>) => void;
const whole: Answer = (res, body) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(START + end(Number(body.max_tokens)));
};

/** `held`: the answers wait until `release()`. The free token count answers `count`, or an error. */
async function setup(answer: Answer = whole, { held = false, count }: { held?: boolean; count?: number } = {}) {
  const paid: Record<string, unknown>[] = [];
  const counted: Record<string, unknown>[] = [];
  const waiting: (() => void)[] = [];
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
      if (held) waiting.push(() => answer(res, body));
      else answer(res, body);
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
  return { proxy, paid, counted, release: () => waiting.splice(0).forEach((go) => go()) };
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), 'waited 3 s in vain');
};

const ask = (to: { baseUrl: string; token: string }, body: Record<string, unknown> = {}, signal?: AbortSignal) =>
  fetch(`${to.baseUrl}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': to.token },
    body: JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: ANSWER, messages: [], ...body }),
    ...(signal ? { signal } : {}),
  });

describe('B-603: a job never spends more than its budget', () => {
  it('does not send a request that may cost more than the job has left, and says why', async () => {
    const { proxy, paid } = await setup();
    const grant = await proxy.grant(1);
    const res = await ask(grant);
    assert.equal(res.status, 400);
    assert.match(await res.text(), /may cost up to \$1\.0\d.*\$1\.00 is left of the job's API-credit cap of \$1\.00/);
    assert.equal(paid.length, 0);
    assert.deepEqual(grant.usage().costUsd, 0);
  });

  it('counts requests still running: of six at once only those that fit together are sent', async () => {
    const { proxy, paid, release } = await setup(whole, { held: true });
    const grant = await proxy.grant(2.5);
    const all = Array.from({ length: 6 }, () => ask(grant));
    let answered = 0;
    for (const one of all) void one.then(() => answered++);
    await until(() => paid.length + answered === 6);
    assert.equal(paid.length, 2);
    release();
    const replies = await Promise.all(all);
    await Promise.all(replies.map((r) => r.text()));
    assert.equal(replies.filter((r) => r.status === 200).length, 2);
    await grant.idle();
    assert.equal(grant.usage().costUsd, 2 * COST);
  });

  it('gives back what a request did not use', async () => {
    const { proxy, paid } = await setup((res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(START + end(1000));
    });
    const grant = await proxy.grant(1.2);
    for (let i = 0; i < 3; i++) assert.equal((await (await ask(grant)).text()).includes('message_stop'), true);
    assert.equal(paid.length, 3);
    assert.equal(grant.usage().costUsd, 0.03);
  });

  it('an answer with no whole count costs the most it could: cut short, no usage, or no reply at all', async () => {
    const answers: [string, Answer][] = [
      [
        'cut short',
        (res) => {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(START);
          setTimeout(() => res.destroy(), 20);
        },
      ],
      [
        'no usage at its end',
        (res) => {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(START + event({ type: 'message_stop' }));
        },
      ],
      [
        'JSON without usage',
        (res) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{"type":"message"}');
        },
      ],
      ['no reply', (res) => void res.destroy()],
    ];
    for (const [what, answer] of answers) {
      const { proxy, paid } = await setup(answer);
      const grant = await proxy.grant(2);
      await ask(grant)
        .then((r) => r.text())
        .catch(() => undefined);
      await grant.idle();
      assert.equal(paid.length, 1, what);
      assert.equal(grant.usage().cut, true, what);
      const second = await ask(grant);
      assert.equal(second.status, 400, what);
      assert.match(await second.text(), /API-credit cap/, what);
      assert.equal(paid.length, 1, what);
    }
  });

  it('an error of the API costs nothing', async () => {
    const { proxy, paid } = await setup((res) => {
      res.writeHead(529, { 'content-type': 'application/json' });
      res.end('{"type":"error","error":{"type":"overloaded_error"}}');
    });
    const grant = await proxy.grant(1.2);
    for (let i = 0; i < 3; i++) assert.equal((await ask(grant)).status, 529);
    await grant.idle();
    assert.equal(paid.length, 3);
    assert.deepEqual(grant.usage(), { tokens: 0, costUsd: 0 });
  });

  it('does not send what it cannot price: extra fees, or a file it cannot count', async () => {
    const { proxy, paid } = await setup();
    const grant = await proxy.grant(50);
    const picture = { type: 'image', source: { type: 'url', url: 'https://example.invalid/a.png' } };
    for (const body of [
      { tools: [{ type: 'web_search_20260209', name: 'web_search' }] },
      { tools: [{ type: 'code_execution_20260120', name: 'code_execution' }] },
      { mcp_servers: [{ type: 'url', url: 'https://example.invalid', name: 'x' }] },
      { speed: 'fast' },
      { inference_geo: 'us' },
      { fallbacks: [{ model: 'claude-opus-5-5' }] },
      { context_management: { edits: [{ type: 'compact_20260112' }] } },
      { messages: [{ role: 'user', content: [picture] }] },
      { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: [picture] }] }] },
    ]) {
      const res = await ask(grant, { max_tokens: 100, ...body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(await res.text(), /cannot be priced/, JSON.stringify(body));
    }
    assert.equal(paid.length, 0);
  });

  it('asks the API for its free token count when the size of the text alone does not fit', async () => {
    // 600,000 characters could be as many tokens: $1.50 or more. The API counts 150,000: about $0.40.
    const messages = [{ role: 'user', content: 'word '.repeat(120_000) }];
    const small = { max_tokens: 100, messages };
    const counting = await setup(whole, { count: 150_000 });
    const grant = await counting.proxy.grant(1);
    assert.equal((await ask(grant, { ...small, stream: true })).status, 200);
    assert.deepEqual(Object.keys(counting.counted[0]!).sort(), ['messages', 'model']);
    const tooMuch = await setup(whole, { count: 500_000 });
    assert.equal((await ask(await tooMuch.proxy.grant(1), small)).status, 400);
    const unknown = await setup();
    assert.equal((await ask(await unknown.proxy.grant(1), small)).status, 400);
    assert.equal(tooMuch.paid.length + unknown.paid.length, 0);
  });

  it('sends nothing for a job that ended while its request was being counted', async () => {
    const { proxy, paid } = await setup(whole, { count: 10 });
    const grant = await proxy.grant(1);
    const asked = ask(grant, { max_tokens: 100, messages: [{ role: 'user', content: 'x'.repeat(600_000) }] });
    const stopping = new Promise<void>((done) => {
      const key = proxy.key;
      (proxy as { key: () => string | undefined }).key = () => {
        grant.revoke();
        done();
        return key();
      };
    });
    await stopping;
    assert.equal((await asked).status, 401);
    assert.equal(paid.length, 0);
  });
});

describe('B-603: the day never spends more than its cap', () => {
  const DAY1 = '2026-12-13';
  const DAY2 = '2026-12-14';
  /** A job that sends its requests as the SDK does, then ends with a result. */
  const job =
    (work: (to: { baseUrl: string; token: string }) => Promise<unknown>, isError = false): SdkQuery =>
    ({ options }) =>
      (async function* () {
        await work({
          baseUrl: String(options.env!.ANTHROPIC_BASE_URL),
          token: String(options.env!.ANTHROPIC_API_KEY),
        });
        yield { type: 'result', subtype: 'success', is_error: isError, result: 'done', session_id: 's' } as never;
      })();
  const run = (
    credit: ApiCreditProxy,
    spend: ApiCreditSpend,
    caps: { jobUsd: number; dayUsd: number },
    query: SdkQuery,
    today: () => string = () => DAY1,
  ) =>
    createClaudeSdkRunner({ credit, caps, spend, today, timeoutMs: 20_000, env: { PATH: '/usr/bin' }, query })(
      '/tmp/wt',
      'p',
      new AbortController().signal,
    );
  const send = async (to: { baseUrl: string; token: string }) => {
    const res = await ask(to);
    await res.text();
    return res.status;
  };

  it('two jobs at once, in two processes on one database, stay inside it together', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-b603-'));
    const dbs = [0, 1].map(() => new DatabaseSync(join(dir, 'nerv.db'), { timeout: 5000 }));
    closers.push(() => {
      for (const db of dbs) db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const { proxy, paid } = await setup();
    const spends = dbs.map((db) => new ApiCreditSpend(db));
    const caps = { jobUsd: 3, dayUsd: 5 };
    // Each job tries four requests at once.
    const four = job((to) => Promise.all([send(to), send(to), send(to), send(to)]));
    const ended = await Promise.all(spends.map((spend) => run(proxy, spend, caps, four)));
    assert.equal(paid.length, 3, '2 in the first ($3), 1 in the second (the $2 left)');
    const total = ended.reduce((sum, e) => sum + e.costUsd, 0);
    assert.ok(total <= 5, String(total));
    assert.equal(spends[0]!.spentOn(DAY1), Math.round(total * 1e6) / 1e6);
  });

  it('two processes that look at the same moment never both take what is left', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-b603-'));
    const [a, b] = [0, 1].map(() => new DatabaseSync(join(dir, 'nerv.db'), { timeout: 0 })) as [
      DatabaseSync,
      DatabaseSync,
    ];
    closers.push(() => {
      a.close();
      b.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const first = new ApiCreditSpend(a);
    const second = new ApiCreditSpend(b);
    first.atomically(() => {
      assert.equal(first.spentOn(DAY1), 0);
      assert.throws(() => second.atomically(() => second.reserve(DAY1, 5)), /locked|busy/);
      first.reserve(DAY1, 5);
    });
    assert.equal(second.spentOn(DAY1), 5);
  });

  it('dates a request by its end: a job over midnight spends on both days', async () => {
    let day = DAY1;
    const { proxy, paid, release } = await setup(whole, { held: true });
    const db = new DatabaseSync(':memory:');
    const spend = new ApiCreditSpend(db);
    const out = await run(
      proxy,
      spend,
      { jobUsd: 4, dayUsd: 5 },
      job(async (to) => {
        const before = send(to);
        await until(() => paid.length === 1);
        release();
        await before;
        // Asked before midnight, answered after it.
        const over = send(to);
        await until(() => paid.length === 2);
        day = DAY2;
        release();
        await over;
      }),
      () => day,
    );
    assert.equal(out.costUsd, 2 * COST);
    assert.equal(spend.spentOn(DAY1), COST);
    assert.equal(spend.spentOn(DAY2), COST);
  });

  it('after midnight a running job is held to the new day', async () => {
    let day = DAY1;
    const { proxy, paid } = await setup();
    const spend = new ApiCreditSpend(new DatabaseSync(':memory:'));
    let status = 0;
    const out = await run(
      proxy,
      spend,
      { jobUsd: 4, dayUsd: 5 },
      job(async (to) => {
        await send(to);
        day = DAY2;
        // Meanwhile others spent $4.50 of the new day.
        spend.settle(spend.reserve(DAY2, 4.5), 4.5);
        status = await send(to);
      }, true),
      () => day,
    );
    assert.equal(status, 400);
    assert.equal(paid.length, 1);
    assert.match(out.testSummary, /daily API-credit cap of \$5\.00/);
    assert.equal(out.reachedLimit, undefined, 'the day says nothing about the job');
    assert.equal(spend.spentOn(DAY2), 4.5);
  });

  it('a job of yesterday that may still run counts today; one from a crash does not for ever', () => {
    const db = new DatabaseSync(':memory:');
    const spend = new ApiCreditSpend(db, () => false);
    spend.reserve(DAY1, 2);
    assert.equal(spend.spentOn(DAY1), 2);
    assert.equal(spend.spentOn(DAY2), 2, 'just before midnight');
    db.prepare('UPDATE api_credit_spend SET at = ?').run(new Date(Date.now() - 61 * 60_000).toISOString());
    assert.equal(spend.spentOn(DAY1), 2, 'its own day keeps it: what it used is unknown');
    assert.equal(spend.spentOn(DAY2), 0, 'no job runs that long');
  });

  it('a job stopped by a request that did not fit says so, as one that reached its limit', async () => {
    const { proxy } = await setup();
    const spend = new ApiCreditSpend(new DatabaseSync(':memory:'));
    const caps = { jobUsd: 1.5, dayUsd: 5 };
    const twice = async (to: { baseUrl: string; token: string }) => {
      await send(to);
      await send(to);
    };
    const thrown: SdkQuery = (call) =>
      (async function* () {
        yield* job(twice, true)(call);
        throw new Error('Claude Code process exited with code 1');
      })();
    for (const query of [job(twice, true), thrown]) {
      const out = await run(proxy, spend, caps, query);
      assert.match(out.testSummary, /Stopped: .*may cost up to \$1\.0\d.*\$0\.46 is left/);
      assert.equal(out.testPassed, false);
      assert.equal(out.reachedLimit, true);
      assert.equal(out.costUsd, COST);
    }
    assert.equal(spend.spentOn(DAY1), 2 * COST);
  });

  it('gives the CLI an answer limit of a quarter of the budget, as its own (128,000 tokens) fits in no $1 job', async () => {
    const { proxy } = await setup();
    const limits: unknown[] = [];
    const query: SdkQuery = (call) => {
      limits.push(call.options.env!.CLAUDE_CODE_MAX_OUTPUT_TOKENS);
      return job(async () => {})(call);
    };
    for (const jobUsd of [0.1, 1, 5])
      await run(proxy, new ApiCreditSpend(new DatabaseSync(':memory:')), { jobUsd, dayUsd: 5 }, query);
    assert.deepEqual(limits, ['8000', '25000', '64000']);
  });

  it('a job that ends with a result waits for the requests still running', async () => {
    const { proxy, paid, release } = await setup(whole, { held: true });
    const spend = new ApiCreditSpend(new DatabaseSync(':memory:'));
    const out = await run(
      proxy,
      spend,
      { jobUsd: 2, dayUsd: 5 },
      job(async (to) => {
        void send(to);
        await until(() => paid.length === 1);
        setTimeout(release, 50);
      }),
    );
    assert.equal(out.costUsd, COST);
    assert.equal(spend.spentOn(DAY1), COST);
  });
});
