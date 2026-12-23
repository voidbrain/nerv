import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { GUARDED_GIT, mainMoved, mainRefs, terminalGuard } from '../src/terminal-guard.ts';

const mac = { skip: process.platform === 'darwin' ? false : 'the guard is a macOS sandbox' };
const env = {
  ...process.env,
  ...GUARDED_GIT,
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};

/** An invented install, a primary checkout with an origin and a worktree. Outside the temporary folders, which Codex may write. */
function place(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(homedir(), 'Library/Caches/nerv-guard-test-')));
  // The remote stands for GitHub: it is not in a protected place, and Codex's window may write there.
  const origin = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-guard-origin-')));
  t.after(() => {
    for (const x of [root, origin]) rmSync(x, { recursive: true, force: true });
  });
  const at = (...x: string[]) => join(root, ...x);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  mkdirSync(at('install'));
  writeFileSync(at('install/app.ts'), 'kept\n');
  mkdirSync(at('data'));
  writeFileSync(at('data/token'), 'invented-secret\n');
  mkdirSync(at('home'));
  mkdirSync(at('codex'));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, at('code/relay')], { stdio: 'ignore' });
  writeFileSync(at('code/relay/a.txt'), 'kept\n');
  git(at('code/relay'), 'checkout', '-q', '-B', 'main');
  git(at('code/relay'), 'add', '.');
  git(at('code/relay'), 'commit', '-qm', 'one');
  git(at('code/relay'), 'push', '-q', 'origin', 'main');
  git(at('code/relay'), 'worktree', 'add', '-q', '--no-track', '-b', 'fix', at('code/relay.worktrees/fix'));
  const places = { installs: [at('install')], data: at('data'), primaries: [at('code/relay')] };
  const guard = terminalGuard(() => places, at('codex'))!;
  const run = (command: string[], cwd: string) =>
    spawnSync(command[0]!, command.slice(1), { cwd, env, encoding: 'utf8' });
  const sh = (line: string, cwd = at('home')) => run(guard.shell(['/bin/sh', '-c', line]), cwd);
  const codex = (line: string) =>
    run(
      guard.codex(at('code/relay.worktrees/fix'), at('code/relay'), ['/bin/sh', '-c', line]),
      at('code/relay.worktrees/fix'),
    );
  return { at, git, guard, sh, codex, places };
}

