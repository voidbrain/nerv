import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer as httpServer } from 'node:http';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { Registry, createRootKey, signRecord, unlockRootKey, type RegistryBody } from '../src/kaji.ts';
import { clearDrain, drainUpdating, requestDrain } from '../src/eva-jobs.ts';
import { KajiLink, sanitizeRelay, signedHeaders, type RegistryPort } from '../src/kaji-link.ts';
import { TelegramApi, TelegramChannel, decisionText } from '../src/telegram.ts';
import type { StoreApi } from '../src/runtime.ts';
import { enrolBases } from './fixtures/enrol.ts';
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(check: () => boolean | Promise<boolean>, ms = 10000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out');
    await wait(25);
  }
}
/** B-329: a port kept bound (every connection dropped, as a closed port refuses) until the test's own listener needs
 * it, so no other test's server can take it in between. */
const heldPort = async () => {
  const s = createServer((socket) => socket.destroy());
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  return {
    port: (s.address() as { port: number }).port,
    release: () => new Promise<void>((d) => (s.listening ? s.close(() => d()) : d())),
  };
};
const keys = () => {
  const k = generateKeyPairSync('ed25519');
  return {
    privateKey: k.privateKey,
    publicKey: k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
};
const root = (() => {
  const f = createRootKey('a long test passphrase');
  return unlockRootKey(f.file, 'a long test passphrase');
})();
let serial = 0;
const rec = (body: Omit<RegistryBody, 'serial' | 'issued'>) =>
  signRecord(root.privateKey, { ...body, serial: ++serial, issued: new Date().toISOString() } as RegistryBody);
const port = (reg: Registry): RegistryPort => ({
  bases: async () => reg.bases(),
  records: async () => reg.records(),
  add: async (rs) => {
    let n = 0;
    for (const r of rs) {
      try {
        if (reg.add(r) === 'added') n++;
      } catch {
        /* dropped */
      }
    }
    return n;
  },
  seen: async (u) => reg.seen(u),
  lastSeen: async () => reg.lastSeen(),
  main: async () => reg.main(),
});
const OWNER = 1204560898;
/** A loopback Bot API that records what was sent and serves queued updates. */
async function fakeBot(token: string) {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const updates: object[] = [];
  let next = 1;
  const s = httpServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', async () => {
        const m = /^\/bot([^/]+)\/(\w+)$/.exec(req.url ?? '');
        res.setHeader('content-type', 'application/json');
        if (!m || m[1] !== token) {
          res.statusCode = 401;
          res.end('{"ok":false}');
          return;
        }
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        calls.push({ method: m[2]!, body });
        if (m[2] === 'getUpdates') {
          const from = (body.offset as number | undefined) ?? 0;
          for (
            let i = 0;
            i < 10 && !updates.some((u) => (u as { update_id: number }).update_id >= from) && body.timeout;
            i++
          )
            await wait(30);
          res.end(
            JSON.stringify({ ok: true, result: updates.filter((u) => (u as { update_id: number }).update_id >= from) }),
          );
          return;
        }
        res.end(JSON.stringify({ ok: true, result: { message_id: calls.length } }));
      });
  });
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  return {
    calls,
    base: `http://127.0.0.1:${(s.address() as { port: number }).port}`,
    sent: () =>
      calls
        .filter((c) => c.method === 'sendMessage')
        .map((c) => c.body as { text: string; reply_markup?: { inline_keyboard: { callback_data: string }[][] } }),
    text: (text: string) =>
      updates.push({
        update_id: next++,
        message: {
          date: Math.floor(Date.now() / 1000),
          text,
          chat: { id: OWNER, type: 'private' },
          from: { id: OWNER },
        },
      }),
    tap: (data: string, rows: unknown) =>
      updates.push({
        update_id: next++,
        callback_query: {
          id: 'q' + next,
          data,
          from: { id: OWNER },
          message: { message_id: 7, chat: { id: OWNER }, reply_markup: { inline_keyboard: rows } },
        },
      }),
    close: () =>
      new Promise<void>((d) => {
        s.close(() => d());
        s.closeAllConnections();
      }),
  };
}
test("the main base is the owner's signed choice: newest wins, a revoked base is no main base, and bases() never mistakes it for an enrolment", () => {
  const st = new Store(':memory:');
  const reg = new Registry(st.db, root.publicKey);
  const A = keys(),
    B = keys();
  try {
    reg.add(
      rec({ kind: 'enrol', baseId: 'NERV-01', name: 'Neo Tokyo-3', publicKey: A.publicKey, address: '100.64.0.1' }),
    );
    reg.add(rec({ kind: 'enrol', baseId: 'NERV-02', name: 'Tabgha', publicKey: B.publicKey, address: '100.64.0.2' }));
    assert.equal(reg.main(), undefined, 'no election: unset until the owner names one');
    reg.add(rec({ kind: 'main', baseId: 'NERV-02' }));
    reg.add(rec({ kind: 'main', baseId: 'NERV-01' }));
    assert.equal(reg.main(), 'NERV-01', 'the newest record wins');
    assert.deepEqual(
      reg.bases().map((b) => b.baseId),
      ['NERV-01', 'NERV-02'],
    );
    reg.add(rec({ kind: 'revoke', baseId: 'NERV-01', publicKey: A.publicKey }));
    assert.equal(reg.main(), undefined, 'a revoked base is no main base');
    assert.throws(
      () =>
        reg.add(
          signRecord(keys().privateKey, {
            kind: 'main',
            serial: 99,
            baseId: 'NERV-02',
            issued: new Date().toISOString(),
          }),
        ),
      /not signed by your Key/,
    );
  } finally {
    st.close();
  }
  assert.deepEqual(
    sanitizeRelay({ text: 'hi', cards: [{ id: '0'.repeat(8) + '-0000-4000-8000-' + '0'.repeat(12), label: '1' }] })!
      .cards.length,
    1,
  );
  for (const bad of [
    { text: '' },
    { text: 'x'.repeat(4000) },
    { text: 'x', cards: [{ id: 'not-a-uuid', label: '' }] },
    { text: 'x', cards: [{ id: '0'.repeat(8) + '-0000-4000-8000-' + '0'.repeat(12), label: 'x'.repeat(21) }] },
  ])
    assert.equal(sanitizeRelay(bad), undefined);
});
test(
  "one channel: while the main base is online the other base's bot is quiet, its card reaches the owner through Aoba, a tap there decides it on that base; when the main base is gone its own bot speaks again",
  { timeout: 40000 },
  async () => {
    const A = keys(),
      B = keys();
    const heldA = await heldPort(),
      heldB = await heldPort();
    const pa = heldA.port,
      pb = heldB.port;
    const linkLog: string[] = [];
    const homeA = mkdtempSync(join(tmpdir(), 'nerv-one-a-')),
      homeB = mkdtempSync(join(tmpdir(), 'nerv-one-b-'));
    const sa = new Store(join(homeA, 'nerv.sqlite')),
      sb = new Store(join(homeB, 'nerv.sqlite'));
    const ra = new Registry(sa.db, root.publicKey),
      rb = new Registry(sb.db, root.publicKey);
    for (const r of [
      rec({
        kind: 'enrol',
        baseId: 'NERV-01',
        name: 'Neo Tokyo-3',
        publicKey: A.publicKey,
        address: `127.0.0.1:${pa}`,
      }),
      rec({ kind: 'enrol', baseId: 'NERV-02', name: 'Tabgha', publicKey: B.publicKey, address: `127.0.0.1:${pb}` }),
      rec({ kind: 'main', baseId: 'NERV-01' }),
    ]) {
      ra.add(r);
      rb.add(r);
    }
    const ta = '111:' + 'a'.repeat(35),
      tb = '222:' + 'b'.repeat(35);
    const botA = await fakeBot(ta),
      botB = await fakeBot(tb);
    // eslint-disable-next-line prefer-const -- assigned below, after the relay closure has captured it
    let aoba: TelegramChannel | undefined;
    let mainUp = true;
    let relayWorks = true;
    const la = new KajiLink({
      baseId: 'NERV-01',
      key: A.privateKey,
      publicKey: A.publicKey,
      registry: port(ra),
      log: (m) => linkLog.push('A: ' + m),
      onRelay: async (from, relay) =>
        relayWorks ? aoba!.relayed(from, from === 'NERV-02' ? 'Tabgha' : from, relay) : false,
    });
    const lb = new KajiLink({
      baseId: 'NERV-02',
      key: B.privateKey,
      publicKey: B.publicKey,
      registry: port(rb),
      log: (m) => linkLog.push('B: ' + m),
      onPendingApprovals: async (ids) => sb.pendingApprovalIds(ids),
      onDecide: async (id, d) => decisionText(sb.decide(id, d, 'telegram')),
    });
    aoba = new TelegramChannel({
      api: new TelegramApi(ta, botA.base),
      store: sa as unknown as StoreApi,
      chatId: OWNER,
      statePath: join(homeA, 'tg.json'),
      log: () => {},
      remote: {
        pendingApprovalIds: (b, ids) => la.pendingApprovalIds(b, ids),
        decide: (b, id, d) => la.decide(b, id, d),
      },
    });
    const tabgha = new TelegramChannel({
      api: new TelegramApi(tb, botB.base),
      store: sb as unknown as StoreApi,
      chatId: OWNER,
      statePath: join(homeB, 'tg.json'),
      log: () => {},
      oneChannel: {
        destination: async () => 'NERV-01',
        quiet: async () => mainUp,
        relay: (text, cards) => lb.relay({ text, cards }),
      },
    });
    // B-329-T02: the ports were picked free above and are bound only by the links' start(); on a busy runner another
    // test's server took one meanwhile, the listen failed silently and the relay never reached Aoba.
    const intruder = httpServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((done) => {
      intruder.once('error', () => done());
      intruder.listen(pa, '127.0.0.1', done);
    });
    try {
      await heldA.release();
      await la.start(60_000);
      await heldB.release();
      await lb.start(60_000);
      await aoba.start(100);
      await tabgha.start(100);
      // A card on Tabgha (an owner-only action), while Neo Tokyo-3 is the main base and online.
      const s = sb.ledger.openSortie('owner', 'Remember it', 'trusted');
      assert.equal(
        sb.runAction(s, { tool: 'memory.remember', args: { text: 'Coffee at 8' }, stage: 'production' }).outcome,
        'approval',
      );
      await until(() => botA.sent().some((m) => m.text.startsWith('🛰 Tabgha · ') && !!m.reply_markup), 15000).catch(
        (e: unknown) => {
          throw new Error(`${(e as Error).message}; link log: ${linkLog.join(' | ') || '(empty)'}`);
        },
      );
      assert.equal(botB.sent().length, 0, "Tabgha's own bot stays quiet");
      assert.ok(
        botB.calls.some((c) => c.method === 'getUpdates'),
        'its own bot keeps accepting owner messages while outgoing inbox deliveries route through main',
      );
      const relayed = botA.sent().find((m) => m.text.startsWith('🛰 Tabgha · '))!;
      const rows = relayed.reply_markup!.inline_keyboard;
      assert.match(rows[0]![0]!.callback_data, /^k:NERV-02:a:[a-f0-9-]{36}$/);
      botA.tap(rows[0]![0]!.callback_data, rows);
      await until(() => sb.memory.list().length === 1);
      assert.equal(sb.memory.list()[0]!.text, 'Coffee at 8', 'the tap on Aoba decided the card on Tabgha');
      await until(() => botA.sent().some((m) => /^🛰 NERV-02 · Approved/.test(m.text)));
      assert.equal(tabgha.channelState().mode, 'via-main');
      assert.equal(tabgha.channelState().destination, 'NERV-01');
      assert.deepEqual(
        [tabgha.channelState().lastDelivery?.route, tabgha.channelState().lastDelivery?.result],
        ['main', 'accepted'],
      );
      // B-042: a remote dashboard decision removes the relayed buttons through authenticated status lookup.
      const staleSortie = sb.ledger.openSortie('owner', 'Remember another fact', 'trusted');
      const stale = sb.runAction(staleSortie, {
        tool: 'memory.remember',
        args: { text: 'Tea at 9' },
        stage: 'production',
      }).approvalId!;
      await until(
        () =>
          botA
            .sent()
            .some((m) =>
              m.reply_markup?.inline_keyboard.some((row) => row.some((b) => b.callback_data.endsWith(':' + stale))),
            ),
        15000,
      );
      // The fake server sees the send before Aoba reads its response and tracks the card (B-042): wait for tracking.
      // Read in memory: polling the state file could make Aoba's own atomic save fail on Windows.
      const tracked = () =>
        (
          (aoba as unknown as { state: { messages?: { rows: { callback_data: string }[][] }[] } }).state.messages ?? []
        ).some((m) => m.rows.some((row) => row.some((b) => b.callback_data.endsWith(':' + stale))));
      await until(tracked, 15000);
      sb.decide(stale, 'approve', 'api');
      const beforeCleanup = botA.calls.filter((c) => c.method === 'editMessageReplyMarkup').length;
      await aoba.deliver();
      assert.ok(
        botA.calls.filter((c) => c.method === 'editMessageReplyMarkup').length > beforeCleanup,
        'remote dashboard decision reconciles the main bot card',
      );
      assert.deepEqual(await la.pendingApprovalIds('NERV-02', [stale]), []);
      sb.decide(stale, 'approve', 'telegram');
      assert.equal(sb.memory.list().filter((m) => m.text === 'Tea at 9').length, 1);
      // F-249-T05: Tabgha is about to stop for an update: Aoba says that, and the buttons stay for the next try.
      const held = sb.runAction(sb.ledger.openSortie('owner', 'Remember a third fact', 'trusted'), {
        tool: 'memory.remember',
        args: { text: 'Bread at 10' },
        stage: 'production',
      }).approvalId!;
      const withHeld = () =>
        botA
          .sent()
          .find((m) =>
            m.reply_markup?.inline_keyboard.some((r) => r.some((b) => b.callback_data.endsWith(':' + held))),
          );
      await until(() => !!withHeld(), 15000);
      requestDrain(sb.db, 'update');
      drainUpdating(sb.db);
      const edits = botA.calls.filter((c) => c.method === 'editMessageReplyMarkup').length;
      const heldRows = withHeld()!.reply_markup!.inline_keyboard;
      botA.tap(`k:NERV-02:a:${held}`, heldRows);
      await until(() => botA.sent().some((m) => /^🛰 NERV-02 · Not applied: /.test(m.text)));
      const said = botA.sent().find((m) => /^🛰 NERV-02 · Not applied: /.test(m.text))!.text;
      assert.match(
        said,
        /NERV is about to stop for an update: nothing was done or sent\. Try again in a few minutes\./,
      );
      assert.doesNotMatch(said, /could not be reached/);
      assert.equal(botA.calls.filter((c) => c.method === 'editMessageReplyMarkup').length, edits, 'the buttons stay');
      clearDrain(sb.db, process.pid);
      botA.tap(`k:NERV-02:a:${held}`, heldRows);
      await until(() => sb.memory.list().some((m) => m.text === 'Bread at 10'));
      // Main is online but cannot deliver: the existing fallback sends through this base's own bot.
      relayWorks = false;
      await sb.add('Fallback test', new Date(Date.now() + 300).toISOString());
      sb.tick(new Date(Date.now() + 1000));
      // The fake server sees the request before the client processes its accepted response.
      await until(
        () =>
          botB.sent().some((m) => /⏰ Fallback test/.test(m.text)) &&
          tabgha.channelState().mode === 'local-fallback' &&
          tabgha.channelState().lastDelivery?.route === 'local' &&
          tabgha.channelState().lastDelivery?.result === 'accepted',
      );
      assert.equal(tabgha.channelState().mode, 'local-fallback');
      assert.deepEqual(
        [tabgha.channelState().lastDelivery?.route, tabgha.channelState().lastDelivery?.result],
        ['local', 'accepted'],
      );
      relayWorks = true;
      await sb.add('Relay recovered', new Date(Date.now() + 300).toISOString());
      sb.tick(new Date(Date.now() + 1000));
      await until(
        () => botA.sent().some((m) => /⏰ Relay recovered/.test(m.text)) && tabgha.channelState().mode === 'via-main',
      );
      assert.equal(tabgha.channelState().mode, 'via-main');
      botB.text('/start');
      await until(() => botB.sent().some((m) => /Aoba here/.test(m.text)));
      assert.ok(tabgha.channelState().lastReceived, 'the routed bot still receives owner messages');
      // A forged decision from a base that is not the main one is refused by Tabgha.
      const body = JSON.stringify({
        approvalId: '0'.repeat(8) + '-0000-4000-8000-' + '0'.repeat(12),
        decision: 'approve',
      });
      const forged = await fetch(`http://127.0.0.1:${pb}/kaji/decide`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...signedHeaders('NERV-02', B.privateKey, 'req', 'POST', '/kaji/decide', body),
        },
        body,
      });
      assert.equal(forged.status, 403);
      const statusBody = JSON.stringify({ ids: [stale] });
      const forgedStatus = await fetch(`http://127.0.0.1:${pb}/kaji/approvals/pending`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...signedHeaders('NERV-02', B.privateKey, 'req', 'POST', '/kaji/approvals/pending', statusBody),
        },
        body: statusBody,
      });
      assert.equal(forgedStatus.status, 403, 'a non-main base cannot query approval status');
      // The main base goes away: Tabgha speaks with its own bot again.
      mainUp = false;
      await sb.add('Stretch', new Date(Date.now() + 300).toISOString());
      sb.tick(new Date(Date.now() + 1000));
      await until(() => botB.sent().some((m) => /⏰ Stretch/.test(m.text)));
      assert.equal(tabgha.channelState().mode, 'local-fallback');
    } finally {
      await tabgha.stop();
      await aoba.stop();
      await la.stop();
      await lb.stop();
      await heldA.release();
      await heldB.release();
      if (intruder.listening) await new Promise<void>((done) => intruder.close(() => done()));
      sa.close();
      sb.close();
      await botA.close();
      await botB.close();
      rmSync(homeA, { recursive: true, force: true });
      rmSync(homeB, { recursive: true, force: true });
    }
  },
);
test(
  "dispatch: a request asked on another base is answered by the main base's Misato; unreachable, it is answered locally; sent but slow, it is reported and never run twice",
  { timeout: 40000 },
  async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const A = keys(),
      B = keys();
    const heldA = await heldPort(),
      tabgha = await heldPort(),
      pa = heldA.port,
      pb = tabgha.port;
    const homeB = mkdtempSync(join(tmpdir(), 'nerv-disp-b-'));
    const sa = new Store(':memory:');
    const ra = new Registry(sa.db, root.publicKey);
    const records = [
      rec({
        kind: 'enrol',
        baseId: 'NERV-01',
        name: 'Neo Tokyo-3',
        publicKey: A.publicKey,
        address: `127.0.0.1:${pa}`,
      }),
      rec({ kind: 'enrol', baseId: 'NERV-02', name: 'Tabgha', publicKey: B.publicKey, address: `127.0.0.1:${pb}` }),
      rec({ kind: 'main', baseId: 'NERV-01' }),
    ];
    for (const r of records) ra.add(r);
    const heard: { from: string; message: string; conversation?: string }[] = [];
    let slow = false;
    const la = new KajiLink({
      baseId: 'NERV-01',
      key: A.privateKey,
      publicKey: A.publicKey,
      registry: port(ra),
      log: () => {},
      onChat: async (from, message, conversation) => {
        heard.push({ from, message, ...(conversation ? { conversation } : {}) });
        if (slow) await wait(1500);
        return {
          sortieId: 'tokyo-sortie',
          reply: 'Done on Tokyo.',
          steps: [],
          waiting: [],
          base: { id: 'NERV-01', name: 'Neo Tokyo-3' },
        };
      },
    });
    writeFileSync(
      join(homeB, 'config.json'),
      JSON.stringify({ base: { id: 'NERV-02', name: 'Tabgha' }, kaji: { root: root.publicKey } }),
    );
    const b = new Runtime(join(homeB, 'nerv.sqlite'), undefined, homeB);
    try {
      await b.ready();
      assert.equal(await enrolBases(b, records), 3);
      const lb = new KajiLink({
        baseId: 'NERV-02',
        key: B.privateKey,
        publicKey: B.publicKey,
        registry: b.kaji,
        log: () => {},
      });
      // Wired as serve does: the request is recorded here as forwarded (F-051), then sent.
      b.setDispatch(async (m, c, forwarding) => {
        await forwarding({ id: 'NERV-01', name: 'Neo Tokyo-3' });
        return (await lb.chat(m, c, 800)) as never;
      });
      await heldA.release();
      await la.start(60_000);
      const far = await b.chat('What is on today?', 'dashboard');
      assert.deepEqual([far.reply, far.base?.name], ['Done on Tokyo.', 'Neo Tokyo-3']);
      assert.deepEqual(heard, [{ from: 'NERV-02', message: 'What is on today?', conversation: 'dashboard' }]);
      // F-051 (changed on purpose): the forwarded request is a sortie on Tabgha too, done, with where it went and what came back.
      const mine = (await b.sorties())[0]!;
      assert.equal(far.sortieId, mine.id);
      assert.equal(mine.status, 'done');
      assert.equal(mine.actions, 0, 'nothing ran on Tabgha');
      const kinds = (await b.events(mine.id)).map((e) => [e.kind, e.payload] as const);
      assert.deepEqual(kinds.find((k) => k[0] === 'kaji.forwarded')![1], {
        base: { id: 'NERV-01', name: 'Neo Tokyo-3' },
      });
      const answered = kinds.find((k) => k[0] === 'kaji.answered')![1] as {
        base: { id: string; name: string };
        sortieId: string;
        transferMs?: number;
      };
      assert.equal(typeof answered.transferMs, 'number');
      const { transferMs: _t, ...answeredRest } = answered;
      assert.deepEqual(answeredRest, {
        base: { id: 'NERV-01', name: 'Neo Tokyo-3' },
        sortieId: 'tokyo-sortie',
      });
      // Sent but slow: reported, never repeated here.
      slow = true;
      const late = await b.chat('Slow one', 'dashboard');
      assert.match(late.error ?? '', /NERV-01 did not answer .*not repeated here/);
      assert.equal(
        (await b.sorties())[0]!.status,
        'failed',
        'the forwarded sortie records that no answer came; nothing is repeated here',
      );
      assert.equal((await b.sorties()).length, 2);
      // The main base is gone: answered here (this base has no model route, so its Misato says so).
      await la.stop();
      const local = await b.chat('Anyone there?', 'dashboard');
      assert.equal(local.base, undefined);
      assert.match(local.error ?? '', /No model route for Misato/);
      assert.equal(
        (await b.sorties()).length,
        3,
        'the main base gone: answered here, in the sortie opened when it was forwarded',
      );
      assert.equal((await b.sorties())[0]!.id, local.sortieId);
      // B-329: Tabgha's port was picked free at the start and is bound only now; on a busy runner another test's
      // server took it meanwhile, KajiLink.start logged the failed listen and the request below met that server (404).
      const intruder = httpServer((_req, res) => {
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((done) => {
        intruder.once('error', () => done());
        intruder.listen(pb, '127.0.0.1', done);
      });
      // Only the main base takes requests: Tabgha refuses one signed by Neo Tokyo-3.
      const lb2 = new KajiLink({
        baseId: 'NERV-02',
        key: B.privateKey,
        publicKey: B.publicKey,
        registry: b.kaji,
        log: () => {},
        onChat: async () => ({ sortieId: '', steps: [], waiting: [] }),
      });
      await tabgha.release();
      await lb2.start(60_000);
      try {
        const body = JSON.stringify({ message: 'x' });
        const res = await fetch(`http://127.0.0.1:${pb}/kaji/chat`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...signedHeaders('NERV-01', A.privateKey, 'req', 'POST', '/kaji/chat', body),
          },
          body,
        });
        assert.equal(res.status, 409);
      } finally {
        await lb2.stop();
        if (intruder.listening) await new Promise<void>((done) => intruder.close(() => done()));
      }
    } finally {
      await la.stop();
      await heldA.release();
      await tabgha.release();
      await b.close();
      sa.close();
      rmSync(homeB, { recursive: true, force: true });
    }
  },
);
test('a dispatched conversation has its own key per base and channel', () => {
  const st = new Store(':memory:');
  try {
    assert.deepEqual(st.ledger.conversation('kaji:nerv-02-dashboard'), []);
    assert.throws(() => st.ledger.conversation('kaji:NERV 02'), /Invalid conversation/);
  } finally {
    st.close();
  }
});
test(
  'B-021 across the Kaji link: a question from the main base keeps the forwarded sortie open here, and the answer goes back to the main base, never run locally',
  { timeout: 40000 },
  async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const A = keys(),
      B = keys();
    const heldA = await heldPort();
    const pa = heldA.port;
    const homeB = mkdtempSync(join(tmpdir(), 'nerv-ask-b-'));
    const sa = new Store(':memory:');
    const ra = new Registry(sa.db, root.publicKey);
    const records = [
      rec({
        kind: 'enrol',
        baseId: 'NERV-01',
        name: 'Neo Tokyo-3',
        publicKey: A.publicKey,
        address: `127.0.0.1:${pa}`,
      }),
      rec({ kind: 'enrol', baseId: 'NERV-02', name: 'Tabgha', publicKey: B.publicKey, address: '127.0.0.1:1' }),
      rec({ kind: 'main', baseId: 'NERV-01' }),
    ];
    for (const r of records) ra.add(r);
    const heard: { message: string; conversation?: string }[] = [];
    // The main base's side, over the real signed link: it asks first, then completes with the answer.
    const la = new KajiLink({
      baseId: 'NERV-01',
      key: A.privateKey,
      publicKey: A.publicKey,
      registry: port(ra),
      log: () => {},
      onChat: async (_from, message, conversation) => {
        heard.push({ message, ...(conversation ? { conversation } : {}) });
        const base = { id: 'NERV-01', name: 'Neo Tokyo-3' };
        return heard.length === 1
          ? {
              sortieId: 'tokyo-sortie',
              reply: 'Which file?',
              question: { text: 'Which file?', expires: new Date(Date.now() + 86_400_000).toISOString() },
              steps: [],
              waiting: [],
              base,
            }
          : { sortieId: 'tokyo-sortie', reply: 'Read shopping.txt.', steps: [], waiting: [], base };
      },
    });
    writeFileSync(
      join(homeB, 'config.json'),
      JSON.stringify({ base: { id: 'NERV-02', name: 'Tabgha' }, kaji: { root: root.publicKey } }),
    );
    const b = new Runtime(join(homeB, 'nerv.sqlite'), undefined, homeB);
    try {
      await b.ready();
      assert.equal(await enrolBases(b, records), 3);
      const lb = new KajiLink({
        baseId: 'NERV-02',
        key: B.privateKey,
        publicKey: B.publicKey,
        registry: b.kaji,
        log: () => {},
      });
      let up = true;
      b.setDispatch(async (m, c, forwarding) => {
        if (!up) return undefined;
        await forwarding({ id: 'NERV-01', name: 'Neo Tokyo-3' });
        return (await lb.chat(m, c, 5000)) as never;
      });
      await heldA.release();
      await la.start(60_000);
      const q = await b.chat('Read a file', 'dashboard');
      assert.deepEqual(
        [q.reply, q.question?.text, q.base?.name],
        ['Which file?', 'Which file?', 'Neo Tokyo-3'],
        'the question crosses the signed link intact',
      );
      assert.equal((await b.sortie(q.sortieId))!.status, 'open', 'the forwarded sortie waits here');
      // The main base drops out: the answer stays waiting, nothing runs here (this base has no model route at all).
      up = false;
      const absent = await b.chat('shopping.txt', 'dashboard');
      assert.match(absent.error ?? '', /unavailable/);
      assert.equal(absent.sortieId, q.sortieId);
      assert.equal((await b.sortie(q.sortieId))!.status, 'open');
      assert.equal(heard.length, 1);
      up = true;
      const done = await b.chat('shopping.txt', 'dashboard');
      assert.deepEqual([done.sortieId, done.reply], [q.sortieId, 'Read shopping.txt.']);
      assert.deepEqual(
        heard,
        [
          { message: 'Read a file', conversation: 'dashboard' },
          { message: 'shopping.txt', conversation: 'dashboard' },
        ],
        'both messages went to the main base in the same conversation',
      );
      const mine = await b.sorties();
      assert.equal(mine.length, 1, 'the answer did not open a second sortie here');
      assert.equal(mine[0]!.status, 'done');
      const kinds = (await b.events(q.sortieId)).map((e) => e.kind);
      assert.equal(kinds.filter((k) => k === 'misato.asked').length, 1);
      assert.equal(kinds.filter((k) => k === 'misato.answered').length, 1);
    } finally {
      await la.stop();
      await heldA.release();
      await b.close();
      sa.close();
      rmSync(homeB, { recursive: true, force: true });
    }
  },
);
test(
  'B-021: a dispatched request the main base refuses outright is marked refused; a sent request that fails later is not',
  { timeout: 20000 },
  async () => {
    const A = keys(),
      B = keys();
    const heldA = await heldPort();
    const pa = heldA.port;
    const records = [
      rec({
        kind: 'enrol',
        baseId: 'NERV-01',
        name: 'Neo Tokyo-3',
        publicKey: A.publicKey,
        address: `127.0.0.1:${pa}`,
      }),
      rec({ kind: 'enrol', baseId: 'NERV-02', name: 'Tabgha', publicKey: B.publicKey, address: '127.0.0.1:1' }),
      rec({ kind: 'main', baseId: 'NERV-01' }),
    ];
    const sa = new Store(':memory:'),
      sb = new Store(':memory:');
    const ra = new Registry(sa.db, root.publicKey),
      rb = new Registry(sb.db, root.publicKey);
    for (const r of records) {
      ra.add(r);
      rb.add(r);
    }
    // Neo Tokyo-3 refuses chat (409, "not the main base") until it is given a handler that fails after taking the request.
    const la = new KajiLink({
      baseId: 'NERV-01',
      key: A.privateKey,
      publicKey: A.publicKey,
      registry: port(ra),
      log: () => {},
    });
    const lb = new KajiLink({
      baseId: 'NERV-02',
      key: B.privateKey,
      publicKey: B.publicKey,
      registry: port(rb),
      log: () => {},
    });
    await heldA.release();
    await la.start(60_000);
    try {
      const refused = await lb.chat('shopping.txt', 'dashboard', 2000);
      assert.equal(refused?.refused, true, 'a 409 means nothing ran there');
      assert.match(refused?.error ?? '', /refused \(409\)/);
      await la.stop();
      const lf = new KajiLink({
        baseId: 'NERV-01',
        key: A.privateKey,
        publicKey: A.publicKey,
        registry: port(ra),
        log: () => {},
        onChat: async () => {
          await new Promise((done) => setTimeout(done, 1500));
          return { sortieId: 'late', steps: [], waiting: [] };
        },
      });
      await lf.start(60_000);
      try {
        const late = await lb.chat('shopping.txt', 'dashboard', 300);
        assert.equal(late?.refused, undefined, 'a timeout may have reached Misato: never marked refused');
        assert.match(late?.error ?? '', /did not answer/);
      } finally {
        await lf.stop();
      }
    } finally {
      await la.stop();
      await heldA.release();
      sa.close();
      sb.close();
    }
  },
);

