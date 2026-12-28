// F-011-T20: a panel asks one question by the cloud route, and the base's own setting stays. The first tests ask the
// panel link with a stand-in chat; the next ones run a real Runtime with two stand-in models. Invented data, no real call.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeNativeTLS, NativeAuth } from '../src/native-auth.ts';
import { makePanelServer } from '../src/panel-server.ts';
import { ProcessClient } from '../src/process-client.ts';
import { routed } from '../src/route-decision.ts';
import type { ChatReply, StoreApi } from '../src/runtime-api.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

type Chat = NonNullable<StoreApi['chat']>;
type Stop = NonNullable<NonNullable<Parameters<Chat>[2]>['stop']>;
const CLOUD = 'claude-haiku-5-5';

async function link(t: TestContext, store: StoreApi) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-panel-route-'));
  const tls = initializeNativeTLS(home);
  const auth = new NativeAuth(home);
  const settings = () => ({ language: 'en' as const, timeZone: 'Europe/Rome' });
  const server = makePanelServer(store, { auth, tls, home, settings, waitMs: 15_000 });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    auth.close();
    rmSync(home, { recursive: true, force: true });
  });
  const call = (path: string, token: string | undefined, json: unknown) =>
    new Promise<{ status: number; value: Record<string, unknown> }>((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port: (server.address() as AddressInfo).port,
          path,
          method: 'POST',
          ca: tls.cert,
          agent: false,
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        },
        (res) => {
          let data = '';
          res.on('data', (v) => (data += v));
          res.on('end', () => resolve({ status: res.statusCode!, value: JSON.parse(data) }));
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify(json));
    });
  const { ticket } = auth.issuePanel('Panel', ['ask']);
  const token = (await call('/api/pairing/claim', undefined, { ticket })).value.token as string;
  return (body: object) => call('/api/panel/ask', token, body);
}

