// B-555-T05: the updater's own process is killed after it stopped NERV. NERV runs again on the version it had when
// nothing was changed yet; otherwise it stays stopped and the owner is told, once. A real process, a stand-in service.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { serviceFixture } from './mac-service-fixture.ts';
import { applyService, planService } from '../src/node-lifecycle-execution.ts';
import { guardService } from '../src/service-startup.ts';
import { startUpdaterJob, updaterPlist, WATCH } from '../src/updater-job.ts';
import { UPDATER_RESULT } from '../src/updater-result.ts';
import { UPDATER_STATUS } from '../src/updater-status.ts';
import { afterKilledUpdater, tellStopped, watchUpdater } from '../src/updater-killed.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const NEXT = 'b'.repeat(40);
const file = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
type Fixture = ReturnType<typeof serviceFixture>;

/** The real updater on the stand-in service of `f`, which hangs at `step`; `stopped`: the owner had stopped NERV. */
function updaterCode(f: Fixture, step: string): string {
  return `
    const { serviceFixture } = await import(${file('./mac-service-fixture.ts')});
    const { executeManualUpdate } = await import(${file('../src/manual-update.ts')});
    const { planService } = await import(${file('../src/node-lifecycle-execution.ts')});
    const f = serviceFixture(${JSON.stringify(f.directory)});
    const hang = () => { console.log('there'); setInterval(() => {}, 1000); return new Promise(() => {}); };
    f.setBeforeCommand((step) => (step === ${JSON.stringify(step)} ? hang() : undefined));
    if (${JSON.stringify(step)} === 'start') f.setReader(() => { throw Error('Neutral'); });
    if (${JSON.stringify(step)} === 'plan') f.host.compatible = async () => (f.calls.includes('unregister') ? hang() : true);
    await executeManualUpdate({
      resolveUpdate: async () => ({ status: 'update-available', channel: 'main', availableRevision: '${NEXT}' }),
      lifecycleHost: () => f.host, stopFirst: true,
      plan: (host, action, next) => (action === '${step}' ? hang() : planService(host, action, next)) }, { revision: '${NEXT}' });`;
}
/** Runs the real updater in its own process on a running stand-in service, and kills it when it reaches `step`. */
async function killedAt(
  step: string,
  check: (f: Fixture, pid: number) => Promise<void>,
  before?: (f: Fixture) => Promise<void>,
): Promise<void> {
  const f = serviceFixture();
  try {
    const install = await planService(f.host, 'install');
    await applyService(f.host, install, install.digest);
    await before?.(f);
    const code = updaterCode(f, step);
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const ended = new Promise((done) => child.once('exit', done));
    await Promise.race([
      new Promise((done) => child.stdout.once('data', done)),
      ended.then(() => assert.fail(`the updater ended before ${step}`)),
    ]);
    child.kill('SIGKILL');
    await ended;
    await check(f, child.pid!);
  } finally {
    f.close();
  }
}
const runs = async (f: Fixture) => (await f.host.inspect()).runtime === 'owned';
const holds = (f: Fixture) => {
  const db = new DatabaseSync(join(f.directory, '.nerv-lifecycle/journal.sqlite'), { readOnly: true });
  try {
    return db.prepare('SELECT 1 FROM resource').get() !== undefined;
  } finally {
    db.close();
  }
};

for (const step of ['plan', 'fetch'])
  test(`killed at ${step}, before anything changed: NERV runs again on the version it had`, supported, () =>
    killedAt(step, async (f, pid) => {
      assert.equal(await runs(f), false);
      const result = await afterKilledUpdater(f.host, NEXT, pid);
      assert.equal(result?.outcome, 'refused', JSON.stringify(result));
      assert.equal(await runs(f), true);
      assert.equal(readFileSync(f.revision, 'utf8'), 'a'.repeat(40));
      assert.equal(holds(f), false, 'the next update is free to run');
    }),
  );

for (const step of ['checkout', 'dependencies', 'build'])
  test(`killed at ${step}: NERV stays stopped, and the result says so`, supported, () =>
    killedAt(step, async (f, pid) => {
      const result = await afterKilledUpdater(f.host, NEXT, pid);
      assert.equal(result?.outcome, 'uncertain');
      assert.equal(result?.stopped, true);
      assert.ok(result!.recovery.length > 1, 'what to run');
      assert.equal(await runs(f), false);
      assert.equal(holds(f), true);
    }),
  );

test('another updater is left alone', supported, () =>
  killedAt('fetch', async (f, pid) => {
    assert.equal(await afterKilledUpdater(f.host, NEXT, pid + 1), undefined);
    assert.equal(await runs(f), false);
    assert.equal(holds(f), true);
  }),
);

