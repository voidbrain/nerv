/** F-174-T67: uploading files from the Files window into local folders. Every folder and file here is invented. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { recordFileSave } from '../src/file-ledger.ts';
import { MAX_UPLOAD_BODY, uploadApart, uploadFile, UploadRefused } from '../src/file-upload.ts';
import { FilesRefused, type FileRoots } from '../src/files.ts';
import { MAX_UPLOAD_BYTES } from '../src/files-view.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';

const FIX = 'project:relay/fix';
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

function mac(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'nerv-upload-')));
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
  put('docs/README.md', 'old doc\n');
  mkdirSync(join(home, 'Desktop'), { recursive: true });
  mkdirSync(join(home, 'Downloads'), { recursive: true });
  mkdirSync(join(home, 'Documents'), { recursive: true });
  mkdirSync(join(home, '.nerv'), { recursive: true });
  mkdirSync(join(home, '.nerv-app'), { recursive: true });
  const roots: FileRoots = {
    home,
    projects: [
      { id: 'relay', label: 'relay', path: relay, readOnly: true },
      { id: 'relay/fix', label: 'relay · fix', path: fix },
    ],
    denied: [join(home, '.nerv'), join(home, '.nerv-app')],
  };
  const upload = (
    input: { place?: string; path?: string; name: string; bytes: Buffer | string; version?: string },
    options?: { execArgv?: string[] },
  ) => {
    const raw = Buffer.isBuffer(input.bytes) ? input.bytes : Buffer.from(input.bytes);
    return uploadApart(
      roots,
      {
        place: input.place ?? FIX,
        path: input.path ?? 'docs',
        name: input.name,
        data: raw.toString('base64'),
        ...(input.version !== undefined && { version: input.version }),
      },
      options,
    );
  };
  return { root, home, relay, fix, put, roots, upload };
}

const filesRefused = (code: FilesRefused['code']) => (e: unknown) => e instanceof FilesRefused && e.code === code;
const uploadRefused = (code: UploadRefused['code']) => (e: unknown) => e instanceof UploadRefused && e.code === code;

test('uploads a new file into a worktree or Mac folder with non-executable permissions', async (t) => {
  const m = mac(t);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]);
  const res = await m.upload({ name: 'logo.png', bytes: png });
  assert.deepEqual(res, { name: 'logo.png', path: 'docs/logo.png', size: png.length, version: sha256(png) });
  const written = join(m.fix, 'docs/logo.png');
  assert.deepEqual(readFileSync(written), png);
  if (process.platform !== 'win32') assert.equal(statSync(written).mode & 0o111, 0, 'never executable');
  assert.deepEqual(readdirSync(join(m.fix, 'docs')).sort(), ['README.md', 'logo.png'], 'no temp file left');

  const empty = await m.upload({ place: 'desktop', path: '', name: 'empty.txt', bytes: '' });
  assert.deepEqual(empty, { name: 'empty.txt', path: 'empty.txt', size: 0, version: sha256('') });
  assert.equal(readFileSync(join(m.home, 'Desktop/empty.txt')).length, 0);

  await m.upload({ place: 'downloads', path: '', name: 'plan.stl', bytes: 'solid invented\n' });
  assert.equal(readFileSync(join(m.home, 'Downloads/plan.stl'), 'utf8'), 'solid invented\n');
  await m.upload({ place: 'documents', path: '', name: 'notes.txt', bytes: 'notes\n' });
  assert.equal(readFileSync(join(m.home, 'Documents/notes.txt'), 'utf8'), 'notes\n');
  await m.upload({ place: 'home', path: '', name: 'top.txt', bytes: 'home\n' });
  assert.equal(readFileSync(join(m.home, 'top.txt'), 'utf8'), 'home\n');
});

test('refuses read-only folders, denied NERV folders, packages and remote hosts', async (t) => {
  const m = mac(t);
  m.put('node_modules/part/index.js');
  const inner = join(m.fix, 'vendor/other');
  m.put('z.txt', 'z\n', inner);
  const withInner: FileRoots = {
    ...m.roots,
    projects: [...m.roots.projects, { id: 'other', label: 'other', path: inner, readOnly: true }],
  };

  await assert.rejects(
    m.upload({ place: 'project:relay', path: '', name: 'a.txt', bytes: 'x' }),
    filesRefused('read-only'),
  );
  await assert.rejects(
    m.upload({ place: 'home', path: 'code/relay', name: 'a.txt', bytes: 'x' }),
    filesRefused('read-only'),
  );
  await assert.rejects(
    uploadFile(withInner, { place: FIX, path: 'vendor/other', name: 'a.txt', bytes: Buffer.from('x') }),
    filesRefused('read-only'),
  );
  await assert.rejects(m.upload({ place: 'ssh:mini', path: '', name: 'a.txt', bytes: 'x' }), filesRefused('read-only'));
  await assert.rejects(
    m.upload({ place: 'home', path: '.nerv', name: 'a.txt', bytes: 'x' }),
    filesRefused('not-shown'),
  );
  await assert.rejects(
    m.upload({ place: 'home', path: '.nerv-app', name: 'a.txt', bytes: 'x' }),
    filesRefused('not-shown'),
  );
  await assert.rejects(
    m.upload({ place: FIX, path: 'node_modules/part', name: 'a.js', bytes: 'x' }),
    filesRefused('packages'),
  );
  assert.equal(existsSync(join(m.relay, 'a.txt')), false);
  assert.equal(existsSync(join(inner, 'a.txt')), false);
  assert.equal(existsSync(join(m.home, '.nerv/a.txt')), false);
  assert.equal(existsSync(join(m.home, '.nerv-app/a.txt')), false);
});

test('refuses closed names, names holding keys, and non-plain file names', async (t) => {
  const m = mac(t);
  for (const name of ['.env', '.env.local', '.npmrc', '.netrc', '.git', 'prod.env', 'terraform.tfstate']) {
    await assert.rejects(m.upload({ name, bytes: 'x' }), filesRefused('not-shown'), name);
  }
  for (const name of ['id_rsa', 'server.pem', 'tls.key', 'credentials.json', 'passwords.csv', 'vault.kdbx']) {
    await assert.rejects(m.upload({ name, bytes: 'x' }), filesRefused('not-shown'), name);
    await assert.rejects(m.upload({ place: 'desktop', path: '', name, bytes: 'x' }), filesRefused('not-shown'), name);
  }
  for (const name of ['.hidden', 'Library']) {
    await assert.rejects(m.upload({ place: 'desktop', path: '', name, bytes: 'x' }), filesRefused('not-shown'), name);
  }
  for (const name of [
    '',
    '.',
    '..',
    'a/b',
    'a\\b',
    '/etc/x',
    'a\0b',
    'a\nb',
    'a\rb',
    'a\x1fb',
    'a\x7fb',
    'a'.repeat(256),
    'è'.repeat(128),
  ]) {
    await assert.rejects(m.upload({ name, bytes: 'x' }), uploadRefused('bad-name'), JSON.stringify(name).slice(0, 24));
  }
  for (const path of ['../../outside', '/etc', 'a/../../..', 'a\0b']) {
    await assert.rejects(
      m.upload({ place: 'desktop', path, name: 'ok.txt', bytes: 'x' }),
      filesRefused('not-shown'),
      path,
    );
  }
  // Code with a key-like name and a 255-byte UTF-8 name are allowed.
  await m.upload({ name: 'credentials.ts', bytes: 'export const x = 1;\n' });
  const maxName = 'è'.repeat(127) + 'a';
  assert.equal(Buffer.byteLength(maxName, 'utf8'), 255);
  await m.upload({ name: maxName, bytes: 'ok\n' });
  assert.equal(readFileSync(join(m.fix, 'docs', maxName), 'utf8'), 'ok\n');
});

test('refuses a link planted as the folder or as the file name, and never replaces a folder', async (t) => {
  const m = mac(t);
  const outside = join(m.root, 'outside');
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'secret.txt'), 'secret\n');

  // Symlink as a subfolder pointing to another shown folder AND to an outside folder.
  symlinkSync(join(m.home, 'Downloads'), join(m.home, 'Desktop/linked-down'));
  symlinkSync(outside, join(m.fix, 'linked-out'));
  symlinkSync(join(m.fix, 'docs'), join(m.fix, 'linked-docs'));
  for (const [place, path] of [
    ['desktop', 'linked-down'],
    [FIX, 'linked-out'],
    [FIX, 'linked-docs'],
  ] as const) {
    await assert.rejects(
      m.upload({ place, path, name: 'x.txt', bytes: 'bad' }),
      filesRefused('not-shown'),
      `${place}:${path}`,
    );
  }
  assert.equal(existsSync(join(m.home, 'Downloads/x.txt')), false);
  assert.equal(existsSync(join(outside, 'x.txt')), false);

  // Symlink planted as a place root itself.
  rmSync(join(m.home, 'Documents'), { recursive: true });
  symlinkSync(join(m.home, 'Downloads'), join(m.home, 'Documents'));
  await assert.rejects(
    m.upload({ place: 'documents', path: '', name: 'x.txt', bytes: 'bad' }),
    filesRefused('not-shown'),
  );
  assert.equal(existsSync(join(m.home, 'Downloads/x.txt')), false);

  // Symlink planted as the target file name (both valid target and dangling).
  symlinkSync(join(outside, 'secret.txt'), join(m.fix, 'docs/alias.txt'));
  symlinkSync(join(outside, 'missing.txt'), join(m.fix, 'docs/dangling.txt'));
  for (const name of ['alias.txt', 'dangling.txt']) {
    await assert.rejects(m.upload({ name, bytes: 'overwrite' }), filesRefused('not-shown'), name);
    await assert.rejects(
      m.upload({ name, bytes: 'overwrite', version: sha256('secret\n') }),
      filesRefused('not-shown'),
    );
    assert.equal(lstatSync(join(m.fix, 'docs', name)).isSymbolicLink(), true);
  }
  assert.equal(readFileSync(join(outside, 'secret.txt'), 'utf8'), 'secret\n');
  assert.equal(existsSync(join(outside, 'missing.txt')), false);

  // Existing folder of the same name is never replaced.
  mkdirSync(join(m.fix, 'docs/sub'));
  await assert.rejects(m.upload({ name: 'sub', bytes: 'file' }), uploadRefused('is-folder'));
  await assert.rejects(m.upload({ name: 'sub', bytes: 'file', version: sha256('') }), uploadRefused('is-folder'));
  assert.equal(statSync(join(m.fix, 'docs/sub')).isDirectory(), true);
});

test('existing file is never replaced without its version, and rejects a changed version', async (t) => {
  const m = mac(t);
  let version = '';
  await assert.rejects(m.upload({ name: 'README.md', bytes: 'new doc\n' }), (e: unknown) => {
    assert.ok(e instanceof UploadRefused && e.code === 'exists' && e.status === 409);
    assert.equal(e.version, sha256('old doc\n'));
    version = e.version!;
    return true;
  });
  assert.equal(readFileSync(join(m.fix, 'docs/README.md'), 'utf8'), 'old doc\n');

  // File changes on disk before the confirmed replace arrives.
  writeFileSync(join(m.fix, 'docs/README.md'), 'changed on disk\n');
  await assert.rejects(m.upload({ name: 'README.md', bytes: 'new doc\n', version }), filesRefused('changed'));
  assert.equal(readFileSync(join(m.fix, 'docs/README.md'), 'utf8'), 'changed on disk\n');

  // Second request with the current version succeeds.
  const replaced = await m.upload({ name: 'README.md', bytes: 'final doc\n', version: sha256('changed on disk\n') });
  assert.equal(replaced.version, sha256('final doc\n'));
  assert.equal(readFileSync(join(m.fix, 'docs/README.md'), 'utf8'), 'final doc\n');
  if (process.platform !== 'win32') assert.equal(statSync(join(m.fix, 'docs/README.md')).mode & 0o111, 0);

  // File deleted before the confirmed replace arrives -> refused.
  rmSync(join(m.fix, 'docs/README.md'));
  await assert.rejects(
    m.upload({ name: 'README.md', bytes: 'recreate\n', version: replaced.version }),
    filesRefused('changed'),
  );
  assert.equal(existsSync(join(m.fix, 'docs/README.md')), false);

  // Protected (read-only or hardlinked) existing file is refused.
  linkSync(m.put('docs/one.txt', 'one\n'), join(m.fix, 'docs/two.txt'));
  await assert.rejects(m.upload({ name: 'two.txt', bytes: 'x' }), filesRefused('protected'));
});

test(
  'unwritable folder refuses upload and leaves no temporary file',
  { skip: process.getuid?.() === 0 || process.platform === 'win32' },
  async (t) => {
    const m = mac(t);
    const shut = join(m.fix, 'shut');
    mkdirSync(shut);
    chmodSync(shut, 0o555);
    const attempt = m.upload({ path: 'shut', name: 'a.txt', bytes: 'x' });
    await assert.rejects(
      attempt.finally(() => chmodSync(shut, 0o755)),
      filesRefused('protected'),
    );
    assert.equal(readdirSync(shut).length, 0);
  },
);

test('a file or link appearing between the look and the move is never overwritten and temp is removed', async (t) => {
  const m = mac(t);
  const docs = join(m.fix, 'docs');
  const raceTarget = join(docs, 'race.txt');
  const plant = (mode: string, extra: Record<string, string> = {}) => planted(mode, raceTarget, extra);

  // New file appears right before link(): refused with exists and its version, untouched, no temp left.
  await assert.rejects(
    m.upload({ name: 'race.txt', bytes: 'uploaded\n' }, plant('link-file', { payload: 'arrived-first\n' })),
    (e: unknown) => e instanceof UploadRefused && e.code === 'exists' && e.version === sha256('arrived-first\n'),
  );
  assert.equal(readFileSync(raceTarget, 'utf8'), 'arrived-first\n');
  assert.deepEqual(readdirSync(docs).sort(), ['README.md', 'race.txt']);

  // Symlink appears right before link(): refused with not-shown, symlink and target untouched, no temp left.
  rmSync(raceTarget);
  const outside = join(m.root, 'outside.txt');
  writeFileSync(outside, 'keep\n');
  await assert.rejects(
    m.upload({ name: 'race.txt', bytes: 'uploaded\n' }, plant('link-symlink', { linkTo: outside })),
    filesRefused('not-shown'),
  );
  assert.equal(lstatSync(raceTarget).isSymbolicLink(), true);
  assert.equal(readFileSync(outside, 'utf8'), 'keep\n');
  assert.deepEqual(readdirSync(docs).sort(), ['README.md', 'race.txt']);
  rmSync(raceTarget);

  // Concurrent new uploads of the same name: exactly one wins, no temp files remain.
  const concurrent = await Promise.allSettled(
    ['one', 'two', 'three', 'four'].map((x) => m.upload({ name: 'same.txt', bytes: x })),
  );
  assert.equal(concurrent.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(readdirSync(docs).filter((f) => f.startsWith('.nerv-upload-')).length, 0);

  // Confirmed replace: file changes right before rename() -> refused with changed, newer content kept.
  writeFileSync(raceTarget, 'v1\n');
  await assert.rejects(
    m.upload(
      { name: 'race.txt', bytes: 'v2\n', version: sha256('v1\n') },
      plant('rename-change', { payload: 'v1-edited\n' }),
    ),
    filesRefused('changed'),
  );
  assert.equal(readFileSync(raceTarget, 'utf8'), 'v1-edited\n');
  assert.equal(readdirSync(docs).filter((f) => f.startsWith('.nerv-upload-')).length, 0);
});

const planted = (mode: string, target: string, extra: Record<string, string> = {}) => {
  const url = new URL('./fixtures/planted-file.mjs', import.meta.url);
  for (const [k, v] of Object.entries({ mode, target, ...extra })) url.searchParams.set(k, v);
  return { execArgv: ['--import', url.href] };
};

test(
  'a replaced file keeps who may read it, as after a save, and never a set-id bit',
  { skip: process.platform === 'win32' },
  async (t) => {
    const m = mac(t);
    for (const [mode, after] of [
      [0o600, 0o600],
      [0o640, 0o640],
      [0o755, 0o755],
      [0o4755, 0o755],
    ] as const) {
      const at = m.put('docs/mine.txt', 'mine\n');
      chmodSync(at, mode);
      await m.upload({ name: 'mine.txt', bytes: 'new\n', version: sha256('mine\n') });
      assert.equal(readFileSync(at, 'utf8'), 'new\n');
      assert.equal((statSync(at).mode & 0o7777).toString(8), after.toString(8));
    }
  },
);

test('asking before a replace says whether the old file runs', { skip: process.platform === 'win32' }, async (t) => {
  const m = mac(t);
  for (const [mode, runs] of [
    [0o644, undefined],
    [0o755, true],
    [0o744, true],
  ] as const) {
    chmodSync(m.put('docs/go.sh', 'echo\n'), mode);
    await assert.rejects(m.upload({ name: 'go.sh', bytes: 'new\n' }), (e: unknown) => {
      assert.ok(e instanceof UploadRefused && e.code === 'exists');
      assert.equal(e.about?.runs, runs, mode.toString(8));
      return true;
    });
  }
});

test('an upload where tools run what they find says so, new or in place of another', async (t) => {
  const m = mac(t);
  for (const [path, name, tools] of [
    ['.claude', 'settings.json', true],
    ['.husky', 'pre-commit', true],
    ['.github/workflows', 'ci.yml', true],
    ['.github', 'labels.yml', undefined],
    ['docs', 'claude.md', undefined],
  ] as const) {
    mkdirSync(join(m.fix, path), { recursive: true });
    assert.equal((await m.upload({ path, name, bytes: 'one\n' })).tools, tools, path);
    await assert.rejects(
      m.upload({ path, name, bytes: 'two\n' }),
      (e: unknown) => e instanceof UploadRefused && e.code === 'exists' && e.about?.tools === tools,
      path,
    );
  }
  const at = { place: 'home', path: 'code/relay.worktrees/fix/.claude', name: 'more.json', bytes: '{}\n' };
  // The same folder asked for from the personal folder: closed there, or said just the same.
  const said = await m.upload(at).catch((e: unknown) => (assert.ok(e instanceof FilesRefused), undefined));
  assert.ok(!said || said.tools === true);
});

test('a name that turns the reading direction is refused', async (t) => {
  const m = mac(t);
  for (const c of '\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069')
    await assert.rejects(
      m.upload({ name: `photo${c}gpj.sh`, bytes: 'x' }),
      uploadRefused('bad-name'),
      c.codePointAt(0)!.toString(16),
    );
  assert.deepEqual(readdirSync(join(m.fix, 'docs')), ['README.md']);
  await m.upload({ name: 'שלום.txt', bytes: 'x' });
});

test('a folder swapped for a link around the temporary file takes nothing', async (t) => {
  for (const mode of ['swap-before', 'swap-after']) {
    const m = mac(t);
    const outside = join(m.root, 'outside');
    mkdirSync(outside);
    await assert.rejects(
      m.upload({ name: 'new.txt', bytes: 'x' }, planted(mode, join(m.fix, 'docs/new.txt'), { linkTo: outside })),
      (e: unknown) => e instanceof FilesRefused,
      mode,
    );
    assert.deepEqual(readdirSync(outside), [], mode);
    assert.equal(existsSync(join(m.fix, 'docs-moved/new.txt')), false, mode);
  }
});

test('what a killed upload left is removed by the next one of that name', async (t) => {
  const m = mac(t);
  const docs = join(m.fix, 'docs');
  await assert.rejects(m.upload({ name: 'new.txt', bytes: 'x' }, planted('killed', join(docs, 'new.txt'))));
  const left = readdirSync(docs).filter((f) => f.startsWith('.nerv-upload-'));
  assert.equal(left.length, 1);
  await assert.rejects(m.upload({ name: 'new.txt', bytes: 'x' }), filesRefused('saving'), 'it may still be running');
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(docs, left[0]!), old, old);
  await m.upload({ name: 'new.txt', bytes: 'whole\n' });
  assert.deepEqual(readdirSync(docs).sort(), ['README.md', 'new.txt']);
});

test('a name that the disk takes for another one follows the rules of that one', async (t) => {
  const m = mac(t);
  const docs = join(m.fix, 'docs');
  // What the disk may read as a closed name: small and capital letters, the long s, the Kelvin sign, no-width letters.
  for (const name of ['.ENV', '.Git', '.pgpa\u017f\u017f', '.doc\u212aercfg', '.g\u200cit', '.pypirc\u200d'])
    await assert.rejects(m.upload({ name, bytes: 'x' }), filesRefused('not-shown'), JSON.stringify(name));
  assert.deepEqual(readdirSync(docs), ['README.md']);
  m.put('docs/caf\u00e9.txt', 'one\n');
  if (existsSync(join(docs, 'readme.md')) && existsSync(join(docs, 'cafe\u0301.txt')))
    for (const [name, real, text] of [
      ['readme.md', 'README.md', 'old doc\n'],
      ['cafe\u0301.txt', 'caf\u00e9.txt', 'one\n'],
    ] as const) {
      await assert.rejects(m.upload({ name, bytes: 'new\n' }), uploadRefused('exists'), name);
      assert.equal(readFileSync(join(docs, real), 'utf8'), text);
      const done = await m.upload({ name, bytes: 'new\n', version: sha256(text) });
      assert.deepEqual([done.name, done.path], [real, `docs/${real}`], 'the name that is there');
      assert.ok(readdirSync(docs).includes(real));
    }
  // No path and no command is made of a name.
  for (const name of ['-rf', '--help', 'part: two.txt', '$(touch x).txt', '\u{1f469}\u200d\u{1f467}.png'])
    if (process.platform !== 'win32') {
      await m.upload({ name, bytes: name });
      assert.equal(readFileSync(join(docs, name), 'utf8'), name);
    }
});

test('over HTTP: auth, phone, size limit refused before reading it all, and ledger line without content', async (t) => {
  const m = mac(t);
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
  const port = (server.address() as AddressInfo).port;
  const call = async (path: string, bearer: string, value?: unknown, method = 'POST') => {
    const r = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
      method,
      ...(value !== undefined && { body: JSON.stringify(value) }),
      headers: { ...(bearer && { authorization: `Bearer ${bearer}` }), 'content-type': 'application/json' },
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const session = String(
    (await call('session/exchange', '', { code: (await call('session/codes', token, {})).body.code })).body.token,
  );
  const { code } = (await call('device/codes', session, {})).body;
  const phone = String((await call('device/pair', '', { code, name: 'Phone' })).body.token);

  // Auth & method checks.
  const sample = {
    place: FIX,
    path: 'docs',
    name: 'note.txt',
    data: Buffer.from('private-upload-body').toString('base64'),
  };
  assert.equal((await call('files/upload', '', sample)).status, 401);
  assert.equal((await call('files/upload', token, sample)).status, 403);
  assert.equal((await call('files/upload', session, undefined, 'GET')).status, 404);
  installed = false;
  assert.equal((await call('files/upload', session, sample)).status, 403);
  assert.equal((await call('files/upload', phone, sample)).status, 403);
  installed = true;

  // Upload from dashboard, then from paired phone into Desktop.
  const ok = await call('files/upload', session, sample);
  assert.equal(ok.status, 200);
  assert.equal(readFileSync(join(m.fix, 'docs/note.txt'), 'utf8'), 'private-upload-body');

  const phoneOk = await call('files/upload', phone, {
    place: 'desktop',
    path: '',
    name: 'from-phone.txt',
    data: Buffer.from('phone-secret-text').toString('base64'),
  });
  assert.equal(phoneOk.status, 200);
  assert.equal(readFileSync(join(m.home, 'Desktop/from-phone.txt'), 'utf8'), 'phone-secret-text');

  // Existing file returns 409 with version; second request with version replaces it.
  const conflict = await call('files/upload', session, {
    place: FIX,
    path: 'docs',
    name: 'note.txt',
    data: Buffer.from('second-body').toString('base64'),
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'exists');
  assert.equal(conflict.body.version, sha256('private-upload-body'));
  assert.equal('runs' in conflict.body, false);
  chmodSync(m.put('docs/go.sh', 'echo\n'), 0o755);
  const go = { place: FIX, path: 'docs', name: 'go.sh', data: Buffer.from('new').toString('base64') };
  if (process.platform !== 'win32') assert.equal((await call('files/upload', session, go)).body.runs, true);

  const replaced = await call('files/upload', session, {
    place: FIX,
    path: 'docs',
    name: 'note.txt',
    data: Buffer.from('second-body').toString('base64'),
    version: conflict.body.version,
  });
  assert.equal(replaced.status, 200);
  assert.equal(readFileSync(join(m.fix, 'docs/note.txt'), 'utf8'), 'second-body');

  // Size limit: MAX_UPLOAD_BYTES + 1 refused with 413.
  const tooBig = await call('files/upload', session, {
    place: FIX,
    path: 'docs',
    name: 'huge.bin',
    data: Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0x41).toString('base64'),
  });
  assert.deepEqual([tooBig.status, tooBig.body.code], [413, 'too-big']);
  assert.equal(existsSync(join(m.fix, 'docs/huge.bin')), false);

  // Oversized Content-Length is refused BEFORE reading the body.
  const early = await new Promise<{ status: number; body: Record<string, unknown> }>((done, fail) => {
    const req = request(`http://127.0.0.1:${port}/api/files/upload`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${session}`,
        'content-type': 'application/json',
        'content-length': String(MAX_UPLOAD_BODY + 1024),
      },
    });
    req.on('response', (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => {
        req.destroy();
        done({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(parts).toString('utf8')) });
      });
    });
    req.on('error', () => {});
    // Send only a tiny prefix, never the declared huge body: the server must answer 413 without waiting for the rest.
    req.write('{"place":"project:relay/fix"');
    setTimeout(() => fail(new Error('Server waited for the oversized body instead of refusing early.')), 3000).unref();
  });
  assert.deepEqual([early.status, early.body.code], [413, 'too-big']);

  // Exact MAX_UPLOAD_BYTES succeeds.
  const atLimit = await call('files/upload', session, {
    place: FIX,
    path: 'docs',
    name: 'exact.bin',
    data: Buffer.alloc(MAX_UPLOAD_BYTES, 0x42).toString('base64'),
  });
  assert.equal(atLimit.status, 200);
  assert.equal(statSync(join(m.fix, 'docs/exact.bin')).size, MAX_UPLOAD_BYTES);

  // Ledger records place, path and size, never content.
  const sorties = (store.ledger.sorties(20) as { id: string; title: string }[]).filter((s) =>
    s.title.startsWith('Files: '),
  );
  assert.deepEqual(sorties.map((s) => s.title).sort(), ['Files: Desktop', 'Files: relay · fix']);
  const allEvents = sorties.flatMap((s) => store.ledger.events(s.id));
  const saves = allEvents.filter((e) => e.kind === 'file.save').map((e) => e.payload);
  assert.equal(saves.length, 4);
  assert.deepEqual(
    saves.filter((s) => (s as { label: string }).label === 'Desktop'),
    [{ label: 'Desktop', path: 'from-phone.txt', size: 17, device: 'Phone', ok: true }],
  );
  assert.deepEqual(
    saves.filter((s) => (s as { label: string }).label === 'relay · fix'),
    [
      { label: 'relay · fix', path: 'docs/note.txt', size: 19, device: 'dashboard', ok: true },
      { label: 'relay · fix', path: 'docs/note.txt', size: 11, device: 'dashboard', ok: true },
      { label: 'relay · fix', path: 'docs/exact.bin', size: MAX_UPLOAD_BYTES, device: 'dashboard', ok: true },
    ],
  );
  assert.doesNotMatch(JSON.stringify(allEvents), /private-upload-body|phone-secret-text|second-body/);
});
