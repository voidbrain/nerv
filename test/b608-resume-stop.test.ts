// B-608: a resumed session that is stopped, or fails, ends with everything it started, and the owner is told what
// happened without its prompt or its output. A stand-in named claude is alone on PATH with the system tools, so no real
// agent can start.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, it, mock } from 'node:test';
import { promisify } from 'node:util';
import { ClaudeCodeResumeAdapter } from '../src/claude-resume-adapter.ts';
import { readScrolls } from '../src/config.ts';
import { createHeadlessResumeDeps, saysLimit } from '../src/headless-resume.ts';
import { ProcessClient } from '../src/process-client.ts';
import {
  DescendantTracker,
  endLeftOver,
  endWithin,
  isRunning,
  type KnownProcess,
  listProcesses,
} from '../src/process-tree.ts';
import { runResumeEngineTick } from '../src/resume-intent.ts';
import {
  NEEDS_ATTENTION,
  runSessionLimitTick,
  sessionLimitNotice,
  type SessionLimitTickOptions,
} from '../src/session-limit-resume.ts';
import { Store } from '../src/store.ts';

const CLI = join(import.meta.dirname, '../src/cli.ts');
const PRIVATE = 'Private words of the owner';
const TOKEN = 'sk-invented-0123456789';
const RESET = Date.parse('2026-01-10T15:00:00Z');
const path = process.env.PATH;
const dirs: string[] = [];
const pids: number[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (what: string, ok: () => boolean, ms = 20_000) => {
  for (const end = Date.now() + ms; !ok();) {
    assert.ok(Date.now() < end, `in time: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

/** A repository, a home and the stand-in, which runs `script` in the repository. */
function setup(script: string | null) {
  const home = tempDir('nerv-b608-home-');
  const bin = tempDir('nerv-b608-bin-');
  const repoPath = tempDir('nerv-b608-repo-');
  const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { stdio: 'pipe' });
  git('init', '-b', 'main');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'init');
  if (script !== null) writeFileSync(join(bin, 'claude'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  const pid = (name: string) => {
    const file = join(repoPath, name);
    const n = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;
    if (n && !pids.includes(n)) pids.push(n);
    return n;
  };
  return { home, bin, repoPath, pid };
}
const open = (home: string, file = 'nerv.db') => new Store(join(home, file), readScrolls(home), { home });
const record = (store: Store, repoPath: string, sessionId = 'sess-0001', resetAt = RESET) =>
  store.sessionLimits.record({ sessionId, repoPath, branch: 'main', resetAt, prompt: PRIVATE });

/** One pass over one recorded session; returns what the owner reads. */
async function told(script: string | null, options: Partial<SessionLimitTickOptions> = {}) {
  const { home, repoPath, pid } = setup(script);
  const store = open(home);
  try {
    record(store, repoPath);
    const messages: string[] = [];
    const result = await runSessionLimitTick(store.sessionLimits, store.resumeIntents, {
      owner: 'test',
      now: RESET + 1,
      timeoutMs: 1000,
      stopGraceMs: 500,
      notify: (message) => String(messages.push(message)),
      ...options,
    });
    assert.equal(messages.length, 1);
    assert.ok(messages[0]!.startsWith(`${NEEDS_ATTENTION}:`), messages[0]);
    for (const kept of [messages[0]!, JSON.stringify(result), JSON.stringify(store.resumeIntents.list())])
      for (const secret of [PRIVATE, TOKEN]) assert.ok(!kept.includes(secret), kept);
    return { message: messages[0]!, pid };
  } finally {
    store.close();
  }
}

afterEach(() => {
  process.env.PATH = path;
  for (const pid of pids.splice(0))
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ended, as it should
    }
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** A program that ignores the signal, and its child in a group of its own that does too. */
const STUBBORN = `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
const own = spawn('/bin/sh', ['-c', "trap '' TERM; while :; do sleep 0.2; done"], { detached: true, stdio: 'ignore' });
writeFileSync('child.pid', String(own.pid));
writeFileSync('main.pid', String(process.pid));
setInterval(() => {}, 1000);
`;
const CHILD = 'sleep 300 >/dev/null 2>&1 &\necho $! > child.pid\nwait';

describe('B-608 a resumed session that is stopped or fails', { skip: process.platform === 'win32' }, () => {
  it('at its time limit, a program it started that does not end by itself is ended too', async () => {
    const { message, pid } = await told(CHILD);
    assert.match(message, /was resumed and then cut off at its time limit of 1 second\b/);
    assert.ok(pid('child.pid'));
    assert.equal(alive(pid('child.pid')), false);
  });

  it('B-614: at its time limit, a program in a group of its own whose parent has ended is ended too', async () => {
    const between = `const own = require('node:child_process').spawn('/bin/sleep', ['300'], { detached: true, stdio: 'ignore' });
      require('node:fs').writeFileSync('child.pid', String(own.pid)); setTimeout(() => process.exit(), 1500);`;
    const { message, pid } = await told(`'${process.execPath}' -e "${between}" >/dev/null 2>&1\nsleep 300`, {
      timeoutMs: 4000,
    });
    assert.match(message, /cut off at its time limit/);
    assert.ok(pid('child.pid'));
    assert.equal(alive(pid('child.pid')), false);
  });

  it(
    'a program that ignores the first signal is ended, and the next session is resumed',
    { timeout: 30_000 },
    async () => {
      const { home, repoPath, pid } = setup(
        `if [ "$3" = sess-0002 ]; then echo Done; exit 0; fi\ntrap '' TERM\necho $$ > main.pid\nwhile :; do sleep 0.1; done`,
      );
      const store = open(home);
      let failed = '';
      try {
        record(store, repoPath);
        record(store, repoPath, 'sess-0002', RESET + 1);
        const messages: string[] = [];
        const pass = runSessionLimitTick(store.sessionLimits, store.resumeIntents, {
          owner: 'test',
          now: RESET + 10,
          timeoutMs: 1000,
          stopGraceMs: 500,
          notify: (message) => String(messages.push(message)),
        });
        const late = setTimeout(() => {
          failed = 'still running long after its limit';
          process.kill(pid('main.pid'), 'SIGKILL');
        }, 10_000);
        await pass;
        clearTimeout(late);
        assert.equal(failed, '');
        assert.equal(alive(pid('main.pid')), false);
        assert.match(messages[0]!, /sess-0001 .* cut off at its time limit/);
        assert.match(messages[1]!, /^Resumed coding session sess-0002/);
      } finally {
        store.close();
      }
    },
  );

  it('an error exit is told by its code, without the prompt or the output', async () => {
    const { message } = await told(`echo 'words ${TOKEN}'\necho 'error ${TOKEN}' >&2\nexit 3`);
    assert.match(message, /was resumed and then ended with exit code 3\. .*uncommitted/);
    assert.doesNotMatch(message, /not resumed/);
  });

  it('a signal from elsewhere is told by its name', async () => {
    const { message } = await told(`echo 'error ${TOKEN}' >&2\nkill -KILL $$`);
    assert.match(message, /was resumed and then ended by the signal SIGKILL\. .*uncommitted/);
  });

  it('too much output ends it, and says so', async () => {
    const { message, pid } = await told(
      `${CHILD.replace('\nwait', '')}\nhead -c 5000000 /dev/zero | tr '\\0' x\nwait`,
      {
        timeoutMs: 20_000,
      },
    );
    assert.match(message, /was resumed and then stopped because it wrote too much\. .*uncommitted/);
    assert.equal(alive(pid('child.pid')), false);
  });

  it('a session at its usage limit again is told so, by its own fixed words', async () => {
    const { message } = await told(`echo "You've hit your session limit ${TOKEN}"\nexit 1`);
    assert.match(message, /was resumed and then ended at its usage limit again/);
  });

  it('B-608-T04 a weekly limit is a limit too', async () => {
    const { message } = await told(`echo "You've hit your weekly limit"\nexit 1`);
    assert.match(message, /was resumed and then ended at its usage limit again/);
  });

  it('a program that cannot start was not resumed', async () => {
    const { message } = await told(null);
    assert.match(message, /was not resumed: claude is not installed or not on PATH/);
  });

  it('when NERV stops, the running session and what it started end too', { timeout: 60_000 }, async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const { home, repoPath, pid } = setup(CHILD);
    const store = open(home, 'nerv.sqlite');
    record(store, repoPath, 'sess-0003', Date.now() - 1000);
    store.close();
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    try {
      await runtime.ready();
      await until('the stand-in runs', () => pid('child.pid') > 0);
    } finally {
      await runtime.close();
    }
    await until('its child ended', () => !alive(pid('child.pid')), 5000);
  });

  // Review of d8ee7ce1d: on a busy Mac the ending took up to 3.9 s, and NERV's process was killed after 2 s.
  it(
    'when NERV stops, a program that ignores the signal and its child in a group of its own end, and it is told',
    { timeout: 60_000 },
    async () => {
      const { Runtime } = await import('../src/runtime.ts');
      const { home, bin, repoPath, pid } = setup(`exec '${process.execPath}' "$(dirname "$0")/agent.mjs"`);
      writeFileSync(join(bin, 'agent.mjs'), STUBBORN);
      const store = open(home, 'nerv.sqlite');
      const { intent } = record(store, repoPath, 'sess-0008', Date.now() - 2000);
      record(store, repoPath, 'sess-0009', Date.now() - 1000);
      store.close();
      const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      try {
        await runtime.ready();
        await until('the stand-in runs', () => pid('main.pid') > 0 && pid('child.pid') > 0);
      } finally {
        await runtime.close();
      }
      assert.deepEqual([alive(pid('main.pid')), alive(pid('child.pid'))], [false, false]);
      const after = open(home, 'nerv.sqlite');
      try {
        const { status, leaseExpiresAt, lastError } = after.resumeIntents.get(intent.id)!;
        assert.deepEqual([status, leaseExpiresAt], ['failed', null], lastError ?? '');
        const messages = (after.inbox() as { message: string }[]).map((m) => m.message);
        assert.equal(messages.filter((m) => /sess-0008 .* NERV was stopping.*uncommitted/.test(m)).length, 1);
        assert.equal(
          after.sessionLimits.list().find((x) => x.target.sessionId === 'sess-0009')!.intent.status,
          'pending',
        );
      } finally {
        after.close();
      }
    },
  );

  // B-608-T04: what a killed NERV left running is found by its number and its start time, and ended at the next start.
  /** A session whose program's child is in a group of its own; NERV's process is killed while it runs. */
  const crashed = async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const made = setup(`exec '${process.execPath}' "$(dirname "$0")/agent.mjs"`);
    writeFileSync(join(made.bin, 'agent.mjs'), STUBBORN);
    const store = open(made.home, 'nerv.sqlite');
    const { intent } = record(store, made.repoPath, 'sess-0011', Date.now() - 1000);
    store.close();
    const start = () => new Runtime(join(made.home, 'nerv.sqlite'), undefined, made.home);
    const runtime = start();
    try {
      await runtime.ready();
      await until('the stand-in runs', () => made.pid('main.pid') > 0 && made.pid('child.pid') > 0);
      await new Promise((r) => setTimeout(r, 2500));
      const gone = new Promise((done) => runtime.nervous.child.once('exit', done));
      runtime.nervous.child.kill('SIGKILL');
      await gone;
    } finally {
      await runtime.close();
    }
    assert.deepEqual([alive(made.pid('main.pid')), alive(made.pid('child.pid'))], [true, true]);
    /** NERV starts again: how the session ended, and what the owner was told. */
    const again = async () => {
      const next = start();
      try {
        await next.ready();
        await until('it is told', () => {
          const db = open(made.home, 'nerv.sqlite');
          try {
            return db.resumeIntents.get(intent.id)!.status !== 'leased';
          } finally {
            db.close();
          }
        });
      } finally {
        await next.close();
      }
      const db = open(made.home, 'nerv.sqlite');
      try {
        return {
          intent: db.resumeIntents.get(intent.id)!,
          messages: (db.inbox() as { message: string }[]).map((m) => m.message).filter((m) => m.includes('sess-0011')),
        };
      } finally {
        db.close();
      }
    };
    return { ...made, intent, again };
  };

  for (const leader of ['still runs', 'has ended'])
    it(
      `B-608-T04 after a crash of NERV, the session is ended and told; its program ${leader}`,
      { timeout: 60_000 },
      async () => {
        const { pid, again } = await crashed();
        if (leader === 'has ended') {
          process.kill(pid('main.pid'), 'SIGKILL');
          await until('it ended', () => !alive(pid('main.pid')));
        }
        const { intent, messages } = await again();
        assert.deepEqual([alive(pid('main.pid')), alive(pid('child.pid'))], [false, false]);
        assert.deepEqual([intent.status, intent.leaseExpiresAt, intent.outcome?.ran], ['failed', null, true]);
        assert.equal(messages.length, 1);
        assert.match(messages[0]!, /was resumed and then .*uncommitted/);
      },
    );

  it(
    'B-608-T04 after a crash, a program that only has the same number is left alone',
    { timeout: 60_000 },
    async () => {
      const { home, pid, again } = await crashed();
      const db = open(home, 'nerv.sqlite');
      try {
        const { processes } = db.db.prepare('SELECT processes FROM resume_runs').get() as { processes: string };
        const other = (JSON.parse(processes) as [number, number][]).map(([n, started]) => [n, started - 60_000]);
        for (const name of ['main.pid', 'child.pid'])
          assert.ok(
            other.some(([n]) => n === pid(name)),
            name,
          );
        db.db.prepare('UPDATE resume_runs SET processes=?').run(JSON.stringify(other));
      } finally {
        db.close();
      }
      const { intent, messages } = await again();
      assert.deepEqual([alive(pid('main.pid')), alive(pid('child.pid'))], [true, true]);
      assert.equal(intent.status, 'failed');
      assert.equal(messages.length, 1);
    },
  );

  // On a busy Mac the process table can take longer than NERV has: a program that is killed then takes with it the only
  // way to find what it started, so it is held instead, and the next start finds and ends all of it.
  it('B-608-T04 when the process table does not come in time, nothing is lost for the next start', async () => {
    const { bin, repoPath, pid } = setup(null);
    writeFileSync(join(bin, 'agent.mjs'), STUBBORN);
    const slow = join(bin, 'ps');
    writeFileSync(slow, `#!/bin/sh\n[ -f '${bin}/busy' ] && exec sleep 5\nexec /bin/ps "$@"\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'wait.mjs'), `setTimeout(() => import('./agent.mjs'), 1000);`);
    const child = spawn(process.execPath, [join(bin, 'wait.mjs')], { cwd: repoPath, detached: true, stdio: 'ignore' });
    pids.push(child.pid!);
    let known: readonly KnownProcess[] = [];
    const tracker = new DescendantTracker(
      child.pid!,
      slow,
      () => child.exitCode === null && child.signalCode === null,
      {
        intervalMs: 60_000,
        group: { endedAt: undefined },
        onChange: (processes) => (known = processes),
      },
    );
    await tracker.sample();
    writeFileSync(join(bin, 'busy'), '');
    await until('the stand-in runs', () => pid('main.pid') > 0 && pid('child.pid') > 0);
    assert.deepEqual(
      known.map(([n]) => n),
      [child.pid],
      'its child is not known',
    );
    const started = Date.now();
    assert.equal(await endWithin(child, tracker, 300, undefined, 300), false);
    assert.ok(Date.now() - started < 2000);
    tracker.stop();
    const state = () => execFileSync('/bin/ps', ['-o', 'state=', '-p', String(child.pid)], { encoding: 'utf8' });
    assert.match(state(), /^T/, 'it is held');
    const table = (await listProcesses())!.filter((e) => known.some((k) => isRunning([e], k)));
    assert.equal(
      await endLeftOver(
        child.pid!,
        table.map((e) => [e.pid, e.started] as const),
        300,
      ),
      true,
    );
    await until('both end', () => !alive(pid('main.pid')) && !alive(pid('child.pid')), 2000);
  });

  it('B-608-T04 an old look at the process table: what was frozen is killed, although it is too old by then', async () => {
    const { bin, repoPath, pid } = setup(null);
    writeFileSync(join(bin, 'agent.mjs'), STUBBORN);
    const slow = join(bin, 'ps');
    writeFileSync(slow, `#!/bin/sh\n[ -f '${bin}/busy' ] && exec sleep 5\nexec /bin/ps "$@"\n`, { mode: 0o755 });
    const child = spawn(process.execPath, [join(bin, 'agent.mjs')], { cwd: repoPath, detached: true, stdio: 'ignore' });
    pids.push(child.pid!);
    await until('the stand-in runs', () => pid('main.pid') > 0 && pid('child.pid') > 0);
    const tracker = new DescendantTracker(
      child.pid!,
      slow,
      () => child.exitCode === null && child.signalCode === null,
      {
        intervalMs: 60_000,
        group: { endedAt: undefined },
      },
    );
    await tracker.sample();
    writeFileSync(join(bin, 'busy'), '');
    const now = Date.now.bind(Date);
    let later = 25_000;
    const clock = mock.method(Date, 'now', () => now() + later);
    const jump = setTimeout(() => (later = 40_000), 600);
    try {
      assert.equal(await endWithin(child, tracker, 300, undefined, 800, false), false);
    } finally {
      clearTimeout(jump);
      clock.mock.restore();
      tracker.stop();
    }
    await until('both end', () => !alive(pid('main.pid')) && !alive(pid('child.pid')), 2000);
  });

  it('B-608-T04 a finished session that only writes about a limit is told with its answer', () => {
    const told = (output: string) =>
      sessionLimitNotice({ targetId: 'sess-0014', status: 'resumed', outcome: { output } } as never, undefined);
    for (const answer of ['Fixed the page that says "You\'ve hit your limit".', 'The weekly limit card is done.'])
      assert.ok(told(answer).includes(answer) && !told(answer).startsWith(NEEDS_ATTENTION), told(answer));
    for (const words of ["You've hit your limit · resets 3pm", 'Claude AI usage limit reached|1733212800'])
      assert.match(told(words), /hit its limit again/);
  });

  for (const who of ['the service', 'a command'])
    it(`B-608-T04 the process table does not come in time: ${who} ${who === 'a command' ? 'ends' : 'holds'} the program, and says so`, async () => {
      const { home, bin, repoPath, pid } = setup(`exec '${process.execPath}' "$(dirname "$0")/agent.mjs"`);
      writeFileSync(join(bin, 'agent.mjs'), STUBBORN);
      const psPath = join(bin, 'slow-ps');
      writeFileSync(psPath, `#!/bin/sh\n[ -f '${bin}/busy' ] && exec sleep 5\nexec /bin/ps "$@"\n`, { mode: 0o755 });
      const store = open(home);
      try {
        record(store, repoPath);
        const stopping = new AbortController();
        const messages: string[] = [];
        const pass = runSessionLimitTick(store.sessionLimits, store.resumeIntents, {
          owner: 'test',
          now: RESET + 1,
          stopGraceMs: 300,
          lastLookMs: 300,
          signal: stopping.signal,
          psPath,
          ...(who === 'the service' ? { holdUnseen: true } : {}),
          notify: (message) => String(messages.push(message)),
        });
        await until('the stand-in runs', () => pid('main.pid') > 0 && pid('child.pid') > 0);
        await new Promise((r) => setTimeout(r, 1500));
        writeFileSync(join(bin, 'busy'), '');
        await new Promise((r) => setTimeout(r, 1200));
        stopping.abort();
        await pass;
        assert.equal(messages.length, 1);
        if (who === 'the service') {
          assert.ok(alive(pid('main.pid')));
          assert.match(messages[0]!, /was resumed and then held, because NERV was stopping/);
          assert.equal(store.resumeIntents.runs().length, 1);
        } else {
          await until('both end', () => !alive(pid('main.pid')) && !alive(pid('child.pid')), 2000);
          assert.match(messages[0]!, /was resumed and then stopped, because NERV was stopping/);
        }
      } finally {
        store.close();
      }
    });

  it('B-608-T04 a session resumed by hand is told also when NERV dies between its end and the telling', async () => {
    const { home } = setup(null);
    const store = open(home);
    try {
      const { id } = store.resumeIntents.create({
        targetKind: 'cli-job',
        targetId: 'sess-0013',
        targetFingerprint: 'invented',
        permissionScope: {
          allowedAction: 'resume-named-job',
          targetId: 'sess-0013',
          allowSecurityPrompts: false,
          allowLimitBypass: false,
          modelOverrideBlocked: true,
          grantedBy: 'owner',
        },
        resetAt: Date.now() - 1000,
        expiresAt: Date.now() + 3_600_000,
      });
      store.resumeIntents.claimLease(id, 'cli', 60_000);
      // Its program and its command are gone: no process has these numbers.
      store.resumeIntents.noteRun({ intentId: id, pid: 9_999_998, processes: [], owner: [9_999_999, 1] });
      const messages: string[] = [];
      const pass = (notify: (message: string) => string) =>
        runSessionLimitTick(store.sessionLimits, store.resumeIntents, { owner: 'test', notify });
      await assert.rejects(
        pass(() => {
          throw new Error('NERV ends here');
        }),
      );
      for (let i = 0; i < 2; i++) await pass((message) => String(messages.push(message)));
      assert.equal(messages.length, 1);
      assert.match(messages[0]!, /sess-0013 was resumed and then .*uncommitted/);
      assert.equal(store.resumeIntents.get(id)!.status, 'failed');
    } finally {
      store.close();
    }
  });

  it('B-614-T04 start times written down for the next start are printed and read in UTC', async () => {
    const { home, bin } = setup(null);
    const store = open(home);
    const [sessionPid, reusedPid, deadOwner] = [5_000_001, 5_000_002, 5_000_009];
    const firstHour = Date.UTC(2026, 9, 25, 0, 30, 0);
    const ownerAt = Date.UTC(2026, 9, 25, 0, 29, 0);
    const tableFile = join(bin, 'table');
    const writeTable = (rows: string[]) => writeFileSync(tableFile, rows.length ? `${rows.join('\n')}\n` : '');
    // Under UTC the two processes are an hour apart; in local time during fall-back both print 02:30.
    const ps = join(bin, 'invented-ps');
    writeFileSync(
      ps,
      `#!/bin/sh\n[ "$LC_ALL" = C ] || exit 1\nif [ "$TZ" = UTC ]; then exec cat '${tableFile}'; fi\n` +
        `printf '%s\\n' '${sessionPid} 1 ${sessionPid} Sun Oct 25 02:30:00 2026' ` +
        `'${reusedPid} 1 ${reusedPid} Sun Oct 25 02:30:00 2026'\n`,
      { mode: 0o755 },
    );
    writeTable([
      `${process.pid} 1 ${process.pid} Sun Oct 25 00:29:00 2026`,
      `${sessionPid} ${process.pid} ${sessionPid} Sun Oct 25 00:30:00 2026`,
    ]);
    const noted: { processes: readonly KnownProcess[]; self?: KnownProcess } = { processes: [] };
    const tracker = new DescendantTracker(sessionPid, ps, () => true, {
      intervalMs: 60_000,
      onChange: (processes, self) => Object.assign(noted, { processes, self }),
    });
    const sent: [number, string][] = [];
    const kill = mock.method(process, 'kill', (pid: number, signal: string) => {
      sent.push([pid, signal]);
      writeTable([`${reusedPid} 1 ${reusedPid} Sun Oct 25 01:30:00 2026`]);
      return true;
    });
    try {
      await tracker.sample();
      tracker.stop();
      assert.deepEqual(noted.processes, [[sessionPid, firstHour]]);
      assert.deepEqual(noted.self, [process.pid, ownerAt]);
      const { id } = store.resumeIntents.create({
        targetKind: 'cli-job',
        targetId: 'sess-0614',
        targetFingerprint: 'invented',
        permissionScope: {
          allowedAction: 'resume-named-job',
          targetId: 'sess-0614',
          allowSecurityPrompts: false,
          allowLimitBypass: false,
          modelOverrideBlocked: true,
          grantedBy: 'owner',
        },
        resetAt: Date.now() - 1000,
        expiresAt: Date.now() + 3_600_000,
      });
      store.resumeIntents.claimLease(id, 'cli', 60_000);
      store.resumeIntents.noteRun({
        intentId: id,
        pid: sessionPid,
        processes: [...noted.processes, [reusedPid, firstHour]],
        owner: [deadOwner, noted.self![1]],
      });
      // At the next start: sessionPid has the recorded UTC start, reusedPid started an hour later.
      writeTable([
        `${sessionPid} 1 ${sessionPid} Sun Oct 25 00:30:00 2026`,
        `${reusedPid} 1 ${reusedPid} Sun Oct 25 01:30:00 2026`,
      ]);
      const messages: string[] = [];
      await runSessionLimitTick(store.sessionLimits, store.resumeIntents, {
        owner: 'test',
        psPath: ps,
        notify: (message) => String(messages.push(message)),
      });
      assert.deepEqual(sent, [[sessionPid, 'SIGTERM']]);
      assert.equal(store.resumeIntents.runs().length, 0);
      assert.equal(store.resumeIntents.get(id)!.status, 'failed');
      assert.equal(messages.length, 1);
      assert.match(messages[0]!, /worked on after NERV had been killed/);
    } finally {
      tracker.stop();
      kill.mock.restore();
      store.close();
    }
  });

  // The words are those of the installed Claude Code 2.1.358.
  it("B-608-T04 knows Claude Code's own words for a limit, and what only sounds like one", () => {
    for (const words of [
      "You've hit your limit · resets 3pm",
      "You've hit your session limit",
      "You've hit your usage limit",
      "You've hit your Opus limit",
      "You've reached your Fable limit for this week.",
      'Claude AI usage limit reached|1900000000',
    ])
      assert.ok(saysLimit(words), words);
    for (const words of [
      'Server is temporarily limiting requests (not your usage limit)',
      "You've hit your fast limit",
      'Context limit reached · /compact to continue',
      'Budget limit reached',
    ])
      assert.equal(saysLimit(words), false, words);
  });

  it('NERV waits for its process while that ends a resumed session, and only then', async () => {
    const dir = tempDir('nerv-b608-slow-');
    const end = async (resuming: boolean) => {
      const done = join(dir, `done-${resuming}`);
      const entry = join(dir, `slow-${resuming}.mjs`);
      writeFileSync(
        entry,
        `import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => setTimeout(() => { writeFileSync(${JSON.stringify(done)}, ''); process.exit(); }, 3500));
${resuming ? "process.send({ nerv: 'resuming', on: true });" : ''}
process.send({ nerv: 'ready' });
setInterval(() => {}, 1000);
`,
      );
      const client = new ProcessClient(pathToFileURL(entry), [], 'nervous');
      await new Promise((ready) =>
        client.child.on('message', (m) => (m as { nerv: string }).nerv === 'ready' && ready(m)),
      );
      await client.close();
      return existsSync(done);
    };
    assert.deepEqual(await Promise.all([end(true), end(false)]), [true, false]);
  });

  describe('nerv headless-resume', () => {
    const prepare = (script: string) => {
      const made = setup(script);
      const store = open(made.home, 'nerv.sqlite');
      const { intent, target } = record(store, made.repoPath, 'sess-0004', Date.now() - 1000);
      store.close();
      const targets = join(made.home, 'targets.json');
      writeFileSync(targets, JSON.stringify([[intent.id, target]]));
      return { ...made, args: [CLI, 'headless-resume', targets], env: { ...process.env, NERV_HOME: made.home } };
    };

    it('prints neither the prompt nor the output of a failed one', async () => {
      const { args, env } = prepare(`echo 'error ${TOKEN}' >&2\nexit 3`);
      const { stdout, stderr } = await promisify(execFile)(process.execPath, args, { env });
      assert.match(stdout, /exit code 3/);
      for (const secret of [PRIVATE, TOKEN]) assert.ok(!(stdout + stderr).includes(secret), stdout + stderr);
    });

    it('stopped with Ctrl-C, it ends the session and what it started', async () => {
      const { args, env, pid } = prepare(CHILD);
      const cli = spawn(process.execPath, args, { env, stdio: 'ignore' });
      const ended = new Promise((done) => cli.once('exit', done));
      try {
        await until('the stand-in runs', () => pid('child.pid') > 0);
        cli.kill('SIGINT');
        await ended;
        assert.equal(alive(pid('child.pid')), false);
      } finally {
        cli.kill('SIGKILL');
      }
    });
  });

  it('B-608-T04 a session that NERV was about to resume when it was stopped keeps its attempt', async () => {
    const { home, repoPath } = setup(CHILD);
    const store = open(home);
    try {
      const { intent, target } = record(store, repoPath);
      const stopping = new AbortController();
      await runResumeEngineTick(
        store.resumeIntents,
        createHeadlessResumeDeps(new Map([[intent.id, target]]), {
          owner: 'test',
          now: RESET + 1,
          signal: stopping.signal,
          sessionExists: () => (stopping.abort(), true),
        }),
      );
      const after = store.resumeIntents.get(intent.id)!;
      assert.deepEqual([after.status, after.attempts, after.leaseExpiresAt], ['pending', 0, null]);
    } finally {
      store.close();
    }
  });

  it('a session that was still waiting when NERV was stopped is not spent', async () => {
    const { home, repoPath, pid } = setup(CHILD);
    const store = open(home);
    try {
      const made = ['sess-0005', 'sess-0006'].map((id) => record(store, repoPath, id));
      const stopping = new AbortController();
      const pass = runResumeEngineTick(
        store.resumeIntents,
        createHeadlessResumeDeps(new Map(made.map((m) => [m.intent.id, m.target])), {
          owner: 'test',
          now: RESET + 1,
          stopGraceMs: 500,
          signal: stopping.signal,
        }),
      );
      await until('the first runs', () => pid('child.pid') > 0);
      stopping.abort();
      await pass;
      assert.deepEqual(made.map((m) => store.resumeIntents.get(m.intent.id)!.status).sort(), ['failed', 'pending']);
    } finally {
      store.close();
    }
  });
});

