// F-011-T08: the panel link across its join: a real TLS listener and client, NERV's own Store, invented data.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { request } from 'node:https';
import { homedir, tmpdir } from 'node:os';
import type { AddressInfo, Server } from 'node:net';
import { join } from 'node:path';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { appsApi } from '../src/apps-api.ts';
import { AppRunner } from '../src/apps-launchd.ts';
import { appsPlace } from '../src/apps.ts';
import { readConfig } from '../src/config.ts';
import { initializeNativeTLS, NativeAuth } from '../src/native-auth.ts';
import { makePanelServer, panelAddress, quickAnswer } from '../src/panel-server.ts';
import { methodSchemas } from '../src/rpc-schemas.ts';
import type { ChatReply, StoreApi } from '../src/runtime-api.ts';
import { makeServer } from '../src/server.ts';
import type { PrinterReading } from '../src/printer-status.ts';
import { Store } from '../src/store.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are read field by field
type Json = Record<string, any>;
type Answer = { status: number; value: Json; protocol: string | null };
const ROOT = 'r'.repeat(32);

async function panelLink(
  t: TestContext,
  extra: Partial<StoreApi> = {},
  /** Null: the wait a real panel gets. */
  waitMs: number | null = 200,
  printer?: () => Promise<PrinterReading>,
) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-panel-'));
  const tls = initializeNativeTLS(home);
  const auth = new NativeAuth(home);
  const store = new Store(':memory:');
  const attacks: string[] = [];
  const controlled: string[] = [];
  const resumed: string[] = [];
  const server = makePanelServer(Object.assign(store as unknown as StoreApi, extra), {
    auth,
    tls,
    home,
    settings: () => ({ language: 'en', timeZone: 'Europe/Rome' }),
    onAttack: (detail) => attacks.push(detail),
    onControl: (detail) => controlled.push(detail),
    onResume: (message) => resumed.push(message),
    ...(waitMs === null ? {} : { waitMs }),
    ...(printer ? { printer } : {}),
  });
  const native = makeServer(store, ROOT, {
    tls,
    native: { auth, fingerprint: tls.fingerprint, port: 4319, webPort: 4317, panelPort: 4320 },
  });
  for (const s of [server, native]) await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  t.after(async () => {
    for (const s of [server, native]) {
      s.closeAllConnections();
      await new Promise((done) => s.close(done));
    }
    auth.close();
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  const call = (
    path: string,
    o: { method?: string; token?: string; json?: unknown; raw?: string; headers?: object; to?: Server } = {},
  ) =>
    new Promise<Answer>((resolve, reject) => {
      const payload = o.raw ?? (o.json === undefined ? undefined : JSON.stringify(o.json));
      const req = request(
        {
          hostname: '127.0.0.1',
          port: ((o.to ?? server).address() as AddressInfo).port,
          path,
          method: o.method ?? (payload === undefined ? 'GET' : 'POST'),
          ca: tls.cert,
          agent: false,
          ...(o.to ? {} : { maxVersion: 'TLSv1.2' as const }),
          headers: { ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}), ...o.headers },
        },
        (res) => {
          const protocol = (res.socket as TLSSocket).getProtocol();
          let data = '';
          res.on('data', (v) => (data += v));
          res.on('end', () => resolve({ status: res.statusCode!, value: JSON.parse(data), protocol }));
        },
      );
      req.on('error', reject);
      req.end(payload);
    });
  const pair = async (scopes: string[] = ['read', 'decide', 'ask'], label = 'Panel') => {
    const made = await call('/api/pairing/claim', { json: { ticket: auth.issuePanel(label, scopes).ticket } });
    assert.equal(made.status, 201);
    return made.value as { token: string; clientId: string; scopes: string[] };
  };
  const card = (tool: string, args: Record<string, unknown>, trust: 'trusted' | 'tainted' = 'trusted') => {
    const sortie = store.ledger.openSortie('panel-test', 'Invented request', trust);
    const asked = store.runAction(sortie, { tool, args, stage: 'prototype' });
    assert.ok(asked.approvalId, JSON.stringify(asked));
    return asked.approvalId;
  };
  const cards = async (token: string) => (await call('/api/panel/approvals', { token })).value.cards as Json[];
  const reminders = () => (store.db.prepare('SELECT count(*) AS n FROM reminders').get() as { n: number }).n;
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    ca: tls.cert,
    home,
    auth,
    store,
    attacks,
    controlled,
    resumed,
    reminders,
    native,
    call,
    pair,
    card,
    cards,
  };
}
const reminder = (title = 'Water the plants') => ({ title, due: '2099-01-01T00:00:00Z' });

test('a panel pairs once, reads the status over TLS 1.2, and approves the card it showed', async (t) => {
  const p = await panelLink(t, {
    queueHealth: () =>
      ['working', 'waiting', 'idle', 'paused', 'stopped'].map((state) => ({ state })) as ReturnType<
        NonNullable<StoreApi['queueHealth']>
      >,
  });
  const { ticket } = p.auth.issuePanel('Panel', ['decide']);
  const claimed = await p.call('/api/pairing/claim', { json: { ticket } });
  assert.equal(claimed.status, 201);
  assert.equal(claimed.protocol, 'TLSv1.2');
  assert.deepEqual(claimed.value.scopes, ['read', 'decide']);
  assert.equal((await p.call('/api/pairing/claim', { json: { ticket } })).status, 400);
  const { token, clientId } = claimed.value as { token: string; clientId: string };
  const id = p.card('reminders.add', reminder());
  const status = await p.call('/api/panel', { token });
  assert.equal(status.status, 200);
  const { ageMs, key, ...rest } = status.value;
  assert.ok(ageMs >= 0 && ageMs < 5000);
  assert.ok(key.endsInS > 29 * 86_400 && !key.soon);
  assert.deepEqual(rest, {
    v: 1,
    approvals: 1,
    queues: { running: 1, waiting: 2, stopped: 2, known: true },
    printer: null,
    printerState: null,
    usage: [],
    credit: null,
  });
  const [shown] = await p.cards(token);
  assert.deepEqual(Object.keys(shown!), ['id', 'version', 'title', 'text', 'canDecide', 'expiresInS']);
  assert.equal(shown!.id, id);
  assert.equal(shown!.canDecide, true);
  assert.match(shown!.text, /Water the plants/);
  assert.ok(shown!.version.length <= 64 && shown!.expiresInS > 0);
  const path = `/api/panel/approvals/${id}`;
  const json = { version: shown!.version, decision: 'approve' };
  assert.deepEqual((await p.call(path, { token, json })).value, { ok: true });
  assert.equal(p.reminders(), 1);
  assert.equal((await p.call(path, { token, json })).status, 409);
  assert.equal(p.reminders(), 1);
  const row = p.store.db.prepare('SELECT source FROM approvals WHERE id=?').get(id) as { source: string };
  assert.equal(row.source, `panel:${clientId}`);
  assert.match(row.source, new RegExp(methodSchemas['approvals.decide'].properties.source.pattern));
  assert.equal((await p.call('/api/panel/ask', { token, json: { question: 'Hello?' } })).status, 403);
});

