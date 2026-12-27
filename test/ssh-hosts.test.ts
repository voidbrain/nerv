// F-174-T24: the saved SSH hosts (docs/decisions/coding-remote-hosts.md, section 2), the store and the join across HTTP.
// Invented names and documentation addresses only; the config is a file in a temporary folder, never the owner's.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { REPLICATED_COORDINATOR_TABLES } from '../src/coordinator-snapshot.ts';
import { makeServer } from '../src/server.ts';
import { SshHostRefused, SshHostStore } from '../src/ssh-hosts.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';

const refused = (run: () => unknown, code: string) =>
  assert.throws(run, (e) => e instanceof SshHostRefused && e.code === code, code);

describe('SshHostStore', () => {
  const offered = ['lab', 'rack', ...Array.from({ length: 9 }, (_, i) => `h${i}`)];
  const make = () => {
    const db = new DatabaseSync(':memory:');
    return { db, store: new SshHostStore(db) };
  };

  it('keeps the label and the alias, and nothing else', () => {
    const { db, store } = make();
    assert.deepEqual(store.save({ alias: 'lab', label: '  Lab  ' }, offered), [{ alias: 'lab', label: 'Lab' }]);
    assert.deepEqual(
      db
        .prepare('PRAGMA table_info(ssh_hosts)')
        .all()
        .map((c) => c.name),
      ['alias', 'label'],
    );
    assert.deepEqual(new SshHostStore(db).list(), [{ alias: 'lab', label: 'Lab' }], 'kept');
    assert.equal(store.remove('lab'), true);
    assert.equal(store.remove('lab'), false);
    assert.deepEqual(store.list(), []);
  });

  it('refuses what is not a host of the config, FTP by name, and a bad label', () => {
    const { store } = make();
    refused(() => store.save({ alias: 'other', label: 'x' }, offered), 'unknown');
    refused(() => store.save({ alias: '-v', label: 'x' }, ['-v']), 'unknown');
    for (const alias of ['ftp://lab', 'FTPS://lab']) refused(() => store.save({ alias, label: 'x' }, offered), 'ftp');
    for (const label of ['', '   ', 'x'.repeat(41), 'a\nb', 'a\u202eb', 7])
      refused(() => store.save({ alias: 'lab', label }, offered), 'label');
    for (const input of [null, [], { alias: 'lab' }, { alias: 'lab', label: 'x', key: 'y' }, { alias: 1, label: 'x' }])
      assert.throws(() => store.save(input, offered), SshHostRefused);
    assert.deepEqual(store.list(), []);
  });

  it('one label and one entry per host, at most 8', () => {
    const { store } = make();
    store.save({ alias: 'lab', label: 'Lab' }, offered);
    refused(() => store.save({ alias: 'lab', label: 'Again' }, offered), 'saved');
    refused(() => store.save({ alias: 'rack', label: 'LAB' }, offered), 'label-used');
    for (let i = 0; i < 7; i++) store.save({ alias: `h${i}`, label: `H ${i}` }, offered);
    refused(() => store.save({ alias: 'rack', label: 'Rack' }, offered), 'full');
    assert.equal(store.list().length, 8);
  });

  it('never goes to another base: its table is not replicated', () => {
    assert.ok(!(REPLICATED_COORDINATOR_TABLES as readonly string[]).includes('ssh_hosts'));
  });
});

