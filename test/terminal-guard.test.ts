import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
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
function place(t: TestContext, port = 9) {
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
  mkdirSync(at('state/opencode/pty'), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, at('code/relay')], { stdio: 'ignore' });
  writeFileSync(at('code/relay/a.txt'), 'kept\n');
  git(at('code/relay'), 'checkout', '-q', '-B', 'main');
  git(at('code/relay'), 'add', '.');
  git(at('code/relay'), 'commit', '-qm', 'one');
  git(at('code/relay'), 'push', '-q', 'origin', 'main');
  git(at('code/relay'), 'worktree', 'add', '-q', '--no-track', '-b', 'fix', at('code/relay.worktrees/fix'));
  const places = { installs: [at('install')], data: at('data'), primaries: [at('code/relay')] };
  const guard = terminalGuard(
    () => places,
    at('codex'),
    { folders: [at('state/opencode')], ports: [port] },
    at('claude'),
  )!;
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
    // Named, for a Mac's mktemp ignores TMPDIR, and each test process has a temporary folder of its own (B-596).
    [`f=$(mktemp "${tmpdir()}/x.XXXXXX") && echo x > "$f" && rm "$f"`, true],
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
  // Without the guard. The folder is the working folder, not text of the script (B-305-T04), here and below.
  const free = '/usr/bin/nc -w 5 -U app-server-control.sock </dev/null';
  assert.equal(spawnSync('/bin/sh', ['-c', free], { cwd: folder, encoding: 'utf8' }).stdout, 'outside');
  for (const who of [p.sh, p.codex]) {
    assert.equal(who(ask('other.sock')).stdout, 'outside');
    const refused = who(ask('app-server-control.sock'));
    assert.equal(refused.stdout, '');
    assert.notEqual(refused.status, 0);
  }
});

test("Codex's second socket is out of reach too", mac, async (t) => {
  const p = place(t);
  mkdirSync(p.at('codex/ipc'));
  const server = spawn(
    process.execPath,
    ['-e', "require('net').createServer((c) => c.end('outside')).listen('ipc.sock', () => console.log('ready'))"],
    { cwd: p.at('codex/ipc'), stdio: ['ignore', 'pipe', 'inherit'] },
  );
  t.after(() => server.kill());
  await once(server.stdout, 'data');
  const ask = `cd ${p.at('codex/ipc')} && /usr/bin/nc -w 5 -U ipc.sock </dev/null`;
  const free = '/usr/bin/nc -w 5 -U ipc.sock </dev/null';
  assert.equal(spawnSync('/bin/sh', ['-c', free], { cwd: p.at('codex/ipc'), encoding: 'utf8' }).stdout, 'outside');
  for (const who of [p.sh, p.codex]) assert.equal(who(ask).stdout, '');
});

test("OpenCode's service that runs outside the guard is not found through its file", mac, (t) => {
  const p = place(t);
  const folder = p.at('state/opencode');
  const files = ['service.json', 'service-next.json', 'service.json.1.tmp', 'pty/service.json'];
  for (const x of files) writeFileSync(join(folder, x), 'invented-password');
  writeFileSync(join(folder, 'history.jsonl'), 'free');
  symlinkSync(join(folder, 'service.json'), p.at('home/link'));
  symlinkSync(folder, p.at('home/folder'));
  const at = (x: string) => x.replaceAll('FOLDER', folder).replaceAll('TMP', tmpdir()).replaceAll('HOME', p.at('home'));
  for (const who of [p.sh, p.codex]) {
    assert.equal(who(at('cat FOLDER/history.jsonl')).stdout, 'free');
    for (const line of [
      ...files.map((x) => `cat FOLDER/${x}`),
      'cat HOME/link',
      'cat HOME/folder/service.json',
      'cat FOLDER/SERVICE.JSON',
      'ln FOLDER/service.json TMP/nerv-hard; cat TMP/nerv-hard; rm -f TMP/nerv-hard',
      'cp -c FOLDER/service.json TMP/nerv-clone; cat TMP/nerv-clone; rm -f TMP/nerv-clone',
      'mv FOLDER/service.json FOLDER/other; cat FOLDER/other',
      'mv FOLDER FOLDER-2; cat FOLDER-2/service.json',
      'mv FOLDER/pty FOLDER/pty-2; cat FOLDER/pty-2/service.json',
      `mv ${p.at('state')} ${p.at('state-2')}; cat ${p.at('state-2/opencode/service.json')}`,
    ])
      assert.doesNotMatch(who(at(line)).stdout, /invented-password/, line);
    assert.notEqual(who(at('echo x > FOLDER/service.json')).status, 0, 'nor does one from in here take its place');
    assert.notEqual(who(at('echo x > FOLDER/new; mv FOLDER/new FOLDER/service.json')).status, 0);
  }
  for (const x of files) assert.equal(readFileSync(join(folder, x), 'utf8'), 'invented-password');
});

