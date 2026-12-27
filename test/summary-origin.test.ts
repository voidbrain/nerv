// B-585-T05 (the owner's choice A, 2026-12-23): a conversation with text from outside goes into the day's summary, and
// a recall of that part makes every change wait for his card. The invented model tells the mail in other words, so only
// the code can know where a summary comes from. All data here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudAllows } from '../src/cloud-privacy.ts';
import { digestAsk } from '../src/instrumentality.ts';
import { fillLcl, type Recalled } from '../src/misato.ts';
import { namedSources } from '../src/outside-text.ts';
import { pruneRetention } from '../src/retention.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

const DUE = '2099-01-15T09:00:00Z';
const MAIL = { tainted: true, from: 'sender@example.test', subject: 'Garden fair' };
const day = (d: number, hour = 12) => new Date(Date.UTC(2030, 0, d, hour));
const withStore = (run: (store: Store) => void) => () => {
  const store = new Store(':memory:');
  try {
    run(store);
  } finally {
    store.close();
  }
};
/** One earlier exchange; `outside`: it read an invented mail. */
function exchange(store: Store, text: string, now: Date, outside = false): string {
  const id = store.ledger.openSortie('misato', text, 'trusted', now);
  store.ledger.note(id, 'misato.request', { text }, now);
  if (outside) {
    const { actionId } = store.ledger.propose(id, { tool: 'reminders.list', args: {}, stage: 'production' }, now);
    store.ledger.finished(id, actionId, 'gmail.read', { result: MAIL }, now);
    store.ledger.intake(id, 'tool:gmail.read', 'tainted', now);
  }
  return id;
}
/** A summary of `requests` over one day; without them as an older version of NERV stored it. */
const summary = (store: Store, d: number, text: string, exchanges: number, requests?: string[]) =>
  store.memory.saveEpisode({
    since: day(d, 0).toISOString(),
    until: day(d + 1, 0).toISOString(),
    summary: text,
    exchanges,
    proposed: 0,
    ...(requests ? { requests } : {}),
  });
/** A new request that recalled the summary, and what the gate says to a reminder in it. */
function after(store: Store, episode: string, now = new Date()) {
  const id = store.ledger.openSortie('misato', 'Fixture request', 'trusted', now);
  store.ledger.intake(id, `memory:${episode}`, 'tainted', now);
  return {
    id,
    ...store.runAction(id, { tool: 'reminders.add', args: { title: 'Call Ada', due: DUE }, stage: 'production' }),
  };
}

test(
  'B-585-T05: a change after a recalled summary with a mail waits for a card that names the day and the mail',
  withStore((store) => {
    const mail = exchange(store, 'What does the mail say?', day(1), true);
    const own = exchange(store, 'I water the basil on Mondays', day(1));
    const marked = after(store, summary(store, 1, 'A fair for plants was announced.', 1, [mail]).id);
    assert.equal(marked.outcome, 'approval');
    assert.match(marked.reason, /summary written on 2030-01-02/);
    assert.match(marked.reason, /mail "Garden fair" from "sender@example\.test"/);
    assert.equal(store.list().length, 0);
    assert.equal(after(store, summary(store, 1, 'He waters the basil.', 1, [own]).id).outcome, 'grant');
  }),
);

test(
  'B-585-T05: a change outside NERV waits for a card there too, and reading stays free',
  withStore((store) => {
    store.ledger.setExternal([{ name: 'fixture.send', effect: 'write-external' }]);
    const mail = exchange(store, 'What does the mail say?', day(1), true);
    const { id } = after(store, summary(store, 1, 'A fair for plants was announced.', 1, [mail]).id);
    const casper = { seat: 'casper', vote: 'approve', reason: 'Fixture', confidence: 1 } as const;
    const sent = store.runAction(id, { tool: 'fixture.send', args: {}, stage: 'production', casper });
    assert.equal(sent.outcome, 'approval', sent.reason);
    assert.match(sent.reason, /Garden fair/);
    assert.equal(store.runAction(id, { tool: 'reminders.list', args: {}, stage: 'production' }).outcome, 'grant');
  }),
);

