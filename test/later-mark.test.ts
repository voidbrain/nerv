// B-585-T06: a question opened early follows its request's later mark. A question carries the exchange before it, and
// that request can get its mark once the question is open: the gate looks when a change is proposed, not when the
// question opened. All data here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { proposeFactsFor } from './fixtures/facts-at-night.ts';
import type { ChatReply } from '../src/runtime-api.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

const DUE = '2099-01-15T09:00:00Z';
const LATE = 'kaji:fixture-base:gmail.read';
const withStore = (run: (store: Store) => void) => () => {
  const store = new Store(':memory:');
  try {
    run(store);
  } finally {
    store.close();
  }
};
/** A question whose earlier exchange was still without a mark when it opened. */
function question(store: Store, earlier?: string): string {
  const id = store.ledger.openSortie('misato', 'Fixture request', 'trusted');
  store.ledger.note(id, 'misato.request', { text: 'Fixture request' });
  if (earlier) store.ledger.intake(id, `conversation:${earlier}`, 'trusted');
  return id;
}
const add = (store: Store, id: string) =>
  store.runAction(id, { tool: 'reminders.add', args: { title: 'Call Ada', due: DUE }, stage: 'production' });

test(
  'B-585-T06: a question opened early follows its request’s later mark, and so does the one after it',
  withStore((store) => {
    const first = question(store);
    const second = question(store, first);
    const third = question(store, second);
    assert.equal(add(store, third).outcome, 'grant', 'without a mark nothing asks');
    store.ledger.taintLate(first, LATE);
    for (const id of [second, third]) {
      const r = add(store, id);
      assert.equal(r.outcome, 'approval');
      assert.match(r.reason, /gmail\.read/, 'the card names the source');
    }
    assert.equal(store.runAction(third, { tool: 'reminders.list', args: {}, stage: 'production' }).outcome, 'grant');
  }),
);

test(
  'B-585-T06: a change outside NERV names the later source on its card too',
  withStore((store) => {
    store.ledger.setExternal([{ name: 'fixture.send', effect: 'write-external' }]);
    const first = question(store);
    const second = question(store, first);
    store.ledger.taintLate(first, LATE);
    const casper = { seat: 'casper', vote: 'approve', reason: 'Fixture', confidence: 1 } as const;
    const sent = store.runAction(second, { tool: 'fixture.send', args: {}, stage: 'production', casper });
    assert.equal(sent.outcome, 'approval');
    assert.match(sent.reason, /gmail\.read/);
  }),
);

test(
  'B-585-T06: clean conversations, his own data and his own server ask for no card, however long they go on',
  withStore((store) => {
    store.ledger.setExternal([{ name: 'notes.read', effect: 'read', mine: true }]);
    for (const late of [undefined, 'kaji:fixture-base:reminders.list', 'mcp:notes.read']) {
      const first = question(store);
      let last = first;
      for (let n = 0; n < 8; n++) last = question(store, last);
      if (late) store.ledger.taintLate(first, late);
      assert.equal(add(store, last).outcome, 'grant', late ?? 'clean');
    }
  }),
);

test('B-585-T06: a fact proposed at night from such a question names the later source', async () => {
  const taken = await proposeFactsFor([
    { request: 'Fixture request', source: 'early', tainted: false, outside: true },
    { request: 'Fixture request', source: 'own', tainted: false, outside: false },
  ]);
  assert.deepEqual(taken, ['conversation:early']);
});

test(
  'B-585-T06: an earlier exchange carried without a mark that nobody can find asks; unmarked words of the request itself do not',
  withStore((store) => {
    assert.equal(add(store, question(store, 'gone')).outcome, 'approval');
    assert.equal(add(store, question(store, 'legacy')).outcome, 'grant');
    const marked = question(store);
    store.ledger.intake(marked, 'conversation:legacy', 'tainted');
    assert.equal(add(store, marked).outcome, 'approval');
  }),
);

/** The real Runtime; the invented model gives these plans in turn. */
async function withRuntime(plans: object[], run: (runtime: Runtime) => Promise<void>): Promise<void> {
  const model = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        const casper = raw.includes('You are Casper');
        const content = casper
          ? { vote: 'approve', reason: 'Matches', confidence: 1 }
          : (plans.shift() ?? { reply: 'Done' });
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }] }),
        );
      });
  });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  const home = mkdtempSync(join(tmpdir(), 'nerv-later-mark-'));
  const baseUrl = `http://127.0.0.1:${(model.address() as { port: number }).port}/v1`;
  writeFileSync(join(home, 'config.json'), JSON.stringify({ models: { local: { baseUrl, model: 'm' } } }));
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  try {
    await runtime.ready();
    await run(runtime);
  } finally {
    await runtime.close();
    await new Promise<void>((done) => {
      model.close(() => done());
      model.closeAllConnections();
    });
    rmSync(home, { recursive: true, force: true });
  }
}
const REMIND = { action: { tool: 'reminders.add', args: { title: 'Call Ada', due: DUE } } };
/** What each step came to; the request carried its own earlier words, so the test is about them. */
async function carried(runtime: Runtime, reply: ChatReply): Promise<string[]> {
  const intakes = (await runtime.events(reply.sortieId)).filter((e) => e.kind === 'context.intake');
  assert.ok(
    intakes.some((e) => JSON.stringify(e.payload).includes('conversation:legacy')),
    'its own earlier words are in it',
  );
  return reply.steps.map((s) => `${s.tool} ${s.outcome}`);
}

test('B-585-T06: an answered question of a clean conversation asks for no card', { timeout: 30_000 }, () =>
  withRuntime([{ ask: 'When?' }, REMIND], async (runtime) => {
    const first = await runtime.chat('Remind me to call Ada', 'dashboard');
    const reply = await runtime.chat('on 15 January 2099 at 9:00 UTC', 'dashboard');
    assert.equal(reply.sortieId, first.sortieId);
    assert.deepEqual(await carried(runtime, reply), ['reminders.add grant']);
    assert.equal(reply.waiting.length, 0);
  }),
);

test('B-585-T06: a request that goes on after a card asks for no second one', { timeout: 30_000 }, () =>
  withRuntime([{ action: { tool: 'memory.remember', args: { text: 'Ada likes figs' } } }, REMIND], async (runtime) => {
    const resumed: ChatReply[] = [];
    runtime.onResumed((r) => resumed.push(r));
    runtime.startResumer(50);
    const first = await runtime.chat('Remember that Ada likes figs, then remind me to call her', 'dashboard');
    assert.equal(first.waiting.length, 1);
    await runtime.decide(first.waiting[0]!.approvalId, 'approve', 'api');
    for (let n = 0; n < 200 && !resumed.length; n++) await sleep(50);
    const reply = resumed[0]!;
    assert.equal(reply.sortieId, first.sortieId);
    assert.ok((await carried(runtime, reply)).includes('reminders.add grant'));
    assert.equal((await runtime.approvals()).length, 0);
  }),
);