test('a card that changed, expired, or was not shown is never decided', async (t) => {
  const p = await panelLink(t);
  const { token } = await p.pair();
  const id = p.card('reminders.add', reminder());
  const [shown] = await p.cards(token);
  const send = (json: unknown) => p.call(`/api/panel/approvals/${id}`, { token, json });
  assert.equal((await send({ version: '0'.repeat(64), decision: 'approve' })).status, 409);
  for (const json of [
    { decision: 'approve' },
    { version: shown!.version, decision: 'edit' },
    { version: shown!.version, decision: 'approve', useSuggestedFix: true },
  ])
    assert.equal((await send(json)).status, 400);
  const row = p.store.db.prepare('SELECT card FROM approvals WHERE id=?').get(id) as { card: string };
  p.store.db
    .prepare('UPDATE approvals SET card=? WHERE id=?')
    .run(JSON.stringify({ ...JSON.parse(row.card), args: reminder('Something else') }), id);
  assert.equal((await send({ version: shown!.version, decision: 'approve' })).status, 409);
  const [changed] = await p.cards(token);
  p.store.db.prepare('UPDATE approvals SET expires=? WHERE id=?').run('2000-01-01T00:00:00.000Z', id);
  assert.equal((await send({ version: changed!.version, decision: 'approve' })).status, 409);
  assert.equal(p.reminders(), 0);
});

test('a decision that races another, or whose action is slow, is told as the ledger has it', async (t) => {
  const p = await panelLink(t);
  const { token } = await p.pair();
  const real = p.store.decide.bind(p.store);
  const never = new Promise<never>(() => undefined);
  const during: Record<string, (id: string, ...rest: unknown[]) => unknown> = {
    changed: (id, ...rest) => {
      const row = p.store.db.prepare('SELECT card FROM approvals WHERE id=?').get(id) as { card: string };
      const card = JSON.stringify({ ...JSON.parse(row.card), heldUntil: '2098-01-01T00:00:00.000Z' });
      p.store.db.prepare('UPDATE approvals SET card=? WHERE id=?').run(card, id);
      return (real as (...a: unknown[]) => unknown)(id, ...rest);
    },
    rejectedElsewhere: (id) => (real(id, 'reject', 'dashboard'), never),
    approvedElsewhere: (id) => (real(id, 'approve', 'dashboard'), never),
    slow: (id, ...rest) => ((real as (...a: unknown[]) => unknown)(id, ...rest), never),
    stuck: () => never,
  };
  const status: Record<string, number> = {};
  for (const [name, decide] of Object.entries(during)) {
    const id = p.card('reminders.add', reminder(name));
    const shown = (await p.cards(token)).find((c) => c.id === id)!;
    p.store.decide = decide as unknown as typeof p.store.decide;
    const json = { version: shown.version, decision: 'approve' };
    status[name] = (await p.call(`/api/panel/approvals/${id}`, { token, json })).status;
    p.store.decide = real;
  }
  assert.deepEqual(status, { changed: 409, rejectedElsewhere: 409, approvedElsewhere: 409, slow: 200, stuck: 503 });
});

test('high-risk, cut and secret-bearing cards are readable and decided only in the dashboard', async (t) => {
  const p = await panelLink(t);
  const { token } = await p.pair();
  const secret = 'ghp_' + 'a1B2'.repeat(10);
  p.card('reminders.add', reminder('Long '.repeat(80)));
  p.card('reminders.add', reminder(`Key ${secret}`));
  p.card('reminders.add', reminder('Turned \u202Earound'));
  p.card('reminders.add', reminder('Escaped \u001b[8m'));
  p.card('reminders.add', reminder(`Read ${p.home}/config.json`));
  // Each reason alone, on a card that could otherwise be decided.
  for (const change of [
    { pattern: 'blue' },
    { effect: 'physical' },
    { effect: 'irreversible' },
    { outside: 'Text from outside is in the request.' },
    { tool: 'reminders.cancel' },
    { tool: 'kaji.run' },
    { tool: 'someserver.write' },
  ]) {
    const id = p.card('reminders.add', reminder());
    const row = p.store.db.prepare('SELECT card FROM approvals WHERE id=?').get(id) as { card: string };
    p.store.db
      .prepare('UPDATE approvals SET card=? WHERE id=?')
      .run(JSON.stringify({ ...JSON.parse(row.card), ...change }), id);
  }
  const cards: Json[] = [];
  // Five at a time, as the panel gets them.
  for (let page = 0; page < 3; page++) {
    const shown = await p.cards(token);
    cards.push(...shown);
    for (const c of shown) p.store.db.prepare("UPDATE approvals SET decision='edit' WHERE id=?").run(`${c.id}`);
  }
  assert.equal(cards.length, 12);
  p.store.db.prepare("UPDATE approvals SET decision=NULL WHERE decision='edit'").run();
  for (const c of cards) {
    // A new key each time: ten decisions a minute is a panel's limit.
    const { token } = await p.pair(['decide'], 'Fresh');
    assert.equal(c.canDecide, false, c.text);
    assert.ok(c.title.length <= 60 && c.text.length <= 240 && !/[\n\u202E]/.test(c.text));
    for (const decision of ['approve', 'reject'])
      assert.equal(
        (await p.call(`/api/panel/approvals/${c.id}`, { token, json: { version: c.version, decision } })).status,
        403,
      );
  }
  assert.ok(!JSON.stringify(cards).includes(secret));
  assert.equal(p.store.approvals(20).length, 12);
  assert.ok(!JSON.stringify(cards).includes(p.home));
});

