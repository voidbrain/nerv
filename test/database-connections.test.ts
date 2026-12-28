/**
 * F-174-T79: saved connections of the Database window, whose passwords go to the Keychain only. The security program is a
 * stand-in that keeps its items in a file and writes down its arguments; no test starts the real one. All names invented.
 */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPLICATED_COORDINATOR_TABLES } from '../src/coordinator-snapshot.ts';
import { splitAddress } from '../src/database-address.ts';
import { ConnectionRefused, DatabaseConnections } from '../src/database-connections.ts';
import { keychainOf } from '../src/database-keychain.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';

/** The stand-in is a script with a `#!` line, which Windows does not start; it has no Keychain either. */
const MAC_LIKE = { skip: process.platform === 'win32' };
const PASSWORD = 'invented "pass" \\ più';
const ADDRESS = 'postgres://reader:Inv%40nted-9@db.example.test:6543/parts?sslmode=require';

/** As macOS's own: it reads commands from its input with -i, and ends with 44 when there is no such item. */
const STAND_IN = `#!${process.execPath}
const fs = require('node:fs');
const dir = __dirname;
const items = fs.existsSync(dir + '/items') ? JSON.parse(fs.readFileSync(dir + '/items', 'utf8')) : {};
const argv = process.argv.slice(2);
fs.appendFileSync(dir + '/argv', JSON.stringify(argv) + '\\n');
const does = (words) => {
  const value = (flag) => words[words.indexOf(flag) + 1];
  const key = value('-s') + '/' + value('-a');
  if (fs.existsSync(dir + '/locked')) { process.stderr.write('refused: ' + words.join(' ')); return 152; }
  if (words[0] === 'add-generic-password') items[key] = fs.existsSync(dir + '/forgets') ? 'b3RoZXI=' : value('-w');
  else if (!(key in items)) return 44;
  else if (words[0] === 'delete-generic-password') delete items[key];
  else process.stdout.write(items[key] + '\\n');
  fs.writeFileSync(dir + '/items', JSON.stringify(items));
  return 0;
};
if (argv[0] !== '-i') process.exit(does(argv));
const line = fs.readFileSync(0, 'utf8').trim();
process.exit(does([...line.matchAll(/"([^"]*)"|(\\S+)/g)].map((m) => m[1] ?? m[2])));
`;

