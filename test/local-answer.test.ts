// B-537 (the decision F-016-T12, docs/decisions/coordinator-relocation.md): a base that answers while the main one does
// not runs nothing that changes anything, and says that it answers on its own.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRootKey, signRecord, unlockRootKey, type RegistryBody, type SignedRecord } from '../src/kaji.ts';
import { Runtime } from '../src/runtime.ts';
import { enrolBases } from './fixtures/enrol.ts';

const root = unlockRootKey(createRootKey('a long test passphrase').file, 'a long test passphrase');
const pub = () => generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
let serial = 0;
const signed = (body: object): SignedRecord =>
  signRecord(root.privateKey, { ...body, serial: ++serial, issued: new Date().toISOString() } as RegistryBody);

/** A model that plays the scripted plans in turn; as Casper it always approves. */
let plans: string[] = [];
const model = createServer((req, res) => {
  let body = '';
  req
    .on('data', (c) => (body += c))
    .on('end', () => {
      const casper = (JSON.parse(body).messages[0].content as string).startsWith('You are Casper');
      const content = casper
        ? '{"vote":"approve","reason":"Matches.","confidence":0.9}'
        : (plans.shift() ?? '{"reply":"Done."}');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
    });
});
before(() => new Promise<void>((done) => model.listen(0, '127.0.0.1', done)));
after(() => {
  model.closeAllConnections();
  model.close();
});

/** Tabgha (NERV-02) with `main` as the main base, or never enrolled; no `coordinator_state` row in any case. */
async function base(
  main: 'NERV-01' | 'NERV-02' | undefined,
  use: (b: Runtime, count: Count) => Promise<void>,
  scrolls?: object,
) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-local-answer-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      base: { id: 'NERV-02', name: 'Tabgha' },
      ...(main ? { kaji: { root: root.publicKey } } : {}),
      models: { local: { baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`, model: 'test' } },
    }),
  );
  if (scrolls) writeFileSync(join(home, 'scrolls.json'), JSON.stringify(scrolls), { mode: 0o600 });
  const file = join(home, 'nerv.sqlite');
  const b = new Runtime(file, undefined, home);
  try {
    await b.ready();
    if (main)
      await enrolBases(b, [
        signed({ kind: 'enrol', baseId: 'NERV-01', name: 'Neo Tokyo-3', publicKey: pub(), address: '127.0.0.1:9' }),
        signed({ kind: 'enrol', baseId: 'NERV-02', name: 'Tabgha', publicKey: pub(), address: '127.0.0.1:10' }),
        signed({ kind: 'main', baseId: main }),
      ]);
    // As src/cli.ts: with the main base off, the request is not forwarded.
    b.setDispatch(async () => undefined);
    await use(b, (table) => {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        return (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
      } finally {
        db.close();
      }
    });
  } finally {
    await b.close();
    rmSync(home, { recursive: true, force: true });
  }
}
type Count = (table: 'actions' | 'approvals' | 'grants' | 'reminders') => number;

const act = (tool: string, args: object) => JSON.stringify({ action: { tool, args } });
const REMINDER = act('reminders.add', { title: 'Stretch', due: '2031-01-01T09:00:00Z' });
const ASK_REMINDER = 'Remind me to stretch on 1 January 2031 at 09:00 UTC';

describe('B-537: a base that answers while the main one does not', { timeout: 60_000 }, () => {
  for (const [what, plan, request] of [
    ['a reminder', REMINDER, ASK_REMINDER],
    ['a list item', act('lists.add_items', { list: 'Shopping', items: ['Milk'] }), 'Add milk to the Shopping list'],
    ['a card', act('memory.remember', { text: 'The owner likes tea.' }), 'Remember that I like tea'],
    ['work for another base', act('kaji.run', { base: 'NERV-01', tool: 'reminders.add', args: {} }), ASK_REMINDER],
  ] as const)
    it(`does not make ${what}, and says so`, () =>
      base('NERV-01', async (b, count) => {
        plans = [plan];
        const r = await b.chat(request, 'dashboard');
        assert.deepEqual(
          [count('actions'), count('approvals'), count('grants'), count('reminders')],
          [0, 0, 0, 0],
          JSON.stringify(r),
        );
        assert.deepEqual(r.waiting, []);
        assert.match(r.reply ?? '', /^NERV-01 .*on its own/);
      }));

  it('makes nothing when the request answers its own earlier question', () =>
    base('NERV-01', async (b, count) => {
      plans = ['{"ask":"At what time?"}', REMINDER];
      const asked = await b.chat('Remind me to stretch on 1 January 2031', 'dashboard');
      assert.match(asked.reply ?? '', /^NERV-01 .*on its own[\s\S]*At what time\?$/);
      const r = await b.chat('At 09:00 UTC', 'dashboard');
      assert.deepEqual([count('grants'), count('reminders')], [0, 0], JSON.stringify(r));
      assert.match(r.reply ?? '', /^NERV-01 .*on its own/);
    }));

  it('makes nothing after the owner approves a read that the Scrolls put on a card', () =>
    base(
      'NERV-01',
      async (b, count) => {
        const resumed = new Promise<string | undefined>((done) => b.onResumed((x) => done(x.reply)));
        plans = [act('reminders.list', {}), REMINDER];
        const asked = await b.chat(`Which reminders do I have? Then ${ASK_REMINDER}`, 'dashboard');
        const card = asked.waiting[0];
        assert.equal(card?.tool, 'reminders.list', JSON.stringify(asked));
        await b.decide(card.approvalId, 'approve', 'dashboard');
        void b.sweep();
        const reply = await resumed;
        assert.equal(count('reminders'), 0, reply);
        assert.match(reply ?? '', /^NERV-01 .*on its own/);
      },
      { blue: ['reminders.list'] },
    ));

  it('still reads and answers, and says what it is, in the language of the request', () =>
    base('NERV-01', async (b) => {
      plans = [act('reminders.list', {}), '{"reply":"Nessun promemoria."}'];
      const r = await b.chat('Quali promemoria ho per domani?', 'dashboard');
      assert.equal(r.steps[0]?.outcome, 'grant', JSON.stringify(r));
      assert.match(r.reply ?? '', /^NERV-01 .*da sola[\s\S]*Nessun promemoria\.$/);
    }));

  it('keeps ringing a reminder the owner made on that base itself', () =>
    base('NERV-01', async (b) => {
      await b.add('Stretch', new Date(Date.now() + 1500).toISOString());
      const end = Date.now() + 15_000;
      while (!(await b.inboxHistory()).items.some((i) => i.message.includes('Stretch'))) {
        assert.ok(Date.now() < end, 'the reminder never rang');
        await new Promise((done) => setTimeout(done, 100));
      }
    }));
});

describe('B-537: a base with no other main one works as before', { timeout: 60_000 }, () => {
  for (const [what, main] of [
    ['a NERV never enrolled', undefined],
    ['the main base itself', 'NERV-02'],
  ] as const)
    it(`${what} makes the reminder and adds no line`, () =>
      base(main, async (b, count) => {
        plans = [REMINDER, '{"reply":"Reminder set."}'];
        const r = await b.chat(ASK_REMINDER, 'dashboard');
        assert.equal(count('reminders'), 1, JSON.stringify(r));
        assert.equal(r.reply, 'Reminder set.');
      }));
});
