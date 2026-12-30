/** F-174-T18: the Database window reads SQLite files and can do nothing else. Every database and name here is invented. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import type { AddressInfo } from 'node:net';
import { constants, DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CLOSED_COLUMNS } from '../src/closed-columns.ts';
import { databaseApart, databasePlaces, DatabaseRefused, type DatabaseRoots } from '../src/database.ts';
import { STANDBY_DB_FILE } from '../src/coordinator-relocation.ts';
import { recordDatabaseUse } from '../src/database-ledger.ts';
import {
  schemaTables,
  suggestions,
  type DatabaseTable,
  type FoundAnywhere,
  type FoundDatabases,
  type QueryResult,
} from '../src/database-view.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';
import { RESUME_INTENT_SCHEMA } from '../src/resume-intent.ts';

const PLACE = 'project:relay';

function mac(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'nerv-database-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const relay = join(home, 'code/relay');
  const data = join(home, '.nerv');
  const make = (at: string, sql: string) => {
    mkdirSync(dirname(at), { recursive: true });
    const db = new DatabaseSync(at);
    db.exec(sql);
    db.close();
    return at;
  };
  const parts = make(
    join(relay, 'data/parts.db'),
    `CREATE TABLE maker(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
     CREATE TABLE part(id INTEGER PRIMARY KEY, name TEXT, grams REAL, photo BLOB, maker_id INTEGER REFERENCES maker(id));
     CREATE VIEW heavy AS SELECT name FROM part WHERE grams > 100;
     INSERT INTO maker VALUES (1, 'Invented Works');
     WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 250)
       INSERT INTO part SELECT i, 'part ' || i, i, NULL, 1 FROM n;
     UPDATE part SET photo = x'00ff' WHERE id = 1;`,
  );
  make(
    join(data, 'nerv.sqlite'),
    `PRAGMA journal_mode = WAL; CREATE TABLE sortie(id TEXT); INSERT INTO sortie VALUES ('s-1')`,
  );
  const roots: DatabaseRoots = {
    home,
    projects: [{ id: 'relay', label: 'relay', path: relay }],
    denied: [data],
    data,
  };
  const ask = <T>(what: Parameters<typeof databaseApart>[0], input: Record<string, unknown>, ms?: number) =>
    databaseApart(what, roots, input, ms ? { ms } : {}) as Promise<T>;
  const query = (sql: string, place = PLACE, path = 'data/parts.db') => ask<QueryResult>('query', { place, path, sql });
  return { root, home, relay, data, parts, make, roots, ask, query };
}
const refused = (code: DatabaseRefused['code']) => (e: unknown) => {
  assert.ok(e instanceof DatabaseRefused, String(e));
  assert.equal(e.code, code);
  return true;
};
/** Every file under a folder with what is in it, so that a write anywhere shows. */
const files = (folder: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .map((at) => [at, createHash('sha256').update(readFileSync(at)).digest('hex')]),
  );

test("the places are NERV's own data and the projects, not the home folder", (t) => {
  assert.deepEqual(
    databasePlaces(mac(t).roots).map((p) => p.id),
    ['nerv', PLACE],
  );
});

test('a project shows the SQLite files in it by what they hold, not by their name alone', async (t) => {
  const m = mac(t);
  writeFileSync(join(m.relay, 'notes.db'), 'only text');
  m.make(join(m.relay, 'node_modules/x/cache.db'), 'CREATE TABLE a(b)');
  m.make(join(m.relay, '.env.db'), 'CREATE TABLE a(b)');
  m.make(join(m.home, 'outside.db'), 'CREATE TABLE a(b)');
  symlinkSync(join(m.home, 'outside.db'), join(m.relay, 'link.db'));
  assert.deepEqual(await m.ask<FoundDatabases>('files', { place: PLACE }), { files: ['data/parts.db'], more: false });
  assert.deepEqual(await m.ask<FoundDatabases>('files', { place: 'nerv' }), { files: ['nerv.sqlite'], more: false });
});

test('tables and views come with their columns, keys and number of rows', async (t) => {
  const { tables } = await mac(t).ask<{ tables: DatabaseTable[] }>('tables', { place: PLACE, path: 'data/parts.db' });
  assert.deepEqual(
    tables.map((x) => [x.name, x.kind, x.rows]),
    [
      ['heavy', 'view', undefined],
      ['maker', 'table', 1],
      ['part', 'table', 250],
    ],
  );
  assert.deepEqual(tables[2]!.columns.at(0), { name: 'id', type: 'INTEGER', key: true });
  assert.deepEqual(tables[2]!.columns.at(-1), { name: 'maker_id', type: 'INTEGER', to: 'maker.id' });
});

test("a table's rows come a hundred at a time, sorted by the database", async (t) => {
  const m = mac(t);
  const rows = (more: object) =>
    m.ask<QueryResult>('rows', { place: PLACE, path: 'data/parts.db', table: 'part', offset: 0, ...more });
  const first = await rows({});
  assert.deepEqual(first.columns, ['id', 'name', 'grams', 'photo', 'maker_id']);
  assert.deepEqual([first.rows.length, first.more], [100, true]);
  assert.deepEqual(first.rows[0], ['1', 'part 1', '1', { blob: 2 }, '1']);
  assert.equal(first.rows[1]![3], null);
  const last = await rows({ offset: 200 });
  assert.deepEqual([last.rows.length, last.more, last.rows[0]![0]], [50, false, '201']);
  // As numbers, not as words: 250 before 99.
  assert.equal((await rows({ sort: 'grams', down: true })).rows[0]![0], '250');
  await assert.rejects(rows({ table: 'part"; DROP TABLE part; --' }), refused('gone'));
  await assert.rejects(rows({ sort: 'nope' }), refused('gone'));
  await assert.rejects(rows({ offset: -1 }), refused('gone'));
});

