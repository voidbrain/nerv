import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { captureReplicationBatch, installReplicationCapture, replicationBatchAt } from '../src/coordinator-shipping.ts';
import { COORDINATOR_STATE_SCHEMA, importCoordinatorSnapshotToStandby } from '../src/coordinator-snapshot.ts';
import { createPeerHandlers } from '../src/peer-handlers.ts';
import { Store } from '../src/store.ts';

/**
 * What a picture said stays on the computer that read it: another base gets the records of such a request, and of the
 * later ones that know it, without their words. Real stores, invented data.
 */
const CODE = 'ZAFFERANO-42';
const AT = '2026-12-30T08:00:00.000Z';
const LATER = '2099-01-01T00:00:00.000Z';
const source = { root: 'root-test', sourceBaseId: 'NERV-01' };

/** A store that is the active main, with the capture of its changes on. */
function main(t: TestContext): Store {
  const store = new Store(':memory:');
  t.after(() => store.close());
  store.db.exec(COORDINATOR_STATE_SCHEMA);
  store.db.exec(
    "INSERT INTO coordinator_state(id,coordinator_epoch,coordinator_fence,replication_mode,head_seq,lease_expires_at) VALUES (1,2,3,'active',0,0)",
  );
  installReplicationCapture(store.db);
  return store;
}

/** One request with all that a request can leave: a picture's words are in each part, or `kept` is not set. */
function request(store: Store, id: string, kept: boolean, word: string) {
  const run = (sql: string, ...values: (string | number | null)[]) => store.db.prepare(sql).run(...values);
  const event = (kind: string, payload: object, action: string | null = null) =>
    run(
      'INSERT INTO events(sortie_id,action_id,kind,payload,created) VALUES(?,?,?,?,?)',
      ...[id, action, kind, JSON.stringify(payload), AT],
    );
  run(
    "INSERT INTO sorties(id,source,title,trust,status,created) VALUES(?,'misato',?,'tainted','open',?)",
    ...[id, `Domanda su ${word}`, AT],
  );
  event('sortie.opened', { title: `Domanda su ${word}`, source: 'misato' });
  event('misato.request', {
    ...{ text: `Che cosa dice ${word}?`, conversation: 'dashboard:a', route: 'local' },
    ...(kept ? { kept: 'picture', picture: { id: 'p-1', sha256: 'ab'.repeat(32) } } : {}),
  });
  event('misato.consult', { advice: `Leggi ${word}`, model: 'small:12b', durationMs: 12 });
  const ballot = {
    ...{ effect: 'write-local', pattern: 'orange', executor: 'eva-00', outcome: 'approval', reason: `per ${word}` },
    ...{ verdicts: [{ seat: 'casper', vote: 'approve', reason: `dice ${word}` }], sync: { value: 90, inputs: {} } },
  };
  const args = { title: `Chiama ${word}`, [word]: 42 };
  run(
    'INSERT INTO actions(id,sortie_id,tool,args,ballot,created) VALUES(?,?,?,?,?,?)',
    ...[`${id}-x`, id, 'reminders.add', JSON.stringify(args), JSON.stringify(ballot), AT],
  );
  event('ballot', ballot, `${id}-x`);
  const card = { sortieId: id, actionId: `${id}-x`, tool: 'reminders.add', args, ...ballot, expires: LATER };
  run(
    'INSERT INTO approvals(id,action_id,card,expires) VALUES(?,?,?,?)',
    ...[`${id}-a`, `${id}-x`, JSON.stringify(card), LATER],
  );
  run(
    'INSERT INTO kaji_outbox VALUES(?,?,?,?,?,?,?,NULL,NULL)',
    ...[`${id}-o`, id, 'NERV-02', 'files.note', JSON.stringify(args), `Domanda su ${word}`, AT],
  );
  event('misato.step', { step: { tool: 'reminders.add', args, outcome: 'approval', reason: word }, durationMs: 5 });
  event('action.done', { tool: 'reminders.list', result: [{ title: word }], durationMs: 5 }, `${id}-x`);
  event('misato.waiting', { approvalIds: [`${id}-a`] });
  event('misato.reply', { text: `Dice ${word}.`, durationMs: 9, model: 'small:12b' });
}

