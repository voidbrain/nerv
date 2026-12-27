// F-137-T03: what the nightly prune must leave as it was: rows other tables name, jobs and runs the owner still has to
// settle, where a text came from, the Chronicle's first entries, a standby base. Invented databases only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.ts';
import { gatherMilestones } from '../src/chronicle.ts';
import { installReplicationCapture, KEEP_REPLICATION_BATCHES } from '../src/coordinator-shipping.ts';
import {
  appendReplicationBatchInTransaction,
  applyReplicationBatch,
  COORDINATOR_REPLICATION_SCHEMA,
} from '../src/coordinator-replication.ts';
import { COORDINATOR_STATE_SCHEMA } from '../src/coordinator-snapshot.ts';
import { DELETED_WITH, FIRST_PRUNE_DIR, NIGHT_ROWS, nightlyPrune, pruneRetention } from '../src/retention.ts';

const NOW = new Date('2031-06-15T03:00:00.000Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const at = (days: number) => new Date(ago(days));
type Row = Record<string, string | number | null>;

/** Adds a row with every column that must be filled; `given` sets the ones that matter. */
function add(db: DatabaseSync, table: string, given: Row) {
  const columns = db.prepare(`PRAGMA table_info("${table}")`).all() as {
    name: string;
    type: string;
    notnull: number;
    dflt_value: unknown;
    pk: number;
  }[];
  const row: Row = {};
  for (const c of columns)
    if ((c.notnull || c.pk) && c.dflt_value === null && !(c.name in given))
      row[c.name] = /INT|REAL/.test(c.type) ? 1 : 'x';
  Object.assign(row, given);
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO "${table}"(${names.map((n) => `"${n}"`).join(',')}) VALUES(${names.map(() => '?').join(',')})`,
  ).run(...names.map((n) => row[n]!));
}

/** An old request that read something from outside, or not. */
function request(store: Store, days: number, source = '', title = 'Neutral ask') {
  const id = store.ledger.openSortie('misato', title, 'trusted', at(days));
  if (source) store.ledger.intake(id, source, 'tainted');
  return id;
}

test('F-137-T03: every table that names a pruned row is handled, also one added later', async () => {
  const store = new Store(':memory:');
  const db = store.db;
  try {
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as {
        name: string;
      }[]
    ).map((t) => t.name);
    const links = tables.flatMap((child) =>
      (
        db.prepare(`PRAGMA foreign_key_list("${child}")`).all() as { table: string; from: string; on_delete: string }[]
      ).map((k) => ({ child, column: k.from, parent: k.table, cascade: k.on_delete === 'CASCADE' })),
    );
    const missing = links.filter(
      (l) =>
        l.parent in DELETED_WITH &&
        !l.cascade &&
        !DELETED_WITH[l.parent]!.some((d) => d.table === l.child && d.column === l.column),
    );
    assert.deepEqual(missing, [], 'add the table to DELETED_WITH in src/retention.ts');

    // A read message with a row in each table that names one: the prune takes them all.
    add(db, 'deliveries', { id: 'old', message: 'Neutral', created: ago(200), read_at: ago(100), reminder_id: null });
    const sortie = store.ledger.openSortie('owner', 'Neutral', 'trusted', at(1));
    const card = { id: 'card', action_id: 'act', card: '{}', expires: ago(-1) };
    add(db, 'actions', { id: 'act', sortie_id: sortie, args: '{}', ballot: '{}', created: ago(1) });
    add(db, 'approvals', card);
    const naming = links.filter((l) => l.parent === 'deliveries');
    assert.ok(naming.length >= 8);
    for (const l of naming)
      add(db, l.child, {
        [l.column]: 'old',
        ...(l.child === 'watch_notices' ? { sortie_id: sortie } : {}),
        ...(l.child === 'approval_deliveries' ? { approval_id: 'card' } : {}),
        ...(l.child === 'delivery_channels' ? { channel: 'push' } : {}),
      });
    await pruneRetention(db, NOW);
    for (const t of ['deliveries', ...naming.map((l) => l.child)])
      assert.equal((db.prepare(`SELECT count(*) AS n FROM "${t}"`).get() as { n: number }).n, 0, t);
  } finally {
    store.close();
  }
});

test('F-137-T03: an uncertain or running job and a blocked run stay, with the request they belong to', async () => {
  const store = new Store(':memory:');
  const db = store.db;
  try {
    const ids: Record<string, string> = {};
    for (const state of ['running', 'uncertain', 'reconciled', 'completed']) {
      ids[state] = request(store, 400, '', `Neutral ${state}`);
      add(db, 'eva_jobs', {
        id: state,
        sortie_id: ids[state]!,
        state,
        started: ago(400),
        ended: ago(399),
        lock_key: state,
      });
    }
    for (const status of ['blocked', 'running', 'completed']) {
      ids['run-' + status] = request(store, 400, '', `Neutral run ${status}`);
      db.prepare("INSERT INTO orchestration_runs VALUES(?,?,?,'{}','{}',?,?)").run(
        status,
        ids['run-' + status]!,
        status,
        ago(400),
        ago(399),
      );
    }
    for (const id of Object.values(ids))
      db.prepare("UPDATE sorties SET status='done',closed=? WHERE id=?").run(ago(398), id);
    await pruneRetention(db, NOW);
    const left = (sql: string) =>
      db
        .prepare(sql)
        .all()
        .map((r) => Object.values(r)[0]);
    assert.deepEqual(left('SELECT id FROM eva_jobs ORDER BY id'), ['running', 'uncertain']);
    assert.deepEqual(left('SELECT id FROM orchestration_runs ORDER BY id'), ['blocked', 'running']);
    const title = (k: string) =>
      (db.prepare('SELECT title FROM sorties WHERE id=?').get(ids[k]!) as { title: string }).title;
    for (const k of ['running', 'uncertain', 'run-blocked', 'run-running']) assert.match(title(k), /Neutral/, k);
    for (const k of ['reconciled', 'completed', 'run-completed']) assert.equal(title(k), '', k);
  } finally {
    store.close();
  }
});

test('F-137-T03: what came from outside still counts as outside once its text is gone', async () => {
  const store = new Store(':memory:');
  const db = store.db;
  const done = (sortie: string, action: string, tool: string, args: object, result: object) => {
    add(db, 'actions', {
      id: action,
      sortie_id: sortie,
      tool,
      args: JSON.stringify(args),
      ballot: '{}',
      created: ago(200),
    });
    db.prepare("INSERT INTO events(sortie_id,action_id,kind,payload,created) VALUES(?,?,'action.done',?,?)").run(
      sortie,
      action,
      JSON.stringify({ tool, result }),
      ago(200),
    );
  };
  const documentRow = (id: string, tainted: number, sortie: string | null) =>
    add(db, 'saved_documents', {
      id,
      title: 'Neutral soup',
      body: 'Boil',
      status: 'active',
      tainted,
      sortie_id: sortie,
    });
  try {
    const mail = request(store, 200, 'tool:gmail.read');
    done(
      mail,
      'a1',
      'gmail.read',
      { id: 'm1' },
      { subject: 'Private subject', from: 'someone@example.invalid', text: 'Private words' },
    );
    // A document that request edited: named only by the edit's own values.
    documentRow('doc', 0, null);
    done(mail, 'a2', 'docs.edit', { id: 'doc', body: 'Private words' }, { id: 'doc', title: 'Private title' });
    add(db, 'grants', {
      id: 'g',
      action_id: 'a2',
      tool: 'docs.edit',
      args_hash: 'h',
      expires: ago(199),
      used: ago(199),
    });
    // One that read that document, and one of the owner's own data only.
    const reader = request(store, 200, 'tool:docs.show');
    done(reader, 'a3', 'docs.show', { id: 'doc' }, { id: 'doc', title: 'Private title', body: 'Private words' });
    const listed = request(store, 200, 'tool:docs.list');
    done(listed, 'a4', 'docs.list', {}, { documents: [{ id: 'doc', title: 'Private title' }] });
    const own = request(store, 200, 'tool:reminders.list');
    const forwarded = request(store, 200, `conversation:${mail}`);
    for (const id of [mail, reader, listed, own, forwarded]) store.ledger.close(id, 'done', at(199));
    const later = request(store, 1, `conversation:${mail}`);

    const outside = () =>
      [mail, reader, listed, own, forwarded, later].map((id) => store.ledger.outsideText(id).length > 0);
    const before = outside();
    assert.deepEqual(before, [true, true, true, false, true, true]);
    const trust = () => [mail, reader, own, later].map((id) => store.ledger.gateTrust(id));
    const trusted = trust();
    assert.equal(store.ledger.documentText('doc'), 'outside');

    await pruneRetention(db, NOW);
    assert.deepEqual(outside(), before);
    assert.deepEqual(trust(), trusted);
    assert.equal(store.ledger.documentText('doc'), 'outside');
    const kept = JSON.stringify([
      db.prepare('SELECT payload FROM events WHERE sortie_id<>?').all(later),
      db.prepare('SELECT args FROM actions').all(),
    ]);
    assert.doesNotMatch(kept, /Private|someone|Neutral/);
  } finally {
    store.close();
  }
});

test('F-137-T03: a record without its source or trust counts as text from outside', () => {
  const store = new Store(':memory:');
  try {
    for (const [kind, payload] of [
      ['sortie.opened', '{}'],
      ['context.intake', '{}'],
      ['context.intake', '{"source":"tool:docs.show","trust":"tainted"}'],
    ] as const) {
      const id = store.ledger.openSortie('misato', 'Neutral', 'trusted');
      const insert = store.db.prepare('INSERT INTO events(sortie_id,kind,payload,created) VALUES(?,?,?,?)');
      insert.run(id, kind, payload, ago(200));
      insert.run(id, 'action.done', '{"tool":"docs.show"}', ago(200));
      assert.ok(store.ledger.outsideText(id).length, `${kind} ${payload}`);
    }
  } finally {
    store.close();
  }
});

test('F-137-T03: a failed request whose values are gone is not sent again, and says why', async () => {
  const store = new Store(':memory:');
  const db = store.db;
  try {
    const id = store.ledger.openSortie('owner', 'Neutral errand', 'trusted', at(200));
    add(db, 'actions', {
      id: 'a',
      sortie_id: id,
      tool: 'reminders.add',
      args: '{"title":"Neutral"}',
      ballot: '{}',
      created: ago(200),
    });
    db.prepare("INSERT INTO events(sortie_id,action_id,kind,payload,created) VALUES(?,'a','action.failed',?,?)").run(
      id,
      '{"tool":"reminders.add","error":"Neutral error"}',
      ago(200),
    );
    store.ledger.close(id, 'failed', at(199));
    await pruneRetention(db, NOW);
    await assert.rejects(store.retrySortie(id), /no longer kept.*ask for it again/);
  } finally {
    store.close();
  }
});

test('F-137-T03: the Chronicle keeps its first entries', async () => {
  const store = new Store(':memory:');
  const db = store.db;
  try {
    const sent = (id: string, days: number) =>
      add(db, 'kaji_outbox', {
        id,
        sortie_id: 's-' + id,
        base: 'NERV-02',
        tool: 'reminders.add',
        args: '{"title":"Private"}',
        request: 'Private',
        created: ago(days),
        done: ago(days),
        result: '{"outcome":"grant","text":"Private"}',
      });
    sent('first', 400);
    sent('second', 300);
    const pilot = store.ledger.openSortie('owner', 'Neutral pilot', 'trusted', at(400));
    add(db, 'actions', {
      id: 'p',
      sortie_id: pilot,
      tool: 'pilots.create',
      args: '{"id":"ada","name":"Ada","domain":"notes"}',
      ballot: '{}',
      created: ago(400),
    });
    db.prepare("INSERT INTO events(sortie_id,action_id,kind,payload,created) VALUES(?,'p','action.done',?,?)").run(
      pilot,
      '{"tool":"pilots.create","result":{}}',
      ago(400),
    );
    store.ledger.close(pilot, 'done', at(400));
    const milestone = db.prepare('INSERT INTO milestones(at,kind,subject) VALUES(?,?,?)');
    milestone.run(ago(500), 'base.online', 'NERV-02');
    milestone.run(ago(450), 'route.down', 'local');
    milestone.run(ago(449), 'route.back', 'local');
    milestone.run(ago(440), 'base.down', 'NERV-02');
    const first = () =>
      gatherMilestones(db).filter((m) => ['remote.first', 'base.online', 'pilot.created'].includes(m.kind));
    const before = first();
    assert.equal(before.length, 3);
    await pruneRetention(db, NOW);
    assert.deepEqual(first(), before);
    assert.deepEqual(
      db
        .prepare('SELECT id,request FROM kaji_outbox')
        .all()
        .map((r) => ({ ...r })),
      [{ id: 'first', request: '' }],
    );
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM kaji_outbox').all()), /Private/);
    // The last word on what is down stays too: without it, its return would not be told.
    assert.deepEqual(
      db
        .prepare('SELECT kind FROM milestones ORDER BY id')
        .all()
        .map((r) => r.kind),
      ['base.online', 'route.back', 'base.down'],
    );
  } finally {
    store.close();
  }
});

test('F-137-T03: a record nobody can read, or a table that cannot be pruned, does not stop the others', async () => {
  const store = new Store(':memory:');
  const db = store.db;
  try {
    const id = store.ledger.openSortie('owner', 'Neutral old', 'trusted', at(200));
    db.prepare("INSERT INTO events(sortie_id,kind,payload,created) VALUES(?,'misato.reply','not json',?)").run(
      id,
      ago(200),
    );
    store.ledger.close(id, 'done', at(199));
    // A table of a later version that names a message, which this one knows nothing of.
    db.exec('CREATE TABLE later(delivery_id TEXT REFERENCES deliveries(id))');
    add(db, 'deliveries', { id: 'd', message: 'Neutral', created: ago(200), read_at: ago(100), reminder_id: null });
    db.exec("INSERT INTO later VALUES('d')");
    db.prepare("INSERT INTO milestones(at,kind,subject) VALUES(?,'nerv.updated','x')").run(ago(400));
    await assert.rejects(pruneRetention(db, NOW), /deliveries/);
    const n = (sql: string) => (db.prepare(`SELECT count(*) AS n FROM ${sql}`).get() as { n: number }).n;
    assert.equal(n("sorties WHERE title=''"), 1);
    assert.equal(n("events WHERE payload='not json'"), 0);
    assert.equal(n('milestones'), 0);
    assert.equal(n('deliveries'), 1);
    assert.throws(() => db.exec("UPDATE events SET payload='x'"), /append-only/, 'the guards are back');
  } finally {
    store.close();
  }
});

/** A home with an invented database that has something to prune. */
function home() {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-prune-'));
  const path = join(dir, 'nerv.sqlite');
  const store = new Store(path);
  store.ledger.close(store.ledger.openSortie('owner', 'Neutral old', 'trusted', at(200)), 'done', at(199));
  store.close();
  const titles = (file = path) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db
        .prepare('SELECT title FROM sorties')
        .all()
        .map((r) => r.title);
    } finally {
      db.close();
    }
  };
  return { dir, path, titles, lines: [] as string[], done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('F-137-T03: the first prune has a snapshot of its own and says what goes before it goes', async () => {
  const h = home();
  try {
    await nightlyPrune(h.path, h.dir, '2031-06-15', { now: NOW, log: (l) => h.lines.push(l) });
    assert.deepEqual(h.titles(), ['']);
    const kept = readdirSync(join(h.dir, FIRST_PRUNE_DIR)).filter((f) => f.endsWith('.sqlite'));
    assert.equal(kept.length, 1);
    assert.deepEqual(h.titles(join(h.dir, FIRST_PRUNE_DIR, kept[0]!)), ['Neutral old']);
    assert.match(h.lines.join('\n'), /sorties 1/);
    assert.doesNotMatch(h.lines.join('\n'), /Neutral/);
    // Only once, also when the owner has removed the copy.
    rmSync(join(h.dir, FIRST_PRUNE_DIR), { recursive: true });
    const store = new Store(h.path);
    store.ledger.close(store.ledger.openSortie('owner', 'Neutral next', 'trusted', at(200)), 'done', at(199));
    store.close();
    await nightlyPrune(h.path, h.dir, '2031-06-16', { now: NOW, log: () => {} });
    assert.deepEqual(h.titles(), ['', '']);
    assert.ok(!existsSync(join(h.dir, FIRST_PRUNE_DIR)));
  } finally {
    h.done();
  }
});

test('F-137-T03: without that first snapshot nothing is deleted', async () => {
  const h = home();
  try {
    // Its folder cannot be made: a file has its name.
    mkdirSync(h.dir, { recursive: true });
    writeFileSync(join(h.dir, FIRST_PRUNE_DIR), '');
    await assert.rejects(nightlyPrune(h.path, h.dir, '2031-06-15', { now: NOW, log: () => {} }));
    assert.deepEqual(h.titles(), ['Neutral old']);
  } finally {
    h.done();
  }
});

test('F-137-T03: a night takes no more than a standby base can follow, and the next night goes on', async () => {
  const store = new Store(':memory:');
  const db = store.db;
  try {
    installReplicationCapture(db);
    db.exec("UPDATE coordinator_state SET replication_mode='active' WHERE id=1");
    if (!db.prepare('SELECT 1 FROM coordinator_state').get())
      add(db, 'coordinator_state', { id: 1, replication_mode: 'active' });
    const insert = db.prepare("INSERT INTO milestones(at,kind,subject) VALUES(?,'nerv.updated','x')");
    db.exec('BEGIN');
    for (let i = 0; i < NIGHT_ROWS + 500; i++) insert.run(ago(400));
    db.exec('COMMIT');
    db.exec('DELETE FROM coordinator_replication_pending');
    const count = (t: string) => (db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
    await pruneRetention(db, NOW);
    assert.equal(count('milestones'), 500);
    // An update is noted twice, 200 notes make a batch: far fewer batches than the main keeps for a standby.
    assert.ok(count('coordinator_replication_pending') >= NIGHT_ROWS, 'the standby hears of it');
    assert.ok((NIGHT_ROWS * 2) / 200 <= KEEP_REPLICATION_BATCHES / 4);
    await pruneRetention(db, NOW);
    assert.equal(count('milestones'), 0);
  } finally {
    store.close();
  }
});

test('F-137-T03: the first copy is never written over, also when the note that it was made is gone', async () => {
  const h = home();
  const run = (date: string, notice: (line: string) => Promise<void> = async (l) => void h.lines.push(l)) =>
    nightlyPrune(h.path, h.dir, date, { now: NOW, log: () => {}, notice });
  try {
    // The owner is told first; while that fails nothing is deleted.
    await assert.rejects(
      run('2031-06-14', () => Promise.reject(new Error('Neutral inbox off'))),
      /inbox off/,
    );
    assert.deepEqual(h.titles(), ['Neutral old']);
    await run('2031-06-15');
    assert.deepEqual(h.titles(), ['']);
    assert.equal(h.lines.length, 1);
    assert.ok(h.lines[0]!.includes(join(h.dir, FIRST_PRUNE_DIR)), h.lines[0]);
    assert.match(h.lines[0]!, /only you|solo tu/i);
    assert.doesNotMatch(h.lines[0]!, /Neutral/);

    rmSync(join(h.dir, 'first-prune.json'));
    const store = new Store(h.path);
    store.ledger.close(store.ledger.openSortie('owner', 'Neutral next', 'trusted', at(200)), 'done', at(199));
    store.close();
    await run('2031-06-20');
    assert.deepEqual(h.titles(), ['', '']);
    const kept = readdirSync(join(h.dir, FIRST_PRUNE_DIR));
    assert.deepEqual(kept, ['nerv-2031-06-14.sqlite']);
    assert.deepEqual(h.titles(join(h.dir, FIRST_PRUNE_DIR, kept[0]!)), ['Neutral old']);
  } finally {
    h.done();
  }
});

test('F-137-T03: a standby takes over blanked events and rows deleted by their key, and nothing wider', () => {
  const main = new Store(':memory:');
  const standby = new Store(':memory:');
  try {
    for (const [store, mode] of [
      [main, 'active'],
      [standby, 'standby'],
    ] as const) {
      store.db.exec(COORDINATOR_STATE_SCHEMA + ';' + COORDINATOR_REPLICATION_SCHEMA);
      store.db
        .prepare(
          "INSERT INTO coordinator_state(id,coordinator_epoch,coordinator_fence,replication_mode,head_seq,state_digest) VALUES(1,2,5,?,10,'seed')",
        )
        .run(mode);
    }
    const db = standby.db;
    const id = standby.ledger.openSortie('owner', 'Neutral', 'trusted', at(200));
    const event = { ...(db.prepare('SELECT * FROM events WHERE sortie_id=? LIMIT 1').get(id) as Row) };
    for (const n of [1, 2, 3]) add(db, 'milestones', { id: n, at: ago(400), kind: 'nerv.updated', subject: 'x' });
    const rows = (table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    const events = rows('events');
    type Change = Parameters<typeof appendReplicationBatchInTransaction>[1]['changes'][number];
    const send = (change: Change) => {
      main.db.exec('BEGIN');
      const batch = appendReplicationBatchInTransaction(main.db, {
        root: 'root',
        sourceBaseId: 'NERV-01',
        changes: [change],
      });
      const apply = () => applyReplicationBatch(db, batch, { expectedRoot: 'root', expectedMainBaseId: 'NERV-01' });
      return { apply, undo: () => main.db.exec('ROLLBACK'), keep: () => main.db.exec('COMMIT') };
    };

    const wide = send({ op: 'delete', table: 'milestones', where: { kind: 'nerv.updated' } });
    assert.deepEqual(wide.apply(), { ok: false, reason: 'invalid_batch', expectedSeq: 0 });
    wide.undo();
    const gone = send({ op: 'delete', table: 'events', where: { sequence: event.sequence! } });
    assert.throws(gone.apply, /append-only/);
    gone.undo();
    assert.deepEqual([rows('milestones'), rows('events')], [3, events]);

    const one = db.prepare('SELECT id FROM milestones LIMIT 1').get() as { id: number };
    const byKey = send({ op: 'delete', table: 'milestones', where: { id: one.id } });
    assert.equal(byKey.apply().ok, true);
    byKey.keep();
    const blank = send({ op: 'upsert', table: 'events', row: { ...event, payload: '{"text":"…"}' } });
    assert.equal(blank.apply().ok, true);
    blank.keep();
    assert.deepEqual([rows('milestones'), rows('events')], [2, events]);
    assert.throws(() => db.exec('DELETE FROM events'), /append-only/);
    assert.throws(() => db.exec("UPDATE events SET payload='x'"), /append-only/);
    assert.throws(() => db.exec('DELETE FROM milestones'), /append-only/);
  } finally {
    main.close();
    standby.close();
  }
});