test('a query answers with a table, at most 1000 rows, and numbers keep every digit', async (t) => {
  const m = mac(t);
  const some = await m.query('SELECT name, 9007199254740993 AS big, 1 AS big FROM maker -- the only one');
  assert.deepEqual(some.columns, ['name', 'big', 'big']);
  assert.deepEqual(some.rows, [['Invented Works', '9007199254740993', '1']]);
  assert.equal(some.more, false);
  const many = await m.query('SELECT a.id FROM part a, part b');
  assert.deepEqual([many.rows.length, many.more], [1000, true]);
  const long = await m.query("SELECT printf('%.*c', 100000, 'x')");
  assert.ok((long.rows[0]![0] as string).length < 3000);
  for (const sql of [
    'EXPLAIN QUERY PLAN SELECT * FROM part',
    'PRAGMA table_info(part)',
    'WITH a AS (SELECT 1) SELECT * FROM a',
  ])
    assert.ok((await m.query(sql)).rows.length > 0, sql);
});

test('nothing writes, whatever the statement, and no file is made or changed', async (t) => {
  const m = mac(t);
  m.make(join(m.home, 'outside.db'), "CREATE TABLE secret(x); INSERT INTO secret VALUES ('hidden')");
  const before = files(m.root);
  for (const [place, path] of [
    [PLACE, 'data/parts.db'],
    ['nerv', 'nerv.sqlite'],
  ] as const) {
    for (const sql of [
      'DELETE FROM part',
      'WITH a AS (SELECT 1) DELETE FROM sortie',
      "INSERT INTO sortie VALUES ('x') RETURNING id",
      'CREATE TEMP TABLE a(b)',
      'DROP TABLE part',
      `VACUUM INTO '${join(m.root, 'copy.db')}'`,
      'VACUUM',
      `ATTACH '${join(m.home, 'outside.db')}' AS o`,
      'PRAGMA query_only = OFF',
      'PRAGMA user_version = 7',
      'PRAGMA journal_mode = DELETE',
      'BEGIN IMMEDIATE',
      "SELECT load_extension('x')",
    ])
      await assert.rejects(m.query(sql, place, path), (e: unknown) => {
        assert.ok(e instanceof DatabaseRefused, sql);
        // A table that is only in the other database is an ordinary mistake.
        assert.ok(['write', 'sql'].includes(e.code), `${sql}: ${e.code}`);
        return true;
      });
    for (const sql of ['SELECT 1; DELETE FROM part', 'SELECT 1; SELECT 2'])
      await assert.rejects(m.query(sql, place, path), refused('several'), sql);
  }
  await assert.rejects(m.query('DELETE FROM part'), refused('write'));
  assert.equal((await m.query('SELECT 1; -- end\n /* ; */ ;')).rows.length, 1);
  await m.query('SELECT * FROM sortie', 'nerv', 'nerv.sqlite');
  assert.deepEqual(files(m.root), before);
});

test('what follows the statement is read once, whatever it holds', async (t) => {
  const m = mac(t);
  await assert.rejects(m.query('SELECT 1; /* a */ SELECT 2 /* b */'), refused('several'));
  const dashes = `SELECT 1; ${'--'.repeat(2000)}\n`;
  await assert.rejects(m.query(`${dashes}SELECT 2`), refused('several'));
  assert.equal((await m.query(dashes)).rows.length, 1);
  assert.equal((await m.query('SELECT 1; /* left open')).rows.length, 1);
});

test('a database that is written meanwhile shows what was just written', async (t) => {
  const m = mac(t);
  const db = new DatabaseSync(join(m.data, 'nerv.sqlite'));
  try {
    db.exec("INSERT INTO sortie VALUES ('s-2')");
    assert.equal((await m.query('SELECT * FROM sortie', 'nerv', 'nerv.sqlite')).rows.length, 2);
  } finally {
    db.close(); // Before the folder goes: Windows removes no file that is open.
  }
});

test('a mistake in the statement says what SQLite says', async (t) => {
  const m = mac(t);
  await assert.rejects(m.query('SELECT nope FROM part'), (e: unknown) => {
    assert.ok(e instanceof DatabaseRefused && e.code === 'sql');
    assert.equal(e.message, 'no such column: nope');
    return true;
  });
  await assert.rejects(m.query('  '), refused('sql'));
});

test('a query that takes too long is ended, and one whose page has gone too', async (t) => {
  const m = mac(t);
  const endless = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT max(i) FROM n';
  const input = { place: PLACE, path: 'data/parts.db', sql: endless };
  await assert.rejects(m.ask('query', input, 200), refused('slow'));
  const gone = new AbortController();
  const from = Date.now();
  setTimeout(() => gone.abort(), 300);
  await assert.rejects(databaseApart('query', m.roots, input, { signal: gone.signal }));
  assert.ok(Date.now() - from < 5000, `${Date.now() - from} ms`);
  assert.equal((await m.query('SELECT 1')).rows.length, 1, 'there is room for the next one');
});

test('only a listed database opens: no way out of the place, no link, no other file', async (t) => {
  const m = mac(t);
  m.make(join(m.home, 'outside.db'), 'CREATE TABLE a(b)');
  symlinkSync(join(m.home, 'outside.db'), join(m.relay, 'link.db'));
  symlinkSync(join(m.home, 'outside.db'), join(m.data, 'link.sqlite'));
  writeFileSync(join(m.relay, 'notes.db'), 'only text');
  const open = (place: string, path: string) => m.ask('tables', { place, path });
  for (const [place, path, code] of [
    [PLACE, '../../outside.db', 'not-shown'],
    [PLACE, join(m.home, 'outside.db'), 'not-shown'],
    [PLACE, 'gone.db', 'gone'],
    [PLACE, 'notes.db', 'no-database'],
    ['nerv', '../outside.db', 'not-shown'],
    ['nerv', 'link.sqlite', 'not-shown'],
    ['nerv', 'token', 'not-shown'],
    ['project:other', 'a.db', 'gone'],
  ] as const)
    await assert.rejects(open(place, path), refused(code), `${place} ${path}`);
  await assert.rejects(open(PLACE, 'link.db'));
});

