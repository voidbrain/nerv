import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { confirmsOnlyTheSameProcess, lifecycleHeld } from './uncertain-update.ts';
import { nervUpdate } from '../src/nerv-update.ts';
import { serviceFixture } from './mac-service-fixture.ts';
import {
  applyService,
  command,
  macServiceAdapter,
  planService,
  serviceReceipt,
  type DoctorProbeOptions,
  type ServiceContext,
  type ServiceReceipt,
} from '../src/node-lifecycle-execution.ts';
import { renderService } from '../src/service.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const PREV = 'a'.repeat(40);
const NEXT = 'b'.repeat(40);

/** B-364: a short start-up deadline for the fixture, each doctor try bounded. */
const STARTUP = { deadlineMs: 2000, timeoutMs: 200, intervalMs: 20 };
const healthy = (revision: string) => ({
  status: 200,
  body: {
    base: { id: 'BASE-01' },
    build: { commit: revision },
    database: { quick_check: 'ok' },
    processes: { nervous: 9999998, brain: 9999997, brainAlive: true },
    models: { misato: 'neutral-local' },
  },
});

/** B-362: 800 neutral leaked test processes with long arguments, more than 1 MB in all. */
const LEAKED_PROCESSES = Array.from(
  { length: 800 },
  (_, i) =>
    `${8000000 + i} 1 node /usr/local/bin/node /var/folders/neutral/T/nerv-timing-${i}/hung.test.mjs ${'x'.repeat(1400)}\n`,
).join('');

