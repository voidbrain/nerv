import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gatherBrief, composeBrief } from '../src/brief.ts';
import { builtinTools } from '../src/executors.ts';
import { rowsForBase } from '../src/picture-blanks.ts';
import { RuntimePeers } from '../src/runtime-peers.ts';
import type { StoreApi } from '../src/runtime.ts';
import { OWNER_SOURCE, settledOutcome, type Store } from '../src/store.ts';
import { asked, CODE, keptStore, OTHER, waitingCard } from './fixtures/kept-requests.ts';

/** A request made from a marked one, or that reads one, is marked too. Real stores, invented data. */

/** As another base would get it, and as a judge on Claude would be asked about it. */
function marked(store: Store, id: string) {
  const row = store.db.prepare('SELECT * FROM sorties WHERE id=?').get(id) as Record<string, unknown>;
  const hidden = rowsForBase(store.db)('sorties', { ...row }).title !== row.title;
  store.db.prepare("UPDATE sorties SET status='open' WHERE id=?").run(id);
  assert.equal(store.ledger.preview(id, 'gmail.send').asLocal, hidden, 'both ask the same mark');
  return hidden;
}

for (const [word, kept] of [
  [CODE, true],
  [OTHER, false],
] as const)
  test(`"Send again" ${kept ? 'keeps' : 'adds no'} mark`, async (t) => {
    const { store } = keptStore(t);
    Object.assign(store, { gmail: { send: () => Promise.reject(new Error('No answer.')) } });
    const id = asked(store, word, kept);
    await settledOutcome(store.decide(waitingCard(store, id, word), 'approve', 'owner'));
    store.ledger.close(id, 'failed');
    const again = (await store.retrySortie(id))!;
    assert.equal(marked(store, again.sortieId), kept);
    const events = store.events(again.sortieId).map((e) => e.kind as string);
    if (kept) assert.ok(events.indexOf('sortie.kept') < events.indexOf('ballot'), 'before the action is proposed');
    // And once more: the mark follows each copy.
    await settledOutcome(store.decide(again.approvalId!, 'approve', 'owner'));
    assert.equal(marked(store, (await store.retrySortie(again.sortieId))!.sortieId), kept);
  });

test('every tool of NERV that reads its records marks the request that reads a marked one', async (t) => {
  const { store } = keptStore(t);
  const id = asked(store, CODE, true);
  waitingCard(store, id, CODE);
  store.ledger.ask(asked(store, CODE, true), `Quale ${CODE}?`, 'dashboard:b');
  store.ledger.note(id, 'misato.consult', { advice: `Leggi ${CODE}`, model: 'small:12b' });
  const args: Record<string, Record<string, unknown>[]> = {
    'sorties.explain': [{}, { ref: id.slice(0, 8) }],
    'docs.show': [{ query: CODE }],
    'memory.recall': [{ query: CODE }],
    'lists.show': [{ list: CODE }],
  };
  const told: string[] = [];
  for (const { name, effect } of builtinTools.filter((tool) => tool.effect === 'read'))
    for (const given of args[name] ?? [{}]) {
      assert.equal(effect, 'read');
      const reader = asked(store, OTHER, false);
      const done = await settledOutcome(store.runAction(reader, { tool: name, args: given, stage: 'production' }));
      if (!JSON.stringify(done).includes(CODE)) continue;
      told.push(name);
      assert.ok(marked(store, reader), `${name} gave the words to a request without the mark`);
    }
  assert.deepEqual([...new Set(told)].sort(), ['approvals.list', 'sorties.explain']);
  const reader = asked(store, OTHER, false);
  store.runAction(reader, { tool: 'reminders.list', args: {}, stage: 'production' });
  assert.equal(marked(store, reader), false, 'a read of something else marks nothing');
});

test('the brief does not name such a request', async (t) => {
  const { store } = keptStore(t);
  const id = asked(store, CODE, true);
  store.ledger.close(id, 'failed');
  store.ledger.close(asked(store, OTHER, false), 'failed');
  const facts = await gatherBrief(store as unknown as StoreApi, new Date(Date.now() - 60_000));
  const brief = composeBrief({ now: new Date(), timeZone: 'Europe/Rome', language: 'it', ...facts });
  assert.ok(!brief.includes(CODE), brief);
  assert.ok(brief.includes(OTHER) && brief.includes(`S-${id.slice(0, 4).toUpperCase()}`));
});