/** Three more places of the repository: a worktree of the owner and one of a coding job, and a second repository. */
function manyPlaces(t: TestContext) {
  const m = mac(t);
  for (const at of ['relay.worktrees/job-1a2b/data/parts.db', 'relay.worktrees/fix/data/parts.db', 'atlas/maps.sqlite'])
    m.make(join(m.home, 'code', at), 'CREATE TABLE a(b)');
  const project = (id: string, path: string) => ({
    id,
    label: id.replace('/', ' · '),
    path: join(m.home, 'code', path),
  });
  const roots: DatabaseRoots = {
    ...m.roots,
    projects: [
      project('relay/fix', 'relay.worktrees/fix'),
      project('relay/job-1a2b', 'relay.worktrees/job-1a2b'),
      project('relay', 'relay'),
      project('atlas', 'atlas'),
    ],
  };
  const find = (text: string, options = {}) =>
    databaseApart('find', roots, { text }, options) as Promise<FoundAnywhere>;
  return { ...m, roots, find };
}

test("F-174-T86: one search finds the databases of all places, checkouts first and coding jobs' worktrees last", async (t) => {
  const m = manyPlaces(t);
  writeFileSync(join(m.relay, 'notes.db'), 'only text');
  symlinkSync(m.parts, join(m.relay, 'link.db'));
  assert.deepEqual(await m.find(''), {
    files: [
      { place: 'project:relay', path: 'data/parts.db', label: 'relay', kind: 'checkout' },
      { place: 'project:atlas', path: 'maps.sqlite', label: 'atlas', kind: 'checkout' },
      { place: 'nerv', path: 'nerv.sqlite', kind: 'own' },
      { place: 'project:relay/fix', path: 'data/parts.db', label: 'relay · fix', kind: 'worktree' },
      { place: 'project:relay/job-1a2b', path: 'data/parts.db', label: 'relay · job-1a2b', kind: 'job' },
    ],
    more: false,
    unfinished: [],
  });
  const places = async (text: string) => (await m.find(text)).files.map((f) => f.place);
  assert.deepEqual(await places(' MAPS '), ['project:atlas']);
  assert.deepEqual(await places('job-1a'), ['project:relay/job-1a2b'], 'the name of the place counts too');
  assert.deepEqual(await places('no such name'), []);
});

test('F-174-T86: the search ends after a number and a time, says so, and a name typed reaches past the number', async (t) => {
  const m = manyPlaces(t);
  for (let i = 0; i < 100; i++) writeFileSync(join(m.relay, `a${i}.db`), readFileSync(m.parts));
  const all = await m.find('');
  assert.equal(all.more, true);
  assert.ok(all.files.length <= 300);
  assert.deepEqual(all.unfinished, ['relay'], 'it says which project was not searched to the end');
  assert.deepEqual(
    (await m.find('parts.db')).files.map((f) => f.place),
    ['project:relay', 'project:relay/fix', 'project:relay/job-1a2b'],
  );
  assert.deepEqual(await m.find('', { findMs: 0 }), {
    files: [],
    more: true,
    unfinished: ['relay', 'atlas', 'NERV', 'relay · fix', 'relay · job-1a2b'],
  });
});

test('F-174-T86: a project with very many folders is searched to its end while there is time', async (t) => {
  const m = manyPlaces(t);
  for (let i = 0; i < 5100; i++) mkdirSync(join(m.relay, `f/${i}`), { recursive: true });
  m.make(join(m.relay, 'f/9/deep/far.db'), 'CREATE TABLE a(b)');
  const { files, more } = await m.find('far', { findMs: 60_000 });
  assert.deepEqual([files.map((f) => f.path), more], [['f/9/deep/far.db'], false]);
});

test("F-174-T86: of NERV's own data only the databases named for it are shown; one with keys or sign-ins by no way", async (t) => {
  const m = manyPlaces(t);
  const OWN = [STANDBY_DB_FILE, 'nerv.sqlite'];
  for (const name of [STANDBY_DB_FILE, 'native-auth.sqlite', 'pairings.db', 'nerv.sqlite3'])
    m.make(join(m.data, name), 'CREATE TABLE a(b)');
  const keys = join(m.data, 'native-auth.sqlite');
  assert.deepEqual((await m.ask<FoundDatabases>('files', { place: 'nerv' })).files, OWN);
  const own = (await m.find('')).files.filter((f) => f.place === 'nerv');
  assert.deepEqual(
    own.map((f) => f.path),
    OWN,
  );
  assert.deepEqual((await m.find('native')).files, []);

  // A second name of the same file, and a link, in a repository and beside it.
  linkSync(keys, join(m.relay, 'hard.db'));
  symlinkSync(keys, join(m.relay, 'soft.db'));
  mkdirSync(join(m.home, 'Documents'));
  linkSync(keys, join(m.home, 'Documents/hard.db'));
  symlinkSync(m.data, join(m.home, 'Documents/folder'));
  assert.deepEqual((await m.find('hard')).files, [], 'the search does not offer it');
  for (const path of [
    keys,
    '~/.nerv/native-auth.sqlite',
    '~/.nerv/NATIVE-AUTH.SQLITE',
    '~/.NERV/Native-Auth.sqlite',
    '~/.nerv/../.nerv/native-auth.sqlite',
    '~/.nerv/pairings.db',
    join(m.relay, 'hard.db'),
    join(m.relay, 'soft.db'),
    '~/Documents/hard.db',
    '~/Documents/folder/native-auth.sqlite',
  ])
    await assert.rejects(m.find(path), refused('not-shown'), path);
  for (const [place, path] of [
    ['nerv', 'native-auth.sqlite'],
    ['nerv', 'NATIVE-AUTH.sqlite'],
    ['nerv', 'pairings.db'],
    ['home', '.nerv/native-auth.sqlite'],
    [PLACE, 'hard.db'],
    [PLACE, 'soft.db'],
    ['documents', 'hard.db'],
  ] as const)
    for (const what of ['tables', 'query'] as const)
      await assert.rejects(m.ask(what, { place, path, sql: 'SELECT 1' }), refused('not-shown'), `${place} ${path}`);
});