async function adapterFixture(
  doctorFor: (revision: string, callCount: number) => { status: number; body: unknown } | 'hang',
  options: { leakedProcesses?: boolean; nervousPid?: () => number; probe?: DoctorProbeOptions } = {},
) {
  const f = serviceFixture();
  const c: ServiceContext = { ...f.host.context, node: join(f.directory, 'neutral-node') };
  writeFileSync(c.node, 'Neutral command-adapter executable metadata', { mode: 0o700 });
  writeFileSync(join(c.source, 'package.json'), JSON.stringify({ name: 'nerv-agency', engines: { node: '>=24.0.0' } }));
  mkdirSync(join(c.source, 'src'), { recursive: true });
  writeFileSync(join(c.source, 'src/cli.ts'), '// Neutral CLI\n');
  let revision = PREV;
  let registered = false;
  let doctorCalls = 0;
  // B-060: one server on a port the kernel chose, held for the whole test; a stopped service drops connections
  // instead of closing the port, so no other socket can take it between a stop and the next start.
  const server: Server = createServer((req, res) => {
    if (!registered) {
      req.socket.destroy();
      return;
    }
    doctorCalls++;
    const reply = doctorFor(revision, doctorCalls);
    // B-364: a doctor still warming up never answers this request.
    if (reply === 'hang') return;
    res.statusCode = reply.status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(reply.body));
  });
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', done);
  });
  const port = (server.address() as AddressInfo).port;
  const keys = generateKeyPairSync('ed25519');
  const pubBase64 = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  writeFileSync(
    join(c.home, 'config.json'),
    JSON.stringify({
      port,
      base: { id: 'BASE-01', name: 'Neutral fixture' },
      kaji: { root: pubBase64, rootBinding: true },
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(c.home, 'token'), 'c'.repeat(32), { mode: 0o600 });
  writeFileSync(join(c.home, 'base-key'), keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  writeFileSync(join(c.home, 'base.pub'), pubBase64, {
    mode: 0o644,
  });
  const db = new DatabaseSync(f.data);
  try {
    db.exec(
      'PRAGMA user_version=6;' +
        'CREATE TABLE IF NOT EXISTS worker_jobs(id TEXT PRIMARY KEY, state TEXT);' +
        'CREATE TABLE IF NOT EXISTS kaji_outbox(id TEXT PRIMARY KEY, done TEXT);' +
        'CREATE TABLE IF NOT EXISTS worker_legacy_outbox(id TEXT PRIMARY KEY, state TEXT);',
    );
  } finally {
    db.close();
  }
  const plist = renderService('darwin', c.home, c.source, c.node);
  const manager = () =>
    [
      'gui/' + c.uid + '/io.nerv.agent = {',
      '\tstate = running',
      '\tpid = 9999999',
      '\tpath = ' + f.definition,
      '\tprogram = ' + c.node,
      '\tworking directory = ' + c.source,
      '\targuments = {',
      '\t\t' + c.node,
      '\t\t--use-system-ca',
      '\t\t' + join(c.source, 'src/cli.ts'),
      '\t\tserve',
      '\t}',
      '\tenvironment = {',
      '\t\tNERV_HOME => ' + c.home,
      '\t}',
      '}',
    ].join('\n');
  const psList = join(f.directory, 'ps-list.txt'),
    fakePs = join(f.directory, 'fake-ps');
  writeFileSync(fakePs, `#!/bin/sh\nexec /bin/cat '${psList}'\n`);
  chmodSync(fakePs, 0o700);
  const run = async (...[program, args, ...rest]: Parameters<typeof command>) => {
    if (program === 'git') {
      const op = args[2];
      if (op === 'checkout') revision = args.at(-1)!;
      return {
        status: 0,
        err: '',
        out:
          op === 'rev-parse'
            ? revision
            : op === 'remote'
              ? 'https://github.com/voidbrain/nerv.git'
              : op === 'diff'
                ? 'README.md\0'
                : op === 'cat-file'
                  ? 'commit'
                  : '',
      };
    }
    if (program === 'ps') {
      const out = registered
        ? '9999999 1 node ' +
          c.node +
          ' ' +
          join(c.source, 'src/cli.ts') +
          ` serve\n${options.nervousPid?.() ?? 9999998} 9999999 node ` +
          c.node +
          ' ' +
          join(c.source, 'src/nervous-process.ts')
        : '';
      if (!options.leakedProcesses) return { status: 0, err: '', out };
      // B-362: a real child printing the list through the production command runner and its output bound.
      writeFileSync(psList, LEAKED_PROCESSES + out + '\n');
      return command(fakePs, args, ...rest);
    }
    if (program === c.node) return { status: 0, err: '', out: 'v24.0.0\n' };
    if (program === 'npm' || program === 'tar') return { status: 0, err: '', out: '' };
    if (program !== 'launchctl') throw Error('Unexpected program: ' + program);
    if (args[0] === 'print') {
      if (args[1] === 'gui/' + c.uid) return { status: 0, err: '', out: 'Neutral GUI session' };
      return registered && args[1]?.endsWith('/io.nerv.agent')
        ? { status: 0, err: '', out: manager() }
        : { status: 113, err: 'Could not find service', out: '' };
    }
    if (args[0] === 'bootstrap') {
      registered = true;
      return { status: 0, err: '', out: '' };
    }
    registered = false;
    server.closeAllConnections();
    return { status: 0, err: '', out: '' };
  };
  const host = macServiceAdapter(c, run, options.probe, STARTUP);
  mkdirSync(join(c.source, 'dist/web/browser'), { recursive: true });
  writeFileSync(join(c.source, 'dist/web/browser/index.html'), '<!doctype html>');
  writeFileSync(f.definition, plist, { mode: 0o600 });
  return {
    host,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      f.close();
    },
  };
}

test('F-005-T14: update records after-start health check in receipt when service is healthy', supported, async () => {
  const f = await adapterFixture((revision) => ({
    status: 200,
    body: {
      base: { id: 'BASE-01' },
      build: { commit: revision },
      database: { quick_check: 'ok' },
      processes: { nervous: 9999998, brain: 9999997, brainAlive: true },
      models: { misato: 'neutral-local' },
    },
  }));
  try {
    const plan = await planService(f.host, 'update', NEXT);
    assert.deepEqual(plan.blockers, []);
    const receipt = await applyService(f.host, plan, plan.digest);
    assert.equal(receipt.state, 'completed');
    assert.equal(receipt.recovery, undefined);
    assert.ok(receipt.health);
    assert.equal(receipt.health.ok, true);
    assert.equal(receipt.health.commit, NEXT);
    assert.equal(receipt.health.baseId, 'BASE-01');
    assert.equal(receipt.health.database, 'ok');
    assert.equal(receipt.health.nervous, true);
    assert.equal(receipt.health.brain, true);
    assert.deepEqual(receipt.health.failures, []);
    assert.ok(Number.isFinite(Date.parse(receipt.health.checkedAt)));
    assert.deepEqual(serviceReceipt(f.host, plan.digest), receipt);
  } finally {
    await f.close();
  }
});

test('B-362: an update passes its process check when the process list is over 1 MB', supported, async () => {
  assert.ok(Buffer.byteLength(LEAKED_PROCESSES) > 1048576);
  const f = await adapterFixture(
    (revision) => ({
      status: 200,
      body: {
        base: { id: 'BASE-01' },
        build: { commit: revision },
        database: { quick_check: 'ok' },
        processes: { nervous: 9999998, brain: 9999997, brainAlive: true },
        models: { misato: 'neutral-local' },
      },
    }),
    { leakedProcesses: true },
  );
  try {
    const plan = await planService(f.host, 'update', NEXT);
    assert.deepEqual(plan.blockers, []);
    assert.deepEqual(plan.before.pids, []);
    const receipt = await applyService(f.host, plan, plan.digest);
    assert.equal(receipt.state, 'completed');
    const after = await f.host.inspect();
    assert.deepEqual(after.pids, [9999998, 9999999]);
    assert.equal(after.runtime, 'owned');
  } finally {
    await f.close();
  }
});

// B-364-T03: call 1 is the start step's inspection; the post-start health check asks from call 2, and the verify step
// inspects only after it.
test('B-364: the post-start check waits for a doctor that answers after 3 slow tries', supported, async () => {
  const f = await adapterFixture((revision, call) => (call >= 2 && call <= 4 ? 'hang' : healthy(revision)));
  try {
    const plan = await planService(f.host, 'update', NEXT);
    const receipt = await applyService(f.host, plan, plan.digest);
    assert.equal(receipt.state, 'completed');
    assert.equal(receipt.health?.ok, true);
    assert.equal(receipt.health?.commit, NEXT);
    assert.ok(receipt.health!.waitedMs >= 3 * STARTUP.timeoutMs, String(receipt.health!.waitedMs));
  } finally {
    await f.close();
  }
});

test('B-364: a doctor that never answers leaves the update uncertain and names the wait', supported, async () => {
  const f = await adapterFixture((revision, call) => (call >= 2 ? 'hang' : healthy(revision)));
  try {
    const plan = await planService(f.host, 'update', NEXT);
    await assert.rejects(applyService(f.host, plan, plan.digest), /no healthy answer within 2\.0 s \(\d+ tries\)/);
    const receipt = serviceReceipt(f.host, plan.digest) as ServiceReceipt;
    assert.equal(receipt.state, 'uncertain');
    assert.equal(receipt.health?.ok, false);
    assert.ok(receipt.health!.waitedMs >= STARTUP.deadlineMs, String(receipt.health!.waitedMs));
  } finally {
    await f.close();
  }
});

test('B-364: another build answering after the start ends the wait at once', supported, async () => {
  const f = await adapterFixture((revision, call) => (call >= 2 ? healthy(PREV) : healthy(revision)));
  try {
    const plan = await planService(f.host, 'update', NEXT);
    await assert.rejects(applyService(f.host, plan, plan.digest), /build commit/);
    const receipt = serviceReceipt(f.host, plan.digest) as ServiceReceipt;
    assert.equal(receipt.state, 'uncertain');
    assert.ok(receipt.health!.waitedMs < STARTUP.deadlineMs, String(receipt.health!.waitedMs));
    assert.ok(!receipt.health!.failures.some((m) => m.includes('no healthy answer')));
  } finally {
    await f.close();
  }
});

test('B-362: a filtered line that never ends still counts against the bound', supported, async () => {
  const f = serviceFixture();
  try {
    const endless = join(f.directory, 'endless');
    writeFileSync(
      endless,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} -e 'process.stdout.write("z".repeat(2100000))'\n`,
    );
    chmodSync(endless, 0o700);
    await assert.rejects(
      command(endless, [], undefined, undefined, undefined, () => ''),
      /exceeded its bound: .*endless/,
    );
  } finally {
    f.close();
  }
});

test('B-362: a lifecycle command past its output bound names the command', supported, async () => {
  const f = serviceFixture();
  try {
    const noisy = join(f.directory, 'noisy');
    writeFileSync(
      noisy,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} -e 'process.stdout.write("y".repeat(1100000))'\n`,
    );
    chmodSync(noisy, 0o700);
    await assert.rejects(command(noisy, ['--neutral-flag']), (e: Error) => {
      assert.match(e.message, /exceeded its bound/);
      assert.ok(e.message.includes(noisy + ' --neutral-flag'), e.message);
      return true;
    });
  } finally {
    f.close();
  }
});

