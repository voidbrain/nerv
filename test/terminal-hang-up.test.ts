// F-174-T72: a terminal ends when it is asked to, with real shells: also one whose output nobody takes over, and also
// when the host itself is killed and cannot hang it up any more.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TERMINAL_PROTOCOL } from '../src/terminal-channel.ts';
import { createSocketHostLink, endAllOnHost } from '../src/terminal-host-link.ts';
import { HOST_SERVER_FLAG, startHostServer } from '../src/terminal-host-server.ts';
import { PtyPool } from '../src/terminal-pty.ts';
import { startTerminalHost } from '../src/terminal-host.ts';
import type { HostEvent } from '../src/terminals.ts';
import { openAtHost, until } from './fixtures/terminal-host.ts';

const mac = { skip: process.platform === 'darwin' ? false : 'node-pty ships no Linux program; NERV compiles none' };
const ID = '00000000-0000-4000-8000-000000000001';
const env = { PATH: '/usr/bin:/bin', TERM: 'xterm' };
const flood = ['/usr/bin/yes', 'invented'];
const alive = (pid: number) => spawnSync('/bin/kill', ['-0', String(pid)]).status === 0;

function folder(t: TestContext): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'h')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

/** A host whose one terminal writes without end while nobody takes the output over, so its pty is held. */
async function heldHost(t: TestContext, protocol = TERMINAL_PROTOCOL) {
  const home = folder(t);
  const place = { socketPath: join(home, 's'), secretPath: join(home, 'k') };
  const host = await startHostServer({ ...place, protocol });
  t.after(() => host.close());
  await openAtHost(place, { id: ID, cwd: home, command: flood, env, protocol });
  await new Promise((done) => setTimeout(done, 700));
  return place;
}

for (const [name, protocol] of [
  ['this protocol', TERMINAL_PROTOCOL],
  ['another protocol', TERMINAL_PROTOCOL + 1],
] as const) {
  test(`Close ends a terminal whose output is held back (${name})`, mac, async (t) => {
    const place = await heldHost(t, protocol);
    const heard: HostEvent[] = [];
    const link = createSocketHostLink({ ...place, ensureRunning: async () => {}, isAlive: async () => true })((e) =>
      heard.push(e),
    );
    t.after(() => link.stop());
    assert.equal(await link.joinExisting!(), true);
    link.send({ type: 'close', id: ID });
    await until(() => heard.some((e) => e.type === 'exit' && e.id === ID), 'its exit');
  });
}

test('End all ends a terminal whose output is held back', mac, async (t) => {
  assert.deepEqual(await endAllOnHost(await heldHost(t)), { ended: true, exits: 1 });
});

test(
  'what a closed terminal still writes is dropped beyond the limit, and the pipe host ends it too',
  mac,
  async (t) => {
    let bytes = 0;
    let exited = false;
    const pool = new PtyPool({
      onEvent: (e) => {
        if (e.type === 'data') bytes += e.data.length;
        if (e.type === 'exit') exited = true;
      },
    });
    t.after(() => pool.hangUpAll());
    // It ignores the hang-up, so it writes until it is killed.
    const command = ['/bin/sh', '-c', `trap '' HUP; exec ${flood.join(' ')}`];
    await pool.open({ id: ID, cwd: folder(t), command, env, cols: 80, rows: 24 });
    await until(() => bytes > 512 * 1024, 'held');
    const held = bytes;
    pool.close(ID);
    await until(() => exited, 'its exit');
    assert.ok(bytes <= held + 128 * 1024, `${bytes - held} bytes more were handed on`);

    const heard: HostEvent[] = [];
    const host = startTerminalHost((e) => heard.push(e));
    t.after(() => host.stop());
    host.send({ type: 'open', id: ID, cwd: folder(t), command: flood, env, cols: 80, rows: 24 });
    await until(() => heard.reduce((n, e) => n + (e.type === 'data' ? e.data.length : 0), 0) > 512 * 1024, 'held');
    host.send({ type: 'close', id: ID });
    await until(() => heard.some((e) => e.type === 'exit'), 'its exit');
  },
);

test("Close keeps the shell's own exit code, also of one that takes its time", mac, async (t) => {
  const codes: Record<string, number> = {};
  const ready = new Set<string>();
  const pool = new PtyPool({
    onEvent: (e) => {
      if (e.type === 'exit') codes[e.id] = e.code;
      if (e.type === 'data') ready.add(e.id);
    },
  });
  t.after(() => pool.hangUpAll());
  const cwd = folder(t);
  const shells: Record<string, string> = {
    plain: 'echo; exec sleep 60',
    handler: 'trap "exit 7" HUP; echo; while :; do sleep 0.1; done',
    slow: 'trap "sleep 0.5; exit 8" HUP; echo; while :; do sleep 0.1; done',
  };
  for (const [id, line] of Object.entries(shells))
    await pool.open({ id, cwd, command: ['/bin/sh', '-c', line], env, cols: 80, rows: 24 });
  // Each writes a line once it runs, its trap set: one closed before that ends with another code.
  await until(() => ready.size === 3, 'every shell runs');
  for (const id of Object.keys(shells)) pool.close(id);
  await until(() => Object.keys(codes).length === 3, 'every exit');
  assert.deepEqual(codes, { plain: 129, handler: 7, slow: 8 });
});

