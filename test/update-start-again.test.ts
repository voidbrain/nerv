// B-555-T01: `nerv update` and the updater of 04:00 stop NERV themselves. Every end after that stop where nothing was
// changed starts NERV again; an uncertain end does not. Stand-in service, git and home only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { serviceFixture } from './mac-service-fixture.ts';
import { INSTALLED, movedHost, NEXT, supported as macOnly } from './moved-service-fixture.ts';
import { executeManualUpdate, type ManualUpdateDeps } from '../src/manual-update.ts';
import { applyService, planService } from '../src/node-lifecycle-execution.ts';
import { NODE_FLAGS } from '../src/process-client.ts';
import { lifecycleNode, renderService } from '../src/service.ts';
import { readUpdaterStatus } from '../src/updater-status.ts';
import type { UpdateAvailability } from '../src/update-availability.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const STARTED_AGAIN = 'The service was stopped for the update, then started again on the current revision.';

async function runningService() {
  const f = serviceFixture();
  const install = await planService(f.host, 'install');
  await applyService(f.host, install, install.digest);
  f.calls.length = 0;
  const update = (deps: Partial<ManualUpdateDeps> = {}) =>
    executeManualUpdate(
      {
        resolveUpdate: async () =>
          ({ status: 'update-available', channel: 'main', availableRevision: NEXT }) as unknown as UpdateAvailability,
        lifecycleHost: () => f.host,
        stopFirst: true,
        ...deps,
      },
      { revision: NEXT },
    );
  const runs = async () => (await f.host.inspect()).runtime === 'owned';
  return { f, update, runs };
}
const refuseTrial = (f: ReturnType<typeof serviceFixture>) =>
  f.setReader(() => {
    throw Error('Neutral reader failure');
  });

test(
  'B-555-T01: the trial on a copy of the data refuses: NERV starts again on the revision it had',
  supported,
  async () => {
    const { f, update, runs } = await runningService();
    try {
      refuseTrial(f);
      const result = await update();
      assert.equal(result.outcome, 'refused', JSON.stringify(result));
      assert.equal(result.receipt?.state, 'refused', 'the refused update stays in the result');
      assert.ok(result.reasons.length);
      assert.equal(result.recovery[0], STARTED_AGAIN);
      assert.ok(await runs(), 'NERV runs');
      assert.deepEqual(f.calls, ['unregister', 'fetch', 'register']);
      assert.equal(readFileSync(f.revision, 'utf8'), INSTALLED);
    } finally {
      f.close();
    }
  },
);

test('B-555-T01: the plan after the stop cannot be made: NERV starts again', supported, async () => {
  const { f, update, runs } = await runningService();
  try {
    const result = await update({
      plan: async (host, action, revision) => {
        if (action === 'update' && f.calls.includes('unregister')) throw Error('Neutral inspection failure');
        return planService(host, action, revision);
      },
    });
    assert.equal(result.outcome, 'refused', JSON.stringify(result));
    assert.deepEqual(result.reasons, ['Neutral inspection failure']);
    assert.equal(result.recovery[0], STARTED_AGAIN);
    assert.ok(await runs(), 'NERV runs');
  } finally {
    f.close();
  }
});

test('B-555-T01: an update refused before it was accepted changed nothing: NERV starts again', supported, async () => {
  const { f, update, runs } = await runningService();
  try {
    const result = await update({
      applyPlan: async (host, plan, confirm) => {
        // The evidence changes between the plan and its use, so applyService refuses before it writes a receipt.
        if (plan.action !== 'update') return applyService(host, plan, confirm);
        f.controls.pending = true;
        try {
          return await applyService(host, plan, confirm);
        } finally {
          f.controls.pending = false;
        }
      },
    });
    assert.equal(result.outcome, 'refused', JSON.stringify(result));
    assert.match(result.reasons.join(' '), /evidence changed/);
    assert.equal(result.recovery[0], STARTED_AGAIN);
    assert.ok(await runs(), 'NERV runs');
  } finally {
    f.close();
  }
});

test('B-555-T01: NERV does not start again: the result is uncertain and says what to run', supported, async () => {
  const { f, update, runs } = await runningService();
  try {
    refuseTrial(f);
    f.setBeforeCommand((step) => {
      if (step === 'register') throw Error('Neutral start failure');
    });
    const result = await update();
    assert.equal(result.outcome, 'uncertain', JSON.stringify(result));
    assert.match(result.reasons.join('\n'), /Neutral start failure/);
    assert.ok(result.reasons.length >= 2, 'why the update was refused stays too');
    assert.match(result.recovery[0]!, /NERV is stopped/);
    assert.match(result.recovery.join('\n'), /nerv service start/);
    assert.doesNotMatch(result.recovery.join('\n'), /unchanged|then started again/);
    assert.equal(await runs(), false);
  } finally {
    f.close();
  }
});

