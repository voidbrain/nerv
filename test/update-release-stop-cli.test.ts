import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { serviceFixture } from './mac-service-fixture.ts';
import { held, journal } from '../src/node-lifecycle-execution.ts';

// B-488-T01: the startup guard in src/cli.ts refused `nerv update` (and `--release-stop FENCE`) while an uncertain stop
// held the lifecycle resource, so the recovery B-270 names was never reachable. Real cli.ts entry, fixture journal.
const supported = { skip: process.platform !== 'darwin' || process.getuid?.() === 0 };

const url = (path: string) => pathToFileURL(join(process.cwd(), path)).href;

/** A child process leaves an uncertain stop behind: its unregister fails, it exits, so its pid and the plan's are gone. */
function uncertainStop(directory: string): void {
  const script = `
    import { serviceFixture } from ${JSON.stringify(url('test/mac-service-fixture.ts'))};
    import { applyService, planService } from ${JSON.stringify(url('src/node-lifecycle-execution.ts'))};
    const f = serviceFixture(${JSON.stringify(directory)});
    const install = await planService(f.host, 'install');
    await applyService(f.host, install, install.digest);
    const stop = await planService(f.host, 'stop');
    f.setBeforeCommand(() => { throw Error('Neutral failure while stopping'); });
    await applyService(f.host, stop, stop.digest).catch(() => {});
    process.exit(0);
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
}

const cli = (directory: string, ...args: string[]) =>
  spawnSync(process.execPath, ['src/cli.ts', ...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, HOME: directory, NERV_HOME: '', USERPROFILE: directory },
  });

test('B-488-T01: update --release-stop FENCE releases a held uncertain stop through the real CLI', supported, () => {
  const f = serviceFixture();
  try {
    uncertainStop(f.directory);
    const db = journal(f.host.context)!;
    assert.ok(held(db), 'the uncertain stop holds the resource');
    const fence = (db.prepare('SELECT fence FROM resource WHERE id=1').get() as { fence: number }).fence;
    db.close();

    const plain = cli(f.directory, 'update');
    const text = plain.stdout + plain.stderr;
    assert.doesNotMatch(text, /Lifecycle operation is unresolved; inspect its receipt before startup/);
    assert.match(text, new RegExp(`nerv update --release-stop ${fence}`));

    const run = cli(f.directory, 'update', '--release-stop', String(fence));
    assert.doesNotMatch(run.stdout + run.stderr, /Lifecycle operation is unresolved/);
    assert.match(run.stdout, new RegExp(`Released the stop at fence ${fence}`));
    const after = journal(f.host.context)!;
    assert.equal(held(after), false, 'the resource is free');
    after.close();
    const row = journal(f.host.context)!;
    try {
      const states = (row.prepare('SELECT receipt FROM operations').all() as { receipt: string }[]).map(
        (r) => (JSON.parse(r.receipt) as { state: string }).state,
      );
      assert.ok(states.includes('released'), `a receipt is released: ${states.join(', ')}`);
    } finally {
      row.close();
    }
  } finally {
    f.close();
  }
});

test('B-488-T01: every other command stays fenced while the stop is held', supported, () => {
  const f = serviceFixture();
  try {
    uncertainStop(f.directory);
    for (const args of [['serve'], ['status'], ['service', 'start'], ['update', '--check']]) {
      const run = cli(f.directory, ...args);
      assert.match(run.stdout + run.stderr, /Lifecycle operation is unresolved/, args.join(' '));
    }
  } finally {
    f.close();
  }
});