const rows = (db: DatabaseSync, table: string) =>
  db
    .prepare(`SELECT * FROM ${table}`)
    .all()
    .map((row) => ({ ...row })) as Record<string, string | null>[];

/** What a standby holds of the two requests, by a seed or by a batch. */
function check(standby: DatabaseSync, whole: string) {
  assert.ok(!whole.includes(CODE), 'no word of the picture');
  assert.ok(!whole.includes('Domanda su Z') && !whole.includes('Che cosa dice Z'));
  assert.equal(whole.split('PAROLE-7').length > 8, true, 'any other request goes whole');
  const marks = rows(standby, 'events').map((e) => [e.sortie_id, e.kind]);
  assert.deepEqual(
    marks.filter(([id]) => id === 'pic').map(([, kind]) => kind),
    marks.filter(([id]) => id === 'other').map(([, kind]) => kind),
    'every record is there',
  );
  const kept = rows(standby, 'events').find((e) => e.sortie_id === 'pic' && e.kind === 'misato.request');
  const { text, ...mark } = JSON.parse(kept!.payload!) as Record<string, unknown>;
  assert.equal(text, 'not shown here');
  assert.equal(mark.kept, 'picture', 'still marked, so it stays hidden there too');
  assert.equal(mark.route, 'local');
  const reply = rows(standby, 'events').find((e) => e.sortie_id === 'pic' && e.kind === 'misato.reply');
  assert.deepEqual(JSON.parse(reply!.payload!), { text: 'not shown here', durationMs: 9, model: 'small:12b' });
  // A base that takes over has nothing of it to run, to approve or to go on with.
  const by = (table: string, id: string) => rows(standby, table).find((r) => r.id === id)!;
  assert.notEqual(by('sorties', 'pic').status, 'open');
  assert.equal(by('sorties', 'other').status, 'open');
  assert.ok(by('approvals', 'pic-a').expires! < AT);
  assert.equal(by('approvals', 'other-a').expires, LATER);
  assert.ok(by('kaji_outbox', 'pic-o').done);
  assert.equal(by('kaji_outbox', 'other-o').done, null);
  assert.equal(by('actions', 'pic-x').args, '{}');
}

function seed(store: Store) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const at = { coordinatorEpoch: 2, coordinatorFence: 3, headSeq: 0, headDigest: '0'.repeat(64) };
  const exported = store.exportCoordinatorSnapshot({ ...source, ...at, privateKey });
  const standby = new Store(':memory:');
  importCoordinatorSnapshotToStandby({
    ...{ standbyDb: standby.db, frames: exported.chunks, publicKey },
    ...{ expectedRoot: source.root, expectedMainBaseId: source.sourceBaseId },
  });
  return { standby, whole: Buffer.concat(exported.chunks).toString('utf8') };
}

test('a standby is seeded without the words of a request about a picture', (t) => {
  const store = main(t);
  request(store, 'pic', true, CODE);
  request(store, 'other', false, 'PAROLE-7');
  const { standby, whole } = seed(store);
  t.after(() => standby.close());
  check(standby.db, whole);
  assert.ok(JSON.stringify(rows(store.db, 'events')).includes(CODE), 'here they are still whole');
});

test('nor is it told them later, change by change, nor from the kept batches', (t) => {
  const store = main(t);
  const { standby } = seed(store);
  t.after(() => standby.close());
  request(store, 'pic', true, CODE);
  request(store, 'other', false, 'PAROLE-7');
  const batch = captureReplicationBatch(store.db, source)!;
  assert.ok(batch.changes.length > 20);
  const again = replicationBatchAt(store.db, 2, batch.seq)!;
  assert.ok(!JSON.stringify([again, rows(store.db, 'coordinator_replication_log')]).includes(CODE));
  standby.db.exec('PRAGMA foreign_keys = OFF');
  for (const change of batch.changes) {
    assert.equal(change.op, 'upsert');
    if (change.op !== 'upsert') continue;
    const cols = Object.keys(change.row);
    standby.db
      .prepare(`INSERT OR REPLACE INTO ${change.table}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`)
      .run(...(Object.values(change.row) as string[]));
  }
  check(standby.db, JSON.stringify(batch));
});