test(
  'B-060: the fixture service keeps its port even when another socket holds the port it would draw',
  { ...supported, timeout: 20_000 },
  async () => {
    // Another socket holds a port while the fixture runs a stop and a start (B-076: it no longer takes the fixed port
    // 44500, which a CI runner may already use; the fixture's port comes from the kernel since B-060).
    const blocker = createServer();
    await new Promise<void>((done) => blocker.listen(0, '127.0.0.1', done));
    let f: ReturnType<typeof adapterFixture> | undefined;
    try {
      f = adapterFixture((revision) => ({
        status: 200,
        body: {
          base: { id: 'BASE-01' },
          build: { commit: revision },
          database: { quick_check: 'ok' },
          processes: { nervous: 9999998, brain: 9999997, brainAlive: true },
          models: { misato: 'neutral-local' },
        },
      }));
      const host = (await f).host;
      const plan = await planService(host, 'update', NEXT);
      const receipt = await applyService(host, plan, plan.digest);
      assert.equal(receipt.state, 'completed');
    } finally {
      await (await f)?.close();
      await new Promise<void>((done) => blocker.close(() => done()));
    }
  },
);

test(
  'F-005-T14: failed brain, database, nervous or identity check leaves update uncertain with ordered recovery',
  supported,
  async () => {
    const cases: {
      name: string;
      doctor: (revision: string, callCount: number) => { status: number; body: unknown };
      expectFailure: RegExp;
      checkHealth: (receipt: ServiceReceipt) => void;
    }[] = [
      {
        name: 'brain unavailable',
        doctor: (revision) => ({
          status: 200,
          body: {
            base: { id: 'BASE-01' },
            build: { commit: revision },
            database: { quick_check: 'ok' },
            processes: { nervous: 9999998, brain: null, brainAlive: false },
            models: 'brain unavailable',
          },
        }),
        expectFailure: /brain process did not answer/,
        checkHealth: (receipt) => {
          assert.equal(receipt.health?.brain, false);
          assert.equal(receipt.health?.nervous, true);
          assert.equal(receipt.health?.database, 'ok');
        },
      },
      {
        name: 'database integrity failure',
        doctor: (revision) => ({
          status: 200,
          body: {
            base: { id: 'BASE-01' },
            build: { commit: revision },
            database: { quick_check: 'corrupt' },
            processes: { nervous: 9999998, brain: 9999997, brainAlive: true },
            models: { misato: 'neutral-local' },
          },
        }),
        expectFailure: /database quick_check corrupt/,
        checkHealth: (receipt) => {
          assert.equal(receipt.health?.database, 'corrupt');
        },
      },
      {
        name: 'nervous unavailable during verify',
        doctor: (revision, callCount) =>
          callCount <= 1
            ? {
                status: 200,
                body: {
                  base: { id: 'BASE-01' },
                  build: { commit: revision },
                  database: { quick_check: 'ok' },
                  processes: { nervous: 9999998, brain: 9999997, brainAlive: true },
                  models: { misato: 'neutral-local' },
                },
              }
            : { status: 400, body: { error: 'Scheduler unavailable' } },
        expectFailure: /doctor returned HTTP 400/,
        checkHealth: (receipt) => {
          assert.equal(receipt.health?.nervous, false);
        },
      },
      {
        name: 'mismatched build commit during verify',
        doctor: (revision, callCount) => ({
          status: 200,
          body: {
            base: { id: 'BASE-01' },
            build: { commit: callCount <= 1 ? revision : PREV },
            database: { quick_check: 'ok' },
            processes: { nervous: 9999998, brain: 9999997, brainAlive: true },
            models: { misato: 'neutral-local' },
          },
        }),
        expectFailure: /build commit/,
        checkHealth: (receipt) => {
          assert.equal(receipt.health?.commit, PREV);
        },
      },
      {
        name: 'mismatched base identity during verify',
        doctor: (revision, callCount) => ({
          status: 200,
          body: {
            base: { id: callCount <= 1 ? 'BASE-01' : 'FOREIGN-BASE' },
            build: { commit: revision },
            database: { quick_check: 'ok' },
            processes: { nervous: 9999998, brain: 9999997, brainAlive: true },
            models: { misato: 'neutral-local' },
          },
        }),
        expectFailure: /base identity/,
        checkHealth: (receipt) => {
          assert.equal(receipt.health?.baseId, 'FOREIGN-BASE');
        },
      },
    ];

    for (const c of cases) {
      const f = await adapterFixture(c.doctor);
      try {
        const plan = await planService(f.host, 'update', NEXT);
        await assert.rejects(applyService(f.host, plan, plan.digest), c.expectFailure);
        const receipt = serviceReceipt(f.host, plan.digest) as ServiceReceipt;
        assert.equal(receipt.state, 'uncertain', c.name);
        assert.equal(receipt.health?.ok, false, c.name);
        c.checkHealth(receipt);
        assert.ok(Array.isArray(receipt.recovery) && receipt.recovery.length >= 6, c.name);
        // B-589-T02: an update that ended at verify names the check that stops nothing first.
        assert.match(receipt.recovery[0]!, /--confirm-running/, c.name);
        assert.match(receipt.recovery[1]!, /bootout/, c.name);
        assert.match(receipt.recovery[3]!, /lifecycle-release/, c.name);
        assert.match(receipt.recovery[4]!, new RegExp(PREV), c.name);
        assert.match(receipt.recovery[5]!, /start/, c.name);
      } finally {
        await f.close();
      }
    }
  },
);

