// F-250-T01: the page the owner writes from goes beside his words, here and to the main base over the signed Kaji line:
// it never counts against their 4,000 characters, never becomes a title and never hides a fixed phrase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRootKey, signRecord, unlockRootKey, type RegistryBody } from '../src/kaji.ts';
import { KAJI_FEATURES, KajiLink, signedHeaders } from '../src/kaji-link.ts';
import { createPeerHandlers } from '../src/peer-handlers.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { enrolBases } from './fixtures/enrol.ts';

const PAGE = 'Workshop · ' + 'x'.repeat(289);
const LONG = 'one long request '.repeat(300).slice(0, 3999) + '?';

/** Answers every planning turn "Planned." and keeps the requests it read. */
async function model() {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req
      .on('data', (c) => (body += c))
      .on('end', () => {
        const last = (JSON.parse(body || '{}') as { messages?: { content: string }[] }).messages?.at(-1)?.content;
        if (!last?.startsWith('{')) return void res.writeHead(404).end('{}');
        asked.push((JSON.parse(last) as { request: string }).request);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: '{"reply":"Planned."}' }, finish_reason: 'stop' }] }));
      });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    asked,
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

/** A base with one recipe and an announced update that "aspetta" and "wait" postpone. */
async function base(config: object, url?: string) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-page-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ ...config, ...(url ? { models: { local: { baseUrl: url, model: 'gemma4:12b' } } } : {}) }),
  );
  const seed = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  seed.documents.save({ title: 'Ragù', category: 'primi', body: 'Steps:\n1. Rosola.' });
  seed.close();
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  runtime.setUpdatePostpone((text) =>
    /^(aspetta|wait)$/.test(text) ? { postponed: true, reply: 'Update postponed.' } : undefined,
  );
  await runtime.ready();
  return {
    runtime,
    close: async () => {
      await runtime.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test('from a page, a request of the full length is planned, and the fixed phrases still work', async () => {
  const m = await model();
  const b = await base({}, m.url);
  const token = 'q'.repeat(32);
  const server = makeServer(b.runtime, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const say = async (message: string) =>
    (await (
      await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/chat`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ message, conversation: 'dashboard:a1', about: PAGE }),
      })
    ).json()) as { reply?: string; error?: string };
  try {
    const long = await say(LONG);
    assert.equal(long.error, undefined);
    assert.equal(long.reply, 'Planned.');
    assert.deepEqual(m.asked, [`About: ${PAGE}\n${LONG}`], 'the page and every word reach her');
    assert.equal((await say('aspetta')).reply, 'Update postponed.');
    assert.equal((await say('wait')).reply, 'Update postponed.');
    assert.match((await say('la ricetta del ragù non ha foto')).reply!, /^Ho trovato la ricetta «Ragù»/);
    assert.match((await say('cuciniamo il ragù')).reply!, /^Ragù — ingredienti/);
    assert.equal(m.asked.length, 1, 'no model reads a fixed phrase');
  } finally {
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
    await b.close();
    await m.close();
  }
});

/** NERV-02 forwards to NERV-01, a real Runtime behind the signed link; `heard` holds the bodies that crossed. */
async function twoBases(work: (o: Awaited<ReturnType<typeof setUp>>) => Promise<void>) {
  const o = await setUp();
  try {
    await work(o);
  } finally {
    await o.close();
  }
}
async function setUp() {
  const keys = () => {
    const k = generateKeyPairSync('ed25519');
    return {
      privateKey: k.privateKey,
      publicKey: k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    };
  };
  const root = unlockRootKey(createRootKey('a long test passphrase').file, 'a long test passphrase');
  const free = createServer();
  await new Promise<void>((done) => free.listen(0, '127.0.0.1', done));
  const port = (free.address() as { port: number }).port;
  await new Promise<void>((done) => free.close(() => done()));
  const [A, B] = [keys(), keys()];
  let serial = 0;
  const rec = (body: Omit<RegistryBody, 'serial' | 'issued'>) =>
    signRecord(root.privateKey, { ...body, serial: ++serial, issued: new Date().toISOString() } as RegistryBody);
  const records = [
    rec({
      kind: 'enrol',
      baseId: 'NERV-01',
      name: 'Neo Tokyo-3',
      publicKey: A.publicKey,
      address: `127.0.0.1:${port}`,
    }),
    rec({ kind: 'enrol', baseId: 'NERV-02', name: 'Tabgha', publicKey: B.publicKey, address: '127.0.0.1:1' }),
    rec({ kind: 'main', baseId: 'NERV-01' }),
  ];
  const m = await model();
  const kaji = { root: root.publicKey };
  const main = await base({ base: { id: 'NERV-01', name: 'Neo Tokyo-3' }, kaji }, m.url);
  const second = await base({ base: { id: 'NERV-02', name: 'Tabgha' }, kaji });
  // On NERV-02 no update is announced: "aspetta" is for the main base.
  second.runtime.setUpdatePostpone(() => undefined);
  for (const b of [main, second]) assert.equal(await enrolBases(b.runtime, records), 3);
  const heard: { message: string; conversation: string; about?: string }[] = [];
  const la = new KajiLink({
    baseId: 'NERV-01',
    key: A.privateKey,
    publicKey: A.publicKey,
    registry: main.runtime.kaji,
    log: () => {},
    ...createPeerHandlers({
      base: { id: 'NERV-01', name: 'Neo Tokyo-3' },
      getAoba: () => undefined,
      bases: async () => [],
      decide: async () => ({ decision: 'reject' }),
      chat: (message, conversation, about) => {
        heard.push({ message, conversation, ...(about ? { about } : {}) });
        return main.runtime.chat(message, conversation, about ? { about } : undefined);
      },
      sortie: async () => null,
      events: async () => [],
      kept: async () => [],
    }),
  });
  await la.start(60_000);
  const lb = new KajiLink({
    baseId: 'NERV-02',
    key: B.privateKey,
    publicKey: B.publicKey,
    registry: second.runtime.kaji,
    log: () => {},
  });
  second.runtime.setDispatch(async (message, conversation, forwarding, about) => {
    await forwarding({ id: 'NERV-01', name: 'Neo Tokyo-3' });
    return (await lb.chat(message, conversation, 20_000, about)) as never;
  });
  const post = async (body: object) => {
    const text = JSON.stringify(body);
    const res = await fetch(`http://127.0.0.1:${port}/kaji/chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...signedHeaders('NERV-02', B.privateKey, 'req', 'POST', '/kaji/chat', text),
      },
      body: text,
    });
    return res.status;
  };
  return {
    m,
    main: main.runtime,
    second: second.runtime,
    heard,
    post,
    close: async () => {
      await la.stop();
      await second.close();
      await main.close();
      await m.close();
    },
  };
}

test('forwarded from a page: the main base gets the page as its own field', { timeout: 60000 }, () =>
  twoBases(async ({ m, main, second, heard, post }) => {
    second.notePeerFeatures('NERV-01', [...KAJI_FEATURES]);
    const say = (message: string) => second.chat(message, 'dashboard:0a1b2c3d4e5f6a7b', { about: PAGE });
    assert.equal((await say('aspetta')).reply, 'Update postponed.');
    assert.equal((await say('wait')).reply, 'Update postponed.');
    assert.match((await say('cuciniamo il ragù')).reply!, /^Ragù — ingredienti/);
    assert.equal(m.asked.length, 0, 'no model reads a fixed phrase');
    const long = await say(LONG);
    assert.equal(long.error, undefined);
    assert.equal(long.reply, 'Planned.');
    assert.deepEqual(m.asked, [`About: ${PAGE}\n${LONG}`]);
    assert.deepEqual(
      (await main.sorties()).map((s) => s.title),
      [LONG.slice(0, 500)],
      'the title there is his words',
    );
    // One conversation of a page is one conversation there: its next turn has the one before, another page's has not.
    assert.equal(new Set(heard.map((h) => h.conversation)).size, 1);
    assert.equal((await main.chatHistory(heard[0]!.conversation)).length, 1);
    await second.chat('and then?', 'dashboard:ffffffffffffffff', { about: PAGE });
    assert.notEqual(heard.at(-1)!.conversation, heard[0]!.conversation);
    // What a base may send: the same one line as POST /api/chat; a refused one runs nothing.
    const before = heard.length;
    for (const about of ['', 7, 'two\nlines', 'x'.repeat(301)]) assert.equal(await post({ message: 'x', about }), 400);
    for (const conversation of ['dashboard:A', 'dashboard:', 'telegram:1', 'kaji:nerv-03'])
      assert.equal(await post({ message: 'x', conversation }), 400);
    assert.equal(heard.length, before);
  }),
);

test('a main base that does not take the page as a field gets the text it always got', { timeout: 60000 }, () =>
  twoBases(async ({ second, heard }) => {
    await second.chat('what is this?', 'dashboard:a1', { about: 'Dashboard' });
    await second.chat(LONG, 'dashboard:a1', { about: PAGE });
    assert.deepEqual(heard, [
      { message: 'About: Dashboard\nwhat is this?', conversation: 'kaji:nerv-02' },
      { message: LONG, conversation: 'kaji:nerv-02' },
    ]);
  }),
);