test('a request noted before NERV knows what it is about goes without its title until it ends', (t) => {
  const store = main(t);
  store.db.exec(
    `INSERT INTO sorties(id,source,title,trust,status,created) VALUES('new','misato','Domanda su ${CODE}','trusted','open','${AT}');
     INSERT INTO events(sortie_id,kind,payload,created) VALUES('new','sortie.opened','{"source":"misato","title":"Domanda su ${CODE}"}','${AT}')`,
  );
  assert.ok(!JSON.stringify(captureReplicationBatch(store.db, source)).includes(CODE));
  store.db.exec("UPDATE sorties SET status='done' WHERE id='new'");
  assert.ok(JSON.stringify(captureReplicationBatch(store.db, source)).includes(CODE), 'it was about no picture');
});

/** The answers to another base, over the real store: its limits are the ones a stand-in could hide. */
const peer = (store: Store, more: object = {}) =>
  createPeerHandlers({
    base: { id: 'NERV-01', name: 'Main' },
    getAoba: () => undefined,
    bases: async () => [],
    decide: async () => ({ decision: 'approve', result: { title: CODE } }),
    chat: async () => ({
      sortieId: 'pic',
      reply: `Dice ${CODE}.`,
      steps: [{ result: CODE }],
      waiting: [{ reason: CODE }],
    }),
    sortie: async (id: string) => store.sortie(id) ?? null,
    events: async (id: string, after: number, limit: number) => store.events(id, after, limit),
    kept: async (ids: string[]) => store.keptHere(ids),
    ...more,
  });

test('another base that asks for the record of a request about a picture gets it without its words', async (t) => {
  const store = main(t);
  request(store, 'pic', true, CODE);
  request(store, 'other', false, 'PAROLE-7');
  const pic = await peer(store).onSortie('NERV-02', 'pic');
  assert.equal(pic?.events.length, 8);
  assert.ok(!JSON.stringify(pic).includes(CODE));
  assert.equal(pic?.sortie.id, 'pic');
  assert.equal(pic?.sortie.status, 'open');
  const other = await peer(store).onSortie('NERV-02', 'other');
  assert.deepEqual(other, { sortie: store.sortie('other'), events: store.events('other', 0, 50) });
});

test('so it does when the page it gets does not say what the request is about', async (t) => {
  const store = main(t);
  request(store, 'pic', true, CODE);
  for (const events of [async () => [], async (id: string) => store.events(id, 3, 50)]) {
    const pic = await peer(store, { events }).onSortie('NERV-02', 'pic');
    assert.ok(!JSON.stringify(pic).includes(CODE));
  }
});

test('an answer and a decision that know a picture are one line for another base', async (t) => {
  const store = main(t);
  request(store, 'pic', true, CODE);
  request(store, 'other', false, 'PAROLE-7');
  const base = { id: 'NERV-01', name: 'Main' };
  assert.deepEqual(await peer(store).onChat('NERV-02', 'Perché S-1A2B?'), {
    ...{ sortieId: 'pic', steps: [], waiting: [], base },
    reply: "La risposta a S-PIC riguarda un'immagine: leggila sulla base principale.",
  });
  const command = { sortieId: '', about: ['pic'], command: true, reply: CODE, confirmSpear: { goal: CODE } };
  const said = await peer(store, { chat: async () => command }).onChat('NERV-02', '/why S-1A2B');
  assert.ok(!JSON.stringify(said).includes(CODE));
  const plain = { sortieId: 'other', reply: 'PAROLE-7', steps: [], waiting: [] };
  assert.deepEqual(await peer(store, { chat: async () => plain }).onChat('NERV-02', 'x'), { ...plain, base });
  assert.equal(await peer(store).onDecide('pic-a', 'approve', 'NERV-02'), 'Approved.');
  assert.match(await peer(store).onDecide('other-a', 'approve', 'NERV-02'), /ZAFFERANO/);
  const unread = peer(store, { chat: async () => plain, kept: () => Promise.reject(new Error('busy')) });
  assert.ok(!JSON.stringify(await unread.onChat('NERV-02', 'x')).includes('PAROLE-7'));
});