/**
 * B-589: an update through the real macOS adapter whose doctor answers the health check, then `after` in turn for each
 * final look (the last one stays). `newPid`: after the health check the service runs as another process.
 */
type Look = 'hang' | 'ok' | 'busy' | 'other-build' | number;
async function finalLooks(after: Look[], newPid = false) {
  let looks: number | undefined;
  const nervousPid = () => (newPid && looks !== undefined ? 8888888 : 9999998);
  const f = await adapterFixture(
    (revision) => {
      const answer = healthy(revision);
      answer.body.processes.nervous = nervousPid();
      if (looks === undefined) return answer;
      const now = after[Math.min(looks++, after.length - 1)]!;
      if (now === 'hang') return 'hang';
      if (now === 'busy') return { status: 503, body: { error: 'Process queue is full.', waiting: true } };
      if (typeof now === 'number') return { status: now, body: {} };
      if (now === 'other-build') answer.body.build.commit = 'd'.repeat(40);
      return answer;
    },
    { nervousPid, probe: { timeoutMs: 100, attempts: 1 } },
  );
  f.host.finalCheck = { deadlineMs: 600, intervalMs: 10 };
  const health = f.host.health!;
  f.host.health = async (p) => {
    const h = await health(p);
    looks = 0;
    return h;
  };
  try {
    const plan = await planService(f.host, 'update', NEXT);
    const outcome = await applyService(f.host, plan, plan.digest).catch((e: Error) => e);
    return { outcome, looks: looks!, receipt: serviceReceipt(f.host, plan.digest) as ServiceReceipt };
  } finally {
    await f.close();
  }
}

