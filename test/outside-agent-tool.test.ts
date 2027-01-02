// F-276-T01: a wrapper runs its agent through tools/outside-agent.mjs, which says start, beat and end to NERV by itself. A
// NERV that does not answer or refuses never stops the agent's work: one line says so. Invented data only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { allowHelper } from '../src/terminal-pty.ts';

const WORK = "console.log('work done'); process.exitCode = Number(process.argv[1] ?? 0)";
const start = (args: string[], env: Record<string, string>) => {
  const child = spawn(process.execPath, ['tools/outside-agent.mjs', ...args], { env: { ...process.env, ...env } });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const ended = new Promise<{ status: number | null; stdout: string; stderr: string }>((done) =>
    child.on('close', (status) => done({ status, stdout, stderr })),
  );
  return { child, ended };
};
const temp = async (work: (dir: string) => Promise<void>) => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-outside-tool-'));
  try {
    await work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const until = async (test: () => boolean) => {
  for (let i = 0; i < 400 && !test(); i++) await sleep(25);
  assert.ok(test(), 'waited 10 s');
};
/** A stand-in for the nerv command that writes down each call. */
const fake = (dir: string, more = '') => {
  const log = join(dir, 'calls');
  const bin = join(dir, 'nerv.mjs');
  writeFileSync(
    bin,
    `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(' ') + '\\n');\n${more}\n`,
  );
  return { bin, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []) };
};
const NAMED = ['--name', 'Helper 1', '--step', 'beta:F-002-T01', '--what', 'fixes the menu'];

