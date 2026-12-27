// F-011-T18: a panel takes back its own open question. The first tests ask the panel link with a stand-in chat; the last
// ones run a real Runtime whose model is still thinking when the question is stopped. Invented data.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { request } from 'node:https';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeNativeTLS, NativeAuth } from '../src/native-auth.ts';
import { makePanelServer } from '../src/panel-server.ts';
import { PanelQuestion } from '../src/panel-question.ts';
import type { ChatReply, StoreApi } from '../src/runtime-api.ts';
import { readConfig } from '../src/config.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

type Chat = NonNullable<StoreApi['chat']>;
type Stop = NonNullable<NonNullable<Parameters<Chat>[2]>['stop']>;
const until = async (what: string, ok: () => unknown) => {
  for (const end = Date.now() + 15_000; !(await ok());) {
    assert.ok(Date.now() < end, `in time: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

async function link(t: TestContext, store: StoreApi) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-panel-stop-'));
  const tls = initializeNativeTLS(home);
  const auth = new NativeAuth(home);
  const server = makePanelServer(store, {
    auth,
    tls,
    home,
    settings: () => ({ language: 'en', timeZone: 'Europe/Rome' }),
    waitMs: 50,
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    auth.close();
    rmSync(home, { recursive: true, force: true });
  });
  const call = (path: string, token: string | undefined, json?: unknown) =>
    new Promise<{ status: number; value: Record<string, unknown> }>((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port: (server.address() as AddressInfo).port,
          path,
          method: json === undefined ? 'GET' : 'POST',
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
      req.end(json === undefined ? undefined : JSON.stringify(json));
    });
  const pair = async (scopes: string[], label: string) =>
    (await call('/api/pairing/claim', undefined, { ticket: auth.issuePanel(label, scopes).ticket })).value
      .token as string;
  return { call, pair };
}

/** A chat whose answers the test gives, and the sorties that were speared. */
function standIn() {
  const asked: { stop: Stop; answer: (reply: string) => void }[] = [];
  const speared: string[] = [];
  let fails = false;
  const store = {
    chat: ((_message, _conversation, options) =>
      new Promise<ChatReply>((done) => {
        asked.push({
          stop: options!.stop!,
          answer: (reply) => done({ sortieId: `sortie-${asked.length}`, reply, steps: [], waiting: [] }),
        });
      })) as Chat,
    spear: (id: string) => {
      if (fails) throw new Error('busy');
      speared.push(id);
      return { revoked: 0, stoodDown: 0, happened: [] };
    },
  } as unknown as StoreApi;
  return { store, asked, speared, fail: (on: boolean) => (fails = on) };
}

test(
  'a panel stops its own open question, whose answer never shows, not even under the next one',
  { timeout: 60_000 },
  async (t) => {
    const s = standIn();
    const p = await link(t, s.store);
    const token = await p.pair(['ask'], 'Panel');
    const stop = () => p.call('/api/panel/stop', token, {});
    assert.equal((await stop()).status, 404, 'nothing was asked');
    assert.equal((await p.call('/api/panel/ask', token, { question: 'First?' })).status, 202);
    s.asked[0]!.stop.opened('sortie-a');
    assert.deepEqual(await stop(), { status: 200, value: { ok: true } });
    assert.deepEqual([s.speared, s.asked[0]!.stop.signal.aborted], [['sortie-a'], true]);
    assert.equal((await p.call('/api/panel/answer', token)).status, 404);
    assert.equal((await stop()).status, 404, 'only once');
    assert.equal((await p.call('/api/panel/ask', token, { question: 'Second?' })).status, 202, 'free for the next one');
    s.asked[0]!.answer('Late.');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual((await p.call('/api/panel/answer', token)).value, { thinking: true });
    s.asked[1]!.answer('Here.');
    await until('the second answer', async () => (await p.call('/api/panel/answer', token)).status === 200);
    assert.equal((await p.call('/api/panel/answer', token)).value.answer, 'Here.');
    assert.equal((await stop()).status, 404, 'an answered question is not open');
    assert.deepEqual(s.speared, ['sortie-a']);
  },
);

test('the request that asked never brings the answer to another question', { timeout: 60_000 }, async (t) => {
  const s = standIn();
  const p = await link(t, s.store);
  const token = await p.pair(['ask'], 'Panel');
  const first = p.call('/api/panel/ask', token, { question: 'First?' });
  await until('the first question', () => s.asked.length === 1);
  assert.equal((await p.call('/api/panel/stop', token, {})).status, 200);
  const second = p.call('/api/panel/ask', token, { question: 'Second?' });
  await until('the second question', () => s.asked.length === 2);
  s.asked[1]!.answer('For the second.');
  assert.equal((await second).value.answer, 'For the second.');
  assert.deepEqual([(await first).status, (await first).value.answer], [404, undefined]);
});

test(
  'only its own question, only with the right to ask, and nothing else can be named',
  { timeout: 60_000 },
  async (t) => {
    const s = standIn();
    const p = await link(t, s.store);
    const [mine, other, reader] = [
      await p.pair(['ask'], 'Mine'),
      await p.pair(['ask'], 'Other'),
      await p.pair(['read', 'decide'], 'Reader'),
    ];
    await p.call('/api/panel/ask', mine, { question: 'Mine?' });
    s.asked[0]!.stop.opened('sortie-a');
    assert.equal((await p.call('/api/panel/stop', other, {})).status, 404);
    assert.equal((await p.call('/api/panel/stop', reader, {})).status, 403);
    assert.equal((await p.call('/api/panel/stop', undefined, {})).status, 401);
    for (const json of [{ id: 'sortie-b' }, { all: true }, []])
      assert.equal((await p.call('/api/panel/stop', mine, json)).status, 400, JSON.stringify(json));
    assert.deepEqual([s.speared, s.asked[0]!.stop.signal.aborted], [[], false]);
    s.fail(true);
    assert.equal((await p.call('/api/panel/stop', mine, {})).status, 503);
    assert.equal(s.asked[0]!.stop.signal.aborted, false, 'not stopped, and not said to be');
    assert.equal((await p.call('/api/panel/answer', mine)).status, 202);
  },
);

/** A real Runtime whose model waits for the test before each planning answer. */
async function thinking(t: TestContext) {
  const waiting: ServerResponse[] = [];
  const heard: string[] = [];
  let hungUp = 0;
  const model = createServer((req, res) => {
    let body = '';
    req
      .on('data', (c) => (body += c))
      .on('end', () => {
        const last = (JSON.parse(body || '{}') as { messages?: { content: string }[] }).messages?.at(-1)?.content;
        if (!last?.startsWith('{')) return void res.writeHead(404).end('{}');
        heard.push(body);
        waiting.push(res);
        res.on('close', () => {
          if (res.writableEnded) return;
          hungUp++;
          waiting.splice(waiting.indexOf(res), 1);
        });
      });
  });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  const home = mkdtempSync(join(tmpdir(), 'nerv-stop-'));
  const url = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ models: { local: { baseUrl: url, model: 'invented-model' } } }),
  );
  new Store(join(home, 'nerv.sqlite'), undefined, { home }).close();
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  await runtime.ready();
  t.after(async () => {
    await runtime.close();
    model.closeAllConnections();
    await new Promise((done) => model.close(done));
    rmSync(home, { recursive: true, force: true });
  });
  const say = (plan: object) => {
    const res = waiting.shift()!;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) }, finish_reason: 'stop' }] }));
  };
  return { runtime, home, waiting, say, heard, turns: () => heard.length, hungUp: () => hungUp };
}

test(
  'a model still thinking when its question is stopped: hung up at once, nothing recorded, no word of it later',
  { timeout: 60_000 },
  async (t) => {
    const { runtime, waiting, say, heard, turns, hungUp } = await thinking(t);
    const ended: ChatReply[] = [];
    const chat = runtime.chat.bind(runtime);
    const store = new Proxy(runtime as unknown as StoreApi, {
      get: (target, key) =>
        key === 'chat'
          ? async (...a: Parameters<Chat>) => {
              const said = await chat(...a);
              ended.push(said);
              return said;
            }
          : typeof Reflect.get(target, key) === 'function'
            ? (Reflect.get(target, key) as () => unknown).bind(target)
            : Reflect.get(target, key),
    });
    const p = await link(t, store);
    const token = await p.pair(['ask'], 'Panel');
    assert.equal((await p.call('/api/panel/ask', token, { question: 'Remind me to water the plants' })).status, 202);
    await until('the model thinks', () => waiting.length);
    assert.equal((await p.call('/api/panel/stop', token, {})).status, 200);
    const [sortie] = await runtime.sorties(5);
    assert.equal(sortie!.status, 'revoked');
    await until('the chat ends, without the model', () => ended.length);
    assert.deepEqual([turns(), hungUp()], [1, 1], 'the model is let go, and not asked again');
    assert.equal((await runtime.reminderPage()).items.length, 0);
    assert.equal((await runtime.approvals()).length, 0);
    const kinds = (await runtime.events(sortie!.id)).map((e) => e.kind);
    assert.ok(kinds.includes('spear') && !kinds.includes('misato.reply'), kinds.join());
    // And the next question is an ordinary one.
    assert.equal((await p.call('/api/panel/ask', token, { question: 'What is a relay?' })).status, 202);
    await until('the next question', () => waiting.length);
    assert.ok(heard[0]!.includes('water the plants') && !heard[1]!.includes('water the plants'), 'nor told of it');
    say({ reply: 'A switch.' });
    await until('its answer', async () => (await p.call('/api/panel/answer', token)).status === 200);
    assert.equal((await p.call('/api/panel/answer', token)).value.answer, 'A switch.');
  },
);

test('a question that waits for its turn is stopped before it starts', { timeout: 60_000 }, async (t) => {
  const { runtime, waiting, say, turns } = await thinking(t);
  const p = await link(t, runtime as unknown as StoreApi);
  const token = await p.pair(['ask'], 'Panel');
  const before = runtime.chat('What is a relay?', 'cli');
  await until('another conversation is at it', () => waiting.length);
  assert.equal((await p.call('/api/panel/ask', token, { question: 'Remind me to water the plants' })).status, 202);
  assert.equal((await p.call('/api/panel/stop', token, {})).status, 200);
  say({ reply: 'A switch.' });
  assert.equal((await before).reply, 'A switch.');
  await until('nothing waits', () => {
    const q = runtime.queueStatus();
    return !q.running.length && !q.queued.length;
  });
  assert.deepEqual([turns(), (await runtime.sorties(5)).length], [1, 1]);
});

test(
  'taking a question back is no judgement of the pilot who advised on it; an ordinary stop still is',
  { timeout: 60_000 },
  async (t) => {
    const { runtime, home, waiting, say } = await thinking(t);
    const p = await link(t, runtime as unknown as StoreApi);
    const token = await p.pair(['ask'], 'Panel');
    const coder = { id: 'coder', name: 'Coder', domain: 'code', keywords: ['code'], model: 'm', parent: 'generic' };
    const advised = async () => {
      await until('the model thinks', () => waiting.length);
      const [sortie] = await runtime.sorties(1);
      const payload = { advice: 'Check tests.', model: 'm', pilot: { id: 'coder', name: 'Coder', why: 'keywords' } };
      await runtime.nervous.call('misato.note', { sortieId: sortie!.id, kind: 'misato.consult', payload });
      return sortie!.id;
    };
    assert.equal((await p.call('/api/panel/ask', token, { question: 'What is a relay?' })).status, 202);
    const misheard = await advised();
    const pilots = [{ ...coder, stage: 'production', evaClass: 'eva-02' }];
    writeFileSync(join(home, 'config.json'), JSON.stringify({ ...readConfig(home), pilots }));
    runtime.setPilots(() => readConfig(home).pilots ?? []);
    const stage = () => runtime.pilotRoster().find((x) => x.id === 'coder')!.stage;
    assert.equal((await p.call('/api/panel/stop', token, {})).status, 200);
    assert.equal((await runtime.sortie(misheard))!.status, 'revoked');
    assert.equal(stage(), 'production');
    const spear = (await runtime.events(misheard)).find((e) => e.kind === 'spear')!.payload as { reason: string };
    assert.match(spear.reason, /^The owner took the question back \(panel:/);
    assert.equal((await p.call('/api/panel/ask', token, { question: 'What is a relay?' })).status, 202);
    await runtime.spear(await advised(), 'dashboard');
    assert.equal(stage(), 'test');
  },
);

test('a request that opens another sortie while its first is stopped leaves none open', async () => {
  const mine = new PanelQuestion('What is a relay?');
  const speared: string[] = [];
  mine.stop.opened('first');
  await mine.takeBack(async (id) => {
    speared.push(id);
    await new Promise((r) => setTimeout(r, 5));
    if (id === 'first') mine.stop.opened('second');
    return null;
  }, 'panel:x');
  assert.deepEqual([speared, mine.stop.signal.aborted, mine.open], [['first', 'second'], true, false]);
});

test(
  'a question at another main base: its answer is not written here once it was taken back',
  { timeout: 60_000 },
  async (t) => {
    const { runtime } = await thinking(t);
    const base = { id: 'base-b', name: 'Base B' };
    let answer: (reply: ChatReply) => void = () => {};
    let left = false;
    runtime.setDispatch(async (_message, _conversation, sent) => {
      await sent?.(base);
      left = true;
      return new Promise<ChatReply>((done) => (answer = done));
    });
    const p = await link(t, runtime as unknown as StoreApi);
    const token = await p.pair(['ask'], 'Panel');
    assert.equal((await p.call('/api/panel/ask', token, { question: 'What is a relay?' })).status, 202);
    await until('the other base has it', () => left);
    assert.equal((await p.call('/api/panel/stop', token, {})).status, 200);
    answer({ sortieId: 'there', reply: 'A switch.', steps: [], waiting: [], base });
    const [sortie] = await runtime.sorties(1);
    const kinds = async () => (await runtime.events(sortie!.id)).map((e) => e.kind as string);
    await until('the other base answers', async () => (await kinds()).includes('kaji.answered'));
    await until('the end', () => !runtime.queueStatus().running.length);
    assert.ok(!(await kinds()).includes('misato.reply'), (await kinds()).join());
  },
);

test('what was stopped before an answer is in no later context; an answered one stays', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const ask = (text: string) => {
    const id = store.ledger.openSortie('misato', text, 'trusted');
    store.ledger.note(id, 'misato.request', { text, conversation: 'cli' });
    return id;
  };
  const answered = ask('answered');
  store.ledger.reply(answered, 'Yes.');
  store.spear(answered, 'dashboard');
  for (let i = 0; i < 4; i++) store.spear(ask('misheard'), 'panel');
  const asked = (rows: { request: string }[]) => rows.map((x) => x.request);
  assert.deepEqual(asked(store.ledger.conversation('cli')), ['answered']);
  assert.deepEqual(asked(store.ledger.exchangesBetween('2000-01-01', '2100-01-01')), ['answered']);
});
