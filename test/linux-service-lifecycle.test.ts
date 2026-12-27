import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  SERVICE_READER_SCHEMA,
  applyService,
  linuxServiceAdapter,
  linuxServiceHost,
  planService,
  releaseObservedService,
  serviceReceipt,
  type DoctorProbeOptions,
  type ServiceContext,
} from '../src/node-lifecycle-execution.ts';
import { HAND_STARTED_RUNNING, renderService, serviceCommand } from '../src/service.ts';
import { EvaJobs } from '../src/eva-jobs.ts';
import { nervUpdate } from '../src/nerv-update.ts';
import { confirmsOnlyTheSameProcess } from './uncertain-update.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };

async function makeLinuxEnv(doctor?: DoctorProbeOptions) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-linux-service-')));
  const userHome = root;
  const home = join(root, '.nerv');
  const source = join(root, 'source');
  const unitPath = join(root, '.config/systemd/user/nerv.service');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(source, { recursive: true, mode: 0o700 });
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'nerv-agency', engines: { node: '>=24.0.0' } }));
  mkdirSync(join(source, 'src'), { recursive: true, mode: 0o700 });
  writeFileSync(join(source, 'src/cli.ts'), 'export {};\n');
  mkdirSync(join(source, 'dist/web/browser'), { recursive: true, mode: 0o700 });
  writeFileSync(join(source, 'dist/web/browser/index.html'), '<html></html>');

  execFileSync('git', ['-C', source, 'init']);
  execFileSync('git', ['-C', source, 'config', 'user.email', 'test@example.invalid']);
  execFileSync('git', ['-C', source, 'config', 'user.name', 'Test']);
  execFileSync('git', ['-C', source, 'remote', 'add', 'origin', 'https://github.com/voidbrain/nerv.git']);
  execFileSync('git', ['-C', source, 'add', '-A']);
  execFileSync('git', ['-C', source, 'commit', '-m', 'init']);

  const db = new DatabaseSync(join(home, 'nerv.sqlite'));
  db.exec(
    'PRAGMA user_version = 5;' +
      'CREATE TABLE worker_jobs(state TEXT);' +
      'CREATE TABLE kaji_outbox(done TEXT);' +
      'CREATE TABLE worker_legacy_outbox(state TEXT);',
  );
  db.close();
  chmodSync(join(home, 'nerv.sqlite'), 0o600);

  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubB64 = (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64');
  writeFileSync(join(home, 'base-key'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  writeFileSync(join(home, 'base.pub'), pubB64, { mode: 0o644 });
  writeFileSync(join(home, 'token'), 't'.repeat(32), { mode: 0o600 });

  let active = false;
  let registered = false;
  let activeStateOverride: string | undefined;
  let execStartOverride: string | undefined;
  let serviceProc: ChildProcess | null = null;
  let doctorHangs = false;
  let nervousPid: number | undefined;
  const server = createServer((req, res) => {
    if (active && doctorHangs) return; // B-135: a busy NERV that does not answer in time
    if (!active) {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        base: { id: 'LINUX-01' },
        build: { commit: execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() },
        database: { quick_check: 'ok' },
        processes: { nervous: nervousPid ?? serviceProc?.pid, brain: process.pid, brainAlive: true },
        models: {},
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port, base: { id: 'LINUX-01', name: 'Linux Base' } }), {
    mode: 0o600,
  });

  const nodeBin = join(root, 'node-bin');
  writeFileSync(nodeBin, `#!/bin/sh\necho ${process.version}\n`, { mode: 0o755 });

  const context: ServiceContext = {
    userHome,
    home,
    source,
    node: nodeBin,
    uid: process.getuid!(),
  };

  let sessionAvailable = true;
  let failBuild = false;
  const systemctlCalls: string[][] = [];
  const loginctlCalls: string[][] = [];

  const run = async (
    program: string,
    args: string[],
    cwd?: string,
  ): Promise<{ status: number; out: string; err: string }> => {
    if (program === 'loginctl') {
      loginctlCalls.push(args);
      return { status: 1, out: '', err: 'unexpected loginctl' };
    }
    if (program === 'systemctl') {
      systemctlCalls.push(args);
      if (args[0] !== '--user') {
        return { status: 1, out: '', err: 'system-wide systemctl is forbidden' };
      }
      if (args[1] === 'show-environment') {
        return sessionAvailable
          ? { status: 0, out: 'PATH=/usr/bin', err: '' }
          : { status: 1, out: '', err: 'Failed to connect to bus' };
      }
      if (args[1] === 'daemon-reload') {
        return { status: 0, out: '', err: '' };
      }
      if (args[1] === 'enable' && args[2] === '--now' && args[3] === 'nerv.service') {
        registered = true;
        active = true;
        serviceProc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
        return { status: 0, out: '', err: '' };
      }
      if (args[1] === 'disable' && args[2] === '--now' && args[3] === 'nerv.service') {
        registered = false;
        active = false;
        if (serviceProc && !serviceProc.killed) {
          serviceProc.kill('SIGKILL');
          await new Promise<void>((resolve) => serviceProc!.once('exit', () => resolve()));
        }
        serviceProc = null;
        return { status: 0, out: '', err: '' };
      }
      if (args[1] === 'show') {
        const unit = args[args.length - 1];
        // B-086: like real systemd, a unit whose file exists is loaded (and disabled) before `enable`.
        const unitFile = join(
          process.env.XDG_CONFIG_HOME || join(context.userHome, '.config'),
          'systemd/user/nerv.service',
        );
        // A running unit stays loaded whatever its file state (B-086-T02).
        if (unit !== 'nerv.service' || !(registered || active || existsSync(unitFile))) {
          return { status: 0, out: 'LoadState=not-found\n', err: '' };
        }
        return {
          status: 0,
          out: [
            'LoadState=loaded',
            `UnitFileState=${registered ? 'enabled' : 'disabled'}`,
            `ActiveState=${active ? (activeStateOverride ?? 'active') : 'inactive'}`,
            `SubState=${active ? 'running' : 'dead'}`,
            `MainPID=${active && serviceProc?.pid ? serviceProc.pid : 0}`,
            `ExecStart=${execStartOverride ?? `${context.node} ${join(context.source, 'src/cli.ts')} serve`}`,
            `WorkingDirectory=${context.source}`,
            `Environment=NERV_HOME=${context.home}`,
          ].join('\n'),
          err: '',
        };
      }
      return { status: 1, out: '', err: 'unsupported systemctl call' };
    }
    if (program === 'ps') {
      return {
        status: 0,
        out: serviceProc && nervousPid ? `${nervousPid} ${serviceProc.pid} node node nervous\n` : '',
        err: '',
      };
    }
    if (program === 'git') {
      try {
        const out = execFileSync('git', args, { cwd, encoding: 'utf8' });
        return { status: 0, out, err: '' };
      } catch (e) {
        return { status: 1, out: '', err: e instanceof Error ? e.message : 'git error' };
      }
    }
    if (program === 'tar') {
      try {
        const out = execFileSync('tar', args, { cwd, encoding: 'utf8' });
        return { status: 0, out, err: '' };
      } catch (e) {
        return { status: 1, out: '', err: e instanceof Error ? e.message : 'tar error' };
      }
    }
    if (program === 'npm') {
      if (failBuild && args.includes('build')) return { status: 1, out: '', err: 'build failed' };
      return { status: 0, out: '', err: '' };
    }
    if (program === context.node) {
      if (args.includes('--version')) return { status: 0, out: process.version + '\n', err: '' };
      try {
        const out = execFileSync(process.execPath, args, { cwd, encoding: 'utf8' });
        return { status: 0, out, err: '' };
      } catch (e) {
        return { status: 1, out: '', err: e instanceof Error ? e.message : 'node error' };
      }
    }
    return { status: 1, out: '', err: 'unexpected command' };
  };

  const host = linuxServiceAdapter(context, run, unitPath, doctor);
  return {
    root,
    context,
    unitPath,
    host,
    systemctlCalls,
    loginctlCalls,
    /** B-135: the running service's doctor stops answering. */
    setDoctorHangs: (hangs: boolean) => {
      doctorHangs = hangs;
    },
    /** B-589: the service runs as another process. */
    setNervousPid: (pid: number) => {
      nervousPid = pid;
    },
    setSession: (ok: boolean) => {
      sessionAvailable = ok;
    },
    setFailBuild: (fail: boolean) => {
      failBuild = fail;
    },
    /** `systemctl --user disable` without --now: the unit file is disabled, the service keeps running (B-086-T02). */
    disableOnly: () => {
      registered = false;
    },
    /** A running unit's ActiveState other than `active`, such as `activating` or `reloading` (B-086-T04). */
    setActiveState: (state: string) => {
      activeStateOverride = state;
    },
    /** The loaded unit runs another program than NERV's `serve` (B-086-T04). */
    setExecStart: (execStart: string) => {
      execStartOverride = execStart;
    },
    close: async () => {
      if (serviceProc && !serviceProc.killed) serviceProc.kill('SIGKILL');
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test(
  'F-005-T10: Linux user-service adapter installs, stops and uninstalls via systemd --user without linger or system-wide systemctl',
  supported,
  async () => {
    const env = await makeLinuxEnv();
    try {
      assert.deepEqual(serviceReceipt(env.host, 'a'.repeat(64)), { state: 'absent' });
      const installPlan = await planService(env.host, 'install');
      assert.equal(installPlan.kind, 'linux-service');
      assert.deepEqual(installPlan.blockers, []);

      const installed = await applyService(env.host, installPlan, installPlan.digest);
      assert.equal(installed.state, 'completed');
      assert.equal(installed.resource, `user-service:${env.context.uid}:linux`);
      assert.equal(
        readFileSync(env.unitPath, 'utf8'),
        renderService('linux', env.context.home, env.context.source, env.context.node),
      );
      assert.equal(await env.host.authorizedStart!(installPlan), false);

      // Replay must be cached and must not re-register.
      const callsBeforeReplay = env.systemctlCalls.length;
      assert.deepEqual(await applyService(env.host, installPlan, installPlan.digest), installed);
      assert.equal(env.systemctlCalls.length, callsBeforeReplay);

      const stopPlan = await planService(env.host, 'stop');
      assert.deepEqual(stopPlan.blockers, []);
      const stopped = await applyService(env.host, stopPlan, stopPlan.digest);
      assert.equal(stopped.state, 'completed');

      const uninstallPlan = await planService(env.host, 'uninstall');
      assert.deepEqual(uninstallPlan.blockers, []);
      const removed = await applyService(env.host, uninstallPlan, uninstallPlan.digest);
      assert.equal(removed.state, 'completed');
      assert.equal(existsSync(env.unitPath), false);

      assert.equal(env.loginctlCalls.length, 0);
      assert.ok(env.systemctlCalls.every((args) => args[0] === '--user'));
      assert.ok(!env.systemctlCalls.some((args) => args.join(' ').includes('linger')));
    } finally {
      await env.close();
    }
  },
);

test(
  'F-005-T10: Linux user-service adapter blocks missing systemd --user session and foreign unit files',
  supported,
  async () => {
    const env = await makeLinuxEnv();
    try {
      env.setSession(false);
      const noSessionPlan = await planService(env.host, 'install');
      assert.ok(noSessionPlan.blockers.some((b) => /user service session/i.test(b)));

      env.setSession(true);
      mkdirSync(join(env.root, '.config/systemd/user'), { recursive: true, mode: 0o700 });
      writeFileSync(env.unitPath, '[Unit]\nDescription=Foreign\n', { mode: 0o600 });
      const foreignPlan = await planService(env.host, 'install');
      assert.ok(foreignPlan.blockers.some((b) => /ownership|absent/i.test(b)));
    } finally {
      await env.close();
    }
  },
);

test('F-005-T10: linuxServiceHost refuses non-Linux or additional profiles', () => {
  if (process.platform !== 'linux') {
    assert.throws(() => linuxServiceHost('/tmp/.nerv'), /Linux/);
  } else {
    assert.throws(() => linuxServiceHost('/tmp/other-profile'), /additional or legacy/);
  }
});

test('F-005-T25: Linux update and recovery (backup, rehearsal, checkout, refusal and release)', supported, async () => {
  const env = await makeLinuxEnv();
  try {
    const gitSync = (...args: string[]) =>
      execFileSync('git', ['-C', env.context.source, ...args], { encoding: 'utf8' }).trim();
    const readerScript = (raiseSchema: boolean) =>
      `import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.argv[2]);
try {
  ${raiseSchema ? `db.exec('PRAGMA user_version = ${SERVICE_READER_SCHEMA + 1};');` : `db.prepare('SELECT count(*) FROM worker_jobs').get();`}
} finally { db.close(); }\n`;
    writeFileSync(join(env.context.source, 'src/upgrade-reader.ts'), readerScript(false));
    gitSync('add', '-A');
    gitSync('commit', '-m', 'base with reader');
    const rev1 = gitSync('rev-parse', 'HEAD');

    writeFileSync(join(env.context.source, 'src/cli.ts'), 'export const v = 2;\n');
    gitSync('add', 'src/cli.ts');
    gitSync('commit', '-m', 'v2');
    const rev2 = gitSync('rev-parse', 'HEAD');

    writeFileSync(join(env.context.source, 'src/upgrade-reader.ts'), readerScript(true));
    gitSync('add', 'src/upgrade-reader.ts');
    gitSync('commit', '-m', 'schema raise');
    const revSchema = gitSync('rev-parse', 'HEAD');

    gitSync('checkout', '-q', rev1);

    const installPlan = await planService(env.host, 'install');
    await applyService(env.host, installPlan, installPlan.digest);
    const stopPlan = await planService(env.host, 'stop');
    await applyService(env.host, stopPlan, stopPlan.digest);

    // 1. Successful update
    const updatePlan = await planService(env.host, 'update', rev2);
    assert.deepEqual(updatePlan.blockers, []);
    const updateReceipt = await applyService(env.host, updatePlan, updatePlan.digest);
    assert.equal(updateReceipt.state, 'completed');
    assert.equal(gitSync('rev-parse', 'HEAD'), rev2);
    assert.ok(
      existsSync(join(env.context.userHome, '.nerv-lifecycle', 'backups', updatePlan.digest, 'database.sqlite')),
    );
    assert.deepEqual(updateReceipt.rehearsal?.blockers, []);

    // 2. Refused update on schema raise
    const stop2 = await planService(env.host, 'stop');
    await applyService(env.host, stop2, stop2.digest);
    const schemaPlan = await planService(env.host, 'update', revSchema);
    const schemaReceipt = await applyService(env.host, schemaPlan, schemaPlan.digest);
    assert.equal(schemaReceipt.state, 'refused');
    assert.equal(gitSync('rev-parse', 'HEAD'), rev2);

    // 3. Failed build leaves uncertain receipt with Linux recovery steps and releaseObservedService clears it
    gitSync('checkout', '-q', rev1);
    env.setFailBuild(true);
    const failPlan = await planService(env.host, 'update', rev2);
    await assert.rejects(
      () => applyService(env.host, failPlan, failPlan.digest),
      /Service build did not confirm completion/,
    );
    const failReceipt = serviceReceipt(env.host, failPlan.digest);
    assert.ok('digest' in failReceipt && failReceipt.state === 'uncertain');
    assert.ok(failReceipt.recovery?.some((s) => s.includes('systemctl --user status nerv.service')));
    const jdb = new DatabaseSync(join(env.context.userHome, '.nerv-lifecycle', 'journal.sqlite'));
    try {
      const updated = { ...failReceipt, pid: 999999 };
      jdb.prepare('UPDATE operations SET receipt=? WHERE digest=?').run(JSON.stringify(updated), failReceipt.digest);
      jdb.prepare('UPDATE resource SET pid=? WHERE id=1').run(999999);
    } finally {
      jdb.close();
    }
    const released = await releaseObservedService(
      env.host,
      { ...failReceipt, pid: 999999 },
      {
        digest: failReceipt.digest,
        resource: failReceipt.resource,
        fence: failReceipt.fence,
        nonce: failReceipt.nonce,
        handlerStopped: true,
        descendantsStopped: true,
        operatorConfirmed: true,
        reason: 'Verified systemd user unit inactive and restored previous checkout',
      },
    );
    assert.equal(released.state, 'released');
  } finally {
    await env.close();
  }
});

test(
  "B-086-T02: a matching unit that is disabled but still active stays NERV's, so a fenced stop recovers it",
  supported,
  async () => {
    const env = await makeLinuxEnv();
    try {
      const installPlan = await planService(env.host, 'install');
      assert.equal((await applyService(env.host, installPlan, installPlan.digest)).state, 'completed');
      env.disableOnly();
      const stopPlan = await planService(env.host, 'stop');
      assert.deepEqual(stopPlan.blockers, [], 'disabled but active reads as owned');
      const stopped = await applyService(env.host, stopPlan, stopPlan.digest);
      assert.equal(stopped.state, 'completed');
      assert.ok(
        env.systemctlCalls.some((a) => a.join(' ') === '--user disable --now nerv.service'),
        'the stop disables and stops it',
      );
      const after = await planService(env.host, 'start');
      assert.deepEqual(after.blockers, [], 'a loaded, disabled, inactive matching unit still reads absent');
    } finally {
      await env.close();
    }
  },
);

for (const state of ['activating', 'reloading']) {
  test(
    `B-086-T04: a matching, disabled unit that is ${state} reads as NERV's, but its runtime is unknown so nothing acts on it`,
    supported,
    async () => {
      const env = await makeLinuxEnv();
      try {
        const installPlan = await planService(env.host, 'install');
        assert.equal((await applyService(env.host, installPlan, installPlan.digest)).state, 'completed');
        env.disableOnly();
        env.setActiveState(state);
        const stopPlan = await planService(env.host, 'stop');
        assert.equal(stopPlan.before.registration, 'owned', `a ${state} unit still counts as registered`);
        assert.equal(stopPlan.before.runtime, 'unknown', `a ${state} unit is not a running NERV`);
        assert.notDeepEqual(stopPlan.blockers, [], 'no fenced stop of a unit in transition');
      } finally {
        await env.close();
      }
    },
  );
}

test(
  'B-086-T04: a disabled, running unit that runs another program reads as foreign and the stop is blocked',
  supported,
  async () => {
    const env = await makeLinuxEnv();
    try {
      const installPlan = await planService(env.host, 'install');
      assert.equal((await applyService(env.host, installPlan, installPlan.digest)).state, 'completed');
      env.disableOnly();
      env.setExecStart('/usr/bin/python3 /opt/other/app.py');
      const stopPlan = await planService(env.host, 'stop');
      assert.equal(stopPlan.before.registration, 'foreign');
      assert.notDeepEqual(stopPlan.blockers, [], 'a foreign unit is never stopped');
      assert.ok(
        !env.systemctlCalls.some((a) => a.includes('disable') && a.includes('--now')),
        'only the install touched systemd; nothing was disabled',
      );
    } finally {
      await env.close();
    }
  },
);

test(
  'B-135: a running Linux service whose doctor does not answer is named as such, not as ownership',
  supported,
  async () => {
    const env = await makeLinuxEnv({ timeoutMs: 300, attempts: 2 });
    try {
      const installPlan = await planService(env.host, 'install');
      assert.equal((await applyService(env.host, installPlan, installPlan.digest)).state, 'completed');
      env.setDoctorHangs(true);
      const stopPlan = await planService(env.host, 'stop');
      assert.equal(stopPlan.before.runtime, 'unknown', 'an unanswered runtime is never treated as owned');
      const why = stopPlan.blockers.join(' ');
      assert.match(why, /did not answer its health check within 0\.3 s \(2 attempts/);
      assert.doesNotMatch(why, /ownership is unknown/);
      env.setDoctorHangs(false);
      assert.deepEqual((await planService(env.host, 'stop')).blockers, []);
    } finally {
      await env.close();
    }
  },
);

test(
  'B-270-T01: a running coding-agent (EVA) job refuses the stop and nerv update, naming the job and how to retry',
  supported,
  async () => {
    const env = await makeLinuxEnv();
    const db = new DatabaseSync(join(env.context.home, 'nerv.sqlite'));
    try {
      const installPlan = await planService(env.host, 'install');
      assert.equal((await applyService(env.host, installPlan, installPlan.digest)).state, 'completed');
      const jobs = new EvaJobs(db);
      jobs.begin({ id: 'job-neutral-1', sortieId: 'S-NEUTRAL', key: 'worktree:neutral', hash: 'neutral' });

      const stopPlan = await planService(env.host, 'stop');
      const refusal = stopPlan.blockers.find((b) => b.includes('job-neutral-1'));
      assert.ok(refusal, JSON.stringify(stopPlan.blockers));
      assert.match(refusal, /nerv eva jobs/);
      assert.match(refusal, /nerv update/);

      // nerv update refuses before stopping anything: the service stays registered and running.
      const head = execFileSync('git', ['-C', env.context.source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const git = async (args: string[]) => {
        const ok = (out = '') => ({ status: 0, out, err: '' });
        if (args[0] === 'rev-parse') return ok(head);
        if (args[0] === 'ls-remote') return ok(`${'b'.repeat(40)}\trefs/heads/main`);
        if (args[0] === 'cat-file' || args[0] === 'fetch') return ok();
        if (args[0] === 'merge-base') return { status: 1, out: '', err: 'no' };
        if (args[0] === 'rev-list') return ok('1');
        throw Error('unexpected git ' + args.join(' '));
      };
      const report = await nervUpdate({ host: env.host, git }, { check: false });
      assert.equal(report.ok, false);
      const text = report.lines.join('\n');
      assert.match(text, /Outcome: refused/);
      assert.match(text, /job-neutral-1/);
      assert.match(text, /Nothing was stopped/);
      assert.ok(!env.systemctlCalls.some((a) => a.includes('disable')), 'nothing was stopped');
      assert.equal((await env.host.inspect()).registration, 'owned');

      jobs.finish('job-neutral-1', 'completed');
      assert.deepEqual((await planService(env.host, 'stop')).blockers, [], 'once the job ended, the stop is allowed');
    } finally {
      db.close();
      await env.close();
    }
  },
);

test(
  'B-270-T01: a coding-agent job that starts after the stop was accepted refuses the stop before anything is stopped',
  supported,
  async () => {
    const env = await makeLinuxEnv();
    const db = new DatabaseSync(join(env.context.home, 'nerv.sqlite'));
    try {
      const installPlan = await planService(env.host, 'install');
      assert.equal((await applyService(env.host, installPlan, installPlan.digest)).state, 'completed');
      const jobs = new EvaJobs(db);
      const head = execFileSync('git', ['-C', env.context.source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const git = async (args: string[]) => {
        const ok = (out = '') => ({ status: 0, out, err: '' });
        if (args[0] === 'rev-parse') return ok(head);
        if (args[0] === 'ls-remote') return ok(`${'b'.repeat(40)}\trefs/heads/main`);
        if (args[0] === 'cat-file' || args[0] === 'fetch') return ok();
        if (args[0] === 'merge-base') return { status: 1, out: '', err: 'no' };
        if (args[0] === 'rev-list') return ok('1');
        throw Error('unexpected git ' + args.join(' '));
      };
      let stopDigest = '',
        previews = 0;
      const report = await nervUpdate(
        {
          host: env.host,
          git,
          // The update's own preview passes; the job starts in the gap between the stop's acceptance and its step.
          plan: async (host, action, next) => {
            const plan = await planService(host, action, next);
            return action === 'update' && !previews++
              ? { ...plan, blockers: plan.blockers.filter((b) => /Stop the/.test(b)) }
              : plan;
          },
          applyPlan: (host, plan, confirm) => {
            if (plan.action === 'stop') stopDigest = plan.digest;
            return applyService(host, plan, confirm, (step) => {
              // F-226-T01: the update's drain makes EvaJobs.begin refuse this job, so the late start comes from an
              // older service without the gate, written straight to the table; the stop must still refuse.
              if (step === 'accepted')
                db.prepare(
                  "INSERT INTO eva_jobs(id,sortie_id,lock_key,hash,state,started) VALUES(?,?,?,?,'running',?)",
                ).run('job-late-neutral', 'S-NEUTRAL', 'worktree:neutral', 'neutral', new Date().toISOString());
            });
          },
        },
        { check: false },
      );
      assert.equal(report.ok, false);
      const text = report.lines.join('\n');
      assert.match(text, /Outcome: refused/);
      assert.match(text, /job-late-neutral/);
      assert.match(text, /nerv eva jobs/);
      assert.ok(!env.systemctlCalls.some((a) => a.includes('disable')), 'nothing was stopped');
      assert.equal((await env.host.inspect()).registration, 'owned');
      assert.equal(serviceReceipt(env.host, stopDigest).state, 'refused');

      jobs.finish('job-late-neutral', 'completed');
      assert.deepEqual((await planService(env.host, 'stop')).blockers, [], 'the refused stop released its claim');
    } finally {
      db.close();
      await env.close();
    }
  },
);

for (const changed of [false, true])
  test(
    `B-589: a busy Linux service that misses the final look ${changed ? 'and runs as another process ends uncertain' : 'is asked again'}`,
    supported,
    async () => {
      const env = await makeLinuxEnv({ timeoutMs: 100, attempts: 1 });
      try {
        env.setNervousPid(9999998);
        const health = env.host.health!;
        env.host.finalCheck = { deadlineMs: 5000, intervalMs: 10 };
        env.host.health = async (p) => {
          const h = await health(p);
          env.setDoctorHangs(true);
          if (changed) env.setNervousPid(8888888);
          setTimeout(() => env.setDoctorHangs(false), 250);
          return h;
        };
        const plan = await planService(env.host, 'install');
        const applied = applyService(env.host, plan, plan.digest);
        if (changed) await assert.rejects(applied, /process of the health check is gone \(pid 9999998\)/);
        else assert.equal((await applied).state, 'completed');
      } finally {
        await env.close();
      }
    },
  );

test(
  'B-589-T02: an uncertain update is confirmed through the Linux adapter, for the same process only',
  supported,
  async () => {
    const env = await makeLinuxEnv();
    try {
      env.setNervousPid(9999998);
      const plan = await planService(env.host, 'install');
      assert.equal((await applyService(env.host, plan, plan.digest)).state, 'completed');
      await confirmsOnlyTheSameProcess(env.host, env.setNervousPid);
    } finally {
      await env.close();
    }
  },
);

test(
  'B-619: Linux systemctl stop reports a hand-started NERV, waits briefly for stop, else stays quiet',
  { skip: process.platform !== 'linux' || process.getuid?.() === 0 },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-linux-stop-hand-')));
    const { PATH, XDG_CONFIG_HOME } = process.env;
    const token = 'l'.repeat(32);
    let onStatus: (() => void) | undefined;
    let closed = false;
    const server = createServer((req, res) => {
      if (req.url === '/api/status' && req.headers.authorization === `Bearer ${token}`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ name: 'NERV Agency' }));
        onStatus?.();
        return;
      }
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Authentication required.' }));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const port = (server.address() as { port: number }).port;
    const closeServer = async () => {
      if (closed) return;
      closed = true;
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    };
    t.after(async () => {
      if (PATH === undefined) delete process.env.PATH;
      else process.env.PATH = PATH;
      if (XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = XDG_CONFIG_HOME;
      await closeServer();
      rmSync(root, { recursive: true, force: true });
    });

    const home = join(root, '.nerv');
    const unitDir = join(root, '.config/systemd/user');
    mkdirSync(home, { recursive: true, mode: 0o700 });
    mkdirSync(unitDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(unitDir, 'nerv.service'), '[Unit]\nDescription=Invented\n');
    writeFileSync(join(home, 'config.json'), JSON.stringify({ port }));
    writeFileSync(join(home, 'token'), token + '\n', { mode: 0o600 });
    writeFileSync(join(root, 'systemctl'), `#!/bin/sh\necho "$*" >> '${root}/asked'\nexit 0\n`, { mode: 0o755 });
    process.env.PATH = `${root}:${PATH ?? ''}`;
    process.env.XDG_CONFIG_HOME = join(root, '.config');

    const noopEnds = { before: async () => {}, after: async () => {} };
    const said: string[] = [];

    // 1. Hand-started NERV still answers after systemctl --user stop.
    const stillUp = await serviceCommand('stop', home, undefined, {}, noopEnds, {
      deadlineMs: 120,
      intervalMs: 20,
      say: (line) => void said.push(line),
    });
    assert.equal(stillUp, false);
    assert.deepEqual(said, [HAND_STARTED_RUNNING]);
    assert.equal(readFileSync(join(root, 'asked'), 'utf8').trim(), '--user stop nerv.service');
    const headers = { authorization: `Bearer ${token}` };
    const check = await fetch(`http://127.0.0.1:${port}/api/status`, { headers });
    assert.equal(check.status, 200);
    await check.body?.cancel();

    // 2. Service finishes stopping a moment later: no line printed.
    onStatus = () => {
      onStatus = undefined;
      void closeServer();
    };
    said.length = 0;
    const stoppedSoon = await serviceCommand('stop', home, undefined, {}, noopEnds, {
      deadlineMs: 2000,
      intervalMs: 20,
      say: (line) => void said.push(line),
    });
    assert.equal(stoppedSoon, true);
    assert.equal(said.length, 0);

    // 3. Nothing runs: no line printed.
    said.length = 0;
    const nothing = await serviceCommand('stop', home, undefined, {}, noopEnds, {
      deadlineMs: 2000,
      intervalMs: 20,
      say: (line) => void said.push(line),
    });
    assert.equal(nothing, true);
    assert.equal(said.length, 0);
  },
);