// B-608-T02: the other way to resume one, by hand: `nerv resume-intent tick --claude-code` (F-012-T03).
describe('B-608-T02 a session resumed by the Claude Code adapter', { skip: process.platform === 'win32' }, () => {
  const VERSION = 'if [ "$1" = --version ]; then echo 2.1.0; exit 0; fi\n';
  const intent = (store: Store, id: string) =>
    store.resumeIntents.create({
      id,
      targetKind: 'cli-job',
      targetId: 'sess-0007',
      targetFingerprint: 'invented',
      permissionScope: {
        allowedAction: 'resume-named-job',
        targetId: 'sess-0007',
        allowSecurityPrompts: false,
        allowLimitBypass: false,
        modelOverrideBlocked: true,
        grantedBy: 'owner',
      },
      resetAt: Date.now() - 1000,
      expiresAt: Date.now() + 3_600_000,
    });
  /** One pass over one intent through the adapter's own runner; the intent after it. */
  const pass = async (script: string) => {
    const { home, repoPath, pid } = setup(VERSION + script);
    const store = open(home);
    try {
      intent(store, 'intent-1');
      const adapter = new ClaudeCodeResumeAdapter({
        timeoutMs: 1000,
        stopGraceMs: 500,
        resolveTarget: () => ({ cwd: repoPath, resumePrompt: PRIVATE }),
      });
      const late = setTimeout(() => pid('main.pid') && process.kill(pid('main.pid'), 'SIGKILL'), 10_000);
      const started = Date.now();
      const result = await runResumeEngineTick(store.resumeIntents, adapter.toEngineDeps('test'));
      clearTimeout(late);
      assert.ok(Date.now() - started < 9000, 'the pass ends soon after the limit');
      for (const secret of [PRIVATE, TOKEN])
        assert.ok(!JSON.stringify(result).includes(secret), JSON.stringify(result));
      return { after: store.resumeIntents.get('intent-1')!, pid };
    } finally {
      store.close();
    }
  };

  it('at its time limit it ends with what it started, and never runs again, whatever it had written', async () => {
    const { after, pid } = await pass(`echo 'The quota test failed, try again'\n${CHILD}`);
    assert.equal(alive(pid('child.pid')), false);
    assert.equal(after.status, 'failed');
    assert.match(after.lastError!, /cut off at its time limit of 1 second\b/);
    assert.equal(after.outcome?.ran, true);
  });

  it('one that ignores the first signal is ended', { timeout: 30_000 }, async () => {
    const { after, pid } = await pass(`trap '' TERM\necho $$ > main.pid\nwhile :; do sleep 0.1; done`);
    assert.equal(alive(pid('main.pid')), false);
    assert.match(after.lastError!, /cut off at its time limit/);
  });

  it('an error exit and a signal from elsewhere are told by code and name, without the output', async () => {
    assert.match((await pass(`echo 'error ${TOKEN}' >&2\nexit 3`)).after.lastError!, /ended with exit code 3$/);
    const { after } = await pass(`echo 'try again ${TOKEN}' >&2\nkill -KILL $$`);
    assert.equal(after.status, 'failed');
    assert.match(after.lastError!, /ended by the signal SIGKILL$/);
  });

  // B-608-T03: words such as "quota" or "in use" in the answer of a session that had finished counted as a limit.
  const result = (fields: object) =>
    `echo '${JSON.stringify({ type: 'result', session_id: 'sess-0007', usage: {}, ...fields })}'`;
  for (const [name, script, status, error] of [
    [
      'finished, and speaks of a quota: it is done',
      result({ is_error: false, result: 'Fixed the quota test: "rate limit, try again later". The port was in use.' }),
      'resumed',
      /^$/,
    ],
    ['finished with no result to read: it is done', "echo 'The quota test passes, try again is gone'", 'resumed', /^$/],
    [
      'stopped at its limit, by its result: it waits',
      `${result({ is_error: true, result: 'You have hit your session limit' })}\nexit 1`,
      'pending',
      /limit still active/,
    ],
    [
      'the result says limit though the exit is clean: that is never a limit',
      result({ is_error: true, result: 'Claude AI usage limit reached|1900000000' }),
      'failed',
      /reported an error$/,
    ],
    [
      'failed, and its result speaks of a quota but of no limit: it is not tried again',
      `${result({ is_error: true, result: 'The quota page is half written, try again' })}\nexit 1`,
      'failed',
      /exit code 1$/,
    ],
    [
      'succeeded by its result though the exit is not clean, and speaks of a limit: it is not tried again',
      `${result({ is_error: false, result: 'The weekly limit card is done' })}\nexit 1`,
      'failed',
      /exit code 1$/,
    ],
    [
      'failed by its result though the exit is clean: it is not told as resumed',
      result({ is_error: true, subtype: 'error_during_execution' }),
      'failed',
      /reported an error$/,
    ],
    [
      'stopped at its session limit, in words only: it waits',
      `echo "You've hit your session limit"\nexit 1`,
      'pending',
      /./,
    ],
    [
      'stopped at its weekly limit, in words only: it waits',
      `echo "You've hit your weekly limit"\nexit 1`,
      'pending',
      /./,
    ],
    [
      'stopped at its weekly limit, by its result: it waits',
      `${result({ is_error: true, result: 'You have hit your weekly limit' })}\nexit 1`,
      'pending',
      /limit still active/,
    ],
    [
      'failed with a limit on its error output only: it waits',
      "echo 'API rate limit reached' >&2\nexit 1",
      'pending',
      /./,
    ],
  ] as const)
    it(`B-608-T03 a session that ${name}`, async () => {
      const { after } = await pass(script);
      assert.equal(after.status, status, after.lastError ?? '');
      assert.match(after.lastError ?? '', error);
    });

  for (const when of ['while claude says its version', 'just after it'])
    it(`B-608-T04 stopped ${when}, the session waits as before`, async () => {
      const { home, repoPath } = setup(VERSION.replace('then', 'then sleep 0.5;') + CHILD);
      const store = open(home);
      try {
        intent(store, 'intent-3');
        const stopping = new AbortController();
        let asked = 0;
        const adapter = new ClaudeCodeResumeAdapter({
          signal: stopping.signal,
          resolveTarget: () => {
            asked += 1;
            if (when === 'just after it' && asked === 2) stopping.abort();
            if (when !== 'just after it') setTimeout(() => stopping.abort(), 200);
            return { cwd: repoPath };
          },
        });
        await runResumeEngineTick(store.resumeIntents, adapter.toEngineDeps('test'));
        const after = store.resumeIntents.get('intent-3')!;
        assert.deepEqual(
          [after.status, after.attempts, after.leaseExpiresAt],
          ['pending', 0, null],
          after.lastError ?? '',
        );
      } finally {
        store.close();
      }
    });

  for (const command of ['headless-resume', 'resume-intent tick'])
    it(`B-608-T04 nerv ${command}: Ctrl-C is answered at once, and a second one ends the session at once`, async () => {
      const { home, bin, repoPath, pid } = setup(`${VERSION}exec '${process.execPath}' "$(dirname "$0")/agent.mjs"`);
      writeFileSync(join(bin, 'agent.mjs'), STUBBORN);
      const store = open(home, 'nerv.sqlite');
      const args = ['resume-intent', 'tick', '--claude-code'];
      if (command === 'headless-resume') {
        const { intent: made, target } = record(store, repoPath, 'sess-0012', Date.now() - 1000);
        writeFileSync(join(home, 'targets.json'), JSON.stringify([[made.id, target]]));
        args.splice(0, 3, 'headless-resume', join(home, 'targets.json'));
      } else intent(store, 'intent-4');
      store.close();
      const cli = spawn(process.execPath, [CLI, ...args], {
        cwd: repoPath,
        env: { ...process.env, NERV_HOME: home },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let said = '';
      cli.stderr.setEncoding('utf8').on('data', (d: string) => (said += d));
      const ended = new Promise((done) => cli.once('exit', done));
      try {
        await until('the stand-in runs', () => pid('main.pid') > 0 && pid('child.pid') > 0);
        await new Promise((r) => setTimeout(r, 2500));
        cli.kill('SIGINT');
        await new Promise((r) => setTimeout(r, 300));
        const atOnce = said;
        // Later than the same press passed on by npm can come (below).
        await new Promise((r) => setTimeout(r, 900));
        cli.kill('SIGINT');
        await ended;
        await until('both end', () => !alive(pid('main.pid')) && !alive(pid('child.pid')), 1000);
        assert.match(atOnce, /stopping/i);
      } finally {
        cli.kill('SIGKILL');
      }
    });

  // `npm start` passes on the Ctrl-C that the terminal has sent already: one press arrives twice.
  it('B-608-T04 one Ctrl-C that arrives twice leaves the session its time to end', async () => {
    const { home, repoPath, pid } = setup(
      `${VERSION}trap 'sleep 0.7; echo done > clean; exit 0' TERM\necho $$ > main.pid\nwhile :; do sleep 0.1; done`,
    );
    const store = open(home, 'nerv.sqlite');
    intent(store, 'intent-5');
    store.close();
    const cli = spawn(process.execPath, [CLI, 'resume-intent', 'tick', '--claude-code'], {
      cwd: repoPath,
      env: { ...process.env, NERV_HOME: home },
      stdio: 'ignore',
    });
    const ended = new Promise((done) => cli.once('exit', done));
    try {
      await until('the stand-in runs', () => pid('main.pid') > 0);
      cli.kill('SIGINT');
      await new Promise((r) => setTimeout(r, 50));
      cli.kill('SIGINT');
      assert.equal(await ended, 0);
      assert.ok(existsSync(join(repoPath, 'clean')), 'the session ended by itself');
    } finally {
      cli.kill('SIGKILL');
    }
  });

  it('Ctrl-C on the command ends the session and what it started', async () => {
    const { home, repoPath, pid } = setup(VERSION + CHILD);
    const store = open(home, 'nerv.sqlite');
    intent(store, 'intent-2');
    store.close();
    const cli = spawn(process.execPath, [CLI, 'resume-intent', 'tick', '--claude-code'], {
      cwd: repoPath,
      env: { ...process.env, NERV_HOME: home },
      stdio: 'ignore',
    });
    const ended = new Promise((done) => cli.once('exit', done));
    try {
      await until('the stand-in runs', () => pid('child.pid') > 0);
      cli.kill('SIGINT');
      await ended;
      assert.equal(alive(pid('child.pid')), false);
    } finally {
      cli.kill('SIGKILL');
    }
  });
});