test('each kind of key opens only its own listener, and a panel only its own routes', async (t) => {
  const p = await panelLink(t);
  const { token, clientId } = await p.pair();
  const companion = p.auth.claim(p.auth.issue('Mac').ticket).token;
  assert.equal((await p.call('/api/panel', { token: companion })).status, 401);
  assert.equal((await p.call('/api/panel', { token: ROOT })).status, 401);
  assert.equal((await p.call('/api/panel')).status, 401);
  assert.equal((await p.call('/api/status', { token, to: p.native })).status, 401);
  const ticket = p.auth.issuePanel('Other', ['read']).ticket;
  assert.equal((await p.call('/api/pairing/claim', { json: { ticket }, to: p.native })).status, 400);
  const mac = p.auth.issue('Mac 2').ticket;
  assert.equal((await p.call('/api/pairing/claim', { json: { ticket: mac } })).status, 400);
  for (const path of ['/', '/api/status', '/api/approvals', '/api/clients', '/api/panel?x=1', '/api/panel/'])
    assert.equal((await p.call(path, { token })).status, 403, path);
  // F-174-T72: nor does it end the terminals, here or on another listener.
  assert.equal((await p.call('/api/terminals/end', { method: 'POST', token })).status, 403);
  assert.equal((await p.call('/api/terminals/end', { method: 'POST', token, to: p.native })).status, 401);
  assert.equal((await p.call('/api/terminals/end', { method: 'POST', token: companion, to: p.native })).status, 403);
  assert.equal((await p.call('/api/panel', { token, headers: { Origin: 'https://example.com' } })).status, 403);
  const reader = await p.pair(['read'], 'Reader');
  const id = p.card('reminders.add', reminder());
  const [shown] = await p.cards(reader.token);
  assert.equal(shown!.canDecide, false);
  const json = { version: shown!.version, decision: 'approve' };
  assert.equal((await p.call(`/api/panel/approvals/${id}`, { token: reader.token, json })).status, 403);
  // Withdrawn by the existing revoke, over the existing listener.
  const listed = (await p.call('/api/clients', { token: ROOT, to: p.native })).value as unknown as { id: string }[];
  assert.ok(listed.some((c) => c.id === clientId));
  const gone = await p.call(`/api/clients/${clientId}`, { method: 'DELETE', token: ROOT, to: p.native });
  assert.equal(gone.status, 200);
  assert.equal((await p.call('/api/panel', { token })).status, 401);
});

test('only the admin makes a panel invitation, and only with known scopes', async (t) => {
  const p = await panelLink(t);
  const { token } = await p.pair();
  const ask = (json: unknown, key?: string) =>
    p.call('/api/pairing/panel-tickets', { json, to: p.native, ...(key ? { token: key } : {}) });
  assert.equal((await ask({ label: 'A', scopes: ['read'] })).status, 401);
  assert.equal((await ask({ label: 'A', scopes: ['read'] }, token)).status, 401);
  assert.equal((await ask({ label: 'A', scopes: ['admin'] }, ROOT)).status, 400);
  assert.equal((await ask({ label: '', scopes: ['read'] }, ROOT)).status, 400);
  const made = await ask({ label: 'A', scopes: ['ask'] }, ROOT);
  assert.equal(made.status, 201);
  assert.deepEqual([made.value.port, made.value.scopes], [4320, ['read', 'ask']]);
});

test('oversized, slow-to-guess and too frequent requests are refused', async (t) => {
  const p = await panelLink(t);
  const { token } = await p.pair();
  const id = p.card('reminders.add', reminder());
  const path = `/api/panel/approvals/${id}`;
  const big = JSON.stringify({ version: 'x'.repeat(2000), decision: 'approve' });
  assert.equal((await p.call(path, { token, raw: big, headers: { 'Content-Length': big.length } })).status, 413);
  // Without a length the reading stops at the limit: an error or a closed connection, never a decision.
  await p.call(path, { token, raw: big, headers: { 'Transfer-Encoding': 'chunked' } }).then(
    (r) => assert.equal(r.status, 400),
    () => undefined,
  );
  assert.equal((await p.call(path, { token, raw: 'no' })).status, 400);
  assert.equal(p.store.approvals(5).length, 1);
  for (let i = 0; i < 10; i++) assert.equal((await p.call('/api/panel', { token: 'f'.repeat(64) })).status, 401);
  assert.deepEqual(p.attacks, []);
  assert.equal((await p.call('/api/panel', { token: 'f'.repeat(64) })).status, 429);
  assert.equal(p.attacks.length, 1);
  // Past the limit not even a good ticket is looked at; it stays good.
  const { ticket } = p.auth.issuePanel('Other', ['read']);
  assert.equal((await p.call('/api/pairing/claim', { json: { ticket } })).status, 429);
  assert.ok(p.auth.claimPanel(ticket));
  // A paired panel at the same address goes on, up to its own limit.
  let last = 0;
  for (let i = 0; i < 61; i++) last = (await p.call('/api/panel', { token })).status;
  assert.equal(last, 429);
});