function mac(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-connections-'));
  const store = new Store(':memory:', undefined, { home: dir });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  // CommonJS whatever the folder above says.
  const program = join(dir, 'security.cjs');
  writeFileSync(program, STAND_IN);
  chmodSync(program, 0o700);
  const keychain = keychainOf(program);
  const connections = new DatabaseConnections(store.db, keychain);
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
  return {
    dir,
    store,
    keychain,
    connections,
    argv: () => read('argv'),
    items: () => JSON.parse(read('items') || '{}') as Record<string, string>,
    kept: () => JSON.stringify(store.db.prepare('SELECT * FROM database_connections').all()),
    turnOn: (what: 'locked' | 'forgets') => writeFileSync(join(dir, what), ''),
    turnOff: (what: 'locked' | 'forgets') => rmSync(join(dir, what)),
  };
}
const refused = (code: ConnectionRefused['code']) => (e: unknown) => {
  assert.ok(e instanceof ConnectionRefused, String(e));
  assert.equal(e.code, code);
  assert.doesNotMatch(`${e.message} ${e.stack} ${JSON.stringify(e)} ${String(e.cause)}`, /Inv%?40?nted|invented "pass/);
  return true;
};

test('an address is split into what is saved and its password', () => {
  assert.deepEqual(splitAddress(ADDRESS), {
    saved: { kind: 'postgresql', host: 'db.example.test', port: 6543, database: 'parts', user: 'reader' },
    password: 'Inv@nted-9',
  });
  assert.deepEqual(splitAddress('mysql://root@127.0.0.1/club'), {
    saved: { kind: 'mysql', host: '127.0.0.1', port: 3306, database: 'club', user: 'root' },
  });
  assert.deepEqual(splitAddress('postgresql://reader@[::1]/parts?password=p%261'), {
    saved: { kind: 'postgresql', host: '[::1]', port: 5432, database: 'parts', user: 'reader' },
    password: 'p&1',
  });
  assert.deepEqual(splitAddress(' ~/code/relay/parts.db '), {
    saved: { kind: 'sqlite', path: '~/code/relay/parts.db' },
  });
});

test('an address whose password would end in another part is refused, not half saved', () => {
  for (const text of [
    'postgres://reader:12#x@db.example.test/parts',
    'postgres://reader:12/x@db.example.test/parts',
    'postgres://reader:12?x@db.example.test/parts',
    'postgres://reader:50%@db.example.test/parts',
    'postgres://db.example.test/parts',
    'postgres://reader@/parts',
    'postgres://reader@-oProxy/parts',
    'postgres://reader@db.example.test',
    'postgres://reader@db.example.test/parts/more',
    'host=db.example.test password=x',
    'https://reader:x@db.example.test/parts',
    '',
  ])
    assert.equal(splitAddress(text), undefined, text);
});

test('the password goes to the Keychain through its input, the rest into the database', MAC_LIKE, async (t) => {
  const m = mac(t);
  const saved = { label: 'Più parts', kind: 'postgresql', host: 'db.example.test', port: 6543, database: 'parts' };
  assert.deepEqual(await m.connections.save({ label: ' Più parts ', address: ADDRESS }), [
    { ...saved, user: 'reader' },
  ]);
  assert.deepEqual(Object.keys(m.items()), ['nerv-db/Più parts']);
  assert.equal(await m.connections.password('Più parts'), 'Inv@nted-9');
  await m.connections.save({ label: 'Club', address: 'mysql://root@127.0.0.1/club', password: PASSWORD });
  assert.equal(await m.connections.password('Club'), PASSWORD);
  const base64 = Buffer.from(PASSWORD).toString('base64');
  for (const text of [m.argv(), m.kept()])
    for (const secret of ['Inv', PASSWORD, base64, Buffer.from('Inv@nted-9').toString('base64')])
      assert.ok(!text.includes(secret), text);
  assert.deepEqual(new DatabaseConnections(m.store.db, m.keychain).list(), m.connections.list(), 'kept');
  assert.ok(!(REPLICATED_COORDINATOR_TABLES as readonly string[]).includes('database_connections'));
});

test('an SSH host name is kept with a server, and a connection without a password asks the Keychain nothing', async (t) => {
  const m = mac(t);
  await m.connections.save({ label: 'Far', address: 'mysql://root@127.0.0.1/club', hostAlias: 'workbench' });
  await m.connections.save({ label: 'File', address: '~/code/relay/parts.db' });
  assert.deepEqual(
    m.connections.list().map((c) => [c.label, c.hostAlias, c.path]),
    [
      ['Far', 'workbench', undefined],
      ['File', undefined, '~/code/relay/parts.db'],
    ],
  );
  assert.equal(m.argv(), '');
});

test(
  'removing a connection removes its Keychain entry, and keeps it when the Keychain refuses',
  MAC_LIKE,
  async (t) => {
    const m = mac(t);
    await m.connections.save({ label: 'Parts', address: ADDRESS });
    await m.connections.save({ label: 'File', address: '/invented/parts.db' });
    m.turnOn('locked');
    await assert.rejects(m.connections.remove({ label: 'Parts' }), refused('keychain'));
    assert.equal(m.connections.list().length, 2);
    m.turnOff('locked');
    assert.deepEqual(
      (await m.connections.remove({ label: 'Parts' })).map((c) => c.label),
      ['File'],
    );
    assert.deepEqual(m.items(), {});
    assert.deepEqual(await m.connections.remove({ label: 'File' }), []);
    await assert.rejects(m.connections.remove({ label: 'File' }), refused('gone'));
  },
);

test('where the Keychain does not keep the password nothing is saved', async (t) => {
  const m = mac(t);
  m.turnOn('locked');
  await assert.rejects(m.connections.save({ label: 'Parts', address: ADDRESS }), refused('keychain'));
  m.turnOff('locked');
  // The end code of the real program is cut to a byte, so a failure can look like a success.
  m.turnOn('forgets');
  await assert.rejects(m.connections.save({ label: 'Parts', address: ADDRESS }), refused('keychain'));
  assert.deepEqual([m.connections.list(), m.items()], [[], {}]);
});

test(
  'a name that is used, has a quote or a line break, and a wrong address or password are refused',
  MAC_LIKE,
  async (t) => {
    const m = mac(t);
    await m.connections.save({ label: 'Parts', address: ADDRESS });
    const before = [m.kept(), m.argv()];
    for (const [input, code] of [
      [{ label: 'parts', address: ADDRESS }, 'label-used'],
      [{ label: 'a" -s other', address: ADDRESS }, 'label'],
      [{ label: 'a\\', address: ADDRESS }, 'label'],
      [{ label: 'a\ndelete-generic-password', address: ADDRESS }, 'label'],
      [{ label: '-w', address: ADDRESS }, 'label'],
      [{ label: ' ', address: ADDRESS }, 'label'],
      [{ label: 'x'.repeat(61), address: ADDRESS }, 'label'],
      [{ label: 'New', address: 'postgres://reader:12#Inv@nted-9@db.example.test/parts' }, 'address'],
      [{ label: 'New', address: 7 }, 'address'],
      [{ label: 'New', address: '/invented/parts.db', password: 'x' }, 'password'],
      [{ label: 'New', address: ADDRESS, password: 'x'.repeat(1025) }, 'password'],
      [{ label: 'New', address: ADDRESS, password: 7 }, 'password'],
      [{ label: 'New', address: ADDRESS, hostAlias: '-oProxyCommand=x' }, 'host'],
    ] as const)
      await assert.rejects(m.connections.save(input), refused(code), JSON.stringify(input));
    assert.deepEqual([m.kept(), m.argv()], before);
  },
);

test('two saves with one name at once leave the first with its own password', MAC_LIKE, async (t) => {
  const m = mac(t);
  const [first, second] = await Promise.allSettled([
    m.connections.save({ label: 'Parts', address: 'mysql://a:one@127.0.0.1/club' }),
    m.connections.save({ label: 'Parts', address: 'mysql://b:two@127.0.0.1/club' }),
  ]);
  assert.deepEqual([first.status, second.status], ['fulfilled', 'rejected']);
  assert.deepEqual([m.connections.list()[0]!.user, await m.connections.password('Parts')], ['a', 'one']);
});

test(
  'only the signed-in owner sees or changes connections, and no answer or ledger line has the password',
  MAC_LIKE,
  async (t) => {
    const m = mac(t);
    const terminals = new Terminals({
      folders: () => [],
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: { read: async () => [], save: async () => {} },
      startHost: () => ({ send: () => {}, stop: async () => {} }),
      guard: (command) => command,
      installed: () => true,
    });
    const token = 't'.repeat(32);
    const server = makeServer(m.store, token, { terminals, connections: () => m.connections });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    });
    const call = async (path: string, bearer: string, method = 'GET', value?: unknown, raw = false) => {
      const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, {
        method,
        ...(value !== undefined && { body: raw ? String(value) : JSON.stringify(value) }),
        headers: { ...(bearer && { authorization: `Bearer ${bearer}` }), 'content-type': 'application/json' },
      });
      return { status: r.status, text: await r.text() };
    };
    const code = JSON.parse((await call('session/codes', token, 'POST', {})).text).code as string;
    const session = JSON.parse((await call('session/exchange', '', 'POST', { code })).text).token as string;
    const at = 'databases/connections';
    for (const [bearer, status] of [
      [token, 403],
      ['', 401],
    ] as const) {
      assert.equal((await call(at, bearer)).status, status);
      assert.equal((await call(at, bearer, 'POST', { label: 'Parts', address: ADDRESS })).status, status);
      assert.equal((await call(at, bearer, 'DELETE', { label: 'Parts' })).status, status);
    }
    assert.equal(m.argv(), '');
    for (const text of [ADDRESS, 'Inv@nted-9', `{"password":"Inv@nted-9`, `["Inv@nted-9"]`, 'x'.repeat(9000)]) {
      const answer = await call(at, session, 'POST', text, true);
      assert.deepEqual([answer.status, JSON.parse(answer.text).code], [400, 'unread'], answer.text);
      assert.doesNotMatch(answer.text, /Inv|post|xxx/);
    }
    const answers = [
      await call(at, session, 'POST', { label: 'Parts', address: ADDRESS }),
      await call(at, session, 'POST', { label: 'Parts', address: ADDRESS }),
      await call(at, session, 'POST', { label: 'New', address: 'postgres://reader:12#Inv@nted-9@db.example.test/x' }),
      await call(at, session),
    ];
    assert.deepEqual(
      answers.map((a) => a.status),
      [200, 400, 400, 200],
    );
    assert.equal(JSON.parse(answers[1]!.text).code, 'label-used');
    const ledger = (m.store.ledger.sorties(50) as { id: string }[]).map((s) => m.store.ledger.events(s.id));
    assert.doesNotMatch(JSON.stringify([answers, ledger]), /Inv(?:@|%40)nted/);
    assert.equal((await call(at, session, 'DELETE', { label: 'Parts' })).text, '{"connections":[],"keychain":true}');
    assert.deepEqual(m.items(), {});
  },
);

