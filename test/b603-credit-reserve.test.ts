// B-603: a paid request is sent only when the most it can cost still fits in the job's budget and in the day's. The API
// here is a stand-in on 127.0.0.1 and the key is invented: nothing is paid and nothing leaves this machine.
import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  const raws: string[] = [];
  const headers: IncomingHttpHeaders[] = [];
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
      raws.push(raw);
      headers.push(req.headers);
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
  return { proxy, paid, counted, raws, headers, release: () => waiting.splice(0).forEach((go) => go()) };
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
    assert.match(await res.text(), /may cost up to \$1\.1\d.*\$1\.00 is left of the job's API-credit cap of \$1\.00/);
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

describe('B-603 (review of #2593): only what NERV knows and can price is sent', () => {
  const send = (
    to: { baseUrl: string; token: string },
    body: string,
    headers: Record<string, string> = {},
    query = '',
  ) =>
    fetch(`${to.baseUrl}/v1/messages${query}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': to.token, ...headers },
      body,
    });
  const SMALL = { model: 'claude-sonnet-5-5', max_tokens: 100, messages: [] as unknown[] };

  it('refuses a field it does not know, by its place: the API may bill input that is not in the request', async () => {
    const { proxy, paid } = await setup();
    const grant = await proxy.grant(50);
    const user = (block: unknown) => ({ messages: [{ role: 'user', content: [block] }] });
    const TOP = 'an unknown key at the top of the request';
    const cases: [string, Record<string, unknown>][] = [
      [TOP, { thread: { type: 'continue', previous_message_id: 'msg_1' } }],
      [TOP, { thread: null }],
      [TOP, { container: 'container_1' }],
      [TOP, { compaction: { type: 'summarize' } }],
      [TOP, { resumption: { type: 'enabled' } }],
      [TOP, { service_tier: 'auto' }],
      [TOP, { fallback_credit_token: 'x' }],
      [TOP, { invented_field: 1 }],
      ['an unknown key in context_management', { context_management: { invented: 1 } }],
      ['an unknown edit in context_management.edits', { context_management: { edits: [{ type: 'invented_edit' }] } }],
      ['an unknown key in output_config', { output_config: { task_budget: { total: 1 } } }],
      ['an unknown key in messages', { messages: [{ role: 'user', content: 'a', invented: 1 }] }],
      ['an unknown block in messages.content', user({ type: 'container_upload', file_id: 'f' })],
      [
        'an unknown block in tool_result.content',
        user({ type: 'tool_result', tool_use_id: 'a', content: [{ type: 'invented_block' }] }),
      ],
      [
        'an unknown type in tool_addition.tool',
        { messages: [{ role: 'system', content: [{ type: 'tool_addition', tool: { type: 'tool_definition' } }] }] },
      ],
    ];
    for (const [name, extra] of cases) {
      const res = await send(grant, JSON.stringify({ ...SMALL, ...extra }));
      const text = await res.text();
      assert.equal(res.status, 400, name);
      assert.ok(text.includes(`${name} cannot be priced`), `${name}: ${text}`);
    }
    const proto = await send(
      grant,
      '{"model":"claude-sonnet-5-5","max_tokens":100,"messages":[],"__proto__":{"thread":1}}',
    );
    assert.match(await proto.text(), new RegExp(`${TOP} cannot be priced`));
    assert.equal(paid.length, 0);
  });

  it('refuses a key it does not know inside a part of the request, by its place', async () => {
    const { proxy, paid } = await setup();
    const grant = await proxy.grant(50);
    const block = (one: unknown) => ({ messages: [{ role: 'user', content: [one] }] });
    const tool = { name: 'a', input_schema: { type: 'object' } };
    const text = { type: 'text', text: 'a' };
    const cases: [string, Record<string, unknown>][] = [
      ['an unknown key in text', block({ ...text, invented: 1 })],
      ['an unknown key in text', { system: [{ ...text, invented: 1 }] }],
      ['an unknown key in text', block({ type: 'tool_result', tool_use_id: 'a', content: [{ ...text, invented: 1 }] })],
      ['an unknown key in text.cache_control', block({ ...text, cache_control: { type: 'ephemeral', invented: 1 } })],
      ['an unknown key in thinking', block({ type: 'thinking', thinking: 'a', signature: 'b', invented: 1 })],
      ['an unknown key in image', block({ type: 'image', source: { type: 'url', url: 'a' }, transformations: {} })],
      [
        'an unknown key in document.source',
        block({ type: 'document', source: { type: 'url', url: 'a', invented: 1 } }),
      ],
      [
        'an unknown caller in tool_use',
        block({ type: 'tool_use', id: 'a', name: 'a', input: {}, caller: { type: 'code_execution_20260120' } }),
      ],
      [
        'an unknown key in tool_addition.tool',
        block({ type: 'tool_addition', tool: { type: 'tool_reference', name: 'a', invented: 1 } }),
      ],
      ['an unknown key in tools', { tools: [{ ...tool, allowed_callers: ['code_execution_20260120'] }] }],
      [
        'an unknown key in tools.cache_control',
        { tools: [{ ...tool, cache_control: { type: 'ephemeral', invented: 1 } }] },
      ],
      ['an unknown key in tool_choice', { tool_choice: { type: 'auto', invented: 1 } }],
      ['an unknown key in thinking', { thinking: { type: 'adaptive', invented: 1 } }],
      ['an unknown key in metadata', { metadata: { invented: 1 } }],
      ['an unknown key in cache_control', { cache_control: { type: 'ephemeral', invented: 1 } }],
      [
        'an unknown key in clear_thinking_20251015',
        { context_management: { edits: [{ type: 'clear_thinking_20251015', invented: 1 }] } },
      ],
    ];
    for (const [name, extra] of cases) {
      const res = await send(grant, JSON.stringify({ ...SMALL, ...extra }));
      const said = await res.text();
      assert.equal(res.status, 400, name);
      assert.ok(said.includes(`${name} cannot be priced`), `${name}: ${said}`);
    }
    assert.equal(paid.length, 0);
  });

  it('refuses a part of another shape than the API takes', async () => {
    const { proxy, paid } = await setup();
    const grant = await proxy.grant(50);
    const image = { type: ['image'], source: { type: 'url', url: 'a' } };
    const cases: Record<string, unknown>[] = [
      { messages: { role: 'user', content: 'a' } },
      { messages: ['a'] },
      { messages: [[]] },
      { messages: [{ role: 'user', content: { type: 'container_upload' } }] },
      { messages: [{ role: 'user', content: [image] }] },
      { messages: [{ role: 'user', content: ['a'] }] },
      {
        messages: [
          { role: 'user', content: [{ type: 'document', source: { type: 'content', content: { type: 'image' } } }] },
        ],
      },
      { messages: [{ role: 'user', content: [{ type: 'tool_addition', tool: ['a'] }] }] },
      { system: { type: 'container_upload' } },
      { tools: { type: 'web_search_20260209' } },
      { tools: [{ type: ['web_search_20260209'], name: 'a' }] },
      { thinking: ['a'] },
      { output_config: ['a'] },
      { context_management: ['a'] },
      { context_management: { edits: { type: 'invented_edit' } } },
    ];
    for (const extra of cases) {
      const res = await send(grant, JSON.stringify({ ...SMALL, ...extra }));
      assert.match(await res.text(), /cannot be priced/, JSON.stringify(extra));
      assert.equal(res.status, 400);
    }
    assert.equal(paid.length, 0);
  });

  it('B-603-T04: repeats no word of what it does not know: it can be a secret or a prompt', async () => {
    const { proxy, paid } = await setup();
    const grant = await proxy.grant(50);
    const word = 'ghp_FAKEFAKEFAKE\n\u001b[31msecret words';
    const part = (one: unknown) => ({ messages: [{ role: 'user', content: [one] }] });
    const text = { type: 'text', text: 'a' };
    for (const extra of [
      { [word]: 1 },
      part({ type: word }),
      part({ ...text, [word]: 1 }),
      part({ ...text, cache_control: { [word]: 1 } }),
      part({ ...text, cache_control: { type: 'ephemeral', ttl: word } }),
      part({ type: 'tool_addition', tool: { type: word } }),
      part({ type: 'tool_use', id: 'a', name: 'a', input: {}, caller: { type: word } }),
      { tools: [{ type: word, name: 'a' }] },
      { context_management: { edits: [{ type: word }] } },
      { max_tokens: word },
      { model: word },
    ]) {
      const res = await send(grant, JSON.stringify({ ...SMALL, ...extra }));
      const said = (await res.text()) + (grant.usage().refused?.why ?? '');
      assert.equal(res.status, 400, JSON.stringify(extra));
      assert.doesNotMatch(said, /ghp_|secret|31m/, JSON.stringify(extra));
    }
    const header = await send(grant, JSON.stringify(SMALL), { 'anthropic-beta': 'ghp_FAKE' });
    const version = await send(grant, JSON.stringify(SMALL), { 'anthropic-version': 'ghp_FAKE' });
    const query = await send(grant, JSON.stringify(SMALL), {}, '?ghp_FAKE=1');
    for (const res of [header, version, query]) {
      assert.equal(res.status, 400);
      assert.doesNotMatch((await res.text()) + grant.usage().refused!.why, /ghp_/);
    }
    assert.equal(paid.length, 0);
  });

  it('B-603-T04: refuses a number the API takes no such value for: 1e999 was reserved as nothing', async () => {
    const { proxy, paid } = await setup();
    const grant = await proxy.grant(50);
    const edit = (key: string) => (v: string) =>
      `"max_tokens":100,"context_management":{"edits":[{"type":"clear_tool_uses_20250919","${key}":{"type":"input_tokens","value":${v}}}]}`;
    const places: [string, (v: string) => string][] = [
      ['max_tokens', (v) => `"max_tokens":${v}`],
      ['thinking.budget_tokens', (v) => `"max_tokens":100,"thinking":{"type":"enabled","budget_tokens":${v}}`],
      [
        'tools.max_characters',
        (v) => `"max_tokens":100,"tools":[{"type":"text_editor_20250728","name":"a","max_characters":${v}}]`,
      ],
      ['clear_tool_uses_20250919.trigger.value', edit('trigger')],
      ['clear_tool_uses_20250919.keep.value', edit('keep')],
      ['clear_tool_uses_20250919.clear_at_least.value', edit('clear_at_least')],
      ['temperature', (v) => `"max_tokens":100,"temperature":${v}`],
    ];
    for (const [name, body] of places)
      for (const v of ['1e999', '-1e999', '-1', '"100"', 'true', '[100]', '9007199254740993', '1e300', '1.5']) {
        const res = await send(grant, `{"model":"claude-sonnet-5-5","messages":[],${body(v)}}`);
        const said = await res.text();
        assert.equal(res.status, 400, `${name} ${v}`);
        assert.ok(said.includes(`${name} with this value cannot be priced`), `${name} ${v}: ${said}`);
      }
    for (const v of ['null', '128001']) {
      const res = await send(grant, `{"model":"claude-haiku-5-5","messages":[],"max_tokens":${v}}`);
      assert.match(await res.text(), /max_tokens with this value cannot be priced/, v);
    }
    // 3600 would be priced as five minutes.
    for (const ttl of ['3600', '"24h"', '["1h"]']) {
      const res = await send(
        grant,
        `{"model":"claude-sonnet-5-5","messages":[],"max_tokens":1,"cache_control":{"type":"ephemeral","ttl":${ttl}}}`,
      );
      assert.match(await res.text(), /cache_control\.ttl with this value cannot be priced/, ttl);
    }
    // Where the job's own words go: JSON would send it as null.
    const input = await send(
      grant,
      '{"model":"claude-sonnet-5-5","max_tokens":1,"messages":[{"role":"assistant","content":[{"type":"tool_use","id":"a","name":"a","input":{"n":[-1e999]}}]}]}',
    );
    assert.match(await input.text(), /a number too large to read cannot be priced/);
    assert.equal(paid.length, 0);
    assert.deepEqual(grant.usage().costUsd, 0);
  });

  it('B-603-T04: sends the largest and the smallest answer a model allows, and reserves each', async () => {
    const { proxy, paid } = await setup();
    // 128,000 answer tokens cost $1.28; the rest is the prompt.
    assert.equal((await send(await proxy.grant(1.43), JSON.stringify({ ...SMALL, max_tokens: 128_000 }))).status, 200);
    assert.equal((await send(await proxy.grant(1.2), JSON.stringify({ ...SMALL, max_tokens: 128_000 }))).status, 400);
    // 0 only writes the cache: no answer is reserved.
    assert.equal((await send(await proxy.grant(0.1), JSON.stringify({ ...SMALL, max_tokens: 0 }))).status, 200);
    assert.equal(paid.length, 2);
  });

  it('B-603-T04: refuses a tool that is named without its type, which would skip the token count', async () => {
    const { proxy, paid, counted } = await setup(whole, { count: 10 });
    const grant = await proxy.grant(50);
    for (const type of ['tool_addition', 'tool_removal']) {
      const messages = [{ role: 'system', content: [{ type, tool: { name: 'a' } }] }];
      const res = await send(grant, JSON.stringify({ ...SMALL, messages }));
      assert.match(await res.text(), new RegExp(`an unknown type in ${type}\\.tool cannot be priced`));
    }
    assert.equal(paid.length + counted.length, 0);
  });

  it('B-603-T04: says what is wrong with a type that is an object, and with parts nested without end', async () => {
    const { proxy, paid } = await setup();
    const grant = await proxy.grant(50);
    const block = (one: string) =>
      `{"model":"claude-sonnet-5-5","max_tokens":1,"messages":[{"role":"user","content":[${one}]}]}`;
    const odd = await send(grant, block('{"type":{"toString":1}}'));
    assert.equal(odd.status, 400);
    assert.match(await odd.text(), /an unknown block in messages\.content cannot be priced/);
    const deep = 20_000;
    for (const one of [
      '{"type":"tool_result","tool_use_id":"a","content":['.repeat(deep) + ']}'.repeat(deep),
      `{"type":"tool_use","id":"a","name":"a","input":${'['.repeat(deep)}${']'.repeat(deep)}}`,
    ]) {
      const res = await send(grant, block(one));
      assert.equal(res.status, 400);
      assert.match(await res.text(), /parts nested this deep cannot be priced/);
    }
    assert.equal(paid.length, 0);
  });

  it('sends every documented part it can price, what an answer gives back included', async () => {
    const { proxy, paid } = await setup(whole, { count: 10 });
    const cached = { cache_control: { type: 'ephemeral', ttl: '1h' } };
    const text = { type: 'text', text: 'a' };
    const body = {
      ...SMALL,
      system: [{ ...text, ...cached }],
      tools: [
        {
          name: 'a',
          description: 'b',
          input_schema: { type: 'object', invented: 1 },
          defer_loading: true,
          strict: true,
        },
        { type: 'text_editor_20250728', name: 'str_replace_based_edit_tool', max_characters: 5, ...cached },
      ],
      tool_choice: { type: 'tool', name: 'a', disable_parallel_tool_use: true },
      thinking: { type: 'enabled', budget_tokens: 50, display: 'omitted' },
      metadata: { user_id: 'a' },
      context_management: {
        edits: [
          { type: 'clear_thinking_20251015', keep: 'all' },
          { type: 'clear_tool_uses_20250919', trigger: { type: 'input_tokens', value: 5 }, exclude_tools: ['a'] },
        ],
      },
      messages: [
        { role: 'user', content: 'a' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'a', signature: 'b' },
            { type: 'redacted_thinking', data: 'a' },
            { ...text, citations: null },
            { type: 'tool_use', id: 'a', name: 'a', input: { type: ['x'], invented: 1 }, caller: { type: 'direct' } },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'a', is_error: false, content: [text], ...cached },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'a' } },
            { type: 'document', title: 'a', source: { type: 'content', content: 'a' }, citations: { enabled: true } },
          ],
        },
      ],
    };
    const res = await send(await proxy.grant(50), JSON.stringify(body));
    assert.equal(res.status, 200, await res.text());
    assert.deepEqual(paid, [body]);
  });

  it('refuses a beta header, an API version or an address option it does not know', async () => {
    const { proxy, paid, headers } = await setup();
    const grant = await proxy.grant(50);
    const known = 'claude-code-20250219, context-management-2025-06-27';
    const body = JSON.stringify(SMALL);
    for (const beta of ['message-threads-2026-08-12', 'invented-2027-01-01']) {
      const res = await send(grant, body, { 'anthropic-beta': `${known},${beta}` });
      assert.equal(res.status, 400, beta);
      assert.ok((await res.text()).includes('an unknown beta header cannot be priced'), beta);
    }
    const version = await send(grant, body, { 'anthropic-version': '2026-10-21' });
    assert.match(await version.text(), /an unknown API version cannot be priced/);
    const query = await send(grant, body, {}, '?beta=true&invented=1');
    assert.match(await query.text(), /an unknown address option cannot be priced/);
    assert.equal(paid.length, 0);
    const ok = await send(grant, body, { 'anthropic-beta': known, 'anthropic-version': '2023-06-01' }, '?beta=true');
    assert.equal(ok.status, 200);
    assert.equal(headers[0]!['anthropic-beta'], known);
  });

  it('refuses them for the free token count too, which is sent with the same key', async () => {
    const { proxy, counted } = await setup(whole, { count: 10 });
    const grant = await proxy.grant(1);
    const res = await fetch(`${grant.baseUrl}/v1/messages/count_tokens`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': grant.token },
      body: JSON.stringify({ model: 'claude-sonnet-5-5', messages: [], thread: { type: 'create' } }),
    });
    assert.match(await res.text(), /an unknown key at the top of the request cannot be priced/);
    assert.equal(counted.length, 0);
  });

  it('sends the request as NERV read it: a key given twice arrives once', async () => {
    const { proxy, raws } = await setup();
    const grant = await proxy.grant(50);
    const twice =
      '{"model":"claude-opus-5-5","model":"claude-sonnet-5-5","max_tokens":120000,"max_tokens":100,"messages":[]}';
    assert.equal((await send(grant, twice)).status, 200);
    assert.equal(raws[0], '{"model":"claude-sonnet-5-5","max_tokens":100,"messages":[]}');
  });

  it('asks for a token count when a tool is named, not written out: its definition can be billed again', async () => {
    const named = { type: 'tool_reference', name: 'a' };
    const messages = [
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: [named] }] },
      { role: 'system', content: [{ type: 'tool_addition', tool: named }] },
    ];
    for (const one of messages) {
      const { proxy, paid, counted } = await setup(whole, { count: 10 });
      const res = await send(await proxy.grant(1), JSON.stringify({ ...SMALL, messages: [one] }));
      assert.equal(res.status, 200);
      assert.deepEqual([paid.length, counted.length], [1, 1]);
    }
  });

  it('a stream whose last event has no count keeps the whole reservation', async () => {
    const start = event({ type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 1 } } } as never);
    const stop = event({ type: 'message_stop' });
    for (const [what, last] of [
      ['no usage', event({ type: 'message_delta', delta: { stop_reason: 'end_turn' } } as never)],
      ['usage without an answer count', event({ type: 'message_delta', usage: { input_tokens: 3 } } as never)],
      [
        'a count, then none',
        event({ type: 'message_delta', usage: { output_tokens: 5 } } as never) + event({ type: 'message_delta' }),
      ],
    ] as const) {
      const { proxy, paid } = await setup((res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(start + last + stop);
      });
      const grant = await proxy.grant(2);
      await (await ask(grant)).text();
      await grant.idle();
      assert.equal(grant.usage().cut, true, what);
      assert.equal((await ask(grant)).status, 400, what);
      assert.equal(paid.length, 1, what);
    }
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

  // F-268-T05: a step whose job the day's credit cut short waits for the credit; no other refusal says that.
  it('a request that did not fit says which limit cut the job short', async () => {
    const { proxy } = await setup();
    const caps = { jobUsd: 3, dayUsd: 5 };
    const ledger = (day: string, usd: number) => {
      const spend = new ApiCreditSpend(new DatabaseSync(':memory:'));
      spend.settle(spend.reserve(day, usd), usd);
      return spend;
    };
    const one = job(send, true);
    const cutBy = (out: { testSummary: string; cut?: string; reachedLimit?: boolean }) => {
      assert.match(out.testSummary, /Stopped: a request was not sent/);
      return [out.cut, out.reachedLimit];
    };
    assert.deepEqual(cutBy(await run(proxy, ledger(DAY1, 4.5), caps, one)), ['day', undefined], 'what was left of it');
    let today = DAY1;
    const overMidnight = job(async (to) => {
      today = DAY2;
      await send(to);
    }, true);
    assert.deepEqual(
      cutBy(await run(proxy, ledger(DAY2, 4.9), caps, overMidnight, () => today)),
      ['day', undefined],
      'the new day has no room',
    );
    const unknown = job(async (to) => void (await (await ask(to, { invented_field: 1 })).text()), true);
    assert.deepEqual(cutBy(await run(proxy, ledger(DAY1, 0.1), caps, unknown)), [undefined, undefined], 'not priced');
    assert.deepEqual(cutBy(await run(proxy, ledger(DAY1, 0), { jobUsd: 0.5, dayUsd: 5 }, one)), [undefined, true]);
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
      assert.match(out.testSummary, /Stopped: .*may cost up to \$1\.1\d.*\$0\.46 is left/);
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

  it('when the new day cannot be saved nothing more is sent; once it can, all since midnight counts on it', async () => {
    let day = DAY1;
    const { proxy, paid, release } = await setup(whole, { held: true });
    const db = new DatabaseSync(':memory:');
    const spend = new ApiCreditSpend(db);
    // As on a full disk: the rows are written and only the commit fails.
    db.exec(`PRAGMA foreign_keys = ON; CREATE TABLE room(id INTEGER PRIMARY KEY);
      CREATE TABLE needs(id INTEGER REFERENCES room(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER full AFTER INSERT ON api_credit_spend BEGIN INSERT INTO needs VALUES (1); END;`);
    db.exec('INSERT INTO room VALUES (1)');
    let refused = '';
    const out = await run(
      proxy,
      spend,
      { jobUsd: 5, dayUsd: 5 },
      job(async (to) => {
        const over = send(to);
        await until(() => paid.length === 1);
        db.exec('DELETE FROM needs; DELETE FROM room');
        day = DAY2;
        release();
        await over;
        // Answered if it was sent after all.
        setTimeout(release, 300);
        const next = await ask(to);
        refused = `${next.status} ${await next.text()}`;
        assert.equal(spend.spentOn(DAY1), 5, 'the old day keeps the whole reservation');
        db.exec('INSERT INTO room VALUES (1)');
        const sent = paid.length;
        const later = send(to);
        await until(() => paid.length > sent);
        release();
        await later;
      }),
      () => day,
    );
    assert.match(refused, /^400 .*could not save/);
    assert.equal(out.costUsd, 2 * COST);
    assert.equal(spend.spentOn(DAY1), 0);
    assert.equal(spend.spentOn(DAY2), 2 * COST);
  });

  it('a job whose request NERV did not know says which part it was', async () => {
    const { proxy } = await setup();
    const spend = new ApiCreditSpend(new DatabaseSync(':memory:'));
    const out = await run(
      proxy,
      spend,
      { jobUsd: 1, dayUsd: 5 },
      job(async (to) => void (await (await ask(to, { max_tokens: 100, new_in_2027: 1 })).text()), true),
    );
    assert.match(
      out.testSummary,
      /Stopped: a request was not sent, because an unknown key at the top of the request cannot be priced.*Claude CLI/,
    );
    assert.equal(out.reachedLimit, undefined);
    assert.equal(out.costUsd, 0);
  });
});

describe('B-603: the bundled CLI sends nothing NERV refuses (stand-in API)', () => {
  for (const model of ['claude-sonnet-5-5', 'claude-haiku-5-5'] as const)
    // No command runs in this job, so it needs no sandbox: an update of the CLI is checked on CI's Linux too.
    it(
      `${model}: a job reads a file and ends`,
      { skip: process.platform === 'win32' && 'no coding job runs on Windows (B-556)', timeout: 90_000 },
      async () => {
        const root = mkdtempSync(join(tmpdir(), 'nerv-b603-cli-'));
        const [worktree, home] = [join(root, 'wt'), join(root, 'home')];
        mkdirSync(worktree);
        mkdirSync(home);
        writeFileSync(join(worktree, 'a.txt'), 'hello from a.txt');
        closers.push(() => rmSync(root, { recursive: true, force: true }));
        const { proxy, paid } = await setup((res, body) => {
          const read = JSON.stringify(body.messages).includes('tool_result');
          const block = read
            ? { type: 'text', text: '' }
            : { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} };
          const delta = read
            ? { type: 'text_delta', text: 'done' }
            : { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: join(worktree, 'a.txt') }) };
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          const message = { id: 'm', type: 'message', role: 'assistant', model, content: [], stop_reason: null };
          res.end(
            [
              { type: 'message_start', message: { ...message, usage: { input_tokens: 10, output_tokens: 1 } } },
              { type: 'content_block_start', index: 0, content_block: block },
              { type: 'content_block_delta', index: 0, delta },
              { type: 'content_block_stop', index: 0 },
              {
                type: 'message_delta',
                delta: { stop_reason: read ? 'end_turn' : 'tool_use' },
                usage: { output_tokens: 20 },
              },
              { type: 'message_stop' },
            ]
              .map(event)
              .join(''),
          );
        });
        const out = await createClaudeSdkRunner({
          credit: proxy,
          model,
          caps: { jobUsd: 1, dayUsd: 5 },
          spend: new ApiCreditSpend(new DatabaseSync(':memory:')),
          today: () => '2026-12-24',
          timeoutMs: 80_000,
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
        })(worktree, 'Read a.txt.', new AbortController().signal);
        assert.equal(out.testPassed, true, out.testSummary);
        assert.equal(out.testSummary, 'done');
        assert.match(JSON.stringify(paid.at(-1)), /hello from a\.txt/);
      },
    );
});