test('one question at a time, with a short plain answer, a later one or a 503', async (t) => {
  const asked: unknown[][] = [];
  let reply: Promise<ChatReply> = Promise.resolve({
    sortieId: 's',
    reply: `Two\nqueues run in ${homedir()}/x. ` + 'More. '.repeat(100),
    steps: [],
    waiting: [],
  });
  const p = await panelLink(t, {
    chat: (...a) => {
      asked.push(a);
      return reply;
    },
  });
  const { token, clientId } = await p.pair();
  const ask = (question: unknown) => p.call('/api/panel/ask', { token, json: { question } });
  const said = await ask('What runs?');
  assert.equal(said.status, 200);
  assert.ok(said.value.answer.startsWith('Two queues run in ~/x.') && said.value.answer.length <= 300);
  const [message, conversation, options] = asked[0]!;
  assert.equal(message, 'What runs?');
  assert.ok(clientId.replaceAll('-', '').startsWith((conversation as string).slice('panel:'.length)));
  assert.equal((options as { quoted: boolean }).quoted, true);
  for (const bad of ['', '/log full', 'x'.repeat(201)]) assert.equal((await ask(bad)).status, 400);
  assert.equal(asked.length, 1);
  assert.equal(said.value.sortie, 's');
  reply = Promise.reject(new Error('no model'));
  reply.catch(() => undefined);
  assert.equal((await ask('And now?')).status, 503);
  // Slower than the wait: a 202, one question at a time meanwhile, and the answer is there when it is ready.
  let ready!: (r: ChatReply) => void;
  reply = new Promise((done) => (ready = done));
  const [a, b] = await Promise.all([ask('First?'), ask('Second?')]);
  assert.deepEqual([a.status, b.status].sort(), [202, 429]);
  const fetchAnswer = (key = token) => p.call('/api/panel/answer', { token: key });
  assert.deepEqual((await fetchAnswer()).value, { thinking: true });
  assert.equal((await ask('Third?')).status, 429);
  const other = await p.pair(['read', 'ask'], 'Other');
  assert.equal((await fetchAnswer(other.token)).status, 404, 'an answer is only for the panel that asked');
  const reader = await p.pair(['read'], 'Reader');
  const refused = await fetchAnswer(reader.token);
  assert.deepEqual([refused.status, refused.value.error], [403, 'This panel may not do that.']);
  ready({ sortieId: 'd117a71f-ab63', reply: 'Three.', steps: [], waiting: [] });
  await reply;
  const late = await fetchAnswer();
  assert.deepEqual([late.status, late.value], [200, { answer: 'Three.', sortie: 'd117a71f' }]);
});

test('F-011-T12: a question is answered 202 after 18 seconds, and its answer is kept for ten minutes', async (t) => {
  let heard!: () => void;
  const started = new Promise<void>((done) => (heard = done));
  let ready!: (r: ChatReply) => void;
  const reply = new Promise<ChatReply>((done) => (ready = done));
  const p = await panelLink(t, { chat: () => (heard(), reply) }, null);
  const { token } = await p.pair();
  const answer = () => p.call('/api/panel/answer', { token });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  let asked: Answer | undefined;
  const asking = p.call('/api/panel/ask', { token, json: { question: 'What runs?' } }).then((a) => (asked = a));
  await started;
  t.mock.timers.tick(17_999);
  assert.equal((await answer()).status, 202);
  assert.equal(asked, undefined, 'the question itself still waits');
  t.mock.timers.tick(1);
  assert.equal((await asking).status, 202);
  t.mock.timers.tick(60_000);
  ready({ sortieId: 'd117a71f-ab63', reply: 'Three.', steps: [], waiting: [] });
  await reply;
  assert.equal((await answer()).status, 200);
  t.mock.timers.tick(10 * 60_000 - 1);
  assert.deepEqual((await answer()).value, { answer: 'Three.', sortie: 'd117a71f' });
  t.mock.timers.tick(1);
  assert.equal((await answer()).status, 404);
});

test('questions about queues and approvals are answered from the numbers, without a model', async (t) => {
  const now = { approvals: 1, queues: { running: 2, waiting: 1, stopped: 0, known: true } };
  assert.equal(quickAnswer('Quante code sono attive', now), 'Code: 2 al lavoro, 1 in attesa, 0 ferme.');
  for (const q of ['Quante code ci sono attive', 'Quante code ci sono in attesa adesso?'])
    assert.equal(quickAnswer(q, now), 'Code: 2 al lavoro, 1 in attesa, 0 ferme.', q);
  assert.equal(quickAnswer('A che punto sono le code?', now), 'Code: 2 al lavoro, 1 in attesa, 0 ferme.');
  // The Mosaico's own buttons ask these.
  for (const q of ['Cosa mi aspetta?', 'Cosa tocca a me?']) assert.equal(quickAnswer(q, now), '1 scheda aspetta te.');
  assert.equal(quickAnswer('Come va la coda?', now), 'Code: 2 al lavoro, 1 in attesa, 0 ferme.');
  assert.equal(quickAnswer('What needs me?', now), '1 card waits for you.');
  assert.equal(quickAnswer("What's waiting for me?", now), '1 card waits for you.');
  for (const other of ['Quante code sono attive e perché?', 'Ferma le code', 'Che codice ha la batteria?'])
    assert.equal(quickAnswer(other, now), undefined, other);
  let asked = 0;
  const p = await panelLink(t, {
    chat: async () => {
      asked++;
      return { sortieId: 's', reply: 'Hello.', steps: [], waiting: [] };
    },
  });
  const { token } = await p.pair();
  const ask = (question: string) => p.call('/api/panel/ask', { token, json: { question } });
  p.card('reminders.add', reminder());
  const said = await ask('Cosa mi aspetta?');
  assert.deepEqual([said.status, said.value], [200, { answer: '1 scheda aspetta te.' }]);
  assert.equal(asked, 0);
  // Old numbers are not told as current: Misato is asked.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 61_000 });
  p.store.approvals = () => {
    throw new Error('busy');
  };
  assert.deepEqual((await ask('Cosa mi aspetta?')).value, { answer: 'Hello.', sortie: 's' });
  assert.equal(asked, 1);
});

test('a quick question never drops the slow one that came in beside it', async (t) => {
  let calls = 0;
  const p = await panelLink(t, {
    chat: () => {
      calls++;
      return new Promise(() => undefined);
    },
  });
  const { token } = await p.pair();
  const ask = (question: string) => p.call('/api/panel/ask', { token, json: { question } });
  const got = await Promise.all([ask('What about the drone?'), ask('Come vanno le code?')]);
  assert.equal(got[0].status, 202);
  assert.equal((await p.call('/api/panel/answer', { token })).status, 202);
  assert.equal((await ask('Another?')).status, 429);
  assert.equal(calls, 1);
});