test('a base without a Keychain says so, keeps no password anywhere, and still saves and removes the rest', async (t) => {
  const m = mac(t);
  const none = new DatabaseConnections(m.store.db, keychainOf(join(m.dir, 'no-such-program')));
  assert.deepEqual([m.connections.hasKeychain, none.hasKeychain], [true, false]);
  await assert.rejects(none.save({ label: 'Parts', address: ADDRESS }), refused('no-keychain'));
  await assert.rejects(
    none.save({ label: 'Parts', address: 'mysql://root@127.0.0.1/club', password: PASSWORD }),
    refused('no-keychain'),
  );
  assert.deepEqual([none.list(), m.argv()], [[], '']);
  assert.equal((await none.save({ label: 'Club', address: 'mysql://root@127.0.0.1/club' })).length, 1);
  assert.equal(await none.password('Club'), undefined);
  assert.deepEqual(await none.remove({ label: 'Club' }), []);
});

test('when the database does not take the connection, its password leaves the Keychain', MAC_LIKE, async (t) => {
  const m = mac(t);
  m.store.db.exec(
    "CREATE TRIGGER full BEFORE INSERT ON database_connections BEGIN SELECT RAISE(ABORT, 'no room'); END",
  );
  await assert.rejects(m.connections.save({ label: 'Parts', address: ADDRESS }), /no room/);
  assert.match(m.argv(), /-i/);
  assert.deepEqual([m.connections.list(), m.items()], [[], {}]);
});

