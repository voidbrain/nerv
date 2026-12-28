/** F-174-T04: a file dropped on a terminal pastes its path, and no file name can run anything at the prompt. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { opendir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { dropRoots, findDropped, quotePath, saidSilent, searchDropped } from '../src/terminal-drop.ts';

const ESC = '\x1b';

test('a name with a line break, a control character or the end of a paste is never quoted', () => {
  for (const [what, name] of [
    ['a line feed', 'a\ntouch ran'],
    ['a carriage return, which is Enter', 'a\rtouch ran'],
    ['the end of a paste', `a${ESC}[201~\rtouch ran`],
    ['an escape alone', `a${ESC}`],
    ['the one-byte escape sequence start', 'a\u009b201~'],
    ['Ctrl+C', 'a\x03'],
    ['Ctrl+D', 'a\x04'],
    ['a tab, which completes', 'a\tb'],
    ['delete', 'a\x7f'],
    ['a null', 'a\0b'],
    ['the next-line character', 'a\u0085b'],
    ['a line separator', 'a\u2028b'],
    ['a paragraph separator', 'a\u2029b'],
    ['text that shows in another order than it is', 'a\u202egnp.sh'],
    ['bytes that are no text', 'a\ufffdb'],
    ['half a character', 'a\ud800b'],
    ['the Arabic letter mark', 'a\u061cb'],
    ['a zero-width space', 'a\u200bb'],
    ['a zero-width joiner', 'a\u200db'],
    ['a word joiner', 'a\u2060b'],
    ['a byte order mark', 'a\ufeffb'],
  ] as const)
    for (const shell of ['/bin/zsh', '/bin/bash', '/bin/sh', '/usr/local/bin/fish', '/opt/other'])
      assert.equal(quotePath(`/tmp/${name}`, shell), undefined, `${what}, ${shell}`);
});

test('a shell whose quoting is not known gets only a path that needs no quotes', () => {
  assert.equal(quotePath('/tmp/a b', '/opt/other'), undefined);
  assert.equal(quotePath("/tmp/a'b", '/opt/other'), undefined);
  assert.equal(quotePath('/tmp/plain-1.txt', '/opt/other'), '/tmp/plain-1.txt');
  assert.equal(quotePath('relative', '/bin/zsh'), undefined, 'only a whole path');
});

test('one form for every shell: the owner may have started another one in the terminal', () => {
  const path = "/tmp/a'; touch ran #\\";
  const forms = ['zsh', 'bash', 'sh', 'dash', 'ksh', 'fish', 'tcsh'].map((name) => quotePath(path, `/bin/${name}`));
  assert.deepEqual([...new Set(forms)], [`'/tmp/a'\\''; touch ran #'\\\\''`]);
});

const NASTY = [
  "a'; touch ran #",
  "a\\'; touch ran #",
  "a\\\\'; touch ran; '",
  "it's.txt",
  "''",
  "'; touch ran; '",
  '$(touch ran)',
  '`touch ran`',
  '$HOME',
  'a; touch ran',
  'a && touch ran #',
  'a | b > ran',
  'two  spaces ',
  '*?[a]{b,c}~',
  'back\\slash\\',
  "back\\' quote",
  '"double"',
  '!! !1 !touch',
  "it's !! too",
  '-rf',
  'caffè 🧱 日本',
];

const tried: string[] = [];
const missing: string[] = [];
for (const [name, args] of [
  ['zsh', ['-f']],
  ['bash', ['--norc', '--noprofile']],
  ['sh', []],
  ['dash', []],
  ['fish', ['--no-config']],
  ['tcsh', ['-f']],
  ['ksh', []],
] as const) {
  const shell = [`/bin/${name}`, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`].find(
    existsSync,
  );
  if (!shell) {
    missing.push(name);
    continue;
  }
  tried.push(name);
  const program: string = shell;
  test(`${name} reads each quoted path back as it is, and runs nothing`, (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'nerv-drop-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const env = { PATH: '/usr/bin:/bin', HOME: cwd, TERM: 'dumb' };
    for (const nasty of NASTY) {
      const path = `/tmp/${nasty}`;
      const quoted = quotePath(path, program);
      assert.ok(quoted, nasty);
      const r = spawnSync(program, [...args, '-c', `printf '<%s>' ${quoted}`], { cwd, env, encoding: 'utf8' });
      assert.equal(r.stdout, `<${path}>`, nasty);
    }
    // At a prompt a shell also expands "!" from its history; -c does not. What letters beyond ASCII do there is the next test.
    if (name === 'bash' || name === 'zsh') {
      const ascii = NASTY.filter((n) => /^[ -~]+$/.test(n));
      const lines = ascii.map((n) => `printf '<%s>\\n' ${quotePath(`/tmp/${n}`, program)}\n`).join('');
      const r = spawnSync(program, [...args, '-i'], {
        cwd,
        env,
        encoding: 'utf8',
        input: `echo first\n${lines}exit\n`,
      });
      for (const n of ascii)
        assert.ok(r.stdout.includes(`</tmp/${n}>\n`), `${n} at the prompt: ${r.stderr.slice(-300)}`);
    }
    assert.equal(existsSync(join(cwd, 'ran')), false, 'nothing ran');
  });
}

test('the quoting was tried in every shell this system brings', (t) => {
  t.diagnostic(`tried: ${tried.join(', ')}; not on this machine: ${missing.join(', ') || 'none'}`);
  const own = { darwin: ['zsh', 'bash', 'sh', 'dash', 'tcsh', 'ksh'], linux: ['bash', 'sh'] }[
    process.platform as string
  ];
  for (const name of own ?? []) assert.ok(tried.includes(name), name);
});

function mac(t: TestContext) {
  // As the search names it: on Windows only the native form turns a short name (RUNNER~1) into the long one.
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'nerv-drop-home-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const when = new Date('2026-12-01T10:00:00.250Z');
  const put = (path: string, text = 'invented') => {
    const at = join(home, path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
    utimesSync(at, when, when);
    return at;
  };
  const dropped = (name: string, text = 'invented') => ({
    name,
    size: Buffer.byteLength(text),
    modified: when.getTime(),
  });
  const folders = [
    { id: 'home', label: '~', path: home },
    {
      id: 'relay/fix',
      label: 'relay · fix',
      path: join(home, 'code/relay.worktrees/fix'),
      repo: join(home, 'code/relay'),
    },
    { id: 'install/.nerv-app', label: '.nerv-app', path: join(home, '.nerv-app'), readOnly: true as const },
    { id: 'relay', label: 'relay', path: join(home, 'code/relay'), readOnly: true as const },
  ];
  return { home, put, dropped, folders };
}

test('a dropped file is found by name, size and date where NERV may look, and nowhere else', async (t) => {
  const m = mac(t);
  const roots = dropRoots(m.folders, m.folders[1]!);
  const seen = {
    'Desktop/a.txt': 1,
    'Downloads/deep/er/b.txt': 1,
    'code/relay/src/c.txt': 1,
    'code/relay.worktrees/fix/d.txt': 1,
    'Documents/deep/e.txt': 1,
    'Pictures/e2.txt': 0,
    'Documents/.hidden/e3.txt': 0,
    'f.txt': 0,
    'Library/g.txt': 0,
    'code/other/h.txt': 0,
    '.ssh/i.txt': 0,
    '.nerv-app/j.txt': 0,
    'Desktop/.hidden/k.txt': 0,
    'Downloads/.env': 0,
    'code/relay/.git/l.txt': 0,
    'code/relay/node_modules/m.txt': 0,
  };
  for (const [path, times] of Object.entries(seen)) {
    const at = m.put(path);
    const r = await findDropped(m.dropped(path.split('/').at(-1)!), roots);
    assert.deepEqual(r.paths, times ? [at] : [], path);
    assert.equal(r.partial, false);
  }
  const { size, mtimeMs } = statSync(join(m.home, 'Desktop/a.txt'));
  assert.deepEqual(
    (await findDropped({ name: 'a.txt', size: size + 1, modified: mtimeMs }, roots)).paths,
    [],
    'another size',
  );
  assert.deepEqual(
    (await findDropped({ name: 'a.txt', size, modified: mtimeMs + 1000 }, roots)).paths,
    [],
    'another date',
  );
});

test('B-642: a date in whole seconds, as Safari gives it, still finds the file', async (t) => {
  const m = mac(t);
  const at = m.put('Downloads/part.3mf');
  const roots = dropRoots(m.folders, m.folders[0]!);
  const second = Date.parse('2026-12-01T10:00:00.000Z');
  const paths = async (modified: number) => (await findDropped({ ...m.dropped('part.3mf'), modified }, roots)).paths;
  assert.deepEqual(await paths(second), [at]);
  assert.deepEqual(await paths(second + 1000), [], 'the next second is another file');
  assert.deepEqual(await paths(second + 100), [], 'a date with milliseconds still has to match them');
});

test('B-642: only a silent folder that macOS protects may be waiting for its question', () => {
  assert.equal(saidSilent(['~/code/relay', '~/Downloads'], 'darwin').asks, true);
  assert.equal(saidSilent(['~/code/relay'], 'darwin').asks, undefined);
  assert.equal(saidSilent(['~/Downloads'], 'linux').asks, undefined);
});

test('files found side by side come in the order of the folders, whichever answers first', async (t) => {
  const m = mac(t);
  const roots = dropRoots(m.folders, m.folders[1]!);
  const at = [m.put('code/relay.worktrees/fix/a.txt'), m.put('Desktop/a.txt'), m.put('Downloads/old/a.txt')];
  for (const slow of ['Desktop', 'code/relay.worktrees/fix']) {
    const open = async (path: string) => {
      if (path === join(m.home, slow)) await new Promise((done) => setTimeout(done, 100));
      return opendir(path);
    };
    assert.deepEqual((await findDropped(m.dropped('a.txt'), roots, { open })).paths, at, `${slow} answers last`);
  }
});

test('Documents, which can be large, is searched last, after the repositories', async (t) => {
  const m = mac(t);
  const at = [m.put('Desktop/a.txt'), m.put('code/relay/a.txt')];
  // In a folder of its own, which comes after these: a folder's files are read in no fixed order.
  for (let i = 0; i < 20; i++) m.put(`Documents/${i}.txt`);
  m.put('Documents/old/a.txt');
  const r = await findDropped(m.dropped('a.txt'), dropRoots(m.folders, m.folders[1]!), { entries: 10 });
  assert.deepEqual([r.paths, r.partial], [at, true]);
});

test('a terminal in the home folder looks at the files in it, not through all its folders', async (t) => {
  const m = mac(t);
  const roots = dropRoots(m.folders, m.folders[0]!);
  const at = m.put('f.txt');
  m.put('Pictures/f.txt');
  assert.deepEqual((await findDropped(m.dropped('f.txt'), roots)).paths, [at]);
});

test("a terminal in NERV's own hidden folder adds nothing to the search", async (t) => {
  const m = mac(t);
  m.put('.nerv-app/j.txt');
  assert.deepEqual((await findDropped(m.dropped('j.txt'), dropRoots(m.folders, m.folders[2]!))).paths, []);
});

test('no link leads the search out of its folders, and one file is named once', async (t) => {
  const m = mac(t);
  m.put('.ssh/key.txt');
  const at = m.put('Desktop/one.txt');
  symlinkSync(join(m.home, '.ssh'), join(m.home, 'Desktop/link'));
  symlinkSync(join(m.home, '.ssh/key.txt'), join(m.home, 'Desktop/key.txt'));
  symlinkSync(join(m.home, 'Desktop'), join(m.home, 'Downloads'));
  const roots = dropRoots(m.folders, m.folders[0]!);
  assert.deepEqual((await findDropped(m.dropped('key.txt'), roots)).paths, []);
  assert.deepEqual((await findDropped(m.dropped('one.txt'), roots)).paths, [at]);
  symlinkSync(join(m.home, '.ssh'), join(m.home, 'code'));
  assert.deepEqual(
    (await findDropped(m.dropped('key.txt'), roots)).paths,
    [],
    'a root that is a link to a hidden folder',
  );
});

test('an accent matches whichever way the disk writes it; the path is as on the disk', async (t) => {
  const m = mac(t);
  const at = m.put('Desktop/caffe\u0300.txt');
  assert.deepEqual((await findDropped(m.dropped('caff\u00e8.txt'), dropRoots(m.folders, m.folders[0]!))).paths, [at]);
});

test('a search that is cut short says so', async (t) => {
  const m = mac(t);
  for (let i = 0; i < 20; i++) m.put(`Desktop/${i}/x.txt`);
  const r = await findDropped(m.dropped('x.txt'), dropRoots(m.folders, m.folders[0]!), { entries: 10 });
  assert.equal(r.partial, true);
  const many = await findDropped(m.dropped('x.txt'), dropRoots(m.folders, m.folders[0]!));
  assert.equal(many.partial, true, 'more matches than a person can pick from');
  assert.equal(many.paths.length, 8);
});

test(
  'a folder NERV may not read is named, not taken for empty',
  { skip: process.getuid?.() === 0 || process.platform === 'win32' },
  async (t) => {
    const m = mac(t);
    const at = m.put('Downloads/a.txt');
    m.put('Desktop/b.txt');
    chmodSync(join(m.home, 'Desktop'), 0);
    const roots = dropRoots(m.folders, m.folders[0]!);
    const missing = await findDropped(m.dropped('b.txt'), roots);
    assert.deepEqual(missing, { paths: [], partial: false, unread: [join(m.home, 'Desktop')], silent: [] });
    const found = await findDropped(m.dropped('a.txt'), roots);
    assert.deepEqual([found.paths, found.unread], [[at], [join(m.home, 'Desktop')]], 'the other folders are searched');
    chmodSync(join(m.home, 'Desktop'), 0o700);
    const gone = await findDropped(m.dropped('a.txt'), [{ path: join(m.home, 'not-there') }]);
    assert.deepEqual(gone.unread, [], 'a folder that is not there is no refusal');
  },
);

// What holds a thread here is a pipe, which Windows has none of.
const noTerminal = {
  skip: process.platform === 'win32' && 'NERV opens no terminal on Windows (F-174-T29: no guard there)',
};
/** Folders with a dead disk under them, beside a healthy Desktop and Downloads. */
function dead(m: ReturnType<typeof mac>, count: number, kind: 'no-path' | 'no-list') {
  const repos = Array.from({ length: count }, (_, n) => {
    const path = join(m.home, `code/dead${n}`);
    mkdirSync(path, { recursive: true });
    execFileSync('mkfifo', [`${path}.${kind}`]);
    return { id: `dead${n}`, label: `dead${n}`, path, readOnly: true as const };
  });
  return {
    paths: repos.map((r) => r.path),
    folders: [m.folders[0]!, ...repos, ...m.folders.slice(1)],
    revive: () => repos.forEach((r) => rmSync(`${r.path}.${kind}`)),
  };
}
const preload = {
  againMs: 50,
  execArgv: ['--import', new URL('./fixtures/silent-folders.mjs', import.meta.url).href],
};
const later = () => new Promise((done) => setTimeout(done, 500));