test('an answer that cannot be read is a 503, not a panel that waits', async (t) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a broken reply on purpose
  const p = await panelLink(t, { chat: async () => ({ sortieId: 's' }) as any });
  const { token } = await p.pair();
  assert.equal((await p.call('/api/panel/ask', { token, json: { question: 'Hello?' } })).status, 503);
});

test('a busy NERV answers with its last reading and its age', async (t) => {
  let busy = false;
  const p = await panelLink(t, {
    queueHealth: () => {
      if (busy) throw new Error(`Busy in ${homedir()}`);
      return [];
    },
  });
  const { token } = await p.pair();
  busy = true;
  const none = await p.call('/api/panel', { token });
  assert.equal(none.status, 503);
  assert.ok(!JSON.stringify(none.value).includes(homedir()));
  busy = false;
  assert.equal((await p.call('/api/panel', { token })).status, 200);
  busy = true;
  await new Promise((done) => setTimeout(done, 30));
  const old = await p.call('/api/panel', { token });
  assert.equal(old.status, 200);
  assert.ok(old.value.ageMs >= 25);
});

test('panel keys end after 30 days, a new one for the name replaces the old, and credentials from before stay', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-panel-keys-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // The file as the version before panels left it.
  const before = new DatabaseSync(join(home, 'native-auth.sqlite'));
  before.exec(
    "PRAGMA user_version=1;CREATE TABLE identity(id TEXT NOT NULL);INSERT INTO identity VALUES('old');CREATE TABLE tickets(hash TEXT PRIMARY KEY,label TEXT NOT NULL,expires INTEGER NOT NULL);CREATE TABLE clients(id TEXT PRIMARY KEY,hash TEXT UNIQUE NOT NULL,label TEXT NOT NULL,expires INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);INSERT INTO clients VALUES('mac','h','Mac',9999999999999,0);",
  );
  before.close();
  const auth = new NativeAuth(home);
  try {
    assert.equal(auth.runtimeId, 'old');
    const first = auth.claimPanel(auth.issuePanel('Panel', ['read'], 1000).ticket, 2000);
    assert.throws(() => auth.claimPanel(auth.issuePanel('Late', ['read'], 1000).ticket, 121_001));
    assert.ok(auth.panel(first.token, first.expiresAt - 1));
    assert.equal(auth.panel(first.token, first.expiresAt), undefined);
    const second = auth.claimPanel(auth.issuePanel('Panel', ['read', 'ask'], 3000).ticket, 4000);
    assert.equal(auth.panel(first.token, 5000), undefined);
    assert.deepEqual(auth.panel(second.token, 5000)?.scopes, ['read', 'ask']);
    assert.equal(auth.authenticate(second.token, 5000), false);
    assert.equal(auth.clients().length, 2);
    const version = new DatabaseSync(join(home, 'native-auth.sqlite'), { readOnly: true });
    // An earlier version refuses a higher number: after a rolled back update NERV would not start.
    assert.deepEqual({ ...version.prepare('PRAGMA user_version').get() }, { user_version: 1 });
    version.close();
  } finally {
    auth.close();
  }
});

test('the panel setting is off by default and refuses what is not a free port', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-panel-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const read = (extra: object) => {
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ port: 4317, language: 'en', timeZone: 'Europe/Rome', ...extra }),
    );
    return readConfig(home).panel;
  };
  assert.equal(read({}), undefined);
  assert.deepEqual(read({ panel: { port: 4320 } }), { port: 4320 });
  for (const panel of [null, true, {}, { port: '4320' }, { port: 80 }, { port: 4317 }, { port: 4319 }, { port: 70000 }])
    assert.throws(() => read({ panel }), /Invalid panel/, JSON.stringify(panel));
  assert.throws(() => read({ panel: { port: 4320, host: '0.0.0.0' } }), /Invalid panel/);
});

test('the listener hangs up on an address outside the home network', () => {
  for (const a of ['127.0.0.1', '10.0.0.7', '172.20.10.3', '192.168.4.9']) assert.equal(panelAddress(a), true, a);
  for (const a of ['', '8.8.8.8', '100.64.0.1', '172.32.0.1', '192.0.2.4', '::1'])
    assert.equal(panelAddress(a), false, a);
});

test('a card with a character that shows nothing is decided in the dashboard only', async (t) => {
  const p = await panelLink(t);
  const { token } = await p.pair();
  for (const unseen of ['\u{e0141}', '\ufe00', '\u3164', '\u034f', '\u2800', '\u115f', '\ufe0f', '☀\ufe0f\ufe0f']) {
    const id = p.card('reminders.add', reminder(`Water${unseen}`));
    const card = (await p.cards(token)).find((c) => c.id === id)!;
    assert.equal(card.canDecide, false, `U+${unseen.codePointAt(0)!.toString(16)}`);
    const asked = { version: card.version, decision: 'approve' };
    assert.notEqual((await p.call(`/api/panel/approvals/${id}`, { token, json: asked })).status, 200);
    p.store.decide(id, 'reject');
  }
  assert.equal(p.reminders(), 0);
  // The mark that makes an emoji a picture is no hidden text.
  p.card('reminders.add', reminder('Sun ☀\ufe0f'));
  assert.equal((await p.cards(token))[0]!.canDecide, true);
});

test('a card is decided on a panel only when each of its characters is one that surely shows', async (t) => {
  const p = await panelLink(t);
  const { token } = await p.pair();
  const decides = async (title: string) => {
    const id = p.card('reminders.add', reminder(title));
    const card = (await p.cards(token)).find((c) => c.id === id)!;
    p.store.decide(id, 'reject');
    return card.canDecide;
  };
  const unsure = [
    `Call${' '.repeat(260)}Anna`,
    'Call  Anna',
    'Call\tAnna',
    'Call\u00a0Anna',
    'Call\u3000Anna',
    'Call\n\n\nAnna',
    ...['\u{13441}', '\u{13442}', '\u{1d159}', '\u{16fe4}', '\ufffc', '\u05d0', '\u0336', '\u{1fffd}'].map(
      (c) => `Call ${c} Anna`,
    ),
  ];
  for (const title of unsure) assert.equal(await decides(title), false, JSON.stringify(title));
  for (const title of ['Più caffè: è “già” l’ora… 5 × 3 € → 40 °C ☎\ufe0f 🚁', 'Call Anna\nand Bea\n\nthen Carl'])
    assert.equal(await decides(title), true, title);
});