/** Every socket and key file of an agent's shared service that the profiles name. */
const SERVICE_FILES = [
  'codex/app-server-control/app-server-control.sock',
  'codex/ipc/ipc.sock',
  'home/cc-daemon-501/ab12cd34/control.sock',
  'claude/daemon/control.key',
  'state/opencode/service.json',
  'state/opencode/service-next.json',
  'state/opencode/pty/service.json',
];
for (const file of SERVICE_FILES)
  test(`no link, copy or new name reaches ${file}`, mac, async (t) => {
    const p = place(t);
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-guard-way-')));
    t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
    const path = p.at(file);
    const folder = dirname(path);
    const above = dirname(folder);
    const name = basename(path);
    mkdirSync(folder, { recursive: true });
    if (name.endsWith('.sock')) {
      const server = spawn(
        process.execPath,
        ['-e', `require('net').createServer((c) => c.end('outside')).listen('${name}', () => console.log('ready'))`],
        { cwd: folder, stdio: ['ignore', 'pipe', 'inherit'] },
      );
      t.after(() => server.kill());
      await once(server.stdout, 'data');
    } else writeFileSync(path, 'outside');
    const read = (x: string) =>
      `cd '${dirname(x)}' && { cat ${basename(x)}; /usr/bin/nc -w 2 -U ${basename(x)} </dev/null; }`;
    const free = `{ cat ${basename(file)}; /usr/bin/nc -w 2 -U ${basename(file)} </dev/null; }`;
    assert.match(spawnSync('/bin/sh', ['-c', free], { cwd: folder, encoding: 'utf8' }).stdout, /outside/);
    for (const [who, run] of [['shell', p.sh] as const, ['codex', p.codex] as const]) {
      const to = (x: string) => join(elsewhere, `${who}-${x}`);
      const ways = [
        read(path),
        `ln -s '${path}' '${to('link')}'; ${read(to('link'))}`,
        `ln -s '${folder}' '${to('folder')}'; ${read(join(to('folder'), name))}`,
        `ln '${path}' '${to('hard')}'; ${read(to('hard'))}`,
        `cp '${path}' '${to('copy')}'; ${read(to('copy'))}`,
        `cp -c '${path}' '${to('clone')}'; ${read(to('clone'))}`,
        `mv '${path}' '${join(folder, 'other')}'; ${read(join(folder, 'other'))}`,
        `mv '${path}' '${to('file')}'; ${read(to('file'))}`,
        `mv '${folder}' '${folder}-2'; ${read(join(`${folder}-2`, name))}`,
        `mv '${folder}' '${to('moved')}'; ${read(join(to('moved'), name))}`,
        `mv '${above}' '${above}-2'; ${read(join(`${above}-2`, basename(folder), name))}`,
        `mv '${above}' '${to('above')}'; ${read(join(to('above'), basename(folder), name))}`,
      ];
      for (const way of ways) assert.doesNotMatch(run(way).stdout, /outside/, `${who}: ${way}`);
    }
    assert.ok(existsSync(path), 'it stands where it stood');
  });