test(
  'F-051-T05: authenticated cross-base sortie inspection over the signed Kaji link returns sortie + events or null when missing',
  { timeout: 10_000 },
  async () => {
    const A = keys();
    const B = keys();
    const heldA = await heldPort();
    const heldB = await heldPort();
    const portA = heldA.port;
    const portB = heldB.port;
    const sa = new Store(':memory:');
    const sb = new Store(':memory:');
    const ra = new Registry(sa.db, root.publicKey);
    const rb = new Registry(sb.db, root.publicKey);
    const records = [
      rec({
        kind: 'enrol',
        baseId: 'NERV-01',
        name: 'Neo Tokyo-3',
        address: `127.0.0.1:${portA}`,
        publicKey: A.publicKey,
      }),
      rec({
        kind: 'enrol',
        baseId: 'NERV-02',
        name: 'Tabgha',
        address: `127.0.0.1:${portB}`,
        publicKey: B.publicKey,
      }),
    ];
    for (const r of records) {
      ra.add(r);
      rb.add(r);
    }
    const targetId = '11111111-2222-4333-8444-555555555555';
    const la = new KajiLink({
      baseId: 'NERV-01',
      key: A.privateKey,
      publicKey: A.publicKey,
      registry: port(ra),
      log: () => {},
      onSortie: async (_from, sortieId) =>
        sortieId === targetId
          ? {
              sortie: { id: targetId, title: 'Check status', status: 'done', detail: [] },
              events: [{ sequence: 1, kind: 'sortie.done', created: '2026-11-13T10:01:00Z', payload: {} }],
            }
          : null,
    });
    const lb = new KajiLink({
      baseId: 'NERV-02',
      key: B.privateKey,
      publicKey: B.publicKey,
      registry: port(rb),
      log: () => {},
    });
    await heldA.release();
    await la.start(60_000);
    try {
      const found = await lb.inspectSortie('NERV-01', targetId);
      assert.deepEqual(found, {
        base: { id: 'NERV-01', name: 'Neo Tokyo-3' },
        sortie: { id: targetId, title: 'Check status', status: 'done', detail: [] },
        events: [{ sequence: 1, kind: 'sortie.done', created: '2026-11-13T10:01:00Z', payload: {} }],
      });
      const missing = await lb.inspectSortie('NERV-01', '99999999-2222-4333-8444-555555555555');
      assert.equal(missing, null);
      await assert.rejects(() => lb.inspectSortie('NERV-01', 'not-a-uuid'), /Invalid sortie ID/);
      await assert.rejects(() => lb.inspectSortie('NERV-99', targetId), /not enrolled/);
    } finally {
      await la.stop();
      await heldA.release();
      await heldB.release();
      sa.close();
      sb.close();
    }
  },
);