test('one address holds only some of the connections, and one that asks nothing is soon closed', async (t) => {
  const p = await panelLink(t);
  const { token } = await p.pair();
  const idle = await Promise.all(
    Array.from(
      { length: 16 },
      () =>
        new Promise<{ closed: boolean; end: () => void }>((resolve) => {
          const held = { closed: false, end: () => void socket.destroy() };
          const socket = tlsConnect({ host: '127.0.0.1', port: p.port, ca: p.ca }, () => resolve(held));
          socket.resume();
          socket.on('error', () => {});
          socket.on('close', () => {
            held.closed = true;
            resolve(held);
          });
        }),
    ),
  );
  const open = () => idle.filter((s) => !s.closed).length;
  // Ended here also when a check fails: the server waits for them to close.
  try {
    assert.ok(open() >= 2 && open() <= 6, `${open()} of 16 are held`);
    const from = Date.now();
    while (open() && Date.now() - from < 20_000) await new Promise((done) => setTimeout(done, 250));
    assert.equal(open(), 0, 'closed within 20 seconds');
    assert.equal((await p.call('/api/panel', { token })).status, 200);
  } finally {
    idle.forEach((s) => s.end());
  }
});

test('a panel withdrawn while it sends its decision decides nothing', async (t) => {
  const p = await panelLink(t);
  const { token, clientId } = await p.pair();
  const id = p.card('reminders.add', reminder());
  const [card] = await p.cards(token);
  const payload = JSON.stringify({ version: card!.version, decision: 'approve' });
  const status = await new Promise<number>((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: p.port,
        path: `/api/panel/approvals/${id}`,
        method: 'POST',
        ca: p.ca,
        agent: false,
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Length': payload.length },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode!);
      },
    );
    req.on('error', reject);
    req.write(payload.slice(0, 5));
    setTimeout(() => {
      p.auth.revoke(clientId);
      req.end(payload.slice(5));
    }, 200);
  });
  assert.equal(status, 401);
  assert.equal(p.reminders(), 0);
});