test('a NERV that the owner had stopped stays stopped, and the next update is free', supported, () =>
  killedAt(
    'fetch',
    async (f, pid) => {
      assert.equal((await afterKilledUpdater(f.host, NEXT, pid))?.outcome, 'refused');
      assert.equal(await runs(f), false);
      assert.equal(holds(f), false);
    },
    async (f) => {
      const stop = await planService(f.host, 'stop');
      await applyService(f.host, stop, stop.digest);
    },
  ),
);

test('killed between a refused update and the start after it: NERV runs again', supported, () =>
  killedAt('start', async (f, pid) => {
    assert.equal((await afterKilledUpdater(f.host, NEXT, pid))?.outcome, 'refused');
    assert.equal(await runs(f), true);
  }),
);

test('settings changed since the plan: an untouched update is not closed, and NERV stays off', supported, () =>
  killedAt('fetch', async (f, pid) => {
    writeFileSync(join(f.host.context.home, 'config.json'), '{"base":{"id":"BASE-01","name":"Changed"}}');
    assert.equal((await afterKilledUpdater(f.host, NEXT, pid))?.stopped, true);
    assert.equal(holds(f), true);
  }),
);

/** The Telegram texts that went out; `fail` makes the next ones fail. */
function telegram(f: Fixture) {
  const file = join(f.host.context.home, 'config.json');
  writeFileSync(
    file,
    JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as object), telegram: { chatId: 4242 } }),
  );
  const texts: string[] = [];
  const said = {
    texts,
    fail: false,
    send: async (_chat: number, text: string) => {
      if (said.fail) throw Error('no network');
      texts.push(text);
    },
  };
  return said;
}

test(
  'the watching process: a killed updater leaves a notice and a result, an ended one nothing',
  supported,
  async () => {
    const f = serviceFixture();
    const exit = process.exitCode;
    try {
      const install = await planService(f.host, 'install');
      await applyService(f.host, install, install.digest);
      const { home } = f.host.context;
      const said = telegram(f);
      await watchUpdater(f.host, home, NEXT, ['-e', 'process.exit(3)'], said.send);
      assert.equal(process.exitCode, 3);
      assert.deepEqual(said.texts, []);
      // Killed by itself at the checkout, as a machine short of memory would.
      const code = updaterCode(f, 'checkout').replace("console.log('there')", "process.kill(process.pid, 'SIGKILL')");
      await watchUpdater(f.host, home, NEXT, ['--input-type=module', '-e', code], said.send);
      assert.equal(said.texts.length, 1);
      assert.match(said.texts[0]!, /NERV is stopped on BASE-01/);
      assert.match(readFileSync(join(home, UPDATER_RESULT), 'utf8'), /uncertain/);
      assert.equal(await runs(f), false);
      // One killed before it took anything on leaves only the dashboard's word.
      await watchUpdater(f.host, home, NEXT, ['-e', "process.kill(process.pid, 'SIGKILL')"], said.send);
      assert.equal(said.texts.length, 1);
      assert.match(readFileSync(join(home, UPDATER_STATUS), 'utf8'), /"state":\s*"failed"/);
    } finally {
      process.exitCode = exit;
      f.close();
    }
  },
);

test('the watching process tries its notice again, and stops when NERV is back', supported, async () => {
  for (const back of [false, true]) {
    const f = serviceFixture();
    const exit = process.exitCode;
    try {
      const install = await planService(f.host, 'install');
      await applyService(f.host, install, install.digest);
      const said = telegram(f);
      said.fail = true;
      let pauses = 0;
      const pause = async () => {
        pauses++;
        if (back) f.setManager(true);
        else if (pauses === 2) said.fail = false;
      };
      const code = updaterCode(f, 'checkout').replace("console.log('there')", "process.kill(process.pid, 'SIGKILL')");
      const command = ['--input-type=module', '-e', code];
      await watchUpdater(f.host, f.host.context.home, NEXT, command, said.send, pause);
      assert.equal(pauses, back ? 1 : 2);
      assert.equal(said.texts.length, back ? 0 : 1);
    } finally {
      process.exitCode = exit;
      f.close();
    }
  }
});