test("F-174-T86: a column with a key or a sign-in in NERV's own data is listed and never read", async (t) => {
  const m = mac(t);
  const KEY = 'invented-key';
  for (const name of ['nerv.sqlite', STANDBY_DB_FILE])
    m.make(
      join(m.data, name),
      `CREATE TABLE push_vapid(id TEXT PRIMARY KEY, public_key TEXT, private_key TEXT, created TEXT);
       INSERT INTO push_vapid VALUES ('v', 'open', '${KEY}', 'today');
       CREATE TABLE other(private_key TEXT); INSERT INTO other VALUES ('mine');
       CREATE VIEW seen AS SELECT id, private_key AS shown FROM push_vapid;`,
    );
  for (const path of ['nerv.sqlite', STANDBY_DB_FILE]) {
    const own = (sql: string) => m.query(sql, 'nerv', path);
    const { tables } = await m.ask<{ tables: DatabaseTable[] }>('tables', { place: 'nerv', path });
    const vapid = tables.find((x) => x.name === 'push_vapid')!;
    assert.deepEqual(
      [vapid.rows, vapid.columns.map((c) => c.name)],
      [1, ['id', 'public_key', 'private_key', 'created']],
    );
    assert.deepEqual((await own('SELECT id, public_key FROM push_vapid')).rows, [['v', 'open']]);
    assert.deepEqual((await own('SELECT private_key FROM other')).rows, [['mine']], 'the same name elsewhere');
    for (const sql of [
      'SELECT * FROM push_vapid',
      'SELECT private_key FROM push_vapid',
      'SELECT p."PRIVATE_KEY" FROM Push_Vapid p',
      'SELECT * FROM seen',
      'SELECT id FROM seen',
      'SELECT o.private_key FROM other o JOIN push_vapid p ON p.private_key > o.private_key',
      'SELECT 1 WHERE EXISTS (SELECT 1 FROM push_vapid WHERE length(private_key) > 3)',
      'SELECT (SELECT private_key FROM push_vapid)',
      'WITH t AS (SELECT * FROM push_vapid) SELECT id FROM t',
      'SELECT id FROM push_vapid ORDER BY private_key',
    ])
      await assert.rejects(own(sql), refused('closed'), sql);
    // SQLite does not say that these read the column, and the first shows it.
    for (const sql of [
      'SELECT private_key FROM push_vapid FULL JOIN (SELECT 1 AS private_key) USING(private_key)',
      'SELECT private_key FROM push_vapid RIGHT JOIN other USING/**/(private_key)',
      'SELECT id FROM push_vapid natural join other',
      'SELECT * FROM push_vapid NATURAL FULL JOIN (SELECT 1 AS private_key)',
    ])
      await assert.rejects(own(sql), refused('using'), sql);
    await assert.rejects(m.ask('rows', { place: 'nerv', path, table: 'push_vapid', offset: 0 }), refused('closed'));
    await assert.rejects(m.ask('rows', { place: 'nerv', path, table: 'seen', offset: 0 }), refused('closed'));
  }
  const joined = await m.query('SELECT count(*) FROM part JOIN maker USING(id)');
  assert.deepEqual(joined.rows, [['1']], "only NERV's own data is asked for this");
});

/** The columns of every table that NERV's code makes, from its text: `table.column`. */
function columnsInCode(): Set<string> {
  const found = new Set<string>();
  const folder = join(import.meta.dirname, '../src');
  for (const name of readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((n) => n.endsWith('.ts'))) {
    const text = readFileSync(join(folder, name), 'utf8');
    for (const made of text.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)\s*\(/g)) {
      let [depth, part] = [1, ''];
      for (let i = made.index + made[0].length; depth && i < text.length; i++) {
        const letter = text[i]!;
        depth += letter === '(' ? 1 : letter === ')' ? -1 : 0;
        if (depth && !(depth === 1 && letter === ',')) part += letter;
        else {
          const column = /^\s*["`]?(\w+)/.exec(part)?.[1];
          if (column && !/^(?:primary|unique|foreign|check|constraint)$/i.test(column))
            found.add(`${made[1]}.${column}`);
          part = '';
        }
      }
    }
    for (const [, table, column] of text.matchAll(/ALTER TABLE (\w+) ADD COLUMN (\w+)/g))
      found.add(`${table}.${column}`);
  }
  return found;
}

/** NERV's own tables with an invented value in each column that is closed. */
const OWN_TABLES = `CREATE TABLE registry(id TEXT PRIMARY KEY, body TEXT);
  CREATE TABLE push_vapid(id TEXT PRIMARY KEY, public_key TEXT, private_key TEXT);
  INSERT INTO push_vapid VALUES ('v', 'open', 'invented-key');
  CREATE TABLE kaji_outbox_approvals(id TEXT PRIMARY KEY, approval TEXT NOT NULL);
  INSERT INTO kaji_outbox_approvals VALUES ('a', '{"token":"invented-token"}');
  CREATE TABLE session_limit_targets(agent TEXT, session_id TEXT);`;

