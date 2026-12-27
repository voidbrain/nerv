/** F-174-T15: saving a file from the Coding page. Every folder and secret here is invented. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CodingJobSummary } from '../src/coding-job-output.ts';
import { recordFileSave } from '../src/file-ledger.ts';
import { filesApart, FilesRefused, type FileRoots } from '../src/files.ts';
import { jobWorksIn, type FileRead } from '../src/files-view.ts';
import { MAX_TEXT } from '../src/file-texts.ts';
import { ownerRecords } from '../src/owner-records.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';
import { setup } from './fixtures/watch-runtime.ts';

const FIX = 'project:relay/fix';
const KEY = 'sk-ant-api03-' + 'a1B2'.repeat(12);

function mac(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'nerv-save-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const relay = join(home, 'code/relay');
  const fix = join(home, 'code/relay.worktrees/fix');
  const put = (path: string, text: string | Buffer = 'invented\n', from = fix) => {
    const at = join(from, path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
    return at;
  };
  put('due.ts', 'export const due = 1;\n', relay);
  put('README.md');
  put('Desktop/a.txt', 'invented', home);
  const roots: FileRoots = {
    home,
    projects: [
      { id: 'relay', label: 'relay', path: relay, readOnly: true },
      { id: 'relay/fix', label: 'relay · fix', path: fix },
    ],
    denied: [join(home, '.nerv')],
  };
  const read = async (path: string, place = FIX) => {
    const r = (await filesApart('read', roots, { place, path })) as FileRead;
    assert.ok('text' in r);
    return r;
  };
  const write = (path: string, text: string, version: string, place = FIX) =>
    filesApart('write', roots, { place, path, text, version }) as Promise<FileRead>;
  const save = async (path: string, text: string) => write(path, text, (await read(path)).version ?? 'none');
  const bytes = (path: string) => readFileSync(join(fix, path));
  return { home, relay, fix, put, roots, read, write, save, bytes };
}
const refused = (code: FilesRefused['code']) => (e: unknown) => e instanceof FilesRefused && e.code === code;

test("a worktree's file is saved, and the answer is the file as it is now", async (t) => {
  const m = mac(t);
  const saved = await m.save('README.md', 'new\n');
  assert.equal(m.bytes('README.md').toString(), 'new\n');
  assert.deepEqual(saved, await m.read('README.md'));
  // What was typed holds a key now: it is hidden like any other, and the file is no longer edited here.
  const secret = await m.write('README.md', `const key = '${KEY}';\n`, (saved as { version: string }).version);
  assert.ok('text' in secret && secret.hidden && !secret.text.includes(KEY) && !secret.version);
  await assert.rejects(m.write('README.md', 'x', 'none'), refused('hidden'));
  assert.ok(m.bytes('README.md').includes(KEY));
});

test('a file that changed since it was opened is not written over', async (t) => {
  const m = mac(t);
  const { version } = await m.read('README.md');
  m.put('README.md', 'by a job\n');
  await assert.rejects(m.write('README.md', 'mine\n', version!), refused('changed'));
  assert.equal(m.bytes('README.md').toString(), 'by a job\n');
  const now = (await m.read('README.md')).version!;
  const all = await Promise.allSettled(['one', 'two', 'three', 'four'].map((x) => m.write('README.md', x, now)));
  assert.equal(all.filter((r) => r.status === 'fulfilled').length, 1, 'of four at once one is saved');
  assert.deepEqual(readdirSync(m.fix), ['README.md']);
});

test('a save keeps the mode, and puts a whole new file in place of the old one', async (t) => {
  const m = mac(t);
  chmodSync(m.put('run.sh', 'x\n'), 0o755);
  const before = statSync(join(m.fix, 'run.sh'));
  if (process.platform !== 'win32') assert.equal(before.mode & 0o777, 0o755);
  const text = 'è\n'.repeat(80_000);
  await m.save('run.sh', text);
  const now = statSync(join(m.fix, 'run.sh'));
  assert.equal(m.bytes('run.sh').toString(), text);
  assert.equal(now.mode, before.mode);
  assert.notEqual(now.ino, before.ino, 'the old file was never cut');
  assert.deepEqual(readdirSync(m.fix).sort(), ['README.md', 'run.sh']);
});

test(
  'where the new file cannot be written the old one stays',
  { skip: process.getuid?.() === 0 || process.platform === 'win32' },
  async (t) => {
    const m = mac(t);
    m.put('shut/a.txt', 'old\n');
    const { version } = await m.read('shut/a.txt');
    chmodSync(join(m.fix, 'shut'), 0o555);
    const writing = m.write('shut/a.txt', 'new\n', version!);
    await assert.rejects(
      writing.finally(() => chmodSync(join(m.fix, 'shut'), 0o755)),
      refused('protected'),
    );
    assert.equal(m.bytes('shut/a.txt').toString(), 'old\n');
    chmodSync(m.put('locked.txt'), 0o444);
    assert.equal((await m.read('locked.txt')).locked, 'protected');
    await assert.rejects(m.write('locked.txt', 'new\n', 'none'), refused('protected'));
  },
);

test('a byte order mark is kept, and one that came or went counts as a change', async (t) => {
  const m = mac(t);
  const mark = Buffer.from([0xef, 0xbb, 0xbf]);
  m.put('bom.txt', Buffer.concat([mark, Buffer.from('hi\n')]));
  const { text, version } = await m.read('bom.txt');
  assert.equal(text, 'hi\n');
  m.put('bom.txt', 'hi\n');
  await assert.rejects(m.write('bom.txt', 'x\n', version!), refused('changed'));
  m.put('bom.txt', Buffer.concat([mark, Buffer.from('hi\n')]));
  await m.write('bom.txt', 'hi!\n', version!);
  assert.deepEqual(m.bytes('bom.txt'), Buffer.concat([mark, Buffer.from('hi!\n')]));
});

test('the innermost project decides: a primary checkout inside a worktree is not written', async (t) => {
  const m = mac(t);
  const inner = join(m.fix, 'vendor/other');
  const hidden = join(m.fix, '.vendor/more');
  m.put('z.txt', 'z\n', inner);
  m.put('z.txt', 'z\n', hidden);
  symlinkSync(m.home, join(dirname(m.home), 'way'));
  const linked = join(dirname(m.home), 'way/code/relay.worktrees/fix/vendor/other');
  for (const [path, file] of [
    [inner, 'vendor/other/z.txt'],
    [linked, 'vendor/other/z.txt'],
    [hidden, '.vendor/more/z.txt'],
  ] as const) {
    const roots = {
      ...m.roots,
      projects: [...m.roots.projects, { id: 'o', label: 'o', path, readOnly: true as const }],
    };
    const asked = { place: FIX, path: file };
    const shown = (await filesApart('read', roots, asked)) as { version?: string; locked?: string };
    assert.deepEqual([shown.version, shown.locked], [undefined, 'read-only'], path);
    await assert.rejects(filesApart('write', roots, { ...asked, text: 'x', version: 'none' }), refused('read-only'));
    assert.equal(m.bytes(file).toString(), 'z\n');
  }
});

test('what is not edited here says why', async (t) => {
  const m = mac(t);
  m.put('node_modules/part/index.js');
  linkSync(m.put('one.txt'), join(m.fix, 'two.txt'));
  m.put('mixed.txt', 'a\r\nb\n');
  m.put('old-mac.txt', 'a\rb\r');
  m.put('windows.txt', 'a\r\nb\r\n');
  for (const [path, locked] of [
    ['node_modules/part/index.js', 'packages'],
    ['two.txt', 'protected'],
    ['mixed.txt', 'line-ends'],
    ['old-mac.txt', 'line-ends'],
  ] as const) {
    assert.deepEqual([(await m.read(path)).version, (await m.read(path)).locked], [undefined, locked]);
    await assert.rejects(m.write(path, 'x', 'none'), refused(locked));
  }
  assert.equal((await m.read('due.ts', 'project:relay')).locked, 'read-only');
  await assert.rejects(m.write('due.ts', 'x', 'none', 'project:relay'), refused('read-only'));
  const desk = await m.read('Desktop/a.txt', 'home');
  assert.deepEqual([desk.version, desk.locked], [undefined, undefined]);
  await assert.rejects(m.write('a.txt', 'x', 'none', 'desktop'), refused('read-only'));
  await m.save('windows.txt', 'a\r\nc\r\n');
  assert.equal(m.bytes('windows.txt').toString(), 'a\r\nc\r\n');
});

test('a text that is none in UTF-8, or too long, is refused', async (t) => {
  const m = mac(t);
  for (const text of ['a\ud800b', 'a\udc00', 'a\0b'])
    await assert.rejects(m.save('README.md', text), refused('not-text'));
  await assert.rejects(m.save('README.md', 'è'.repeat(MAX_TEXT / 2) + 'x'), refused('too-big'));
  assert.equal(m.bytes('README.md').toString(), 'invented\n');
  await m.save('README.md', 'a pair \u{1f331}\n');
  assert.equal(m.bytes('README.md').toString(), 'a pair \u{1f331}\n');
});

test('files that steer tools say so', async (t) => {
  const m = mac(t);
  for (const path of ['.husky/pre-commit', '.claude/settings.json', '.github/workflows/ci.yml', 'web/.claude/a.md']) {
    m.put(path);
    assert.equal((await m.read(path)).tools, true, path);
  }
  m.put('.github/README.md');
  assert.equal((await m.read('.github/README.md')).tools, undefined);
});

test('a job works in a folder only while it runs', () => {
  const job = (worktreeJob: string, state: CodingJobSummary['state']) => ({ repoId: 'relay', worktreeJob, state });
  const jobs = [job('a1', 'completed'), job('b2', 'running')];
  assert.equal(jobWorksIn(jobs, 'project:relay/job-b2'), true);
  assert.equal(jobWorksIn(jobs, 'project:relay/job-a1'), false);
  assert.equal(jobWorksIn(jobs, 'project:other/job-b2'), false);
});

test('over HTTP: the longest text is saved, with one ledger line for each save and never the text', async (t) => {
  const m = mac(t);
  const terminals = new Terminals({
    folders: () => [],
    record: { open: async () => '', close: async () => {} },
    startHost: () => ({ send: () => {}, stop: async () => {} }),
    guard: (command) => command,
    installed: () => true,
  });
  const token = 't'.repeat(32);
  const store = new Store(':memory:', undefined, { home: m.home });
  const server = makeServer(store, token, {
    terminals,
    files: () => m.roots,
    fileSaves: { record: async (use) => recordFileSave(store.ledger, use) },
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
  });
  const call = async (path: string, bearer: string, value: unknown) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, {
      method: 'POST',
      body: JSON.stringify(value),
      headers: { ...(bearer && { authorization: `Bearer ${bearer}` }), 'content-type': 'application/json' },
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const session = String(
    (await call('session/exchange', '', { code: (await call('session/codes', token, {})).body.code })).body.token,
  );
  const at = { place: FIX, path: 'README.md' };
  // Each of these is one byte in the file and six in the request.
  const texts = ['private words\n'.repeat(700), '\u0001'.repeat(MAX_TEXT)];
  for (const text of texts) {
    const { version } = (await call('files/read', session, at)).body;
    const r = await call('files/write', session, { ...at, text, version });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
    assert.equal(m.bytes('README.md').toString(), text);
  }
  const stale = await call('files/write', session, { ...at, text: 'x', version: 'none' });
  assert.deepEqual([stale.status, stale.body.code], [409, 'changed']);
  assert.equal((await call('files/write', token, { ...at, text: 'x', version: 'none' })).status, 403);
  const sorties = (store.ledger.sorties(10) as { id: string; title: string }[]).filter((s) =>
    s.title.startsWith('Files: '),
  );
  assert.deepEqual(
    sorties.map((s) => s.title),
    ['Files: relay · fix'],
  );
  const events = store.ledger.events(sorties[0]!.id);
  assert.deepEqual(
    events.filter((e) => e.kind === 'file.save').map((e) => e.payload),
    texts.map((x) => ({ label: 'relay · fix', path: 'README.md', size: x.length, device: 'dashboard', ok: true })),
  );
  assert.doesNotMatch(JSON.stringify(events), /private words/);
});

test('a save reaches the ledger through the real processes', async () => {
  const { runtime, close } = await setup([], { triggers: [] });
  try {
    const { file: save } = ownerRecords(runtime.nervous);
    const use = { label: 'relay · fix', path: 'src/a.ts', size: 0, device: 'Phone', ok: false };
    const sortieId = await save(use);
    assert.equal(await save({ ...use, sortieId }), sortieId);
    await assert.rejects(save({ ...use, text: 'x' } as typeof use));
  } finally {
    await close();
  }
});