describe('the SSH hosts over HTTP', () => {
  const token = 't'.repeat(32);
  let root = '';
  let config = '';
  let store: Store;
  let server: ReturnType<typeof makeServer>;
  let attacks: string[] = [];
  let session = '';
  const start = async (sshConfig?: string, terminals?: Terminals) => {
    store = new Store(':memory:', undefined, { home: root });
    server = makeServer(store, token, {
      ...(sshConfig ? { sshConfig } : {}),
      ...(terminals ? { terminals } : {}),
      onAttack: (d) => void attacks.push(d),
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const { code } = (await call('session/codes', { method: 'POST' }, token)).body;
    session = String(
      (await call('session/exchange', { method: 'POST', body: JSON.stringify({ code }) }, '')).body.token,
    );
  };
  const call = async (path: string, init: RequestInit = {}, bearer = session) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, {
      ...init,
      headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), 'content-type': 'application/json' },
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const post = (value: unknown) => call('ssh-hosts', { method: 'POST', body: JSON.stringify(value) });
  const remove = (alias: unknown) => call('ssh-hosts', { method: 'DELETE', body: JSON.stringify({ alias }) });

  beforeEach(() => {
    attacks = [];
    root = mkdtempSync(join(tmpdir(), 'nerv-ssh-hosts-'));
    mkdirSync(join(root, '.ssh'));
    config = join(root, '.ssh', 'config');
    writeFileSync(config, 'Host lab\n HostName 192.0.2.10\n User tester\nHost *\n Port 22\n');
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('offers, saves, lists and removes; nothing of it reaches the log or the ledger', async () => {
    const said: string[] = [];
    const spies = (['log', 'error', 'warn', 'info'] as const).map((m) =>
      mock.method(console, m, (...a: unknown[]) => void said.push(a.join(' '))),
    );
    try {
      await start(config);
      assert.deepEqual(await call('ssh-config'), {
        status: 200,
        body: { state: 'ok', hosts: [{ alias: 'lab', address: 'tester@192.0.2.10' }], notes: [] },
      });
      assert.deepEqual(await post({ alias: 'lab', label: 'Lab box' }), {
        status: 200,
        body: { hosts: [{ alias: 'lab', label: 'Lab box' }] },
      });
      assert.deepEqual((await call('ssh-hosts')).body, { hosts: [{ alias: 'lab', label: 'Lab box' }] });
      assert.doesNotMatch(JSON.stringify((await call('ssh-hosts')).body), /192\.0\.2\.10|tester/, 'no address saved');
      assert.deepEqual(await remove('lab'), { status: 200, body: { hosts: [] } });
      assert.equal((await remove('lab')).status, 404);
      assert.doesNotMatch(said.join('\n'), /192\.0\.2\.10|tester|lab/i);
      assert.deepEqual((await call('sorties', {}, token)).body, [], 'no ledger entry');
    } finally {
      for (const s of spies) s.mock.restore();
    }
    assert.equal(readFileSync(config, 'utf8').includes('Lab box'), false, 'the config is only read');
  });

  it('only for a signed-in owner', async () => {
    await start(config);
    for (const bearer of ['', 'x'.repeat(32)])
      for (const path of ['ssh-config', 'ssh-hosts'])
        assert.deepEqual(await call(path, {}, bearer), { status: 401, body: { error: 'Authentication required.' } });
  });

  it('not for the admin token, which programs hold', async () => {
    await start(config);
    await post({ alias: 'lab', label: 'Lab' });
    const body = JSON.stringify({ alias: 'lab', label: 'Again' });
    for (const [path, init] of [
      ['ssh-config', {}],
      ['ssh-hosts', {}],
      ['ssh-hosts', { method: 'POST', body }],
      ['ssh-hosts', { method: 'DELETE', body }],
    ] as const) {
      const r = await call(path, init, token);
      assert.equal(r.status, 403, `${'method' in init ? init.method : 'GET'} ${path}`);
      assert.doesNotMatch(JSON.stringify(r.body), /lab|192\.0\.2/i);
    }
    assert.equal(store.sshHosts().list().length, 1);
  });

  it('a paired phone only while terminals open on this base; the dashboard always', async () => {
    let installed = true;
    const terminals = new Terminals({
      folders: () => [],
      record: { open: async () => '', close: async () => {} },
      startHost: () => ({ send: () => {}, stop: async () => {} }),
      guard: (command) => command,
      installed: () => installed,
    });
    await start(config, terminals);
    const { code } = (await call('device/codes', { method: 'POST' })).body;
    const pair = { method: 'POST', body: JSON.stringify({ code, name: 'Phone' }) };
    const phone = String((await call('device/pair', pair, '')).body.token);
    const seen = async (bearer: string) =>
      Promise.all(['ssh-config', 'ssh-hosts'].map(async (path) => (await call(path, {}, bearer)).status));
    assert.deepEqual(await seen(phone), [200, 200]);
    installed = false;
    assert.deepEqual(await seen(phone), [403, 403]);
    const body = JSON.stringify({ alias: 'lab', label: 'Lab' });
    assert.equal((await call('ssh-hosts', { method: 'POST', body }, phone)).status, 403);
    assert.deepEqual(await seen(session), [200, 200]);
  });

  it('a refusal names the reason, never the host or the path', async () => {
    await start(config);
    const unknown = await post({ alias: 'secret-box', label: 'x' });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.code, 'unknown');
    assert.doesNotMatch(JSON.stringify(unknown.body), /secret-box|\.ssh\/config'|nerv-ssh-hosts-/);
    assert.equal((await post({ alias: 'ftp://lab', label: 'x' })).body.code, 'ftp');
    assert.equal((await call('ssh-hosts', { method: 'PUT', body: '{}' })).status, 405);
    assert.equal((await call('ssh-config?path=/etc/hosts')).status, 400, 'the page never names the file');
    rmSync(config);
    assert.deepEqual((await call('ssh-config')).body, { state: 'missing', hosts: [], notes: [] });
  });

  it('no address holds the name of a host: the attack signal repeats the address of a refused request', async () => {
    await start(config);
    await post({ alias: 'lab', label: 'Lab' });
    assert.equal((await call('ssh-hosts/lab', { method: 'DELETE' })).status, 404, 'no such address');
    assert.equal((await remove(7)).status, 404);
    const status = await new Promise((done, fail) => {
      const { port } = server.address() as AddressInfo;
      const headers = {
        'authorization': `Bearer ${token}`,
        'content-type': 'application/json',
        'host': 'other.example',
      };
      request({ port, host: '127.0.0.1', path: '/api/ssh-hosts', method: 'DELETE', headers }, (r) => {
        r.resume();
        done(r.statusCode);
      })
        .on('error', fail)
        .end(JSON.stringify({ alias: 'lab' }));
    });
    assert.equal(status, 421);
    assert.equal(attacks.length, 1);
    assert.doesNotMatch(attacks.join(), /lab/i);
    assert.equal(store.sshHosts().list().length, 1, 'still saved');
  });

  it('a service that was given no config file reads none', async () => {
    await start();
    assert.equal((await call('ssh-config')).status, 404);
    assert.equal((await post({ alias: 'lab', label: 'x' })).status, 404);
  });
});
