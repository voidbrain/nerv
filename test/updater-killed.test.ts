// B-555-T05: the updater's own process is killed after it stopped NERV. NERV runs again on the version it had when
// nothing was changed yet; otherwise it stays stopped and the owner is told, once. A real process, a stand-in service.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { serviceFixture } from './mac-service-fixture.ts';
import { applyService, planService } from '../src/node-lifecycle-execution.ts';
import { startUpdaterJob } from '../src/updater-job.ts';
import { afterKilledUpdater, stoppedStart } from '../src/updater-killed.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const NEXT = 'b'.repeat(40);
const file = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
type Fixture = ReturnType<typeof serviceFixture>;

/** Runs the real updater in its own process on a running stand-in service, and kills it when it reaches `step`. */
async function killedAt(step: string, check: (f: Fixture, pid: number) => Promise<void>): Promise<void> {
  const f = serviceFixture();
  try {
    const install = await planService(f.host, 'install');
    await applyService(f.host, install, install.digest);
    const code = `
      const { serviceFixture } = await import(${file('./mac-service-fixture.ts')});
      const { executeManualUpdate } = await import(${file('../src/manual-update.ts')});
      const f = serviceFixture(${JSON.stringify(f.directory)});
      const hang = () => { console.log('there'); setInterval(() => {}, 1000); return new Promise(() => {}); };
      f.setBeforeCommand((step) => (step === ${JSON.stringify(step)} ? hang() : undefined));
      if (${JSON.stringify(step)} === 'plan') f.host.compatible = async () => (f.calls.includes('unregister') ? hang() : true);
      await executeManualUpdate({
        resolveUpdate: async () => ({ status: 'update-available', channel: 'main', availableRevision: '${NEXT}' }),
        lifecycleHost: () => f.host, stopFirst: true }, { revision: '${NEXT}' });`;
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
const run = { channel: 'main', revision: NEXT };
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

test('another program at work, or a NERV the owner stopped, is left alone', supported, () =>
  killedAt('fetch', async (f, pid) => {
    assert.equal(await afterKilledUpdater(f.host, NEXT, pid + 1), undefined);
    assert.equal(await runs(f), false);
  }),
);

test('NERV that may not start says so once for each unfinished update', supported, () =>
  killedAt('checkout', async (f) => {
    const first = await stoppedStart(f.host);
    assert.equal(first?.stopped, true);
    assert.equal(await stoppedStart(f.host), undefined);
  }),
);

test("the real nerv serve that may not start leaves word in the updater's log, once", supported, () =>
  killedAt('checkout', async (f) => {
    const code = `
      const os = (await import('node:os')).default;
      os.homedir = () => ${JSON.stringify(f.directory)};
      (await import('node:module')).syncBuiltinESMExports();
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      process.argv = [process.execPath, 'cli.ts', 'serve'];
      await import(${file('../src/cli.ts')});`;
    const serve = () =>
      promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], {
        env: { ...process.env, NERV_HOME: f.host.context.home },
      });
    await assert.rejects(serve(), /unresolved/);
    const said = readFileSync(join(f.host.context.home, 'updater.log'), 'utf8');
    assert.match(said, /^NERV is stopped: the update did not finish\.\n.+/);
    await assert.rejects(serve(), /unresolved/);
    assert.equal(readFileSync(join(f.host.context.home, 'updater.log'), 'utf8'), said);
  }),
);

test('the updater job runs what comes after only when the updater was killed', supported, async () => {
  const f = serviceFixture();
  try {
    let args: string[] = [];
    const cli = join(f.directory, 'source/src/cli.ts');
    await startUpdaterJob(
      { ...f.host.context, node: '/bin/sh' },
      run,
      async (_program, given) => ((args = given), { status: 0 }),
      'linux',
    );
    const command = args.slice(args.indexOf('/bin/sh'));
    const log = join(f.directory, 'log');
    // The stand-in updater writes its words down, and ends as told when it is the first one.
    const stand = (end: string) =>
      writeFileSync(
        join(f.directory, 'stand-in'),
        `echo "$*" >> '${log}'; case "$*" in *--killed*) exit 0;; *) ${end};; esac`,
      );
    const go = async () => {
      writeFileSync(log, '');
      // The node flags mean nothing to sh: its program is put in their place.
      const words = command
        .map((w) => (w === cli ? join(f.directory, 'stand-in') : w))
        .filter((w) => !/^--(?!revision|channel)/.test(w));
      await promisify(execFile)(words[0]!, words.slice(1)).catch(() => {});
      return readFileSync(log, 'utf8').trim().split('\n');
    };
    stand('exit 1');
    assert.equal((await go()).length, 1);
    stand('kill -9 $$');
    const lines = await go();
    assert.equal(lines.length, 2);
    assert.match(lines[1]!, /self-update --revision b{40} --channel main --killed \d+$/);
  } finally {
    f.close();
  }
});