test('F-174-T86: an approval that waits to be sent, and the session of a coding agent, are closed', async (t) => {
  const m = mac(t);
  m.make(join(m.data, 'nerv.sqlite'), OWN_TABLES);
  const own = (sql: string) => m.query(sql, 'nerv', 'nerv.sqlite');
  assert.deepEqual((await own('SELECT id FROM kaji_outbox_approvals')).rows, [['a']]);
  for (const sql of [
    'SELECT approval FROM kaji_outbox_approvals',
    "SELECT json_extract(approval, '$.token') FROM kaji_outbox_approvals",
    'SELECT session_id FROM session_limit_targets',
  ])
    await assert.rejects(own(sql), refused('closed'), sql);
});

test('F-174-T95: a waiting resume is shown without the session it is for', async (t) => {
  const m = mac(t);
  const ID = 'invented-session';
  m.make(
    join(m.data, 'nerv.sqlite'),
    `${OWN_TABLES} ${RESUME_INTENT_SCHEMA}
     INSERT INTO resume_intents(id, target_kind, target_id, target_fingerprint, permission_scope, reset_at, expires_at,
       max_attempts, next_attempt_at, status, outcome_json, created_at, updated_at)
     VALUES ('r', 'cli-job', '${ID}', '${ID}:/work/example', '{"targetId":"${ID}"}', 1, 2, 1, 1, 'resumed',
       '{"sessionId":"${ID}"}', 1, 1);`,
  );
  const own = (sql: string) => m.query(sql, 'nerv', 'nerv.sqlite');
  assert.deepEqual((await own('SELECT id, target_kind, status FROM resume_intents')).rows, [
    ['r', 'cli-job', 'resumed'],
  ]);
  for (const column of ['target_id', 'target_fingerprint', 'permission_scope', 'outcome_json', '*'])
    await assert.rejects(own(`SELECT ${column} FROM resume_intents`), refused('closed'), column);
});

test("F-174-T86: a copy of NERV's own databases keeps the same columns closed, wherever it is", async (t) => {
  const m = mac(t);
  const SIGN_INS = `CREATE TABLE identity(id TEXT); CREATE TABLE tickets(hash TEXT, label TEXT);
    CREATE TABLE clients(id TEXT, hash TEXT); INSERT INTO clients VALUES ('c', 'invented-hash');`;
  for (const [place, path, at] of [
    [PLACE, 'copy.db', join(m.relay, 'copy.db')],
    ['home', 'Documents/copy.db', join(m.home, 'Documents/copy.db')],
    ['documents', 'other.db', join(m.home, 'Documents/other.db')],
  ] as const) {
    m.make(at, OWN_TABLES);
    assert.deepEqual((await m.query('SELECT id, public_key FROM push_vapid', place, path)).rows, [['v', 'open']]);
    await assert.rejects(m.query('SELECT * FROM push_vapid', place, path), refused('closed'), path);
    await assert.rejects(m.ask('rows', { place, path, table: 'push_vapid', offset: 0 }), refused('closed'), path);
    const joined = 'SELECT private_key FROM push_vapid FULL JOIN (SELECT 1 AS private_key) USING(private_key)';
    await assert.rejects(m.query(joined, place, path), refused('using'), path);
    m.make(at, `CREATE VIEW v AS ${joined}`);
    await assert.rejects(m.query('SELECT * FROM v', place, path), refused('using'), 'a view that was added to it');
    await assert.rejects(m.ask('rows', { place, path, table: 'v', offset: 0 }), refused('using'), 'and its rows');
  }
  m.make(join(m.relay, 'signins.db'), SIGN_INS);
  assert.deepEqual((await m.query('SELECT id FROM clients', PLACE, 'signins.db')).rows, [['c']]);
  await assert.rejects(m.query('SELECT * FROM clients', PLACE, 'signins.db'), refused('closed'));
  m.make(
    join(m.relay, 'shop.db'),
    "CREATE TABLE clients(id TEXT, hash TEXT); INSERT INTO clients VALUES ('c', 'mine')",
  );
  assert.deepEqual((await m.query('SELECT hash FROM clients', PLACE, 'shop.db')).rows, [['mine']], 'no copy of it');
});

/**
 * SQLite's authorizer hears of a column where its name is read, and not in a join by equal names. Checked here without
 * NERV's own refusal of those words, so that another version of SQLite is looked at again: when this fails, see whether
 * the refusal is still needed, or whether it has to grow.
 */