test(
  'B-585-T05: the mark survives a later summary, forgetting and restoring',
  withStore((store) => {
    const mail = exchange(store, 'What does the mail say?', day(1), true);
    const first = summary(store, 1, 'A fair for plants was announced.', 1, [mail]);
    const next = exchange(store, 'When is the fair?', day(2));
    store.ledger.intake(next, `memory:${first.id}`, 'tainted', day(2));
    const second = summary(store, 2, 'He asked about the fair.', 1, [next]);
    const r = after(store, second.id);
    assert.equal(r.outcome, 'approval');
    assert.match(r.reason, /summary written on 2030-01-03.*Garden fair/);
    assert.ok(store.memory.forgetEpisode(first.id, 'owner'));
    assert.ok(store.memory.restoreEpisode(first.id, 'owner'));
    assert.equal(after(store, first.id).outcome, 'approval');
  }),
);

test(
  'B-585-T05: a server marked as the owner’s own does not count in a summary, and counts again without the mark',
  withStore((store) => {
    const id = exchange(store, 'How is the tent?', day(1));
    store.ledger.intake(id, 'mcp:garden.status', 'tainted', day(1));
    const e = summary(store, 1, 'The tent was fine.', 1, [id]).id;
    store.ledger.setExternal([{ name: 'garden.status', effect: 'read', mine: true }]);
    assert.equal(after(store, e).outcome, 'grant');
    store.ledger.setExternal([{ name: 'garden.status', effect: 'read' }]);
    const r = after(store, e);
    assert.equal(r.outcome, 'approval');
    assert.match(r.reason, /garden\.status/);
  }),
);

test(
  'B-585-T05: a summary written before this change is judged by the requests of its period, and as outside when some are missing',
  withStore((store) => {
    exchange(store, 'I water the basil on Mondays', day(1));
    exchange(store, 'What does the mail say?', day(3), true);
    exchange(store, 'I water the mint on Fridays', day(3));
    assert.equal(after(store, summary(store, 1, 'He waters the basil.', 1).id).outcome, 'grant');
    const mixed = after(store, summary(store, 3, 'A fair for plants; the mint.', 2).id);
    assert.equal(mixed.outcome, 'approval');
    assert.match(mixed.reason, /Garden fair/);
    const missing = after(store, summary(store, 1, 'He waters the basil.', 2).id);
    assert.equal(missing.outcome, 'approval');
    assert.match(missing.reason, /summary written on 2030-01-02/);
  }),
);

// F-137-T03 blanks a request's words after 90 days and, since B-585-T07, a summary's after 365; before, it deleted the summary.
test('B-585-T05: the mark stays when the nightly prune has blanked the requests of a summary, and his own part stays free', async () => {
  const store = new Store(':memory:');
  try {
    const mail = exchange(store, 'What does the mail say?', day(1), true);
    const own = exchange(store, 'I water the basil on Mondays', day(1));
    for (const id of [mail, own]) store.ledger.close(id, 'done', day(1));
    const marked = summary(store, 1, 'A fair for plants was announced.', 1, [mail]).id;
    const free = summary(store, 1, 'He waters the basil.', 1, [own]).id;
    const older = summary(store, 1, 'A fair for plants; the basil.', 2).id;
    store.db.prepare('UPDATE episodes SET created=?').run(day(2).toISOString());
    const pruned = await pruneRetention(store.db, day(120));
    assert.deepEqual([pruned.sorties, pruned.episodes], [2, undefined]);
    assert.equal(after(store, marked).outcome, 'approval');
    assert.equal(after(store, older).outcome, 'approval');
    assert.equal(after(store, free).outcome, 'grant');
  } finally {
    store.close();
  }
});

test('B-585-T05: a conversation that recalled a summary keeps the mark once that summary is deleted; a saved fact has none', () => {
  const store = new Store(':memory:');
  try {
    const mail = exchange(store, 'What does the mail say?', day(1), true);
    const first = summary(store, 1, 'A fair for plants was announced.', 1, [mail]).id;
    const asked = exchange(store, 'When is the fair?', day(2));
    store.ledger.intake(asked, `memory:${first}`, 'tainted', day(2));
    const later = summary(store, 2, 'He asked about the fair.', 1, [asked]).id;
    store.db.prepare('DELETE FROM episodes WHERE id=?').run(first);
    assert.notDeepEqual(store.ledger.outsideText(asked), []);
    assert.equal(after(store, later).outcome, 'approval');
    const fact = store.memory.add('The owner likes basil', 'owner').id;
    assert.equal(after(store, fact).outcome, 'grant');
    store.memory.forget(fact, 'owner');
    assert.equal(after(store, fact).outcome, 'grant');
  } finally {
    store.close();
  }
});

