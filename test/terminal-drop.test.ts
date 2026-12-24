/** F-174-T04: a file dropped on a terminal pastes its path, and no file name can run anything at the prompt. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
import { startTerminalHost } from '../src/terminal-host.ts';
import { PasteMode } from '../src/terminal-paste.ts';
import { dropRoots, findDropped, quotePath } from '../src/terminal-drop.ts';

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
  test(
    `${name} reads each quoted path back as it is, and runs nothing`,
    { skip: !shell && 'not on this machine' },
    (t) => {
      const cwd = mkdtempSync(join(tmpdir(), 'nerv-drop-'));
      t.after(() => rmSync(cwd, { recursive: true, force: true }));
      const env = { PATH: '/usr/bin:/bin', HOME: cwd, TERM: 'dumb' };
      for (const nasty of NASTY) {
        const path = `/tmp/${nasty}`;
        const quoted = quotePath(path, shell!);
        assert.ok(quoted, nasty);
        const r = spawnSync(shell!, [...args, '-c', `printf '<%s>' ${quoted}`], { cwd, env, encoding: 'utf8' });
        assert.equal(r.stdout, `<${path}>`, nasty);
      }
      // At a prompt a shell also expands "!" from its history; -c does not. What letters beyond ASCII do there is the next test.
      if (name === 'bash' || name === 'zsh') {
        const ascii = NASTY.filter((n) => /^[ -~]+$/.test(n));
        const lines = ascii.map((n) => `printf '<%s>\\n' ${quotePath(`/tmp/${n}`, shell!)}\n`).join('');
        const r = spawnSync(shell!, [...args, '-i'], {
          cwd,
          env,
          encoding: 'utf8',
          input: `echo first\n${lines}exit\n`,
        });
        for (const n of ascii)
          assert.ok(r.stdout.includes(`</tmp/${n}>\n`), `${n} at the prompt: ${r.stderr.slice(-300)}`);
      }
      assert.equal(existsSync(join(cwd, 'ran')), false, 'nothing ran');
    },
  );
}

test(
  'in a real zsh, with no language set, a dropped path stands at the prompt and nothing in it runs',
  {
    skip: process.platform !== 'darwin' && 'node-pty ships no Linux program',
  },
  async (t) => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-drop-zsh-')));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const mode = new PasteMode();
    let out = '';
    const host = startTerminalHost((e) => {
      if (e.type !== 'data') return;
      out += e.data.toString();
      mode.see(e.data);
      host.send({ type: 'taken', id: 'a', bytes: e.data.length });
    });
    t.after(() => host.stop());
    const until = async (ok: () => boolean, what: string) => {
      const end = Date.now() + 15_000;
      while (!ok()) {
        if (Date.now() > end) throw new Error(`Timed out: ${what}: ${JSON.stringify(out.slice(-300))}`);
        await new Promise((done) => setTimeout(done, 20));
      }
    };
    const env = { PATH: '/usr/bin:/bin', HOME: cwd, TERM: 'xterm-256color' };
    host.send({ type: 'open', id: 'a', cwd, command: ['/bin/zsh', '-f'], env, cols: 200, rows: 40 });
    const type = (text: string) => host.send({ type: 'input', id: 'a', data: Buffer.from(text) });
    // The second byte of this letter is a key of its own to bash 3.2: "expand this line", which runs what stands in it.
    for (const name of ['$(touch ran)\u00c5\u00c5x', "it's `touch ran` caff\u00e8 !!"]) {
      await until(() => mode.asked, 'the prompt');
      const path = `/tmp/${name}`;
      type("printf '<%s>' ");
      type(mode.path(`${quotePath(path, '/bin/zsh')} `)!);
      await until(() => out.includes('touch ran'), 'the path at the prompt');
      await new Promise((done) => setTimeout(done, 300));
      assert.equal(existsSync(join(cwd, 'ran')), false, 'nothing ran at the drop');
      out = '';
      type('\r');
      await until(() => out.includes(`<${path}>`), 'zsh reads the path as it is');
      assert.equal(existsSync(join(cwd, 'ran')), false, 'nothing ran at Enter');
      out = '';
    }
  },
);

function mac(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-drop-home-')));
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
    'Documents/e.txt': 0,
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

test('a terminal in the home folder looks at the files in it, not through all its folders', async (t) => {
  const m = mac(t);
  const roots = dropRoots(m.folders, m.folders[0]!);
  const at = m.put('f.txt');
  m.put('Documents/f.txt');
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
    assert.deepEqual(missing, { paths: [], partial: false, unread: [join(m.home, 'Desktop')] });
    const found = await findDropped(m.dropped('a.txt'), roots);
    assert.deepEqual([found.paths, found.unread], [[at], [join(m.home, 'Desktop')]], 'the other folders are searched');
    chmodSync(join(m.home, 'Desktop'), 0o700);
    const gone = await findDropped(m.dropped('a.txt'), [{ path: join(m.home, 'not-there') }]);
    assert.deepEqual(gone.unread, [], 'a folder that is not there is no refusal');
  },
);

test('a folder that never answers does not hold the search', async (t) => {
  const m = mac(t);
  const at = m.put('Downloads/a.txt');
  m.put('Desktop/a.txt');
  const desktop = join(m.home, 'Desktop');
  const started = Date.now();
  let asked = 0;
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  const search = () =>
    findDropped(m.dropped('a.txt'), dropRoots(m.folders, m.folders[0]!), {
      folderMs: 100,
      open: async (path) => {
        if (path === desktop && ++asked) await held;
        return opendir(path);
      },
    });
  for (let i = 0; i < 3; i++) {
    const r = await search();
    assert.deepEqual([r.paths, r.unread], [[at], [desktop]]);
  }
  assert.equal(asked, 1, 'while it is held no other read of it starts');
  assert.ok(Date.now() - started < 2000);
  answer();
  await new Promise((done) => setTimeout(done, 100));
  const r = await search();
  assert.deepEqual([r.paths.length, r.unread], [2, []], 'once it answers it is searched again');
});