test('F-174-T86: what SQLite tells its authorizer about a column, and where it is silent', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE k(id TEXT, secret TEXT); INSERT INTO k VALUES ('a', 'invented');
    CREATE TABLE o(secret TEXT); INSERT INTO o VALUES ('invented'); CREATE VIEW v AS SELECT id, secret AS s FROM k;`);
  let asked = false;
  db.setAuthorizer((action, table, column) => {
    if (action !== constants.SQLITE_READ || table !== 'k' || column !== 'secret') return constants.SQLITE_OK;
    asked = true;
    return constants.SQLITE_DENY;
  });
  const told = (sql: string) => {
    asked = false;
    try {
      return { rows: JSON.stringify(db.prepare(sql).all()), asked };
    } catch {
      return { rows: '', asked };
    }
  };
  for (const sql of [
    'SELECT * FROM k',
    'SELECT id FROM v',
    'SELECT count(*) FROM v',
    'SELECT id FROM k ORDER BY secret',
    "SELECT id FROM k GROUP BY 1 HAVING max(secret) > ''",
    'SELECT count(*) OVER (ORDER BY secret) FROM k',
    'SELECT json_group_array(k.secret) FROM k',
    'SELECT 1 FROM k JOIN o ON k.secret = o.secret',
    "SELECT id FROM k WHERE (id, 'x') IN k",
    'SELECT 1, 2 EXCEPT SELECT * FROM k',
  ])
    assert.deepEqual(told(sql), { rows: '', asked: true }, sql);
  for (const sql of [
    'SELECT secret FROM k FULL JOIN (SELECT 1 AS secret) USING(secret)',
    'SELECT secret FROM k RIGHT JOIN o USING(secret)',
    'SELECT * FROM k FULL JOIN (SELECT 1 AS secret) USING(secret)',
    'SELECT secret FROM k NATURAL FULL JOIN (SELECT 1 AS secret)',
  ]) {
    const { rows, asked: heard } = told(sql);
    assert.ok(!heard && rows.includes('invented'), `SQLite ${process.versions.sqlite} is silent here: ${sql}`);
  }
  db.close();
});

test('F-174-T86: a question that cannot be sent gives its place back and leaves no process', async (t) => {
  const m = manyPlaces(t);
  const bad = { ...m.roots, big: 1n } as unknown as DatabaseRoots;
  const at = { place: PLACE, path: 'data/parts.db' };
  await assert.rejects(databaseApart('find', bad, { text: 'maps' }));
  for (let i = 0; i < 3; i++) await assert.rejects(databaseApart('tables', bad, at), /BigInt/);
  assert.equal((await m.find('maps')).files.length, 1);
  assert.equal((await m.ask<{ tables: unknown[] }>('tables', at)).tables.length, 3);
  const running = () => process.getActiveResourcesInfo().filter((r) => r === 'ProcessWrap').length;
  for (let i = 0; i < 100 && running(); i++) await new Promise((done) => setTimeout(done, 50));
  assert.equal(running(), 0);
});

/**
 * Only names that sound like a key are found here. A new column with an ordinary name that holds one, as
 * `kaji_outbox_approvals.approval` and `worker_approvals.lease` do, has to be closed by hand; and free text, such as
 * events.payload, actions.args and the logs of runs, is shown as it is.
 */
test('F-174-T86: each column whose name sounds like a key or a sign-in is closed, or named here as harmless', () => {
  /** What they hold instead: a name to look things up by, a count, a check sum, a public signature. */
  const HARMLESS = [
    'alert_episodes.alert_key',
    'coding_runs.tests_passed',
    'coding_runs.tokens',
    'common_settings.issuer_key',
    'common_settings.signature',
    'coordinator_replication_pending.key_json',
    'eva_jobs.hash',
    'eva_jobs.lock_key',
    'grants.args_hash',
    'live_index_cache.key',
    'orchestration_chunks.item_keys_json',
    'orchestration_plan_calls.plan_hash',
    'pr_review_runs.tokens',
    'pr_reviews.tokens',
    'printed_parts.file_key',
    'prompt_samples.prompt_tokens',
    'prompt_samples.tool_schema_tokens',
    'push_vapid.public_key',
    'registry.signature',
    'root_migrations.backupHash',
    'settings_override.key',
    'stall_notices.key',
    'thread_messages.author_kind',
    'week_notices.week_key',
    'worker_jobs.hash',
    'workshop_finding_decisions.key',
    'workshop_gap_decisions.key',
  ];
  const code = columnsInCode();
  assert.ok(code.size > 500, `${code.size} columns were found`);
  const sounds =
    /key|secret|token|hash|auth|pass|session|nonce|sign|private|p256|cred|cookie|ticket|bearer|salt|verifier/i;
  const open = [...code].filter((c) => sounds.test(c.split('.')[1]!) && !CLOSED_COLUMNS.has(c.toLowerCase()));
  assert.deepEqual(open.sort(), [...HARMLESS].sort());
  const known = new Set([...code].map((c) => c.toLowerCase()));
  const mistaken = [...CLOSED_COLUMNS].filter((c) => !known.has(c));
  assert.deepEqual(mistaken, [], 'a closed column that no table has is a mistake in its name');
});

test('F-174-T86: searches wait for each other and take no place from the databases that are read', async (t) => {
  const m = manyPlaces(t);
  // The process of the test before may still be ending, and holds one of the two places until then.
  await new Promise((done) => setTimeout(done, 500));
  const asked = await Promise.all([m.find('maps'), m.find('maps'), m.query('SELECT 1'), m.query('SELECT 2')]);
  assert.deepEqual(
    asked.slice(0, 2).map((f) => (f as FoundAnywhere).files.length),
    [1, 1],
  );
});

test('F-174-T86: twelve searches sent together still run one at a time, and one given up starts nothing', async (t) => {
  const m = manyPlaces(t);
  const running = () => process.getActiveResourcesInfo().filter((r) => r === 'ProcessWrap').length;
  while (running()) await new Promise((done) => setTimeout(done, 20));
  let most = 0;
  const watch = setInterval(() => (most = Math.max(most, running())), 1);
  t.after(() => clearInterval(watch));
  const left = new AbortController();
  const all = Array.from({ length: 12 }, () =>
    m.find('maps').then(
      (f) => f.files.length,
      (e: unknown) => refused('busy')(e) && 'busy',
    ),
  );
  const given = assert.rejects(m.find('maps', { signal: left.signal }), DatabaseRefused);
  left.abort();
  const ended = await Promise.all(all);
  await given;
  assert.equal(most, 1, 'processes at once');
  assert.equal(ended[0], 1);
  assert.ok(ended.every((e) => e === 1 || e === 'busy'));
  assert.equal((await m.find('maps')).files.length, 1, 'the place is free again');
});

test('F-174-T86: a path opens where the Files window shows it, and nowhere else', async (t) => {
  const m = manyPlaces(t);
  const own = join(m.data, 'nerv.sqlite');
  m.make(join(m.home, 'Documents/club.db'), 'CREATE TABLE member(name TEXT)');
  m.make(join(m.home, 'list'), 'CREATE TABLE a(b)');
  for (const [path, place, at] of [
    [m.parts, 'project:relay', 'data/parts.db'],
    [` '${m.parts}' `, 'project:relay', 'data/parts.db'],
    [join(m.home, 'code/relay.worktrees/job-1a2b/data/parts.db'), 'project:relay/job-1a2b', 'data/parts.db'],
    ['~/Documents/club.db', 'home', 'Documents/club.db'],
    ['~/list', 'home', 'list'],
    [own, 'nerv', 'nerv.sqlite'],
  ] as const) {
    const { files } = await m.find(path);
    assert.deepEqual(
      files.map((f) => [f.place, f.path]),
      [[place, at]],
      path,
    );
    const tables = await databaseApart('tables', m.roots, { place, path: at });
    assert.ok((tables as { tables: unknown[] }).tables.length, path);
  }

  const copies = [join(m.home, 'Documents/linked.db'), join(m.home, 'Documents/hard.db')] as const;
  symlinkSync(m.parts, copies[0]);
  linkSync(own, copies[1]);
  m.make(join(m.home, 'Library/x.db'), 'CREATE TABLE a(b)');
  m.make(join(m.home, '.keys/x.db'), 'CREATE TABLE a(b)');
  m.make(join(m.root, 'other/x.db'), 'CREATE TABLE a(b)');
  writeFileSync(join(m.relay, 'notes.db'), 'only text');
  for (const [path, code] of [
    ...copies.map((c) => [c, 'not-shown'] as const),
    ['~/Library/x.db', 'not-shown'],
    ['~/.keys/x.db', 'not-shown'],
    ['~/.nerv/token', 'not-shown'],
    ['~/../other/x.db', 'not-shown'],
    [join(m.root, 'other/x.db'), 'not-shown'],
    [join(m.root, 'other/none.db'), 'not-shown'],
    [join(m.relay, 'none.db'), 'gone'],
    [join(m.relay, 'notes.db'), 'no-database'],
    [join(m.relay, 'data'), 'no-database'],
  ] as const)
    await assert.rejects(m.find(path), refused(code), path);
  await assert.rejects(
    databaseApart('tables', m.roots, { place: 'home', path: 'Documents/hard.db' }),
    refused('not-shown'),
  );
  await assert.rejects(databaseApart('files', m.roots, { place: 'home' }), refused('gone'), 'home is not searched');
});

test('only the signed-in owner reads databases, and the ledger never holds a statement or a row', async (t) => {
  const m = mac(t);
  let installed = true;
  const terminals = new Terminals({
    folders: () => [],
    record: { open: async () => 'sortie', close: async () => {} },
    layouts: { read: async () => [], save: async () => {} },
    startHost: () => ({ send: () => {}, stop: async () => {} }),
    guard: (command) => command,
    installed: () => installed,
  });
  const token = 't'.repeat(32);
  const store = new Store(':memory:', undefined, { home: m.home });
  const server = makeServer(store, token, {
    terminals,
    databases: { roots: () => m.roots, record: async (use) => recordDatabaseUse(store.ledger, use) },
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
  });
  const call = async (path: string, bearer: string, value?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, {
      ...(value !== undefined && { method: 'POST', body: JSON.stringify(value) }),
      headers: { ...(bearer && { authorization: `Bearer ${bearer}` }), 'content-type': 'application/json' },
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const session = String(
    (await call('session/exchange', '', { code: (await call('session/codes', token, {})).body.code })).body.token,
  );
  const at = { place: PLACE, path: 'data/parts.db' };
  const sql = "SELECT name FROM maker WHERE name <> 'private words'";
  const seen = async (bearer: string) => [
    (await call('databases', bearer)).status,
    (await call('databases/files', bearer, { place: PLACE })).status,
    (await call('databases/find', bearer, { text: 'parts' })).status,
    (await call('databases/tables', bearer, at)).status,
    (await call('databases/rows', bearer, { ...at, table: 'maker', offset: 0 })).status,
    (await call('databases/query', bearer, { ...at, sql })).status,
  ];
  assert.deepEqual(await seen(session), [200, 200, 200, 200, 200, 200]);
  assert.deepEqual(await seen(token), [403, 403, 403, 403, 403, 403]);
  assert.deepEqual(await seen(''), [401, 401, 401, 401, 401, 401]);
  const write = await call('databases/query', session, { ...at, sql: 'DELETE FROM maker' });
  assert.deepEqual([write.status, write.body.code], [403, 'write']);

  const all = store.ledger.sorties(10) as { id: string; title: string }[];
  const sorties = all.filter((s) => s.title.startsWith('Database: '));
  assert.equal(sorties.length, 1, 'one for a database, not one for each look');
  const events = store.ledger.events(sorties[0]!.id).filter((e) => e.kind.startsWith('db.'));
  assert.deepEqual(
    events.map((e) => [e.kind, (e.payload as { rows?: number }).rows, (e.payload as { ok?: boolean }).ok]),
    [
      ['db.connect', 3, true],
      ['db.query', 1, true],
      ['db.query', 1, true],
      ['db.query', 0, false],
    ],
  );
  const kept = JSON.stringify(store.ledger.events(sorties[0]!.id));
  assert.doesNotMatch(kept, /SELECT|DELETE|private words|Invented Works/);
  installed = false;
  assert.deepEqual(await seen(session), [403, 403, 403, 403, 403, 403]);
});

const TABLES: DatabaseTable[] = [
  { name: 'part', kind: 'table', columns: ['id', 'name', 'maker_id'].map((name) => ({ name, type: 'TEXT' })) },
  { name: 'maker', kind: 'table', columns: ['id', 'city'].map((name) => ({ name, type: 'TEXT' })) },
  { name: 'odd name', kind: 'table', columns: [{ name: 'a-b', type: '' }] },
];
const offered = (before: string, after = '') => suggestions(before, before + after, TABLES);

test('the editor suggests tables, columns of the tables named, and keywords', () => {
  const start = offered('');
  assert.ok(start.some((s) => s.kind === 'keyword' && s.label === 'SELECT'));
  assert.ok(start.some((s) => s.kind === 'table' && s.label === 'part'));
  const columns = (list: ReturnType<typeof suggestions>) => list.filter((s) => s.kind === 'column').map((s) => s.label);
  assert.deepEqual(columns(offered('SELECT ', ' FROM part')), ['id', 'name', 'maker_id']);
  assert.deepEqual(columns(offered('SELECT ', ' FROM part JOIN maker')), ['id', 'name', 'maker_id', 'city']);
});

test('after a table or its short name and a dot only its columns come', () => {
  for (const before of ['SELECT * FROM maker WHERE maker.', 'SELECT * FROM part p JOIN maker AS m ON m.'])
    assert.deepEqual(offered(before), [
      { kind: 'column', label: 'id', insert: 'id', detail: 'maker' },
      { kind: 'column', label: 'city', insert: 'city', detail: 'maker' },
    ]);
  assert.deepEqual(offered('SELECT x.'), []);
});

test('a name that is no plain word is put in quotes, and words in a text or remark get no suggestions', () => {
  assert.equal(offered('SELECT * FROM ').find((s) => s.label === 'odd name')!.insert, '"odd name"');
  assert.equal(offered('SELECT ', ' FROM "odd name"').find((s) => s.label === 'a-b')!.insert, '"a-b"');
  for (const before of ["SELECT 'pa", 'SELECT 1 -- pa', 'SELECT 1 /* pa'])
    assert.deepEqual(offered(before), [], before);
});

test('F-174-T19: schemaTables turns /tables output into diagram tables, keys and foreign keys', () => {
  const input: DatabaseTable[] = [
    {
      name: 'maker',
      kind: 'table',
      rows: 2,
      columns: [
        { name: 'id', type: 'INTEGER', key: true },
        { name: 'name', type: 'TEXT' },
      ],
    },
    {
      name: 'part',
      kind: 'table',
      rows: 10,
      columns: [
        { name: 'id', type: 'INTEGER', key: true },
        { name: 'maker_id', type: 'INTEGER', to: 'maker.id' },
      ],
    },
    {
      name: 'tag_link',
      kind: 'table',
      columns: [
        { name: 'part_id', type: 'INTEGER', key: true, to: 'part.id' },
        { name: 'tag', type: 'TEXT', key: true },
      ],
    },
    {
      name: 'note',
      kind: 'table',
      columns: [
        { name: 'maker_ref', type: 'INTEGER', to: 'maker' },
        { name: 'other_ref', type: 'INTEGER', to: 'external.id' },
        { name: 'loose_ref', type: 'INTEGER', to: 'ghost' },
      ],
    },
    { name: 'empty', kind: 'table', columns: [] },
  ];
  const out = schemaTables(input);
  assert.deepEqual(out[0], {
    name: 'maker',
    columns: [
      { name: 'id', type: 'INTEGER', pk: true },
      { name: 'name', type: 'TEXT', pk: false },
    ],
  });
  assert.deepEqual(out[1], {
    name: 'part',
    columns: [
      { name: 'id', type: 'INTEGER', pk: true },
      { name: 'maker_id', type: 'INTEGER', pk: false, fk: { table: 'maker', column: 'id' } },
    ],
  });
  // A composite primary key marks every column in the key, alongside any foreign key on it.
  assert.deepEqual(out[2], {
    name: 'tag_link',
    columns: [
      { name: 'part_id', type: 'INTEGER', pk: true, fk: { table: 'part', column: 'id' } },
      { name: 'tag', type: 'TEXT', pk: true },
    ],
  });
  // A foreign key without a named column omits `column`; one to an unlisted table stays intact for the stub.
  assert.deepEqual(out[3], {
    name: 'note',
    columns: [
      { name: 'maker_ref', type: 'INTEGER', pk: false, fk: { table: 'maker' } },
      { name: 'other_ref', type: 'INTEGER', pk: false, fk: { table: 'external', column: 'id' } },
      { name: 'loose_ref', type: 'INTEGER', pk: false, fk: { table: 'ghost' } },
    ],
  });
  assert.equal(out[3]!.columns[0]!.fk!.column, undefined);
  // A table with no columns stays in the diagram with an empty column list.
  assert.equal(out[4]!.name, 'empty');
  assert.equal(out[4]!.columns.length, 0);
  const none = schemaTables([]);
  assert.equal(none.length, 0);
});

test('F-174-T19: schemaTables keeps a dot in a table name intact when resolving foreign keys', () => {
  const input: DatabaseTable[] = [
    { name: 'v1.maker', kind: 'table', columns: [{ name: 'id', type: 'INTEGER', key: true }] },
    {
      name: 'item',
      kind: 'table',
      columns: [
        { name: 'a', type: 'INTEGER', to: 'v1.maker' },
        { name: 'b', type: 'INTEGER', to: 'v1.maker.id' },
      ],
    },
  ];
  const [, item] = schemaTables(input);
  assert.deepEqual(item!.columns, [
    { name: 'a', type: 'INTEGER', pk: false, fk: { table: 'v1.maker' } },
    { name: 'b', type: 'INTEGER', pk: false, fk: { table: 'v1.maker', column: 'id' } },
  ]);
});