test('B-585-T07: past its year a summary has no words, and what recalled it asks only when one of its requests held text from outside', async () => {
  const store = new Store(':memory:');
  try {
    const mail = exchange(store, 'What does the mail say?', day(1), true);
    const own = exchange(store, 'I water the basil on Mondays', day(1));
    const lines: { asked: string; later: string }[] = [];
    for (const [request, text] of [
      [own, 'He waters the basil.'],
      [mail, 'A fair for plants was announced.'],
    ] as const) {
      const first = summary(store, 1, text, 1, [request]).id;
      const asked = exchange(store, 'What did I say?', day(2));
      store.ledger.intake(asked, `memory:${first}`, 'tainted', day(2));
      const later = summary(store, 2, 'He asked about it.', 1, [asked]).id;
      const written = store.db.prepare('UPDATE episodes SET created=? WHERE id=?');
      written.run(day(1).toISOString(), first);
      written.run(day(100).toISOString(), later);
      lines.push({ asked, later });
    }
    // One of an older version, without its requests: it goes by those of its period, also once its words are gone.
    const older = summary(store, 1, 'The basil and a fair.', 2).id;
    store.db.prepare('UPDATE episodes SET created=? WHERE id=?').run(day(1).toISOString(), older);
    for (const { id } of store.db.prepare('SELECT id FROM sorties').all() as { id: string }[])
      store.ledger.close(id, 'done', day(2));
    assert.equal((await pruneRetention(store.db, day(400))).episodes, 3);
    assert.deepEqual(store.memory.recallEpisodes('basil fair plants waters', 5), []);
    const [his, marked] = lines as [(typeof lines)[0], (typeof lines)[0]];
    assert.deepEqual(store.ledger.outsideText(his.asked), []);
    assert.equal(after(store, his.later).outcome, 'grant');
    assert.notDeepEqual(store.ledger.outsideText(marked.asked), []);
    const card = after(store, marked.later);
    assert.equal(card.outcome, 'approval');
    assert.match(card.reason, /a mail whose words are no longer kept/);
    assert.doesNotMatch(card.reason, /…/);
    assert.equal(after(store, older).outcome, 'approval');
  } finally {
    store.close();
  }
});

test('B-585-T07: a card says so when the mail, the page or the note it would name is no longer kept', () => {
  const gone = '…';
  const mail = { subject: gone, from: gone };
  assert.deepEqual(namedSources(mail), ['a mail whose words are no longer kept']);
  assert.deepEqual(namedSources({ messages: [mail, { subject: 'Fair', from: 'a@example.test' }] }), [
    'a mail whose words are no longer kept',
    'mail "Fair" from "a@example.test"',
  ]);
  assert.deepEqual(namedSources({ after: { url: gone } }), ['a page whose address is no longer kept']);
  assert.deepEqual(namedSources({ citations: [gone] }), ['saved FPV notes whose source is no longer kept']);
});

test('B-585-T05: the copy on another base keeps the mark', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const main = new Store(':memory:');
  const standby = new Store(':memory:');
  try {
    const mail = exchange(main, 'What does the mail say?', day(1), true);
    const { id } = summary(main, 1, 'A fair for plants was announced.', 1, [mail]);
    const source = { root: 'root-fp-1', sourceBaseId: 'NERV-01', coordinatorEpoch: 4, coordinatorFence: 19 };
    const { chunks } = main.exportCoordinatorSnapshot({ ...source, headSeq: 1, privateKey });
    standby.importStandbySnapshot({
      frames: chunks,
      publicKey,
      expectedRoot: 'root-fp-1',
      expectedMainBaseId: 'NERV-01',
    });
    const asked = standby.ledger.openSortie('misato', 'Fixture request', 'trusted');
    standby.ledger.intake(asked, `memory:${id}`, 'tainted');
    assert.match(standby.ledger.outsideText(asked).join(), /Garden fair/);
  } finally {
    main.close();
    standby.close();
  }
});

test(
  'B-585-T05: memory.recall, here or asked from another base, returns facts and never a summary',
  withStore((store) => {
    const mail = exchange(store, 'What does the mail say?', day(1), true);
    summary(store, 1, 'A fair for plants was announced.', 1, [mail]);
    const id = store.ledger.openSortie('misato', 'Fixture request', 'trusted');
    const r = store.runAction(id, { tool: 'memory.recall', args: { query: 'plants fair' }, stage: 'production' });
    assert.deepEqual(r.result, []);
  }),
);

