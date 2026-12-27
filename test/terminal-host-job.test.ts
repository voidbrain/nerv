import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.ts';
import { createSocketHostLink } from '../src/terminal-host-link.ts';
import { HOST_SERVER_FLAG } from '../src/terminal-host-server.ts';
import { hostSecretPath, hostSocketPath } from '../src/terminal-launchd.ts';
import { openStore } from './fixtures/open-terminals.ts';
import { recordTerminalClosed, recordTerminalOpen } from '../src/terminal-ledger.ts';
import { Terminals } from '../src/terminals.ts';

const mac = { skip: process.platform === 'darwin' ? false : 'node-pty ships no Linux program; NERV compiles none' };
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HOST_ENTRY = fileURLToPath(new URL('../src/terminal-host-server.ts', import.meta.url));

const until = async (ok: () => boolean, what: string, timeoutMs = 20_000) => {
  const end = Date.now() + timeoutMs;
  while (!ok()) {
    if (Date.now() > end) throw new Error('Timed out: ' + what);
    await new Promise((done) => setTimeout(done, 25));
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

async function spawnRealHost(t: { after: (fn: () => void) => void }, home: string) {
  const socketPath = hostSocketPath(home);
  const secretPath = hostSecretPath(home);
  const child = spawn(process.execPath, [HOST_ENTRY, HOST_SERVER_FLAG, socketPath, secretPath], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  });
  await until(() => existsSync(socketPath) && existsSync(secretPath), 'host listening');
  return { child, socketPath, secretPath };
}

test(
  'real host + stand-in shell: SIGKILL and stop with 2 MB numbered lines keep every line in order',
  mac,
  async (t) => {
    for (const mode of ['leave', 'SIGKILL'] as const) {
      const home = realpathSync(mkdtempSync(join(tmpdir(), `${mode[0]}-`)));
      t.after(() => rmSync(home, { recursive: true, force: true }));
      const { child: hostProc, socketPath, secretPath } = await spawnRealHost(t, home);
      const dbPath = join(home, 'nerv.sqlite');
      const goFile = join(home, 'go');
      const linesCount = 26_000; // ~2.1 MB of numbered lines
      const writer = join(home, 'write.mjs');
      writeFileSync(
        writer,
        `import { existsSync } from 'node:fs';
      const pad = 'x'.repeat(68);
      for (let i = 1; i <= 200; i++) process.stdout.write('L' + String(i).padStart(6, '0') + ':' + pad + '\\n');
      while (!existsSync(${JSON.stringify(goFile)})) await new Promise((r) => setTimeout(r, 15));
      for (let i = 201; i <= ${linesCount}; i++) process.stdout.write('L' + String(i).padStart(6, '0') + ':' + pad + '\\n');
      process.stdout.write('DONE\\n');
      process.exit(0);\n`,
      );

      // Stand-in first service in a child process so SIGKILL kills it for real.
      const firstOut = join(home, 'first.log');
      const script = `
      import { appendFileSync } from 'node:fs';
      import { Store } from ${JSON.stringify(new URL('../src/store.ts', import.meta.url).href)};
      import { Terminals } from ${JSON.stringify(new URL('../src/terminals.ts', import.meta.url).href)};
      import { createSocketHostLink } from ${JSON.stringify(new URL('../src/terminal-host-link.ts', import.meta.url).href)};
      import { openStore } from ${JSON.stringify(new URL('./fixtures/open-terminals.ts', import.meta.url).href)};
      import { recordTerminalOpen, recordTerminalClosed } from ${JSON.stringify(new URL('../src/terminal-ledger.ts', import.meta.url).href)};
      const store = new Store(${JSON.stringify(dbPath)}, undefined, { home: ${JSON.stringify(home)} });
      let seen = '';
      let triggered = false;
      const baseStart = createSocketHostLink({
        socketPath: ${JSON.stringify(socketPath)},
        secretPath: ${JSON.stringify(secretPath)},
        ensureRunning: async () => {},
        isAlive: async () => true,
      });
      const terminals = new Terminals({
        folders: () => [{ id: 'home', label: 'Home', path: ${JSON.stringify(home)} }],
        record: {
          open: async (x) => recordTerminalOpen(store.ledger, x),
          close: async (x) => recordTerminalClosed(store, x),
        },
        lasting: true,
        open: openStore(store.db),
        guard: () => [${JSON.stringify(process.execPath)}, ${JSON.stringify(writer)}],
        startHost: (hear) => baseStart((e) => {
          hear(e);
          if (e.type === 'data') {
            const text = e.data.toString('utf8');
            seen += text;
            appendFileSync(${JSON.stringify(firstOut)}, text);
            if (!triggered && seen.includes('L000200:')) {
              triggered = true;
              if (${JSON.stringify(mode)} === 'leave') {
                void terminals.leave().then(() => { store.close(); console.log('READY'); process.exit(0); });
              } else {
                setTimeout(() => console.log('READY'), 40);
              }
            }
          }
        }),
      });
      await terminals.open({ folder: 'home' }, 'dashboard');
    `;
      const firstProc = spawn(process.execPath, ['--input-type=module-typescript', '-e', script], {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      t.after(() => {
        if (firstProc.exitCode === null) firstProc.kill('SIGKILL');
      });
      let ready = '';
      firstProc.stdout.on('data', (d) => (ready += String(d)));
      await until(() => ready.includes('READY'), `${mode}: first service ready`);
      if (mode === 'SIGKILL') {
        firstProc.kill('SIGKILL');
        await until(() => firstProc.exitCode !== null || firstProc.signalCode !== null, 'first service killed');
      } else {
        await until(() => firstProc.exitCode === 0, 'first service left cleanly');
      }

      // Release the 2 MB burst while NO service is running (backpressure holds it in the host).
      writeFileSync(goFile, '1');
      await new Promise((done) => setTimeout(done, 400));

      // Second service joins and collects all remaining output until exit 0.
      const store2 = new Store(dbPath, undefined, { home });
      t.after(() => store2.close());
      let secondOut = '';
      let exited: number | undefined;
      const baseStart2 = createSocketHostLink({
        socketPath,
        secretPath,
        ensureRunning: async () => {},
        isAlive: async () => hostProc.exitCode === null,
      });
      const second = new Terminals({
        folders: () => [{ id: 'home', label: 'Home', path: home }],
        record: {
          open: async (x) => recordTerminalOpen(store2.ledger, x),
          close: async (x) => recordTerminalClosed(store2, x),
        },
        lasting: true,
        open: openStore(store2.db),
        guard: (cmd) => cmd,
        startHost: (hear) =>
          baseStart2((e) => {
            if (e.type === 'data') secondOut += e.data.toString('utf8');
            if (e.type === 'exit') exited = e.code;
            hear(e);
          }),
      });
      t.after(() => second.leave());
      await second.join();
      await until(
        () => exited !== undefined && secondOut.includes('DONE'),
        `${mode}: second service got 2 MB and exit`,
        30_000,
      );
      assert.equal(exited, 0);

      const firstLines = readFileSync(firstOut, 'utf8')
        .replaceAll('\r\n', '\n')
        .split('\n')
        .filter((l) => /^L\d{6}:/.test(l));
      const secondLines = secondOut
        .replaceAll('\r\n', '\n')
        .split('\n')
        .filter((l) => /^L\d{6}:/.test(l));
      const combined = [...firstLines, ...secondLines];
      assert.equal(combined.length, linesCount, `${mode}: every line present once`);
      for (let i = 0; i < linesCount; i++) {
        const want = `L${String(i + 1).padStart(6, '0')}:`;
        assert.ok(combined[i]!.startsWith(want), `${mode}: line ${i + 1} in order`);
      }
      hostProc.kill('SIGTERM');
      await until(() => hostProc.exitCode !== null, 'host stopped');
    }
  },
);

test('real host: shell exiting while no service runs delivers its exit code to the ledger once', mac, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'e-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { child: hostProc, socketPath, secretPath } = await spawnRealHost(t, home);
  const store = new Store(':memory:', undefined, { home });
  t.after(() => store.close());
  const goFile = join(home, 'exit-now');

  const make = () =>
    new Terminals({
      folders: () => [{ id: 'home', label: 'Home', path: home }],
      record: {
        open: async (x) => recordTerminalOpen(store.ledger, x),
        close: async (x) => recordTerminalClosed(store, x),
      },
      lasting: true,
      open: openStore(store.db),
      guard: () => ['/bin/sh', '-c', `while [ ! -f '${goFile}' ]; do sleep 0.05; done; echo bye; exit 9`],
      startHost: createSocketHostLink({
        socketPath,
        secretPath,
        ensureRunning: async () => {},
        isAlive: async () => hostProc.exitCode === null,
      }),
    });

  const first = make();
  await first.open({ folder: 'home' }, 'dashboard');
  await first.leave();

  // Trigger shell exit while no service runs.
  writeFileSync(goFile, '1');
  await new Promise((done) => setTimeout(done, 400));

  const second = make();
  t.after(() => second.leave());
  await second.join();
  const [sortie] = store.ledger.sorties(5) as { id: string }[];
  await until(() => store.ledger.events(sortie!.id).some((e) => e.kind === 'terminal.closed'), 'exit in ledger');
  const ends = store.ledger.events(sortie!.id).filter((e) => e.kind === 'terminal.closed');
  assert.equal(ends.length, 1);
  assert.equal((ends[0]!.payload as { exitCode: number }).exitCode, 9);

  hostProc.kill('SIGTERM');
  await until(() => hostProc.exitCode !== null, 'host stopped');
});

test('SIGTERM to the real host leaves no shell (even one ignoring HUP) and removes its socket', mac, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 't-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { child: hostProc, socketPath, secretPath } = await spawnRealHost(t, home);
  const store = new Store(':memory:', undefined, { home });
  t.after(() => store.close());
  const pidFile = join(home, 'pids');

  const terminals = new Terminals({
    folders: () => [{ id: 'home', label: 'Home', path: home }],
    record: {
      open: async (x) => recordTerminalOpen(store.ledger, x),
      close: async (x) => recordTerminalClosed(store, x),
    },
    lasting: true,
    open: openStore(store.db),
    guard: () => ['/bin/sh', '-c', `trap "" HUP; sleep 300 & echo "$$ $!" > '${pidFile}'; wait`],
    startHost: createSocketHostLink({
      socketPath,
      secretPath,
      ensureRunning: async () => {},
      isAlive: async () => hostProc.exitCode === null,
    }),
  });
  t.after(() => terminals.leave());
  await terminals.open({ folder: 'home' }, 'dashboard');
  await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').includes('\n'), 'pids written');
  const pids = readFileSync(pidFile, 'utf8').trim().split(/\s+/).map(Number);
  t.after(() => pids.forEach((p) => alive(p) && process.kill(p, 'SIGKILL')));
  assert.ok(pids.every(alive));

  const started = Date.now();
  hostProc.kill('SIGTERM');
  await until(() => hostProc.exitCode !== null, 'host exited on SIGTERM', 5_000);
  assert.ok(Date.now() - started < 5_000, 'exited within the 5 seconds launchd gives');
  await until(() => !pids.some(alive), 'no shell or deaf child left');
  assert.equal(existsSync(socketPath), false, 'socket removed');
});
