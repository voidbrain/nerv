/** F-174-T26: the folders and files of a saved host over SFTP, read-only, with a stand-in `sftp`. Invented names only. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { FilesRefused } from '../src/files.ts';
import type { FileListing, FilePlace } from '../src/files-view.ts';
import { MAX_REMOTE, RemoteFiles } from '../src/remote-files.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { terminalGuard } from '../src/terminal-guard.ts';
import { Terminals } from '../src/terminals.ts';
import { HOSTS, standInSftp } from './fixtures/stand-in-sftp.ts';

const script = { skip: process.platform === 'win32' && 'no shell scripts on Windows' };

function lab(t: TestContext, { ms }: { ms?: number } = {}) {
  const there = standInSftp();
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-remote-temp-')));
  const guarded: string[][] = [];
  const env = {
    PATH: there.path,
    HOME: there.home,
    SSH_AUTH_SOCK: '/invented/agent.sock',
    NERV_TOKEN: 'invented-secret',
  };
  const remote = new RemoteFiles({
    hosts: () => HOSTS,
    guard: (command) => {
      guarded.push(command);
      return command;
    },
    env,
    temp,
    ...(ms && { ms }),
  });
  t.after(() => {
    there.remove();
    rmSync(temp, { recursive: true, force: true });
  });
  const list = (path = '', place = 'ssh:Lab') => remote.look('list', { place, path });
  const read = (path: string, place = 'ssh:Lab') => remote.look('read', { place, path });
  return { there, temp, guarded, env, remote, list, read };
}
/** What the routes used here answer, each its part. */
interface Answer {
  code: string;
  token: string;
  id: string;
  at: string;
  text: string;
  places: FilePlace[];
  entries: FileListing['entries'];
  found: { label: string; text: string }[];
  unsafe: boolean;
}
const refused = (code: FilesRefused['code']) => (e: unknown) => {
  assert.ok(e instanceof FilesRefused, String(e));
  assert.equal(e.code, code);
  assert.doesNotMatch(e.message, /invalid|publickey/, 'nothing of what the other side said');
  return true;
};

test(
  'F-174-T26: a saved host is a place by its label; its home folder lists folders, sizes and days',
  script,
  async (t) => {
    const b = lab(t);
    assert.deepEqual(b.remote.places()[0], { id: 'ssh:Lab', label: 'Lab', group: 'hosts' });
    assert.doesNotMatch(JSON.stringify(b.remote.places()), /invalid/, 'no name of the SSH config');
    assert.equal(b.there.calls().length, 0, 'nothing connects before a folder is opened');
    b.there.put('part10.txt', 'x'.repeat(1234));
    b.there.put('part2.txt');
    b.there.put('src/due.ts');
    b.there.put('.ssh/id_ed25519');
    b.there.put('.netrc');
    b.there.put('id_rsa');
    b.there.put('Library/x');
    utimesSync(join(b.there.home, 'part2.txt'), new Date('2020-01-02T12:00:00'), new Date('2020-01-02T12:00:00'));
    const day = new Date();
    const today = [day.getFullYear(), day.getMonth() + 1, day.getDate()]
      .map((n) => String(n).padStart(2, '0'))
      .join('-');
    assert.deepEqual(await b.list(), {
      entries: [
        { name: 'src', kind: 'folder', day: today },
        { name: 'part2.txt', kind: 'file', size: 9, day: '2020-01-02' },
        { name: 'part10.txt', kind: 'file', size: 1234, day: today },
      ],
      more: false,
      at: b.there.home,
    });
    assert.deepEqual(await b.list('src'), {
      entries: [{ name: 'due.ts', kind: 'file', size: 9, day: today }],
      more: false,
      at: join(b.there.home, 'src'),
    });
    const calls = b.there.calls();
    assert.equal(calls.length, 2);
    for (const line of calls) {
      assert.match(line, /^-q -b - .*lab\.invalid$/);
      assert.match(line, /BatchMode=yes/);
      assert.match(line, /ForwardAgent=no/);
      assert.match(line, /ClearAllForwardings=yes/);
      assert.doesNotMatch(line, /StrictHostKeyChecking|KnownHosts|due|src/i, 'no key taken, no path in its arguments');
    }
    assert.equal(b.guarded.length, 2, 'behind the guard of the terminals');
  },
);