test('B-555-T01: an uncertain update is never followed by a start: the owner recovers it', supported, async () => {
  for (const failing of ['fetch', 'checkout', 'dependencies', 'build']) {
    const { f, update, runs } = await runningService();
    try {
      f.setBeforeCommand((step) => {
        if (step === failing) throw Error('Neutral failure');
      });
      const result = await update();
      assert.equal(result.outcome, 'uncertain', JSON.stringify(result));
      assert.equal(result.receipt?.state, 'uncertain');
      assert.ok(!f.calls.includes('register'), failing);
      assert.match(result.recovery[0]!, /^NERV is stopped/, 'the first line says so');
      assert.ok(result.recovery.length > 1, 'then how to recover');
      assert.equal(await runs(), false);
    } finally {
      f.close();
    }
  }
});

test('B-555-T01: a service that was already stopped stays stopped after a refused update', supported, async () => {
  const { f, update, runs } = await runningService();
  try {
    const stop = await planService(f.host, 'stop');
    await applyService(f.host, stop, stop.digest);
    refuseTrial(f);
    const result = await update();
    assert.equal(result.outcome, 'refused');
    assert.match(result.recovery[0]!, /unchanged/);
    assert.equal(await runs(), false);
  } finally {
    f.close();
  }
});

test('B-555-T01: NERV was started but not confirmed: the result never says that it is stopped', supported, async () => {
  const { f, update, runs } = await runningService();
  try {
    refuseTrial(f);
    f.setHealth(() => ({
      ok: false,
      checkedAt: new Date().toISOString(),
      commit: null,
      baseId: null,
      database: null,
      nervous: false,
      brain: false,
      failures: ['Neutral slow start'],
      waitedMs: 0,
    }));
    const result = await update();
    assert.equal(result.outcome, 'uncertain', JSON.stringify(result));
    assert.ok(await runs());
    assert.match(result.reasons.join('\n'), /Neutral slow start/);
    assert.match(result.recovery[0]!, /NERV may be running/);
    assert.doesNotMatch(result.recovery.join('\n'), /NERV is stopped/);
    // The start's claim is held, so a start would be refused until it is released.
    assert.doesNotMatch(result.recovery.join('\n'), /^Start it with/m);
    assert.match(result.recovery.at(-1)!, /release.*first.*nerv service start/);
  } finally {
    f.close();
  }
});

test(
  'B-555-T01: the start is refused and no claim is held: nerv service start is the next step',
  supported,
  async () => {
    const { f, update, runs } = await runningService();
    try {
      refuseTrial(f);
      const result = await update({
        plan: async (host, action, revision) => {
          const plan = await planService(host, action, revision);
          return action === 'start' ? { ...plan, blockers: ['Neutral blocker'] } : plan;
        },
      });
      assert.equal(result.outcome, 'uncertain');
      assert.equal(await runs(), false);
      assert.match(result.recovery[0]!, /NERV is stopped/);
      assert.match(result.recovery.at(-1)!, /^Start it with nerv service start/);
    } finally {
      f.close();
    }
  },
);

test('B-555-T01: the owner stopped NERV just before the updater would: it stays stopped', supported, async () => {
  const { f, update, runs } = await runningService();
  try {
    refuseTrial(f);
    let plans = 0;
    const result = await update({
      plan: async (host, action, revision) => {
        const plan = await planService(host, action, revision);
        if (++plans === 1) f.setManager(false);
        return plan;
      },
    });
    assert.equal(result.outcome, 'refused', JSON.stringify(result));
    assert.doesNotMatch(result.recovery.join('\n'), /started again/);
    assert.equal(await runs(), false);
  } finally {
    f.close();
  }
});

/**
 * The commands NERV itself runs: `nodes self-update` is what the service starts at 04:00 and for Update now. launchctl,
 * ps and git are stand-ins on PATH, and the sandbox refuses the real launchctl, so the machine's own NERV is out of reach.
 */