test('B-589: a doctor that misses the look after health and then answers completes the update', supported, async () => {
  const { outcome, looks, receipt } = await finalLooks(['hang', 'hang', 'ok']);
  assert.ok(!(outcome instanceof Error), String(outcome));
  assert.equal(receipt.state, 'completed');
  assert.equal(looks, 3);
});

for (const [what, after, newPid, says] of [
  ['another process that answers', ['ok'], true, /process changed since the health check \(pid 9999998, now 8888888\)/],
  ['another process, not answering', ['hang', 'ok'], true, /process of the health check is gone \(pid 9999998\)/],
  ['a 503 that does not say it waits', [503, 'ok'], false, /the doctor answered HTTP 503/],
  ['another process behind a full queue', ['busy', 'ok'], true, /process of the health check is gone \(pid 9999998\)/],
  ['an HTTP refusal', [500, 'ok'], false, /runtime is unknown, expected owned \(the doctor answered HTTP 500\)/],
  ['another build', ['other-build', 'ok'], false, /runtime is unknown, expected owned \(commit d{40} answers\)/],
] as [string, Look[], boolean, RegExp][])
  test(`B-589: ${what} after the health check ends uncertain at the first look, named`, supported, async () => {
    const { outcome, looks, receipt } = await finalLooks(after, newPid);
    assert.ok(outcome instanceof Error);
    assert.match(outcome.message, says);
    assert.equal(receipt.state, 'uncertain');
    assert.equal(looks, 1);
  });