test(
  'F-174-T26: a file opens as text with its secrets hidden; one that is no text or too large does not',
  script,
  async (t) => {
    const b = lab(t);
    b.there.put('docs/plan.md', '# The plan\nè\n');
    b.there.put('env.txt', 'password = "invented-9f8e7d6c5b"\n');
    b.there.put('logo.png', Buffer.from([0x89, 0x50, 0, 1]));
    b.there.put('empty.txt', '');
    b.there.put('most.txt', 'y'.repeat(MAX_REMOTE));
    b.there.put('large.txt', 'y'.repeat(MAX_REMOTE + 1));
    assert.deepEqual(await b.read('docs/plan.md'), { name: 'plan.md', text: '# The plan\nè\n', hidden: false });
    assert.deepEqual(await b.read('empty.txt'), { name: 'empty.txt', text: '', hidden: false });
    const secret = (await b.read('env.txt')) as { text: string; hidden: boolean };
    assert.equal(secret.hidden, true);
    assert.doesNotMatch(secret.text, /9f8e/);
    assert.deepEqual(await b.read('logo.png'), { name: 'logo.png', missing: 'binary', size: 4 });
    assert.equal(((await b.read('most.txt')) as { text: string }).text.length, MAX_REMOTE);
    assert.deepEqual(await b.read('large.txt'), { name: 'large.txt', missing: 'large', size: MAX_REMOTE + 1 });
    assert.deepEqual(readdirSync(b.temp), [], 'nothing is left on this disk');
    assert.deepEqual(readdirSync(b.there.home).length, 6, 'and nothing was written there');
  },
);

test('F-174-T26: a link is shown as one and never followed, also in the middle of a path', script, async (t) => {
  const b = lab(t);
  b.there.put('real/note.txt');
  mkdirSync(join(b.there.home, '..', 'outside'));
  symlinkSync(join(b.there.home, '..', 'outside'), join(b.there.home, 'out'));
  symlinkSync('real', join(b.there.home, 'in'));
  symlinkSync('real/note.txt', join(b.there.home, 'note'));
  const { entries } = (await b.list()) as { entries: { name: string; kind: string }[] };
  assert.deepEqual(
    entries.map((e) => [e.name, e.kind]),
    [
      ['real', 'folder'],
      ['in', 'link'],
      ['note', 'link'],
      ['out', 'link'],
    ],
  );
  for (const path of ['out', 'in']) await assert.rejects(b.list(path), refused('link'));
  for (const path of ['note', 'in/note.txt']) await assert.rejects(b.read(path), refused('link'));
});

test('F-174-T26: what is closed on this Mac is closed there, and no path can carry a command', script, async (t) => {
  const b = lab(t);
  b.there.put('.ssh/config');
  for (const path of ['.ssh', '..', 'a/../..', '/etc', 'x\n!touch y', 'x\0', 'Library', 'a\u0007'])
    await assert.rejects(b.list(path), refused('not-shown'), JSON.stringify(path));
  for (const path of ['.ssh/config', 'id_rsa', 'work/.env', 'x"\nrm "a'])
    await assert.rejects(b.read(path), refused('not-shown'), JSON.stringify(path));
  assert.equal(b.there.calls().length, 0, 'refused before anything connects');
  await assert.rejects(b.list('gone'), refused('gone'));
  await assert.rejects(b.read('gone.txt'), refused('gone'));
  await assert.rejects(b.list('', 'ssh:Nobody'), refused('gone'));
  await assert.rejects(b.list('', 'ssh:lab.invalid'), refused('gone'), 'by its label alone');
});

test('F-174-T26: in a folder whose listing is not plain no file is read, and the words say so', script, async (t) => {
  const { there, read } = lab(t);
  const odd = refused('listing' as FilesRefused['code']);
  there.put('.closed', 'closed\n');
  symlinkSync(join(there.home, '.closed'), join(there.home, 'plain.txt'));
  there.put('other.txt');
  // One name over two lines, whose second one reads as a row of its own.
  const row = 'a\n-rw-r--r-- 1 0 0 5 Jan  1 2026 ';
  there.put(`${row}plain.txt`);
  await assert.rejects(read('plain.txt'), odd);
  await assert.rejects(read('other.txt'), odd);
  rmSync(join(there.home, `${row}plain.txt`));
  assert.equal(((await read('other.txt')) as { text: string }).text, 'invented\n');
  // The same for a disk there that does not tell capitals apart.
  there.put(`${row}PLAIN.txt`);
  await assert.rejects(read('PLAIN.txt'), odd);
  rmSync(join(there.home, `${row}PLAIN.txt`));
  // A name that looks like the end of the listing, with the link after it.
  const end = `${row}plain.txt\nsftp> pwd\nRemote working directory: `;
  there.put(end);
  await assert.rejects(read('plain.txt'), odd);
  rmSync(join(there.home, end));
  for (const name of ['a\nb', 'a\rb', 'a\nRemote working directory: ', 'a\nsftp> pwd']) {
    there.put(name);
    await assert.rejects(read('other.txt'), odd, JSON.stringify(name));
    rmSync(join(there.home, name));
  }
  // What is neither a file, a folder nor a link is a plain row too.
  execFileSync('mkfifo', [join(there.home, 'pipe')]);
  assert.equal(((await read('other.txt')) as { text: string }).text, 'invented\n');
});