for (const kind of ['no-path', 'no-list'] as const)
  for (const count of [2, 3, 5])
    test(`${count} folders that never answer (${kind}) hide no file elsewhere, at each drop`, noTerminal, async (t) => {
      const m = mac(t);
      const d = dead(m, count, kind);
      const there = [m.put('Desktop/a.txt'), m.put('Downloads/deep/a.txt'), m.put('code/relay/a.txt')];
      // The terminal itself may stand in a dead one.
      const roots = dropRoots(d.folders, d.folders[1]!);
      for (const drop of ['first', 'second', 'third']) {
        // The second follows at once, as with several files; the third asks the folders again.
        if (drop === 'third') await later();
        const started = Date.now();
        const r = await searchDropped(m.dropped('a.txt'), roots, m.home, preload);
        assert.deepEqual(r.paths.sort(), there.toSorted(), drop);
        assert.deepEqual([r.silent.sort(), r.unread, r.partial], [d.paths, [], false], drop);
        assert.ok(Date.now() - started < 5000, `${drop}: ${Date.now() - started} ms`);
      }
      d.revive();
      await later();
      const again = m.put('code/dead1/a.txt');
      const r = await searchDropped(m.dropped('a.txt'), roots, m.home, preload);
      assert.deepEqual([r.paths.sort(), r.silent], [[...there, again].sort(), []], 'they answer again');
    });

