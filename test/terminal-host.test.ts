import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminalGuard } from '../src/terminal-guard.ts';
import { allowHelper, NODE_PTY_VERSION, startTerminalHost } from '../src/terminal-host.ts';
import type { HostEvent } from '../src/terminals.ts';

const posix = { skip: process.platform === 'win32' ? 'POSIX file modes' : false };
const mac = { skip: process.platform === 'darwin' ? false : 'node-pty ships no Linux program; NERV compiles none' };
const until = async (ok: () => boolean, what: string) => {
  const end = Date.now() + 15_000;
  while (!ok()) {
    if (Date.now() > end) throw new Error('Timed out: ' + what);
    await new Promise((done) => setTimeout(done, 20));
  }
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('only the expected helper file gets the permission to run', posix, (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-helper-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const make = (name: string, manifest: object) => {
    const pack = join(root, name);
    const folder = join(pack, 'prebuilds', `${process.platform}-${process.arch}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(pack, 'package.json'), JSON.stringify(manifest));
    writeFileSync(join(folder, 'spawn-helper'), 'invented', { mode: 0o644 });
    return { pack, helper: join(folder, 'spawn-helper') };
  };
  const right = { name: 'node-pty', version: NODE_PTY_VERSION };
  const mode = (file: string) => statSync(file).mode & 0o777;

  const good = make('good', right);
  assert.match(allowHelper(good.pack) ?? '', /spawn-helper/, 'and it says so, for the log');
  assert.equal(mode(good.helper), 0o755);
  assert.equal(allowHelper(good.pack), undefined, 'nothing to do the second time');

  for (const manifest of [
    { ...right, version: '9.9.9' },
    { ...right, name: 'other' },
  ]) {
    const other = make('other-' + JSON.stringify(manifest).length, manifest);
    assert.throws(() => allowHelper(other.pack), /node-pty/);
    assert.equal(mode(other.helper), 0o644);
  }
  const linked = make('linked', right);
  const target = join(root, 'target');
  writeFileSync(target, 'invented', { mode: 0o644 });
  rmSync(linked.helper);
  symlinkSync(target, linked.helper);
  assert.throws(() => allowHelper(linked.pack));
  assert.equal(mode(target), 0o644, 'a link is never followed');
  chmodSync(good.helper, 0o755);
});

test('a real shell runs in its folder, resizes, says its exit code, and floods no memory', mac, async (t) => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-pty-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const events: HostEvent[] = [];
  const host = startTerminalHost((e) => events.push(e));
  t.after(() => host.stop());
  const env = { PATH: '/usr/bin:/bin', HOME: cwd, TERM: 'xterm-256color', WORD: 'invented' };
  const open = (id: string) => {
    host.send({ type: 'open', id, cwd, command: ['/bin/sh', '-l'], env, cols: 80, rows: 24 });
    return until(() => events.some((e) => e.type === 'opened' && e.id === id), 'opened');
  };
  const out = (id: string) => events.map((e) => (e.type === 'data' && e.id === id ? e.data.toString() : '')).join('');
  const type = (id: string, text: string) => host.send({ type: 'input', id, data: Buffer.from(text) });

  await open('a');
  host.send({ type: 'resize', id: 'a', cols: 101, rows: 31 });
  type('a', 'pwd; stty size; env | cut -d= -f1 | sort | tr "\\n" ,; echo caff\\303\\250; exit 3\n');
  await until(() => events.some((e) => e.type === 'exit' && e.id === 'a'), 'exit');
  assert.ok(out('a').includes(cwd));
  assert.match(out('a'), /31 101/);
  assert.ok(!/NERV|NODE_/.test(out('a')), "nothing of NERV's own environment");
  assert.ok(!/LOGNAME|OLDPWD/.test(out('a')), 'and nothing its keeper made up');
  assert.equal((events.find((e) => e.type === 'exit') as { code: number }).code, 3);

  // Nothing takes the output over: the host stops reading the pty instead of holding everything.
  await open('b');
  type('b', 'yes invented\n');
  await until(() => out('b').length > 100_000, 'flood');
  await new Promise((done) => setTimeout(done, 700));
  const held = out('b').length;
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(out('b').length, held, 'it waits');
  assert.ok(held < 4 * 1024 * 1024);
  host.send({ type: 'taken', id: 'b', bytes: held });
  await until(() => out('b').length > held, 'goes on');

  host.send({ type: 'open', id: 'c', cwd: join(cwd, 'gone'), command: ['/bin/sh', '-l'], env, cols: 80, rows: 24 });
  await until(() => events.some((e) => (e.type === 'failed' || e.type === 'exit') && e.id === 'c'), 'a missing folder');
});

test('F-174-T05: the host says which program is in front, and when the shell is back', mac, async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'nerv-front-'));
  const fronts: string[] = [];
  const host = startTerminalHost((e) => e.type === 'front' && fronts.push(e.name));
  t.after(async () => {
    await host.stop();
    rmSync(cwd, { recursive: true, force: true });
  });
  const env = { PATH: '/usr/bin:/bin', HOME: cwd, TERM: 'xterm-256color' };
  host.send({ type: 'open', id: 'a', cwd, command: ['/bin/zsh', '-fi'], env, cols: 80, rows: 24 });
  await until(() => fronts.at(-1) === 'zsh', 'the program in front');
  host.send({ type: 'input', id: 'a', data: Buffer.from('/bin/cat\r') });
  await until(() => fronts.at(-1) === 'cat', 'the program in front');
  host.send({ type: 'input', id: 'a', data: Buffer.from('\x04') });
  await until(() => fronts.at(-1) === 'zsh', 'the program in front');
});

test('the shells end when NERV stops, and when it is killed', mac, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-pty-end-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const module = new URL('../src/terminal-host.ts', import.meta.url).href;
  const script = `import { startTerminalHost } from ${JSON.stringify(module)};
    let out = '';
    const h = startTerminalHost((e) => { if (e.type === 'data') { out += e.data; const m = /pid=(\\d+) (\\d+)\\r/.exec(out); if (m) console.log(m[1], m[2]); } });
    h.send({ type: 'open', id: 'a', cwd: ${JSON.stringify(home)}, command: ['/bin/sh', '-l'], env: { PATH: '/usr/bin:/bin', HOME: ${JSON.stringify(home)}, TERM: 'xterm' }, cols: 80, rows: 24 });
    h.send({ type: 'input', id: 'a', data: Buffer.from('set +H\\ntrap "" HUP; sleep 300 & echo pid=$$ $!; wait\\n') });
    process.on('SIGUSR2', () => void h.stop().then(() => process.exit(0)));`;
  for (const signal of ['SIGUSR2', 'SIGKILL'] as const) {
    const nerv = spawn(process.execPath, ['--input-type=module-typescript', '-e', script], {
      stdio: ['ignore', 'pipe', 'inherit'],
      cwd: fileURLToPath(new URL('..', import.meta.url)),
    });
    t.after(() => nerv.kill('SIGKILL'));
    let said = '';
    nerv.stdout.on('data', (d) => (said += String(d)));
    await until(() => /\d+ \d+\n/.test(said), 'the shell runs');
    const pids = said.trim().split('\n')[0]!.split(' ').map(Number);
    assert.ok(pids.every(alive));
    nerv.kill(signal);
    await until(() => !pids.some(alive), `ended after ${signal}, even ones that ignore the hang-up`);
  }
});

test('closing a terminal ends what its hang-up handler starts and what an exited shell left', mac, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-pty-left-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const host = startTerminalHost(() => {});
  t.after(() => host.stop());
  const env = { PATH: '/usr/bin:/bin', HOME: home, TERM: 'xterm' };
  const read = (name: string) => (existsSync(join(home, name)) ? readFileSync(join(home, name), 'utf8') : '');
  const started = async (name: string) => {
    await until(() => read(name).endsWith('\n'), name);
    const pid = Number(read(name));
    t.after(() => alive(pid) && process.kill(pid, 'SIGKILL'));
    return pid;
  };
  // $1 names the file its process ID goes to; it ignores the hang-up.
  writeFileSync(join(home, 'deaf.sh'), 'trap "" HUP; sleep 300 & echo $! > "$1"');
  writeFileSync(
    join(home, 'handler.sh'),
    'trap "/bin/sh deaf.sh late; exit" HUP; echo $$ > ready; while :; do sleep 0.1; done',
  );
  const run = (...command: string[]) =>
    host.send({ type: 'open', id: command[0]!, cwd: home, command: ['/bin/sh', ...command], env, cols: 80, rows: 24 });
  run('handler.sh');
  await started('ready');
  host.send({ type: 'close', id: 'handler.sh' });
  const late = await started('late');
  await until(() => !alive(late), 'started by the hang-up handler');
  run('deaf.sh', 'orphan');
  const orphan = await started('orphan');
  await until(() => !alive(orphan), 'left by a shell that exited');
});

test('a guarded login shell in its terminal: job control, a refused write, and nothing left behind', mac, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-pty-guard-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ['install', 'data', 'home']) mkdirSync(join(root, name));
  writeFileSync(join(root, 'install/app.ts'), 'kept\n');
  const guard = terminalGuard(() => ({ installs: [join(root, 'install')], data: join(root, 'data'), primaries: [] }))!;
  let out = '';
  let code: number | null | undefined;
  const host = startTerminalHost((e) => {
    if (e.type === 'data') out += e.data.toString();
    if (e.type === 'exit') code = e.code;
  });
  t.after(() => host.stop());
  const cwd = join(root, 'home');
  const env = { PATH: '/usr/bin:/bin', HOME: cwd, TERM: 'xterm' };
  host.send({ type: 'open', id: 'a', cwd, command: guard.shell(['/bin/zsh', '-fl']), env, cols: 80, rows: 24 });
  const type = (text: string) => host.send({ type: 'input', id: 'a', data: Buffer.from(text) });
  const file = (name: string) => (existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), 'utf8') : '');

  type('echo $$ > shell\n');
  await until(() => file('shell').endsWith('\n'), 'the shell runs');
  type('sleep 200; echo $? > stopped\n');
  await new Promise((done) => setTimeout(done, 500));
  type('\x03');
  await new Promise((done) => setTimeout(done, 300));
  type(`echo x > ${join(root, 'install/app.ts')}; echo $? > refused\n`);
  await until(() => file('refused').endsWith('\n'), 'Ctrl+C ends the command, not the shell');
  assert.notEqual(file('refused').trim(), '0');
  assert.equal(readFileSync(join(root, 'install/app.ts'), 'utf8'), 'kept\n');
  // A job of its own, let go by the shell: it would outlive a shell that ends.
  type('trap "" HUP; sleep 200 & disown; echo $! > job; exit 4\n');
  await until(() => file('job').endsWith('\n'), 'the job runs');
  const job = Number(file('job'));
  t.after(() => alive(job) && process.kill(job, 'SIGKILL'));
  await until(() => code !== undefined, 'exit');
  assert.equal(code, 4, `the shell's own exit code: ${out.slice(-300)}`);
  await until(() => !alive(job), 'the job ends with its terminal');
});