for (const args of [['nodes', 'self-update', '--revision', NEXT], ['update']])
  test(
    `B-555-T01 the join: nerv ${args.slice(0, 2).join(' ')} leaves NERV running when the trial refuses`,
    macOnly,
    async () => {
      const m = await movedHost();
      const { f, c } = m;
      try {
        const bin = join(f.directory, 'bin'),
          registered = join(f.directory, 'registered'),
          log = join(f.directory, 'calls.txt'),
          node = lifecycleNode(f.definition);
        writeFileSync(f.definition, renderService('darwin', c.home, c.source, node), { mode: 0o600 });
        writeFileSync(registered, '');
        mkdirSync(bin);
        mkdirSync(join(f.directory, 'empty'));
        const manager = [
          `path = ${f.definition}`,
          `program = ${node}`,
          `working directory = ${c.source}`,
          'arguments = {',
          ...[node, ...NODE_FLAGS, join(c.source, 'src/cli.ts'), 'serve'].map((s) => `  ${s}`),
          '}',
          'environment = {',
          `  NERV_HOME => ${c.home}`,
          '}',
          'pid = 7000001',
        ].join('\n');
        writeFileSync(join(f.directory, 'manager.txt'), manager);
        const serve = [node, ...NODE_FLAGS, join(c.source, 'src/cli.ts'), 'serve'].join(' ');
        const stand = (name: string, body: string) =>
          writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n${body}\n`, { mode: 0o755 });
        stand(
          'launchctl',
          `case "$1" in
  print) case "$2" in
    */io.nerv.agent) if [ -e '${registered}' ]; then cat '${join(f.directory, 'manager.txt')}'; else echo 'Could not find service' >&2; exit 113; fi;;
    */io.nodo.agent) echo 'Could not find service' >&2; exit 113;;
    *) echo 'Neutral GUI session';;
  esac;;
  bootstrap) touch '${registered}';;
  bootout) rm -f '${registered}';;
  *) exit 64;;
esac`,
        );
        stand(
          'ps',
          `case "$*" in
  -axo*) if [ -e '${registered}' ]; then echo '7000001 1 node ${serve}'; fi;;
  *pgid*) echo 1;;
  *) echo 'Mon Jan  5 09:00:00 2026 neutral process';;
esac`,
        );
        stand(
          'git',
          `if [ "$1" = -C ]; then shift 2; fi
case "$1" in
  rev-parse) echo ${INSTALLED};;
  remote) echo https://github.com/voidbrain/nerv.git;;
  ls-remote) printf '${NEXT}\\trefs/heads/main\\n';;
  rev-list) echo 1;;
  merge-base) if [ "$4" = HEAD ] || [ "$3" = ${NEXT} ]; then exit 1; fi;;
  diff) printf 'README.md\\0';;
  cat-file) echo commit;;
  archive) exec /usr/bin/tar -cf "$4" -C '${join(f.directory, 'empty')}' .;;
esac`,
        );
        await m.serveDoctor(INSTALLED, (_req, res) => {
          if (!existsSync(registered)) return void res.destroy();
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              base: { id: 'BASE-01' },
              build: { commit: INSTALLED },
              database: { quick_check: 'ok' },
              processes: { nervous: 1, brain: 1, brainAlive: true },
              models: {},
            }),
          );
        });
        const child = spawn(
          '/usr/bin/sandbox-exec',
          [
            '-p',
            '(version 1)(allow default)(deny process-exec (literal "/bin/launchctl"))',
            process.execPath,
            new URL('../src/cli.ts', import.meta.url).pathname,
            ...args,
          ],
          {
            env: { HOME: f.directory, NERV_HOME: c.home, NERV_INSTALL: c.source, PATH: `${bin}:/usr/bin:/bin` },
            stdio: ['ignore', 'pipe', 'pipe'],
            cwd: dirname(bin),
          },
        );
        let out = '';
        child.stdout.on('data', (d: Buffer) => (out += d));
        child.stderr.on('data', (d: Buffer) => (out += d));
        await new Promise((r) => child.once('close', r));
        const calls = readFileSync(log, 'utf8');
        assert.match(calls, /launchctl bootout/, out);
        assert.match(calls, /git archive|archive --format=tar/, out);
        assert.ok(existsSync(registered), `NERV was left stopped:\n${out}`);
        assert.ok(calls.lastIndexOf('launchctl bootstrap') > calls.indexOf('launchctl bootout'));
        assert.ok(out.includes(STARTED_AGAIN), out);
        assert.equal(readUpdaterStatus(c.home)?.state === 'running', false);
      } finally {
        await m.close();
      }
    },
  );