describe('F-276-T01 the wrapper for an outside agent', () => {
  it('across the join: a run leaves its start, end and result in NERV and keeps the exit code', () =>
    temp(async (home) => {
      new Store(databasePath(home)).close();
      const env = { NERV_COMMAND: resolve('src/cli.ts'), NERV_HOME: home, NERV_PORT: '9' };
      const good = await start([...NAMED, '--', process.execPath, '-e', WORK], env).ended;
      assert.deepEqual([good.status, good.stdout], [0, 'work done\n'], good.stderr);
      const bad = await start([...NAMED, '--', process.execPath, '-e', WORK, '3'], env).ended;
      assert.equal(bad.status, 3);
      const store = new Store(databasePath(home));
      const runs = store.outsideAgents().history(new Date(0));
      store.close();
      assert.deepEqual(
        runs.map((r) => [r.name, r.step, r.what, r.how]),
        [
          ['Helper 1', 'beta:F-002-T01', 'fixes the menu', 'finished'],
          ['Helper 1', 'beta:F-002-T01', 'fixes the menu', 'failed'],
        ],
      );
    }));

  it('a missing or refusing NERV never stops the work, and one line says so', () =>
    temp(async (dir) => {
      const refusing = fake(dir, "console.error('first line\\nNo room here.'); process.exitCode = 1;");
      for (const NERV_COMMAND of [join(dir, 'not-there'), refusing.bin]) {
        const r = await start([...NAMED, '--', process.execPath, '-e', WORK, '4'], { NERV_COMMAND }).ended;
        assert.deepEqual([r.status, r.stdout], [4, 'work done\n']);
        assert.match(r.stderr, /^NERV did not record this agent \(start\): .+\n$/);
      }
      assert.equal(refusing.calls().length, 1, 'no end for a start that was refused');
    }));

  it('tries the end after a start reaches its time limit', () =>
    temp(async (dir) => {
      const nerv = fake(
        dir,
        "if (process.argv[3] === 'start') { console.error('Still starting.'); setTimeout(() => {}, 20_000); }",
      );
      const r = await start([...NAMED, '--', process.execPath, '-e', WORK], {
        NERV_COMMAND: nerv.bin,
        // Long enough for the fake nerv to start on a busy Mac: it writes its call down first.
        NERV_AGENT_CALL_MS: '3000',
      }).ended;
      assert.deepEqual([r.status, r.stdout], [0, 'work done\n']);
      assert.deepEqual(nerv.calls(), [
        `agent start ${NAMED.join(' ')}`,
        'agent end --name Helper 1 --step beta:F-002-T01 --result finished',
      ]);
      assert.equal(r.stderr, 'NERV did not record this agent (start): Still starting.\n');
    }));

  it('it says that the agent still runs while it does', () =>
    temp(async (dir) => {
      const nerv = fake(dir);
      const gate = join(dir, 'go');
      const waits = `const t = setInterval(() => require('node:fs').existsSync(${JSON.stringify(gate)}) && clearInterval(t), 20)`;
      const run = start([...NAMED, '--', process.execPath, '-e', waits], {
        NERV_COMMAND: nerv.bin,
        NERV_AGENT_BEAT_MS: '50',
      });
      await until(() => nerv.calls().some((c) => c.startsWith('agent beat')));
      writeFileSync(gate, '');
      assert.equal((await run.ended).status, 0);
      assert.equal(nerv.calls()[0], `agent start ${NAMED.join(' ')}`);
      assert.ok(nerv.calls().includes('agent beat --name Helper 1 --step beta:F-002-T01'));
      assert.equal(nerv.calls().at(-1), 'agent end --name Helper 1 --step beta:F-002-T01 --result finished');
    }));

  it('a stop reaches the agent and is recorded as stopped', { skip: process.platform === 'win32' }, () =>
    temp(async (dir) => {
      const nerv = fake(dir);
      const up = join(dir, 'up');
      const waits = `require('node:fs').writeFileSync(${JSON.stringify(up)}, ''); setInterval(() => {}, 1000)`;
      const run = start([...NAMED, '--', process.execPath, '-e', waits], { NERV_COMMAND: nerv.bin });
      await until(() => existsSync(up));
      run.child.kill('SIGTERM');
      assert.equal((await run.ended).status, 143);
      assert.match(nerv.calls().at(-1)!, /^agent end .* --result stopped$/);
    }),
  );

  it('a beat that fails is said once and does not keep the end from NERV', () =>
    temp(async (dir) => {
      const nerv = fake(dir, "if (process.argv[3] === 'beat') { console.error('Busy.'); process.exitCode = 1; }");
      const gate = join(dir, 'go');
      const waits = `const t = setInterval(() => require('node:fs').existsSync(${JSON.stringify(gate)}) && clearInterval(t), 20)`;
      const run = start([...NAMED, '--', process.execPath, '-e', waits], {
        NERV_COMMAND: nerv.bin,
        NERV_AGENT_BEAT_MS: '50',
      });
      await until(() => nerv.calls().filter((c) => c.startsWith('agent beat')).length > 1);
      writeFileSync(gate, '');
      const { stderr } = await run.ended;
      assert.match(nerv.calls().at(-1)!, /^agent end /);
      assert.equal(stderr, 'NERV did not record this agent (beat): Busy.\n');
    }));

  it(
    'a NERV that hangs and ignores a stop does not hold the end of the work',
    { skip: process.platform === 'win32' },
    () =>
      temp(async (dir) => {
        const nerv = fake(dir, "process.on('SIGTERM', () => {}); setTimeout(() => {}, 20_000);");
        const from = Date.now();
        const r = await start([...NAMED, '--', process.execPath, '-e', WORK], {
          NERV_COMMAND: nerv.bin,
          NERV_AGENT_CALL_MS: '1000',
        }).ended;
        assert.equal(r.status, 0);
        assert.ok(Date.now() - from < 12_000, `${Date.now() - from} ms`);
      }),
  );

  // node-pty ships no Linux program and NERV compiles none.
  // Ctrl-C in a terminal also reaches the call to NERV that says the start, when it has not ended yet.
  it(
    'a start call that a signal ended is no refusal: the end is still told',
    { skip: process.platform === 'win32' },
    () =>
      temp(async (dir) => {
        const nerv = fake(dir, "if (process.argv[3] === 'start') process.kill(process.pid, 'SIGINT');");
        const r = await start([...NAMED, '--', process.execPath, '-e', WORK, '3'], { NERV_COMMAND: nerv.bin }).ended;
        assert.equal(r.status, 3);
        assert.match(nerv.calls().at(-1)!, /^agent end .* --result failed$/);
      }),
  );

  it('Ctrl-C in a terminal reaches the agent once', { skip: process.platform !== 'darwin' }, () =>
    temp(async (dir) => {
      // As the terminal host does first: a fresh install has node-pty's helper without the permission to run.
      allowHelper('node_modules/node-pty');
      const { spawn: terminal } = await import('node-pty');
      const nerv = fake(dir);
      const log = join(dir, 'signals');
      const counts = `const fs = require('node:fs'); process.on('SIGINT', () => { fs.appendFileSync(${JSON.stringify(log)}, 'x'); setTimeout(() => process.exit(5), 700); }); setInterval(() => {}, 1000); fs.writeFileSync(${JSON.stringify(log)}, '')`;
      const run = terminal(
        process.execPath,
        ['tools/outside-agent.mjs', ...NAMED, '--', process.execPath, '-e', counts],
        { env: { ...process.env, NERV_COMMAND: nerv.bin } as Record<string, string> },
      );
      const ended = new Promise<number>((done) => run.onExit(({ exitCode }) => done(exitCode)));
      await until(() => existsSync(log) && nerv.calls().length > 0);
      run.write('\x03');
      assert.equal(await ended, 5);
      assert.equal(readFileSync(log, 'utf8'), 'x');
      assert.match(nerv.calls().at(-1)!, /^agent end .* --result stopped$/);
    }),
  );
});