test("a result for another base has no words of such a request, and neither has an automatic check's line", async (t) => {
  const { store } = keptStore(t);
  const id = asked(store, CODE, true);
  const { forBase } = await import('../src/picture-blanks.ts');
  const { noticeOf } = await import('../src/kept-here.ts');
  const result = { sortieId: id, outcome: 'grant', result: [{ title: CODE }] };
  assert.ok(!JSON.stringify(forBase(store.db, id, result)).includes(CODE));
  const other = asked(store, OTHER, false);
  assert.equal(forBase(store.db, other, result), result);
  assert.equal(noticeOf(store.db, id, CODE, 'it'), 'Un controllo automatico ha una risposta per te sulla dashboard.');
  assert.equal(noticeOf(store.db, other, OTHER, 'it'), OTHER);
  assert.equal(store.ledger.trust(store.ledger.openSortie(OWNER_SOURCE, 'x', 'trusted')), 'trusted');
});

for (const [word, kept] of [
  [CODE, true],
  [OTHER, false],
] as const)
  test(`an action another base asked for, approved here on a card, goes back ${kept ? 'without its words' : 'whole'}`, async (t) => {
    const { store } = keptStore(t);
    // The authority check reads enrolled bases; this test is about what goes back.
    const { sortiesController } = store as unknown as { sortiesController: { assertWorkerAuthority: () => void } };
    sortiesController.assertWorkerAuthority = () => {};
    Object.assign(store, { gmail: { send: () => Promise.reject(new Error(`No answer about ${word}.`)) } });
    const session = randomUUID();
    const { epoch } = store.workerJobs.open('NERV-01', session);
    const item = { id: randomUUID(), request: 'Send it', tool: 'gmail.send', args: {} };
    const context = { session, epoch, expires: Date.now() + 60_000 };
    const { lease } = store.workerJobs.claim('NERV-01', item, context) as {
      lease: Parameters<Store['workerJobs']['finish']>[0];
    };
    const card = waitingCard(store, asked(store, word, kept), word);
    store.workerJobs.bindApproval(lease, card, { outcome: 'approval', approvalId: card });
    const here = await settledOutcome(store.decide(card, 'approve', 'owner'));
    assert.ok(JSON.stringify(here).includes(word), 'the owner reads it here');
    const back = (store.workerJobs.claim('NERV-01', item, context) as { result?: { outcome?: string } }).result;
    assert.match(back?.outcome ?? '', /^(reject|uncertain)$/, 'how it ended is said');
    assert.equal(JSON.stringify(back).includes(word), !kept);
  });

for (const [word, kept] of [
  [CODE, true],
  [OTHER, false],
] as const)
  test(`one approved on the base that asked, and run here at once, goes back ${kept ? 'without its words' : 'whole'}`, async (t) => {
    const { store } = keptStore(t);
    const approvalId = waitingCard(store, asked(store, word, kept), word);
    let readable = true;
    const peers = new RuntimePeers({
      nervous: {
        call: async (method: string, { ids }: { ids: string[] }) => {
          if (method === 'worker.claim') return { state: 'claimed', lease: { id: 'x' } };
          assert.equal(method, 'sorties.kept');
          if (!readable) throw new Error('No answer.');
          return store.keptHere(ids);
        },
      },
      getSelfKey: () => 'key',
      act: async () => ({ outcome: 'grant', approvalId, result: { text: word } }),
    } as never);
    const context = { session: randomUUID(), epoch: 1, expires: Date.now() + 60_000, ownerKey: 'owner' };
    const item = { id: randomUUID(), request: 'Do it', tool: 'reminders.add', args: {} };
    const ask = () => peers.runFromPeer('NERV-01', item as never, ['reminders.add'], context as never);
    const back = (await ask()) as { outcome?: string; approvalId?: string };
    assert.deepEqual([back.outcome, back.approvalId], ['grant', approvalId]);
    assert.equal(JSON.stringify(back).includes(word), !kept);
    readable = false;
    assert.ok(!JSON.stringify(await ask()).includes(word), 'while the mark cannot be read, no words go');
  });
