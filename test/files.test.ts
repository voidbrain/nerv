/** F-174-T13: which folders and files the Coding page may show. Every folder and secret here is invented. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { filePlaces, filesApart, FilesRefused, listFolder, readShownFile, type FileRoots } from '../src/files.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';
import { MAX_TEXT } from '../src/file-texts.ts';

function mac(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'nerv-files-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const put = (path: string, text: string | Buffer = 'invented') => {
    const at = join(root, path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
    return at;
  };
  put('home/Desktop/a.txt');
  put('home/Downloads/b.txt');
  put('home/code/relay/src/due.ts', 'export const due = 1;\n');
  put('home/code/relay.worktrees/fix/README.md');
  const roots: FileRoots = {
    home,
    projects: [
      { id: 'relay', label: 'relay', path: join(home, 'code/relay') },
      { id: 'relay/fix', label: 'relay · fix', path: join(home, 'code/relay.worktrees/fix') },
    ],
    denied: [join(home, '.nerv'), join(home, 'nerv-app')],
  };
  const list = async (place: string, path = '') =>
    (await listFolder(roots, { place, path })).entries.map((e) => e.name + (e.kind === 'folder' ? '/' : ''));
  return { root, home, put, roots, list };
}
const refused = (code: FilesRefused['code']) => (e: unknown) => e instanceof FilesRefused && e.code === code;

test('the tree starts with the projects, Desktop, Downloads, Documents and home', (t) => {
  assert.deepEqual(
    filePlaces(mac(t).roots).map((p) => p.id),
    ['project:relay', 'project:relay/fix', 'desktop', 'downloads', 'documents', 'home'],
  );
});

test('folders come first, then names as a person counts them', async (t) => {
  const m = mac(t);
  for (const name of ['part10.stl', 'part2.stl', 'b/x', 'A/x']) m.put(`home/Desktop/${name}`);
  assert.deepEqual(await m.list('desktop'), ['A/', 'b/', 'a.txt', 'part2.stl', 'part10.stl']);
});

test('Documents opens by the same rules as the folders beside it', async (t) => {
  const m = mac(t);
  for (const name of ['plan.txt', '.hidden', 'id_rsa']) m.put(`home/Documents/${name}`);
  assert.deepEqual(await m.list('documents'), ['plan.txt']);
  assert.ok('text' in (await readShownFile(m.roots, { place: 'documents', path: 'plan.txt' })));
  await assert.rejects(readShownFile(m.roots, { place: 'documents', path: 'id_rsa' }), refused('not-shown'));
});

const CLOSED = [
  '.ssh/id_ed25519',
  '.nerv/token',
  '.nerv-app/x',
  '.claude/settings.json',
  '.codex/auth.json',
  '.gemini/oauth.json',
  '.config/gh/hosts.yml',
  '.docker/config.json',
  '.netrc',
  '.SSH-copy/key',
  'Library/Application Support/Chrome/Login Data',
  'library-link',
  'Desktop/old home/Library/Keychains/login',
  'Desktop/.env',
  'nerv-app/config.json',
  'NERV-APP/config.json',
];
test("nothing hidden, no Library and none of NERV's own folders shows under home", async (t) => {
  const m = mac(t);
  for (const path of CLOSED) m.put(`home/${path}`);
  assert.deepEqual(await m.list('home'), ['code/', 'Desktop/', 'Downloads/', 'library-link']);
  assert.deepEqual(await m.list('desktop', 'old home'), []);
  for (const path of CLOSED.filter((p) => p !== 'library-link')) {
    await assert.rejects(readShownFile(m.roots, { place: 'home', path }), refused('not-shown'), path);
  }
  for (const path of ['.ssh', '.config/gh', 'Library', 'Desktop/old home/Library', 'nerv-app'])
    await assert.rejects(listFolder(m.roots, { place: 'home', path }), refused('not-shown'), path);
});

test('a project shows its own hidden files, but no .git and no .env file, also when reached through home', async (t) => {
  const m = mac(t);
  for (const name of [
    '.github/ci.yml',
    '.gitignore',
    '.git/config',
    '.env',
    '.env.local',
    '.ENV.prod',
    'web/.env',
    'web/.git',
  ])
    m.put(`home/code/relay/${name}`);
  for (const [place, at] of [
    ['project:relay', ''],
    ['home', 'code/relay'],
  ] as const) {
    assert.deepEqual(await m.list(place, at), ['.github/', 'src/', 'web/', '.gitignore']);
    assert.deepEqual(await m.list(place, join(at, 'web')), []);
    for (const path of ['.git/config', '.env', '.ENV.prod', 'web/.env'])
      await assert.rejects(readShownFile(m.roots, { place, path: join(at, path) }), refused('not-shown'), path);
  }
});

const KEYS = [
  '.npmrc',
  '.netrc',
  '.git-credentials',
  '.pypirc',
  '.aws/config',
  '.ssh/config',
  '.gnupg/ring.txt',
  '.kube/config',
  '.NPMRC',
  'web/.npmrc',
  '.npmrc.bak',
  'prod.env',
  'Prod.ENV',
  'terraform.tfstate',
  'terraform.tfstate.backup',
  'terraform.tfstate.d/prod.txt',
  'mirror.git/config',
  'id_rsa',
  'id_ed25519_work',
  'id_deploy',
  'id_rsa.bak',
  'id_rsa copy',
  'server.pem',
  'Server.PEM',
  'tls.key',
  'cert.p12',
  'cert.pfx',
  'putty.ppk',
  'vault.kdbx',
  'sign.jwk',
  'credentials',
  'credentials.json',
  'Credentials.csv',
  'credentials-prod.yml',
  'My Passwords.csv',
  'bitwarden_export.json',
  'prod.env.bak',
  'prod.env.local',
  'prod.env~',
  '.npmrc-ci',
  '.docker/config.json',
  '.docker/config.json.bak',
  '.pgpass',
  '.htpasswd',
  'logins.csv',
  'lastpass_export.csv',
  'deploy_accessKeys.csv',
  '.vault-token',
  '.vault-token~',
  '.dockercfg',
  '.dockercfg.bak',
  '.my.cnf',
  '.my.cnf.old',
  '.my.cnf copy',
];
const OPEN = [
  'credentials.ts',
  'credentials-list.test.ts',
  'credentials/store.py',
  'password.test.ts',
  'password.md',
  'id_ed25519.pub',
  'id_map.csv',
  'id_rsa.test.ts',
  'api.key.ts',
  'env.ts',
  'prod.env.ts',
  'plugins.json',
  'keys.json',
  'my.cnf',
  'vault-token.ts',
  '.gitignore',
  '.github/ci.yml',
  '.docker/Dockerfile',
];
test('files that hold keys and passwords stay closed by their name in every place, code with such a name opens', async (t) => {
  const m = mac(t);
  for (const [place, at] of [
    ['project:relay', 'home/code/relay'],
    ['downloads', 'home/Downloads'],
  ] as const) {
    // One folder each: the disk does not tell .npmrc from .NPMRC.
    for (const [i, path] of KEYS.entries()) {
      m.put(`${at}/k${i}/${path}`);
      const folder = path.startsWith('web/') || (place !== 'downloads' && path.startsWith('.docker/'));
      assert.deepEqual(await m.list(place, `k${i}`), folder ? [`${path.split('/')[0]}/`] : [], path);
      if (folder) assert.deepEqual(await m.list(place, `k${i}/${path.split('/')[0]}`), [], path);
      await assert.rejects(readShownFile(m.roots, { place, path: `k${i}/${path}` }), refused('not-shown'), path);
    }
    for (const [i, path] of OPEN.entries()) {
      if (path.startsWith('.') && place === 'downloads') continue;
      m.put(`${at}/o${i}/${path}`);
      assert.equal((await m.list(place, `o${i}`)).length, 1, path);
      assert.ok('text' in (await readShownFile(m.roots, { place, path: `o${i}/${path}` })), path);
    }
  }
  await assert.rejects(
    readShownFile(m.roots, { place: 'downloads', path: 'no/id_rsa' }),
    refused('not-shown'),
    'nor does it tell whether one is there',
  );
  symlinkSync(m.put('home/Downloads/tls/server.pem'), join(m.home, 'Desktop/notes.txt'));
  assert.deepEqual(await m.list('desktop'), ['a.txt']);
  await assert.rejects(readShownFile(m.roots, { place: 'desktop', path: 'notes.txt' }), refused('not-shown'));
});

test('a file with a second name elsewhere opens only in a repository', async (t) => {
  const m = mac(t);
  linkSync(m.put('home/.ssh/key'), join(m.home, 'Desktop/notes.txt'));
  linkSync(m.put('home/code/store/pkg.js'), join(m.home, 'code/relay/pkg.js'));
  await assert.rejects(readShownFile(m.roots, { place: 'desktop', path: 'notes.txt' }), refused('not-shown'));
  for (const [place, path] of [
    ['project:relay', 'pkg.js'],
    ['home', 'code/relay/pkg.js'],
  ] as const)
    assert.ok('text' in (await readShownFile(m.roots, { place, path })), place);
});

test(
  'a folder that is a link at the moment it is listed shows nothing of where that leads',
  { skip: process.platform === 'win32' && 'terminals, and with them the files, are off here' },
  async (t) => {
    const m = mac(t);
    m.put('home/.ssh/hidden-name');
    const swap = new URL('./fixtures/swapped-folder.mjs', import.meta.url);
    swap.searchParams.set('folder', join(m.home, 'Desktop'));
    swap.searchParams.set('to', join(m.home, '.ssh'));
    const list = filesApart('list', m.roots, { place: 'desktop', path: '' }, { execArgv: ['--import', swap.href] });
    assert.deepEqual(await list, { entries: [{ name: 'a.txt', kind: 'file' }], more: false });
  },
);

test('a project in a hidden folder, or one that is home itself, opens nothing', async (t) => {
  const m = mac(t);
  m.put('home/.secret/repo/key.txt');
  for (const path of [join(m.home, '.secret/repo'), m.home, m.root]) {
    const roots = { ...m.roots, projects: [{ id: 'x', label: 'x', path }] };
    await assert.rejects(readShownFile(roots, { place: 'home', path: '.secret/repo/key.txt' }), refused('not-shown'));
  }
});

test('a link shows as what it leads to only where that may be shown', async (t) => {
  const m = mac(t);
  m.put('home/.ssh/key');
  m.put('outside/x.txt');
  const link = (to: string, name: string) => symlinkSync(to, join(m.home, 'Desktop', name));
  link(join(m.home, 'Downloads'), 'down');
  link(join(m.home, '.ssh'), 'ssh');
  link(join(m.home, '.ssh/key'), 'key');
  link(join(m.root, 'outside'), 'outside');
  link(join(m.home, 'nowhere'), 'nowhere');
  assert.deepEqual(await m.list('desktop'), ['down/', 'a.txt']);
  assert.deepEqual(await m.list('desktop', 'down'), ['b.txt']);
  for (const path of ['ssh/key', 'key', 'outside/x.txt'])
    await assert.rejects(readShownFile(m.roots, { place: 'desktop', path }), refused('not-shown'), path);
  await assert.rejects(listFolder(m.roots, { place: 'desktop', path: 'ssh' }), refused('not-shown'));
});

test('no path leaves its place, and nothing else is a path', async (t) => {
  const m = mac(t);
  m.put('outside/x.txt');
  for (const path of ['../../outside', '/etc', 'a/../../..', '..\\..', 'a\0b', 7, undefined, 'x'.repeat(5000)])
    await assert.rejects(
      filesApart('list', m.roots, { place: 'desktop', path }),
      refused('not-shown'),
      String(path).slice(0, 20),
    );
  for (const place of ['etc', '', undefined, '__proto__', 'project:'])
    await assert.rejects(filesApart('list', m.roots, { place, path: '' }), refused('gone'), String(place));
  await assert.rejects(filesApart('read', m.roots, { place: 'desktop', path: 'none.txt' }), refused('gone'));
  await assert.rejects(filesApart('read', m.roots, { place: 'home', path: '.ssh' }), refused('not-shown'));
  assert.deepEqual(await filesApart('read', m.roots, { place: 'desktop', path: 'a.txt' }), {
    name: 'a.txt',
    text: 'invented',
    hidden: false,
  });
});

test('F-174-T15: a file of a worktree is saved; a primary checkout, a changed file and a file with secrets are not', async (t) => {
  const m = mac(t);
  const roots: FileRoots = {
    ...m.roots,
    projects: m.roots.projects.map((p, i) => (i === 0 ? { ...p, readOnly: true as const } : p)),
  };
  const save = (place: string, path: string, text: string, before: string) =>
    filesApart('write', roots, { place, path, text, before });
  const at = (path: string) => readFileSync(join(m.home, path), 'utf8');
  assert.deepEqual(
    filePlaces(roots).map((p) => [p.id, p.readOnly, p.job]),
    [
      ['project:relay', true, undefined],
      ['project:relay/fix', undefined, undefined],
      ['desktop', undefined, undefined],
      ['downloads', undefined, undefined],
      ['documents', undefined, undefined],
      ['home', undefined, undefined],
    ],
  );
  assert.deepEqual(await save('project:relay/fix', 'README.md', 'new\n', 'invented'), { saved: true });
  assert.equal(at('code/relay.worktrees/fix/README.md'), 'new\n');
  await assert.rejects(save('project:relay', 'src/due.ts', 'x', 'export const due = 1;\n'), refused('read-only'));
  assert.equal(at('code/relay/src/due.ts'), 'export const due = 1;\n');
  await assert.rejects(save('desktop', 'a.txt', 'x', 'invented'), refused('read-only'));
  await assert.rejects(save('project:relay/fix', 'README.md', 'again\n', 'invented'), refused('changed'));
  assert.equal(at('code/relay.worktrees/fix/README.md'), 'new\n', 'a changed file is not overwritten');
  const key = 'sk-ant-api03-' + 'a1B2'.repeat(12);
  m.put('home/code/relay.worktrees/fix/keys.ts', `const key = '${key}';\n`);
  await assert.rejects(save('project:relay/fix', 'keys.ts', 'x', 'const key = [hidden];\n'), refused('hidden'));
  assert.ok(at('code/relay.worktrees/fix/keys.ts').includes(key));
  await assert.rejects(save('project:relay/fix', '../relay/src/due.ts', 'x', ''), refused('not-shown'));
  await assert.rejects(save('project:relay/fix', 'README.md', 'x'.repeat(MAX_TEXT + 1), 'new\n'), refused('too-big'));
  await assert.rejects(
    filesApart('write', roots, { place: 'project:relay/fix', path: 'README.md' }),
    refused('not-shown'),
  );
});

test("F-174-T15: a coding job's worktree is marked, so editing it warns", (t) => {
  const m = mac(t);
  const roots: FileRoots = {
    ...m.roots,
    projects: [{ id: 'relay/job-1', label: 'relay · job-1', path: join(m.home, 'code/relay.worktrees/job-1') }],
  };
  assert.equal(filePlaces(roots)[0]?.job, true);
});

test('a text comes with its secrets hidden; what is no text or too long says so', async (t) => {
  const m = mac(t);
  const read = (path: string) => readShownFile(m.roots, { place: 'project:relay', path });
  assert.deepEqual(await read('src/due.ts'), { name: 'due.ts', text: 'export const due = 1;\n', hidden: false });
  const key = 'sk-ant-api03-' + 'a1B2'.repeat(12);
  m.put('home/code/relay/keys.ts', `const key = '${key}';\n`);
  const r = await read('keys.ts');
  assert.ok('text' in r && r.hidden && !r.text.includes(key));
  m.put('home/code/relay/logo.png', Buffer.from([0x89, 0x50, 0, 1]));
  m.put('home/code/relay/latin.txt', Buffer.from([0x63, 0xe8]));
  m.put('home/code/relay/log.txt', 'x'.repeat(MAX_TEXT + 1));
  assert.deepEqual(await read('logo.png'), { name: 'logo.png', missing: 'binary', size: 4 });
  assert.deepEqual(await read('latin.txt'), { name: 'latin.txt', missing: 'binary', size: 2 });
  assert.deepEqual(await read('log.txt'), { name: 'log.txt', missing: 'large', size: MAX_TEXT + 1 });
  assert.ok('missing' in (await read('src')), 'a folder is no file');
});

test('a long folder is cut, and says so', async (t) => {
  const m = mac(t);
  for (let i = 0; i < 1001; i++) m.put(`home/Downloads/many/${i}.txt`, '');
  const r = await listFolder(m.roots, { place: 'downloads', path: 'many' });
  assert.deepEqual([r.entries.length, r.more], [1000, true]);
});

test(
  'a folder NERV may not read is told from an empty one',
  { skip: process.getuid?.() === 0 || process.platform === 'win32' },
  async (t) => {
    const m = mac(t);
    chmodSync(join(m.home, 'Desktop'), 0);
    await assert.rejects(filesApart('list', m.roots, { place: 'desktop', path: '' }), refused('unread'));
    chmodSync(join(m.home, 'Desktop'), 0o700);
    assert.ok(
      await filesApart('list', m.roots, { place: 'desktop', path: '' }),
      'once allowed it is asked again at once',
    );
  },
);

test(
  'folders that never answer are given up, asked once, and hold back no other',
  { skip: process.platform === 'win32' && 'a pipe holds the thread here' },
  async (t) => {
    const m = mac(t);
    const options = {
      againMs: 1000,
      execArgv: ['--import', new URL('./fixtures/silent-folders.mjs', import.meta.url).href],
    };
    const dead = Array.from({ length: 9 }, (_, i) => `dead${i}`);
    for (const name of dead) {
      m.put(`home/Desktop/${name}/x.txt`);
      execFileSync('mkfifo', [join(m.home, 'Desktop', `${name}.no-list`)]);
    }
    const list = (path: string) =>
      filesApart('list', m.roots, { place: 'desktop', path }, options) as Promise<{ entries: { name: string }[] }>;
    for (const group of [dead.slice(0, 5), dead.slice(5)])
      await Promise.all(group.map((name) => assert.rejects(list(name), refused('silent'))));
    const started = Date.now();
    await assert.rejects(list('dead8'), refused('silent'));
    assert.ok(Date.now() - started < 100, 'it is not asked again at once');
    assert.ok((await list('')).entries.some((e) => e.name === 'a.txt'));
    for (const name of dead) rmSync(join(m.home, 'Desktop', `${name}.no-list`));
    await new Promise((done) => setTimeout(done, 1500));
    assert.deepEqual(
      (await list('dead8')).entries.map((e) => e.name),
      ['x.txt'],
      'it answers again',
    );
  },
);

test('over HTTP: the dashboard and a phone only while terminals open, the admin token never; no path is written down', async (t) => {
  const m = mac(t);
  const said: string[] = [];
  for (const way of ['log', 'error', 'warn', 'info'] as const)
    t.mock.method(console, way, (...a: unknown[]) => void said.push(a.join(' ')));
  let installed = true;
  const terminals = new Terminals({
    folders: () => [],
    record: { open: async () => '', close: async () => {} },
    startHost: () => ({ send: () => {}, stop: async () => {} }),
    guard: (command) => command,
    installed: () => installed,
  });
  const token = 't'.repeat(32);
  const store = new Store(':memory:', undefined, { home: m.home });
  const server = makeServer(store, token, { terminals, files: () => m.roots, onAttack: (d) => void said.push(d) });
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
  const { code } = (await call('device/codes', session, {})).body;
  const phone = String((await call('device/pair', '', { code, name: 'Phone' })).body.token);
  const file = { place: 'desktop', path: 'a.txt' };
  const seen = async (bearer: string) => [
    (await call('files', bearer)).status,
    (await call('files/list', bearer, { place: 'desktop', path: '' })).status,
    (await call('files/read', bearer, file)).status,
  ];
  assert.deepEqual(await seen(session), [200, 200, 200]);
  assert.deepEqual(await seen(phone), [200, 200, 200]);
  assert.deepEqual(await seen(token), [403, 403, 403]);
  assert.deepEqual(await seen(''), [401, 401, 401]);
  installed = false;
  assert.deepEqual(await seen(phone), [403, 403, 403]);
  assert.deepEqual(await seen(session), [403, 403, 403]);
  installed = true;

  /** The request's text comes only after `meanwhile`. */
  const late = async (bearer: string, meanwhile: () => unknown) => {
    const text = JSON.stringify(file);
    const arrived = once(server, 'request');
    const asks = request(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/files/read`, {
      method: 'POST',
      headers: {
        'authorization': `Bearer ${bearer}`,
        'content-type': 'application/json',
        'content-length': text.length,
      },
    });
    const status = new Promise((done, fail) => {
      asks.once('response', (r) => done(r.resume().statusCode));
      asks.once('error', fail);
    });
    asks.write(text.slice(0, 5));
    await arrived;
    await call('files', session);
    await meanwhile();
    asks.end(text.slice(5));
    return status;
  };
  assert.equal(await late(session, () => {}), 200);
  assert.equal(await late(session, () => (installed = false)), 403, 'terminals went off meanwhile');
  installed = true;
  const removed = async () => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/devices`, {
      headers: { authorization: `Bearer ${session}` },
    });
    const { devices } = (await r.json()) as { devices: { id: string }[] };
    await fetch(`${r.url}/${devices[0]!.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${session}` } });
  };
  assert.equal(await late(phone, removed), 403, 'the phone was removed meanwhile');
  const refusal = await call('files/read', session, { place: 'home', path: '.ssh/secret-box' });
  assert.deepEqual(refusal, { status: 403, body: { error: 'NERV does not show this.', code: 'not-shown' } });
  assert.equal((await call('files/other', session, file)).status, 404);
  assert.deepEqual((await call('sorties', token)).body, [], 'no ledger entry');
  assert.doesNotMatch(said.join('\n'), /a\.txt|secret-box|Desktop/);
});