test('B-589: a doctor that never answers again ends uncertain within the bound', supported, async () => {
  const { outcome, looks, receipt } = await finalLooks(['hang']);
  assert.ok(outcome instanceof Error);
  assert.match(
    outcome.message,
    /runtime is unknown, expected owned \(the doctor did not answer in time\); asked for \d/,
  );
  assert.equal(receipt.state, 'uncertain');
  assert.ok(looks > 1 && looks < 12, String(looks));
});

test(
  'B-589-T02: an uncertain update is confirmed through the macOS adapter, for the same process only',
  supported,
  async () => {
    let nervous = 9999998;
    const f = await adapterFixture(
      (revision) => {
        const answer = healthy(revision);
        answer.body.processes.nervous = nervous;
        return answer;
      },
      { nervousPid: () => nervous },
    );
    try {
      const plan = await planService(f.host, 'update', NEXT);
      assert.equal((await applyService(f.host, plan, plan.digest)).state, 'completed');
      await confirmsOnlyTheSameProcess(f.host, (pid) => (nervous = pid));
    } finally {
      await f.close();
    }
  },
);

test('B-589-T02: a NERV whose queue is full after the health check is looked at again', supported, async () => {
  const { outcome, looks, receipt } = await finalLooks(['busy', 'hang', 'busy', 'ok']);
  assert.ok(!(outcome instanceof Error), String(outcome));
  assert.equal(receipt.state, 'completed');
  assert.equal(looks, 4);
});

test('B-589-T02: a NERV whose queue stays full ends uncertain within the bound, named', supported, async () => {
  const { outcome, looks, receipt } = await finalLooks(['busy']);
  assert.ok(outcome instanceof Error);
  assert.match(outcome.message, /runtime is unknown, expected owned \(NERV answered that it is busy\); asked for \d/);
  assert.equal(receipt.state, 'uncertain');
  assert.ok(looks > 1, String(looks));
});

test('B-589-T02: an answer from a process outside the service ends uncertain, named', supported, async () => {
  const f = await adapterFixture((revision) => {
    const answer = healthy(revision);
    answer.body.processes.nervous = 7777777;
    return answer;
  });
  try {
    const plan = await planService(f.host, 'update', NEXT);
    await assert.rejects(applyService(f.host, plan, plan.digest), /\(pid 7777777\) is not one of the service/);
    assert.equal((serviceReceipt(f.host, plan.digest) as ServiceReceipt).state, 'uncertain');
  } finally {
    await f.close();
  }
});

test(
  'B-589-T02: a NERV busy past the deadline, twice, is never sent to the steps that stop it, and is confirmed once healthy',
  supported,
  async () => {
    let busy = true,
      started = false;
    // The start sees one healthy answer; from the last check on NERV is busy.
    const f = await adapterFixture((revision) =>
      busy && revision === NEXT && (started || !(started = true))
        ? { status: 503, body: { error: 'Process queue is full.', waiting: true } }
        : healthy(revision),
    );
    try {
      let who = 'the updater';
      f.host.identity = async () => who;
      const plan = await planService(f.host, 'update', NEXT);
      await assert.rejects(applyService(f.host, plan, plan.digest), /no healthy answer|HTTP 503|health/i);
      const { fence, state, steps } = serviceReceipt(f.host, plan.digest) as ServiceReceipt;
      assert.deepEqual([state, steps.at(-1)], ['uncertain', 'verify:started']);

      who = 'another program';
      const health = f.host.health!;
      f.host.health = async (p) => {
        const h = await health(p);
        busy = false;
        return h;
      };
      const git = async () => assert.fail('confirming asks git nothing');
      const confirm = async () => nervUpdate({ host: f.host, git }, { check: false, confirmRunning: fence });
      const late = await confirm();
      assert.equal(late.ok, false);
      assert.match(late.lines.join('\n'), /answers now.*Try again/s);
      assert.doesNotMatch(late.lines.join('\n'), /next steps/);
      assert.ok(lifecycleHeld(f.host));
      const done = await confirm();
      assert.ok(done.ok, done.lines.join('\n'));
      assert.ok(!lifecycleHeld(f.host));
    } finally {
      await f.close();
    }
  },
);