/** Two stand-in models and a real Runtime. `models` is what the owner set beside the two routes' addresses. */
async function base(t: TestContext, cloud: object, plans: { local?: object[]; cloud?: object[] } = {}) {
  const heard = { local: [] as string[], cloud: [] as string[] };
  const serve = async (route: 'local' | 'cloud') => {
    const server = createServer((req, res) => {
      let body = '';
      req
        .on('data', (c) => (body += c))
        .on('end', () => {
          const asked = JSON.parse(body || '{}') as { messages?: { content: unknown }[] };
          const last = asked.messages?.at(-1)?.content;
          const words = typeof last === 'string' ? last : JSON.stringify(last ?? '');
          if (!words.includes('request')) return void res.writeHead(404).end('{}');
          heard[route].push(words);
          const text = JSON.stringify(plans[route]?.shift() ?? { reply: `From the ${route} model.` });
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify(
              route === 'local'
                ? { choices: [{ message: { content: text }, finish_reason: 'stop' }] }
                : {
                    id: 'msg_test',
                    type: 'message',
                    role: 'assistant',
                    model: CLOUD,
                    content: [{ type: 'text', text }],
                    stop_reason: 'end_turn',
                    stop_sequence: null,
                    usage: {
                      input_tokens: 10,
                      output_tokens: 5,
                      cache_read_input_tokens: 0,
                      cache_creation_input_tokens: 0,
                    },
                  },
            ),
          );
        });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const home = mkdtempSync(join(tmpdir(), 'nerv-route-'));
  const config = JSON.stringify({
    models: {
      local: { baseUrl: `${await serve('local')}/v1`, model: 'invented-model' },
      cloud: { provider: 'anthropic', enabled: true, model: CLOUD, monthlyLimitEur: 10, eurPerUsd: 1, ...cloud },
      roles: { misato: { route: 'local' } },
    },
  });
  writeFileSync(join(home, 'config.json'), config);
  writeFileSync(join(home, 'anthropic-key'), 'sk-ant-' + 'x'.repeat(40) + '\n', { mode: 0o600 });
  const price = { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 };
  writeFileSync(
    join(home, 'model-prices.json'),
    JSON.stringify([
      {
        route: 'cloud',
        model: CLOUD,
        currency: 'USD',
        source: 'https://provider.example/prices',
        asOf: '2026-12-01',
        ...price,
      },
    ]),
  );
  new Store(join(home, 'nerv.sqlite'), undefined, { home }).close();
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home, { cloudApi: await serve('cloud') });
  await runtime.ready();
  t.after(async () => {
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
  });
  return { runtime, heard, home, config, ask: await link(t, runtime as unknown as StoreApi) };
}

test(
  'the choice goes with that question only, and the answer says which route gave it',
  { timeout: 60_000 },
  async (t) => {
    const stops: Stop[] = [];
    const said: Partial<ChatReply>[] = [
      { reply: 'One.' },
      { reply: 'Two.' },
      { reply: 'I could not complete this request: no.', error: 'no' },
    ];
    const ask = await link(t, {
      chat: (async (_message, _conversation, options) => {
        const stop = options!.stop!;
        stops.push(stop);
        stop.answered?.(stop.route ?? 'local');
        return { sortieId: 'sortie-a', steps: [], waiting: [], ...said.shift() };
      }) as Chat,
    } as unknown as StoreApi);
    assert.deepEqual((await ask({ question: 'First?', route: 'cloud' })).value, {
      answer: 'One.',
      sortie: 'sortie-a',
      by: 'cloud',
    });
    assert.deepEqual((await ask({ question: 'Second?' })).value, { answer: 'Two.', sortie: 'sortie-a', by: 'local' });
    assert.equal((await ask({ question: 'Third?', route: 'cloud' })).value.by, undefined, 'no route gave an answer');
    assert.deepEqual(
      stops.map((s) => s.route),
      ['cloud', undefined, 'cloud'],
    );
    for (const more of [{ route: 'local' }, { route: 'cloud', model: 'x' }, { model: 'x' }])
      assert.equal((await ask({ question: 'Fourth?', ...more })).status, 400, JSON.stringify(more));
    assert.equal(stops.length, 3);
  },
);

test('one question goes to the cloud model, the next one to the local model', { timeout: 60_000 }, async (t) => {
  const b = await base(t, {});
  const first = await b.ask({ question: 'What is a relay?', route: 'cloud' });
  assert.deepEqual([first.value.answer, first.value.by], ['From the cloud model.', 'cloud']);
  assert.deepEqual([b.heard.cloud.length, b.heard.local.length], [1, 0]);
  const next = await b.ask({ question: 'What is a diode?' });
  assert.deepEqual([next.value.answer, next.value.by], ['From the local model.', 'local']);
  assert.deepEqual([b.heard.cloud.length, b.heard.local.length], [1, 1]);
  assert.equal(readFileSync(join(b.home, 'config.json'), 'utf8'), b.config, "the base's own setting stays");
});

for (const [name, cloud, en, it] of [
  ['the cloud is off', { enabled: false }, /Claude is off in NERV/, /Claude è spento in NERV/],
  ['no monthly limit', { monthlyLimitEur: undefined }, /no monthly limit/, /limite mensile/],
  ['the limit is used up', { monthlyLimitEur: 0.0000001 }, /monthly limit/, /limite del mese/],
  ['the question may not go', { categories: { question: 'deny' } }, /not allow/, /non permett/],
] as const)
  test(`${name}: the reason in plain words, and no local answer`, { timeout: 60_000 }, async (t) => {
    const b = await base(t, cloud);
    if (name === 'the limit is used up') await b.ask({ question: 'What is a relay?', route: 'cloud' });
    const sent = b.heard.cloud.length;
    const english = await b.ask({ question: 'What is the use of a diode?', route: 'cloud' });
    const italian = await b.ask({ question: 'Che cosa è un diodo e a cosa serve?', route: 'cloud' });
    assert.match(String(english.value.answer), en);
    assert.match(String(italian.value.answer), it);
    for (const { value } of [english, italian]) {
      assert.doesNotMatch(String(value.answer), /Umbilical|nerv models|Cloud route/);
      assert.equal(value.by, undefined);
    }
    assert.deepEqual([b.heard.cloud.length, b.heard.local.length], [sent, 0]);
  });

test(
  'a tool result that may not go ends it: what was done is said, no model reads it',
  { timeout: 60_000 },
  async (t) => {
    const add = { action: { tool: 'reminders.add', args: { title: 'Water the plants', due: '2099-01-01T08:00:00Z' } } };
    const b = await base(t, {}, { cloud: [add] });
    const { value } = await b.ask({ question: 'Remind me to water the plants on 1 January 2099 at 9', route: 'cloud' });
    assert.match(String(value.answer), /reminders\.add/);
    assert.match(String(value.answer), /not allow/);
    assert.deepEqual([b.heard.cloud.length, b.heard.local.length, value.by], [1, 0, undefined]);
  },
);

test('what stays on this computer is refused, not answered by the local model', { timeout: 60_000 }, async (t) => {
  const b = await base(t, { categories: { 'tool-results': 'allow' } });
  const brain = new ProcessClient(new URL('../src/brain-process.ts', import.meta.url), [b.home], 'brain', 8000);
  t.after(() => brain.close());
  const history = [{ tool: 'fleet.chat', args: {}, outcome: 'grant', result: { text: 'x' } }];
  const step = { request: 'And now?', history, language: 'en' };
  const { value } = (await brain.call('misato.step', { ...step, route: 'cloud' })) as { value: { error?: string } };
  assert.match(value.error ?? '', /stay on this computer/);
  assert.equal(b.heard.local.length, 0);
});

test('another main base is not asked: it would answer by its own route', { timeout: 60_000 }, async (t) => {
  const b = await base(t, {});
  let left = 0;
  b.runtime.setDispatch(async () => {
    left++;
    return undefined;
  });
  Object.assign(b.runtime.kaji, {
    main: async () => 'N-0002',
    bases: async () => [{ baseId: 'N-0002', name: 'Other' }],
  });
  const { value } = await b.ask({ question: 'What is a relay?', route: 'cloud' });
  assert.match(String(value.answer), /N-0002/);
  assert.deepEqual([left, b.heard.cloud.length, b.heard.local.length, value.by], [0, 0, 0, undefined]);
});

test('the record of the route says that the owner chose it for this question', () => {
  const observation = { route: 'cloud', requestedModel: CLOUD, returnedModel: CLOUD, outcome: 'ok' };
  const context = { observation } as unknown as Parameters<typeof routed>[3];
  const who = { pilot: 'Misato', sortieId: 'sortie-1' };
  assert.deepEqual(
    routed('misato.step', who, { route: 'cloud' }, context).decision?.hops.map((h) => h.reason),
    ['cloud-by-owner-choice', 'cloud-by-owner-choice'],
  );
});
