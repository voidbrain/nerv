/**
 * F-174-T82: the Database window writes only after "Allow writes" for that database and session, and then only the one
 * statement of the card the owner clicked. Every database and name here is invented.
 */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { databaseApart, type DatabaseRoots } from '../src/database.ts';
import { recordDatabaseUse } from '../src/database-ledger.ts';
import { MAX_SQL, type WriteCard } from '../src/database-view.ts';
import { Permits } from '../src/database-write.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';

const AT = { place: 'project:relay', path: 'data/parts.db' };
const SCHEMA = `CREATE TABLE maker(id INTEGER PRIMARY KEY, name TEXT);
  CREATE TABLE part(id INTEGER PRIMARY KEY, name TEXT, maker_id INTEGER REFERENCES maker(id) ON DELETE CASCADE);
  CREATE TABLE log(what TEXT);
  CREATE TRIGGER made AFTER INSERT ON maker BEGIN INSERT INTO log VALUES ('made'); END;
  INSERT INTO maker VALUES (1, 'Invented Works'), (2, 'Other Works');
  INSERT INTO part VALUES (1, 'bolt', 1), (2, 'nut', 1), (3, 'cog', 2);
  DELETE FROM log;`;

async function base(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'nerv-writes-')));
  const home = join(root, 'home');
  const relay = join(home, 'code/relay');
  const data = join(home, '.nerv');
  const make = (at: string, sql = SCHEMA) => {
    mkdirSync(dirname(at), { recursive: true });
    const db = new DatabaseSync(at);
    db.exec(sql);
    db.close();
    return at;
  };
  const parts = make(join(relay, AT.path));
  const own = make(join(data, 'nerv.sqlite'));
  const roots: DatabaseRoots = {
    home,
    projects: [{ id: 'relay', label: 'relay', path: relay }],
    denied: [data],
    data,
  };
  const terminals = new Terminals({
    folders: () => [],
    record: { open: async () => 'sortie', close: async () => {} },
    layouts: { read: async () => [], save: async () => {} },
    startHost: () => ({ send: () => {}, stop: async () => {} }),
    guard: (command) => command,
    installed: () => true,
  });
  const token = 't'.repeat(32);
  const store = new Store(':memory:', undefined, { home });
  const server = makeServer(store, token, {
    terminals,
    databases: { roots: () => roots, record: async (use) => recordDatabaseUse(store.ledger, use) },
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const call = async (path: string, bearer: string, value: unknown) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, {
      method: 'POST',
      body: JSON.stringify(value),
      headers: { ...(bearer && { authorization: `Bearer ${bearer}` }), 'content-type': 'application/json' },
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const signIn = async () =>
    String(
      (await call('session/exchange', '', { code: (await call('session/codes', token, {})).body.code })).body.token,
    );
  const session = await signIn();
  const ask = (what: string, value: object, bearer = session) => call(`databases/${what}`, bearer, { ...AT, ...value });
  const allow = async (at: object = {}) => String((await ask('allow', at)).body.grant);
  const plan = async (grant: string, sql: string, at: object = {}) => {
    const r = await ask('plan', { ...at, grant, sql });
    assert.equal(r.status, 200, `${sql}: ${JSON.stringify(r.body)}`);
    return r.body as unknown as WriteCard;
  };
  const count = (table: string, at = parts) => {
    const db = new DatabaseSync(at, { readOnly: true });
    try {
      return (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    } finally {
      db.close();
    }
  };
  return {
    root,
    home,
    relay,
    data,
    parts,
    own,
    make,
    roots,
    store,
    token,
    call,
    signIn,
    session,
    ask,
    allow,
    plan,
    count,
  };
}
/** Every file under a folder with what is in it, so that a write anywhere shows. */
const files = (folder: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .map((at) => [at, createHash('sha256').update(readFileSync(at)).digest('hex')]),
  );
const DELETE = 'DELETE FROM part WHERE maker_id = 1';

test('the statement of the card runs once, on the click, and the answer says how many rows changed', async (t) => {
  const b = await base(t);
  const grant = await b.allow();
  const before = files(b.home);
  const card = await b.plan(grant, DELETE);
  assert.deepEqual(
    { ...card, card: '' },
    {
      card: '',
      sql: DELETE,
      database: 'relay · data/parts.db',
      acts: [{ act: 'DELETE', on: 'part' }],
      heavy: false,
      rows: 2,
    },
  );
  assert.deepEqual(files(b.home), before, 'the card itself writes nothing, no file beside the database either');
  const done = await b.ask('write', { grant, card: card.card, sql: DELETE });
  assert.deepEqual([done.status, done.body.changed], [200, 2]);
  assert.equal(b.count('part'), 1);
  const again = await b.ask('write', { grant, card: card.card, sql: DELETE });
  assert.deepEqual([again.status, again.body.code], [409, 'no-card'], 'a card is good for one click');
});

test('without the switch, without the click and with a card for another statement nothing is written', async (t) => {
  const b = await base(t);
  const before = files(b.home);
  assert.equal((await b.ask('query', { sql: DELETE })).body.code, 'write');
  for (const grant of [undefined, '', 'made-up', 7, null, {}]) {
    assert.deepEqual((await b.ask('plan', { grant, sql: DELETE })).body.code, 'not-allowed', String(grant));
    assert.deepEqual((await b.ask('write', { grant, card: 'x', sql: DELETE })).body.code, 'not-allowed', String(grant));
  }
  const grant = await b.allow();
  assert.equal((await b.ask('query', { grant, sql: DELETE })).body.code, 'write', 'a query never writes');
  assert.equal((await b.ask('write', { grant, sql: DELETE })).body.code, 'no-card');
  const first = await b.plan(grant, DELETE);
  const other = await b.ask('write', { grant, card: first.card, sql: 'DELETE FROM part' });
  assert.equal(other.body.code, 'no-card');
  assert.equal(
    (await b.ask('write', { grant, card: first.card, sql: DELETE })).body.code,
    'no-card',
    'and the card is gone',
  );
  const old = await b.plan(grant, DELETE);
  await b.plan(grant, 'DELETE FROM maker');
  assert.equal(
    (await b.ask('write', { grant, card: old.card, sql: DELETE })).body.code,
    'no-card',
    'a newer card replaces it',
  );
  assert.deepEqual(files(b.home), before);
});

test('the switch holds for one database and one sign-in, and ends when it is turned off or the sign-in ends', async (t) => {
  const b = await base(t);
  b.make(join(b.relay, 'data/other.db'));
  const before = files(b.home);
  const other = { path: 'data/other.db' };
  const grant = await b.allow();
  const card = await b.plan(grant, DELETE);
  const tried = { grant, card: card.card, sql: DELETE };
  assert.equal((await b.ask('plan', { ...other, grant, sql: DELETE })).body.code, 'not-allowed', 'another database');
  assert.equal((await b.ask('write', { ...other, ...tried })).body.code, 'not-allowed', 'another database');
  const second = await b.signIn();
  assert.equal((await b.ask('plan', { grant, sql: DELETE }, second)).body.code, 'not-allowed', 'another sign-in');
  assert.equal((await b.ask('write', tried, second)).body.code, 'not-allowed', 'another sign-in');
  assert.equal((await b.ask('deny', { grant }, second)).status, 200);
  assert.equal((await b.ask('plan', { grant, sql: DELETE })).status, 200, 'which cannot turn it off either');
  for (const what of ['allow', 'deny', 'plan', 'write']) {
    assert.equal((await b.ask(what, tried, b.token)).status, 403, `${what} with the token programs hold`);
    assert.equal((await b.ask(what, tried, '')).status, 401, what);
  }
  assert.equal((await b.ask('deny', { grant })).status, 200);
  assert.equal((await b.ask('plan', { grant, sql: DELETE })).body.code, 'not-allowed');
  assert.equal((await b.ask('write', tried)).body.code, 'not-allowed');
  assert.deepEqual(files(b.home), before);
});

test("NERV's own databases have no switch, by no way", async (t) => {
  const b = await base(t);
  const grant = await b.allow();
  mkdirSync(join(b.home, 'Documents'));
  linkSync(b.own, join(b.relay, 'hard.db'));
  symlinkSync(b.own, join(b.relay, 'soft.db'));
  linkSync(b.own, join(b.home, 'Documents/hard.db'));
  const before = files(b.home);
  for (const at of [
    { place: 'nerv', path: 'nerv.sqlite' },
    { place: 'nerv', path: 'NERV.SQLITE' },
    { place: 'nerv', path: 'native-auth.sqlite' },
    { place: 'home', path: '.nerv/nerv.sqlite' },
    { place: 'home', path: '.NERV/nerv.sqlite' },
    { place: 'home', path: 'code/../.nerv/nerv.sqlite' },
    { place: AT.place, path: '../../.nerv/nerv.sqlite' },
    { place: AT.place, path: 'hard.db' },
    { place: AT.place, path: 'soft.db' },
    { place: 'documents', path: 'hard.db' },
  ]) {
    const name = `${at.place} ${at.path}`;
    const allowed = await b.ask('allow', at);
    if (allowed.status === 200) {
      const r = await b.ask('plan', { ...at, grant: allowed.body.grant, sql: 'DELETE FROM part' });
      assert.notEqual(r.status, 200, name);
    }
    for (const what of ['plan', 'write'] as const)
      await assert.rejects(databaseApart(what, b.roots, { ...at, sql: 'DELETE FROM part' }), name);
  }
  assert.notEqual((await b.ask('allow', { place: 'nerv', path: 'nerv.sqlite' })).status, 200);
  for (const sql of [`ATTACH '${b.own}' AS n`, `VACUUM INTO '${join(b.relay, 'new.db')}'`])
    assert.equal((await b.ask('plan', { grant, sql })).body.code, 'never', sql);
  assert.deepEqual(files(b.home), before);
});

test('the engine says what a statement does; what it does not name, or what reaches past the database, never runs', async (t) => {
  const b = await base(t);
  const grant = await b.allow();
  const before = files(b.home);
  const card = async (sql: string) => {
    const { acts, heavy, rows } = await b.plan(grant, sql);
    return [acts.map((a) => `${a.act} ${a.on}`), heavy, rows];
  };
  const hidden = '/* SELECT */ WITH x AS (SELECT 1 AS i) DELETE FROM maker WHERE id IN (SELECT i FROM x)';
  assert.deepEqual(
    await card(hidden),
    [['DELETE maker', 'DELETE part'], false, 3],
    'with what a foreign key takes along',
  );
  assert.deepEqual(await card("INSERT INTO maker(name) VALUES ('new') RETURNING id"), [
    ['INSERT maker', 'INSERT log'],
    false,
    2,
  ]);
  assert.deepEqual(await card('DROP TABLE part'), [['DROP TABLE part'], true, 3], 'the rows that go with it');
  assert.deepEqual(await card('ALTER TABLE part ADD COLUMN grams REAL'), [['ALTER TABLE part'], true, 0]);
  assert.deepEqual(await card('CREATE TABLE extra(a)'), [['CREATE TABLE extra'], false, 0]);
  for (const sql of [
    'PRAGMA user_version = 3',
    'PRAGMA journal_mode = WAL',
    'PRAGMA writable_schema = ON',
    'BEGIN',
    'SAVEPOINT a',
    'CREATE TEMP TABLE a(b)',
    'DETACH main',
  ])
    assert.equal((await b.ask('plan', { grant, sql })).body.code, 'never', sql);
  assert.equal((await b.ask('plan', { grant, sql: 'DELETE FROM part; DELETE FROM maker' })).body.code, 'several');
  for (const sql of ['TRUNCATE part', "UPDATE sqlite_schema SET sql = ''", 'DELETE FROM nothing', 'SELECT 1'])
    assert.equal((await b.ask('plan', { grant, sql })).body.code, 'sql', sql);
  assert.deepEqual(files(b.home), before);
});

test('when the database is not as the card said, nothing is written', async (t) => {
  const b = await base(t);
  const grant = await b.allow();
  const more = await b.plan(grant, DELETE);
  b.make(b.parts, "INSERT INTO part VALUES (9, 'washer', 1)");
  const other = await b.ask('write', { grant, card: more.card, sql: DELETE });
  assert.deepEqual([other.status, other.body.code], [409, 'changed']);
  assert.equal(b.count('part'), 4);

  // Another file under the same name, and a link to NERV's own.
  const swapped = await b.plan(grant, DELETE);
  copyFileSync(b.parts, `${b.parts}.new`);
  renameSync(`${b.parts}.new`, b.parts);
  assert.equal((await b.ask('write', { grant, card: swapped.card, sql: DELETE })).body.code, 'changed');
  assert.equal(b.count('part'), 4);
  const linked = await b.plan(grant, DELETE);
  rmSync(b.parts);
  symlinkSync(b.own, b.parts);
  assert.notEqual((await b.ask('write', { grant, card: linked.card, sql: DELETE })).status, 200);
  assert.equal(b.count('part', b.own), 3);
  rmSync(b.parts);
  assert.equal((await b.ask('write', { grant, card: linked.card, sql: DELETE })).status, 409);
  assert.ok(!readdirSync(dirname(b.parts)).includes('parts.db'), 'no new file is made');
});

test('a statement that fails or takes too long leaves the database as it was, and readable', async (t) => {
  const b = await base(t);
  b.make(b.parts, 'CREATE TABLE only(a INTEGER PRIMARY KEY); INSERT INTO only VALUES (2)');
  const grant = await b.allow();
  assert.equal((await b.ask('plan', { grant, sql: 'INSERT INTO only VALUES (1), (2)' })).body.code, 'sql');
  const endless = `WITH RECURSIVE n(i) AS (SELECT 10 UNION ALL SELECT i + 1 FROM n) INSERT INTO only SELECT i FROM n`;
  await assert.rejects(databaseApart('write', b.roots, { ...AT, sql: endless }, { ms: 1 }), { code: 'slow' });
  assert.equal(b.count('only'), 1);
  assert.deepEqual(readdirSync(dirname(b.parts)), ['parts.db'], 'nothing half-written stays beside it');
});

test('a database in WAL mode gets its card and its write too', async (t) => {
  const b = await base(t);
  b.make(b.parts, 'PRAGMA journal_mode = WAL');
  const grant = await b.allow();
  const card = await b.plan(grant, DELETE);
  assert.equal(card.rows, 2);
  assert.equal((await b.ask('write', { grant, card: card.card, sql: DELETE })).body.changed, 2);
  assert.equal(b.count('part'), 1);
});

test('the ledger has each write before and after it, with the database, the time and the count, never the statement or a row', async (t) => {
  const b = await base(t);
  const sql = "INSERT INTO log VALUES ('private words') RETURNING what";
  const grant = await b.allow();
  const card = await b.plan(grant, sql);
  const done = await b.ask('write', { grant, card: card.card, sql });
  assert.deepEqual([done.body.changed, done.body.rows], [1, [['private words']]]);
  await b.ask('write', { grant, card: card.card, sql });
  const all = b.store.ledger.sorties(10) as { id: string; title: string }[];
  const [sortie] = all.filter((s) => s.title.startsWith('Database: '));
  const events = b.store.ledger.events(sortie!.id);
  const writes = events
    .filter((e) => e.kind === 'db.write')
    .map((e) => e.payload as { label: string; rows: number; ok: boolean; started?: true });
  assert.deepEqual(
    writes.map(({ label, rows, ok, started }) => [label, rows, ok, ...(started ? ['before'] : [])]),
    [
      ['relay · data/parts.db', 0, true, 'before'],
      ['relay · data/parts.db', 1, true],
      ['relay · data/parts.db', 0, false],
    ],
  );
  assert.doesNotMatch(JSON.stringify(events), /INSERT|private words/);
});

test('the switch goes off after half an hour without use, and there are never more than a hundred', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const permits = new Permits();
  const at = { place: 'project:relay', path: 'data/parts.db' };
  const grant = permits.give('one', at.place, at.path);
  t.mock.timers.tick(29 * 60_000);
  permits.of({ ...at, grant }, 'one');
  t.mock.timers.tick(29 * 60_000);
  permits.of({ ...at, grant }, 'one');
  t.mock.timers.tick(31 * 60_000);
  assert.throws(() => permits.of({ ...at, grant }, 'one'), { code: 'not-allowed' });
  const first = permits.give('one', at.place, at.path);
  for (let i = 0; i < 100; i++) permits.give('one', at.place, at.path);
  assert.throws(() => permits.of({ ...at, grant: first }, 'one'), { code: 'not-allowed' });
});

test('a card without the number of rows still names what the statement does, and touches nothing', async (t) => {
  const b = await base(t);
  const before = files(b.home);
  const card = (await databaseApart('plan', b.roots, { ...AT, sql: 'DROP TABLE part', tried: false })) as WriteCard;
  assert.deepEqual([card.acts, card.heavy, card.rows], [[{ act: 'DROP TABLE', on: 'part' }], true, undefined]);
  assert.deepEqual(files(b.home), before);
});

test('a click whose write is refused uses up its card', async (t) => {
  const b = await base(t);
  const grant = await b.allow();
  const card = await b.plan(grant, DELETE);
  const lock = new DatabaseSync(b.parts);
  lock.exec('BEGIN EXCLUSIVE');
  assert.equal((await b.ask('write', { grant, card: card.card, sql: DELETE })).status, 400, 'another program writes');
  lock.exec('ROLLBACK');
  lock.close();
  assert.equal((await b.ask('write', { grant, card: card.card, sql: DELETE })).body.code, 'no-card');
  assert.equal(b.count('part'), 3);
});

/** A rename or a DROP would open what is closed in it, and RETURNING or an INSERT would carry it out. */
test("a copy of NERV's own databases is read-only wherever it is, and its closed columns stay closed", async (t) => {
  const b = await base(t);
  const at = { path: 'copy.db' };
  b.make(
    join(b.relay, at.path),
    `CREATE TABLE registry(id TEXT); CREATE TABLE other(a TEXT);
     CREATE TABLE push_vapid(id TEXT, private_key TEXT); INSERT INTO push_vapid VALUES ('v', 'invented-key');`,
  );
  const signIns = { path: 'signins.db' };
  b.make(
    join(b.relay, signIns.path),
    `CREATE TABLE identity(id TEXT); CREATE TABLE tickets(hash TEXT);
     CREATE TABLE clients(id TEXT, hash TEXT); INSERT INTO clients VALUES ('c', 'invented-hash');`,
  );
  const before = files(b.home);
  for (const [where, statements] of [
    [
      at,
      [
        'DELETE FROM other',
        'UPDATE push_vapid SET id = 1 RETURNING private_key',
        'DELETE FROM push_vapid RETURNING *',
        'INSERT INTO other SELECT private_key FROM push_vapid RETURNING a',
        'UPDATE other SET a = (SELECT private_key FROM push_vapid)',
        'ALTER TABLE push_vapid RENAME COLUMN private_key TO words',
        'ALTER TABLE push_vapid RENAME TO words',
        'DROP TABLE registry',
        'CREATE VIEW v AS SELECT private_key AS a FROM push_vapid',
        'CREATE TABLE words AS SELECT * FROM push_vapid',
      ],
    ],
    [signIns, ['DELETE FROM clients RETURNING hash', 'ALTER TABLE clients RENAME COLUMN hash TO words']],
  ] as const) {
    const grant = await b.allow(where);
    assert.equal((await b.ask('tables', where)).body.readOnly, true, 'the page shows no switch');
    for (const sql of statements) {
      const r = await b.ask('plan', { ...where, grant, sql });
      assert.equal(r.body.code, 'never', sql);
      assert.doesNotMatch(JSON.stringify(r.body), /invented/);
      await assert.rejects(databaseApart('write', b.roots, { place: AT.place, ...where, sql }), { code: 'never' }, sql);
    }
  }
  assert.equal((await b.ask('tables', { place: 'nerv', path: 'nerv.sqlite' })).body.readOnly, true);
  assert.equal((await b.ask('tables', {})).body.readOnly, undefined);
  assert.deepEqual(files(b.home), before);
});

test("a primary checkout's database is not written, by whatever place it is reached; a worktree's in it is", async (t) => {
  const b = await base(t);
  const primary = join(b.home, 'code/atlas');
  const inner = join(primary, '.trees/fix');
  b.roots.projects = [
    ...b.roots.projects,
    { id: 'atlas', label: 'atlas', path: primary, readOnly: true },
    { id: 'atlas/fix', label: 'atlas · fix', path: inner },
  ];
  b.make(join(primary, 'p.db'));
  b.make(join(inner, 'p.db'));
  b.make(join(b.home, 'Documents/club.db'));
  const before = files(primary);
  for (const at of [
    { place: 'project:atlas', path: 'p.db' },
    { place: 'home', path: 'code/atlas/p.db' },
  ]) {
    const { body } = await b.ask('tables', at);
    assert.deepEqual([body.readOnly, body.why], [true, 'primary']);
    const grant = await b.allow(at);
    const plan = await b.ask('plan', { ...at, grant, sql: DELETE });
    assert.equal(plan.body.code, 'primary');
    assert.match(String(plan.body.error), /main checkout/);
    await assert.rejects(databaseApart('write', b.roots, { ...at, sql: DELETE }), { code: 'primary' });
  }
  assert.deepEqual(files(primary), before);
  for (const at of [
    { place: 'project:atlas/fix', path: 'p.db' },
    { place: 'home', path: 'code/atlas/.trees/fix/p.db' },
    { place: 'documents', path: 'club.db' },
  ]) {
    const grant = await b.allow(at);
    const card = await b.plan(grant, 'DELETE FROM log', at);
    assert.equal((await b.ask('write', { ...at, grant, card: card.card, sql: 'DELETE FROM log' })).status, 200);
  }
});

test('only the dashboard writes: a phone reads, whatever its name is', async (t) => {
  const b = await base(t);
  for (const name of ['phone', 'dashboard']) {
    const code = (await b.call('device/codes', b.token, {})).body.code;
    const phone = String((await b.call('device/pair', '', { code, name })).body.token);
    assert.equal((await b.ask('query', { sql: 'SELECT 1' }, phone)).status, 200, name);
    const { body } = await b.ask('tables', {}, phone);
    assert.deepEqual([body.readOnly, body.why], [true, 'phone']);
    const allow = await b.ask('allow', {}, phone);
    assert.deepEqual([allow.status, allow.body.code], [403, 'phone']);
    const grant = await b.allow();
    const card = await b.plan(grant, DELETE);
    assert.equal((await b.ask('plan', { grant, sql: DELETE }, phone)).body.code, 'phone');
    assert.equal((await b.ask('write', { grant, card: card.card, sql: DELETE }, phone)).body.code, 'phone');
    assert.equal((await b.ask('write', { grant, card: card.card, sql: 'SELECT 1' })).body.code, 'no-card');
  }
  assert.equal(b.count('part'), 3);
});

test('a statement that does something else than its card said is not written, also with the same count', async (t) => {
  const b = await base(t);
  const sql = 'UPDATE maker SET name = name WHERE id = 1';
  for (const rows of ['counted', 'unknown']) {
    b.make(b.parts, 'DROP TRIGGER IF EXISTS later');
    const grant = await b.allow();
    const card = await b.plan(grant, sql);
    b.make(
      b.parts,
      'CREATE TRIGGER later BEFORE UPDATE ON maker BEGIN DELETE FROM part WHERE id = 3; SELECT RAISE(IGNORE); END',
    );
    if (rows === 'counted') {
      assert.equal((await b.ask('write', { grant, card: card.card, sql })).body.code, 'changed');
    } else {
      await assert.rejects(databaseApart('write', b.roots, { ...AT, sql, acts: card.acts }), { code: 'changed' });
    }
    assert.equal(b.count('part'), 3);
  }
});

test('the card says when REPLACE can take rows away that are there', async (t) => {
  const b = await base(t);
  b.make(
    b.parts,
    "CREATE TABLE seat(id INTEGER PRIMARY KEY, name TEXT UNIQUE); INSERT INTO seat VALUES (1, 'a'), (2, 'b')",
  );
  b.make(b.parts, 'CREATE TABLE quiet(name TEXT UNIQUE ON CONFLICT REPLACE)');
  const grant = await b.allow();
  for (const sql of [
    "REPLACE INTO seat VALUES (1, 'b')",
    "INSERT OR REPLACE INTO seat VALUES (3, 'b')",
    "UPDATE OR /* so */ REPLACE seat SET name = 'b' WHERE id = 1",
    "INSERT INTO quiet VALUES ('a')",
  ])
    assert.equal((await b.plan(grant, sql)).replaces, true, sql);
  const update = "UPDATE OR REPLACE seat SET name = 'b' WHERE id = 1";
  const card = await b.plan(grant, update);
  assert.equal((await b.ask('write', { grant, card: card.card, sql: update })).status, 200);
  assert.equal(b.count('seat'), 1);
  for (const sql of [
    "INSERT INTO log VALUES ('or replace into')",
    "UPDATE log SET what = replace(what, 'a', 'b')",
    DELETE,
  ])
    assert.equal((await b.plan(grant, sql)).replaces, undefined, sql);
});

test('the card names a table of SQLite when nothing else is named, and says how many acts it leaves out', async (t) => {
  const b = await base(t);
  b.make(b.parts, 'CREATE TABLE seat(id INTEGER PRIMARY KEY AUTOINCREMENT); INSERT INTO seat DEFAULT VALUES');
  const many = Array.from({ length: 24 }, (_, i) => `t${i}`);
  b.make(
    b.parts,
    `${many.map((x) => `CREATE TABLE ${x}(a);`).join('')}
     CREATE TRIGGER wide AFTER DELETE ON maker BEGIN ${many.map((x) => `DELETE FROM ${x};`).join('')} END`,
  );
  const grant = await b.allow();
  const own = await b.plan(grant, 'DELETE FROM sqlite_sequence');
  assert.deepEqual(own.acts, [{ act: 'DELETE', on: 'sqlite_sequence' }]);
  assert.equal(own.moreActs, undefined);
  const seat = await b.plan(grant, 'INSERT INTO seat DEFAULT VALUES');
  assert.deepEqual(seat.acts, [{ act: 'INSERT', on: 'seat' }]);
  const wide = await b.plan(grant, 'DELETE FROM maker WHERE id = 9');
  assert.equal(wide.acts.length, 20);
  assert.ok(wide.moreActs! >= 5, String(wide.moreActs));
});

test('a long statement runs up to the limit, and a longer one gets a clear answer', async (t) => {
  const b = await base(t);
  const start = "INSERT INTO log VALUES ('";
  // Each of these takes the most room in a request.
  const long = `${start}${'\u0001'.repeat(MAX_SQL - start.length - 2)}')`;
  assert.equal(long.length, MAX_SQL);
  const grant = await b.allow();
  const card = await b.plan(grant, long);
  assert.equal((await b.ask('write', { grant, card: card.card, sql: long })).status, 200);
  assert.equal((await b.ask('query', { sql: `SELECT 1 ${' '.repeat(MAX_SQL - 9)}` })).status, 200);
  for (const what of ['plan', 'query']) {
    const { status, body } = await b.ask(what, { grant, sql: `${long} ` });
    assert.deepEqual([status, body.code], [400, 'long']);
    assert.match(String(body.error), /20,000/);
  }
});

test('what cannot be put into the ledger before it is not written', async (t) => {
  const b = await base(t);
  const grant = await b.allow();
  const card = await b.plan(grant, DELETE);
  t.mock.method(b.store.ledger, 'note', () => {
    throw new Error('the disk is full');
  });
  assert.equal((await b.ask('write', { grant, card: card.card, sql: DELETE })).body.code, 'unnoted');
  assert.equal(b.count('part'), 3);
});

test("one of NERV's own tables is enough: a copy that was changed is not written and keeps its columns closed", async (t) => {
  const b = await base(t);
  const at = { path: 'data/copy.db' };
  for (const table of [
    'push_vapid',
    'push_subscriptions',
    'worker_sessions',
    'kaji_outbox_approvals',
    'panel_tickets',
    'root_migrations',
  ]) {
    rmSync(join(b.relay, at.path), { force: true });
    b.make(join(b.relay, at.path), `CREATE TABLE ${table}(id TEXT); CREATE TABLE other(a TEXT)`);
    const { body } = await b.ask('tables', at);
    assert.deepEqual([body.readOnly, body.why], [true, 'own'], table);
    const grant = await b.allow(at);
    assert.equal((await b.ask('plan', { ...at, grant, sql: 'DELETE FROM other' })).body.code, 'never', table);
  }
  rmSync(join(b.relay, at.path));
  b.make(
    join(b.relay, at.path),
    "CREATE TABLE push_vapid(private_key TEXT); INSERT INTO push_vapid VALUES ('invented')",
  );
  assert.equal((await b.ask('query', { ...at, sql: 'SELECT private_key FROM push_vapid' })).body.code, 'closed');
});

test('the folder the service runs from is not written, listed or not; a worktree inside it is', async (t) => {
  const b = await base(t);
  const running = join(b.home, 'code/nerv');
  const inner = join(running, 'trees/fix');
  b.roots.installs = [running];
  b.roots.projects = [...b.roots.projects, { id: 'nerv/fix', label: 'nerv · fix', path: inner }];
  b.make(join(running, 'p.db'));
  b.make(join(inner, 'p.db'));
  const at = { place: 'home', path: 'code/nerv/p.db' };
  const { body } = await b.ask('tables', at);
  assert.deepEqual([body.readOnly, body.why], [true, 'primary']);
  assert.equal((await b.ask('plan', { ...at, grant: await b.allow(at), sql: DELETE })).body.code, 'primary');
  await assert.rejects(databaseApart('write', b.roots, { ...at, sql: DELETE }), { code: 'primary' });
  const tree = { place: 'project:nerv/fix', path: 'p.db' };
  await b.plan(await b.allow(tree), DELETE, tree);
});

test('a refusal reaches the page with its reason, also when the ledger does not take its line', async (t) => {
  const b = await base(t);
  const grant = await b.allow();
  t.mock.method(b.store.ledger, 'note', () => {
    throw new Error('the disk is full');
  });
  const { status, body } = await b.ask('plan', { grant, sql: 'VACUUM' });
  assert.deepEqual([status, body.code], [403, 'never']);
});

test('a main checkout listed twice stays closed, whichever of its places comes last', async (t) => {
  const b = await base(t);
  const [open] = b.roots.projects;
  const closed = { ...open!, id: 'main', label: 'relay · main', readOnly: true as const };
  const grant = await b.allow();
  for (const projects of [
    [open!, closed],
    [closed, open!],
  ]) {
    b.roots.projects = projects;
    assert.equal((await b.ask('plan', { grant, sql: DELETE })).body.code, 'primary');
  }
});