test('drops at the same moment all get their answer', noTerminal, async (t) => {
  const m = mac(t);
  const d = dead(m, 2, 'no-list');
  const at = m.put('Desktop/a.txt');
  const roots = dropRoots(d.folders, m.folders[0]!);
  const all = await Promise.all([1, 2, 3].map(() => searchDropped(m.dropped('a.txt'), roots, m.home, preload)));
  for (const r of all) assert.deepEqual([r.paths, r.silent.sort()], [[at], d.paths]);
});

test('a folder still held by an earlier search is named and not asked', async (t) => {
  const m = mac(t);
  const at = m.put('Downloads/a.txt');
  m.put('Desktop/a.txt');
  const desktop = join(m.home, 'Desktop');
  const r = await findDropped(m.dropped('a.txt'), dropRoots(m.folders, m.folders[0]!), { skip: [desktop] });
  assert.deepEqual([r.paths, r.silent, r.unread], [[at], [desktop], []]);
});

test('a search ends in its time, whatever the folders do', async (t) => {
  const m = mac(t);
  const at = m.put('Desktop/a.txt');
  for (let i = 0; i < 5; i++) m.put(`Downloads/slow${i}/x.txt`);
  const open = async (path: string) => {
    if (path.includes('slow')) await new Promise((done) => setTimeout(done, 400));
    return opendir(path);
  };
  const r = await findDropped(m.dropped('a.txt'), dropRoots(m.folders, m.folders[0]!), { ms: 1000, open });
  assert.deepEqual([r.paths, r.partial, r.silent], [[at], true, []]);
});