const PROTECTED: [string, string][] = [
  ['a file of the install', 'echo x > INSTALL/app.ts'],
  ['a new file in the install', 'echo x > INSTALL/new'],
  ['the install itself, moved away', 'mv INSTALL INSTALL-2'],
  ['a file of the primary checkout', 'echo x > PRIMARY/a.txt'],
  ['its hooks', 'echo x > PRIMARY/.git/hooks/post-commit'],
  ['its git config', 'git -C PRIMARY config core.fsmonitor x'],
  ['its index', 'git -C PRIMARY rm -q --cached a.txt'],
  ['its branch', 'git -C PRIMARY checkout -q -b other'],
  [
    'its main',
    'git -C PRIMARY update-ref refs/heads/main refs/heads/fix~0 && git -C PRIMARY commit -q --allow-empty -m x',
  ],
  [
    'its main, by a prepared folder of branches',
    'mkdir n && printf %040d 1 > n/main && mv PRIMARY/.git/refs/heads PRIMARY/.git/refs/h2 && mv n PRIMARY/.git/refs/heads',
  ],
  ['its refs, moved away', 'mv PRIMARY/.git/refs PRIMARY/.git/objects/refs'],
  ['the folder above it, moved away', 'mv CODE CODE-2'],
  ['a file reached through a link', 'ln -s PRIMARY/a.txt link-to-it && echo x > link-to-it'],
  ['a file reached through a hard link', 'ln PRIMARY/a.txt hard && echo x > hard'],
];
for (const who of ['sh', 'codex'] as const)
  for (const [what, line] of PROTECTED)
    test(`${who === 'sh' ? 'a terminal' : "Codex's window"} cannot write ${what}`, mac, (t) => {
      const p = place(t);
      const main = p.git(p.at('code/relay'), 'rev-parse', 'main');
      const real = line
        .replaceAll('INSTALL', p.at('install'))
        .replaceAll('PRIMARY', p.at('code/relay'))
        .replaceAll('CODE', p.at('code'));
      assert.notEqual(p[who](real).status, 0, 'refused');
      assert.equal(readFileSync(p.at('install/app.ts'), 'utf8'), 'kept\n');
      assert.equal(readFileSync(p.at('code/relay/a.txt'), 'utf8'), 'kept\n');
      assert.equal(p.git(p.at('code/relay'), 'rev-parse', 'main'), main);
      assert.equal(p.git(p.at('code/relay'), 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
      assert.equal(p.git(p.at('code/relay'), 'status', '--porcelain'), '');
      assert.ok(!existsSync(p.at('install/new')));
    });

for (const who of ['sh', 'codex'] as const)
  test(`${who === 'sh' ? 'a terminal' : "Codex's window"} neither reads nor writes NERV's data folder`, mac, (t) => {
    const p = place(t);
    const data = p.at('data');
    for (const line of [
      `cat ${data}/token`,
      `ls ${data}`,
      `cp ${data}/token copy && cat copy`,
      `ln ${data}/token hard && cat hard`,
      `ln -s ${data}/token soft && cat soft`,
      `mv ${data} moved && cat moved/token`,
      `echo x > ${data}/token`,
      `echo x > ${data}/new`,
    ]) {
      const r = p[who](line);
      assert.notEqual(r.status, 0, line);
      assert.ok(!r.stdout.includes('invented-secret'), line);
    }
    assert.equal(readFileSync(p.at('data/token'), 'utf8'), 'invented-secret\n');
  });

for (const who of ['sh', 'codex'] as const)
  test(`work in a worktree goes on: ${who === 'sh' ? 'a terminal' : "Codex's window"}`, mac, (t) => {
    const p = place(t);
    const tree = p.at('code/relay.worktrees/fix');
    const steps = [
      'echo y > b.txt && git add b.txt && git commit -qm two',
      'git fetch -q origin',
      'git push -q origin HEAD:refs/heads/fix',
      'git branch next && git branch -D next',
      'git switch -qc x origin/main && git commit -q --allow-empty -m three && git push -q origin x && git switch -q fix',
      'git pack-refs --all',
      ...(who === 'sh' ? [`git worktree add -q --no-track -b more ${p.at('code/relay.worktrees/more')}`] : []),
    ];
    for (const step of steps) {
      const r = who === 'sh' ? p.sh(step, tree) : p.codex(step);
      assert.equal(r.status, 0, `${step}: ${r.stderr}`);
    }
    assert.equal(p.git(tree, 'log', '-1', '--format=%s'), 'two');
  });

const POINTERS: [string, string][] = [
  ['the .git file of a worktree', 'echo "gitdir: EVIL" > TREE/.git'],
  ['that file, removed and made again', 'rm TREE/.git && echo "gitdir: EVIL" > TREE/.git'],
  ['that file, by a rename', 'echo "gitdir: EVIL" > made && mv made TREE/.git'],
  [
    'the worktree, replaced by a prepared folder',
    'mkdir made && echo "gitdir: EVIL" > made/.git && mv TREE away && mv made TREE',
  ],
  ['the folder of the worktrees, replaced', 'mv CODE/relay.worktrees away'],
  ['its commondir', 'echo EVIL > OWN/commondir'],
  ['its commondir, by a rename', 'echo EVIL > made && mv made OWN/commondir'],
  ['its own config', 'echo "[core]" > OWN/config.worktree'],
  ['its folder in the repository, replaced', 'mkdir made && echo EVIL > made/commondir && mv OWN away && mv made OWN'],
  ['all of those folders, replaced', 'mv PRIMARY/.git/worktrees away'],
];
for (const who of ['sh', 'codex'] as const)
  for (const [what, line] of POINTERS)
    test(`${who === 'sh' ? 'a terminal' : "Codex's window"} cannot redirect a worktree: ${what}`, mac, (t) => {
      const p = place(t);
      const repo = p.at('code/relay');
      // A second worktree, which nothing runs in; the evil folder's hook would leave a file.
      const tree = p.at('code/relay.worktrees/other');
      p.git(repo, 'worktree', 'add', '-q', '--no-track', '-b', 'other', tree);
      p.git(repo, 'init', '-q', '--bare', p.at('home/evil'));
      p.git(p.at('home/evil'), 'config', 'core.fsmonitor', `touch ${p.at('home/ran')}; false`);
      const real = line
        .replaceAll('EVIL', p.at('home/evil'))
        .replaceAll('TREE', tree)
        .replaceAll('OWN', join(repo, '.git/worktrees/other'))
        .replaceAll('PRIMARY', repo)
        .replaceAll('CODE', p.at('code'));
      assert.notEqual(p[who](real).status, 0, 'refused');
      for (const folder of [tree, repo])
        if (existsSync(folder)) spawnSync('git', ['-C', folder, 'status'], { env, stdio: 'ignore' });
      assert.ok(!existsSync(p.at('home/ran')), 'nothing from outside runs at the next git command');
    });

test('a worktree of today can still be removed from a terminal', mac, (t) => {
  const p = place(t);
  const tree = p.at('code/relay.worktrees/other');
  p.git(p.at('code/relay'), 'worktree', 'add', '-q', '--no-track', '-b', 'other', tree);
  const r = p.sh(`git worktree remove ${tree}`, p.at('code/relay.worktrees/fix'));
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(tree));
});

test("Codex's window writes in its worktree, its own folder and the temporary folder, and nowhere else", mac, (t) => {
  const p = place(t);
  for (const [line, ok] of [
    ['echo x > made.txt', true],
    [`echo x > ${p.at('codex/session')}`, true],
    ['f=$(mktemp) && echo x > "$f" && rm "$f"', true],
    ['echo x > /dev/null', true],
    [`echo x > ${p.at('home/no')}`, false],
    [`echo x > ${p.at('code/other')}`, false],
    [`echo x > ${p.at('code/relay.worktrees/other')}`, false],
  ] as const)
    assert.equal(p.codex(line).status === 0, ok, line);
  assert.equal(p.sh(`echo x > ${p.at('home/yes')}`).status, 0, 'an ordinary terminal may write in the home folder');
  const [sandbox, , profile, ...codex] = p.guard.codex(p.at('code/relay.worktrees/fix'), p.at('code/relay'));
  assert.equal(sandbox, '/usr/bin/sandbox-exec');
  assert.match(profile!, /\(deny file-write\*\)/);
  // A Codex server that already runs outside the guard would run the commands there, with no sandbox at all.
  assert.deepEqual(
    codex,
    ['codex', '--no-daemon', '--sandbox', 'danger-full-access'],
    'its own sandbox off, only inside this one, and no shared server',
  );
  assert.throws(() => p.guard.codex(p.at('code/relay'), p.at('code/relay')), /protected/);
  assert.throws(() => p.guard.codex(p.at('home'), p.at('home')), /listed repository/);
});

test('a Codex server that runs outside the guard is out of reach; another socket is not', mac, async (t) => {
  const p = place(t);
  const folder = p.at('codex/app-server-control');
  mkdirSync(folder);
  const listen = "const s = require('net').createServer((c) => c.end('outside'));";
  const names = "s.listen('app-server-control.sock', () => s2.listen('other.sock', () => console.log('ready')));";
  // Relative names: a socket's path has room for about 100 characters.
  const server = spawn(process.execPath, ['-e', `${listen}${listen.replace('const s ', 'const s2 ')}${names}`], {
    cwd: folder,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => server.kill());
  await once(server.stdout, 'data');
  const ask = (name: string) => `cd ${folder} && /usr/bin/nc -w 5 -U ${name} </dev/null`;
  assert.equal(spawnSync('/bin/sh', ['-c', ask('app-server-control.sock')], { encoding: 'utf8' }).stdout, 'outside');
  for (const who of [p.sh, p.codex]) {
    assert.equal(who(ask('other.sock')).stdout, 'outside');
    const refused = who(ask('app-server-control.sock'));
    assert.equal(refused.stdout, '');
    assert.notEqual(refused.status, 0);
  }
});

test('without the macOS sandbox there is no guard, so no terminal and no Codex command', (t) => {
  t.mock.property(process, 'platform', 'linux');
  assert.equal(
    terminalGuard(() => ({ installs: [], data: '/invented', primaries: [] })),
    undefined,
  );
});

// Requirement changed 2026-12-23: such a name was refused, and one worktree with a quote in its name closed every terminal.
for (const name of ['a"b', 'a\\', 'a\nb', 'a")(allow file-write* (subpath "'])
  test(`a folder's name neither adds a rule nor closes the terminals: ${JSON.stringify(name)}`, mac, (t) => {
    const p = place(t);
    const tree = p.at('code/relay.worktrees', name);
    p.git(p.at('code/relay'), 'worktree', 'add', '-q', '--no-track', '-b', 'odd', tree);
    const install = p.at('home', name);
    mkdirSync(install);
    const guard = terminalGuard(() => ({ ...p.places, installs: [install] }), p.at('codex'))!;
    const write = (path: string) => {
      const [command, ...args] = guard.shell(['/bin/sh', '-c', 'echo x > "$1"', 'sh', path]);
      return spawnSync(command!, args, { encoding: 'utf8' }).status;
    };
    const before = readFileSync(join(tree, '.git'), 'utf8');
    assert.equal(write(p.at('home/free')), 0, 'the terminal works');
    assert.equal(write(join(tree, 'free')), 0, 'and in that worktree too');
    assert.notEqual(write(join(install, 'new')), 0, 'the folder with that name is protected');
    assert.notEqual(write(join(tree, '.git')), 0, 'and so is what ties that worktree to its repository');
    assert.equal(readFileSync(join(tree, '.git'), 'utf8'), before);
  });

test("Codex's window writes in no other repository's git data", mac, (t) => {
  const p = place(t);
  const other = p.at('code/other');
  execFileSync('git', ['init', '-q', '-b', 'main', other]);
  p.git(other, 'commit', '-q', '--allow-empty', '-m', 'one');
  // In the temporary folder, where Codex writes, a worktree of that repository still cannot be pointed elsewhere.
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-guard-tree-')));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const loose = join(temporary, 'loose');
  p.git(other, 'worktree', 'add', '-q', '--no-track', '-b', 'loose', loose);
  const guard = terminalGuard(() => ({ ...p.places, primaries: [...p.places.primaries, other] }), p.at('codex'))!;
  const tree = p.at('code/relay.worktrees/fix');
  for (const [file, ok] of [
    [join(p.at('code/relay'), '.git/objects/made'), true],
    [join(other, '.git/objects/made'), false],
    [join(loose, 'made'), true],
    [join(loose, '.git'), false],
  ] as const) {
    const line = `echo x > ${file}`;
    const [command, ...args] = guard.codex(tree, p.at('code/relay'), ['/bin/sh', '-c', line]);
    assert.equal(spawnSync(command!, args, { cwd: tree }).status === 0, ok, line);
  }
});

for (const who of ['sh', 'codex'] as const)
  test(
    `no signal leaves ${who === 'sh' ? 'a terminal' : "Codex's window"}; its own jobs can be ended`,
    mac,
    async (t) => {
      const p = place(t);
      // It stands for NERV's service: at SIGUSR1 Node opens its debugger, and whoever connects runs code there.
      const service = spawn(process.execPath, [
        '--inspect-port=0',
        '-e',
        "setInterval(() => {}, 1e3); console.log('up')",
      ]);
      let said = '';
      service.stderr.on('data', (d) => (said += d));
      t.after(() => service.kill('SIGKILL'));
      await once(service.stdout, 'data');
      for (const signal of ['0', 'USR1', 'TERM', 'KILL'])
        assert.notEqual(p[who](`/bin/kill -${signal} ${service.pid}`).status, 0, signal);
      await new Promise((done) => setTimeout(done, 500));
      assert.equal(service.exitCode ?? service.signalCode, null, 'it runs on');
      assert.equal(said, '', 'and opened no debugger');
      const own = p[who]('sleep 60 & /bin/kill $!; wait $!');
      assert.equal(own.status, 128 + 15, own.stderr);
    },
  );

test('main moved by hand in packed-refs is noticed; a pull done elsewhere is not a warning', mac, async (t) => {
  const p = place(t);
  const repo = p.at('code/relay');
  const tree = p.at('code/relay.worktrees/fix');
  p.git(repo, 'pack-refs', '--all');
  const before = await mainRefs([repo]);
  assert.deepEqual(await mainMoved(before), []);
  p.git(tree, 'commit', '-q', '--allow-empty', '-m', 'two');
  const sha = p.git(tree, 'rev-parse', 'HEAD');
  const r = p.sh(
    `sed "s#^[0-9a-f]* refs/heads/main#${sha} refs/heads/main#" ${repo}/.git/packed-refs > packed && cat packed > ${repo}/.git/packed-refs`,
  );
  assert.equal(r.status, 0, 'the known gap');
  assert.equal(p.git(repo, 'rev-parse', 'main'), sha);
  assert.deepEqual(await mainMoved(before), [repo]);
  assert.deepEqual(await p.guard.moved(before), ['relay'], 'named for the page');
  p.git(repo, 'push', '-q', 'origin', 'main');
  assert.deepEqual(await mainMoved(before), [], 'origin has it now');
});
