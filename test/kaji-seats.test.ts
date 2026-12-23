import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer as httpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRootKey, signRecord, unlockRootKey, type RegistryBody } from '../src/kaji.ts';
import { withContext } from '../src/comms-view.ts';
import { KajiLink, sanitizeVerdict, signedHeaders } from '../src/kaji-link.ts';
import { ballot, defaultPolicy } from '../src/policy.ts';
import { enrolBases } from './fixtures/enrol.ts';
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(check: () => boolean | Promise<boolean>, ms = 15000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out');
    await wait(25);
  }
}
/** Keep every port bound while allocating the next, so one fixture cannot receive the same ephemeral port twice. */
async function reservePorts(count: number) {
  const servers: Server[] = [];
  const ports: number[] = [];
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    await Promise.all(servers.map((s) => new Promise<void>((done, fail) => s.close((e) => (e ? fail(e) : done())))));
  };
  try {
    for (let i = 0; i < count; i++) {
      const s = createServer();
      servers.push(s);
      await new Promise<void>((done, fail) => {
        s.once('error', fail);
        s.listen(0, '127.0.0.1', () => {
          s.off('error', fail);
          done();
        });
      });
      ports.push((s.address() as { port: number }).port);
    }
  } catch (e) {
    await Promise.allSettled(
      servers.filter((s) => s.listening).map((s) => new Promise<void>((done) => s.close(() => done()))),
    );
    throw e;
  }
  return { ports, release };
}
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
/** A fake local model whose Casper always gives the same vote. */
async function casperSays(vote: 'approve' | 'reject', controlled = false) {
  const replies: (() => void)[] = [];
  const s = httpServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        res.setHeader('content-type', 'application/json');
        const reply = () =>
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      vote,
                      reason: vote === 'approve' ? 'Matches the request.' : 'This does not match what the owner asked.',
                      confidence: 0.9,
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            }),
          );
        if (controlled) replies.push(reply);
        else reply();
      });
  });
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  return {
    url: `http://127.0.0.1:${(s.address() as { port: number }).port}/v1`,
    pending: () => replies.length,
    release: () => {
      const reply = replies.shift();
      assert.ok(reply, 'a model request must arrive before its response is released');
      reply();
    },
    close: () =>
      new Promise<void>((d) => {
        s.close(() => d());
        s.closeAllConnections();
      }),
  };
}
test('peer seats are veto-only: a shadow reject is shown and never counted, a veto reject stops the action, an approve adds nothing', () => {
  const action = {
    tool: 'reminders.cancel',
    args: { id: 'x' },
    trust: 'trusted' as const,
    stage: 'production' as const,
    cost: 0,
  };
  const tool = { name: 'reminders.cancel', effect: 'write-local' as const };
  const policy = { ...defaultPolicy, blue: ['reminders.cancel'] };
  const casper = { seat: 'casper', vote: 'approve' as const, reason: 'ok', confidence: 0.9 };
  assert.equal(
    ballot(action, tool, policy, 0, casper, [{ seat: 'NERV-02', vote: 'reject', reason: 'no', shadow: true }]).outcome,
    'approval',
    'shadow: counted nowhere',
  );
  const veto = ballot(action, tool, policy, 0, casper, [{ seat: 'NERV-02', vote: 'reject', reason: 'no' }]);
  assert.equal(veto.outcome, 'reject');
  assert.match(veto.reason, /^extra:NERV-02: no/);
  assert.equal(
    ballot(action, tool, policy, 0, undefined, [{ seat: 'NERV-02', vote: 'approve', reason: 'yes' }]).outcome,
    'approval',
    'a peer approve never replaces Casper',
  );
  assert.deepEqual(sanitizeVerdict({ vote: 'reject', reason: 'x\nnope' }), { vote: 'reject', reason: 'x nope' });
  assert.equal(sanitizeVerdict({ vote: 'maybe', reason: '' }), undefined);
});
test(
  "through two runtimes: the main base asks the other base's Casper; shadow shows its vote, veto lets it stop the action, an absent base abstains",
  { timeout: 60000 },
  async (t) => {
    const { Runtime } = await import('../src/runtime.ts');
    const A = keys(),
      B = keys();
    const reserved = await reservePorts(2);
    const [pa, pb] = reserved.ports;
    t.after(() => reserved.release());
    const yes = await casperSays('approve'),
      no = await casperSays('reject', true);
    const ha = mkdtempSync(join(tmpdir(), 'nerv-seat-a-')),
      hb = mkdtempSync(join(tmpdir(), 'nerv-seat-b-'));
    writeFileSync(
      join(ha, 'config.json'),
      JSON.stringify({
        base: { id: 'NERV-01', name: 'Neo Tokyo-3' },
        kaji: { root: root.publicKey },
        models: { local: { baseUrl: yes.url, model: 'm' } },
      }),
    );
    writeFileSync(join(ha, 'scrolls.json'), JSON.stringify({ blue: ['reminders.cancel'] }), { mode: 0o600 });
    writeFileSync(
      join(hb, 'config.json'),
      JSON.stringify({
        base: { id: 'NERV-02', name: 'Tabgha' },
        kaji: { root: root.publicKey },
        models: { local: { baseUrl: no.url, model: 'm' } },
      }),
    );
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
    const a = new Runtime(join(ha, 'nerv.sqlite'), undefined, ha),
      b = new Runtime(join(hb, 'nerv.sqlite'), undefined, hb);
    let seats: Record<string, string> = {};
    let lb: KajiLink | undefined;
    const la = new KajiLink({
      baseId: 'NERV-01',
      key: A.privateKey,
      publicKey: A.publicKey,
      registry: a.kaji,
      log: () => {},
    });
    try {
      await a.ready();
      await b.ready();
      await enrolBases(a, records);
      await enrolBases(b, records);
      a.setBaseKey(A.publicKey);
      b.setBaseKey(B.publicKey);
      lb = new KajiLink({
        baseId: 'NERV-02',
        key: B.privateKey,
        publicKey: B.publicKey,
        registry: b.kaji,
        log: () => {},
        onVerdict: (_f, ask) => b.peerVerdict(ask),
      });
      await reserved.release();
      await Promise.all([la.start(200), lb.start(200)]);
      // Wired as serve does on the main base.
      a.usePeerSeats(la, () => seats, 30000);
      await until(async () => (await a.bases()).some((x) => x.baseId === 'NERV-02' && x.online));
      // F-052: hold the peer response explicitly: shadow must finish before it can arrive.
      const shadow = await a.act({ request: 'Cancel it', tool: 'reminders.cancel', args: { id: 'x' } });
      assert.equal(shadow.outcome, 'approval', "in shadow Tabgha's reject is not counted: the card goes to the owner");
      await until(() => no.pending() === 1);
      no.release();
      await until(async () => (await a.events(shadow.sortieId)).some((e) => e.kind === 'ballot.shadow'));
      const late = (await a.events(shadow.sortieId)).find((e) => e.kind === 'ballot.shadow')!;
      assert.deepEqual(
        [late.actionId, (late.payload as { seat: string }).seat, (late.payload as { vote: string }).vote],
        [shadow.actionId, 'NERV-02', 'reject'],
        'its vote is kept with the action when it comes',
      );
      seats = { 'NERV-02': 'veto' };
      let vetoFinished = false;
      const vetoing = a
        .act({ request: 'Cancel it again', tool: 'reminders.cancel', args: { id: 'y' } })
        .then((result) => {
          vetoFinished = true;
          return result;
        });
      await until(() => no.pending() === 1);
      assert.equal(vetoFinished, false, 'a veto decision waits until the peer replies');
      no.release();
      const vetoed = await vetoing;
      assert.equal(vetoed.outcome, 'reject');
      assert.match(vetoed.reason ?? '', /^extra:NERV-02: This does not match/);
      await lb.stop();
      lb = undefined;
      const alone = await a.act({ request: 'Cancel a third', tool: 'reminders.cancel', args: { id: 'z' } });
      assert.equal(alone.outcome, 'approval', 'Tabgha gone: it abstains, nothing is blocked');
      // Only the main base asks for votes: Tabgha's link refuses an ask signed by a base that is not the main one.
      const judged: string[] = [];
      const lb2 = new KajiLink({
        baseId: 'NERV-02',
        key: B.privateKey,
        publicKey: B.publicKey,
        registry: b.kaji,
        log: () => {},
        onVerdict: async (_from, ask) => {
          judged.push(ask.request);
          return null;
        },
      });
      await lb2.start(60_000);
      try {
        // F-250-T01: a base takes 4,000 characters: over that, the page the owner writes from stays here, never his words.
        const long = 'x'.repeat(4000);
        for (const request of [withContext('Cancel it', 'Dashboard'), withContext(long, 'Dashboard')])
          await la.verdict('NERV-02', { request, tool: 'reminders.add', args: {}, effect: 'write-local' }, 5000);
        assert.deepEqual(judged, ['About: Dashboard\nCancel it', long]);
        const body = JSON.stringify({ request: 'x', tool: 'reminders.add', args: {}, effect: 'write-local' });
        assert.equal(
          (
            await fetch(`http://127.0.0.1:${pb}/kaji/verdict`, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                ...signedHeaders('NERV-02', B.privateKey, 'req', 'POST', '/kaji/verdict', body),
              },
              body,
            })
          ).status,
          403,
        );
      } finally {
        await lb2.stop();
      }
    } finally {
      await la.stop();
      if (lb) await lb.stop();
      await a.close();
      await b.close();
      await yes.close();
      await no.close();
      rmSync(ha, { recursive: true, force: true });
      rmSync(hb, { recursive: true, force: true });
    }
  },
);