test('B-585-T05: at night the model gets his own conversations and those with outside text apart, and a fact from the second names the mail', async () => {
  const asked: string[] = [];
  const model = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        const prompt = (JSON.parse(raw) as { messages: { content: string }[] }).messages.at(-1)!.content;
        asked.push(prompt);
        const content = prompt.includes('mail say')
          ? '{"summary":"A fair for plants was announced.","facts":["The owner likes plant fairs"]}'
          : '{"summary":"He waters the basil.","facts":["The owner waters the basil on Mondays"]}';
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
      });
  });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  const home = mkdtempSync(join(tmpdir(), 'nerv-summary-'));
  const baseUrl = `http://127.0.0.1:${(model.address() as { port: number }).port}/v1`;
  writeFileSync(join(home, 'config.json'), JSON.stringify({ models: { local: { baseUrl, model: 'm' } } }));
  const path = join(home, 'nerv.sqlite');
  const hour = new Date(Date.now() - 3_600_000);
  const seed = new Store(path, undefined, { home });
  const own = exchange(seed, 'I water the basil on Mondays', hour);
  const mail = exchange(seed, 'What does the mail say?', hour, true);
  seed.close();
  const runtime = new Runtime(path, undefined, home);
  try {
    await runtime.ready();
    const r = await runtime.consolidate!();
    assert.deepEqual({ exchanges: r.exchanges, proposed: r.proposed }, { exchanges: 2, proposed: 2 });
    const digests = asked.filter((p) => p.includes('"exchanges"'));
    assert.equal(digests.length, 2, 'one call for each part');
    for (const p of digests) assert.ok(!(p.includes('basil') && p.includes('mail say')), 'never both in one call');
    const cards = await runtime.approvals();
    const reason = (text: string) => cards.find((c) => c.card.args.text === text)!.card.reason;
    assert.match(
      reason('The owner likes plant fairs'),
      /comes from a conversation with text from outside: mail "Garden fair" from "sender@example\.test"/,
    );
    assert.doesNotMatch(reason('The owner waters the basil on Mondays'), /outside/);
    assert.deepEqual(await runtime.consolidate!().then((n) => n.exchanges), 0, 'the next night starts after both');
    const store = new Store(path, undefined, { home });
    try {
      const recalled = (words: string) => store.memory.recallEpisodes(words)[0]!;
      assert.deepEqual(recalled('plants').requests, [mail]);
      assert.deepEqual(recalled('basil').requests, [own]);
      assert.equal(after(store, recalled('plants').id).outcome, 'approval');
      assert.equal(after(store, recalled('basil').id).outcome, 'grant');
      assert.equal(store.memory.list().length, 0, 'no fact is saved without his card');
    } finally {
      store.close();
    }
  } finally {
    await runtime.close();
    await new Promise<void>((done) => model.close(() => done()));
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-585-T05: a recalled summary is read only on this Mac, whatever the cloud settings say; the nightly run follows the setting for conversations', () => {
  const marked: Recalled = { id: 'e', text: 'A fair.', shareable: false, tainted: true, kind: 'summary', when: '' };
  assert.equal(fillLcl([marked], [], 'cloud', undefined, true).memory.length, 0);
  assert.equal(fillLcl([marked], [], 'local').memory.length, 1);
  const cloud = { categories: { 'tool-results-tainted': 'allow', 'memory-summaries': 'allow' } } as never;
  assert.equal(cloudAllows(cloud, 'conversation'), false, 'the nightly run asks this one, also for outside text');
  assert.equal(digestAsk([{ request: 'x', tainted: true }], 'en', 'local').privacy, 'local-only');
});

test(
  'B-585-T05: a print whose approval came after its request says to start a new conversation',
  withStore((store) => {
    const run = (result: unknown) => {
      const id = store.ledger.openSortie('misato', 'Fixture print', 'trusted');
      const { actionId } = store.ledger.propose(id, { tool: 'reminders.list', args: {}, stage: 'production' });
      const { sortiesController } = store as unknown as {
        sortiesController: { ran(...args: unknown[]): { result: { reply: string } } };
      };
      return sortiesController.ran(id, actionId, 'fleet.print', { result }, performance.now(), false).result.reply;
    };
    assert.match(run({ blueprint: { base: 'NERV-02', phrase: 'print a clip' } }), /start a new conversation/i);
    const prepared = { plan: 'clip', request: { prints: 1 }, material: 'PLA', externalSpool: false };
    assert.match(run({ remote: { base: 'NERV-02', prepared } }), /start a new conversation/i);
  }),
);