test('a panel with a page of its own is listed for the owner until it is withdrawn; a wrong page is ignored', async (t) => {
  const p = await panelLink(t);
  const claim = async (label: string, extra: object) => {
    const { ticket } = p.auth.issuePanel(label, ['read']);
    return p.call('/api/pairing/claim', { json: { ticket, ...extra } });
  };
  const runner = new AppRunner(appsPlace(p.home));
  const web = makeServer(p.store, ROOT, { apps: appsApi(runner, 'linux', () => p.auth.panelPages()) });
  await new Promise<void>((done) => web.listen(0, '127.0.0.1', done));
  t.after(() => (web.closeAllConnections(), new Promise((done) => web.close(done))));
  const panels = async (token = ROOT) => {
    const answer = await fetch(`http://127.0.0.1:${(web.address() as AddressInfo).port}/api/apps`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return answer.status === 200 ? ((await answer.json()) as { panels?: unknown }).panels : answer.status;
  };
  assert.deepEqual(await panels(), []);
  const wrong: object[] = [
    { name: 'mosaico-1' },
    { page: 'http://mosaico-1.local/nerv' },
    { name: 'mosaico-1', page: 'http://mosaico-2.local/nerv' },
    { name: 'mosaico-1', page: 'https://mosaico-1.local/nerv' },
    { name: 'mosaico-1', page: 'http://mosaico-1.local/nerv?x' },
    { name: 'a@example.com/', page: 'http://a@example.com/.local/nerv' },
    { name: '<b>', page: 'http://<b>.local/nerv' },
    { name: '-a', page: 'http://-a.local/nerv' },
    { name: 'a'.repeat(41), page: `http://${'a'.repeat(41)}.local/nerv` },
    { name: ['mosaico-1'], page: 'http://mosaico-1.local/nerv' },
  ];
  for (const extra of wrong) assert.equal((await claim('Wrong', extra)).status, 201, JSON.stringify(extra));
  assert.deepEqual(await panels(), []);
  const { value } = await claim('Kitchen', { name: 'mosaico-1', page: 'http://mosaico-1.local/nerv' });
  const listed = { id: value.clientId, name: 'Kitchen', host: 'mosaico-1', address: 'http://mosaico-1.local/nerv' };
  assert.deepEqual(await panels(), [listed]);
  assert.equal(await panels(value.token), 401);
  assert.deepEqual(p.auth.panelPages(value.expiresAt), []);
  assert.equal((await claim('Other', { extra: 1 })).status, 400);
  p.auth.revoke(value.clientId);
  assert.deepEqual(await panels(), []);
});

test('F-011-T09: a panel gets the printer as NERV last read it, without waiting for it', async (t) => {
  let answer: (r: PrinterReading) => void = () => {};
  const p = await panelLink(t, {}, 200, () => new Promise((done) => (answer = done)));
  const { token } = await p.pair(['read']);
  const seen = async () => {
    const { printer, printerState } = (await p.call('/api/panel', { token })).value;
    return { printer, printerState };
  };
  assert.deepEqual(await seen(), { printer: null, printerState: null });
  answer({ state: 'RUNNING', percent: 62, minutesLeft: 41 });
  await new Promise((done) => setImmediate(done));
  const { printer, printerState } = await seen();
  assert.deepEqual(printer, { percent: 62, minutes: 41 });
  assert.equal(printerState.state, 'printing');
});

/** NERV with four queues: one works, one waits, one is paused while its step finishes, one is stopped, and a removed one. */
function queues() {
  let controls = [
    { queue: 3, control: 'paused', since: '2026-12-27T08:00:00.000Z' },
    { queue: 4, control: 'stopped', since: '2026-12-27T08:00:00.000Z' },
    { queue: 5, control: 'stopped', since: '2026-12-27T08:00:00.000Z', removed: true },
  ] as ReturnType<NonNullable<StoreApi['queueControls']>>;
  const told: string[] = [];
  const store: Partial<StoreApi> = {
    queueHealth: () =>
      (['working', 'idle', 'working', 'stopped', 'stopped'] as const).map((state, i) => ({
        queue: i + 1,
        state,
        wait: 'invented-repo waits',
      })) as ReturnType<NonNullable<StoreApi['queueHealth']>>,
    queueControls: () => controls,
    queueControl: async (queue, action) => {
      told.push(`${action} ${queue}`);
      controls = controls.filter((c) => c.queue !== queue);
      if (action === 'pause' || action === 'stop')
        controls.push({
          queue: queue as number,
          control: action === 'pause' ? 'paused' : 'stopped',
          since: '2026-12-27T09:00:00.000Z',
        });
      return controls;
    },
  };
  return { store, told };
}

type Link = Awaited<ReturnType<typeof panelLink>>;
/** The number NERV gives this panel with its queues, good for one order. */
const orderOf = async (p: Link, token: string) =>
  (await p.call('/api/panel/queues', { token })).value.order as string | undefined;

test('F-011-T09: a panel pauses, stops and resumes a queue, each only with its scope', async (t) => {
  const { store, told } = queues();
  const p = await panelLink(t, store);
  const all = await p.pair(['queues', 'resume'], 'All');
  assert.deepEqual(all.scopes, ['read', 'queues', 'resume']);
  const holds = await p.pair(['queues'], 'Holds');
  const starts = await p.pair(['resume'], 'Starts');
  const before = await p.pair(['decide', 'ask'], 'Before');
  const seen = async (token: string) => (await p.call('/api/panel/queues', { token })).value;
  const { order, ...shown } = await seen(all.token);
  assert.match(order, /^[a-f0-9]{16}$/);
  assert.deepEqual(shown, {
    queues: [
      { queue: 1, state: 'running', control: null, since: null, can: ['pause', 'stop'] },
      { queue: 2, state: 'waiting', control: null, since: null, can: ['pause', 'stop'] },
      { queue: 3, state: 'running', control: 'paused', since: '2026-12-27T08:00:00.000Z', can: ['stop', 'resume'] },
      { queue: 4, state: 'stopped', control: 'stopped', since: '2026-12-27T08:00:00.000Z', can: ['resume'] },
    ],
  });
  const can = async (token: string) => (await seen(token)).queues.map((q: Json) => q.can.join());
  assert.deepEqual(await can(holds.token), ['pause,stop', 'pause,stop', 'stop', '']);
  assert.deepEqual(await can(starts.token), ['', '', 'resume', 'resume']);
  assert.deepEqual(await can(before.token), ['', '', '', '']);
  const tell = async (token: string, queue: number, action: string, control: string | null) => {
    const { queues: shown, order = 'none' } = await seen(token);
    const { since } = shown.find((q: Json) => q.queue === queue);
    return p.call(`/api/panel/queues/${queue}`, { token, json: { action, control, since, order } });
  };
  assert.equal((await tell(before.token, 1, 'pause', null)).status, 403);
  assert.equal((await tell(starts.token, 1, 'stop', null)).status, 403);
  assert.equal((await tell(holds.token, 3, 'resume', 'paused')).status, 403);
  assert.deepEqual(told, []);
  assert.deepEqual((await tell(all.token, 1, 'pause', null)).value, { ok: true });
  assert.equal((await tell(holds.token, 1, 'stop', 'paused')).status, 200);
  assert.equal((await tell(starts.token, 1, 'resume', 'stopped')).status, 200);
  assert.deepEqual(told, ['pause 1', 'stop 1', 'resume 1']);
  assert.deepEqual(p.controlled, [
    `${all.clientId}: pause of queue 1`,
    `${holds.clientId}: stop of queue 1`,
    `${starts.clientId}: resume of queue 1`,
  ]);
  // Only a resume starts work: the owner reads it in the inbox, with the panel's name.
  assert.deepEqual(p.resumed, ['Q-01 was resumed from the panel "Starts".']);
});

test('F-011-T09: an order kept from before is refused once the queue was resumed and paused again', async (t) => {
  const { store, told } = queues();
  const p = await panelLink(t, store);
  const { token } = await p.pair(['queues', 'resume']);
  const tell = async (json: object) =>
    p.call('/api/panel/queues/3', { token, json: { ...json, order: await orderOf(p, token) } });
  const old = { action: 'resume', control: 'paused', since: '2026-12-27T08:00:00.000Z' };
  assert.equal((await tell(old)).status, 200);
  assert.equal((await tell({ action: 'pause', control: null, since: null })).status, 200);
  assert.equal((await tell(old)).status, 409);
  assert.deepEqual(told, ['resume 3', 'pause 3']);
  assert.equal(p.resumed.length, 1);
  assert.equal((await tell({ ...old, since: '2026-12-27T09:00:00.000Z' })).status, 200);
  assert.equal((await tell({ action: 'pause', control: null })).status, 400);
  assert.equal((await tell({ action: 'pause', control: null, since: 7 })).status, 400);
});

test('F-011-T09: a queue changed since the panel read it, a removed one or another order changes nothing', async (t) => {
  const { store, told } = queues();
  const p = await panelLink(t, store);
  const { token } = await p.pair(['queues', 'resume']);
  const tell = async (queue: number, json: object) =>
    p.call(`/api/panel/queues/${queue}`, { token, json: { ...json, order: await orderOf(p, token) } });
  const since = '2026-12-27T08:00:00.000Z';
  // The panel shows a pause; the owner has stopped the queue since.
  assert.equal((await tell(4, { action: 'resume', control: 'paused', since })).status, 409);
  assert.equal((await tell(4, { action: 'pause', control: 'stopped', since })).status, 409);
  assert.equal((await tell(1, { action: 'resume', control: null, since: null })).status, 409);
  assert.equal((await tell(5, { action: 'resume', control: 'stopped', since })).status, 409);
  assert.equal((await tell(8, { action: 'pause', control: null, since: null })).status, 409);
  for (const json of [
    { action: 'pause', since: null },
    { action: 'remove', control: 'stopped', since },
    { action: 'pause', control: 'removed', since },
    { action: 'pause', control: null, since: null, by: 'page' },
  ])
    assert.equal((await tell(1, json)).status, 400, JSON.stringify(json));
  const next = await p.pair(['queues', 'resume'], 'Next');
  for (const queue of ['all', '0', '9', '1/next'])
    assert.equal(
      (
        await p.call(`/api/panel/queues/${queue}`, {
          token: next.token,
          json: { action: 'pause', control: null, since: null },
        })
      ).status,
      403,
      queue,
    );
  assert.deepEqual(told, []);
});

test('F-011-T17: an order sent a second time changes nothing', async (t) => {
  const { store, told } = queues();
  const p = await panelLink(t, store);
  const { token } = await p.pair(['queues', 'resume']);
  const tell = (json: unknown, queue = 1) => p.call(`/api/panel/queues/${queue}`, { token, json });
  const pause = { action: 'pause', control: null, since: null, order: await orderOf(p, token) };
  assert.equal((await tell(pause)).status, 200);
  const paused = { action: 'resume', control: 'paused', since: '2026-12-27T09:00:00.000Z' };
  assert.equal((await tell({ ...paused, order: await orderOf(p, token) })).status, 200);
  // The queue runs as when the first order came: only its number tells that this one is old.
  assert.equal((await tell(pause)).status, 409);
  assert.equal((await tell(pause, 2)).status, 409);
  // Two copies at the same moment: one counts.
  const stop = { action: 'stop', control: null, since: null, order: await orderOf(p, token) };
  const both = await Promise.all([tell(stop), tell(stop)]);
  assert.deepEqual(both.map((a) => a.status).sort(), [200, 409]);
  // A number is used by a refused order too.
  const order = await orderOf(p, token);
  assert.equal((await tell({ ...pause, order })).status, 409);
  assert.equal((await tell({ ...pause, order }, 2)).status, 409);
  assert.deepEqual(told, ['pause 1', 'resume 1', 'stop 1']);
});

test('F-011-T17: the number of another panel, an ended one or none is refused, and an older panel still sees its queues', async (t) => {
  const { store, told } = queues();
  const p = await panelLink(t, store);
  const one = await p.pair(['queues'], 'One');
  const two = await p.pair(['queues'], 'Two');
  const reads = await p.pair(['read'], 'Reads');
  const pause = { action: 'pause', control: null, since: null };
  const tell = (token: string, json: unknown) => p.call('/api/panel/queues/1', { token, json });
  const order = await orderOf(p, one.token);
  assert.equal((await tell(two.token, { ...pause, order })).status, 409);
  assert.equal((await tell(two.token, { ...pause, order: 'f'.repeat(16) })).status, 409);
  assert.equal((await tell(two.token, { ...pause, order: 7 })).status, 400);
  // The panel's own program from before F-011-T17 sends no number.
  const older = await tell(one.token, pause);
  assert.equal(older.status, 400);
  assert.match(older.value.error, /program is older/);
  assert.equal((await p.call('/api/panel/queues', { token: one.token })).value.queues.length, 4);
  assert.equal((await p.call('/api/panel', { token: one.token })).value.queues.running, 2);
  // A panel that may not order gets no number.
  assert.equal(await orderOf(p, reads.token), undefined);
  const real = Date.now();
  t.mock.method(Date, 'now', () => real + 61_000);
  assert.equal((await tell(one.token, { ...pause, order })).status, 409);
  assert.deepEqual(told, []);
  assert.equal((await tell(one.token, { ...pause, order: await orderOf(p, one.token) })).status, 200);
  assert.deepEqual(told, ['pause 1']);
});

test('F-011-T09: a NERV that does not know its queues says so, and shows no invented ones', async (t) => {
  const p = await panelLink(t, { ...queues().store, queueHealth: () => [] });
  const { token } = await p.pair(['queues', 'resume']);
  const { order, ...shown } = (await p.call('/api/panel/queues', { token })).value;
  assert.deepEqual(shown, { queues: null });
  const json = { action: 'pause', control: null, since: null, order };
  assert.equal((await p.call('/api/panel/queues/1', { token, json })).status, 409);
});

test('F-011-T09: before its first look at the queues NERV says that it does not know them, not that there are none', async (t) => {
  let looked = false;
  const { store } = queues();
  const p = await panelLink(t, { ...store, queueHealth: () => (looked ? store.queueHealth!() : []) });
  const { token } = await p.pair(['ask']);
  const seen = async () => (await p.call('/api/panel', { token })).value.queues;
  const ask = async (question: string) =>
    (await p.call('/api/panel/ask', { token, json: { question } })).value.answer as string;
  // The numbers stay: a panel of before refuses a status without them.
  assert.deepEqual(await seen(), { running: 0, waiting: 0, stopped: 0, known: false });
  assert.equal(await ask('Come va la coda?'), 'NERV non ha ancora guardato le code. Riprova tra poco.');
  assert.equal(await ask('How are the queues?'), 'NERV has not looked at its queues yet. Try again soon.');
  looked = true;
  assert.deepEqual(await seen(), { running: 2, waiting: 1, stopped: 2, known: true });
  assert.match(await ask('How are the queues?'), /^Queues: 2 running/);
});

test('F-011-T09: the panel is told in time that its key ends', async (t) => {
  const p = await panelLink(t);
  const { token } = await p.pair(['read']);
  const day = 86_400_000;
  const real = p.auth.panel.bind(p.auth);
  const after = async (days: number) => {
    p.auth.panel = (key: string) => {
      const panel = real(key);
      return panel && { ...panel, expires: panel.expires - days * day };
    };
    return (await p.call('/api/panel', { token })).value.key;
  };
  assert.equal((await after(24)).soon, false);
  const near = await after(26);
  assert.equal(near.soon, true);
  assert.ok(near.endsInS > 3 * 86_400 && near.endsInS <= 4 * 86_400);
});