// B-620: the terminal's first process hears of the hang-up just after its shell has ended by it: 1 in 20 left 1.
test('a shell that the hang-up ends at once leaves 129, however close the two signals are', mac, async (t) => {
  const codes: number[] = [];
  const said = new Map<string, string>();
  const pool = new PtyPool({
    onEvent: (e) => {
      if (e.type === 'exit') codes.push(e.code);
      if (e.type !== 'data') return;
      const before = said.get(e.id) ?? '';
      if (before.includes('\n')) return;
      said.set(e.id, before + e.data.toString());
      const [, first, shell] = /^(\d+) (\d+)\r?\n/.exec(said.get(e.id)!) ?? [];
      if (!shell) return;
      process.kill(Number(shell), 'SIGHUP');
      for (const end = performance.now() + (said.size % 5) / 20; performance.now() < end;);
      try {
        process.kill(Number(first), 'SIGHUP');
      } catch (error) {
        // On a slow machine the terminal's first process has gone by itself by now; its code still counts.
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    },
  });
  t.after(() => pool.hangUpAll());
  const cwd = folder(t);
  const command = ['/bin/sh', '-c', 'echo $PPID $$; exec sleep 60'];
  for (let round = 1; round <= 15; round++) {
    for (let i = 0; i < 10; i++) await pool.open({ id: `${round}-${i}`, cwd, command, env, cols: 80, rows: 24 });
    await until(() => codes.length === round * 10, `every exit of round ${round}`);
  }
  assert.deepEqual([...new Set(codes)], [129]);
});

test('a host that is killed takes what runs in its terminals with it, and nothing else', mac, async (t) => {
  const home = folder(t);
  const place = { socketPath: join(home, 's'), secretPath: join(home, 'k') };
  const entry = fileURLToPath(new URL('../src/terminal-host-server.ts', import.meta.url));
  const host = spawn(process.execPath, [entry, HOST_SERVER_FLAG, place.socketPath, place.secretPath], {
    stdio: 'ignore',
    detached: true,
  });
  // Another terminal, of another host: it must go on.
  const other = await startHostServer({ socketPath: join(home, 's2'), secretPath: join(home, 'k2') });
  t.after(() => other.close());
  const pids: number[] = [];
  t.after(() => {
    host.kill('SIGKILL');
    for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
  });
  await until(() => existsSync(place.socketPath) && existsSync(place.secretPath), 'the host listens');

  const file = (name: string) => join(home, name);
  const pid = async (name: string) => {
    await until(() => existsSync(file(name)) && readFileSync(file(name), 'utf8').endsWith('\n'), name);
    const all = readFileSync(file(name), 'utf8').trim().split('\n').map(Number);
    pids.push(...all);
    return all;
  };
  const say = (name: string) => `echo $$ >> ${file(name)}`;
  writeFileSync(
    file('p.mjs'),
    `import{appendFileSync as a}from'node:fs';a('${file('node')}',process.pid+'\\n');setInterval(()=>{},1e3)`,
  );
  const commands: Record<string, string> = {
    sleep: `${say('sleep')}; exec sleep 300`,
    loop: `${say('loop')}; while :; do sleep 0.3; echo x; done`,
    node: `exec '${process.execPath}' ${file('p.mjs')}`,
    // Job control puts it into a process group of its own, in the background.
    job: `set -m; sleep 300 & echo $! >> ${file('job')}; ${say('job')}; wait`,
    deaf: `trap '' HUP; sleep 300 & echo $! >> ${file('deaf')}; ${say('deaf')}; wait`,
  };
  for (const [n, name] of Object.keys(commands).entries())
    await openAtHost(place, { id: ID.slice(0, -1) + n, cwd: home, command: ['/bin/sh', '-c', commands[name]!], env });
  const mine: number[] = [];
  for (const name of Object.keys(commands)) mine.push(...(await pid(name)));
  await openAtHost(
    { socketPath: join(home, 's2'), secretPath: join(home, 'k2') },
    { id: ID, cwd: home, command: ['/bin/sh', '-c', `${say('else')}; exec sleep 300`], env },
  );
  const [elsewhere] = await pid('else');
  const keepers = spawnSync('/usr/bin/pgrep', ['-P', String(host.pid)], { encoding: 'utf8' })
    .stdout.trim()
    .split('\n');
  assert.equal(keepers.length, 5);
  pids.push(...keepers.map(Number));

  host.kill('SIGKILL');
  await until(() => !mine.some(alive), 'all of them ended, also one that ignores the hang-up');
  await until(() => !keepers.map(Number).some(alive), 'and their keepers');
  assert.equal(alive(elsewhere!), true, 'another terminal goes on');
});