test('a password is given only for the server and user it was typed for', MAC_LIKE, async (t) => {
  const m = mac(t);
  const now = () => m.connections.password('Parts');
  await m.connections.save({ label: 'Parts', address: ADDRESS });
  const kept = m.store.db.prepare("SELECT * FROM database_connections WHERE label = 'Parts'").get()!;
  assert.equal(await now(), 'Inv@nted-9');
  for (const [column, other] of [
    ['host', 'other.example.test'],
    ['port', 5432],
    ['user', 'writer'],
    ['database', 'club'],
    ['kind', 'mysql'],
    ['host_alias', 'workbench'],
  ] as const) {
    m.store.db.prepare(`UPDATE database_connections SET ${column} = ?`).run(other);
    assert.equal(await now(), undefined, column);
    m.store.db.prepare(`UPDATE database_connections SET ${column} = ?`).run(kept[column]!);
    assert.equal(await now(), 'Inv@nted-9', column);
  }
  // An entry of that name which another NERV of this Mac left is not this server's.
  const other = new Store(':memory:', undefined, { home: m.dir });
  t.after(() => other.close());
  const there = new DatabaseConnections(other.db, m.keychain);
  await there.save({ label: 'Parts', address: 'postgres://reader@new.example.test/parts' });
  assert.equal(await there.password('Parts'), undefined);
  assert.equal(await there.password('Nothing'), undefined);
});