test('the job watches, and the updater under it does not watch again', supported, async () => {
  const f = serviceFixture();
  try {
    const given: string[] = [];
    const context = f.host.context;
    const ran = async (_program: string, args: string[]) => (given.push(...args), { status: 0 });
    await startUpdaterJob(context, { channel: 'main', revision: NEXT }, ran, 'linux');
    assert.ok(given.includes(`--setenv=${WATCH}=1`) && given.includes('--property=OOMPolicy=continue'));
    assert.match(
      updaterPlist(context, { channel: 'main', revision: NEXT }),
      new RegExp(`<key>${WATCH}</key><string>1<`),
    );
    // The real command, with a stand-in for the process it starts: that one writes down what it was given.
    const out = join(f.directory, 'child');
    const child = join(f.directory, 'child.mjs');
    writeFileSync(
      child,
      `import { writeFileSync } from 'node:fs';
       writeFileSync(${JSON.stringify(out)}, JSON.stringify([process.argv.slice(2), process.env.${WATCH} ?? null]));`,
    );
    const code = `
      const os = (await import('node:os')).default;
      os.homedir = () => ${JSON.stringify(f.directory)};
      (await import('node:module')).syncBuiltinESMExports();
      const { nodesCommand } = await import(${file('../src/nodes-cli.ts')});
      process.execArgv.length = 0;
      process.argv = [process.execPath, ${JSON.stringify(child)}, 'nodes', 'self-update', '--revision', '${NEXT}'];
      await nodesCommand(process.argv.slice(3));`;
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], {
      env: { ...process.env, NERV_HOME: context.home, [WATCH]: '1' },
    });
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), [['nodes', 'self-update', '--revision', NEXT], null]);
  } finally {
    f.close();
  }
});

test('a NERV that may not start says so once, and again after a minute when the text did not go out', supported, () =>
  killedAt('checkout', async (f) => {
    const { home } = f.host.context;
    const said = telegram(f);
    const log = () => readFileSync(join(home, 'updater.log'), 'utf8');
    f.setManager(true);
    f.setPids([process.pid + 1], process.pid + 1);
    await tellStopped(f.host, home, said.send, 0);
    assert.deepEqual(said.texts, [], 'started by hand beside the service: nothing is said');
    f.setPids([process.pid], process.pid);
    said.fail = true;
    await tellStopped(f.host, home, said.send, 1_000_000);
    said.fail = false;
    await tellStopped(f.host, home, said.send, 1_010_000);
    assert.deepEqual(said.texts, []);
    await tellStopped(f.host, home, said.send, 1_070_000);
    await tellStopped(f.host, home, said.send, 9_000_000);
    assert.equal(said.texts.length, 1);
    assert.match(said.texts[0]!, /may not start by itself/);
    assert.equal(log().match(/NERV is stopped/g)?.length, 1);
    assert.match(log(), /launchctl/);
  }),
);

test('another program with the pid of the updater does not keep it from being said', supported, () =>
  killedAt('checkout', async (f) => {
    const said = telegram(f);
    f.setManager(true);
    f.setPids([process.pid], process.pid);
    const db = new DatabaseSync(join(f.directory, '.nerv-lifecycle/journal.sqlite'));
    const pid = (to: number) => {
      db.prepare(
        "UPDATE operations SET receipt=json_set(receipt,'$.pid',?) WHERE digest=(SELECT digest FROM resource)",
      ).run(to);
      db.prepare('UPDATE resource SET pid=?').run(to);
    };
    pid(process.pid);
    f.host.identity = async () => undefined;
    await tellStopped(f.host, f.host.context.home, said.send);
    assert.deepEqual(said.texts, [], 'a process that cannot be read counts as the updater');
    f.host.identity = async () => 'another program';
    await tellStopped(f.host, f.host.context.home, said.send);
    assert.equal(said.texts.length, 1);
    db.close();
  }),
);

test(
  'the guard: an untouched update is closed as NERV starts, and a refused start is reported',
  supported,
  async () => {
    const seen: string[] = [];
    const reports = {
      refused: async () => void seen.push('refused'),
      started: (_host: unknown, start: { version: string }) => void seen.push(start.version),
    };
    const guarded = (f: Fixture, managed = true) => {
      f.host.authorizedStart = async () => true;
      return guardService(f.host, managed, reports);
    };
    await killedAt('fetch', async (f) => {
      await guarded(f);
      assert.equal(holds(f), false);
    });
    await killedAt('checkout', async (f) => {
      await assert.rejects(guarded(f), /unresolved/);
      await assert.rejects(guarded(f, false), /unresolved/);
      assert.equal(holds(f), true);
    });
    assert.deepEqual(seen, ['before', 'refused'], 'a start by hand is not reported');
  },
);

test('the real nerv serve started by hand is refused, and nobody is told that NERV is stopped', supported, () =>
  killedAt('checkout', async (f) => {
    const code = `
      const os = (await import('node:os')).default;
      os.homedir = () => ${JSON.stringify(f.directory)};
      (await import('node:module')).syncBuiltinESMExports();
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      process.argv = [process.execPath, 'cli.ts', 'serve'];
      await import(${file('../src/cli.ts')});`;
    const env = { ...process.env, NERV_HOME: f.host.context.home };
    await assert.rejects(
      promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], { env }),
      /unresolved/,
    );
    assert.equal(existsSync(join(f.host.context.home, 'updater.log')), false);
  }),
);