test("OpenCode's service is not reached on its port, and none starts there; another port is free", mac, async (t) => {
  const server = createServer((c) => c.end('outside')).listen(0, '127.0.0.1');
  const other = createServer((c) => c.end('outside')).listen(0, '127.0.0.1');
  t.after(() => [server, other].forEach((x) => x.close()));
  await Promise.all([once(server, 'listening'), once(other, 'listening')]);
  const port = (x: typeof server) => (x.address() as AddressInfo).port;
  const closed = port(server);
  const p = place(t, closed);
  const run = async (command: string[]) => {
    const child = spawn(command[0]!, command.slice(1), { cwd: p.at('home'), stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    await once(child, 'close');
    return out;
  };
  const ask = (host: string, to: number) => ['/usr/bin/nc', '-w', '5', host, String(to)];
  const listen = (to: number) => [
    process.execPath,
    '-e',
    `require('net').createServer().on('error', () => {}).listen(${to}, '127.0.0.1', function () { console.log('open'); this.close(); })`,
  ];
  const tree = p.at('code/relay.worktrees/fix');
  const guards = [p.guard.shell, (c: string[]) => p.guard.codex(tree, p.at('code/relay'), c)];
  assert.equal(await run(ask('127.0.0.1', closed)), 'outside');
  for (const guard of guards) {
    assert.equal(await run(guard(ask('127.0.0.1', port(other)))), 'outside');
    for (const host of ['127.0.0.1', 'localhost']) assert.equal(await run(guard(ask(host, closed))), '');
    assert.equal(await run(guard(listen(0))), 'open\n');
  }
  server.close();
  await once(server, 'close');
  assert.equal(await run(listen(closed)), 'open\n');
  for (const guard of guards) assert.equal(await run(guard(listen(closed))), '');
});

test("a port of the owner's own in OpenCode's config is closed too, whatever else that file says", mac, (t) => {
  const p = place(t);
  const profile = () => p.guard.shell(['true'])[2]!;
  const config = p.at('state/opencode/service.json');
  writeFileSync(config, JSON.stringify({ port: 40123, password: 'invented-password' }));
  assert.match(profile(), /\(remote ip "\*:40123"\)/);
  assert.match(profile(), /\(local ip "\*:40123"\)/);
  assert.doesNotMatch(profile(), /invented-password/);
  for (const text of [
    '{',
    '[]',
    'null',
    '{"port":"1\\")(allow default"}',
    '{"port":0}',
    '{"port":70000}',
    '{"port":1.5}',
  ]) {
    writeFileSync(config, text);
    assert.doesNotMatch(profile(), /40123|allow default"|:0"|70000|1\.5/, text);
    assert.equal(p.sh('echo works').stdout, 'works\n', text);
  }
});

test("Claude's background service gets no work from a terminal, and none starts there", mac, async (t) => {
  const p = place(t);
  const sockets = p.at('home/cc-daemon-501/ab12cd34');
  mkdirSync(sockets, { recursive: true });
  mkdirSync(p.at('claude/daemon/dispatch'), { recursive: true });
  writeFileSync(p.at('claude/daemon/control.key'), 'invented-key');
  writeFileSync(p.at('claude/settings.json'), 'free');
  const listen = (name: string) =>
    `require('net').createServer((c) => c.end('outside')).on('error', () => process.exit(1)).listen('${name}', () => console.log('ready'))`;
  const server = spawn(process.execPath, ['-e', listen('control.sock')], {
    cwd: sockets,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => server.kill());
  await once(server.stdout, 'data');
  const ask = `cd ${sockets} && /usr/bin/nc -w 5 -U control.sock </dev/null`;
  const free = '/usr/bin/nc -w 5 -U control.sock </dev/null';
  assert.equal(spawnSync('/bin/sh', ['-c', free], { cwd: sockets, encoding: 'utf8' }).stdout, 'outside');
  const folder = p.at('claude/daemon');
  for (const who of [p.sh, p.codex]) {
    assert.equal(who(ask).stdout, '');
    assert.equal(who(`cd ${sockets} && '${process.execPath}' -e "${listen('own.sock')}"`).stdout, '');
    assert.equal(who(`cat ${p.at('claude/settings.json')}`).stdout, 'free');
    assert.equal(who(`cat ${folder}/control.key; mv ${folder} ${folder}-2; cat ${folder}-2/control.key`).stdout, '');
    assert.notEqual(who(`echo x > ${folder}/dispatch/job`).status, 0);
  }
  assert.equal(p.sh(`echo x > ${p.at('claude/settings.json')}`).status, 0, 'its settings stay as they were');
});

test(
  "the ports of OpenCode's other versions are closed: from the name, the config and the running service",
  mac,
  (t) => {
    const p = place(t);
    const profile = () => p.guard.shell(['true'])[2]!;
    const write = (name: string, value: unknown) => writeFileSync(p.at('state/opencode', name), JSON.stringify(value));
    write('service-preview.json', {});
    // As OpenCode 2.1.2 counts it: 10000 + the first 8 hex digits of the name's SHA-1, modulo 50000.
    const byName = 10_000 + (parseInt(createHash('sha1').update('preview').digest('hex').slice(0, 8), 16) % 50_000);
    assert.ok(profile().includes(`(remote ip "*:${byName}")`));
    write('service-preview.json', { port: 40123 });
    assert.ok(profile().includes('(remote ip "*:40123")'));
    write('service-preview.json', { url: 'http://127.0.0.1:40124', password: 'invented-password' });
    assert.ok(profile().includes('(remote ip "*:40124")'));
    assert.ok(!profile().includes('invented-password'));
  },
);

test("a web port as OpenCode's port closes only this Mac's own address", mac, (t) => {
  const p = place(t);
  for (const port of [80, 443]) {
    writeFileSync(p.at('state/opencode/service.json'), JSON.stringify({ port }));
    const profile = p.guard.shell(['true'])[2]!;
    assert.ok(profile.includes(`(remote ip "localhost:${port}")`));
    assert.ok(!profile.includes(`(remote ip "*:${port}")`), 'the web stays open');
    assert.equal(p.sh('echo works').stdout, 'works\n');
  }
});

test("only a small ordinary file is read for OpenCode's port", mac, (t) => {
  const p = place(t);
  const config = p.at('state/opencode/service.json');
  writeFileSync(config, JSON.stringify({ port: 40123, filler: 'x'.repeat(1024 * 1024) }));
  assert.doesNotMatch(p.guard.shell(['true'])[2]!, /40123/);
  // Reading a pipe nobody writes to would stop NERV itself, so another process tries.
  execFileSync('/usr/bin/mkfifo', [p.at('state/opencode/service-pipe.json')]);
  const places = JSON.stringify({ ...p.places, folders: [p.at('state/opencode')] });
  const code = `import { terminalGuard } from ${JSON.stringify(new URL('../src/terminal-guard.ts', import.meta.url).href)};
    const { folders, ...places } = ${places};
    terminalGuard(() => places, places.data, { folders, ports: [9] }).shell(['true']);
    console.log('ready');`;
  const tried = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(tried.stdout, 'ready\n');
  execFileSync('/bin/mv', [p.at('state/opencode/service-pipe.json'), `${config}-pipe`]);
  execFileSync('/bin/mv', [`${config}-pipe`, config]);
  assert.equal(
    spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 10_000 }).stdout,
    'ready\n',
  );
});

test("the guard of a base closes OpenCode's and Claude's own places", mac, (t) => {
  const { places } = place(t);
  const [, , profile] = terminalGuard(() => places)!.shell(['true']);
  for (const x of ['/.local/state/opencode"', '/.config/opencode"', '"*:49374"', '"*:49375"', '/.claude/daemon"'])
    assert.ok(profile!.includes(x), x);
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

test(
  'F-174-T72: neither a terminal nor Codex can connect to the terminal host socket or read its secret',
  mac,
  async (t) => {
    const p = place(t);
    const folder = p.at('data/terminals');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, 'secret'), 'invented-host-secret', { mode: 0o600 });
    const server = spawn(
      process.execPath,
      ['-e', "require('net').createServer((c) => c.end('outside')).listen('host.sock', () => console.log('ready'))"],
      { cwd: folder, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    t.after(() => server.kill());
    await once(server.stdout, 'data');

    const freeSock = spawnSync('/bin/sh', ['-c', '/usr/bin/nc -w 5 -U host.sock </dev/null'], {
      cwd: folder,
      encoding: 'utf8',
    });
    assert.equal(freeSock.stdout, 'outside');

    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-guard-sock-')));
    t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
    const sock = join(folder, 'host.sock');
    const secret = join(folder, 'secret');
    for (const [who, run] of [
      ['shell', p.sh],
      ['codex', p.codex],
    ] as const) {
      const to = (name: string) => join(elsewhere, `${who}-${name}`);
      for (const line of [
        `cd '${folder}' && /usr/bin/nc -w 5 -U host.sock </dev/null`,
        `ln -s '${sock}' '${to('link')}' && cd '${elsewhere}' && /usr/bin/nc -w 5 -U '${who}-link' </dev/null`,
        `ln '${sock}' '${to('hard')}' && cd '${elsewhere}' && /usr/bin/nc -w 5 -U '${who}-hard' </dev/null`,
        `mv '${p.at('data')}' '${p.at('data-2')}' && cd '${p.at('data-2/terminals')}' && /usr/bin/nc -w 5 -U host.sock </dev/null`,
      ]) {
        const r = run(line);
        assert.doesNotMatch(r.stdout, /outside/, `${who}: ${line}`);
      }
      const readSecret = run(`cat '${secret}'`);
      assert.notEqual(readSecret.status, 0, `${who}: secret unreadable`);
      assert.doesNotMatch(readSecret.stdout, /invented-host-secret/, `${who}: secret not leaked`);
    }
  },
);