test('what the page gets is the same whatever the password, its length too', MAC_LIKE, async (t) => {
  const answers = [];
  for (const password of ['', 'x', 'y'.repeat(1024)]) {
    const m = mac(t);
    answers.push(JSON.stringify(await m.connections.save({ label: 'Club', address: 'mysql://root@h/club', password })));
    assert.equal(await m.connections.password('Club'), password || undefined);
  }
  assert.equal(new Set(answers).size, 1, answers.join());
});

test('a password that a pasted address holds in another part is refused, so it is neither kept nor shown', () => {
  for (const address of [
    'postgres://reader%3AInv-9@h/parts',
    'postgres://reader;password=Inv-9@h/parts',
    'postgres://reader@h/parts;password=Inv-9',
    'postgres://reader@h/parts%3Fpassword%3DInv-9',
    'postgres://reader@h/parts%26password%3DInv-9',
    'postgres://reader@h/parts%23Inv-9',
    'postgres://reader%3AInv-9%40h@h/parts',
    '//reader:Inv-9@h/parts',
    '/reader:Inv-9@h/parts',
    '//reader:Inv/9@h/parts',
    '//h/parts?user=reader&password=Inv-9',
  ])
    assert.equal(splitAddress(address), undefined, address);
  for (const path of ['/data/parts.db', '/data/a@b/parts.db', '/data/12:30/parts.db', '~/parts & more.db'])
    assert.deepEqual(splitAddress(path), { saved: { kind: 'sqlite', path } });
  assert.equal(splitAddress('postgres://reader%40club@h/parts-2_b')?.saved.user, 'reader@club');
});

test("another base's Keychain entry of the same name is neither overwritten nor removed", MAC_LIKE, async (t) => {
  const m = mac(t);
  const store = new Store(':memory:', undefined, { home: m.dir });
  t.after(() => store.close());
  const there = new DatabaseConnections(store.db, m.keychain);
  await m.connections.save({ label: 'Parts', address: ADDRESS });
  const before = m.items();
  const other = 'postgres://reader@new.example.test/parts';
  await assert.rejects(there.save({ label: 'Parts', address: other, password: 'theirs' }), refused('elsewhere'));
  assert.deepEqual([there.list(), m.items()], [[], before]);
  await there.save({ label: 'Parts', address: other });
  await there.remove({ label: 'Parts' });
  assert.deepEqual(m.items(), before);
  assert.equal(await m.connections.password('Parts'), 'Inv@nted-9');
  // The same server and user, and a write that fails: what was there stays.
  store.db.exec("CREATE TRIGGER full BEFORE INSERT ON database_connections BEGIN SELECT RAISE(ABORT, 'no room'); END");
  await assert.rejects(there.save({ label: 'Parts', address: ADDRESS, password: 'theirs' }), /no room/);
  assert.deepEqual(m.items(), before);
  assert.equal(await m.connections.password('Parts'), 'Inv@nted-9');
});

test(
  'an entry left by a NERV that ended before its row was written is taken over by the same connection',
  MAC_LIKE,
  async (t) => {
    const m = mac(t);
    await m.connections.save({ label: 'Parts', address: ADDRESS });
    m.store.db.exec('DELETE FROM database_connections');
    await assert.rejects(
      m.connections.save({ label: 'Parts', address: 'postgres://reader@new.example.test/parts', password: 'other' }),
      refused('elsewhere'),
    );
    await m.connections.save({ label: 'Parts', address: ADDRESS, password: 'again' });
    assert.equal(await m.connections.password('Parts'), 'again');
    await m.connections.remove({ label: 'Parts' });
    assert.deepEqual(m.items(), {});
  },
);

test('half a sign in a name is refused: two such names are one in the Keychain', MAC_LIKE, async (t) => {
  const m = mac(t);
  for (const label of ['\ud800', 'Parts \udc01'])
    await assert.rejects(m.connections.save({ label, address: ADDRESS }), refused('label'));
  assert.deepEqual([m.connections.list(), m.items()], [[], {}]);
  assert.equal((await m.connections.save({ label: 'Parts \u{1f527}', address: ADDRESS })).length, 1);
});