test('F-174-T26: names with quotes, stars, spaces and a dash in front open as they are', script, async (t) => {
  const b = lab(t);
  const names = [
    'a "b"',
    'st*r',
    "it's",
    '[ab]',
    'back\\slash',
    ' two  spaces ',
    '#hash',
    '-dash',
    'who?',
    '$(id)',
    'è',
  ];
  for (const name of names) b.there.put(`${name}/${name}.txt`, `in ${name}\n`);
  b.there.put('star/star.txt', 'the wrong one\n');
  const { entries } = (await b.list()) as { entries: { name: string }[] };
  assert.deepEqual(new Set(entries.map((e) => e.name)), new Set([...names, 'star']));
  for (const name of names) {
    const r = await b.read(`${name}/${name}.txt`);
    assert.deepEqual(r, { name: `${name}.txt`, text: `in ${name}\n`, hidden: false });
  }
});

test(
  'F-174-T26: an unknown key, a refused sign-in and a host that does not answer say which it was',
  script,
  async (t) => {
    const b = lab(t, { ms: 1500 });
    await assert.rejects(b.list('', 'ssh:New box'), refused('host-key'));
    await assert.rejects(b.list('', 'ssh:Closed box'), refused('host-sign-in'));
    await assert.rejects(b.list('', 'ssh:Slow box'), refused('host-silent'));
    const pid = b.there.slow();
    assert.ok(pid);
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(pid, 0);
      } catch {
        return;
      }
      await new Promise((done) => setTimeout(done, 20));
    }
    assert.fail('its process goes on');
  },
);

test(
  'F-174-T26: a folder and a file open behind the real guard of the terminals',
  { skip: process.platform !== 'darwin' && 'the guard is there on macOS only' },
  async (t) => {
    const b = lab(t);
    b.there.put('docs/plan.md', 'the plan\n');
    const data = join(b.temp, 'data');
    mkdirSync(data);
    const guard = terminalGuard(() => ({ installs: [], data, primaries: [] }))!;
    const remote = new RemoteFiles({ hosts: () => HOSTS, guard: guard.shell, env: b.env });
    assert.equal(((await remote.look('list', { place: 'ssh:Lab', path: 'docs' })) as FileListing).entries.length, 1);
    const file = await remote.look('read', { place: 'ssh:Lab', path: 'docs/plan.md' });
    assert.deepEqual(file, { name: 'plan.md', text: 'the plan\n', hidden: false });
  },
);

test('F-174-T26: over the API: places, a folder, a file, and the quoted path of a dropped one', script, async (t) => {
  const b = lab(t);
  b.there.put("it's/a plan.txt");
  const store = new Store(':memory:');
  const terminals = new Terminals({
    folders: () => [{ id: 'home', label: '~', path: b.there.home }],
    record: { open: async () => 'sortie', close: async () => {} },
    guard: (command) => command,
    sshHosts: () => HOSTS,
    env: { ...b.env, SHELL: '/bin/sh' },
    startHost: (hear) => ({
      send: (m) => void (m.type === 'open' && queueMicrotask(() => hear({ type: 'opened', id: m.id }))),
      stop: async () => hear({ type: 'gone' }),
    }),
  });
  const token = 'k'.repeat(32);
  const server = makeServer(store, token, {
    terminals,
    files: () => ({ home: b.there.home, projects: [], denied: [] }),
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await terminals.stop();
    server.close();
    server.closeAllConnections();
    store.close();
  });
  const call = async (method: string, path: string, bearer: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, {
      method,
      headers: { 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as Answer };
  };
  const { code } = (await call('POST', 'session/codes', token)).body;
  const { token: session } = (await call('POST', 'session/exchange', '', { code })).body;
  const { places } = (await call('GET', 'files', session)).body;
  assert.deepEqual(
    places.filter((p) => p.group === 'hosts').map((p) => p.id),
    HOSTS.map((h) => `ssh:${h.label}`),
  );
  const folder = (await call('POST', 'files/list', session, { place: 'ssh:Lab', path: "it's" })).body;
  assert.equal(folder.entries[0]?.name, 'a plan.txt');
  const file = { place: 'ssh:Lab', path: "it's/a plan.txt" };
  assert.equal((await call('POST', 'files/read', session, file)).body.text, 'invented\n');
  assert.equal((await call('POST', 'files/read', token, file)).status, 403, 'the admin token sees none');
  const none = await call('POST', 'files/list', session, { place: 'ssh:New box', path: '' });
  assert.deepEqual([none.status, none.body.code], [503, 'host-key']);

  const { id } = (await call('POST', 'terminals', session, { folder: 'home' })).body;
  const drop = (path: unknown) => call('POST', `terminals/${id}/drop`, session, { path });
  const at = `${folder.at}/a plan.txt`;
  assert.deepEqual((await drop(at)).body.found, [{ label: at, text: `'${at.replace("'", "'\\''")}' ` }]);
  const odd = (await drop('/a/b\nrm x')).body;
  assert.deepEqual([odd.found, odd.unsafe], [[], true]);
  for (const bad of ['a/b', '', 7, `/${'x'.repeat(5000)}`]) assert.equal((await drop(bad)).status, 400, String(bad));
});
